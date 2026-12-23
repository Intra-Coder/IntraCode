import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  classifyFallbackCause,
  normalizeHarnessTokens,
  zeroAttemptTokens,
  type AttemptUsageTokens,
  type FallbackClassification,
  type FallbackEnvironmentFacts,
  type FallbackVerificationFacts,
  type HarnessFailureReport,
} from "@software-factory/core";

export interface ExtractedHarnessError {
  code: string | null;
  status: number | null;
  state: string | null;
}

export interface ExtractedOpenCodeOutput {
  failed: boolean;
  text: string;
  sessionId: string | null;
  eventCount: number;
  toolCalls: string[];
  cost: number | null;
  tokens: AttemptUsageTokens | null;
  finishReason: string | null;
  errors: ExtractedHarnessError[];
}

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstString(
  sources: Array<Record<string, unknown> | null>,
  keys: string[],
): string | null {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return null;
}

function firstNumber(
  sources: Array<Record<string, unknown> | null>,
  keys: string[],
): number | null {
  for (const source of sources) {
    if (!source) continue;
    for (const key of keys) {
      const value = source[key];
      if (typeof value === "number" && Number.isFinite(value)) return value;
    }
  }
  return null;
}

function extractErrorEvent(
  event: Record<string, unknown>,
): ExtractedHarnessError {
  const error = record(event.error);
  const data = record(error?.data) ?? record(event.data) ?? record(event.part);
  const response = record(error?.response) ?? record(event.response);
  const sources = [error, data, event, response];
  return {
    code: firstString(sources, ["code", "errorCode", "type"]),
    status: firstNumber(sources, ["statusCode", "status"]),
    state: firstString(sources, ["state", "name", "reason"]),
  };
}

export function extractOpenCodeOutput(
  jsonLines: string,
): ExtractedOpenCodeOutput {
  let text = "";
  let failed = false;
  let sessionId: string | null = null;
  let eventCount = 0;
  let cost: number | null = null;
  let tokens: AttemptUsageTokens | null = null;
  let finishReason: string | null = null;
  const toolCalls: string[] = [];
  const errors: ExtractedHarnessError[] = [];

  for (const line of jsonLines.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let event: Record<string, unknown>;
    try {
      event = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }
    eventCount += 1;
    if (event.type === "error") {
      failed = true;
      errors.push(extractErrorEvent(event));
    }
    if (typeof event.sessionID === "string") sessionId = event.sessionID;

    const part = (event.part ?? {}) as Record<string, unknown>;
    if (event.type === "text" && part.type === "text") {
      if (typeof part.text === "string") text += part.text;
      continue;
    }
    if (event.type === "tool" || part.type === "tool") {
      const name =
        (typeof part.tool === "string" && part.tool) ||
        (typeof part.name === "string" && part.name) ||
        "tool";
      toolCalls.push(name);
      continue;
    }
    if (event.type === "step_finish" && part.type === "step-finish") {
      if (
        typeof part.cost === "number" &&
        Number.isFinite(part.cost) &&
        part.cost >= 0
      ) {
        cost = (cost ?? 0) + part.cost;
      }
      if (typeof part.reason === "string") finishReason = part.reason;
      if (part.tokens && typeof part.tokens === "object") {
        const stepTokens = normalizeHarnessTokens(part.tokens);
        if (!tokens) tokens = zeroAttemptTokens();
        tokens.input += stepTokens.input;
        tokens.output += stepTokens.output;
        tokens.reasoning += stepTokens.reasoning;
        tokens.cacheRead += stepTokens.cacheRead;
        tokens.cacheWrite += stepTokens.cacheWrite;
        tokens.total += stepTokens.total;
      }
    }
  }

  return {
    failed,
    text: text.trim(),
    sessionId,
    eventCount,
    toolCalls,
    cost,
    tokens,
    finishReason,
    errors,
  };
}

/**
 * Extracts only known failure tokens/status codes from Harness diagnostics
 * (stderr). The raw message is never returned or persisted, so secrets and
 * private reasoning cannot leak into audit events.
 */
