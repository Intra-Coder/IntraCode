import crypto from "node:crypto";
import {
  CODE_DELIVERY_ARTIFACT_KIND,
  evaluateRatchetSmallPr,
  isPlainObject,
  parseCodeDeliveryArtifact,
  parseDecompositionArtifact,
  taskChangeNature,
  type CodeDeliveryCheck,
  type CodeDeliverySummary,
  type DecompositionArtifact,
  type TaskKind,
} from "@software-factory/core";
import { recordSpecAnswer } from "./specs";

export interface QueryRunner {
  query(sql: string, params?: unknown[]): Promise<{ rows: Record<string, any>[] }>;
}

function sameCodeDeliveryCheck(
  raw: unknown,
  expected: CodeDeliveryCheck,
): boolean {
  return (
    isPlainObject(raw) &&
    raw.name === expected.name &&
    raw.command === expected.command &&
    raw.source === expected.source &&
    raw.status === expected.status &&
    raw.exitCode === expected.exitCode &&
    raw.timedOut === expected.timedOut &&
    raw.outputChecksum === expected.outputChecksum &&
    raw.durationMs === expected.durationMs
  );
}

function sameCodeDeliverySummary(
  raw: unknown,
  summary: CodeDeliverySummary,
): boolean {
  if (!isPlainObject(raw)) return false;
  if (
    raw.version !== summary.version ||
    raw.runId !== summary.runId ||
    raw.task !== summary.task ||
    raw.baseSha !== summary.baseSha ||
    raw.commitSha !== summary.commitSha ||
    raw.diffChecksum !== summary.diffChecksum ||
    raw.bindingChecksum !== summary.bindingChecksum ||
    !Array.isArray(raw.checks) ||
    raw.checks.length !== summary.checks.length ||
    !raw.checks.every((entry, index) =>
      sameCodeDeliveryCheck(entry, summary.checks[index]!),
    ) ||
    !Array.isArray(raw.evidence) ||
    raw.evidence.length !== summary.evidence.length
  )
    return false;
  return raw.evidence.every((entry, index) => {
    const expected = summary.evidence[index]!;
    return (
      isPlainObject(entry) &&
      entry.kind === expected.kind &&
      entry.checksum === expected.checksum &&
      entry.bytes === expected.bytes
    );
  });
}

