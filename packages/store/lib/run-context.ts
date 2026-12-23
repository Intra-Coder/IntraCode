import type { Pool } from "pg";
import {
  deriveRunContextCleanup,
  deriveRunContextDelivery,
  isGitCommitSha,
  isPlainObject,
  RUN_CONTEXT_KIND,
  type RunContextArtifact,
  type RunContextAttemptInput,
  type RunCheckpoint,
  type RunContextInput,
  type RunContextPreviousRunInput,
  type RunContextProjectionRun,
  type RunStatus,
  verifyRunContext,
} from "@software-factory/core";
import { isUuidValue } from "./operations";
import { mapProject } from "./projects";
import { lockResourceAuthority } from "./reservations";
import {
  type ArtifactRecord,
  hasCapacityAuthority,
  hasResourceAuthority,
  mapArtifact,
  rowToRun,
  type RunProjectSnapshot,
  type RunRecord,
  toIsoString,
} from "./run-records";
import { getRunRow } from "./runs";
import { StoreError } from "./store-error";

function deriveBaseFacts(
  run: RunRecord,
  project: RunProjectSnapshot,
): { ref: string; commit: string | null } {
  const result = isPlainObject(run.result) ? run.result : {};
  const snapshot = run.baseSnapshot;
  const ref =
    snapshot?.ref ??
    (typeof result.baseRef === "string" && result.baseRef.length > 0
      ? result.baseRef
      : `refs/remotes/origin/${project.baseBranch}`);
  const snapshotCommit =
    snapshot && isGitCommitSha(snapshot.commit) ? snapshot.commit : null;
  const resultCommit = isGitCommitSha(result.baseCommit)
    ? result.baseCommit
    : null;
  return {
    ref,
    commit: snapshotCommit ?? resultCommit,
  };
}

function parseModelSpec(spec: string): {
  model: string;
  effort: string | null;
} {
  const index = spec.lastIndexOf("#");
  if (index < 0) return { model: spec, effort: null };
  return {
    model: spec.slice(0, index),
    effort: spec.slice(index + 1) || null,
  };
}

export interface RunContextArtifactRecord extends ArtifactRecord {
  content: string | null;
}

export interface RunContextLifecycle {
  packagedChecksum: string | null;
  finalizedChecksum: string | null;
  previousChecksum: string | null;
  finalized: boolean;
  packagedEvent?: boolean;
  finalizedEvent?: boolean;
  malformed?: boolean;
  packagedArtifactId?: string | null;
  packagedVersion?: number | null;
  packagedBytes?: number | null;
  finalizedArtifactId?: string | null;
  finalizedVersion?: number | null;
  finalizedBytes?: number | null;
}

