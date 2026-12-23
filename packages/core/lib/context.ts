import { createHash } from "node:crypto";
import {
  RUN_STATUSES,
  TASK_KINDS,
  type RunStatus,
  type TaskKind,
} from "./types";

export const RUN_CONTEXT_VERSION = 1;
export const SUPPORTED_RUN_CONTEXT_VERSIONS: readonly number[] = [1];
export const DEFAULT_RUN_CONTEXT_MAX_BYTES = 65_536;
export const RUN_CONTEXT_REQUIRED_ARTIFACTS = ["report", "run-summary"];
export const RUN_CONTEXT_KIND = "run-context";
export const RUN_LINEAGE_KINDS = ["retry", "human-response", "rework"] as const;
export type RunLineageKind = (typeof RUN_LINEAGE_KINDS)[number];
export const RUN_CONTEXT_TRUNCATABLE_FIELDS = [
  "attempts",
  "previousRun.artifactChecksums",
  "recovery.references",
] as const;
export type RunContextTruncatedField =
  (typeof RUN_CONTEXT_TRUNCATABLE_FIELDS)[number];

export const RUN_CONTEXT_DELIVERY_STATES: readonly RunContextDeliveryState[] = [
  "pending",
  "persisted",
  "incomplete",
  "blocked",
  "failed",
  "unknown",
];

export const RUN_CONTEXT_CLEANUP_STATES: readonly RunContextCleanupState[] = [
  "pending",
  "deferred",
  "cleaned",
  "blocked",
  "unknown",
];

export type RunContextDeliveryState =
  | "pending"
  | "persisted"
  | "incomplete"
  | "blocked"
  | "failed"
  | "unknown";

export type RunContextCleanupState =
  | "pending"
  | "deferred"
  | "cleaned"
  | "blocked"
  | "unknown";

export const RUN_CONTEXT_AVAILABILITY_REASONS = [
  "missing",
  "corrupt",
  "invalid",
  "forbidden-content",
  "unsupported-version",
  "divergent",
] as const;
export type RunContextAvailabilityReason =
  (typeof RUN_CONTEXT_AVAILABILITY_REASONS)[number];

export interface RunContextSummary {
  available: boolean;
  version?: number;
  checksum?: string;
  reason?: RunContextAvailabilityReason;
  finalized?: boolean;
  executionChecksum?: string;
}

export interface RunContextEnvelope extends RunContextSummary {
  runId: string;
  content?: string;
  context?: RunContextV1;
}

export interface RunContextPolicySummary {
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
}

export interface RunContextAttempt {
  attempt: number;
  model: string;
  effort: string | null;
  outcome: "failed" | "succeeded" | "selected" | null;
  fallbackReason: string | null;
}

export interface RunContextArtifact {
  kind: string;
  path: string;
  checksum: string;
}

export interface RunContextDeliveryProof {
  artifactPersisted: boolean;
  changesPresent: boolean;
  commitPersisted: boolean;
  bundlePersisted: boolean;
}

export interface RunContextDelivery {
  state: RunContextDeliveryState;
  proof: RunContextDeliveryProof | null;
  requiredArtifacts: string[];
}

export interface RunContextCleanup {
  state: RunContextCleanupState;
  worktreeRemoved: boolean | null;
  reasons: string[];
  resourcesRemoved: string[];
  resourcesPreserved: string[];
  recoveryReferences: string[];
}

export interface RunContextRecoveryReference {
  kind: "artifact" | "recovery-area";
  artifactKind: string | null;
  checksum: string | null;
  path: string | null;
}

export interface RunContextRecovery {
  references: RunContextRecoveryReference[];
}

export interface RunContextPreviousRunArtifact {
  kind: string;
  checksum: string;
}

export interface RunContextPreviousRun {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  contextVersion: number | null;
  contextChecksum: string | null;
  baseCommit: string | null;
  deliveryState: RunContextDeliveryState;
  cleanupState: RunContextCleanupState;
  artifactChecksums: RunContextPreviousRunArtifact[];
}

export interface RunContextTruncated {
  fields: RunContextTruncatedField[];
}

export interface RunContextV1 {
  version: 1;
  kind: "run-context";
  run: {
    id: string;
    task: TaskKind;
    ticketRef: string;
    prompt: string;
    createdAt: string;
  };
  project: {
    id: string;
    name: string;
    baseBranch: string;
    policySummary: RunContextPolicySummary;
  };
  base: {
    ref: string | null;
    commit: string | null;
  };
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources: string[];
  };
  attempts: RunContextAttempt[];
  artifacts: RunContextArtifact[];
  delivery: RunContextDelivery;
  cleanup: RunContextCleanup;
  recovery: RunContextRecovery;
  previousRun: RunContextPreviousRun | null;
  truncated: RunContextTruncated;
}

export type RunContext = RunContextV1;

export interface RunContextAttemptInput {
  attempt: number;
  model: string;
  effort?: string | null;
  outcome?: RunContextAttempt["outcome"];
  fallbackReason?: string | null;
}

export interface RunContextRecoveryReferenceInput {
  kind: "artifact" | "recovery-area";
  artifactKind?: string | null;
  checksum?: string | null;
  path?: string | null;
}

export interface RunContextPreviousRunInput {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  contextVersion: number | null;
  contextChecksum: string | null;
  baseCommit: string | null;
  deliveryState: RunContextDeliveryState;
  cleanupState: RunContextCleanupState;
  artifactChecksums?: RunContextPreviousRunArtifact[];
}