export async function validateStoredCodeDelivery(
  client: QueryRunner,
  run: {
    id: string;
    task: string;
    base_commit?: string | null;
    project_id?: string | null;
  },
  result: Record<string, unknown> | null | undefined,
): Promise<void> {
  if (taskChangeNature(run.task as TaskKind) !== "write") return;
  const artifact = await client.query(
    `SELECT content, checksum FROM artifacts
     WHERE run_id=$1 AND kind=$2 AND content IS NOT NULL
     AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [run.id, CODE_DELIVERY_ARTIFACT_KIND],
  );
  const content = artifact.rows[0]?.content;
  if (typeof content !== "string")
    throw new Error("invalid code delivery artifact: missing");
  const parsed = parseCodeDeliveryArtifact(content);
  if (!parsed.ok) throw new Error(parsed.error);
  const { contract, summary } = parsed;
  if (contract.runId !== run.id)
    throw new Error("invalid code delivery artifact: run mismatch");
  if (contract.task !== run.task)
    throw new Error("invalid code delivery artifact: task mismatch");
  if (!run.base_commit || contract.baseSha !== run.base_commit)
    throw new Error("invalid code delivery artifact: base mismatch");
  const artifacts = await client.query(
    `SELECT kind, checksum FROM artifacts
     WHERE run_id=$1 AND kind IN ('report','run-summary')
     AND content IS NOT NULL
     AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [run.id],
  );
  const checksums = new Map(
    artifacts.rows.map((row) => [String(row.kind), String(row.checksum)]),
  );
  for (const kind of ["report", "run-summary"] as const) {
    const evidence = contract.evidence.find((entry) => entry.kind === kind);
    if (!evidence || evidence.checksum !== checksums.get(kind))
      throw new Error(
        `invalid code delivery artifact: ${kind} evidence mismatch`,
      );
  }
  if (!isPlainObject(result) || !isPlainObject(result.codeDelivery))
    throw new Error("invalid code delivery artifact: result summary missing");
  if (!sameCodeDeliverySummary(result.codeDelivery, summary))
    throw new Error("invalid code delivery artifact: result mismatch");
  if (run.task === "ratchet") {
    let scope: Record<string, unknown> | null = null;
    const selection = await client.query(
      `SELECT scope FROM ratchet_selections
       WHERE run_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [run.id],
    );
    if (isPlainObject(selection.rows[0]?.scope))
      scope = selection.rows[0].scope as Record<string, unknown>;
    else if (run.project_id) {
      const config = await client.query(
        `SELECT max_files, max_changed_lines FROM ratchet_configs WHERE project_id = $1`,
        [run.project_id],
      );
      if (config.rows[0]) {
        scope = {
          paths: [],
          maxFiles: Number(config.rows[0].max_files),
          maxChangedLines: Number(config.rows[0].max_changed_lines),
        };
      }
    }
    if (!scope) {
      throw new Error("invalid ratchet delivery: missing-scope");
    }
    const allowedPaths = Array.isArray(scope.paths)
      ? scope.paths.filter(
          (entry: unknown): entry is string => typeof entry === "string",
        )
      : [];
    const evaluation = evaluateRatchetSmallPr({
      diff: contract.diff,
      maxFiles: Number(scope.maxFiles),
      maxChangedLines: Number(scope.maxChangedLines),
      allowedPaths,
    });
    if (!evaluation.ok)
      throw new Error(
        `invalid ratchet delivery: ${evaluation.reasons.join(", ")}`,
      );
  }
}

export async function parseStoredDecomposition(
  client: QueryRunner,
  runId: string,
): Promise<
  { ok: true; artifact: DecompositionArtifact } | { ok: false; error: string }
> {
  const result = await client.query(
    `SELECT content FROM artifacts WHERE run_id=$1 AND kind='decomposition'
     AND content IS NOT NULL AND checksum=encode(sha256(convert_to(content,'UTF8')),'hex')`,
    [runId],
  );
  const content = result.rows[0]?.content;
  if (typeof content !== "string")
    return { ok: false, error: "missing decomposition artifact" };
  const parsed = parseDecompositionArtifact(content);
  return parsed.ok
    ? { ok: true, artifact: parsed.artifact }
    : { ok: false, error: parsed.error };
}

export async function recordDecompositionResult(
  client: QueryRunner,
  runRow: {
    id: string;
    project_id: string;
    issue_repository?: string | null;
    issue_number?: number | null;
  },
  artifact: DecompositionArtifact,
): Promise<void> {
  for (const slice of artifact.slices) {
    await client.query(
      `INSERT INTO decomposition_slices
        (id, project_id, run_id, repository, issue_number, slice_key, title, description, dependencies, readiness_criteria, paths)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb)
       ON CONFLICT (run_id, slice_key) DO NOTHING`,
      [
        crypto.randomUUID(),
        runRow.project_id,
        runRow.id,
        runRow.issue_repository ?? null,
        runRow.issue_number ?? null,
        slice.key,
        slice.title,
        slice.description,
        JSON.stringify(slice.dependencies),
        JSON.stringify(slice.readinessCriteria),
        JSON.stringify(slice.paths ?? []),
      ],
    );
  }
  await recordSpecAnswer(client, runRow.id, artifact);
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
    [
      runRow.id,
      "decomposition.recorded",
      {
        runId: runRow.id,
        sliceKeys: artifact.slices.map((slice) => slice.key),
        issueRepository: runRow.issue_repository ?? null,
        issueNumber: runRow.issue_number ?? null,
      },
    ],
  );
}
