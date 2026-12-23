import { createHash } from "node:crypto";
import { isPlainObject } from "./context";
import {
  rehydrateCodeRestorationProof,
  type CodeRestorationProof,
} from "./restoration";
import type { TaskKind } from "./types";

export const CLEAN_BASE_REFUSAL_REASONS = [
  "missing",
  "corrupt",
  "dirty",
  "base-mismatch",
  "stale",
] as const;
export type CleanBaseRefusalReason =
  (typeof CLEAN_BASE_REFUSAL_REASONS)[number];

/** What a Runner observed in its clone before creating any runtime. */
export interface CleanBaseAttestation {
  baseRef: string;
  baseCommit: string;
  tree: string;
  clean: boolean;
}

/** Orchestrator-issued evidence that a new write Run starts from the base. */
export interface CleanBaseProof {
  version: 1;
  runId: string;
  runnerId: string;
  fencingToken: number;
  baseRef: string;
  baseCommit: string;
  tree: string;
  /** Who read the base branch: the Orchestrator itself or only the Runner. */
  observedBy: "orchestrator" | "runner";
  attestedAt: string;
  checksum: string;
}

const COMMIT_RE = /^[a-f0-9]{40}$/;

function proofChecksum(proof: Omit<CleanBaseProof, "checksum">): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        proof.version,
        proof.runId,
        proof.runnerId,
        proof.fencingToken,
        proof.baseRef,
        proof.baseCommit,
        proof.tree,
        proof.observedBy,
        proof.attestedAt,
      ]),
    )
    .digest("hex");
}

/**
 * Turns a Runner attestation into a proof only when it describes the project
 * base ref, a clean start and, when the Orchestrator could read the branch,
 * the very commit it observed.
 */
export function issueCleanBaseProof(input: {
  runId: string;
  runnerId: string;
  fencingToken: number;
  attestation: unknown;
  expectedBaseRef: string;
  observedBaseCommit: string | null;
  now: Date;
}):
  | { ok: true; proof: CleanBaseProof }
  | { ok: false; reason: CleanBaseRefusalReason } {
  const { attestation } = input;
  if (
    !isPlainObject(attestation) ||
    typeof attestation.baseRef !== "string" ||
    typeof attestation.baseCommit !== "string" ||
    !COMMIT_RE.test(attestation.baseCommit) ||
    typeof attestation.tree !== "string" ||
    !COMMIT_RE.test(attestation.tree)
  )
    return { ok: false, reason: "corrupt" };
  if (attestation.clean !== true) return { ok: false, reason: "dirty" };
  if (
    attestation.baseRef !== input.expectedBaseRef ||
    (input.observedBaseCommit !== null &&
      input.observedBaseCommit !== attestation.baseCommit)
  )
    return { ok: false, reason: "base-mismatch" };
  const facts: Omit<CleanBaseProof, "checksum"> = {
    version: 1,
    runId: input.runId,
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    baseRef: attestation.baseRef,
    baseCommit: attestation.baseCommit,
    tree: attestation.tree,
    observedBy: input.observedBaseCommit === null ? "runner" : "orchestrator",
    attestedAt: input.now.toISOString(),
  };
  return { ok: true, proof: { ...facts, checksum: proofChecksum(facts) } };
}

/** Re-evaluates a persisted proof instead of trusting that it was valid. */
export function rehydrateCleanBaseProof(value: unknown): CleanBaseProof | null {
  if (!isPlainObject(value)) return null;
  const { checksum, ...facts } = value as unknown as CleanBaseProof;
  if (
    facts.version !== 1 ||
    typeof facts.runId !== "string" ||
    typeof facts.runnerId !== "string" ||
    !Number.isSafeInteger(facts.fencingToken) ||
    typeof facts.baseRef !== "string" ||
    !COMMIT_RE.test(String(facts.baseCommit)) ||
    !COMMIT_RE.test(String(facts.tree)) ||
    (facts.observedBy !== "orchestrator" && facts.observedBy !== "runner") ||
    typeof facts.attestedAt !== "string" ||
    checksum !== proofChecksum(facts)
  )
    return null;
  return { ...facts, checksum };
}

