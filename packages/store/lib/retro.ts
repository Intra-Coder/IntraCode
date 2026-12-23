import crypto from "node:crypto";
import type { Pool, PoolClient, QueryResultRow } from "pg";
import {
  isGitCommitSha,
  isPlainObject,
  type RetroArtifactFacts,
  type RetroIntegratedDeliveryRecord,
  type RetroProofFacts,
  type RetroProposalAcceptedWork,
  type RetroProposalDecisionRecord,
  type RetroProposalDraft,
  type RetroProposalStatus,
} from "@software-factory/core";
import type { RecordOperationInput } from "./operations";
import { toIsoTimestamp } from "./timestamps";

export interface RetroProposalRecord extends RetroProposalDraft {
  id: string;
  status: RetroProposalStatus;
  createdAt: string;
  updatedAt: string;
  decidedAt?: string | null;
  decision?: RetroProposalDecisionRecord | null;
}

export interface ApplyRetroProposalDecisionInput {
  proposalId: string;
  projectId: string;
  decision: RetroProposalDecisionRecord;
  work?: RetroProposalAcceptedWork | null;
  operation: RecordOperationInput;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface ListRetroProposalsOptions {
  projectId?: string;
  status?: RetroProposalStatus | string;
  limit?: number;
}

function parseJsonObject(value: unknown): Record<string, unknown> {
  return isPlainObject(value) ? value : {};
}

export function rowToRetroProposal(row: QueryResultRow): RetroProposalRecord {
  const payload = parseJsonObject(row.payload);
  const decision = isPlainObject(row.decision)
    ? (row.decision as unknown as RetroProposalDecisionRecord)
    : null;
  return {
    ...(payload as unknown as RetroProposalDraft),
    id: String(row.id),
    projectId: String(row.project_id),
    contractVersion: Number(row.contract_version),
    status: String(row.status) as RetroProposalStatus,
    inputChecksum: String(row.input_checksum),
    createdAt: toIsoTimestamp(row.created_at),
    updatedAt: toIsoTimestamp(row.updated_at),
    ...(row.decided_at ? { decidedAt: toIsoTimestamp(row.decided_at) } : {}),
    decision,
  };
}

export function retroProposalEventData(
  record: RetroProposalRecord,
): Record<string, unknown> {
  return {
    proposalId: record.id,
    projectId: record.projectId,
    status: record.status,
    contractVersion: record.contractVersion,
    trigger: record.trigger,
    inputChecksum: record.inputChecksum,
    selectedRunIds: record.origin?.selectedRunIds ?? [],
    selectedPrs: record.origin?.selectedPrs ?? [],
    metricRefs: record.origin?.metricRefs ?? [],
    artifacts: record.artifacts ?? [],
    requiresHumanDecision: record.requiresHumanDecision === true,
    authorizesEffect: false,
  };
}

export async function createRetroProposalInPool(
  pool: Pool,
  input: RetroProposalDraft & { id?: string },
): Promise<RetroProposalRecord> {
  const id =
    typeof input.id === "string" && input.id.trim().length > 0
      ? input.id.trim()
      : crypto.randomUUID();
  const { id: _ignoredId, ...payload } = input;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO retro_proposals
        (id, project_id, contract_version, status, input_checksum, payload)
       VALUES ($1, $2, $3, 'pending', $4, $5::jsonb)
       RETURNING *`,
      [
        id,
        input.projectId,
        input.contractVersion,
        input.inputChecksum,
        JSON.stringify(payload),
      ],
    );
    const record = rowToRetroProposal(inserted.rows[0]);
    await client.query(
      `INSERT INTO events (run_id, type, data, idempotency_key)
       VALUES (NULL, 'retro.proposal-recorded', $1, $2)
       ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
      [retroProposalEventData(record), `retro:proposal:${record.id}`],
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

export async function listRetroProposalsFromPool(
  pool: Pool,
  options: ListRetroProposalsOptions = {},
): Promise<RetroProposalRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`status = $${params.length}`);
  }
  const rawLimit = options.limit ?? 100;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.floor(rawLimit), 1), 500)
    : 100;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM retro_proposals
     ${where}
     ORDER BY created_at DESC, id ASC
     LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToRetroProposal);
}

