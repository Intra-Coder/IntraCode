import { createHash } from "node:crypto";
import { TASK_KINDS, type TaskKind } from "@software-factory/core";
import { stableValue } from "./stable-value";

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BLOCKED_MARKER_PATTERN =
  /^<!--\s*software-factory:blocked run=([^\s]+) task=([^\s]+) -->$/;

export function renderBlockedComment(input: {
  runId: string;
  task: TaskKind;
  reason: string;
  inspectUrl: string;
}): string {
  const reason = input.reason.trim() || "Run bloqueado";
  return [
    `<!-- software-factory:blocked run=${input.runId} task=${input.task} -->`,
    "## Run bloqueado",
    "",
    `- Run: ${input.runId}`,
    `- Motivo: ${reason}`,
    `- Inspeção: ${input.inspectUrl}`,
    "",
  ].join("\n");
}

export function parseBlockedComment(
  body: string,
): { runId: string; task: TaskKind } | null {
  const firstLine = body.trimStart().split(/\r?\n/, 1)[0]?.trim() ?? "";
  const match = firstLine.match(BLOCKED_MARKER_PATTERN);
  if (!match) return null;
  const runId = match[1]!;
  const task = match[2]!;
  if (!UUID_PATTERN.test(runId)) return null;
  if (!TASK_KINDS.includes(task as TaskKind)) return null;
  return { runId, task: task as TaskKind };
}

function normalizeResponse(response: string): string {
  return response.replace(/\r\n?/g, "\n").trim();
}

export function computeResponseTriggerIdentity(input: {
  repository: string | null;
  issueNumber: number | null;
  previousRunId: string;
  response: string;
}): { identity: string; digest: string } {
  const digest = createHash("sha256")
    .update(
      stableValue({
        previousRunId: input.previousRunId,
        response: normalizeResponse(input.response),
      }),
    )
    .digest("hex");
  const identity =
    typeof input.repository === "string" &&
    input.repository.trim().length > 0 &&
    typeof input.issueNumber === "number" &&
    Number.isSafeInteger(input.issueNumber) &&
    input.issueNumber > 0
      ? `${input.repository}#${input.issueNumber}:response:${digest}`
      : `run:${input.previousRunId}:response:${digest}`;
  return { identity, digest };
}
