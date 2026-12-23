import type { Pool, QueryResultRow } from "pg";
import {
  CODE_DELIVERY_ARTIFACT_KIND,
  evaluateVisualCaptureCoverage,
  isGitCommitSha,
  isPlainObject,
  parseCodeDeliveryArtifact,
  taskChangeNature,
  type TaskKind,
  validateApprovedReference,
  validateVisualCaptureContract,
  validateVisualEvidence,
  validateVisualEvidenceAgainstContract,
  validateVisualEvidenceThumbnail,
  VISUAL_EVIDENCE_THUMBNAIL_KIND,
  visualEvidenceChecksum,
} from "@software-factory/core";
import {
  approvedReferenceEventData,
  type ApprovedReferenceListFilter,
  approvedReferenceMetadata,
  type ApprovedReferenceOriginalRecord,
  type ApprovedReferenceRecord,
  rowToApprovedReference,
} from "./approved-reference";
import { lockResourceAuthority } from "./reservations";
import {
  hasCapacityAuthority,
  hasResourceAuthority,
  parseStoredVisualCaptureContract,
} from "./run-records";
import { StoreError } from "./store-error";
import {
  rowToVisualEvidence,
  rowToVisualEvidenceDerivative,
  type VisualEvidenceDerivativeContent,
  visualEvidenceDerivativeEventData,
  visualEvidenceDerivativeMetadata,
  type VisualEvidenceDerivativeRecord,
  visualEvidenceEventData,
  visualEvidenceMetadata,
  type VisualEvidenceOriginalRecord,
  type VisualEvidenceRecord,
} from "./visual-evidence";
import { invalidateVisualReviewsForReferenceInTransaction } from "./visual-reviews";

interface QueryRunner {
  query(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: Record<string, any>[] }>;
}