export interface RunContextInput {
  run: {
    id: string;
    task: TaskKind;
    ticketRef: string;
    prompt: string;
    createdAt: string;
  };
  project: {
    id: string;
    name: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
  };
  base: {
    ref: string | null;
    commit: string | null;
  };
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources?: string[];
  };
  attempts?: RunContextAttemptInput[];
  artifacts?: RunContextArtifact[];
  delivery?: {
    state?: RunContextDeliveryState;
    proof?: RunContextDeliveryProof | null;
    requiredArtifacts?: string[];
  };
  cleanup?: {
    state?: RunContextCleanupState;
    worktreeRemoved?: boolean | null;
    reasons?: string[];
    resourcesRemoved?: string[];
    resourcesPreserved?: string[];
    recoveryReferences?: string[];
  };
  recovery?: {
    references?: RunContextRecoveryReferenceInput[];
  };
  previousRun?: RunContextPreviousRunInput | null;
}

export type RunContextValidationReason =
  | "invalid"
  | "missing-field"
  | "forbidden-content"
  | "unsupported-version"
  | "checksum-mismatch";

export type RunContextValidation =
  | { ok: true; value: RunContextV1 }
  | {
      ok: false;
      reason: RunContextValidationReason;
      details?: string[];
    };

export type RunContextErrorReason =
  | "invalid"
  | "missing-field"
  | "forbidden-content"
  | "unsupported-version"
  | "too-large"
  | "checksum-mismatch";

/**
 * Safe packaging/validation error. Messages and details never include the
 * rejected value, only a reason code and field paths.
 */
export class RunContextError extends Error {
  readonly reason: RunContextErrorReason;
  readonly details: string[];

  constructor(
    reason: RunContextErrorReason,
    message: string,
    details: string[] = [],
  ) {
    super(message);
    this.name = "RunContextError";
    this.reason = reason;
    this.details = details;
  }
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const GIT_SHA_RE = /^[a-f0-9]{40}$/;

const FORBIDDEN_KEYS = new Set(
  [
    "reasoning",
    "chainOfThought",
    "chain_of_thought",
    "transcript",
    "transcripts",
    "messages",
    "thoughts",
    "env",
    "environment",
    "environmentVariables",
    "secrets",
    "secret",
    "credentials",
    "credential",
    "authorization",
    "apiKey",
    "api_key",
    "token",
    "tokens",
    "password",
    "passwords",
    "passwd",
    "session",
    "sessionId",
    "session_id",
    "cookie",
    "cookies",
    "headers",
    "stdout",
    "stderr",
    "rawOutput",
    "toolOutputs",
  ].map((key) => key.toLowerCase().replace(/[^a-z0-9]/g, "")),
);

const SECRET_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/i,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/i,
  /\bsk-[A-Za-z0-9_-]{16,}\b/,
  /\bghp_[A-Za-z0-9]{20,}\b/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /(?:api[_-]?key|secret|token|password|passwd|authorization)\s*[:=]\s*(?:Bearer\s+)?["']?[A-Za-z0-9_./+=-]{12,}/i,
  /:\/\/[^/\s:@]+:[^/\s@]+@/,
];

const DELIVERY_STATES = RUN_CONTEXT_DELIVERY_STATES;
const CLEANUP_STATES = RUN_CONTEXT_CLEANUP_STATES;
const ATTEMPT_OUTCOMES: readonly (RunContextAttempt["outcome"])[] = [
  "failed",
  "succeeded",
  "selected",
  null,
];

const compareCodePoints = (a: string, b: string): number => {
  let left = 0;
  let right = 0;
  while (left < a.length && right < b.length) {
    const leftPoint = a.codePointAt(left)!;
    const rightPoint = b.codePointAt(right)!;
    if (leftPoint !== rightPoint) return leftPoint < rightPoint ? -1 : 1;
    left += leftPoint > 0xffff ? 2 : 1;
    right += rightPoint > 0xffff ? 2 : 1;
  }
  if (left < a.length) return 1;
  if (right < b.length) return -1;
  return 0;
};

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))].sort(
    compareCodePoints,
  );
}

function sortedUnique<T>(
  values: readonly T[],
  compare: (a: T, b: T) => number,
): T[] {
  const result: T[] = [];
  let previousKey: string | null = null;
  for (const entry of [...values].sort(compare)) {
    const key = JSON.stringify(entry);
    if (key === previousKey) continue;
    result.push(entry);
    previousKey = key;
  }
  return result;
}

