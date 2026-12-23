import { createHash } from "node:crypto";
import {
  BUDGET_SCOPE_ID_PATTERN,
  MAX_BUDGET_SCOPE_ID_LENGTH,
} from "./budgets";
import { containsSensitiveText } from "./redaction";
import type { ValidationResult } from "./types";

export const RATCHET_SELECTION_ARTIFACT_KIND = "ratchet-selection";
export const RATCHET_SELECTION_VERSION = 1;
export const DEFAULT_RATCHET_INTERVAL_SECONDS = 3600;
export const DEFAULT_RATCHET_MAX_FILES = 5;
export const DEFAULT_RATCHET_MAX_CHANGED_LINES = 200;
export const MAX_RATCHET_INTERVAL_SECONDS = 7 * 24 * 60 * 60;
export const MAX_RATCHET_MAX_FILES = 50;
export const MAX_RATCHET_MAX_CHANGED_LINES = 5000;
export const MAX_RATCHET_DEBT_ITEMS = 200;
export const RATCHET_DEBT_ITEM_KEY_PATTERN = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export const RATCHET_DEBT_ITEM_STATUSES = [
  "open",
  "selected",
  "completed",
  "deferred",
] as const;

export type RatchetDebtItemStatus = (typeof RATCHET_DEBT_ITEM_STATUSES)[number];

export const RATCHET_SCHEDULE_REASONS = [
  "ratchet-due",
  "ratchet-not-due",
  "ratchet-disabled",
  "ratchet-unconfigured",
] as const;
export type RatchetScheduleReason = (typeof RATCHET_SCHEDULE_REASONS)[number];

export const RATCHET_SMALL_PR_REASONS = [
  "empty-diff",
  "too-many-files",
  "too-many-lines",
  "outside-scope",
  "missing-scope",
] as const;
export type RatchetSmallPrReason = (typeof RATCHET_SMALL_PR_REASONS)[number];

export interface RatchetConfigDraft {
  projectId: string;
  enabled?: boolean;
  intervalSeconds?: number;
  maxFiles?: number;
  maxChangedLines?: number;
}

export type RatchetConfigInputValidation = ValidationResult<RatchetConfigDraft>;

export interface RatchetConfigView {
  projectId: string;
  enabled: boolean;
  intervalSeconds: number;
  maxFiles: number;
  maxChangedLines: number;
  lastTriggeredAt: string | null;
  lastDecision: Record<string, unknown> | null;
  nextDueAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}

export interface RatchetDebtItemDraft {
  projectId: string;
  key: string;
  title: string;
  description: string;
  area: string;
  paths: string[];
  evidence: string[];
  priority: number;
  maxFiles?: number;
  maxChangedLines?: number;
}

export type RatchetDebtItemInputValidation = ValidationResult<RatchetDebtItemDraft>;