async function resolveVisualEvidenceBinding(
  client: QueryRunner,
  runRow: {
    id: string;
    task?: unknown;
    base_ref?: unknown;
    base_commit?: unknown;
    result?: unknown;
  },
): Promise<{
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
} | null> {
  const result = isPlainObject(runRow.result) ? runRow.result : {};
  const baseRef =
    typeof runRow.base_ref === "string" && runRow.base_ref.length > 0
      ? runRow.base_ref
      : typeof result.baseRef === "string" && result.baseRef.length > 0
        ? result.baseRef
        : null;
  const baseCommit = isGitCommitSha(runRow.base_commit)
    ? runRow.base_commit
    : isGitCommitSha(result.baseCommit)
      ? result.baseCommit
      : null;
  if (!baseRef || !baseCommit) return null;
  let evaluatedCommit: string | null = null;
  const artifact = await client.query(
    `SELECT content FROM artifacts
       WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
         AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [runRow.id, CODE_DELIVERY_ARTIFACT_KIND],
  );
  const content = artifact.rows[0]?.content;
  if (typeof content === "string") {
    const parsed = parseCodeDeliveryArtifact(content);
    if (
      parsed.ok &&
      parsed.contract.runId === runRow.id &&
      parsed.contract.baseSha === baseCommit
    )
      evaluatedCommit = parsed.contract.commitSha;
  }
  if (!evaluatedCommit)
    evaluatedCommit = isGitCommitSha(result.commitSha)
      ? result.commitSha
      : null;
  if (
    !evaluatedCommit &&
    isPlainObject(result.codeDelivery) &&
    isGitCommitSha(result.codeDelivery.commitSha)
  )
    evaluatedCommit = result.codeDelivery.commitSha;
  if (
    !evaluatedCommit &&
    typeof runRow.task === "string" &&
    taskChangeNature(runRow.task as TaskKind) !== "write"
  )
    evaluatedCommit = baseCommit;
  if (!evaluatedCommit) return null;
  return { baseRef, baseCommit, evaluatedCommit };
}

export async function storedVisualCaptureCoverage(
  client: QueryRunner,
  runRow: QueryResultRow,
): Promise<
  { ok: true } | { ok: false; reasons: string[]; missingScenarios: string[] }
> {
  if (
    runRow.visual_capture_contract === null ||
    runRow.visual_capture_contract === undefined
  )
    return { ok: true };
  const parsed = validateVisualCaptureContract(runRow.visual_capture_contract);
  if (!parsed.ok) {
    return {
      ok: false,
      reasons: ["contract-mismatch"],
      missingScenarios: [],
    };
  }
  const rows = await client.query(
    `SELECT * FROM visual_evidence WHERE run_id=$1 ORDER BY created_at, id`,
    [runRow.id],
  );
  const records = rows.rows.map((row: QueryResultRow) =>
    rowToVisualEvidence(row),
  );
  const binding = await resolveVisualEvidenceBinding(client, {
    id: String(runRow.id),
    task: runRow.task,
    base_ref: runRow.base_ref,
    base_commit: runRow.base_commit,
    result: runRow.result,
  });
  const coverage = evaluateVisualCaptureCoverage(
    parsed.contract,
    records,
    binding ? { expected: { runId: String(runRow.id), ...binding } } : {},
  );
  if (coverage.ok) return { ok: true };
  return {
    ok: false,
    reasons: coverage.reasons,
    missingScenarios: coverage.missing.map((scenario) => scenario.scenario),
  };
}

export async function recordVisualEvidenceBatch(
  pool: Pool,
  input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    captures: Array<{ metadata: unknown; bytes: Uint8Array }>;
  },
): Promise<VisualEvidenceRecord[]> {
  if (!Array.isArray(input.captures) || input.captures.length === 0) {
    throw new StoreError(
      "visual-evidence-rejected",
      "visual evidence rejected",
    );
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await lockResourceAuthority(client);
    const runResult = await client.query(
      `SELECT r.* FROM runs r
         WHERE r.id::text=$1 AND r.assigned_runner=$2 AND r.status='running'
           AND r.fencing_token=$3::bigint
           AND ${hasResourceAuthority("r")}
           AND ${hasCapacityAuthority("r")}
         FOR UPDATE OF r`,
      [input.runId, input.runnerId, input.fencingToken],
    );
    const runRow = runResult.rows[0];
    if (!runRow) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-rejected",
        "visual evidence rejected",
      );
    }
    const binding = await resolveVisualEvidenceBinding(client, runRow);
    if (!binding) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-rejected",
        "invalid visual evidence: binding-mismatch",
      );
    }
    const hasContract =
      runRow.visual_capture_contract !== null &&
      runRow.visual_capture_contract !== undefined;
    const contract = hasContract
      ? parseStoredVisualCaptureContract(runRow.visual_capture_contract)
      : null;
    if (hasContract && !contract) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-rejected",
        "invalid visual evidence: contract-mismatch",
      );
    }
    const records: VisualEvidenceRecord[] = [];
    for (const capture of input.captures) {
      const bytes = Buffer.isBuffer(capture.bytes)
        ? capture.bytes
        : Buffer.from(capture.bytes);
      const validation = validateVisualEvidence(
        { metadata: capture.metadata, bytes },
        { expected: { runId: String(runRow.id), ...binding } },
      );
      if (!validation.ok) {
        await client.query("ROLLBACK");
        throw new StoreError("visual-evidence-rejected", validation.error);
      }
      if (contract) {
        const match = validateVisualEvidenceAgainstContract(
          validation.metadata,
          contract,
        );
        if (!match.ok) {
          await client.query("ROLLBACK");
          throw new StoreError(
            "visual-evidence-rejected",
            match.error ?? "invalid visual evidence: contract-mismatch",
          );
        }
      }
      const metadata = validation.metadata;
      const existing = await client.query(
        `SELECT *, (metadata = $7::jsonb) AS same_metadata
           FROM visual_evidence
           WHERE run_id=$1 AND checksum=$2 AND scenario=$3 AND device_name=$4
             AND viewport_width=$5 AND viewport_height=$6
           FOR UPDATE`,
        [
          runRow.id,
          metadata.checksum,
          metadata.scenario,
          metadata.device.name,
          metadata.device.viewportWidth,
          metadata.device.viewportHeight,
          JSON.stringify(metadata),
        ],
      );
      if (existing.rows[0]) {
        if (existing.rows[0].same_metadata !== true) {
          await client.query("ROLLBACK");
          throw new StoreError(
            "visual-evidence-rejected",
            "visual evidence conflict",
          );
        }
        const storedBytes = await client.query(
          `SELECT encode(sha256(bytes),'hex') AS checksum, octet_length(bytes) AS length
             FROM visual_evidence_bytes WHERE evidence_id=$1`,
          [existing.rows[0].id],
        );
        if (
          storedBytes.rows[0]?.checksum !== metadata.checksum ||
          Number(storedBytes.rows[0]?.length) !== bytes.byteLength
        ) {
          await client.query("ROLLBACK");
          throw new StoreError(
            "visual-evidence-rejected",
            "visual evidence bytes unavailable",
          );
        }
        records.push(rowToVisualEvidence(existing.rows[0]));
        continue;
      }
      const id = crypto.randomUUID();
      const inserted = await client.query(
        `INSERT INTO visual_evidence
             (id, run_id, project_id, scenario, device_name, viewport_width, viewport_height,
              format, width, height, bytes, checksum, base_ref, base_commit,
              evaluated_commit, metadata)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16::jsonb)
           RETURNING *`,
        [
          id,
          runRow.id,
          runRow.project_id,
          metadata.scenario,
          metadata.device.name,
          metadata.device.viewportWidth,
          metadata.device.viewportHeight,
          metadata.format,
          metadata.width,
          metadata.height,
          metadata.bytes,
          metadata.checksum,
          metadata.baseRef,
          metadata.baseCommit,
          metadata.evaluatedCommit,
          JSON.stringify(metadata),
        ],
      );
      const stored = await client.query(
        `INSERT INTO visual_evidence_bytes (evidence_id, bytes, checksum)
           SELECT $1, $2::bytea, $3::text
           WHERE encode(sha256($2::bytea),'hex') = $3::text`,
        [id, bytes, metadata.checksum],
      );
      if (stored.rowCount !== 1) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "visual-evidence-rejected",
          "visual evidence bytes unavailable",
        );
      }
      const record = rowToVisualEvidence(inserted.rows[0]);
      if (visualEvidenceChecksum(bytes) !== record.checksum) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "visual-evidence-rejected",
          "invalid visual evidence: checksum-mismatch",
        );
      }
      const eventData = visualEvidenceEventData(record);
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, 'visual-evidence.recorded', $2, $3)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [runRow.id, eventData, `visual-evidence:${runRow.id}:${id}:recorded`],
      );
      await client.query(
        `INSERT INTO events (run_id, type, data, idempotency_key)
           VALUES ($1, 'visual-evidence.validated', $2, $3)
           ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
        [
          runRow.id,
          { ...eventData, validation: { ok: true, reasons: [] } },
          `visual-evidence:${runRow.id}:${id}:validated`,
        ],
      );
      records.push(record);
    }
    await client.query("COMMIT");
    return records;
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

