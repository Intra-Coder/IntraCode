import { spawnSync } from "node:child_process";
import { GIT_MAX_BUFFER } from "./git";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CODE_RESTORATION_REFUSAL_REASONS,
  codeRestorationChecksum,
  evaluateCodeRestoration,
  summarizeCodeRestorationProof,
  type CodeRestorationFile,
  type CodeRestorationObservation,
  type CodeRestorationProof,
  type CodeRestorationReference,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { validManifestRecovery } from "./manifest-schema";
import { manifestRecoveryReference, sha256 } from "./recovery";
import {
  isInside,
  RECOVERY_ONLY_NAMES,
  treeFiles,
  type RecoveryRecord,
  type RunManifest,
} from "./runtime";

function contains(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative === "" ||
    (!relative.startsWith("..") && !path.isAbsolute(relative))
  );
}

function canonicalPathFor(candidate: string): string {
  const missing: string[] = [];
  let current = path.resolve(candidate);
  while (true) {
    try {
      const resolved = realpathSync(current);
      return path.join(resolved, ...missing.reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(candidate);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

function runGit(args: string[], cwd?: string) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function referenceFromRecord(
  record: RecoveryRecord | null,
): CodeRestorationReference | null {
  if (!record || record.kind !== "worktree") return null;
  return {
    baseCommit: record.baseCommit ?? "",
    checksum: record.checksum,
    files: record.files.map((file) => ({
      path: file.path,
      checksum: file.checksum,
      bytes: file.bytes,
    })),
    bundleChecksum: record.bundle?.checksum ?? null,
  };
}

function unavailableObservation(): CodeRestorationObservation {
  return {
    present: false,
    baseCommit: null,
    files: null,
    checksum: null,
    bundleChecksum: null,
  };
}

function proofWithoutRestoration(
  expectedBaseCommit: string | null,
  reference: CodeRestorationReference | null,
): CodeRestorationProof {
  return evaluateCodeRestoration({
    expectedBaseCommit,
    reference,
    observation: reference ? unavailableObservation() : null,
  });
}

function withManifestBaseCheck(
  proof: CodeRestorationProof,
  manifestBaseCommit: string | null,
  expectedBaseCommit: string | null,
): CodeRestorationProof {
  if (manifestBaseCommit === expectedBaseCommit) return proof;
  const reasons = CODE_RESTORATION_REFUSAL_REASONS.filter(
    (reason) => reason === "base-mismatch" || proof.reasons.includes(reason),
  );
  return {
    ...proof,
    status: "rejected",
    verified: false,
    reasons,
  };
}

function safeRecoveryRecord(
  manifest: RunManifest,
  runtimeRoot: string,
  record: RecoveryRecord,
): boolean {
  if (!validManifestRecovery(manifest.runRoot, record)) return false;
  const recoveryRoot = path.join(
    path.resolve(runtimeRoot),
    "recovery",
    manifest.runId,
  );
  return (
    record.path === path.resolve(record.path) &&
    isInside(recoveryRoot, record.path) &&
    !contains(manifest.repoPath, record.path) &&
    !contains(manifest.worktreePath, record.path)
  );
}

function observedBundleChecksum(record: RecoveryRecord): string | null {
  const bundle = record.bundle;
  if (!bundle) return null;
  try {
    if (
      !isInside(record.path, bundle.path) ||
      path.resolve(bundle.path) !== bundle.path
    )
      return null;
    const stat = lstatSync(bundle.path);
    if (stat.isSymbolicLink() || !stat.isFile()) return null;
    return sha256(readFileSync(bundle.path));
  } catch {
    return null;
  }
}

function checkoutBase(
  repoPath: string,
  baseCommit: string,
  targetPath: string,
): string | null {
  if (runGit(["init", "-q"], targetPath).status !== 0) return null;
  if (
    runGit(["-C", targetPath, "fetch", "-q", repoPath, baseCommit]).status !==
    0
  )
    return null;
  if (
    runGit(["-C", targetPath, "checkout", "-q", "--detach", "FETCH_HEAD"])
      .status !== 0
  )
    return null;
  const head = runGit(["-C", targetPath, "rev-parse", "HEAD"]);
  if (head.status !== 0) return null;
  const commit = head.stdout.trim();
  return commit || null;
}

export interface RestoreCodeFromRecoveryInput {
  manifest: RunManifest;
  runtimeRoot: string;
  targetPath: string;
  /** Authoritative persisted Run base commit from the Orchestrator. */
  expectedBaseCommit: string | null;
}

export interface RestoreCodeFromRecoveryResult {
  proof: CodeRestorationProof;
  targetPath: string;
  restored: boolean;
}

/**
 * Reconstructs code from the checksummed recovery copy into a fresh directory
 * outside the project checkout, checks out the recorded base commit, verifies
 * every recorded file and the aggregate checksum, and returns a domain proof.
 * A rejected restoration leaves no partial target behind.
 */
export function restoreCodeFromRecovery(
  input: RestoreCodeFromRecoveryInput,
): RestoreCodeFromRecoveryResult {
  const { manifest } = input;
  const runtimeRoot = path.resolve(input.runtimeRoot);
  const targetPath = path.resolve(input.targetPath);
  const repoPath = path.resolve(manifest.repoPath);
  const worktreePath = path.resolve(manifest.worktreePath);
  const canonicalTarget = canonicalPathFor(targetPath);
  const canonicalRepo = canonicalPathFor(repoPath);
  const canonicalWorktree = canonicalPathFor(worktreePath);
  if (
    contains(repoPath, targetPath) ||
    contains(canonicalRepo, canonicalTarget)
  )
    throw new Error("restoration target must be outside the project checkout");
  if (
    contains(worktreePath, targetPath) ||
    contains(canonicalWorktree, canonicalTarget)
  )
    throw new Error("restoration target must be outside the run worktree");

  const expectedBaseCommit = input.expectedBaseCommit;
  const record = manifestRecoveryReference(manifest);
  const reference = referenceFromRecord(record);
  if (record) {
    const recordPath = path.resolve(record.path);
    const canonicalRecord = canonicalPathFor(recordPath);
    if (
      contains(recordPath, targetPath) ||
      contains(canonicalRecord, canonicalTarget)
    )
      throw new Error(
        "restoration target must be outside the recovery copy",
      );
  }
  if (existsSync(targetPath))
    throw new Error("restoration target already exists");

  const manifestBaseCommit = manifest.baseCommit ?? null;
  const finalize = (proof: CodeRestorationProof) =>
    withManifestBaseCheck(proof, manifestBaseCommit, expectedBaseCommit);
  if (
    !record ||
    !reference ||
    !safeRecoveryRecord(manifest, runtimeRoot, record) ||
    !existsSync(record.path)
  ) {
    return {
      proof: finalize(proofWithoutRestoration(expectedBaseCommit, reference)),
      targetPath,
      restored: false,
    };
  }

  let canonical = false;
  try {
    const stat = lstatSync(record.path);
    canonical =
      stat.isDirectory() &&
      !stat.isSymbolicLink() &&
      realpathSync(record.path) === record.path;
  } catch {
    canonical = false;
  }
  if (!canonical) {
    return {
      proof: finalize(proofWithoutRestoration(expectedBaseCommit, reference)),
      targetPath,
      restored: false,
    };
  }

  let observedBase: string | null = null;
  let files: CodeRestorationFile[] | null = null;
  let checksum: string | null = null;
  let bundleChecksum: string | null = null;
  try {
    mkdirSync(path.dirname(targetPath), { recursive: true });
    if (
      typeof expectedBaseCommit === "string" &&
      /^[a-f0-9]{40}$/.test(expectedBaseCommit)
    ) {
      mkdirSync(targetPath);
      observedBase = checkoutBase(repoPath, expectedBaseCommit, targetPath);
    }
    if (observedBase) {
      // Remove the checked-out base tree entries so files deleted by the
      // recovery copy are not reintroduced before overlaying the snapshot.
      for (const entry of readdirSync(targetPath)) {
        if (entry === ".git") continue;
        rmSync(path.join(targetPath, entry), { recursive: true, force: true });
      }
      cpSync(record.path, targetPath, {
        recursive: true,
        force: true,
        filter: (src) => !RECOVERY_ONLY_NAMES.has(path.basename(src)),
      });
      files = treeFiles(targetPath).map((file) => ({
        path: file.path,
        checksum: file.checksum,
        bytes: file.bytes,
      }));
      bundleChecksum = observedBundleChecksum(record);
      checksum = codeRestorationChecksum(files, bundleChecksum);
    }
  } catch {
    files = null;
    checksum = null;
  }

  const proof = finalize(
    evaluateCodeRestoration({
      expectedBaseCommit,
      reference,
      observation: {
        present: true,
        baseCommit: observedBase,
        files,
        checksum,
        bundleChecksum,
      },
    }),
  );
  if (!proof.verified) rmSync(targetPath, { recursive: true, force: true });
  return { proof, targetPath, restored: proof.verified };
}

export function restorationEventIdempotencyKey(
  runId: string,
  proof: CodeRestorationProof,
): string {
  const summary = summarizeCodeRestorationProof(proof);
  return `restoration:${runId}:${summary.status}:${summary.reasons.join(",")}:${summary.expectedBaseCommit ?? "none"}:${summary.referenceChecksum ?? "none"}:${summary.observedChecksum ?? "none"}:${summary.fileCount}`;
}

/**
 * Records the restoration verification event without file contents or secrets.
 * The Orchestrator accepts Runner execution events only while the Run is
 * active (`assigned`/`running`) and assigned to the Runner, so production
 * callers record before the terminal transition; the proof also stays in
 * `run.result.restoration`.
 */
export async function recordRestorationVerification(
  client: RunnerClient,
  runId: string,
  runnerId: string,
  proof: CodeRestorationProof,
  fencingToken?: number,
): Promise<void> {
  const summary = summarizeCodeRestorationProof(proof);
  await client.post(`/api/runs/${runId}/events`, {
    type: "restoration.verified",
    idempotencyKey: restorationEventIdempotencyKey(runId, proof),
    runnerId,
    ...(fencingToken !== undefined ? { fencingToken } : {}),
    data: { runnerId, ...summary },
  });
}

/**
 * Verifies restoration for a Run outcome against the persisted base commit,
 * records the safe audit event and returns the proof for `run.result`. The
 * temporary restoration target lives outside the checkout/worktree and is
 * removed after verification; no write is executed in the project.
 */
export async function verifyRunRestoration(input: {
  manifest: RunManifest;
  runtimeRoot: string;
  client: RunnerClient;
  runnerId: string;
  expectedBaseCommit: string | null;
}): Promise<CodeRestorationProof> {
  const targetPath = path.join(
    os.tmpdir(),
    `sf-restoration-${input.manifest.runId}-${crypto.randomUUID()}`,
  );
  let result: RestoreCodeFromRecoveryResult;
  try {
    result = restoreCodeFromRecovery({
      manifest: input.manifest,
      runtimeRoot: input.runtimeRoot,
      targetPath,
      expectedBaseCommit: input.expectedBaseCommit,
    });
  } finally {
    try {
      rmSync(targetPath, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup of the temporary verification target.
    }
  }
  await recordRestorationVerification(
    input.client,
    input.manifest.runId,
    input.runnerId,
    result.proof,
    input.manifest.fencingToken,
  );
  return result.proof;
}