export interface RatchetDebtItemView extends RatchetDebtItemDraft {
  id: string;
  status: RatchetDebtItemStatus;
  maxFiles: number;
  maxChangedLines: number;
  selectedAt: string | null;
  selectedRunId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RatchetScope {
  area: string;
  paths: string[];
  maxFiles: number;
  maxChangedLines: number;
}

export interface RatchetSelectionDocument {
  version: typeof RATCHET_SELECTION_VERSION;
  id: string;
  projectId: string;
  runId: string;
  item: {
    key: string;
    title: string;
    description: string;
    area: string;
    paths: string[];
    evidence: string[];
    priority: number;
  };
  scope: RatchetScope;
  evidence: string[];
  trigger: {
    source: "clock" | "policy";
    at: string;
  };
  limits: {
    maxFiles: number;
    maxChangedLines: number;
  };
}

export interface RatchetDiffStats {
  files: string[];
  fileCount: number;
  additions: number;
  deletions: number;
  changedLines: number;
}

export interface RatchetSmallPrEvaluation {
  ok: boolean;
  reasons: RatchetSmallPrReason[];
  stats: RatchetDiffStats;
  limits: {
    maxFiles: number;
    maxChangedLines: number;
    allowedPaths: string[];
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPositiveSafeInteger(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= 1
  );
}

function validateProjectId(raw: unknown, errors: string[]): string {
  const projectId = typeof raw === "string" ? raw.trim() : "";
  if (!projectId) {
    errors.push("projectId is required");
  } else if (
    projectId.length > MAX_BUDGET_SCOPE_ID_LENGTH ||
    !BUDGET_SCOPE_ID_PATTERN.test(projectId)
  ) {
    errors.push(
      `projectId must match ${BUDGET_SCOPE_ID_PATTERN.source} and be at most ${MAX_BUDGET_SCOPE_ID_LENGTH} characters`,
    );
  }
  return projectId;
}

export function validateRatchetConfigInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): RatchetConfigInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["ratchet config input must be an object"] };
  }
  const errors: string[] = [];
  const projectId = validateProjectId(input.projectId, errors);
  const hasAny =
    input.enabled !== undefined ||
    input.intervalSeconds !== undefined ||
    input.maxFiles !== undefined ||
    input.maxChangedLines !== undefined;
  if (!hasAny) {
    errors.push(
      "enabled, intervalSeconds, maxFiles or maxChangedLines is required",
    );
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    errors.push("enabled must be a boolean");
  }
  if (
    input.intervalSeconds !== undefined &&
    (!isPositiveSafeInteger(input.intervalSeconds) ||
      (input.intervalSeconds as number) > MAX_RATCHET_INTERVAL_SECONDS)
  ) {
    errors.push(
      `intervalSeconds must be an integer between 1 and ${MAX_RATCHET_INTERVAL_SECONDS}`,
    );
  }
  if (
    input.maxFiles !== undefined &&
    (!isPositiveSafeInteger(input.maxFiles) ||
      (input.maxFiles as number) > MAX_RATCHET_MAX_FILES)
  ) {
    errors.push(
      `maxFiles must be an integer between 1 and ${MAX_RATCHET_MAX_FILES}`,
    );
  }
  if (
    input.maxChangedLines !== undefined &&
    (!isPositiveSafeInteger(input.maxChangedLines) ||
      (input.maxChangedLines as number) > MAX_RATCHET_MAX_CHANGED_LINES)
  ) {
    errors.push(
      `maxChangedLines must be an integer between 1 and ${MAX_RATCHET_MAX_CHANGED_LINES}`,
    );
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: RatchetConfigDraft = {
    projectId,
    ...(input.enabled !== undefined
      ? { enabled: input.enabled as boolean }
      : {}),
    ...(input.intervalSeconds !== undefined
      ? { intervalSeconds: input.intervalSeconds as number }
      : {}),
    ...(input.maxFiles !== undefined
      ? { maxFiles: input.maxFiles as number }
      : {}),
    ...(input.maxChangedLines !== undefined
      ? { maxChangedLines: input.maxChangedLines as number }
      : {}),
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["ratchet config input must not contain secrets"],
    };
  }
  return { ok: true, value };
}

function isSafeScopePath(value: string): boolean {
  if (!value || value.length > 300) return false;
  if (value.startsWith("/") || value.startsWith("\\")) return false;
  const segments = value.split(/[\\/]+/);
  return segments.every(
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  );
}

function normalizeList(
  raw: unknown,
  options: {
    field: string;
    errors: string[];
    required: boolean;
    maxItems: number;
    maxLength: number;
    validate?: (value: string) => boolean;
  },
): string[] {
  if (raw === undefined || raw === null) {
    if (options.required) options.errors.push(`${options.field} is required`);
    return [];
  }
  if (!Array.isArray(raw)) {
    options.errors.push(`${options.field} must be an array of strings`);
    return [];
  }
  if (raw.length === 0 && options.required) {
    options.errors.push(`${options.field} must contain at least one entry`);
    return [];
  }
  if (raw.length > options.maxItems) {
    options.errors.push(
      `${options.field} must contain at most ${options.maxItems} entries`,
    );
    return [];
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== "string") {
      options.errors.push(`${options.field} entries must be strings`);
      continue;
    }
    const value = entry.trim();
    if (
      !value ||
      value.length > options.maxLength ||
      (options.validate && !options.validate(value))
    ) {
      options.errors.push(
        `${options.field} contains an invalid entry`,
      );
      continue;
    }
    if (seen.has(value)) continue;
    seen.add(value);
    result.push(value);
  }
  return result;
}