export async function recordVisualEvidence(
  pool: Pool,
  input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    metadata: unknown;
    bytes: Uint8Array;
  },
): Promise<VisualEvidenceRecord> {
  const records = await recordVisualEvidenceBatch(pool, {
    runId: input.runId,
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    captures: [{ metadata: input.metadata, bytes: input.bytes }],
  });
  return records[0]!;
}

export async function recordVisualEvidenceDerivative(
  pool: Pool,
  input: {
    runId: string;
    evidenceId: string;
    metadata: unknown;
    bytes: Uint8Array;
  },
): Promise<VisualEvidenceDerivativeRecord> {
  const bytes = Buffer.isBuffer(input.bytes)
    ? input.bytes
    : Buffer.from(input.bytes);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const originalResult = await client.query(
      `SELECT * FROM visual_evidence
         WHERE run_id::text=$1 AND id::text=$2
         FOR UPDATE`,
      [input.runId, input.evidenceId],
    );
    const originalRow = originalResult.rows[0];
    if (!originalRow) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-derivative-rejected",
        "visual evidence not found",
      );
    }
    const originalBytes = await client.query(
      `SELECT encode(sha256(bytes),'hex') AS checksum, octet_length(bytes) AS length
         FROM visual_evidence_bytes WHERE evidence_id=$1`,
      [originalRow.id],
    );
    if (
      originalBytes.rows[0]?.checksum !== originalRow.checksum ||
      Number(originalBytes.rows[0]?.length) !== Number(originalRow.bytes)
    ) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-derivative-rejected",
        "visual evidence original unavailable",
      );
    }
    const validation = validateVisualEvidenceThumbnail(
      { metadata: input.metadata, bytes },
      { expected: { derivedFrom: String(originalRow.checksum) } },
    );
    if (!validation.ok) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-derivative-rejected",
        validation.error,
      );
    }
    const metadata = validation.metadata;
    const existing = await client.query(
      `SELECT *, (metadata = $3::jsonb) AS same_metadata
         FROM visual_evidence_derivatives
         WHERE evidence_id=$1 AND kind=$2
         FOR UPDATE`,
      [originalRow.id, metadata.kind, JSON.stringify(metadata)],
    );
    if (existing.rows[0]) {
      if (existing.rows[0].same_metadata !== true) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "visual-evidence-derivative-rejected",
          "visual evidence derivative conflict",
        );
      }
      const storedBytes = await client.query(
        `SELECT encode(sha256(bytes),'hex') AS checksum, octet_length(bytes) AS length
           FROM visual_evidence_derivative_bytes WHERE derivative_id=$1`,
        [existing.rows[0].id],
      );
      if (
        storedBytes.rows[0]?.checksum !== metadata.checksum ||
        Number(storedBytes.rows[0]?.length) !== bytes.byteLength
      ) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "visual-evidence-derivative-rejected",
          "visual evidence derivative bytes unavailable",
        );
      }
      await client.query("COMMIT");
      return rowToVisualEvidenceDerivative(existing.rows[0]);
    }
    const id = crypto.randomUUID();
    const inserted = await client.query(
      `INSERT INTO visual_evidence_derivatives
           (id, evidence_id, run_id, project_id, kind, role, derived_from,
            format, width, height, bytes, checksum, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb)
         RETURNING *`,
      [
        id,
        originalRow.id,
        originalRow.run_id,
        originalRow.project_id,
        metadata.kind,
        metadata.role,
        metadata.derivedFrom,
        metadata.format,
        metadata.width,
        metadata.height,
        metadata.bytes,
        metadata.checksum,
        JSON.stringify(metadata),
      ],
    );
    const stored = await client.query(
      `INSERT INTO visual_evidence_derivative_bytes (derivative_id, bytes, checksum)
         SELECT $1, $2::bytea, $3::text
         WHERE encode(sha256($2::bytea),'hex') = $3::text`,
      [id, bytes, metadata.checksum],
    );
    if (stored.rowCount !== 1) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-derivative-rejected",
        "visual evidence derivative bytes unavailable",
      );
    }
    const record = rowToVisualEvidenceDerivative(inserted.rows[0]);
    if (visualEvidenceChecksum(bytes) !== record.checksum) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "visual-evidence-derivative-rejected",
        "invalid visual evidence thumbnail: checksum-mismatch",
      );
    }
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES ($1, 'visual-evidence.derived', $2, $3)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        originalRow.run_id,
        visualEvidenceDerivativeEventData(record),
        `visual-evidence:${originalRow.run_id}:${originalRow.id}:derivative:${record.kind}:${record.checksum}`,
      ],
    );
    await client.query("COMMIT");
    return record;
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