function byteLength(value: string): number {
  return new TextEncoder().encode(value).length;
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

function scanForbiddenContent(
  value: unknown,
  path: string,
  details: string[],
  seen = new WeakSet<object>(),
): void {
  if (typeof value === "string") {
    if (SECRET_PATTERNS.some((pattern) => pattern.test(value)))
      details.push(`forbidden content at ${path}`);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanForbiddenContent(entry, `${path}[${index}]`, details, seen),
    );
    return;
  }
  if (!isPlainObject(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (FORBIDDEN_KEYS.has(normalizeKey(key))) {
      details.push(`forbidden key at ${path}.${key}`);
      continue;
    }
    scanForbiddenContent(child, `${path}.${key}`, details, seen);
  }
}

/**
 * Reports the paths (never the values) of run inputs that the run context
 * would reject as forbidden content, so callers can refuse them before a Run
 * is created instead of failing it after the claim.
 */
export function findForbiddenRunContextContent(
  value: Record<string, unknown>,
): string[] {
  const details: string[] = [];
  scanForbiddenContent(value, "$", details);
  return details;
}

function canonicalAttempts(
  attempts: readonly RunContextAttemptInput[],
): RunContextAttempt[] {
  return sortedUnique(
    attempts.map((attempt) => ({
      attempt: attempt.attempt,
      model: attempt.model,
      effort: attempt.effort ?? null,
      outcome: attempt.outcome ?? null,
      fallbackReason: attempt.fallbackReason ?? null,
    })),
    (a, b) =>
      a.attempt - b.attempt ||
      compareCodePoints(String(a.model), String(b.model)) ||
      compareCodePoints(String(a.effort ?? ""), String(b.effort ?? "")) ||
      compareCodePoints(String(a.outcome ?? ""), String(b.outcome ?? "")) ||
      compareCodePoints(
        String(a.fallbackReason ?? ""),
        String(b.fallbackReason ?? ""),
      ),
  );
}

function canonicalArtifacts(
  artifacts: readonly RunContextArtifact[],
): RunContextArtifact[] {
  return sortedUnique(
    artifacts
      .filter((artifact) => artifact.kind !== RUN_CONTEXT_KIND)
      .map((artifact) => ({
        kind: artifact.kind,
        path: artifact.path,
        checksum: artifact.checksum,
      })),
    (a, b) =>
      compareCodePoints(String(a.kind), String(b.kind)) ||
      compareCodePoints(String(a.path), String(b.path)) ||
      compareCodePoints(String(a.checksum), String(b.checksum)),
  );
}

function canonicalRecoveryReferences(
  references: readonly RunContextRecoveryReferenceInput[],
): RunContextRecoveryReference[] {
  return sortedUnique(
    references.map((reference) => ({
      kind: reference.kind,
      artifactKind: reference.artifactKind ?? null,
      checksum: reference.checksum ?? null,
      path: reference.path ?? null,
    })),
    (a, b) =>
      compareCodePoints(String(a.kind), String(b.kind)) ||
      compareCodePoints(
        String(a.artifactKind ?? ""),
        String(b.artifactKind ?? ""),
      ) ||
      compareCodePoints(String(a.checksum ?? ""), String(b.checksum ?? "")) ||
      compareCodePoints(String(a.path ?? ""), String(b.path ?? "")),
  );
}

function canonicalPreviousRunArtifacts(
  artifacts: readonly RunContextPreviousRunArtifact[],
): RunContextPreviousRunArtifact[] {
  return sortedUnique(
    artifacts
      .filter((artifact) => artifact.kind !== RUN_CONTEXT_KIND)
      .map((artifact) => ({
        kind: artifact.kind,
        checksum: artifact.checksum,
      })),
    (a, b) =>
      compareCodePoints(String(a.kind), String(b.kind)) ||
      compareCodePoints(String(a.checksum), String(b.checksum)),
  );
}

function canonicalPolicySummary(
  policy: RunContextPolicySummary,
): RunContextPolicySummary {
  return {
    autonomy: policy.autonomy,
    allowedModels: uniqueSorted(policy.allowedModels ?? []),
    maxAttempts: policy.maxAttempts,
  };
}

function canonicalRequirements(
  requirements: RunContextV1["requirements"],
): RunContextV1["requirements"] {
  return {
    diskMb: requirements.diskMb,
    memoryMb: requirements.memoryMb,
    cpuCores: requirements.cpuCores,
    sharedResources: uniqueSorted(requirements.sharedResources ?? []),
  };
}

function canonicalCleanup(
  cleanup: RunContextInput["cleanup"] = {},
): RunContextCleanup {
  return {
    state: cleanup.state ?? "unknown",
    worktreeRemoved: cleanup.worktreeRemoved ?? null,
    reasons: uniqueSorted(cleanup.reasons ?? []),
    resourcesRemoved: uniqueSorted(cleanup.resourcesRemoved ?? []),
    resourcesPreserved: uniqueSorted(cleanup.resourcesPreserved ?? []),
    recoveryReferences: uniqueSorted(cleanup.recoveryReferences ?? []),
  };
}

function canonicalDelivery(
  delivery: RunContextInput["delivery"] = {},
): RunContextDelivery {
  return {
    state: delivery.state ?? "pending",
    proof: delivery.proof
      ? {
          artifactPersisted: Boolean(delivery.proof.artifactPersisted),
          changesPresent: Boolean(delivery.proof.changesPresent),
          commitPersisted: Boolean(delivery.proof.commitPersisted),
          bundlePersisted: Boolean(delivery.proof.bundlePersisted),
        }
      : null,
    requiredArtifacts: uniqueSorted(
      delivery.requiredArtifacts ?? RUN_CONTEXT_REQUIRED_ARTIFACTS,
    ),
  };
}

function canonicalPreviousRun(
  previousRun: RunContextPreviousRunInput | null | undefined,
): RunContextPreviousRun | null {
  if (!previousRun) return null;
  return {
    runId: previousRun.runId,
    lineageKind: previousRun.lineageKind,
    status: previousRun.status,
    contextVersion: previousRun.contextVersion ?? null,
    contextChecksum: previousRun.contextChecksum ?? null,
    baseCommit: previousRun.baseCommit ?? null,
    deliveryState: previousRun.deliveryState,
    cleanupState: previousRun.cleanupState,
    artifactChecksums: canonicalPreviousRunArtifacts(
      previousRun.artifactChecksums ?? [],
    ),
  };
}

function canonicalizeRunContext(context: RunContextV1): RunContextV1 {
  return {
    version: context.version,
    kind: context.kind,
    run: {
      id: context.run.id,
      task: context.run.task,
      ticketRef: context.run.ticketRef,
      prompt: context.run.prompt,
      createdAt: context.run.createdAt,
    },
    project: {
      id: context.project.id,
      name: context.project.name,
      baseBranch: context.project.baseBranch,
      policySummary: canonicalPolicySummary(context.project.policySummary),
    },
    base: {
      ref: context.base.ref,
      commit: context.base.commit,
    },
    requirements: canonicalRequirements(context.requirements),
    attempts: canonicalAttempts(context.attempts ?? []),
    artifacts: canonicalArtifacts(context.artifacts ?? []),
    delivery: canonicalDelivery(context.delivery),
    cleanup: canonicalCleanup(context.cleanup),
    recovery: {
      references: canonicalRecoveryReferences(
        context.recovery?.references ?? [],
      ),
    },
    previousRun: canonicalPreviousRun(context.previousRun),
    truncated: {
      fields: uniqueSorted(
        context.truncated?.fields ?? [],
      ) as RunContextTruncatedField[],
    },
  };
}

function normalizeCreatedAt(value: unknown): string {
  if (typeof value !== "string") return value as string;
  if (Number.isNaN(Date.parse(value))) return value;
  return new Date(value).toISOString();
}

export function buildRunContext(
  input: RunContextInput,
  options: { maxBytes?: number } = {},
): RunContextV1 {
  const maxBytes = options.maxBytes ?? DEFAULT_RUN_CONTEXT_MAX_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RunContextError(
      "invalid",
      "maxBytes must be a positive integer",
    );
  }
  const policy = isPlainObject(input.project.policy)
    ? input.project.policy
    : {};
  const autonomy =
    typeof policy.autonomy === "number" && Number.isInteger(policy.autonomy)
      ? policy.autonomy
      : null;
  const allowedModels = Array.isArray(policy.allowedModels)
    ? uniqueSorted(
        policy.allowedModels.filter(
          (value): value is string => typeof value === "string",
        ),
      )
    : [];
  const rawMaxAttempts = policy.maxAttempts;
  const maxAttempts =
    rawMaxAttempts === undefined
      ? 2
      : typeof rawMaxAttempts === "number" &&
          Number.isSafeInteger(rawMaxAttempts) &&
          rawMaxAttempts >= 1
        ? rawMaxAttempts
        : null;
  const artifacts = canonicalArtifacts(input.artifacts ?? []);
  const recoveryReferences = canonicalRecoveryReferences([
    ...artifacts.map((artifact) => ({
      kind: "artifact" as const,
      artifactKind: artifact.kind,
      checksum: artifact.checksum,
      path: artifact.path,
    })),
    ...(input.recovery?.references ?? []),
  ]);

  let candidate: RunContextV1 = {
    version: RUN_CONTEXT_VERSION,
    kind: RUN_CONTEXT_KIND,
    run: {
      id: input.run.id,
      task: input.run.task,
      ticketRef: input.run.ticketRef,
      prompt: input.run.prompt,
      createdAt: normalizeCreatedAt(input.run.createdAt),
    },
    project: {
      id: input.project.id,
      name: input.project.name,
      baseBranch: input.project.baseBranch,
      policySummary: canonicalPolicySummary({
        autonomy,
        allowedModels,
        maxAttempts,
      }),
    },
    base: {
      ref: input.base?.ref ?? null,
      commit: input.base?.commit ?? null,
    },
    requirements: canonicalRequirements({
      diskMb: input.requirements.diskMb,
      memoryMb: input.requirements.memoryMb,
      cpuCores: input.requirements.cpuCores,
      sharedResources: input.requirements.sharedResources ?? [],
    }),
    attempts: canonicalAttempts(input.attempts ?? []),
    artifacts,
    delivery: canonicalDelivery(input.delivery),
    cleanup: canonicalCleanup(input.cleanup),
    recovery: { references: recoveryReferences },
    previousRun: canonicalPreviousRun(input.previousRun),
    truncated: { fields: [] },
  };

  const initialValidation = validateRunContext(candidate);
  if (!initialValidation.ok) {
    throw new RunContextError(
      initialValidation.reason === "checksum-mismatch"
        ? "invalid"
        : initialValidation.reason,
      `run context is ${initialValidation.reason}`,
      initialValidation.details,
    );
  }

  const truncatedFields = new Set<RunContextTruncatedField>();
  let content = serializeRunContext(candidate);
  const overLimit = () => byteLength(content) > maxBytes;
  const applyTruncated = () => {
    candidate = canonicalizeRunContext({
      ...candidate,
      truncated: {
        fields: uniqueSorted([...truncatedFields]) as RunContextTruncatedField[],
      },
    });
    content = serializeRunContext(candidate);
  };

  if (overLimit() && candidate.recovery.references.length > 0) {
    truncatedFields.add("recovery.references");
    candidate = { ...candidate, recovery: { references: [] } };
    applyTruncated();
  }
  if (
    overLimit() &&
    candidate.previousRun &&
    candidate.previousRun.artifactChecksums.length > 0
  ) {
    truncatedFields.add("previousRun.artifactChecksums");
    candidate = {
      ...candidate,
      previousRun: { ...candidate.previousRun, artifactChecksums: [] },
    };
    applyTruncated();
  }
  while (overLimit() && candidate.attempts.length > 0) {
    truncatedFields.add("attempts");
    candidate = { ...candidate, attempts: candidate.attempts.slice(1) };
    applyTruncated();
  }
  if (overLimit()) {
    throw new RunContextError(
      "too-large",
      `run context exceeds ${maxBytes} bytes`,
    );
  }

  const finalValidation = verifyRunContext(
    content,
    runContextChecksum(content),
  );
  if (!finalValidation.ok) {
    throw new RunContextError(
      finalValidation.reason === "checksum-mismatch"
        ? "invalid"
        : finalValidation.reason,
      `run context is ${finalValidation.reason}`,
      finalValidation.details,
    );
  }
  return canonicalizeRunContext(finalValidation.value);
}

