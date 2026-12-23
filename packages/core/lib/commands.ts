import { redactSensitiveText } from "./redaction";
import { sanitizeOperationValue } from "./operations";
import type { OperationKind } from "./operations";
import { TASK_KINDS, type TaskKind } from "./types";

export interface InterpretNaturalLanguageCommandOptions {
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface NaturalLanguageCommandInterpretation {
  command: string;
  kind: OperationKind | null;
  input: Record<string, unknown>;
  branch: string | null;
  recognized: boolean;
  reasons: string[];
}

interface FoldedText {
  value: string;
  map: number[];
}

function foldText(raw: string): FoldedText {
  let value = "";
  const map: number[] = [];
  for (let index = 0; index < raw.length; index += 1) {
    const char = raw[index]!;
    const decomposed = char
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    for (const part of decomposed) {
      value += part;
      map.push(index);
    }
  }
  return { value, map };
}

function originalSlice(
  raw: string,
  folded: FoldedText,
  start: number,
  end: number,
): string {
  const rawStart = folded.map[start] ?? raw.length;
  const rawEnd = end >= folded.value.length ? raw.length : (folded.map[end] ?? raw.length);
  return raw.slice(rawStart, rawEnd);
}

function extractExplicitReason(
  raw: string,
  folded: FoldedText,
): string | null {
  const match = /\b(?:porque|pois|motivo(?:\s+humano)?\s*:?|justificativa\s*:?|reason\s*:?|because|due\s+to)\b/.exec(
    folded.value,
  );
  if (!match) return null;
  const start = match.index + match[0].length;
  let reason = originalSlice(raw, folded, start, folded.value.length).trim();
  reason = reason.replace(/^[\s:;\-–—]+/, "").replace(/\s+$/, "");
  reason = reason.replace(/[.;]+$/, "").trim();
  return reason.length > 0 ? reason : null;
}

const RUN_ID_STOPWORDS = new Set([
  "a",
  "and",
  "as",
  "at",
  "com",
  "da",
  "de",
  "do",
  "em",
  "for",
  "in",
  "na",
  "no",
  "o",
  "on",
  "para",
  "pois",
  "porque",
  "que",
  "the",
  "to",
]);

const BRANCH_STOPWORDS = new Set([
  "ambiente",
  "branch",
  "com",
  "de",
  "do",
  "da",
  "motivo",
  "o",
  "a",
  "para",
  "pois",
  "porque",
  "que",
  "run",
]);

function extractRunId(raw: string, folded: FoldedText): string | null {
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(
    folded.value,
  );
  if (uuid) return uuid[0];
  const prefixed = /\brun[-_][a-z0-9][a-z0-9_-]*\b/.exec(folded.value);
  if (prefixed) {
    return originalSlice(
      raw,
      folded,
      prefixed.index,
      prefixed.index + prefixed[0].length,
    );
  }
  const anchored = /\brun(?:\s+id)?\s*[:#=]\s*([a-z0-9][a-z0-9_-]*)\b/.exec(
    folded.value,
  );
  if (anchored && anchored[1]) {
    const groupIndex = anchored.index + anchored[0].indexOf(anchored[1]);
    return originalSlice(
      raw,
      folded,
      groupIndex,
      groupIndex + anchored[1].length,
    );
  }
  const spaced = /\brun\s+([a-z0-9][a-z0-9_-]*)\b/.exec(folded.value);
  if (spaced && spaced[1] && !RUN_ID_STOPWORDS.has(spaced[1])) {
    const groupIndex = spaced.index + spaced[0].indexOf(spaced[1]);
    return originalSlice(
      raw,
      folded,
      groupIndex,
      groupIndex + spaced[1].length,
    );
  }
  return null;
}

function extractEnvironment(folded: FoldedText): string | null {
  const anchored = /\b(?:ambiente|environment)\s+([a-z0-9][a-z0-9_-]*)\b/.exec(
    folded.value,
  );
  if (anchored?.[1]) return anchored[1];
  const pattern =
    /\b(?:em|no|na|in|to|into|para)\s+(?:o\s+|a\s+|the\s+)?([a-z0-9][a-z0-9_-]*)\b/g;
  let candidate: string | null = null;
  for (const match of folded.value.matchAll(pattern)) {
    const token = match[1];
    if (!token) continue;
    if (RUN_ID_STOPWORDS.has(token) || BRANCH_STOPWORDS.has(token)) continue;
    candidate = token;
  }
  return candidate;
}

function extractBranch(folded: FoldedText): string | null {
  const explicit = /\b(?:branch|ramo)\s+([a-z0-9][a-z0-9_/-]*)\b/.exec(
    folded.value,
  );
  if (explicit?.[1]) return explicit[1];
  const pattern =
    /\b(?:em|na|no|para|to|into|on)\s+(?:a\s+|o\s+|the\s+)?([a-z0-9][a-z0-9_/-]*)\b/g;
  for (const match of folded.value.matchAll(pattern)) {
    const token = match[1];
    if (!token) continue;
    if (RUN_ID_STOPWORDS.has(token) || BRANCH_STOPWORDS.has(token)) continue;
    return token;
  }
  return null;
}

function extractTargetId(raw: string, folded: FoldedText): string | null {
  const prefixed =
    /\b(?:operation|operacao|decision|decisao):[a-z0-9][a-z0-9_-]*/.exec(
      folded.value,
    );
  if (prefixed) {
    return originalSlice(
      raw,
      folded,
      prefixed.index,
      prefixed.index + prefixed[0].length,
    );
  }
  const uuid = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.exec(
    folded.value,
  );
  if (uuid) return uuid[0];
  const anchored =
    /\b(?:decisao|decision|operacao|operation)\s+(?:id\s+)?([a-z0-9][a-z0-9_-]*)\b/.exec(
      folded.value,
    );
  if (!anchored?.[1]) return null;
  if (
    ["operation", "operacao", "decision", "decisao", "id"].includes(
      anchored[1],
    )
  ) {
    return null;
  }
  const groupIndex = anchored.index + anchored[0].indexOf(anchored[1]);
  return originalSlice(
    raw,
    folded,
    groupIndex,
    groupIndex + anchored[1].length,
  );
}

function extractStructuredContent(raw: string): Record<string, unknown> | null {
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(raw.slice(start, end + 1));
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      !Array.isArray(parsed) &&
      Object.keys(parsed).length > 0
    ) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    return null;
  }
  return null;
}