export function validateRatchetDebtItemInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): RatchetDebtItemInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["ratchet debt item input must be an object"] };
  }
  const errors: string[] = [];
  const projectId = validateProjectId(input.projectId, errors);
  const key =
    typeof input.key === "string" ? input.key.trim().toLowerCase() : "";
  if (!key) {
    errors.push("key is required");
  } else if (!RATCHET_DEBT_ITEM_KEY_PATTERN.test(key)) {
    errors.push(
      `key must match ${RATCHET_DEBT_ITEM_KEY_PATTERN.source}`,
    );
  }
  const title = typeof input.title === "string" ? input.title.trim() : "";
  if (!title) {
    errors.push("title is required");
  } else if (title.length > 200) {
    errors.push("title must be at most 200 characters");
  }
  const description =
    typeof input.description === "string" ? input.description.trim() : "";
  if (!description) {
    errors.push("description is required");
  } else if (description.length > 2000) {
    errors.push("description must be at most 2000 characters");
  }
  const area = typeof input.area === "string" ? input.area.trim() : "";
  if (!area) {
    errors.push("area is required");
  } else if (area.length > 120) {
    errors.push("area must be at most 120 characters");
  }
  const paths = normalizeList(input.paths, {
    field: "paths",
    errors,
    required: false,
    maxItems: 20,
    maxLength: 300,
    validate: isSafeScopePath,
  });
  const evidence = normalizeList(input.evidence, {
    field: "evidence",
    errors,
    required: true,
    maxItems: 20,
    maxLength: 500,
  });
  let priority = 50;
  if (input.priority !== undefined) {
    if (
      typeof input.priority !== "number" ||
      !Number.isSafeInteger(input.priority) ||
      input.priority < 0 ||
      input.priority > 1000
    ) {
      errors.push("priority must be an integer between 0 and 1000");
    } else {
      priority = input.priority;
    }
  }
  let maxFiles: number | undefined;
  if (input.maxFiles !== undefined) {
    if (
      !isPositiveSafeInteger(input.maxFiles) ||
      (input.maxFiles as number) > MAX_RATCHET_MAX_FILES
    ) {
      errors.push(
        `maxFiles must be an integer between 1 and ${MAX_RATCHET_MAX_FILES}`,
      );
    } else {
      maxFiles = input.maxFiles as number;
    }
  }
  let maxChangedLines: number | undefined;
  if (input.maxChangedLines !== undefined) {
    if (
      !isPositiveSafeInteger(input.maxChangedLines) ||
      (input.maxChangedLines as number) > MAX_RATCHET_MAX_CHANGED_LINES
    ) {
      errors.push(
        `maxChangedLines must be an integer between 1 and ${MAX_RATCHET_MAX_CHANGED_LINES}`,
      );
    } else {
      maxChangedLines = input.maxChangedLines as number;
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: RatchetDebtItemDraft = {
    projectId,
    key,
    title,
    description,
    area,
    paths,
    evidence,
    priority,
    ...(maxFiles !== undefined ? { maxFiles } : {}),
    ...(maxChangedLines !== undefined ? { maxChangedLines } : {}),
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["ratchet debt item input must not contain secrets"],
    };
  }
  return { ok: true, value };
}

export interface RatchetScheduleEvaluation {
  allowed: boolean;
  due: boolean;
  reason: RatchetScheduleReason;
  nextDueAt: string | null;
}

export function evaluateRatchetSchedule(input: {
  config: Pick<
    RatchetConfigView,
    "enabled" | "intervalSeconds" | "lastTriggeredAt"
  > | null;
  now?: Date | string;
  source: "clock" | "policy";
}): RatchetScheduleEvaluation {
  if (!input.config) {
    return {
      allowed: false,
      due: false,
      reason: "ratchet-unconfigured",
      nextDueAt: null,
    };
  }
  if (!input.config.enabled) {
    return {
      allowed: false,
      due: false,
      reason: "ratchet-disabled",
      nextDueAt: null,
    };
  }
  if (input.source === "policy") {
    return {
      allowed: true,
      due: true,
      reason: "ratchet-due",
      nextDueAt: null,
    };
  }
  const now = input.now ? new Date(input.now) : new Date();
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) {
    return {
      allowed: false,
      due: false,
      reason: "ratchet-not-due",
      nextDueAt: null,
    };
  }
  const last = input.config.lastTriggeredAt
    ? Date.parse(input.config.lastTriggeredAt)
    : Number.NaN;
  if (!Number.isFinite(last)) {
    return {
      allowed: true,
      due: true,
      reason: "ratchet-due",
      nextDueAt: null,
    };
  }
  const nextMs =
    last + Math.max(1, input.config.intervalSeconds) * 1000;
  const nextDueAt = new Date(nextMs).toISOString();
  if (nowMs < nextMs) {
    return {
      allowed: false,
      due: false,
      reason: "ratchet-not-due",
      nextDueAt,
    };
  }
  return {
    allowed: true,
    due: true,
    reason: "ratchet-due",
    nextDueAt: null,
  };
}

export function selectRatchetDebtItem<
  T extends Pick<
    RatchetDebtItemView,
    "key" | "priority" | "status" | "createdAt"
  >,
