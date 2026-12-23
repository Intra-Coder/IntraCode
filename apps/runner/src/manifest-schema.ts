import path from "node:path";
import {
  RESOURCE_KINDS,
  type ResourceKind,
} from "@software-factory/core";
import {
  isInsidePath,
  isPlainObject,
  validateProcessIdentity,
} from "./ownership";

const PHASES = [
  "allocated",
  "running",
  "delivered",
  "cleanup-deferred",
  "cleaned",
  "failed",
] as const;
const CLEANUP_OUTCOMES = ["completed", "deferred", "blocked"] as const;
const RESOURCE_OUTCOMES = [
  "removed",
  "preserved",
  "deferred",
  "absent",
] as const;
const TRIGGERS = ["run-end", "periodic", "disk-pressure"] as const;

function isString(value: unknown): value is string {
  return typeof value === "string";
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isString);
}

function isNonNegativeNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isResourceKind(value: unknown): value is ResourceKind {
  return (
    typeof value === "string" &&
    (RESOURCE_KINDS as readonly string[]).includes(value)
  );
}

export function validManifestContext(
  runRoot: string,
  worktreePath: string,
  value: unknown,
): boolean {
  if (value === undefined || value === null) return true;
  if (!isPlainObject(value)) return false;
  const context = value;
  const keys = Object.keys(context);
  if (
    keys.length !== 4 ||
    !["version", "checksum", "path", "source"].every((key) =>
      keys.includes(key),
    )
  )
    return false;
  if (
    typeof context.version !== "number" ||
    !Number.isInteger(context.version) ||
    context.version < 1 ||
    typeof context.checksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(context.checksum) ||
    context.source !== "orchestrator" ||
    typeof context.path !== "string"
  )
    return false;
  const expected = path.join(runRoot, "context.json");
  return (
    context.path === expected &&
    path.resolve(context.path) === path.resolve(expected) &&
    isInsidePath(runRoot, context.path) &&
    !isInsidePath(worktreePath, context.path)
  );
}

export function validManifestContextFacts(value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (!isPlainObject(value)) return false;
  const facts = value;
  const keys = Object.keys(facts);
  if (
    keys.length !== 4 ||
    !["baseRef", "task", "ticketRef", "prompt"].every((key) =>
      keys.includes(key),
    )
  )
    return false;
  return (
    typeof facts.baseRef === "string" &&
    facts.baseRef.length > 0 &&
    typeof facts.task === "string" &&
    facts.task.length > 0 &&
    typeof facts.ticketRef === "string" &&
    facts.ticketRef.length > 0 &&
    typeof facts.prompt === "string"
  );
}

const MANIFEST_RECOVERY_KEYS = new Set([
  "path",
  "checksum",
  "reason",
  "kind",
  "relativePath",
  "baseCommit",
  "files",
  "head",
  "status",
  "createdAt",
  "bundle",
]);

function validRecoveryRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (path.isAbsolute(value)) return false;
  const segments = value.split(/[\\/]+/);
  return segments.every(
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  );
}