export function serializeRunContext(context: RunContextV1): string {
  return JSON.stringify(canonicalizeRunContext(context));
}

export function runContextChecksum(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

interface ShapeCollector {
  missing: string[];
  invalid: string[];
}

function expectObject(
  value: unknown,
  path: string,
  keys: readonly string[],
  collector: ShapeCollector,
): Record<string, unknown> | null {
  if (!isPlainObject(value)) {
    collector.invalid.push(`${path} must be an object`);
    return null;
  }
  for (const key of keys) {
    if (!Object.prototype.hasOwnProperty.call(value, key))
      collector.missing.push(`${path}.${key}`);
  }
  for (const key of Object.keys(value)) {
    if (!keys.includes(key)) collector.invalid.push(`unexpected key at ${path}.${key}`);
  }
  return value;
}

function expectString(
  value: unknown,
  path: string,
  collector: ShapeCollector,
  options: { nonEmpty?: boolean; pattern?: RegExp } = {},
): value is string {
  if (typeof value !== "string") {
    collector.invalid.push(`${path} must be a string`);
    return false;
  }
  if (options.nonEmpty && value.length === 0) {
    collector.invalid.push(`${path} must not be empty`);
    return false;
  }
  if (options.pattern && !options.pattern.test(value)) {
    collector.invalid.push(`${path} has invalid format`);
    return false;
  }
  return true;
}

function expectNullableString(
  value: unknown,
  path: string,
  collector: ShapeCollector,
  options: { nonEmpty?: boolean; pattern?: RegExp } = {},
): void {
  if (value === null) return;
  expectString(value, path, collector, options);
}

function expectNumber(
  value: unknown,
  path: string,
  collector: ShapeCollector,
  options: { integer?: boolean; min?: number; positive?: boolean } = {},
): void {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    collector.invalid.push(`${path} must be a finite number`);
    return;
  }
  if (options.integer && !Number.isInteger(value)) {
    collector.invalid.push(`${path} must be an integer`);
    return;
  }
  if (options.positive && value <= 0) {
    collector.invalid.push(`${path} must be positive`);
    return;
  }
  if (options.min !== undefined && value < options.min) {
    collector.invalid.push(`${path} must be >= ${options.min}`);
  }
}