>(items: readonly T[]): T | null {
  if (!Array.isArray(items) || items.length === 0) return null;
  const open = items.filter((item) => item.status === "open");
  open.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    const byCreated = a.createdAt.localeCompare(b.createdAt);
    if (byCreated !== 0) return byCreated;
    return a.key.localeCompare(b.key);
  });
  return open[0] ?? null;
}

function normalizeDiffPath(value: string): string | null {
  const trimmed = value.trim().replace(/^"+|"+$/g, "");
  if (!trimmed || trimmed === "/dev/null") return null;
  const withoutPrefix = trimmed.replace(/^[ab]\//, "");
  return withoutPrefix || null;
}

export function computeRatchetDiffStats(diff: string): RatchetDiffStats {
  const files = new Map<string, true>();
  let additions = 0;
  let deletions = 0;
  if (typeof diff === "string" && diff.length > 0) {
    for (const line of diff.split(/\r?\n/)) {
      const header = line.match(/^diff --git "?a\/(.+?)"? "?b\/(.+?)"?$/);
      if (header) {
        const first = normalizeDiffPath(header[1]!);
        const second = normalizeDiffPath(header[2]!);
        if (first) files.set(first, true);
        if (second) files.set(second, true);
        continue;
      }
      if (line.startsWith("+++ ") || line.startsWith("--- ")) {
        const normalized = normalizeDiffPath(line.slice(4));
        if (normalized) files.set(normalized, true);
        continue;
      }
      if (line.startsWith("rename to ")) {
        const normalized = normalizeDiffPath(line.slice("rename to ".length));
        if (normalized) files.set(normalized, true);
        continue;
      }
      if (line.startsWith("+") && !line.startsWith("+++")) additions += 1;
      else if (line.startsWith("-") && !line.startsWith("---")) deletions += 1;
    }
  }
  const sortedFiles = [...files.keys()].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
  return {
    files: sortedFiles,
    fileCount: sortedFiles.length,
    additions,
    deletions,
    changedLines: additions + deletions,
  };
}

function pathMatchesScope(path: string, allowed: readonly string[]): boolean {
  return allowed.some((entry) => {
    const normalized = entry.replace(/\/+$/, "");
    return (
      path === normalized ||
      path.startsWith(`${normalized}/`) ||
      path.startsWith(`${normalized}.`)
    );
  });
}

export function evaluateRatchetSmallPr(input: {
  diff: string;
  maxFiles: number;
  maxChangedLines: number;
  allowedPaths?: readonly string[];
}): RatchetSmallPrEvaluation {
  const maxFiles = isPositiveSafeInteger(input.maxFiles) ? input.maxFiles : 0;
  const maxChangedLines = isPositiveSafeInteger(input.maxChangedLines)
    ? input.maxChangedLines
    : 0;
  const allowedPaths = (input.allowedPaths ?? [])
    .map((entry) => entry.trim())
    .filter(Boolean);
  const stats = computeRatchetDiffStats(input.diff);
  const reasons = new Set<RatchetSmallPrReason>();
  if (stats.fileCount === 0 || stats.changedLines === 0) {
    reasons.add("empty-diff");
  }
  if (stats.fileCount > maxFiles) reasons.add("too-many-files");
  if (stats.changedLines > maxChangedLines) reasons.add("too-many-lines");
  if (
    allowedPaths.length > 0 &&
    stats.files.some((file) => !pathMatchesScope(file, allowedPaths))
  ) {
    reasons.add("outside-scope");
  }
  const ordered = RATCHET_SMALL_PR_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  return {
    ok: ordered.length === 0,
    reasons: ordered,
    stats,
    limits: {
      maxFiles,
      maxChangedLines,
      allowedPaths,
    },
  };
}

export function ratchetSelectionChecksum(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

export function createRatchetSelectionDocument(input: {
  id: string;
  projectId: string;
  runId: string;
  item: RatchetDebtItemDraft;
  scope: RatchetScope;
  evidence: readonly string[];
  trigger: { source: "clock" | "policy"; at: string };
}): {
  document: RatchetSelectionDocument;
  content: string;
  checksum: string;
} {
  const document: RatchetSelectionDocument = {
    version: RATCHET_SELECTION_VERSION,
    id: input.id,
    projectId: input.projectId,
    runId: input.runId,
    item: {
      key: input.item.key,
      title: input.item.title,
      description: input.item.description,
      area: input.item.area,
      paths: [...input.item.paths],
      evidence: [...input.item.evidence],
      priority: input.item.priority,
    },
    scope: {
      area: input.scope.area,
      paths: [...input.scope.paths],
      maxFiles: input.scope.maxFiles,
      maxChangedLines: input.scope.maxChangedLines,
    },
    evidence: [...input.evidence],
    trigger: {
      source: input.trigger.source,
      at: input.trigger.at,
    },
    limits: {
      maxFiles: input.scope.maxFiles,
      maxChangedLines: input.scope.maxChangedLines,
    },
  };
  const content = `${JSON.stringify(document, null, 2)}\n`;
  return {
    document,
    content,
    checksum: ratchetSelectionChecksum(content),
  };
}

export function buildRatchetPrompt(
  item: Pick<
    RatchetDebtItemDraft,
    "key" | "title" | "description" | "area" | "paths" | "evidence"
  >,
  scope: RatchetScope,
): string {
  const lines = [
    `Task ratchet, reduza dívida de forma delimitada em um PR pequeno.`,
    `Item de dívida: ${item.key} — ${item.title}`,
    `Descrição: ${item.description}`,
    `Área: ${item.area}`,
    `Escopo permitido: ${scope.paths.length ? scope.paths.join(", ") : item.area}`,
    `Limites do PR pequeno: máximo ${scope.maxFiles} arquivo(s) e ${scope.maxChangedLines} linha(s) alterada(s).`,
    `Evidência: ${item.evidence.join("; ")}`,
    "Altere somente arquivos dentro do escopo permitido, mantenha a mudança pequena e registre verificações determinísticas.",
  ];
  return lines.join("\n");
}

function formatInterval(seconds: number): string {
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

export function formatRatchetConfigLine(
  config: Pick<
    RatchetConfigView,
    | "projectId"
    | "enabled"
    | "intervalSeconds"
    | "maxFiles"
    | "maxChangedLines"
    | "lastTriggeredAt"
    | "nextDueAt"
  >,
): string {
  const state = config.enabled ? "habilitado" : "desabilitado";
  const due = config.nextDueAt ? ` · próxima em ${config.nextDueAt}` : "";
  const last = config.lastTriggeredAt
    ? ` · último disparo ${config.lastTriggeredAt}`
    : " · sem disparo";
  return `Ratchet ${config.projectId}: ${state} · intervalo ${formatInterval(config.intervalSeconds)} · PR pequeno máx ${config.maxFiles} arquivo(s) e ${config.maxChangedLines} linha(s)${last}${due}`;
}

export function formatRatchetDebtItemLine(
  item: Pick<
    RatchetDebtItemView,
    "key" | "title" | "priority" | "status" | "area" | "paths" | "evidence"
  > &
    Partial<RatchetDebtItemView>,
): string {
  return `Item ${item.key} · ${item.title} · status=${item.status} · priority=${item.priority} · área=${item.area}${item.paths.length ? ` · caminhos=${item.paths.join(",")}` : ""} · evidência=${item.evidence.join(";")}`;
}

export interface RatchetSelectionLineInput {
  id: string;
  projectId: string;
  status: string;
  reason: string | null;
  triggerSource: string;
  triggerAt: string;
  debtItemKey: string | null;
  title: string | null;
  scope: RatchetScope | null;
  evidence: string[];
  runId: string | null;
  publication?: {
    status?: string;
    prNumber?: number | null;
    prUrl?: string | null;
  } | null;
}

export function formatRatchetSelectionLine(
  selection: RatchetSelectionLineInput,
): string {
  const item = selection.debtItemKey ?? "sem-item";
  const run = selection.runId ? ` · run=${selection.runId}` : " · run=—";
  const scope = selection.scope
    ? ` · escopo=${selection.scope.paths.length ? selection.scope.paths.join(",") : selection.scope.area} (${selection.scope.maxFiles} arq/${selection.scope.maxChangedLines} lin)`
    : "";
  const pr = selection.publication
    ? selection.publication.prUrl
      ? ` · PR #${selection.publication.prNumber ?? "?"} ${selection.publication.prUrl} (${selection.publication.status ?? "—"})`
      : ` · PR ${selection.publication.status ?? "—"}`
    : "";
  const reason = selection.reason ? ` · motivo=${selection.reason}` : "";
  return `Ratchet ${String(selection.id).slice(0, 8)} · projeto=${selection.projectId} · ${selection.status} · item=${item}${selection.title ? ` (${selection.title})` : ""} · disparo=${selection.triggerSource}@${selection.triggerAt}${scope}${reason}${run}${pr}`;
}