function stripStructuredContentSuffix(reason: string): string {
  const cleaned = reason
    .replace(/[,;\s]*(?:conte[uú]do|content)\s*:[\s\S]*$/i, "")
    .trim()
    .replace(/[.;]+$/, "")
    .trim();
  return cleaned.length > 0 ? cleaned : reason;
}

function extractTask(folded: FoldedText): TaskKind | null {
  // "implementar o painel de qa" names a subject. No command creates these two.
  const ordered = TASK_KINDS.filter(
    (task) => task !== "qa" && task !== "dispatch",
  ).sort((left, right) => right.length - left.length);
  for (const task of ordered) {
    const escaped = task.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    if (new RegExp(`\\b${escaped}\\b`).test(folded.value)) return task;
  }
  const portuguese: Array<[RegExp, TaskKind]> = [
    [/\bexplorar\b/, "explore"],
    [/\bdecompor\b/, "decompose"],
    [/\bimplementar\b/, "implement"],
    [/\brevisar\b/, "automated-review"],
    [/\bretrabalhar\b/, "rework"],
    [/\bvalidar integracao\b/, "integration-validation"],
    [/\bretrospectiva\b/, "retro"],
  ];
  for (const [pattern, task] of portuguese) {
    if (pattern.test(folded.value)) return task;
  }
  return null;
}

function extractTicketRef(raw: string, folded: FoldedText): string | null {
  const match =
    /\b(?:ticket|issue|ref|referencia)\s*[:#-]?\s*#?([a-z0-9][a-z0-9#_-]*)\b/.exec(
      folded.value,
    );
  if (!match?.[1]) return null;
  const groupIndex =
    match.index + match[0].lastIndexOf(match[1]);
  return originalSlice(
    raw,
    folded,
    groupIndex,
    groupIndex + match[1].length,
  );
}