const DIAGNOSTIC_STATUS_CODES =
  "(?:401|402|403|404|408|429|500|502|503|504)";
const CONTEXTUAL_STATUS_PATTERN = new RegExp(
  `\\b(?:http(?:\\/\\d(?:\\.\\d+)?)?|status(?:\\s*code)?|statuscode)\\s*[:=]?\\s*(${DIAGNOSTIC_STATUS_CODES})\\b`,
  "gi",
);
const LEADING_STATUS_PATTERN = new RegExp(
  `^\\s*(${DIAGNOSTIC_STATUS_CODES})(?:\\s+(?:unauthorized|payment required|forbidden|not found|request timeout|too many requests|internal server error|bad gateway|service unavailable|gateway timeout)\\b|\\s*$)`,
  "i",
);
const DIAGNOSTIC_CONTEXT_PATTERN =
  /\b(?:error|err|failed|failure|fatal|exception|denied|rejected|refused|exceeded|exhausted|invalid|unavailable|timeout|timed out|overloaded|limit|request|response|provider|upstream|server|client|api)\b/i;
const EXPLICIT_ERROR_TOKEN_PATTERN =
  /\b(?:insufficient[_ -]?quota|quota[_ -]?exhausted|rate[_ -]?limit(?:[_ -]?exceeded)?|model[_ -]?not[_ -]?(?:found|supported)|context[_ -]?length[_ -]?exceeded|ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|authentication[_ -]?failed)\b/i;

function validDiagnosticStatus(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    new Set([401, 402, 403, 404, 408, 429, 500, 502, 503, 504]).has(value)
  );
}

function shortDiagnosticToken(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 128 || /\s/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Extracts only contextual HTTP statuses and known error tokens from Harness
 * diagnostics (stderr). Bare numbers, paths, timestamps and benign lines are
 * ignored. The raw message is never returned or persisted, so secrets and
 * private reasoning cannot leak into audit events.
 */
export function extractHarnessDiagnosticSignals(
  diagnostics: string,
): ExtractedHarnessError[] {
  const signals: ExtractedHarnessError[] = [];
  const push = (signal: ExtractedHarnessError) => {
    if (
      signals.some(
        (existing) =>
          existing.code === signal.code &&
          existing.status === signal.status &&
          existing.state === signal.state,
      )
    )
      return;
    signals.push(signal);
  };
  for (const rawLine of diagnostics.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (line.startsWith("{") || line.startsWith("[")) {
      try {
        const parsed = JSON.parse(line) as unknown;
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          const signal = extractErrorEvent(parsed as Record<string, unknown>);
          const code = shortDiagnosticToken(signal.code);
          const state = shortDiagnosticToken(signal.state);
          const status = validDiagnosticStatus(signal.status)
            ? signal.status
            : null;
          if (code || state || status !== null)
            push({ code, status, state });
          continue;
        }
      } catch {
        // Not JSON; continue with contextual line matching.
      }
    }
    const statuses = new Set<number>();
    for (const match of line.matchAll(CONTEXTUAL_STATUS_PATTERN)) {
      const status = Number(match[1]);
      if (validDiagnosticStatus(status)) statuses.add(status);
    }
    const leading = line.match(LEADING_STATUS_PATTERN);
    if (leading) {
      const status = Number(leading[1]);
      if (validDiagnosticStatus(status)) statuses.add(status);
    }
    const hasContext =
      statuses.size > 0 ||
      DIAGNOSTIC_CONTEXT_PATTERN.test(line) ||
      EXPLICIT_ERROR_TOKEN_PATTERN.test(line);
    if (!hasContext) continue;
    for (const status of statuses)
      push({ code: null, status, state: null });
    if (/forbidden/i.test(line)) {
      push({ code: "forbidden", status: null, state: null });
    } else if (/unauthori[sz]ed/i.test(line)) {
      push({ code: "unauthorized", status: null, state: null });
    } else if (/permission denied/i.test(line)) {
      push({ code: "permission_denied", status: null, state: null });
    } else if (/invalid api key|authentication failed/i.test(line)) {
      push({ code: "authentication_failed", status: null, state: null });
    }
    if (
      /insufficient[_ -]?quota|quota[_ -]?exhausted|quota exceeded|billing[_ -]?hard[_ -]?limit/i.test(
        line,
      )
    ) {
      push({ code: "insufficient_quota", status: null, state: null });
    } else if (
      /rate[_ -]?limit|too many requests|temporar(?:y|ily) limit|overloaded/i.test(
        line,
      )
    ) {
      push({ code: "rate_limit_exceeded", status: null, state: null });
    }
    if (
      /model[_ -]?not[_ -]?(?:found|supported)|model[_ -]?unavailable|unknown model/i.test(
        line,
      )
    ) {
      push({ code: "model_not_found", status: null, state: null });
    }
    if (
      /context[_ -]?length[_ -]?exceeded|context[_ -]?overflow|insufficient[_ -]?context|too many tokens/i.test(
        line,
      )
    ) {
      push({ code: "context_length_exceeded", status: null, state: null });
    }
    if (
      /ECONNRESET|ETIMEDOUT|ECONNREFUSED|EAI_AGAIN|service[_ -]?unavailable|bad gateway|gateway timeout|provider[_ -]?unavailable/i.test(
        line,
      )
    ) {
      push({ code: "api_failure", status: null, state: null });
    }
  }
  return signals;
}