export async function addArtifact(
  pool: Pool,
  input: {
    runnerId: string;
    content: string;
    runId: string;
    kind: string;
    path: string;
    checksum?: string;
    metadata?: Record<string, unknown>;
    fencingToken: number;
  },
): Promise<ArtifactRecord> {
  if (input.kind === RUN_CONTEXT_KIND)
    throw new StoreError(
      "artifact-rejected",
      "run-context is orchestrator-managed",
    );
  const id = crypto.randomUUID();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const result = await client.query(
      `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata, content)
         SELECT $1, $2, $3, $4, $5, $6, $7
         FROM runs WHERE id=$2 AND assigned_runner=$8 AND status='running'
         AND fencing_token=$9::bigint
         AND length($7::text)>0 AND encode(sha256(convert_to($7,'UTF8')),'hex')=$5
         AND ${hasResourceAuthority("runs")}
         AND ${hasCapacityAuthority("runs")}
         ON CONFLICT (run_id,kind) WHERE content IS NOT NULL DO UPDATE SET path=artifacts.path
         WHERE artifacts.content=EXCLUDED.content AND artifacts.checksum=EXCLUDED.checksum
         RETURNING *, (xmax = 0) AS inserted`,
      [
        id,
        input.runId,
        input.kind,
        input.path,
        input.checksum ?? null,
        input.metadata ?? {},
        input.content,
        input.runnerId,
        input.fencingToken,
      ],
    );
    if (!result.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("artifact-rejected", "artifact rejected");
    }
    const row = result.rows[0];
    if (row.inserted === true) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, 'artifact.recorded', $2)",
        [
          input.runId,
          {
            artifactId: row.id,
            kind: input.kind,
            path: input.path,
          },
        ],
      );
    }
    await client.query("COMMIT");
    return {
      id: row.id,
      runId: row.run_id,
      kind: row.kind,
      path: row.path,
      checksum: row.checksum,
      metadata: row.metadata,
      createdAt: row.created_at,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

async function listVerifiedContextArtifacts(
  pool: Pool,
  runId: string,
  before?: string | Date,
): Promise<RunContextArtifact[]> {
  const result =
    before === undefined
      ? await pool.query(
          `SELECT kind,path,checksum FROM artifacts
             WHERE run_id=$1 AND content IS NOT NULL AND kind<>$2
             AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')
             ORDER BY kind,path,checksum`,
          [runId, RUN_CONTEXT_KIND],
        )
      : await pool.query(
          `SELECT kind,path,checksum FROM artifacts
             WHERE run_id=$1 AND content IS NOT NULL AND kind<>$2
             AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')
             AND created_at <= $3
             ORDER BY kind,path,checksum`,
          [runId, RUN_CONTEXT_KIND, before],
        );
  return result.rows.map((row) => ({
    kind: row.kind,
    path: row.path,
    checksum: row.checksum,
  }));
}

async function loadAttemptSummaries(
  pool: Pool,
  runId: string,
  status: RunStatus,
  before?: { createdAt: string | Date; id: string | number },
): Promise<RunContextAttemptInput[]> {
  const result = await pool.query(
    `SELECT type,data FROM events
       WHERE run_id=$1 AND type IN ('model.attempt','model.failed')
       AND ($2::timestamptz IS NULL
         OR (created_at,id) <= ($2::timestamptz,$3::bigint))
       ORDER BY created_at ASC, id ASC`,
    [runId, before?.createdAt ?? null, before?.id ?? null],
  );
  const attempts: RunContextAttemptInput[] = [];
  let ordinal = 0;
  for (const row of result.rows) {
    const data = isPlainObject(row.data) ? row.data : {};
    const rawModel = typeof data.model === "string" ? data.model : "";
    const parsed = parseModelSpec(rawModel);
    if (row.type === "model.attempt") {
      ordinal += 1;
      const attempt =
        typeof data.attempt === "number" &&
        Number.isInteger(data.attempt) &&
        data.attempt > 0
          ? data.attempt
          : ordinal;
      attempts.push({
        attempt,
        model: parsed.model,
        effort: parsed.effort,
        outcome: null,
        fallbackReason: null,
      });
    } else {
      const reason =
        typeof data.reason === "string" && data.reason.length > 0
          ? data.reason
          : "harness";
      for (let index = attempts.length - 1; index >= 0; index -= 1) {
        const candidate = attempts[index]!;
        if (candidate.model === parsed.model && candidate.outcome === null) {
          attempts[index] = {
            ...candidate,
            outcome: "failed",
            fallbackReason: reason,
          };
          break;
        }
      }
    }
  }
  if (attempts.length > 0) {
    const last = attempts[attempts.length - 1]!;
    if (last.outcome === null && status === "succeeded") {
      attempts[attempts.length - 1] = {
        ...last,
        outcome: "succeeded",
      };
    } else if (last.outcome === null && status === "running") {
      attempts[attempts.length - 1] = { ...last, outcome: "selected" };
    }
  }
  return attempts;
}

async function buildPreviousRunSummary(
  pool: Pool,
  run: RunRecord,
): Promise<RunContextPreviousRunInput | null> {
  if (!run.previousRunId) return null;
  const previousResult = await pool.query("SELECT * FROM runs WHERE id=$1", [
    run.previousRunId,
  ]);
  if (!previousResult.rows[0])
    throw new StoreError(
      "previous-context-unavailable",
      "previous run context unavailable",
    );
  const previousRun = rowToRun(previousResult.rows[0]);
  const previousArtifacts = await listVerifiedContextArtifacts(
    pool,
    previousRun.id,
  );
  const contextResult = await pool.query(
    `SELECT checksum,content FROM artifacts
       WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
       AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [previousRun.id, RUN_CONTEXT_KIND],
  );
  const contextRow = contextResult.rows[0];
  if (!contextRow || typeof contextRow.content !== "string")
    throw new StoreError(
      "previous-context-unavailable",
      "previous run context unavailable",
    );
  const verification = verifyRunContext(
    contextRow.content,
    contextRow.checksum,
  );
  if (
    !verification.ok ||
    verification.value.run.id !== previousRun.id ||
    verification.value.project.id !== previousRun.projectId
  )
    throw new StoreError(
      "previous-context-unavailable",
      "previous run context unavailable",
    );
  const result = isPlainObject(previousRun.result) ? previousRun.result : {};
  const snapshotCommit =
    previousRun.baseSnapshot && isGitCommitSha(previousRun.baseSnapshot.commit)
      ? previousRun.baseSnapshot.commit
      : null;
  const baseCommit =
    snapshotCommit ??
    (isGitCommitSha(result.baseCommit) ? result.baseCommit : null);
  return {
    runId: previousRun.id,
    lineageKind:
      run.lineageKind === "human-response"
        ? "human-response"
        : run.lineageKind === "rework"
          ? "rework"
          : "retry",
    status: previousRun.status,
    contextVersion: verification.value.version,
    contextChecksum: contextRow.checksum,
    baseCommit,
    deliveryState: deriveRunContextDelivery(previousRun, previousArtifacts)
      .state,
    cleanupState: deriveRunContextCleanup(previousRun).state,
    artifactChecksums: previousArtifacts.map((artifact) => ({
      kind: artifact.kind,
      checksum: artifact.checksum,
    })),
  };
}

async function projectSnapshotForRun(
  pool: Pool,
  run: RunRecord,
): Promise<RunProjectSnapshot> {
  if (run.projectSnapshot) return run.projectSnapshot;
  const projectResult = await pool.query("SELECT * FROM projects WHERE id=$1", [
    run.projectId,
  ]);
  if (!projectResult.rows[0])
    throw new StoreError("project-not-found", "project not found");
  const project = mapProject(projectResult.rows[0]);
  return {
    name: project.name,
    baseBranch: project.baseBranch,
    policy: project.policy,
  };
}

async function buildRunContextFacts(
  pool: Pool,
  run: RunRecord,
  options: {
    project?: RunProjectSnapshot;
    artifactsBefore?: string | Date;
    attemptsBefore?: { createdAt: string | Date; id: string | number };
    attemptsStatus?: RunStatus;
    projectionRun?: RunContextProjectionRun;
  } = {},
): Promise<RunContextInput> {
  const project = options.project ?? (await projectSnapshotForRun(pool, run));
  const verifiedArtifacts = await listVerifiedContextArtifacts(
    pool,
    run.id,
    options.artifactsBefore,
  );
  const attempts = await loadAttemptSummaries(
    pool,
    run.id,
    options.attemptsStatus ?? run.status,
    options.attemptsBefore,
  );
  const base = deriveBaseFacts(run, project);
  const requirements = run.requirements ?? {
    diskMb: 0,
    memoryMb: 0,
    cpuCores: 1,
  };
  const sharedResources = Array.isArray(requirements.sharedResources)
    ? requirements.sharedResources.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  const projectionRun: RunContextProjectionRun = options.projectionRun ?? {
    status: run.status,
    result: run.result,
  };
  return {
    run: {
      id: run.id,
      task: run.task,
      ticketRef: run.ticketRef,
      prompt: run.prompt,
      createdAt: toIsoString(run.createdAt),
    },
    project: {
      id: run.projectId,
      name: project.name,
      baseBranch: project.baseBranch,
      policy: project.policy,
    },
    base,
    requirements: {
      diskMb: requirements.diskMb,
      memoryMb: requirements.memoryMb,
      cpuCores: requirements.cpuCores,
      sharedResources,
    },
    attempts,
    artifacts: verifiedArtifacts,
    delivery: deriveRunContextDelivery(projectionRun, verifiedArtifacts),
    cleanup: deriveRunContextCleanup(projectionRun),
    previousRun: await buildPreviousRunSummary(pool, run),
  };
}

export async function getRunContextFacts(
  pool: Pool,
  runId: string,
): Promise<RunContextInput> {
  const run = await getRunRow(pool, runId);
  return buildRunContextFacts(pool, run);
}

export async function getRunContextPackagingFacts(
  pool: Pool,
  runId: string,
): Promise<RunContextInput> {
  const run = await getRunRow(pool, runId);
  const packaging = await pool.query(
    `SELECT id, created_at FROM events
       WHERE run_id=$1 AND type='context.packaged'
       ORDER BY created_at ASC, id ASC LIMIT 1`,
    [runId],
  );
  const event = packaging.rows[0];
  if (!event)
    throw new StoreError("context-missing", "run context not packaged");
  const artifact = await getRunContextArtifact(pool, runId);
  const lifecycle = await getRunContextLifecycle(pool, runId);
  const metadata = artifact?.metadata ?? {};
  const packagedStatus: RunStatus =
    typeof metadata.packagedStatus === "string" &&
    (
      [
        "queued",
        "assigned",
        "running",
        "blocked",
        "succeeded",
        "failed",
        "cancelled",
        "expired",
      ] as RunStatus[]
    ).includes(metadata.packagedStatus as RunStatus)
      ? (metadata.packagedStatus as RunStatus)
      : lifecycle.finalizedEvent === true || lifecycle.finalized === true
        ? "running"
        : run.status;
  const base = deriveBaseFacts(run, await projectSnapshotForRun(pool, run));
  const projectionRun: RunContextProjectionRun =
    packagedStatus === "running"
      ? {
          status: "running",
          result: {
            ...(base.ref ? { baseRef: base.ref } : {}),
            ...(base.commit ? { baseCommit: base.commit } : {}),
          },
        }
      : { status: packagedStatus, result: run.result };
  return buildRunContextFacts(pool, run, {
    artifactsBefore: event.created_at,
    attemptsBefore: { createdAt: event.created_at, id: event.id },
    attemptsStatus: packagedStatus,
    projectionRun,
  });
}

export function contextMetadata(input: {
  version: number;
  checksum: string;
  maxBytes?: number;
  packagedStatus?: RunStatus;
  finalized?: boolean;
  previousChecksum?: string;
}): Record<string, unknown> {
  return {
    version: input.version,
    checksum: input.checksum,
    ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
    ...(input.packagedStatus !== undefined
      ? { packagedStatus: input.packagedStatus }
      : {}),
    ...(input.finalized !== undefined ? { finalized: input.finalized } : {}),
    ...(input.previousChecksum !== undefined
      ? { previousChecksum: input.previousChecksum }
      : {}),
  };
}

export async function persistRunContext(
  pool: Pool,
  runId: string,
  input: {
    content: string;
    checksum: string;
    version: number;
    path?: string;
    maxBytes?: number;
    packagedStatus?: RunStatus;
  },
): Promise<{ record: ArtifactRecord; created: boolean }> {
  if (!Number.isInteger(input.version) || input.version < 1)
    throw new StoreError("context-rejected", "invalid run context version");
  if (
    input.maxBytes !== undefined &&
    (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0)
  )
    throw new StoreError("context-rejected", "invalid max bytes");
  const id = crypto.randomUUID();
  const metadata = contextMetadata({
    version: input.version,
    checksum: input.checksum,
    maxBytes: input.maxBytes,
    packagedStatus: input.packagedStatus,
  });
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `context:${runId}`,
    ]);
    const existing = await client.query(
      `SELECT * FROM artifacts
         WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
         FOR UPDATE`,
      [runId, RUN_CONTEXT_KIND],
    );
    const existingRow = existing.rows[0];
    const packagedEvents = await client.query(
      `SELECT id,data FROM events
         WHERE run_id=$1 AND type='context.packaged'
         ORDER BY created_at ASC, id ASC`,
      [runId],
    );
    if (existingRow) {
      const eventRow =
        packagedEvents.rows.length === 1 ? packagedEvents.rows[0] : null;
      const data =
        eventRow && isPlainObject(eventRow.data) ? eventRow.data : null;
      const consistent =
        data !== null &&
        data.checksum === existingRow.checksum &&
        data.artifactId === existingRow.id &&
        typeof data.version === "number" &&
        Number.isInteger(data.version) &&
        data.version >= 1 &&
        data.bytes ===
          new TextEncoder().encode(existingRow.content ?? "").length;
      if (!consistent) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "context-conflict",
          "run context lifecycle event inconsistent with artifact",
        );
      }
      if (
        existingRow.content === input.content &&
        existingRow.checksum === input.checksum
      ) {
        await client.query("COMMIT");
        return { record: mapArtifact(existingRow), created: false };
      }
      await client.query("ROLLBACK");
      throw new StoreError(
        "context-conflict",
        "run context already persisted with different content",
      );
    }
    if (packagedEvents.rows.length > 0) {
      await client.query("ROLLBACK");
      throw new StoreError("context-missing", "run context artifact missing");
    }
    const inserted = await client.query(
      `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata, content)
         SELECT $1,$2,$3,$4,$5,$6,$7
         FROM runs WHERE id=$2 AND length($7::text)>0
         AND encode(sha256(convert_to($7,'UTF8')),'hex')=$5
         ON CONFLICT (run_id,kind) WHERE content IS NOT NULL DO NOTHING
         RETURNING *`,
      [
        id,
        runId,
        RUN_CONTEXT_KIND,
        input.path ?? "run-context.json",
        input.checksum,
        metadata,
        input.content,
      ],
    );
    if (inserted.rows[0]) {
      const record = mapArtifact(inserted.rows[0]);
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
        [
          runId,
          "context.packaged",
          {
            version: input.version,
            checksum: input.checksum,
            artifactId: record.id,
            bytes: new TextEncoder().encode(input.content).length,
          },
        ],
      );
      await client.query("COMMIT");
      return { record, created: true };
    }
    await client.query("ROLLBACK");
    throw new StoreError("context-rejected", "run context rejected");
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function finalizeRunContext(
  pool: Pool,
  runId: string,
  input: {
    content: string;
    checksum: string;
    version: number;
    previousChecksum: string;
    maxBytes?: number;
  },
): Promise<{ record: ArtifactRecord; updated: boolean }> {
  if (!Number.isInteger(input.version) || input.version < 1)
    throw new StoreError("context-rejected", "invalid run context version");
  if (
    input.maxBytes !== undefined &&
    (!Number.isSafeInteger(input.maxBytes) || input.maxBytes <= 0)
  )
    throw new StoreError("context-rejected", "invalid max bytes");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `context:${runId}`,
    ]);
    const existing = await client.query(
      `SELECT * FROM artifacts
         WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
         FOR UPDATE`,
      [runId, RUN_CONTEXT_KIND],
    );
    const existingRow = existing.rows[0];
    if (!existingRow) {
      await client.query("ROLLBACK");
      throw new StoreError("context-missing", "run context artifact missing");
    }
    if (existingRow.checksum !== input.previousChecksum) {
      await client.query("ROLLBACK");
      throw new StoreError("context-conflict", "run context changed");
    }
    const packaged = await client.query(
      `SELECT id,data FROM events
         WHERE run_id=$1 AND type='context.packaged'
         ORDER BY created_at ASC, id ASC`,
      [runId],
    );
    const packagedRow = packaged.rows.length === 1 ? packaged.rows[0] : null;
    const packagedData =
      packagedRow && isPlainObject(packagedRow.data) ? packagedRow.data : null;
    if (
      !packagedData ||
      packagedData.checksum !== input.previousChecksum ||
      packagedData.artifactId !== existingRow.id ||
      typeof packagedData.version !== "number" ||
      !Number.isInteger(packagedData.version) ||
      packagedData.version < 1
    ) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "context-conflict",
        "run context packaging history inconsistent",
      );
    }
    const finalized = await client.query(
      `SELECT 1 FROM events WHERE run_id=$1 AND type='context.finalized' LIMIT 1`,
      [runId],
    );
    if (finalized.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "context-already-finalized",
        "run context already finalized",
      );
    }
    const existingMetadata = isPlainObject(existingRow.metadata)
      ? existingRow.metadata
      : {};
    const inheritedMaxBytes =
      typeof existingMetadata.maxBytes === "number" &&
      Number.isSafeInteger(existingMetadata.maxBytes) &&
      existingMetadata.maxBytes > 0
        ? existingMetadata.maxBytes
        : undefined;
    const metadata = {
      ...existingMetadata,
      ...contextMetadata({
        version: input.version,
        checksum: input.checksum,
        maxBytes: input.maxBytes ?? inheritedMaxBytes,
        finalized: true,
        previousChecksum: input.previousChecksum,
      }),
    };
    const updated = await client.query(
      `UPDATE artifacts
         SET content=$2, checksum=$3, metadata=$4
         WHERE id=$1 AND run_id=$5 AND kind=$6 AND checksum=$7
         AND encode(sha256(convert_to($2,'UTF8')),'hex')=$3
         RETURNING *`,
      [
        existingRow.id,
        input.content,
        input.checksum,
        metadata,
        runId,
        RUN_CONTEXT_KIND,
        input.previousChecksum,
      ],
    );
    if (!updated.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("context-conflict", "run context changed");
    }
    const record = mapArtifact(updated.rows[0]);
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
      [
        runId,
        "context.finalized",
        {
          version: input.version,
          checksum: input.checksum,
          previousChecksum: input.previousChecksum,
          artifactId: record.id,
          bytes: new TextEncoder().encode(input.content).length,
        },
      ],
    );
    await client.query("COMMIT");
    return { record, updated: true };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function getRunContextLifecycle(
  pool: Pool,
  runId: string,
): Promise<RunContextLifecycle> {
  const result = await pool.query(
    `SELECT type,data FROM events
       WHERE run_id=$1 AND type IN ('context.packaged','context.finalized')
       ORDER BY created_at ASC, id ASC`,
    [runId],
  );
  let packagedChecksum: string | null = null;
  let finalizedChecksum: string | null = null;
  let previousChecksum: string | null = null;
  let packagedEvent = false;
  let finalizedEvent = false;
  let malformed = false;
  let packagedCount = 0;
  let finalizedCount = 0;
  let packagedArtifactId: string | null = null;
  let packagedVersion: number | null = null;
  let packagedBytes: number | null = null;
  let finalizedArtifactId: string | null = null;
  let finalizedVersion: number | null = null;
  let finalizedBytes: number | null = null;
  const checksumPattern = /^[a-f0-9]{64}$/;
  for (const row of result.rows) {
    const data = isPlainObject(row.data) ? row.data : {};
    if (row.type === "context.packaged") {
      packagedEvent = true;
      packagedCount += 1;
      if (
        typeof data.checksum === "string" &&
        checksumPattern.test(data.checksum) &&
        typeof data.version === "number" &&
        Number.isInteger(data.version) &&
        data.version >= 1 &&
        typeof data.artifactId === "string" &&
        data.artifactId.length > 0 &&
        typeof data.bytes === "number" &&
        Number.isSafeInteger(data.bytes) &&
        data.bytes >= 0 &&
        packagedChecksum === null
      ) {
        packagedChecksum = data.checksum;
        packagedArtifactId = data.artifactId;
        packagedVersion = data.version;
        packagedBytes = data.bytes;
      } else {
        malformed = true;
      }
    }
    if (row.type === "context.finalized") {
      finalizedEvent = true;
      finalizedCount += 1;
      if (
        typeof data.checksum === "string" &&
        checksumPattern.test(data.checksum) &&
        typeof data.previousChecksum === "string" &&
        checksumPattern.test(data.previousChecksum) &&
        typeof data.version === "number" &&
        Number.isInteger(data.version) &&
        data.version >= 1 &&
        typeof data.artifactId === "string" &&
        data.artifactId.length > 0 &&
        typeof data.bytes === "number" &&
        Number.isSafeInteger(data.bytes) &&
        data.bytes >= 0 &&
        finalizedChecksum === null
      ) {
        finalizedChecksum = data.checksum;
        previousChecksum = data.previousChecksum;
        finalizedArtifactId = data.artifactId;
        finalizedVersion = data.version;
        finalizedBytes = data.bytes;
      } else {
        malformed = true;
      }
    }
  }
  if (packagedCount > 1 || finalizedCount > 1) malformed = true;
  if (
    finalizedChecksum !== null &&
    (packagedChecksum === null || previousChecksum !== packagedChecksum)
  )
    malformed = true;
  return {
    packagedChecksum,
    finalizedChecksum,
    previousChecksum,
    finalized: finalizedChecksum !== null,
    packagedEvent,
    finalizedEvent,
    malformed,
    packagedArtifactId,
    packagedVersion,
    packagedBytes,
    finalizedArtifactId,
    finalizedVersion,
    finalizedBytes,
  };
}

export async function getRunContextArtifact(
  pool: Pool,
  runId: string,
): Promise<RunContextArtifactRecord | null> {
  const result = await pool.query(
    `SELECT id,run_id,kind,path,checksum,metadata,content,created_at
       FROM artifacts WHERE run_id=$1 AND kind=$2
       ORDER BY created_at DESC LIMIT 1`,
    [runId, RUN_CONTEXT_KIND],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    ...mapArtifact(row),
    content: typeof row.content === "string" ? row.content : null,
  };
}

export async function listArtifacts(
  pool: Pool,
  runId: string,
): Promise<ArtifactRecord[]> {
  if (!isUuidValue(runId)) return [];
  const result = await pool.query(
    "SELECT * FROM artifacts WHERE run_id = $1 ORDER BY created_at",
    [runId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    runId: row.run_id,
    kind: row.kind,
    path: row.path,
    checksum: row.checksum,
    metadata: row.metadata,
    createdAt: row.created_at,
  }));
}

/** What the Run needs from its predecessor, or null when it has none. */
export async function getRunCheckpoint(
  pool: Pool,
  runId: string,
): Promise<RunCheckpoint | null> {
  if (!isUuidValue(runId)) return null;
  const result = await pool.query(
    `SELECT previous.id, run.lineage_kind, previous.status, previous.error,
            (SELECT content FROM artifacts
              WHERE run_id=previous.id AND kind='report' AND content IS NOT NULL
                AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')
              ORDER BY created_at DESC LIMIT 1) AS report
       FROM runs run JOIN runs previous ON previous.id=run.previous_run_id
      WHERE run.id=$1`,
    [runId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return {
    runId: row.id,
    lineageKind: row.lineage_kind ?? "retry",
    status: row.status,
    error: row.error,
    report: row.report,
  };
}