function expectStringArray(
  value: unknown,
  path: string,
  collector: ShapeCollector,
  options: { nonEmptyItems?: boolean; pattern?: RegExp } = {},
): void {
  if (!Array.isArray(value)) {
    collector.invalid.push(`${path} must be an array`);
    return;
  }
  value.forEach((entry, index) => {
    if (typeof entry !== "string") {
      collector.invalid.push(`${path}[${index}] must be a string`);
      return;
    }
    if (options.nonEmptyItems && entry.length === 0)
      collector.invalid.push(`${path}[${index}] must not be empty`);
    if (options.pattern && !options.pattern.test(entry))
      collector.invalid.push(`${path}[${index}] has invalid format`);
  });
}

function requireExactArray(
  value: unknown,
  path: string,
  key: string,
  collector: ShapeCollector,
): unknown[] | null {
  if (!Array.isArray(value)) {
    collector.invalid.push(`${path} must be an array`);
    return null;
  }
  return value;
}

function validateObjectShape(
  value: unknown,
  collector: ShapeCollector,
): RunContextV1 | null {
  const context = expectObject(
    value,
    "$",
    [
      "version",
      "kind",
      "run",
      "project",
      "base",
      "requirements",
      "attempts",
      "artifacts",
      "delivery",
      "cleanup",
      "recovery",
      "previousRun",
      "truncated",
    ],
    collector,
  );
  if (!context) return null;

  if (context.kind !== RUN_CONTEXT_KIND) {
    collector.invalid.push("$.kind must be run-context");
  }

  const run = expectObject(
    context.run,
    "$.run",
    ["id", "task", "ticketRef", "prompt", "createdAt"],
    collector,
  );
  if (run) {
    expectString(run.id, "$.run.id", collector, {
      nonEmpty: true,
      pattern: UUID_RE,
    });
    if (
      typeof run.task !== "string" ||
      !TASK_KINDS.includes(run.task as TaskKind)
    )
      collector.invalid.push("$.run.task is invalid");
    expectString(run.ticketRef, "$.run.ticketRef", collector, {
      nonEmpty: true,
    });
    expectString(run.prompt, "$.run.prompt", collector);
    if (
      expectString(run.createdAt, "$.run.createdAt", collector, {
        nonEmpty: true,
      }) &&
      Number.isNaN(Date.parse(run.createdAt))
    )
      collector.invalid.push("$.run.createdAt must be a timestamp");
  }

  const project = expectObject(
    context.project,
    "$.project",
    ["id", "name", "baseBranch", "policySummary"],
    collector,
  );
  if (project) {
    expectString(project.id, "$.project.id", collector, { nonEmpty: true });
    expectString(project.name, "$.project.name", collector, {
      nonEmpty: true,
    });
    expectString(project.baseBranch, "$.project.baseBranch", collector, {
      nonEmpty: true,
    });
    const policy = expectObject(
      project.policySummary,
      "$.project.policySummary",
      ["autonomy", "allowedModels", "maxAttempts"],
      collector,
    );
    if (policy) {
      if (policy.autonomy !== null)
        expectNumber(policy.autonomy, "$.project.policySummary.autonomy", collector, {
          integer: true,
        });
      expectStringArray(
        policy.allowedModels,
        "$.project.policySummary.allowedModels",
        collector,
        { nonEmptyItems: true },
      );
      if (policy.maxAttempts !== null)
        expectNumber(
          policy.maxAttempts,
          "$.project.policySummary.maxAttempts",
          collector,
          { integer: true, positive: true },
        );
    }
  }

  const base = expectObject(context.base, "$.base", ["ref", "commit"], collector);
  if (base) {
    expectNullableString(base.ref, "$.base.ref", collector, { nonEmpty: true });
    expectNullableString(base.commit, "$.base.commit", collector, {
      pattern: GIT_SHA_RE,
    });
  }

  const requirements = expectObject(
    context.requirements,
    "$.requirements",
    ["diskMb", "memoryMb", "cpuCores", "sharedResources"],
    collector,
  );
  if (requirements) {
    expectNumber(requirements.diskMb, "$.requirements.diskMb", collector, {
      min: 0,
    });
    expectNumber(requirements.memoryMb, "$.requirements.memoryMb", collector, {
      min: 0,
    });
    expectNumber(requirements.cpuCores, "$.requirements.cpuCores", collector, {
      positive: true,
    });
    expectStringArray(
      requirements.sharedResources,
      "$.requirements.sharedResources",
      collector,
      { nonEmptyItems: true },
    );
  }

  const attempts = requireExactArray(
    context.attempts,
    "$.attempts",
    "attempts",
    collector,
  );
  attempts?.forEach((entry, index) => {
    const attempt = expectObject(
      entry,
      `$.attempts[${index}]`,
      ["attempt", "model", "effort", "outcome", "fallbackReason"],
      collector,
    );
    if (!attempt) return;
    expectNumber(
      attempt.attempt,
      `$.attempts[${index}].attempt`,
      collector,
      { integer: true, min: 1 },
    );
    expectString(attempt.model, `$.attempts[${index}].model`, collector, {
      nonEmpty: true,
    });
    expectNullableString(
      attempt.effort,
      `$.attempts[${index}].effort`,
      collector,
      { nonEmpty: true },
    );
    if (
      !ATTEMPT_OUTCOMES.includes(
        attempt.outcome as RunContextAttempt["outcome"],
      )
    )
      collector.invalid.push(`$.attempts[${index}].outcome is invalid`);
    expectNullableString(
      attempt.fallbackReason,
      `$.attempts[${index}].fallbackReason`,
      collector,
    );
  });

  const artifacts = requireExactArray(
    context.artifacts,
    "$.artifacts",
    "artifacts",
    collector,
  );
  artifacts?.forEach((entry, index) => {
    const artifact = expectObject(
      entry,
      `$.artifacts[${index}]`,
      ["kind", "path", "checksum"],
      collector,
    );
    if (!artifact) return;
    if (
      expectString(artifact.kind, `$.artifacts[${index}].kind`, collector, {
        nonEmpty: true,
      }) &&
      artifact.kind === RUN_CONTEXT_KIND
    )
      collector.invalid.push(
        `$.artifacts[${index}].kind must not be ${RUN_CONTEXT_KIND}`,
      );
    expectString(artifact.path, `$.artifacts[${index}].path`, collector, {
      nonEmpty: true,
    });
    expectString(artifact.checksum, `$.artifacts[${index}].checksum`, collector, {
      pattern: SHA256_RE,
    });
  });

  const delivery = expectObject(
    context.delivery,
    "$.delivery",
    ["state", "proof", "requiredArtifacts"],
    collector,
  );
  if (delivery) {
    if (
      !DELIVERY_STATES.includes(delivery.state as RunContextDeliveryState)
    )
      collector.invalid.push("$.delivery.state is invalid");
    if (delivery.proof !== null) {
      const proof = expectObject(
        delivery.proof,
        "$.delivery.proof",
        [
          "artifactPersisted",
          "changesPresent",
          "commitPersisted",
          "bundlePersisted",
        ],
        collector,
      );
      if (proof) {
        for (const key of [
          "artifactPersisted",
          "changesPresent",
          "commitPersisted",
          "bundlePersisted",
        ] as const) {
          if (typeof proof[key] !== "boolean")
            collector.invalid.push(
              `$.delivery.proof.${key} must be a boolean`,
            );
        }
      }
    }
    expectStringArray(
      delivery.requiredArtifacts,
      "$.delivery.requiredArtifacts",
      collector,
      { nonEmptyItems: true },
    );
  }

  const cleanup = expectObject(
    context.cleanup,
    "$.cleanup",
    [
      "state",
      "worktreeRemoved",
      "reasons",
      "resourcesRemoved",
      "resourcesPreserved",
      "recoveryReferences",
    ],
    collector,
  );
  if (cleanup) {
    if (!CLEANUP_STATES.includes(cleanup.state as RunContextCleanupState))
      collector.invalid.push("$.cleanup.state is invalid");
    if (
      cleanup.worktreeRemoved !== null &&
      typeof cleanup.worktreeRemoved !== "boolean"
    )
      collector.invalid.push("$.cleanup.worktreeRemoved must be boolean or null");
    for (const key of [
      "reasons",
      "resourcesRemoved",
      "resourcesPreserved",
      "recoveryReferences",
    ] as const) {
      expectStringArray(cleanup[key], `$.cleanup.${key}`, collector);
    }
  }

  const recovery = expectObject(
    context.recovery,
    "$.recovery",
    ["references"],
    collector,
  );
  if (recovery) {
    const references = requireExactArray(
      recovery.references,
      "$.recovery.references",
      "references",
      collector,
    );
    references?.forEach((entry, index) => {
      const reference = expectObject(
        entry,
        `$.recovery.references[${index}]`,
        ["kind", "artifactKind", "checksum", "path"],
        collector,
      );
      if (!reference) return;
      if (
        reference.kind !== "artifact" &&
        reference.kind !== "recovery-area"
      ) {
        collector.invalid.push(
          `$.recovery.references[${index}].kind is invalid`,
        );
        return;
      }
      expectNullableString(
        reference.artifactKind,
        `$.recovery.references[${index}].artifactKind`,
        collector,
        { nonEmpty: true },
      );
      expectNullableString(
        reference.checksum,
        `$.recovery.references[${index}].checksum`,
        collector,
        { pattern: SHA256_RE },
      );
      expectNullableString(
        reference.path,
        `$.recovery.references[${index}].path`,
        collector,
        { nonEmpty: true },
      );
      if (reference.kind === "artifact") {
        if (reference.artifactKind === null)
          collector.invalid.push(
            `$.recovery.references[${index}].artifactKind is required for artifact`,
          );
        if (reference.checksum === null)
          collector.invalid.push(
            `$.recovery.references[${index}].checksum is required for artifact`,
          );
      } else {
        if (reference.path === null)
          collector.invalid.push(
            `$.recovery.references[${index}].path is required for recovery-area`,
          );
      }
    });
  }

  if (context.previousRun !== null) {
    const previousRun = expectObject(
      context.previousRun,
      "$.previousRun",
      [
        "runId",
        "lineageKind",
        "status",
        "contextVersion",
        "contextChecksum",
        "baseCommit",
        "deliveryState",
        "cleanupState",
        "artifactChecksums",
      ],
      collector,
    );
    if (previousRun) {
      expectString(previousRun.runId, "$.previousRun.runId", collector, {
        nonEmpty: true,
        pattern: UUID_RE,
      });
      if (
        typeof previousRun.lineageKind !== "string" ||
        !RUN_LINEAGE_KINDS.includes(
          previousRun.lineageKind as RunLineageKind,
        )
      )
        collector.invalid.push("$.previousRun.lineageKind is invalid");
      if (
        typeof previousRun.status !== "string" ||
        !RUN_STATUSES.includes(previousRun.status as RunStatus)
      )
        collector.invalid.push("$.previousRun.status is invalid");
      if (previousRun.contextVersion !== null)
        expectNumber(
          previousRun.contextVersion,
          "$.previousRun.contextVersion",
          collector,
          { integer: true, min: 1 },
        );
      expectNullableString(
        previousRun.contextChecksum,
        "$.previousRun.contextChecksum",
        collector,
        { pattern: SHA256_RE },
      );
      if (
        (previousRun.contextVersion === null) !==
        (previousRun.contextChecksum === null)
      )
        collector.invalid.push(
          "$.previousRun contextVersion and contextChecksum must be both set or both null",
        );
      expectNullableString(
        previousRun.baseCommit,
        "$.previousRun.baseCommit",
        collector,
        { pattern: GIT_SHA_RE },
      );
      if (
        !DELIVERY_STATES.includes(
          previousRun.deliveryState as RunContextDeliveryState,
        )
      )
        collector.invalid.push("$.previousRun.deliveryState is invalid");
      if (
        !CLEANUP_STATES.includes(
          previousRun.cleanupState as RunContextCleanupState,
        )
      )
        collector.invalid.push("$.previousRun.cleanupState is invalid");
      const checksums = requireExactArray(
        previousRun.artifactChecksums,
        "$.previousRun.artifactChecksums",
        "artifactChecksums",
        collector,
      );
      checksums?.forEach((entry, index) => {
        const artifact = expectObject(
          entry,
          `$.previousRun.artifactChecksums[${index}]`,
          ["kind", "checksum"],
          collector,
        );
        if (!artifact) return;
        if (
          expectString(
            artifact.kind,
            `$.previousRun.artifactChecksums[${index}].kind`,
            collector,
            { nonEmpty: true },
          ) &&
          artifact.kind === RUN_CONTEXT_KIND
        )
          collector.invalid.push(
            `$.previousRun.artifactChecksums[${index}].kind must not be ${RUN_CONTEXT_KIND}`,
          );
        expectString(
          artifact.checksum,
          `$.previousRun.artifactChecksums[${index}].checksum`,
          collector,
          { pattern: SHA256_RE },
        );
      });
    }
  }

  const truncated = expectObject(
    context.truncated,
    "$.truncated",
    ["fields"],
    collector,
  );
  if (truncated) {
    const fields = requireExactArray(
      truncated.fields,
      "$.truncated.fields",
      "fields",
      collector,
    );
    fields?.forEach((entry, index) => {
      if (
        typeof entry !== "string" ||
        !RUN_CONTEXT_TRUNCATABLE_FIELDS.includes(
          entry as RunContextTruncatedField,
        )
      )
        collector.invalid.push(`$.truncated.fields[${index}] is invalid`);
    });
  }

  return context as unknown as RunContextV1;
}