export async function getVisualEvidenceDerivativeContent(
  pool: Pool,
  runId: string,
  evidenceId: string,
  kind: string = VISUAL_EVIDENCE_THUMBNAIL_KIND,
): Promise<VisualEvidenceDerivativeContent | null> {
  const result = await pool.query(
    `SELECT d.*, b.bytes AS derivative_bytes
       FROM visual_evidence_derivatives d
       JOIN visual_evidence_derivative_bytes b ON b.derivative_id = d.id
       JOIN visual_evidence v ON v.id = d.evidence_id
       WHERE v.run_id::text=$1 AND v.id::text=$2 AND d.kind=$3
         AND d.derived_from = v.checksum
         AND b.checksum = d.checksum
         AND octet_length(b.bytes) = d.bytes
         AND encode(sha256(b.bytes),'hex') = d.checksum`,
    [runId, evidenceId, kind],
  );
  const row = result.rows[0];
  if (!row) return null;
  const record = rowToVisualEvidenceDerivative(row);
  const bytes = Buffer.isBuffer(row.derivative_bytes)
    ? row.derivative_bytes
    : Buffer.from(row.derivative_bytes);
  const validation = validateVisualEvidenceThumbnail(
    { metadata: visualEvidenceDerivativeMetadata(record), bytes },
    { expected: { derivedFrom: record.derivedFrom } },
  );
  if (!validation.ok) return null;
  return {
    record: { ...record, ...validation.metadata },
    bytes,
  };
}

