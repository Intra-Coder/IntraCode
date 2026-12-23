import { createHash } from "node:crypto";
import { isPlainObject } from "./context";

export const CODE_RESTORATION_REFUSAL_REASONS = [
  "missing",
  "corrupt",
  "divergent",
  "incomplete",
  "base-mismatch",
] as const;
export type CodeRestorationRefusalReason =
  (typeof CODE_RESTORATION_REFUSAL_REASONS)[number];

export const CODE_RESTORATION_STATUSES = ["verified", "rejected"] as const;
export type CodeRestorationStatus =
  (typeof CODE_RESTORATION_STATUSES)[number];

export interface CodeRestorationFile {
  path: string;
  checksum: string;
  bytes?: number;
}

export interface CodeRestorationReference {
  baseCommit: string;
  checksum: string;
  files: CodeRestorationFile[];
  bundleChecksum?: string | null;
}

export interface CodeRestorationObservation {
  present: boolean;
  baseCommit: string | null;
  files: CodeRestorationFile[] | null;
  checksum: string | null;
  bundleChecksum?: string | null;
}

export interface CodeRestorationProof {
  status: CodeRestorationStatus;
  verified: boolean;
  reasons: CodeRestorationRefusalReason[];
  expectedBaseCommit: string | null;
  reference: CodeRestorationReference | null;
  observation: CodeRestorationObservation | null;
}

export interface CodeRestorationProofSummary {
  status: CodeRestorationStatus;
  verified: boolean;
  reasons: CodeRestorationRefusalReason[];
  expectedBaseCommit: string | null;
  baseCommit: string | null;
  referenceChecksum: string | null;
  observedChecksum: string | null;
  fileCount: number;
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;

function isSafeRelativePath(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.startsWith("/") || value.startsWith("\\")) return false;
  const segments = value.split(/[\\/]+/);
  return segments.every(
    (segment) => segment !== "" && segment !== "." && segment !== "..",
  );
}

function isRestorationFiles(value: unknown): value is CodeRestorationFile[] {
  if (!Array.isArray(value)) return false;
  const seen = new Set<string>();
  for (const file of value) {
    if (!isPlainObject(file)) return false;
    if (!isSafeRelativePath(file.path)) return false;
    if (typeof file.checksum !== "string" || !SHA256_RE.test(file.checksum))
      return false;
    if (
      file.bytes !== undefined &&
      (typeof file.bytes !== "number" ||
        !Number.isFinite(file.bytes) ||
        file.bytes < 0)
    )
      return false;
    if (seen.has(file.path)) return false;
    seen.add(file.path);
  }
  return true;
}

function isValidReference(value: CodeRestorationReference): boolean {
  return (
    typeof value.baseCommit === "string" &&
    COMMIT_RE.test(value.baseCommit) &&
    typeof value.checksum === "string" &&
    SHA256_RE.test(value.checksum) &&
    isRestorationFiles(value.files) &&
    (value.bundleChecksum === undefined ||
      value.bundleChecksum === null ||
      (typeof value.bundleChecksum === "string" &&
        SHA256_RE.test(value.bundleChecksum)))
  );
}

function isValidObservation(value: CodeRestorationObservation): boolean {
  return (
    typeof value.present === "boolean" &&
    (value.baseCommit === null ||
      (typeof value.baseCommit === "string" &&
        COMMIT_RE.test(value.baseCommit))) &&
    (value.files === null || isRestorationFiles(value.files)) &&
    (value.checksum === null ||
      (typeof value.checksum === "string" && SHA256_RE.test(value.checksum))) &&
    (value.bundleChecksum === undefined ||
      value.bundleChecksum === null ||
      (typeof value.bundleChecksum === "string" &&
        SHA256_RE.test(value.bundleChecksum)))
  );
}

/**
 * Canonical aggregate checksum of a code restoration reference. Matches the
 * recovery copy aggregate checksum: `path\0checksum\n` entries in the recorded
 * tree order plus an optional `bundle\0checksum\n` entry for preserved local
 * commits.
 */
export function codeRestorationChecksum(
  files: CodeRestorationFile[],
  bundleChecksum: string | null = null,
): string {
  return createHash("sha256")
    .update(
      files.map((file) => `${file.path}\0${file.checksum}\n`).join("") +
        (bundleChecksum ? `bundle\0${bundleChecksum}\n` : ""),
    )
    .digest("hex");
}

/**
 * Evaluates a restoration observation against the recorded recovery copy
 * reference and the expected base commit. A proof is verified only when the
 * base commit and every recorded file content/checksum are reproduced.
 */