export async function getRetroProposalFromPool(
  pool: Pool,
  id: string,
): Promise<RetroProposalRecord | null> {
  const result = await pool.query(
    "SELECT * FROM retro_proposals WHERE id::text = $1",
    [id],
  );
  return result.rows[0] ? rowToRetroProposal(result.rows[0]) : null;
}

function proofEvidenceFromValue(
  value: unknown,
): Array<{ kind: string; checksum: string }> {
  if (!Array.isArray(value)) return [];
  return value
    .filter(isPlainObject)
    .map((item) => ({
      kind: typeof item.kind === "string" ? item.kind : "evidence",
      checksum: typeof item.checksum === "string" ? item.checksum : "",
    }))
    .filter((item) => item.checksum.length > 0);
}

/**
 * Loads only structured, persisted facts allowed for Retro proposal
 * generation: integrated deliveries (first integration.granted per Run),
 * optional acceptance timestamp, publication metadata, proof/artifact
 * checksums and sanitized usage aggregates. Prompt, error, agent text,
 * secrets and private reasoning are never selected.
 */
export async function loadRetroIntegratedDeliveriesFromPool(
  pool: Pool | PoolClient,
  projectId: string,
): Promise<RetroIntegratedDeliveryRecord[]> {
  const runRows = await pool.query(
    `SELECT r.id, r.project_id, r.task, r.ticket_ref, r.status, r.created_at,
            r.result,
            pub.commit_sha AS publication_commit_sha,
            (SELECT min(e.created_at)
               FROM events e
              WHERE e.run_id = r.id AND e.type = 'integration.granted') AS integrated_at,
            (SELECT min(e.created_at)
               FROM events e
              WHERE e.run_id = r.id AND e.type = 'acceptance.granted') AS accepted_at
     FROM runs r
     LEFT JOIN run_publications pub ON pub.run_id = r.id
     WHERE r.project_id = $1
       AND EXISTS (
         SELECT 1 FROM events e
          WHERE e.run_id = r.id AND e.type = 'integration.granted'
       )
     ORDER BY integrated_at ASC, r.id ASC`,
    [projectId],
  );
  if (runRows.rows.length === 0) return [];
  const runIds = runRows.rows.map((row) => String(row.id));
  const [publicationRows, proofRows, artifactRows, usageRows, childRows, environmentPublicationRows, publicationEvents] =
    await Promise.all([
      pool.query(
        `SELECT run_id::text AS run_id, repository, branch, commit_sha,
                pr_number, pr_url
         FROM run_publications
         WHERE run_id::text = ANY($1::text[])`,
        [runIds],
      ),
      pool.query(
        `SELECT run_id::text AS run_id, kind, validity, evaluated_commit,
                evidence
         FROM run_proofs
         WHERE run_id::text = ANY($1::text[])
         ORDER BY created_at ASC, kind ASC`,
        [runIds],
      ),
      pool.query(
        `SELECT run_id::text AS run_id, kind, checksum
         FROM artifacts
         WHERE run_id::text = ANY($1::text[])
         ORDER BY created_at ASC, kind ASC`,
        [runIds],
      ),
      pool.query(
        `SELECT run_id::text AS run_id, outcome, failure_cause, cost_usd,
                duration_ms, total_tokens
         FROM attempt_usage
         WHERE run_id::text = ANY($1::text[])
         ORDER BY run_id ASC, attempt ASC`,
        [runIds],
      ),
      pool.query(
        `SELECT review_run_id::text AS child_run_id,
                source_run_id::text AS parent_run_id
         FROM run_reviews
         WHERE source_run_id::text = ANY($1::text[])
         UNION
         SELECT validation_run_id::text AS child_run_id,
                source_run_id::text AS parent_run_id
         FROM run_validations
         WHERE source_run_id::text = ANY($1::text[])`,
        [runIds],
      ),
      pool.query(
        `SELECT run_id::text AS run_id, status, evaluated_commit, created_at
         FROM run_environment_publications
         WHERE run_id::text = ANY($1::text[]) AND status = 'published'`,
        [runIds],
      ),
      pool.query(
        `SELECT run_id::text AS run_id, data, created_at
         FROM events
         WHERE run_id::text = ANY($1::text[]) AND type = 'publication.granted'
         ORDER BY created_at ASC, id ASC`,
        [runIds],
      ),
    ]);
  const childRunIdsByParent = new Map<string, string[]>();
  const childRunIds = new Set<string>();
  for (const row of childRows.rows) {
    const parentRunId = String(row.parent_run_id);
    const childRunId = String(row.child_run_id);
    if (!parentRunId || !childRunId || parentRunId === childRunId) continue;
    childRunIds.add(childRunId);
    const list = childRunIdsByParent.get(parentRunId) ?? [];
    if (!list.includes(childRunId)) list.push(childRunId);
    childRunIdsByParent.set(parentRunId, list);
  }
  const childProofRows =
    childRunIds.size > 0
      ? await pool.query(
          `SELECT run_id::text AS run_id, kind, validity, evaluated_commit,
                  evidence
           FROM run_proofs
           WHERE run_id::text = ANY($1::text[])
           ORDER BY created_at ASC, kind ASC`,
          [[...childRunIds]],
        )
      : { rows: [] as QueryResultRow[] };

  const publicationByRun = new Map<
    string,
    NonNullable<RetroIntegratedDeliveryRecord["publication"]>
  >();
  for (const row of publicationRows.rows) {
    publicationByRun.set(String(row.run_id), {
      repository:
        typeof row.repository === "string" ? row.repository : null,
      branch: typeof row.branch === "string" ? row.branch : null,
      commitSha:
        typeof row.commit_sha === "string" ? row.commit_sha : null,
      prNumber:
        typeof row.pr_number === "number" ? row.pr_number : null,
      prUrl: typeof row.pr_url === "string" ? row.pr_url : null,
    });
  }
  const proofsByRun = new Map<string, RetroProofFacts[]>();
  const addProofRow = (row: QueryResultRow) => {
    const runId = String(row.run_id);
    const list = proofsByRun.get(runId) ?? [];
    list.push({
      kind: typeof row.kind === "string" ? row.kind : "proof",
      validity: typeof row.validity === "string" ? row.validity : "unknown",
      runId,
      evaluatedCommit:
        typeof row.evaluated_commit === "string"
          ? row.evaluated_commit
          : null,
      evidence: proofEvidenceFromValue(row.evidence),
    });
    proofsByRun.set(runId, list);
  };
  for (const row of proofRows.rows) addProofRow(row);
  for (const row of childProofRows.rows) addProofRow(row);
  const artifactsByRun = new Map<string, RetroArtifactFacts[]>();
  for (const row of artifactRows.rows) {
    const runId = String(row.run_id);
    const list = artifactsByRun.get(runId) ?? [];
    list.push({
      kind: typeof row.kind === "string" ? row.kind : "artifact",
      checksum: typeof row.checksum === "string" ? row.checksum : null,
    });
    artifactsByRun.set(runId, list);
  }
  const usageByRun = new Map<
    string,
    {
      attempts: number;
      succeeded: number;
      failed: number;
      costUsd: number;
      durationMs: number;
      tokens: number;
      failureCauses: string[];
    }
  >();
  for (const row of usageRows.rows) {
    const runId = String(row.run_id);
    const aggregate = usageByRun.get(runId) ?? {
      attempts: 0,
      succeeded: 0,
      failed: 0,
      costUsd: 0,
      durationMs: 0,
      tokens: 0,
      failureCauses: [],
    };
    aggregate.attempts += 1;
    if (row.outcome === "succeeded") aggregate.succeeded += 1;
    else aggregate.failed += 1;
    aggregate.costUsd += Number(row.cost_usd) || 0;
    aggregate.durationMs += Number(row.duration_ms) || 0;
    aggregate.tokens += Number(row.total_tokens) || 0;
    if (typeof row.failure_cause === "string" && row.failure_cause) {
      aggregate.failureCauses.push(row.failure_cause);
    }
    usageByRun.set(runId, aggregate);
  }

  const environmentPublicationByRun = new Map<
    string,
    { evaluatedCommit: string; createdAt: string | null }
  >();
  for (const row of environmentPublicationRows.rows) {
    environmentPublicationByRun.set(String(row.run_id), {
      evaluatedCommit:
        typeof row.evaluated_commit === "string" ? row.evaluated_commit : "",
      createdAt: row.created_at ? toIsoTimestamp(row.created_at) : null,
    });
  }
  const publicationEventByRun = new Map<
    string,
    { evaluatedCommit: string; createdAt: string }
  >();
  for (const row of publicationEvents.rows) {
    const data = isPlainObject(row.data) ? row.data : {};
    const commit =
      typeof data.evaluatedCommit === "string" ? data.evaluatedCommit.trim() : "";
    if (!commit) continue;
    const runId = String(row.run_id);
    if (!publicationEventByRun.has(runId)) {
      publicationEventByRun.set(runId, {
        evaluatedCommit: commit,
        createdAt: toIsoTimestamp(row.created_at),
      });
    }
  }
  const expectedCommitForRow = (row: QueryResultRow): string | null => {
    const result = isPlainObject(row.result) ? row.result : {};
    const codeDelivery = isPlainObject(result.codeDelivery)
      ? result.codeDelivery
      : null;
    const resultPublication = isPlainObject(result.publication)
      ? result.publication
      : null;
    const publication = publicationByRun.get(String(row.id));
    for (const candidate of [
      publication?.commitSha,
      row.publication_commit_sha,
      resultPublication?.commitSha,
      codeDelivery?.commitSha,
      result.commitSha,
    ]) {
      if (isGitCommitSha(candidate)) return candidate.trim();
    }
    return null;
  };

  return runRows.rows.map((row) => {
    const runId = String(row.id);
    const acceptedAt = row.accepted_at
      ? toIsoTimestamp(row.accepted_at)
      : null;
    const expectedCommit = expectedCommitForRow(row);
    const matchesExpected = (commit: string): boolean => {
      const value = commit.trim();
      if (!value) return false;
      return expectedCommit === null ? true : value === expectedCommit;
    };
    const runProofs = proofsByRun.get(runId) ?? [];
    const childIds = childRunIdsByParent.get(runId) ?? [];
    const childProofs = childIds.flatMap(
      (childId) => proofsByRun.get(childId) ?? [],
    );
    const hasDeliveryProof = runProofs.some(
      (proof) => proof.kind === "delivery",
    );
    const persisted =
      row.status === "succeeded" && hasDeliveryProof;
    const environmentPublication = environmentPublicationByRun.get(runId);
    const publicationEvent = publicationEventByRun.get(runId);
    let publishedAt: string | null = null;
    if (
      persisted &&
      environmentPublication &&
      matchesExpected(environmentPublication.evaluatedCommit)
    ) {
      publishedAt =
        environmentPublication.createdAt ?? new Date(0).toISOString();
    } else if (
      persisted &&
      publicationEvent &&
      matchesExpected(publicationEvent.evaluatedCommit)
    ) {
      publishedAt = publicationEvent.createdAt;
    }
    return {
      runId,
      projectId: String(row.project_id),
      task: typeof row.task === "string" ? row.task : null,
      ticketRef: typeof row.ticket_ref === "string" ? row.ticket_ref : null,
      status: typeof row.status === "string" ? row.status : null,
      createdAt: toIsoTimestamp(row.created_at),
      integratedAt: toIsoTimestamp(row.integrated_at),
      acceptedAt,
      acceptanceState: publishedAt
        ? "delivery-published"
        : acceptedAt
          ? "delivery-accepted"
          : "delivery-integrated",
      publication: publicationByRun.get(runId) ?? null,
      usage: usageByRun.get(runId) ?? {
        attempts: 0,
        succeeded: 0,
        failed: 0,
        costUsd: 0,
        durationMs: 0,
        tokens: 0,
        failureCauses: [],
      },
      proofs: [...runProofs, ...childProofs],
      artifacts: artifactsByRun.get(runId) ?? [],
    };
  });
}