async function attachVisualEvidenceDerivatives(
  pool: Pool,
  records: VisualEvidenceRecord[],
): Promise<VisualEvidenceRecord[]> {
  if (records.length === 0) return records;
  const result = await pool.query(
    `SELECT * FROM visual_evidence_derivatives
       WHERE evidence_id = ANY($1::uuid[])
       ORDER BY created_at, id`,
    [records.map((record) => record.id)],
  );
  const byEvidence = new Map<string, VisualEvidenceDerivativeRecord[]>();
  for (const row of result.rows) {
    const derivative = rowToVisualEvidenceDerivative(row);
    const entries = byEvidence.get(derivative.evidenceId) ?? [];
    entries.push(derivative);
    byEvidence.set(derivative.evidenceId, entries);
  }
  return records.map((record) => ({
    ...record,
    derivatives: byEvidence.get(record.id) ?? [],
  }));
}

export async function listVisualEvidence(
  pool: Pool,
  runId?: string,
): Promise<VisualEvidenceRecord[]> {
  const result = runId
    ? await pool.query(
        `SELECT * FROM visual_evidence WHERE run_id::text=$1 ORDER BY created_at, id`,
        [runId],
      )
    : await pool.query("SELECT * FROM visual_evidence ORDER BY created_at, id");
  return attachVisualEvidenceDerivatives(
    pool,
    result.rows.map(rowToVisualEvidence),
  );
}

export async function getVisualEvidence(
  pool: Pool,
  runId: string,
  evidenceId: string,
): Promise<VisualEvidenceRecord | null> {
  const result = await pool.query(
    `SELECT * FROM visual_evidence
       WHERE run_id::text=$1 AND id::text=$2`,
    [runId, evidenceId],
  );
  if (!result.rows[0]) return null;
  const [record] = await attachVisualEvidenceDerivatives(pool, [
    rowToVisualEvidence(result.rows[0]),
  ]);
  return record ?? null;
}