export function validManifestRecovery(
  runRoot: string,
  value: unknown,
): boolean {
  if (!isPlainObject(value)) return false;
  if (!Object.keys(value).every((key) => MANIFEST_RECOVERY_KEYS.has(key)))
    return false;
  if (
    typeof value.path !== "string" ||
    typeof value.reason !== "string" ||
    value.reason.trim() === "" ||
    typeof value.checksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.checksum) ||
    typeof value.kind !== "string" ||
    !(RESOURCE_KINDS as readonly string[]).includes(value.kind) ||
    !validRecoveryRelativePath(value.relativePath) ||
    !(
      value.baseCommit === null ||
      (typeof value.baseCommit === "string" &&
        /^[a-f0-9]{40}$/.test(value.baseCommit))
    ) ||
    typeof value.createdAt !== "string" ||
    value.createdAt.trim() === "" ||
    (value.head !== undefined && !isString(value.head)) ||
    (value.status !== undefined && !isString(value.status)) ||
    !Array.isArray(value.files)
  )
    return false;
  for (const file of value.files) {
    if (
      !isPlainObject(file) ||
      !validRecoveryRelativePath(file.path) ||
      !isString(file.checksum) ||
      !/^[a-f0-9]{64}$/.test(file.checksum) ||
      !isNonNegativeNumber(file.bytes)
    )
      return false;
  }
  const runRootResolved = path.resolve(runRoot);
  const runtimeRoot = path.dirname(path.dirname(runRootResolved));
  const runId = path.basename(runRootResolved);
  const recoveryRoot = path.join(runtimeRoot, "recovery", runId);
  if (
    !isInsidePath(recoveryRoot, value.path) ||
    path.resolve(value.path) !== value.path
  )
    return false;
  const base = path.join(recoveryRoot, value.relativePath);
  const allowed =
    value.path === base || new RegExp(`^${escapeRegExp(base)}\\.[0-9]+$`).test(value.path);
  if (!allowed) return false;
  if (value.bundle !== undefined) {
    if (
      !isPlainObject(value.bundle) ||
      !isString(value.bundle.path) ||
      !isString(value.bundle.checksum) ||
      !/^[a-f0-9]{64}$/.test(value.bundle.checksum) ||
      !isNonNegativeNumber(value.bundle.bytes) ||
      (value.bundle.head !== undefined && !isString(value.bundle.head)) ||
      !isInsidePath(value.path, value.bundle.path) ||
      path.resolve(value.bundle.path) !== value.bundle.path
    )
      return false;
  }
  return true;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function validProof(proof: unknown): boolean {
  if (!isPlainObject(proof) || typeof proof.type !== "string") return false;
  switch (proof.type) {
    case "run-path":
      return isString(proof.runId) && isString(proof.relativePath);
    case "process":
      return validateProcessIdentity(proof.identity).identity !== undefined;
    case "database":
      return (
        isString(proof.runId) &&
        isString(proof.database) &&
        isString(proof.marker) &&
        (proof.provenance === "postgres-marker" ||
          proof.provenance === "run-binding")
      );
    case "process-and-path":
      return (
        isString(proof.runId) &&
        isString(proof.relativePath) &&
        validateProcessIdentity(proof.identity).identity !== undefined
      );
    default:
      return false;
  }
}

function validResourceEntry(entry: unknown): boolean {
  if (!isPlainObject(entry)) return false;
  if (!isResourceKind(entry.kind)) return false;
  if (!isString(entry.createdAt)) return false;
  if (!validProof(entry.proof)) return false;
  if (entry.path !== undefined && !isString(entry.path)) return false;
  if (entry.name !== undefined && !isString(entry.name)) return false;
  if (
    entry.approximateBytes !== undefined &&
    !isNonNegativeNumber(entry.approximateBytes)
  )
    return false;
  return true;
}

function validCleanupResource(runRoot: string, value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (
    !isString(value.id) ||
    !isResourceKind(value.kind) ||
    typeof value.outcome !== "string" ||
    !(RESOURCE_OUTCOMES as readonly string[]).includes(value.outcome) ||
    !isStringArray(value.reasons) ||
    !isNonNegativeNumber(value.freedBytes) ||
    !isString(value.recordedAt)
  )
    return false;
  if (value.path !== undefined && !isString(value.path)) return false;
  if (value.name !== undefined && !isString(value.name)) return false;
  if (
    value.recovery !== undefined &&
    !validManifestRecovery(runRoot, value.recovery)
  )
    return false;
  return true;
}

function validCleanup(runRoot: string, value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.outcome !== "string" ||
    !(CLEANUP_OUTCOMES as readonly string[]).includes(value.outcome) ||
    !isString(value.evaluatedAt) ||
    !isStringArray(value.reasons) ||
    !isNonNegativeNumber(value.freedBytes) ||
    !Array.isArray(value.resources) ||
    !Array.isArray(value.removed) ||
    !Array.isArray(value.preserved) ||
    !Array.isArray(value.deferred) ||
    typeof value.worktreeRemoved !== "boolean"
  )
    return false;
  if (value.trigger !== undefined) {
    if (
      typeof value.trigger !== "string" ||
      !(TRIGGERS as readonly string[]).includes(value.trigger)
    )
      return false;
  }
  for (const list of [
    value.resources,
    value.removed,
    value.preserved,
    value.deferred,
  ]) {
    if (!list.every((entry) => validCleanupResource(runRoot, entry)))
      return false;
  }
  return true;
}

export function validManifestCleanup(
  runRoot: string,
  value: unknown,
): boolean {
  return validCleanup(runRoot, value);
}