export function validateRunContext(raw: unknown): RunContextValidation {
  let value: unknown = raw;
  const serializedInput = typeof raw === "string" ? raw : null;
  if (serializedInput !== null) {
    try {
      value = JSON.parse(raw as string);
    } catch {
      return { ok: false, reason: "invalid", details: ["invalid JSON"] };
    }
  }
  if (!isPlainObject(value)) {
    return {
      ok: false,
      reason: "invalid",
      details: ["context must be an object"],
    };
  }

  const forbidden: string[] = [];
  scanForbiddenContent(value, "$", forbidden);
  if (forbidden.length > 0) {
    return { ok: false, reason: "forbidden-content", details: forbidden };
  }

  if (!Object.prototype.hasOwnProperty.call(value, "version")) {
    return {
      ok: false,
      reason: "missing-field",
      details: ["$.version"],
    };
  }
  if (
    typeof value.version !== "number" ||
    !Number.isInteger(value.version)
  ) {
    return {
      ok: false,
      reason: "invalid",
      details: ["$.version must be an integer"],
    };
  }
  if (!SUPPORTED_RUN_CONTEXT_VERSIONS.includes(value.version)) {
    return {
      ok: false,
      reason: "unsupported-version",
      details: [`unsupported version ${value.version}`],
    };
  }

  const collector: ShapeCollector = { missing: [], invalid: [] };
  const parsed = validateObjectShape(value, collector);
  if (collector.missing.length > 0) {
    return { ok: false, reason: "missing-field", details: collector.missing };
  }
  if (collector.invalid.length > 0 || !parsed) {
    return {
      ok: false,
      reason: "invalid",
      details: collector.invalid,
    };
  }
  if (serializedInput !== null) {
    const canonical = serializeRunContext(parsed);
    if (canonical !== serializedInput) {
      return {
        ok: false,
        reason: "invalid",
        details: ["non-canonical serialization"],
      };
    }
  }
  return { ok: true, value: parsed };
}