export async function getVisualEvidenceOriginal(
  pool: Pool,
  runId: string,
  evidenceId: string,
): Promise<VisualEvidenceOriginalRecord | null> {
  const result = await pool.query(
    `SELECT v.*, b.bytes AS original_bytes
       FROM visual_evidence v
       JOIN visual_evidence_bytes b ON b.evidence_id = v.id
       WHERE v.run_id::text=$1 AND v.id::text=$2
         AND b.checksum = v.checksum
         AND octet_length(b.bytes) = v.bytes
         AND encode(sha256(b.bytes),'hex') = v.checksum`,
    [runId, evidenceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const record = rowToVisualEvidence(row);
  const bytes = Buffer.isBuffer(row.original_bytes)
    ? row.original_bytes
    : Buffer.from(row.original_bytes);
  const validation = validateVisualEvidence({
    metadata: visualEvidenceMetadata(record),
    bytes,
  });
  if (!validation.ok) return null;
  return {
    record: { ...record, ...validation.metadata },
    bytes,
  };
}

export async function recordApprovedReference(
  pool: Pool,
  input: {
    projectId: string;
    metadata: unknown;
    bytes: Uint8Array;
  },
): Promise<ApprovedReferenceRecord> {
  const bytes = Buffer.isBuffer(input.bytes)
    ? input.bytes
    : Buffer.from(input.bytes);
  const validation = validateApprovedReference(
    { metadata: input.metadata, bytes },
    { expectedProjectId: input.projectId },
  );
  if (!validation.ok)
    throw new StoreError("approved-reference-rejected", validation.error);
  const metadata = validation.metadata;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `approved-reference:${metadata.projectId}:${metadata.scenario}:${metadata.device.name}:${metadata.device.viewportWidth}x${metadata.device.viewportHeight}`,
    ]);
    const project = await client.query("SELECT id FROM projects WHERE id=$1", [
      metadata.projectId,
    ]);
    if (!project.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("project-not-found", "project not found");
    }
    const existing = await client.query(
      `SELECT *, (metadata = $7::jsonb) AS same_metadata
         FROM approved_references
         WHERE project_id=$1 AND scenario=$2 AND device_name=$3
           AND viewport_width=$4 AND viewport_height=$5 AND checksum=$6
         ORDER BY reference_version ASC
         FOR UPDATE`,
      [
        metadata.projectId,
        metadata.scenario,
        metadata.device.name,
        metadata.device.viewportWidth,
        metadata.device.viewportHeight,
        metadata.checksum,
        JSON.stringify(metadata),
      ],
    );
    const identical = existing.rows.find((row) => row.same_metadata === true);
    if (identical) {
      const storedBytes = await client.query(
        `SELECT encode(sha256(bytes),'hex') AS checksum, octet_length(bytes) AS length
           FROM approved_reference_bytes WHERE reference_id=$1`,
        [identical.id],
      );
      if (
        storedBytes.rows[0]?.checksum !== metadata.checksum ||
        Number(storedBytes.rows[0]?.length) !== bytes.byteLength
      ) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "approved-reference-rejected",
          "approved reference bytes unavailable",
        );
      }
      await client.query("COMMIT");
      return rowToApprovedReference(identical);
    }
    const next = await client.query(
      `SELECT COALESCE(MAX(reference_version), 0) + 1 AS next
         FROM approved_references
         WHERE project_id=$1 AND scenario=$2 AND device_name=$3
           AND viewport_width=$4 AND viewport_height=$5`,
      [
        metadata.projectId,
        metadata.scenario,
        metadata.device.name,
        metadata.device.viewportWidth,
        metadata.device.viewportHeight,
      ],
    );
    const referenceVersion = Number(next.rows[0]?.next);
    if (!Number.isSafeInteger(referenceVersion) || referenceVersion < 1) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "approved-reference-rejected",
        "approved reference version unavailable",
      );
    }
    const id = crypto.randomUUID();
    const inserted = await client.query(
      `INSERT INTO approved_references
           (id, project_id, scenario, device_name, viewport_width, viewport_height,
            reference_version, source, source_kind, format, width, height, bytes,
            checksum, metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb)
         RETURNING *`,
      [
        id,
        metadata.projectId,
        metadata.scenario,
        metadata.device.name,
        metadata.device.viewportWidth,
        metadata.device.viewportHeight,
        referenceVersion,
        metadata.source,
        metadata.sourceKind,
        metadata.format,
        metadata.width,
        metadata.height,
        metadata.bytes,
        metadata.checksum,
        JSON.stringify(metadata),
      ],
    );
    const stored = await client.query(
      `INSERT INTO approved_reference_bytes (reference_id, bytes, checksum)
         SELECT $1, $2::bytea, $3::text
         WHERE encode(sha256($2::bytea),'hex') = $3::text`,
      [id, bytes, metadata.checksum],
    );
    if (stored.rowCount !== 1) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "approved-reference-rejected",
        "approved reference bytes unavailable",
      );
    }
    const record = rowToApprovedReference(inserted.rows[0]);
    if (visualEvidenceChecksum(bytes) !== record.checksum) {
      await client.query("ROLLBACK");
      throw new StoreError(
        "approved-reference-rejected",
        "invalid approved reference: checksum-mismatch",
      );
    }
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
         VALUES (NULL, 'approved-reference.recorded', $1, $2)
         ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [
        approvedReferenceEventData(record),
        `approved-reference:${record.projectId}:${id}:recorded`,
      ],
    );
    await invalidateVisualReviewsForReferenceInTransaction(client, {
      projectId: record.projectId,
      reference: record,
    });
    await client.query("COMMIT");
    return record;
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