export function renderDeliverable(input: {
  runId: string;
  project: string;
  task: string;
  ticketRef: string;
  model: string;
  effort: string;
  baseCommit: string;
  sessionId: string | null;
  text: string;
  toolCalls: string[];
  cost: number | null;
  tokens: AttemptUsageTokens | null;
}): string {
  const toolCounts = new Map<string, number>();
  for (const tool of input.toolCalls) {
    toolCounts.set(tool, (toolCounts.get(tool) ?? 0) + 1);
  }
  const toolSummary = toolCounts.size
    ? [...toolCounts.entries()]
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([tool, count]) => `- ${tool} (${count}×)`)
        .join("\n")
    : "- nenhuma ferramenta registrada";
  const usage = [
    input.cost === null ? null : `custo: ${input.cost}`,
    input.tokens ? `tokens: ${JSON.stringify(input.tokens)}` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return `# Entrega do Run ${input.runId}

- Projeto: ${input.project}
- Task: ${input.task}
- Ticket: ${input.ticketRef}
- Modelo: ${input.model} (${input.effort})
- Base: ${input.baseCommit}
- Sessão do harness: ${input.sessionId ?? "não informada"}
${usage ? `- Uso: ${usage}\n` : ""}
## Resultado

${input.text || "_O harness não produziu texto final._"}

## Ferramentas observadas

${toolSummary}
`;
}

export function classifyAttemptFailure(input: {
  harness: HarnessFailureReport;
  environment?: FallbackEnvironmentFacts | null;
  verification?: FallbackVerificationFacts | null;
}): FallbackClassification {
  return (
    classifyFallbackCause({
      harness: input.harness,
      ...(input.environment ? { environment: input.environment } : {}),
      ...(input.verification ? { verification: input.verification } : {}),
    }) ??
    classifyFallbackCause({ modelFailure: { reason: "harness" } })!
  );
}

export function legacyFailureReason(
  classification: FallbackClassification,
  timedOut: boolean,
): string {
  switch (classification.cause) {
    case "invalid-authorization":
      return "authorization";
    case "quota-exhausted":
    case "temporary-limit":
      return "quota";
    case "model-unavailable":
    case "api-failure":
      return "unavailable";
    case "runner-saturation":
      return "capacity";
    case "harness-failure":
      return timedOut ? "timeout" : "harness";
    case "insufficient-context":
      return "context";
    case "inadequate-result":
      return "verification";
  }
}

export function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
