import crypto from "node:crypto";
import type { PoolClient, QueryResultRow } from "pg";
import {
  PROOF_KINDS,
  PROOF_STALE_REASONS,
  compareProofToBase,
  isGitCommitSha,
  isPlainObject,
  parseCodeDeliveryArtifact,
  parseIntegrationValidationArtifact,
  parseReviewArtifact,
  type IntegrationValidationVerdict,
  type ProofKind,
  type ProofStaleReason,
  type ProofValidityState,
} from "@software-factory/core";
import {
  invalidateVisualReviewsForBaseInTransaction,
  type RunVisualReviewRecord,
} from "./visual-reviews";

export interface ProofEvidenceEntry {
  kind: string;
  checksum: string;
}

export interface ProofRecord {
  id: string;
  runId: string;
  projectId: string;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  evidence: ProofEvidenceEntry[];
  validity: ProofValidityState;
  staleReason: ProofStaleReason | null;
  staleDetails: Record<string, unknown>;
  invalidatedAt: string | null;
  invalidatedByCommit: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectBaseSnapshot {
  ref: string;
  commit: string;
  observedAt: string;
}

export interface ProjectBaseObservationInput {
  projectId: string;
  ref: string;
  commit: string;
  /**
   * Commit recorded before the remote was read. When another observer has
   * recorded a different one since, this observation is old and is dropped.
   */
  previousCommit?: string | null;
}

export interface ProjectBaseObservationResult {
  projectId: string;
  base: ProjectBaseSnapshot;
  previousBase: { ref: string; commit: string } | null;
  changed: boolean;
  invalidated: ProofRecord[];
  invalidatedVisualReviews?: RunVisualReviewRecord[];
}

function toIsoTimestamp(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return String(value);
}

function normalizeStaleReason(value: unknown): ProofStaleReason | null {
  return typeof value === "string" &&
    (PROOF_STALE_REASONS as readonly string[]).includes(value)
    ? (value as ProofStaleReason)
    : null;
}

export function rowToProof(row: QueryResultRow): ProofRecord {
  const evidence = Array.isArray(row.evidence)
    ? row.evidence.filter(
        (entry: unknown): entry is ProofEvidenceEntry =>
          isPlainObject(entry) &&
          typeof entry.kind === "string" &&
          typeof entry.checksum === "string",
      )
    : [];
  const kind = (PROOF_KINDS as readonly string[]).includes(row.kind)
    ? (row.kind as ProofKind)
    : "delivery";
  return {
    id: String(row.id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    kind,
    baseRef: String(row.base_ref),
    baseCommit: String(row.base_commit),
    evaluatedCommit: String(row.evaluated_commit),
    evidence,
    validity: row.validity === "stale" ? "stale" : "current",
    staleReason: normalizeStaleReason(row.stale_reason),
    staleDetails: isPlainObject(row.stale_details)
      ? row.stale_details
      : {},
    invalidatedAt: row.invalidated_at
      ? toIsoTimestamp(row.invalidated_at)
      : null,
    invalidatedByCommit:
      typeof row.invalidated_by_commit === "string"
        ? row.invalidated_by_commit
        : null,
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
  };
}

async function insertProofEvent(
  client: PoolClient,
  input: {
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [input.runId, input.type, input.data, input.idempotencyKey],
  );
}

interface VerifiedArtifactEvidence {
  kind: string;
  checksum: string;
}

async function loadVerifiedProofEvidence(
  client: PoolClient,
  runId: string,
): Promise<VerifiedArtifactEvidence[]> {
  const result = await client.query(
    `SELECT kind, checksum FROM artifacts
     WHERE run_id = $1
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')
       AND kind IN ('report', 'run-summary', 'code-delivery', 'decomposition', 'review', 'integration-validation')
     ORDER BY kind`,
    [runId],
  );
  return result.rows.map((row) => ({
    kind: String(row.kind),
    checksum: String(row.checksum),
  }));
}

interface RunProofSource {
  id: string;
  project_id: string;
  task: string;
  base_ref: unknown;
  base_commit: unknown;
  result: unknown;
}

async function resolveProofFacts(
  client: PoolClient,
  run: RunProofSource,
): Promise<{
  projectId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  projectBase: { ref: string; commit: string } | null;
  validationVerdict?: IntegrationValidationVerdict | null;
} | null> {
  const project = await client.query(
    `SELECT base_branch, base_ref, base_commit, base_observed_at
     FROM projects WHERE id = $1`,
    [run.project_id],
  );
  const projectRow = project.rows[0];
  const projectBase =
    projectRow &&
    typeof projectRow.base_ref === "string" &&
    projectRow.base_ref.length > 0 &&
    isGitCommitSha(projectRow.base_commit)
      ? {
          ref: projectRow.base_ref,
          commit: projectRow.base_commit,
          observedAt: projectRow.base_observed_at
            ? toIsoTimestamp(projectRow.base_observed_at)
            : new Date(0).toISOString(),
        }
      : null;
  const result = isPlainObject(run.result) ? run.result : {};
  const baseRef =
    typeof run.base_ref === "string" && run.base_ref.length > 0
      ? run.base_ref
      : typeof result.baseRef === "string" && result.baseRef.length > 0
        ? result.baseRef
        : typeof projectRow?.base_branch === "string" && projectRow.base_branch
          ? `refs/remotes/origin/${projectRow.base_branch}`
          : null;
  const baseCommit = isGitCommitSha(run.base_commit)
    ? run.base_commit
    : isGitCommitSha(result.baseCommit)
      ? result.baseCommit
      : null;
  if (!baseRef || !baseCommit) return null;

  let evaluatedCommit: string | null = null;
  const deliveryArtifact = await client.query(
    `SELECT content FROM artifacts
     WHERE run_id = $1 AND kind = 'code-delivery'
       AND content IS NOT NULL
       AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
    [run.id],
  );
  if (typeof deliveryArtifact.rows[0]?.content === "string") {
    const parsed = parseCodeDeliveryArtifact(
      deliveryArtifact.rows[0].content,
    );
    if (
      parsed.ok &&
      parsed.contract.runId === run.id &&
      parsed.contract.baseSha === baseCommit
    )
      evaluatedCommit = parsed.contract.commitSha;
  }
  if (run.task === "automated-review") {
    const reviewArtifact = await client.query(
      `SELECT content FROM artifacts
       WHERE run_id = $1 AND kind = 'review'
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
      [run.id],
    );
    if (typeof reviewArtifact.rows[0]?.content === "string") {
      const parsedReview = parseReviewArtifact(
        reviewArtifact.rows[0].content,
      );
      if (
        parsedReview.ok &&
        parsedReview.review.reviewer.runId === run.id &&
        isGitCommitSha(parsedReview.review.baseCommit) &&
        isGitCommitSha(parsedReview.review.evaluatedCommit) &&
        parsedReview.review.baseRef.length > 0
      ) {
        return {
          projectId: run.project_id,
          baseRef: parsedReview.review.baseRef,
          baseCommit: parsedReview.review.baseCommit,
          evaluatedCommit: parsedReview.review.evaluatedCommit,
          projectBase: projectBase
            ? { ref: projectBase.ref, commit: projectBase.commit }
            : null,
        };
      }
    }
  }
  let validationVerdict: IntegrationValidationVerdict | null = null;
  if (run.task === "integration-validation") {
    const validationArtifact = await client.query(
      `SELECT content FROM artifacts
       WHERE run_id = $1 AND kind = 'integration-validation'
         AND content IS NOT NULL
         AND checksum = encode(sha256(convert_to(content, 'UTF8')), 'hex')`,
      [run.id],
    );
    if (typeof validationArtifact.rows[0]?.content === "string") {
      const parsedValidation = parseIntegrationValidationArtifact(
        validationArtifact.rows[0].content,
      );
      if (
        parsedValidation.ok &&
        parsedValidation.validation.validationRunId === run.id &&
        isGitCommitSha(parsedValidation.validation.baseCommit) &&
        isGitCommitSha(parsedValidation.validation.evaluatedCommit) &&
        parsedValidation.validation.baseRef.length > 0
      )
        return {
          projectId: run.project_id,
          baseRef: parsedValidation.validation.baseRef,
          baseCommit: parsedValidation.validation.baseCommit,
          evaluatedCommit: parsedValidation.validation.evaluatedCommit,
          projectBase: projectBase
            ? { ref: projectBase.ref, commit: projectBase.commit }
            : null,
          validationVerdict: parsedValidation.validation.verdict,
        };
    }
  }
  if (!evaluatedCommit && isGitCommitSha(result.commitSha))
    evaluatedCommit = result.commitSha;
  if (!evaluatedCommit)
    evaluatedCommit = baseCommit;
  return {
    projectId: run.project_id,
    baseRef,
    baseCommit,
    evaluatedCommit,
    projectBase: projectBase
      ? { ref: projectBase.ref, commit: projectBase.commit }
      : null,
    validationVerdict,
  };
}

function proofKindsForTask(task: string): ProofKind[] {
  const kinds: ProofKind[] = ["delivery", "verification"];
  if (task === "automated-review") kinds.push("review");
  if (task === "integration-validation") kinds.push("validation");
  return kinds;
}

export async function recordTerminalRunProofs(
  client: PoolClient,
  run: QueryResultRow,
): Promise<ProofRecord[]> {
  const source: RunProofSource = {
    id: String(run.id),
    project_id: String(run.project_id),
    task: String(run.task),
    base_ref: run.base_ref,
    base_commit: run.base_commit,
    result: run.result,
  };
  const evidence = await loadVerifiedProofEvidence(client, source.id);
  const evidenceKinds = new Set(evidence.map((entry) => entry.kind));
  if (!evidenceKinds.has("report") || !evidenceKinds.has("run-summary"))
    return [];
  const facts = await resolveProofFacts(client, source);
  if (!facts) return [];
  const projectBase = facts.projectBase;

  const created: ProofRecord[] = [];
  const kinds = proofKindsForTask(source.task).filter(
    (kind) =>
      !(
        source.task === "integration-validation" &&
        kind === "validation" &&
        facts.validationVerdict !== "valid"
      ),
  );
  for (const kind of kinds) {
    const comparison = projectBase
      ? compareProofToBase(
          { baseRef: facts.baseRef, baseCommit: facts.baseCommit },
          projectBase,
        )
      : null;
    const stale = comparison?.stale === true;
    const staleReason = comparison?.staleReason ?? null;
    const staleDetails = stale
      ? {
          previousBaseRef: facts.baseRef,
          previousBaseCommit: facts.baseCommit,
          currentBaseRef: comparison!.currentBase.ref,
          currentBaseCommit: comparison!.currentBase.commit,
        }
      : {};
    const inserted = await client.query(
      `INSERT INTO run_proofs
        (id, run_id, project_id, kind, base_ref, base_commit, evaluated_commit,
         evidence, validity, stale_reason, stale_details, invalidated_at,
         invalidated_by_commit)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11::jsonb,
         CASE WHEN $9 = 'stale' THEN now() END,
         CASE WHEN $9 = 'stale' THEN $12 END)
       ON CONFLICT (run_id, kind) DO NOTHING
       RETURNING *`,
      [
        crypto.randomUUID(),
        source.id,
        facts.projectId,
        kind,
        facts.baseRef,
        facts.baseCommit,
        facts.evaluatedCommit,
        JSON.stringify(evidence),
        stale ? "stale" : "current",
        staleReason,
        JSON.stringify(staleDetails),
        comparison?.currentBase.commit ?? null,
      ],
    );
    if (!inserted.rows[0]) continue;
    const record = rowToProof(inserted.rows[0]);
    await insertProofEvent(client, {
      runId: record.runId,
      type: "proof.recorded",
      data: {
        proofId: record.id,
        runId: record.runId,
        projectId: record.projectId,
        kind: record.kind,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        validity: record.validity,
        staleReason: record.staleReason,
        evidence: record.evidence,
      },
      idempotencyKey: `proof:${record.runId}:${record.kind}:recorded`,
    });
    if (record.validity === "stale") {
      await insertProofEvent(client, {
        runId: record.runId,
        type: "proof.invalidated",
        data: {
          proofId: record.id,
          runId: record.runId,
          projectId: record.projectId,
          kind: record.kind,
          reason: record.staleReason,
          baseRef: record.baseRef,
          baseCommit: record.baseCommit,
          evaluatedCommit: record.evaluatedCommit,
          currentBaseRef: comparison?.currentBase.ref ?? null,
          currentBaseCommit: comparison?.currentBase.commit ?? null,
          invalidatedByCommit: record.invalidatedByCommit,
        },
        idempotencyKey: `proof:${record.id}:invalidated:${comparison?.currentBase.ref ?? "none"}:${comparison?.currentBase.commit ?? "none"}`,
      });
    }
    created.push(record);
  }
  return created;
}

export async function observeProjectBaseInTransaction(
  client: PoolClient,
  input: ProjectBaseObservationInput,
): Promise<ProjectBaseObservationResult | null> {
  if (
    typeof input.ref !== "string" ||
    !/^[^\s\x00-\x1f\x7f]+$/.test(input.ref)
  )
    throw new Error("invalid project base ref");
  if (!isGitCommitSha(input.commit))
    throw new Error("invalid project base commit");
  const projectResult = await client.query(
    "SELECT * FROM projects WHERE id = $1 FOR UPDATE",
    [input.projectId],
  );
  const projectRow = projectResult.rows[0];
  if (!projectRow) return null;
  const previousBase =
    typeof projectRow.base_ref === "string" &&
    projectRow.base_ref.length > 0 &&
    isGitCommitSha(projectRow.base_commit)
      ? {
          ref: projectRow.base_ref as string,
          commit: projectRow.base_commit as string,
        }
      : null;
  if (
    previousBase &&
    input.previousCommit !== undefined &&
    input.previousCommit !== previousBase.commit
  )
    return {
      projectId: input.projectId,
      base: {
        ...previousBase,
        observedAt: toIsoTimestamp(projectRow.base_observed_at ?? new Date()),
      },
      previousBase,
      changed: false,
      invalidated: [],
    };
  const changed =
    previousBase === null ||
    previousBase.ref !== input.ref ||
    previousBase.commit !== input.commit;
  const updated = await client.query(
    `UPDATE projects
     SET base_ref = $2, base_commit = $3, base_observed_at = now()
     WHERE id = $1
     RETURNING base_observed_at`,
    [input.projectId, input.ref, input.commit],
  );
  const base: ProjectBaseSnapshot = {
    ref: input.ref,
    commit: input.commit,
    observedAt: toIsoTimestamp(updated.rows[0]?.base_observed_at ?? new Date()),
  };
  if (previousBase && changed) {
    const previousObservedAt =
      projectRow.base_observed_at !== null &&
      projectRow.base_observed_at !== undefined
        ? toIsoTimestamp(projectRow.base_observed_at)
        : "none";
    await insertProofEvent(client, {
      runId: null,
      type: "project.base-advanced",
      data: {
        projectId: input.projectId,
        baseRef: input.ref,
        previousBaseRef: previousBase.ref,
        previousBaseCommit: previousBase.commit,
        baseCommit: input.commit,
      },
      idempotencyKey: `project-base:${input.projectId}:${previousBase.ref}:${previousBase.commit}:${input.ref}:${input.commit}:${previousObservedAt}`,
    });
  }
  const mismatched = await client.query(
    `SELECT * FROM run_proofs
     WHERE project_id = $1
       AND validity = 'current'
       AND (base_ref <> $2 OR base_commit <> $3)
     ORDER BY created_at, id
     FOR UPDATE`,
    [input.projectId, input.ref, input.commit],
  );
  const invalidated: ProofRecord[] = [];
  for (const proofRow of mismatched.rows) {
    const proof = rowToProof(proofRow);
    const comparison = compareProofToBase(proof, {
      ref: input.ref,
      commit: input.commit,
    });
    if (!comparison.stale) continue;
    const staleDetails = {
      previousBaseRef: proof.baseRef,
      previousBaseCommit: proof.baseCommit,
      currentBaseRef: input.ref,
      currentBaseCommit: input.commit,
    };
    const updatedProof = await client.query(
      `UPDATE run_proofs
       SET validity = 'stale',
           stale_reason = $2,
           stale_details = $3::jsonb,
           invalidated_at = now(),
           invalidated_by_commit = $4,
           updated_at = now()
       WHERE id = $1 AND validity = 'current'
       RETURNING *`,
      [
        proof.id,
        comparison.staleReason,
        JSON.stringify(staleDetails),
        input.commit,
      ],
    );
    if (!updatedProof.rows[0]) continue;
    const record = rowToProof(updatedProof.rows[0]);
    await insertProofEvent(client, {
      runId: record.runId,
      type: "proof.invalidated",
      data: {
        proofId: record.id,
        runId: record.runId,
        projectId: record.projectId,
        kind: record.kind,
        reason: record.staleReason,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        currentBaseRef: input.ref,
        currentBaseCommit: input.commit,
        invalidatedByCommit: input.commit,
      },
      idempotencyKey: `proof:${record.id}:invalidated:${input.ref}:${input.commit}`,
    });
    invalidated.push(record);
  }
  const invalidatedVisualReviews =
    await invalidateVisualReviewsForBaseInTransaction(client, {
      projectId: input.projectId,
      ref: input.ref,
      commit: input.commit,
    });
  return {
    projectId: input.projectId,
    base,
    previousBase,
    changed,
    invalidated,
    invalidatedVisualReviews,
  };
}