export async function listApprovedReferences(
  pool: Pool,
  filter: ApprovedReferenceListFilter,
): Promise<ApprovedReferenceRecord[]> {
  const conditions = ["project_id=$1"];
  const values: unknown[] = [filter.projectId];
  const push = (column: string, value: unknown) => {
    values.push(value);
    conditions.push(`${column}=$${values.length}`);
  };
  if (filter.scenario !== undefined) push("scenario", filter.scenario);
  if (filter.deviceName !== undefined) push("device_name", filter.deviceName);
  if (filter.viewportWidth !== undefined)
    push("viewport_width", filter.viewportWidth);
  if (filter.viewportHeight !== undefined)
    push("viewport_height", filter.viewportHeight);
  const result = await pool.query(
    `SELECT * FROM approved_references
       WHERE ${conditions.join(" AND ")}
       ORDER BY scenario, device_name, viewport_width, viewport_height,
                reference_version, id`,
    values,
  );
  return result.rows.map(rowToApprovedReference);
}

export async function getApprovedReference(
  pool: Pool,
  referenceId: string,
): Promise<ApprovedReferenceRecord | null> {
  const result = await pool.query(
    "SELECT * FROM approved_references WHERE id::text=$1",
    [referenceId],
  );
  return result.rows[0] ? rowToApprovedReference(result.rows[0]) : null;
}

export async function getApprovedReferenceOriginal(
  pool: Pool,
  referenceId: string,
): Promise<ApprovedReferenceOriginalRecord | null> {
  const result = await pool.query(
    `SELECT r.*, b.bytes AS original_bytes
       FROM approved_references r
       JOIN approved_reference_bytes b ON b.reference_id = r.id
       WHERE r.id::text=$1
         AND b.checksum = r.checksum
         AND octet_length(b.bytes) = r.bytes
         AND encode(sha256(b.bytes),'hex') = r.checksum`,
    [referenceId],
  );
  const row = result.rows[0];
  if (!row) return null;
  const record = rowToApprovedReference(row);
  const bytes = Buffer.isBuffer(row.original_bytes)
    ? row.original_bytes
    : Buffer.from(row.original_bytes);
  const validation = validateApprovedReference({
    metadata: approvedReferenceMetadata(record),
    bytes,
  });
  if (!validation.ok) return null;
  return { record, bytes };
}