export function verifyRunContext(
  content: string,
  expectedChecksum: string,
): RunContextValidation {
  if (typeof content !== "string" || typeof expectedChecksum !== "string") {
    return {
      ok: false,
      reason: "invalid",
      details: ["content and checksum must be strings"],
    };
  }
  const actual = runContextChecksum(content);
  if (actual !== expectedChecksum.toLowerCase()) {
    return { ok: false, reason: "checksum-mismatch" };
  }
  return validateRunContext(content);
}

export function isRunLineageKind(value: unknown): value is RunLineageKind {
  return (
    typeof value === "string" &&
    RUN_LINEAGE_KINDS.includes(value as RunLineageKind)
  );
}

export function isGitCommitSha(value: unknown): value is string {
  return typeof value === "string" && GIT_SHA_RE.test(value);
}

const canonicalJsonEqual = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);

/**
 * Exact canonical comparison against a context rebuilt deterministically from
 * the persisted run state (including the configured size limit/truncation).
 */
export function matchesRunContext(
  actual: RunContextV1,
  expected: RunContextV1,
): boolean {
  return serializeRunContext(actual) === serializeRunContext(expected);
}

function attemptMatchesProgression(
  actual: RunContextAttempt,
  expected: RunContextAttempt,
): boolean {
  if (
    actual.attempt !== expected.attempt ||
    actual.model !== expected.model ||
    actual.effort !== expected.effort
  )
    return false;
  if (actual.fallbackReason !== null) {
    if (actual.fallbackReason !== expected.fallbackReason) return false;
  }
  if (actual.outcome === expected.outcome) return true;
  if (actual.outcome === null) return true;
  if (actual.outcome === "selected") {
    return expected.outcome === "failed" || expected.outcome === "succeeded";
  }
  return false;
}

