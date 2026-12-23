import {
  redactSensitiveText,
  type CodeDeliveryContract,
  type TaskKind,
} from "@software-factory/core";

export interface DraftPullRequestRenderInput {
  runId: string;
  task: TaskKind;
  ticketRef: string;
  repository: string;
  issue?: {
    repository?: string | null;
    number?: number | null;
  } | null;
  baseBranch: string;
  branch: string;
  baseSha: string;
  commitSha: string;
  delivery: CodeDeliveryContract;
  report: string;
  orchestratorUrl: string;
  rework?: {
    reviewRunId: string;
    sourceRunId: string;
    attempt: number;
    maxAttempts: number;
    findingsCount?: number;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface RenderedDraftPullRequest {
  title: string;
  body: string;
  marker: string;
}

function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, "");
}

function evidenceUrl(
  baseUrl: string,
  runId: string,
  kind: string,
): string {
  const artifactKind =
    kind === "report" || kind === "run-summary" ? kind : "code-delivery";
  return `${baseUrl}/api/runs/${runId}/artifacts/${artifactKind}`;
}

export function renderDraftPullRequest(
  input: DraftPullRequestRenderInput,
): RenderedDraftPullRequest {
  const secrets = input.knownSecrets ?? [];
  const baseUrl = trimTrailingSlash(input.orchestratorUrl);
  const marker = `<!-- software-factory:draft-pr run=${input.runId} commit=${input.commitSha} binding=${input.delivery.bindingChecksum} -->`;
  const issueLabel =
    typeof input.issue?.number === "number"
      ? `${input.issue.repository ?? input.repository}#${input.issue.number}`
      : null;
  const report = input.report.trim();
  const summary = report.length > 4000 ? `${report.slice(0, 4000)}\n…` : report;
  const lines: string[] = [
    marker,
    "## Resumo",
    "",
    summary || `Entrega da Task ${input.task} para ${input.ticketRef}.`,
    "",
    "## Commit",
    "",
    `- Issue: ${issueLabel ?? input.ticketRef}`,
    `- Run: ${input.runId}`,
    `- Branch: ${input.branch}`,
    `- Base: ${input.baseBranch} (${input.baseSha})`,
    `- Commit: ${input.commitSha}`,
    `- Diff checksum: ${input.delivery.diffChecksum}`,
    `- Binding checksum: ${input.delivery.bindingChecksum}`,
  ];
  if (input.rework) {
    lines.push(
      `- Rework: tentativa ${input.rework.attempt}/${input.rework.maxAttempts} (revisão ${input.rework.reviewRunId}, origem ${input.rework.sourceRunId}${input.rework.findingsCount !== undefined ? `, achados ${input.rework.findingsCount}` : ""})`,
    );
  }
  lines.push("", "## Verificações", "");
  for (const check of input.delivery.checks) {
    lines.push(
      `- ${check.name}: ${check.status} (exit ${check.exitCode ?? "null"}, source ${check.source}, ${check.durationMs} ms) — \`${check.command}\` — output sha256 ${check.outputChecksum}`,
    );
  }
  lines.push("", "## Diferencial", "", "```diff", input.delivery.diff.trimEnd(), "```", "");
  lines.push("## Evidências", "");
  for (const evidence of input.delivery.evidence) {
    lines.push(
      `- ${evidence.kind}: ${evidenceUrl(baseUrl, input.runId, evidence.kind)} (sha256 ${evidence.checksum}, ${evidence.bytes} bytes)`,
    );
  }
  lines.push(
    `- Run e inspeção: ${baseUrl}/api/runs/${input.runId}`,
    "",
  );
  const title = `[sf] ${input.task}: ${input.ticketRef} (${input.runId.slice(0, 8)})`;
  return {
    title: redactSensitiveText(title, secrets),
    body: redactSensitiveText(lines.join("\n"), secrets),
    marker,
  };
}