/** The slice of a Run that says whether earlier work may exist. */
export interface WriteOriginRun {
  id: string;
  task: TaskKind;
  status: string;
  fencingToken?: number;
  attempts?: readonly string[] | null;
  baseCommit?: string | null;
  result?: unknown;
  reassignments?: readonly { reason: string }[] | null;
}

export type WriteOrigin =
  /** Earlier work or an inherited proof exists: the restoration gate rules. */
  | { kind: "restoration"; proof: CodeRestorationProof | null }
  /** No earlier work: a clean base proof is enough. */
  | {
      kind: "clean-base";
      proof: CleanBaseProof | null;
      reason: CleanBaseRefusalReason | null;
    };

function resultOf(run: WriteOriginRun): Record<string, unknown> {
  return isPlainObject(run.result) ? run.result : {};
}

/**
 * Every Run records a restoration when it ends, and one that delivered
 * everything had no copy to restore: the record is empty. It says that no
 * work was left behind, unlike a copy that did not match.
 */
export function leftNothingToRestore(run: {
  status: string;
  result?: unknown;
}): boolean {
  const result = isPlainObject(run.result) ? run.result : {};
  const { restoration, delivery } = result;
  return (
    run.status === "succeeded" &&
    isPlainObject(delivery) &&
    delivery.state === "persisted" &&
    isPlainObject(restoration) &&
    restoration.reference === null &&
    restoration.observation === null
  );
}

/**
 * Decides which proof a write Run needs. Only a Run whose lineage shows no
 * recovery copy, unfinished execution or orphan work qualifies for a clean
 * base; anything unknown stays behind the restoration gate.
 *
 * `ancestors` go from the immediate predecessor to the oldest Run.
 */
export function resolveWriteOrigin(
  run: WriteOriginRun,
  ancestors: readonly WriteOriginRun[],
): WriteOrigin {
  const unproven: WriteOrigin = { kind: "restoration", proof: null };
  const result = resultOf(run);
  if ("restoration" in result)
    return {
      kind: "restoration",
      proof: rehydrateCodeRestorationProof(result.restoration),
    };

  for (const ancestor of ancestors) {
    const restoration = resultOf(ancestor).restoration;
    if (restoration !== undefined && !leftNothingToRestore(ancestor)) {
      // Rework receives its proof when it is created, bound to its base.
      if (run.task === "rework") return unproven;
      const proof = rehydrateCodeRestorationProof(restoration);
      return {
        kind: "restoration",
        proof:
          proof && proof.expectedBaseCommit === (ancestor.baseCommit ?? null)
            ? proof
            : null,
      };
    }
    // A Harness was authorized and no delivery or restoration came back.
    if ((ancestor.attempts?.length ?? 0) > 0 && ancestor.status !== "succeeded")
      return unproven;
  }
  // Only a saturation transfer happens before any change is made.
  if (
    (run.reassignments ?? []).some(
      (entry) => entry.reason !== "runner-saturation",
    )
  )
    return unproven;

  const stored = result.cleanBase;
  const proof = rehydrateCleanBaseProof(stored);
  if (run.task === "rework") {
    return proof && ancestors.some((ancestor) => ancestor.id === proof.runId)
      ? { kind: "clean-base", proof, reason: null }
      : unproven;
  }
  if (run.task !== "implement" && run.task !== "ratchet") return unproven;
  if (stored === undefined)
    return { kind: "clean-base", proof: null, reason: "missing" };
  if (!proof || proof.runId !== run.id)
    return { kind: "clean-base", proof: null, reason: "corrupt" };
  // A new holder works on another clone and attests it again.
  if (proof.fencingToken !== run.fencingToken)
    return { kind: "clean-base", proof: null, reason: "stale" };
  return { kind: "clean-base", proof, reason: null };
}

/** Whether the current holder may still attest its base for this Run. */
export function cleanBaseAttestationPending(origin: WriteOrigin): boolean {
  return (
    origin.kind === "clean-base" &&
    (origin.reason === "missing" || origin.reason === "stale")
  );
}