function validDeliveryProof(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  if (
    typeof value.artifactPersisted !== "boolean" ||
    typeof value.changesPresent !== "boolean" ||
    typeof value.commitPersisted !== "boolean" ||
    typeof value.bundlePersisted !== "boolean"
  )
    return false;
  if (
    value.verificationNote !== undefined &&
    !isString(value.verificationNote)
  )
    return false;
  return true;
}

function validArtifacts(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (artifact) =>
        isPlainObject(artifact) &&
        isString(artifact.kind) &&
        artifact.kind.length > 0 &&
        isString(artifact.path) &&
        artifact.path.length > 0 &&
        isString(artifact.checksum) &&
        artifact.checksum.length > 0,
    )
  );
}

/**
 * Validates the full ownership manifest schema. Any structural failure turns
 * the manifest into an unknown, list-only runtime entry: it never reaches
 * cleanup, sweep or resume paths.
 */
export function validManifestSchema(
  parsed: unknown,
  runRoot: string,
): boolean {
  if (!isPlainObject(parsed)) return false;
  if (
    parsed.version !== 1 ||
    parsed.owner !== "factory" ||
    !isString(parsed.runId) ||
    !/^[a-f0-9-]{36}$/.test(parsed.runId) ||
    parsed.runId !== path.basename(runRoot) ||
    parsed.runRoot !== runRoot ||
    parsed.worktreePath !== path.join(runRoot, "worktree") ||
    !isString(parsed.runRoot) ||
    !isString(parsed.worktreePath) ||
    !isString(parsed.projectId) ||
    !isString(parsed.repoPath) ||
    !isString(parsed.createdAt) ||
    !isString(parsed.updatedAt) ||
    typeof parsed.phase !== "string" ||
    !(PHASES as readonly string[]).includes(parsed.phase) ||
    (parsed.baseCommit !== null && !isString(parsed.baseCommit)) ||
    (parsed.runnerId !== undefined && !isString(parsed.runnerId)) ||
    (parsed.fencingToken !== undefined &&
      !(
        typeof parsed.fencingToken === "number" &&
        Number.isSafeInteger(parsed.fencingToken) &&
        parsed.fencingToken >= 1
      )) ||
    (parsed.synced !== undefined && typeof parsed.synced !== "boolean") ||
    (parsed.cleanupEventSignature !== undefined &&
      !isString(parsed.cleanupEventSignature)) ||
    (parsed.cleanupEventRejected !== undefined &&
      !(
        isPlainObject(parsed.cleanupEventRejected) &&
        isString(parsed.cleanupEventRejected.signature) &&
        typeof parsed.cleanupEventRejected.status === "number" &&
        isString(parsed.cleanupEventRejected.reason) &&
        isString(parsed.cleanupEventRejected.recordedAt)
      ))
  )
    return false;
  if (
    parsed.process !== null &&
    validateProcessIdentity(parsed.process).identity === undefined
  )
    return false;
  if (!validArtifacts(parsed.artifacts)) return false;
  if (
    parsed.deliveryProof !== null &&
    !validDeliveryProof(parsed.deliveryProof)
  )
    return false;
  if (
    parsed.resources !== undefined &&
    (!Array.isArray(parsed.resources) ||
      !parsed.resources.every(validResourceEntry))
  )
    return false;
  if (
    parsed.cleanup !== undefined &&
    !validCleanup(runRoot, parsed.cleanup)
  )
    return false;
  if (
    parsed.context !== undefined &&
    !validManifestContext(
      runRoot,
      path.join(runRoot, "worktree"),
      parsed.context,
    )
  )
    return false;
  if (!validManifestContextFacts(parsed.contextFacts)) return false;
  if (
    parsed.recovery !== undefined &&
    parsed.recovery !== null &&
    !validManifestRecovery(runRoot, parsed.recovery)
  )
    return false;
  if (parsed.outcome !== undefined) {
    const outcome = parsed.outcome;
    if (
      !isPlainObject(outcome) ||
      typeof outcome.status !== "string" ||
      !["succeeded", "failed", "cancelled", "blocked"].includes(
        outcome.status,
      ) ||
      !isPlainObject(outcome.result) ||
      (outcome.error !== undefined && !isString(outcome.error))
    )
      return false;
  }
  return true;
}