function extractPrompt(raw: string): string {
  const colon = raw.indexOf(":");
  if (colon >= 0) {
    const after = raw.slice(colon + 1).trim();
    if (after.length > 0) return after;
  }
  return raw.trim();
}

function findMatchingBrace(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      continue;
    }
    if (char === "{") depth += 1;
    else if (char === "}") {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function sanitizeCommandText(
  raw: string,
  knownSecrets: readonly (string | null | undefined)[],
): string {
  const trimmed = raw.trim();
  let result = "";
  let index = 0;
  while (index < trimmed.length) {
    const start = trimmed.indexOf("{", index);
    if (start < 0) {
      result += trimmed.slice(index);
      break;
    }
    result += trimmed.slice(index, start);
    const end = findMatchingBrace(trimmed, start);
    if (end < 0) {
      result += trimmed.slice(start);
      break;
    }
    const snippet = trimmed.slice(start, end + 1);
    let replacement = snippet;
    try {
      const parsed: unknown = JSON.parse(snippet);
      if (parsed !== null && typeof parsed === "object") {
        replacement = JSON.stringify(
          sanitizeOperationValue(parsed, knownSecrets),
        );
      }
    } catch {
      replacement = snippet;
    }
    result += replacement;
    index = end + 1;
  }
  return redactSensitiveText(result, knownSecrets);
}

function sanitizeExtractedValue<T>(
  value: T,
  knownSecrets: readonly (string | null | undefined)[],
): T {
  if (typeof value === "string") {
    return sanitizeCommandText(value, knownSecrets) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      sanitizeExtractedValue(entry, knownSecrets),
    ) as unknown as T;
  }
  if (value !== null && typeof value === "object") {
    const sanitized = sanitizeOperationValue(value, knownSecrets) as unknown;
    if (Array.isArray(sanitized)) {
      return sanitizeExtractedValue(sanitized, knownSecrets) as T;
    }
    if (sanitized !== null && typeof sanitized === "object") {
      const result: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(
        sanitized as Record<string, unknown>,
      )) {
        result[key] = sanitizeExtractedValue(entry, knownSecrets);
      }
      return result as T;
    }
    return sanitized as T;
  }
  return value;
}

function emptyResult(
  raw: string,
  reasons: string[],
  knownSecrets: readonly (string | null | undefined)[],
): NaturalLanguageCommandInterpretation {
  return {
    command: sanitizeCommandText(raw, knownSecrets),
    kind: null,
    input: {},
    branch: null,
    recognized: false,
    reasons,
  };
}

function resultFor(
  raw: string,
  kind: OperationKind,
  input: Record<string, unknown>,
  branch: string | null,
  knownSecrets: readonly (string | null | undefined)[],
): NaturalLanguageCommandInterpretation {
  const sanitizedInput = sanitizeExtractedValue(input, knownSecrets);
  return {
    command: sanitizeCommandText(raw, knownSecrets),
    kind,
    input: sanitizedInput,
    branch: branch ? sanitizeCommandText(branch, knownSecrets) : null,
    recognized: true,
    reasons: [],
  };
}

