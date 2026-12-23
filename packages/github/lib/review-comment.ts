import { redactSensitiveText } from "@software-factory/core";

export interface ReviewCommentCheck {
  name: string;
  command?: string;
  source?: string;
  status: string;
  exitCode?: number | null;
  timedOut?: boolean;
  outputChecksum?: string;
  durationMs?: number;
}

export interface ReviewCommentFinding {
  severity: string;
  file: string;
  line?: number | null;
  description: string;
  evidence: string;
}

export interface ReviewCommentEvidence {
  kind: string;
  checksum: string;
  bytes?: number;
}

export interface ReviewCommentIdentity {
  runId?: string;
  runnerId?: string;
  role?: string;
  harness?: string;
  agent?: string;
}

export interface ReviewCommentRenderInput {
  reviewRunId: string;
  sourceRunId: string;
  status: string;
  verdict: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  reviewer: ReviewCommentIdentity | null;
  checks: readonly ReviewCommentCheck[];
  findings: readonly ReviewCommentFinding[];
  evidence: readonly ReviewCommentEvidence[];
  orchestratorUrl: string;
  rework?: {
    attempt: number;
    maxAttempts: number;
    reworkRunId?: string | null;
    commitSha?: string | null;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMIT_PATTERN = /^[a-f0-9]{40}$/;
const REVIEW_MARKER_PATTERN =
  /^<!--\s*software-factory:review run=([^\s]+) source=([^\s]+) commit=([^\s]+) -->$/;

export function renderReviewComment(
  input: ReviewCommentRenderInput,
): string {
  const baseUrl = input.orchestratorUrl.replace(/\/+$/, "");
  const lines: string[] = [
    `<!-- software-factory:review run=${input.reviewRunId} source=${input.sourceRunId} commit=${input.evaluatedCommit} -->`,
    "## Revisão automatizada",
    "",
    `- Veredito: ${input.verdict}`,
    `- Status: ${input.status}`,
    `- Commit avaliado: ${input.evaluatedCommit}`,
    `- Base: ${input.baseRef}@${input.baseCommit}`,
    `- Diff checksum: ${input.diffChecksum}`,
    `- Run de origem: ${input.sourceRunId}`,
    `- Run de revisão: ${input.reviewRunId}`,
  ];
  if (input.rework) {
    lines.push(
      `- Rework: tentativa ${input.rework.attempt}/${input.rework.maxAttempts}${
        input.rework.commitSha ? ` (commit ${input.rework.commitSha})` : ""
      }`,
    );
  }
  if (input.reviewer) {
    lines.push(
      `- Revisor: ${input.reviewer.runnerId ?? "—"} · ${input.reviewer.harness ?? "—"}/${input.reviewer.agent ?? "—"}`,
    );
  }
  lines.push("", "## Verificações determinísticas", "");
  if (input.checks.length === 0) {
    lines.push("- nenhuma");
  } else {
    for (const check of input.checks) {
      lines.push(
        `- ${check.name}: ${check.status} (exit ${check.exitCode ?? "null"}, source ${check.source ?? "—"}, ${check.durationMs ?? 0} ms)` +
          (check.command ? ` — \`${check.command}\`` : "") +
          (check.outputChecksum ? ` — output sha256 ${check.outputChecksum}` : ""),
      );
    }
  }
  lines.push("", "## Achados", "");
  if (input.findings.length === 0) {
    lines.push("- nenhum");
  } else {
    for (const finding of input.findings) {
      lines.push(
        `- [${finding.severity}] ${finding.file}:${finding.line ?? "—"} — ${finding.description} (evidência: ${finding.evidence})`,
      );
    }
  }
  lines.push("", "## Evidências", "");
  if (input.evidence.length === 0) {
    lines.push("- nenhuma");
  } else {
    for (const evidence of input.evidence) {
      lines.push(
        `- ${evidence.kind}: sha256 ${evidence.checksum}${evidence.bytes !== undefined ? ` (${evidence.bytes} bytes)` : ""}`,
      );
    }
  }
  lines.push(
    "",
    `- Inspeção: ${baseUrl}/api/runs/${input.reviewRunId}`,
    "",
  );
  return redactSensitiveText(lines.join("\n"), input.knownSecrets ?? []);
}

export function parseReviewComment(
  body: string,
): { reviewRunId: string; sourceRunId: string; evaluatedCommit: string } | null {
  const firstLine = body.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = firstLine.match(REVIEW_MARKER_PATTERN);
  if (!match) return null;
  const [reviewRunId, sourceRunId, evaluatedCommit] = [
    match[1]!,
    match[2]!,
    match[3]!,
  ];
  if (
    !UUID_PATTERN.test(reviewRunId) ||
    !UUID_PATTERN.test(sourceRunId) ||
    !COMMIT_PATTERN.test(evaluatedCommit)
  )
    return null;
  return { reviewRunId, sourceRunId, evaluatedCommit };
}