export function evaluateCodeRestoration(input: {
  expectedBaseCommit: string | null;
  reference: CodeRestorationReference | null;
  observation: CodeRestorationObservation | null;
}): CodeRestorationProof {
  const { expectedBaseCommit, reference, observation } = input;
  const reasons = new Set<CodeRestorationRefusalReason>();

  if (!reference || !observation || !observation.present) {
    reasons.add("missing");
  }

  if (reference && !isValidReference(reference)) {
    reasons.add("corrupt");
  }
  if (observation && !isValidObservation(observation)) {
    reasons.add("corrupt");
  }

  if (!expectedBaseCommit || !COMMIT_RE.test(expectedBaseCommit)) {
    reasons.add("base-mismatch");
  }
  if (reference && reference.baseCommit !== expectedBaseCommit) {
    reasons.add("base-mismatch");
  }

  if (reference && isValidReference(reference)) {
    const computed = codeRestorationChecksum(
      reference.files,
      reference.bundleChecksum ?? null,
    );
    if (computed !== reference.checksum) reasons.add("divergent");
  }

  if (observation && observation.present) {
    if (observation.baseCommit !== expectedBaseCommit) {
      reasons.add("base-mismatch");
    }
    if (
      reference &&
      isValidReference(reference) &&
      observation.files &&
      observation.checksum &&
      isRestorationFiles(observation.files)
    ) {
      const referenceFiles = new Map(
        reference.files.map((file) => [file.path, file]),
      );
      const observedFiles = new Map(
        observation.files.map((file) => [file.path, file]),
      );
      for (const [path, recorded] of referenceFiles) {
        const observed = observedFiles.get(path);
        if (!observed) {
          reasons.add("incomplete");
        } else if (observed.checksum !== recorded.checksum) {
          reasons.add("corrupt");
        }
      }
      for (const path of observedFiles.keys()) {
        if (!referenceFiles.has(path)) reasons.add("divergent");
      }
      const referenceBundle = reference.bundleChecksum ?? null;
      const observedBundle = observation.bundleChecksum ?? null;
      if (referenceBundle !== observedBundle) {
        if (referenceBundle === null) reasons.add("divergent");
        else if (observedBundle === null) reasons.add("incomplete");
        else reasons.add("corrupt");
      }
      const computedObserved = codeRestorationChecksum(
        observation.files,
        observedBundle,
      );
      if (computedObserved !== observation.checksum) {
        reasons.add("corrupt");
      }
      if (
        observation.checksum !== reference.checksum &&
        !reasons.has("corrupt") &&
        !reasons.has("divergent") &&
        !reasons.has("incomplete")
      ) {
        reasons.add("divergent");
      }
    } else if (reference) {
      if (observation.files === null || observation.checksum === null) {
        reasons.add("corrupt");
      }
    }
  }

  const orderedReasons = CODE_RESTORATION_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const verified = orderedReasons.length === 0;
  return {
    status: verified ? "verified" : "rejected",
    verified,
    reasons: orderedReasons,
    expectedBaseCommit,
    reference,
    observation,
  };
}

/** Safe projection for audit events and authorization checks. */
export function summarizeCodeRestorationProof(
  proof: CodeRestorationProof,
): CodeRestorationProofSummary {
  return {
    status: proof.status,
    verified: proof.verified,
    reasons: [...proof.reasons],
    expectedBaseCommit: proof.expectedBaseCommit,
    baseCommit:
      proof.observation?.baseCommit ?? proof.reference?.baseCommit ?? null,
    referenceChecksum: proof.reference?.checksum ?? null,
    observedChecksum: proof.observation?.checksum ?? null,
    fileCount: proof.reference?.files.length ?? proof.observation?.files?.length ?? 0,
  };
}

function parseFiles(value: unknown): unknown[] | null {
  if (!Array.isArray(value)) return null;
  return value.map((entry) =>
    isPlainObject(entry)
      ? {
          path: typeof entry.path === "string" ? entry.path : "",
          checksum: typeof entry.checksum === "string" ? entry.checksum : "",
          ...(typeof entry.bytes === "number" ? { bytes: entry.bytes } : {}),
        }
      : { path: "", checksum: "" },
  );
}

function parseReference(value: unknown): CodeRestorationReference | null {
  if (!isPlainObject(value)) return null;
  // Preserve malformed raw shapes so evaluation rejects them as corrupt
  // instead of coercing them into an empty, well-formed reference.
  const files =
    Array.isArray(value.files) ? parseFiles(value.files) : value.files;
  return {
    baseCommit: typeof value.baseCommit === "string" ? value.baseCommit : "",
    checksum: typeof value.checksum === "string" ? value.checksum : "",
    files: files as CodeRestorationFile[],
    bundleChecksum: value.bundleChecksum as string | null | undefined,
  };
}

function parseObservation(value: unknown): CodeRestorationObservation | null {
  if (!isPlainObject(value)) return null;
  const files =
    value.files === undefined || value.files === null
      ? null
      : Array.isArray(value.files)
        ? parseFiles(value.files)
        : value.files;
  return {
    present: value.present === true,
    baseCommit:
      value.baseCommit === undefined || value.baseCommit === null
        ? null
        : (value.baseCommit as string),
    files: files as CodeRestorationFile[] | null,
    checksum:
      value.checksum === undefined || value.checksum === null
        ? null
        : (value.checksum as string),
    bundleChecksum:
      value.bundleChecksum === undefined || value.bundleChecksum === null
        ? value.bundleChecksum
        : (value.bundleChecksum as string),
  };
}

/**
 * Re-evaluates a persisted proof instead of trusting stored flags. Any
 * tampering in the reference or observation produces a rejected proof.
 */
export function rehydrateCodeRestorationProof(
  value: unknown,
): CodeRestorationProof | null {
  if (!isPlainObject(value)) return null;
  const reference = parseReference(value.reference);
  const observation = parseObservation(value.observation);
  if (!reference && !observation) return null;
  return evaluateCodeRestoration({
    expectedBaseCommit:
      typeof value.expectedBaseCommit === "string"
        ? value.expectedBaseCommit
        : null,
    reference,
    observation,
  });
}