export function interpretNaturalLanguageCommand(
  raw: string,
  options: InterpretNaturalLanguageCommandOptions = {},
): NaturalLanguageCommandInterpretation {
  const knownSecrets = options.knownSecrets ?? [];
  const trimmed = typeof raw === "string" ? raw.trim() : "";
  if (!trimmed) {
    return emptyResult(
      "",
      ["natural language command is required"],
      knownSecrets,
    );
  }
  const folded = foldText(trimmed);
  const explicitReason = () => extractExplicitReason(trimmed, folded);

  if (
    /\b(?:promover|promova|promote|promocao|merge|mesclar|mover)\b[\s\S]*\bdev\b[\s\S]*\b(?:main|master|principal)\b/.test(
      folded.value,
    ) ||
    /\bdev\b[\s\S]*\b(?:para|to|into|em)\b[\s\S]*\b(?:main|master|principal)\b/.test(
      folded.value,
    )
  ) {
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "promote-dev-to-main",
      { ...(reason ? { reason } : {}) },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:publicar|publique|publish|publicacao|publication)\b/.test(
      folded.value,
    )
  ) {
    const runId = extractRunId(trimmed, folded);
    const environment = extractEnvironment(folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "authorize-publication",
      {
        ...(runId ? { runId } : {}),
        ...(environment ? { environment } : {}),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:integrar|integre|integracao|integration|integrate|mergear)\b/.test(
      folded.value,
    )
  ) {
    const runId = extractRunId(trimmed, folded);
    const branch = extractBranch(folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "authorize-integration",
      {
        ...(runId ? { runId } : {}),
        ...(branch ? { branch } : {}),
        ...(reason ? { reason } : {}),
      },
      branch,
      knownSecrets,
    );
  }
  if (
    /\b(?:pausar|pause|pausa|suspender|suspenda)\b[\s\S]*\b(?:implementacoes|implementacao|implement|implementations|implementation)\b/.test(
      folded.value,
    )
  ) {
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "pause-implementations",
      { ...(reason ? { reason } : {}) },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:retomar|retome|resume|reativar|reative|continuar|continue|despausar|unpause)\b[\s\S]*\b(?:implementacoes|implementacao|implement|implementations|implementation)\b/.test(
      folded.value,
    )
  ) {
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "resume-implementations",
      { ...(reason ? { reason } : {}) },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:repetir|repita|retry|reexecutar|reexecute|tentar novamente|tente novamente|rodar novamente)\b/.test(
      folded.value,
    )
  ) {
    const runId = extractRunId(trimmed, folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "retry-blocked-run",
      {
        ...(runId ? { runId } : {}),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:responder|responda|respond|answer)\b/.test(folded.value) &&
    /\b(?:bloqueio|bloqueado|blocked|run)\b/.test(folded.value)
  ) {
    const runId = extractRunId(trimmed, folded);
    const content = extractStructuredContent(trimmed);
    let reason = explicitReason();
    if (content && reason) reason = stripStructuredContentSuffix(reason);
    return resultFor(
      trimmed,
      "respond-to-blocked",
      {
        ...(runId ? { runId } : {}),
        ...(reason ? { reason } : {}),
        ...(content ? { content } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:cancelar|cancele|cancelo|cancel)\b[\s\S]*\b(?:operacao|operation)\b/.test(
      folded.value,
    )
  ) {
    const operationId = extractTargetId(trimmed, folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "cancel-operation",
      {
        ...(operationId ? { operationId } : {}),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:aprovar|aprove|aprovo|approve)\b[\s\S]*\b(?:decisao|decision)\b/.test(
      folded.value,
    )
  ) {
    const decisionId = extractTargetId(trimmed, folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "approve-decision",
      {
        ...(decisionId ? { decisionId } : {}),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:rejeitar|rejeite|rejeito|reject)\b[\s\S]*\b(?:decisao|decision)\b/.test(
      folded.value,
    )
  ) {
    const decisionId = extractTargetId(trimmed, folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "reject-decision",
      {
        ...(decisionId ? { decisionId } : {}),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  if (
    /\b(?:criar|crie|create|novo|nova|disparar|dispare|iniciar|inicie|abrir|abra)\b[\s\S]*\b(?:trigger|run|execucao)\b/.test(
      folded.value,
    )
  ) {
    const task = extractTask(folded);
    const ticketRef = extractTicketRef(trimmed, folded);
    const reason = explicitReason();
    return resultFor(
      trimmed,
      "create-trigger",
      {
        ...(task ? { task } : {}),
        ...(ticketRef ? { ticketRef } : {}),
        prompt: extractPrompt(trimmed),
        ...(reason ? { reason } : {}),
      },
      null,
      knownSecrets,
    );
  }
  return emptyResult(
    trimmed,
    ["command does not match any structured operation"],
    knownSecrets,
  );
}