/**
 * Validates an execution snapshot (packaged while running) against the final
 * expected context. Only facts that can legitimately advance during execution
 * are allowed to differ; proof, cleanup, artifacts and attempts remain bound
 * to persisted state, and truncation markers must be structurally consistent.
 */
export function matchesRunContextExecutionSnapshot(
  actual: RunContextV1,
  expectedFinal: RunContextV1,
): boolean {
  if (
    actual.version !== expectedFinal.version ||
    actual.kind !== expectedFinal.kind ||
    !canonicalJsonEqual(actual.run, expectedFinal.run) ||
    !canonicalJsonEqual(actual.project, expectedFinal.project) ||
    !canonicalJsonEqual(actual.base, expectedFinal.base) ||
    !canonicalJsonEqual(actual.requirements, expectedFinal.requirements) ||
    !canonicalJsonEqual(actual.previousRun, expectedFinal.previousRun) ||
    !canonicalJsonEqual(
      actual.delivery.requiredArtifacts,
      expectedFinal.delivery.requiredArtifacts,
    )
  )
    return false;
  if (actual.delivery.state !== "pending" || actual.delivery.proof !== null)
    return false;
  if (
    actual.cleanup.state !== "pending" ||
    actual.cleanup.worktreeRemoved !== null ||
    actual.cleanup.reasons.length > 0 ||
    actual.cleanup.resourcesRemoved.length > 0 ||
    actual.cleanup.resourcesPreserved.length > 0 ||
    actual.cleanup.recoveryReferences.length > 0
  )
    return false;

  const expectedArtifacts = expectedFinal.artifacts;
  for (const artifact of actual.artifacts) {
    if (
      !expectedArtifacts.some(
        (candidate) =>
          candidate.kind === artifact.kind &&
          candidate.path === artifact.path &&
          candidate.checksum === artifact.checksum,
      )
    )
      return false;
  }
  const recoveryTruncated = actual.truncated.fields.includes(
    "recovery.references",
  );
  if (recoveryTruncated) {
    if (actual.recovery.references.length > 0) return false;
  } else {
    const expectedReferences = canonicalRecoveryReferences(
      actual.artifacts.map((artifact) => ({
        kind: "artifact" as const,
        artifactKind: artifact.kind,
        checksum: artifact.checksum,
        path: artifact.path,
      })),
    );
    if (
      !canonicalJsonEqual(actual.recovery.references, expectedReferences)
    )
      return false;
  }

  const attemptsTruncated = actual.truncated.fields.includes("attempts");
  if (attemptsTruncated && actual.attempts.length === 0) return false;
  const expectedAttempts = expectedFinal.attempts;
  if (!attemptsTruncated && actual.attempts.length > expectedAttempts.length)
    return false;
  for (const actualAttempt of actual.attempts) {
    const expectedAttempt = expectedAttempts.find(
      (candidate) => candidate.attempt === actualAttempt.attempt,
    );
    if (
      !expectedAttempt ||
      !attemptMatchesProgression(actualAttempt, expectedAttempt)
    )
      return false;
  }
  return true;
}
