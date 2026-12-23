import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  RUN_CONTEXT_REQUIRED_ARTIFACTS,
  isPlainObject,
  type ResourceKind,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import {
  aggregateRecoveryChecksum,
  isInside,
  readManifest,
  RECOVERY_BUNDLE_FILE,
  RECOVERY_ONLY_NAMES,
  RECOVERY_RECORD_FILE,
  runRootFor,
  treeFiles,
  type RecoveryBundle,
  type RecoveryRecord,
  type RunManifest,
} from "./runtime";

export function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

export { RECOVERY_RECORD_FILE };

function uniqueRecoveryPath(preferred: string): string {
  if (!existsSync(preferred)) return preferred;
  for (let suffix = 1; suffix < 10_000; suffix += 1) {
    const candidate = `${preferred}.${suffix}`;
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error("could not allocate a unique recovery path");
}

function allocateRecoveryPath(
  recoveryRoot: string,
  runId: string,
  relativePath: string,
): string {
  const preferred = path.join(recoveryRoot, runId, relativePath);
  if (!isInside(recoveryRoot, preferred)) {
    throw new Error("invalid recovery path");
  }
  const recoveryPath = uniqueRecoveryPath(preferred);
  mkdirSync(path.dirname(recoveryPath), { recursive: true });
  mkdirSync(recoveryPath, { recursive: true, mode: 0o700 });
  return recoveryPath;
}

function copyToRecovery(source: string, recoveryPath: string): void {
  cpSync(source, recoveryPath, {
    recursive: true,
    force: false,
    filter: (src) => !RECOVERY_ONLY_NAMES.has(path.basename(src)),
  });
}

function writeRecoveryRecord(input: {
  recoveryPath: string;
  source: string;
  reason: string;
  kind: ResourceKind;
  relativePath: string;
  baseCommit: string | null;
  extra?: { head?: string; status?: string };
  bundle?: RecoveryBundle;
}): RecoveryRecord {
  const files = treeFiles(input.recoveryPath);
  const record: RecoveryRecord = {
    path: input.recoveryPath,
    reason: input.reason,
    checksum: aggregateRecoveryChecksum(files, input.bundle),
    files,
    ...(input.bundle ? { bundle: input.bundle } : {}),
    ...(input.extra?.head ? { head: input.extra.head } : {}),
    ...(input.extra?.status ? { status: input.extra.status } : {}),
    kind: input.kind,
    relativePath: input.relativePath,
    baseCommit: input.baseCommit,
    createdAt: new Date().toISOString(),
  };
  writeFileSync(
    path.join(input.recoveryPath, RECOVERY_RECORD_FILE),
    `${JSON.stringify({ ...record, source: input.source }, null, 2)}\n`,
    { mode: 0o600 },
  );
  return record;
}

function createCommitBundle(
  source: string,
  recoveryPath: string,
  baseCommit: string | null,
): RecoveryBundle | undefined {
  const head = spawnSync("git", ["-C", source, "rev-parse", "HEAD"], {
    encoding: "utf8",
  });
  if (head.status !== 0 || !head.stdout.trim()) return undefined;
  // HEAD still at the Run's base commit has no local commits to preserve, and
  // a bundle of HEAD would duplicate the whole project history into recovery.
  if (baseCommit && head.stdout.trim() === baseCommit) return undefined;
  const bundlePath = path.join(recoveryPath, RECOVERY_BUNDLE_FILE);
  const created = spawnSync(
    "git",
    ["-C", source, "bundle", "create", bundlePath, "HEAD"],
    { encoding: "utf8" },
  );
  if (created.status !== 0 || !existsSync(bundlePath)) {
    throw new Error(
      `could not preserve local commits: ${(created.stderr || created.stdout || "").trim() || "git bundle failed"}`,
    );
  }
  const content = readFileSync(bundlePath);
  return {
    path: bundlePath,
    checksum: sha256(content),
    bytes: statSync(bundlePath).size,
    head: head.stdout.trim(),
  };
}

/**
 * Copies unpersisted work into the recovery area outside the project checkout.
 * Existing recovery copies are never overwritten: a unique suffix is allocated
 * instead. Worktree copies whose HEAD moved past the Run's base commit also
 * include a standalone git bundle of HEAD so local commits remain
 * reconstructable.
 */
export function preserveToRecovery(
  m: RunManifest,
  runtimeRoot: string,
  relativePath: string,
  kind: ResourceKind,
  reason: string,
  extra: { head?: string; status?: string } = {},
): RecoveryRecord {
  const source = path.join(m.runRoot, relativePath);
  const recoveryRoot = path.join(path.resolve(runtimeRoot), "recovery");
  const recoveryPath = allocateRecoveryPath(
    recoveryRoot,
    m.runId,
    relativePath,
  );
  copyToRecovery(source, recoveryPath);
  let bundle: RecoveryBundle | undefined;
  if (kind === "worktree") {
    bundle = createCommitBundle(source, recoveryPath, m.baseCommit);
  }
  const record = writeRecoveryRecord({
    recoveryPath,
    source,
    reason,
    kind,
    relativePath,
    baseCommit: m.baseCommit,
    extra,
    bundle,
  });
  if (m.recovery == null || kind === "worktree") m.recovery = record;
  return record;
}

export function isCanonicalDirectory(target: string): boolean {
  try {
    const stat = lstatSync(target);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    return realpathSync(target) === target;
  } catch {
    return false;
  }
}

export { treeFiles };

// --- Host loss reconciliation and persisted evidence verification ---

export interface ArtifactVerification {
  kind: string;
  verified: boolean;
  checksum?: string;
  reason?: "absent" | "checksum-mismatch" | "rejected" | "unavailable";
}

export interface PreservedEvidence {
  id: string;
  kind: string;
  path?: string;
  recovery?: {
    path: string;
    checksum: string;
    reason: string;
    kind?: string;
    relativePath?: string;
  } | null;
}

export interface RecoveryDescriptor {
  reason: "host-loss";
  missing: string[];
  manifestValid: boolean;
  runtimeAvailable: boolean;
  worktreePreserved: boolean;
  reference: RecoveryRecord | null;
  preserved: PreservedEvidence[];
  persistedArtifacts: ArtifactVerification[];
  preservationFailure?: string;
}

interface RunDetailShape {
  artifacts?: unknown;
  events?: unknown;
}

export async function verifyPersistedArtifacts(
  client: RunnerClient,
  runId: string,
  artifacts: unknown,
): Promise<ArtifactVerification[]> {
  const listed = Array.isArray(artifacts) ? artifacts : [];
  const results: ArtifactVerification[] = [];
  for (const kind of RUN_CONTEXT_REQUIRED_ARTIFACTS) {
    const record = listed.find(
      (entry) => isPlainObject(entry) && entry.kind === kind,
    ) as Record<string, unknown> | undefined;
    if (!record) {
      results.push({ kind, verified: false, reason: "absent" });
      continue;
    }
    try {
      const stored = await client.get<{
        content?: unknown;
        checksum?: unknown;
      }>(`/api/runs/${runId}/artifacts/${kind}`);
      if (
        !isPlainObject(stored) ||
        typeof stored.content !== "string" ||
        stored.content.length === 0 ||
        typeof stored.checksum !== "string"
      ) {
        results.push({ kind, verified: false, reason: "checksum-mismatch" });
        continue;
      }
      const checksum = sha256(stored.content);
      const listedChecksum =
        typeof record.checksum === "string" ? record.checksum : null;
      if (
        checksum !== stored.checksum.toLowerCase() ||
        (listedChecksum !== null && listedChecksum !== checksum)
      ) {
        results.push({ kind, verified: false, reason: "checksum-mismatch" });
        continue;
      }
      results.push({ kind, verified: true, checksum });
    } catch (error) {
      if (error instanceof RunnerClientError && error.status === 404) {
        results.push({ kind, verified: false, reason: "absent" });
      } else if (
        error instanceof RunnerClientError &&
        (error.status === 400 || error.status === 403)
      ) {
        results.push({ kind, verified: false, reason: "rejected" });
      } else {
        results.push({ kind, verified: false, reason: "unavailable" });
      }
    }
  }
  return results;
}

export async function buildHostLossDescriptor(input: {
  client: RunnerClient;
  runId: string;
  missing: string[];
  manifestValid: boolean;
  runtimeAvailable: boolean;
  worktreePreserved: boolean;
  reference: RecoveryRecord | null;
  preserved?: PreservedEvidence[];
  preservationFailure?: string;
}): Promise<RecoveryDescriptor> {
  const detail = await input.client.get<RunDetailShape>(
    `/api/runs/${input.runId}`,
  );
  const persistedArtifacts = await verifyPersistedArtifacts(
    input.client,
    input.runId,
    detail.artifacts,
  );
  return {
    reason: "host-loss",
    missing: [...new Set(input.missing)].sort(),
    manifestValid: input.manifestValid,
    runtimeAvailable: input.runtimeAvailable,
    worktreePreserved: input.worktreePreserved,
    reference: input.reference,
    preserved: input.preserved ?? [],
    persistedArtifacts,
    ...(input.preservationFailure
      ? { preservationFailure: input.preservationFailure }
      : {}),
  };
}

function compactRecoveryReference(recovery: {
  path: string;
  checksum: string;
  reason: string;
  kind?: string;
  relativePath?: string;
}) {
  return {
    path: recovery.path,
    checksum: recovery.checksum,
    reason: recovery.reason,
    ...(recovery.kind ? { kind: recovery.kind } : {}),
    ...(recovery.relativePath
      ? { relativePath: recovery.relativePath }
      : {}),
  };
}

export function preservedFromCleanup(m: RunManifest): PreservedEvidence[] {
  return (m.cleanup?.preserved ?? []).map((entry) => ({
    id: entry.id,
    kind: entry.kind,
    ...(entry.path ? { path: entry.path } : {}),
    ...(entry.recovery
      ? { recovery: compactRecoveryReference(entry.recovery) }
      : {}),
  }));
}

export function manifestRecoveryReference(
  m: RunManifest,
): RecoveryRecord | null {
  if (m.recovery) return m.recovery;
  const preserved = m.cleanup?.preserved.find((entry) => entry.recovery);
  return preserved?.recovery ?? null;
}

function compactArtifacts(results: ArtifactVerification[]) {
  return results.map((result) => ({
    kind: result.kind,
    verified: result.verified,
    ...(result.checksum ? { checksum: result.checksum } : {}),
    ...(result.reason ? { reason: result.reason } : {}),
  }));
}

function compactReference(reference: RecoveryRecord | null) {
  if (!reference) return null;
  return compactRecoveryReference(reference);
}

export function recoveryEventsFor(
  runnerId: string,
  status: string,
  descriptor: RecoveryDescriptor,
): Array<{ type: string; data: Record<string, unknown> }> {
  const persistedArtifacts = compactArtifacts(descriptor.persistedArtifacts);
  const base: Array<{ type: string; data: Record<string, unknown> }> = [
    {
      type: "host.lost",
      data: {
        runnerId,
        reason: "host-loss",
        missing: descriptor.missing,
        manifestValid: descriptor.manifestValid,
        runtimeAvailable: descriptor.runtimeAvailable,
        worktreePreserved: descriptor.worktreePreserved,
        ...(descriptor.preservationFailure
          ? { preservationFailure: descriptor.preservationFailure }
          : {}),
      },
    },
    {
      type: "recovery.preserved",
      data: {
        runnerId,
        localReference: compactReference(descriptor.reference),
        preserved: descriptor.preserved,
        persistedArtifacts,
        ...(descriptor.preservationFailure
          ? { preservationFailure: descriptor.preservationFailure }
          : {}),
      },
    },
  ];
  for (const artifact of persistedArtifacts) {
    base.push({
      type: "artifact.verified",
      data: {
        runnerId,
        ...artifact,
      },
    });
  }
  base.push({
    type: "run.reconciled",
    data: {
      runnerId,
      status,
      reason: "recovery",
      recoveryReason: "host-loss",
      missing: descriptor.missing,
      reference: compactReference(descriptor.reference),
      persistedArtifacts,
      ...(descriptor.preservationFailure
        ? { preservationFailure: descriptor.preservationFailure }
        : {}),
    },
  });
  return base.map((event) => {
    const signature = sha256(
      JSON.stringify({ type: event.type, data: event.data }),
    );
    return { type: event.type, data: { ...event.data, signature } };
  });
}

function existingEvents(
  raw: unknown,
): Array<{ type: unknown; data: unknown }> {
  return Array.isArray(raw)
    ? raw.filter((entry): entry is { type: unknown; data: unknown } =>
        isPlainObject(entry),
      )
    : [];
}

async function postDedupedEvents(
  client: RunnerClient,
  runId: string,
  events: Array<{ type: string; data: Record<string, unknown> }>,
  options: { runnerId?: string; fencingToken?: number } = {},
): Promise<void> {
  if (events.length === 0) return;
  const detail = await client.get<RunDetailShape>(`/api/runs/${runId}`);
  const existing = existingEvents(detail.events);
  for (const event of events) {
    const signature = event.data.signature;
    const already = existing.some(
      (entry) =>
        entry.type === event.type &&
        isPlainObject(entry.data) &&
        entry.data.signature === signature,
    );
    if (already) continue;
    await client.post(`/api/runs/${runId}/events`, {
      ...event,
      ...(options.runnerId !== undefined
        ? { runnerId: options.runnerId }
        : {}),
      ...(options.fencingToken !== undefined
        ? { fencingToken: options.fencingToken }
        : {}),
    });
  }
}

export async function postRecoveryEvents(
  m: RunManifest,
  client: RunnerClient,
): Promise<void> {
  const result = isPlainObject(m.outcome?.result) ? m.outcome.result : null;
  const descriptor = result?.recovery;
  if (!m.outcome || !m.runnerId || !isPlainObject(descriptor)) return;
  if (descriptor.reason !== "host-loss") return;
  const events = recoveryEventsFor(
    m.runnerId,
    m.outcome.status,
    descriptor as unknown as RecoveryDescriptor,
  );
  await postDedupedEvents(client, m.runId, events, {
    runnerId: m.runnerId,
    fencingToken: m.fencingToken,
  });
}

function reusableRecoveryRecord(
  recoveryPath: string,
): RecoveryRecord | null {
  try {
    const recordPath = path.join(recoveryPath, RECOVERY_RECORD_FILE);
    if (!existsSync(recordPath)) return null;
    const parsed = JSON.parse(readFileSync(recordPath, "utf8")) as RecoveryRecord;
    if (
      parsed.path !== recoveryPath ||
      !Array.isArray(parsed.files) ||
      typeof parsed.checksum !== "string"
    )
      return null;
    let bundle: RecoveryBundle | undefined;
    if (parsed.bundle !== undefined) {
      if (
        !isPlainObject(parsed.bundle) ||
        typeof parsed.bundle.path !== "string" ||
        typeof parsed.bundle.checksum !== "string" ||
        typeof parsed.bundle.bytes !== "number" ||
        path.resolve(parsed.bundle.path) !== parsed.bundle.path ||
        !isInside(recoveryPath, parsed.bundle.path) ||
        !existsSync(parsed.bundle.path) ||
        sha256(readFileSync(parsed.bundle.path)) !== parsed.bundle.checksum
      )
        return null;
      bundle = {
        path: parsed.bundle.path,
        checksum: parsed.bundle.checksum,
        bytes: parsed.bundle.bytes,
        ...(typeof parsed.bundle.head === "string"
          ? { head: parsed.bundle.head }
          : {}),
      };
    }
    const files = treeFiles(recoveryPath);
    if (
      aggregateRecoveryChecksum(files, bundle) !== parsed.checksum ||
      JSON.stringify(files) !== JSON.stringify(parsed.files)
    )
      return null;
    return {
      path: parsed.path,
      reason: parsed.reason,
      checksum: parsed.checksum,
      files: parsed.files,
      ...(bundle ? { bundle } : {}),
      kind: parsed.kind ?? "temp-dir",
      relativePath: parsed.relativePath ?? "runtime",
      baseCommit: parsed.baseCommit ?? null,
      ...(parsed.head ? { head: parsed.head } : {}),
      ...(parsed.status ? { status: parsed.status } : {}),
      createdAt: parsed.createdAt,
    };
  } catch {
    return null;
  }
}

function preserveUnmanifestedRuntime(
  runtimeRoot: string,
  runId: string,
  reason: string,
  baseCommit: string | null = null,
): RecoveryRecord | null {
  const resolvedRuntimeRoot = path.resolve(runtimeRoot);
  const runRoot = runRootFor(resolvedRuntimeRoot, runId);
  if (!existsSync(runRoot)) return null;
  const recoveryRoot = path.join(resolvedRuntimeRoot, "recovery");
  const preferred = path.join(recoveryRoot, runId, "runtime");
  if (!isInside(recoveryRoot, preferred))
    throw new Error("invalid recovery path");
  if (existsSync(preferred)) {
    const existing = reusableRecoveryRecord(preferred);
    if (existing) return existing;
  }
  const recoveryPath = allocateRecoveryPath(recoveryRoot, runId, "runtime");
  copyToRecovery(runRoot, recoveryPath);
  let bundle: RecoveryBundle | undefined;
  const worktree = path.join(runRoot, "worktree");
  if (existsSync(worktree)) {
    bundle = createCommitBundle(worktree, recoveryPath, baseCommit);
  }
  return writeRecoveryRecord({
    recoveryPath,
    source: runRoot,
    reason,
    kind: "temp-dir",
    relativePath: "runtime",
    baseCommit,
    ...(bundle?.head ? { extra: { head: bundle.head } } : {}),
    bundle,
  });
}

export interface HostLossReconcileOptions {
  runtimeRoot: string;
  runnerId: string;
  client: RunnerClient;
}

export interface HostLossReconcileResult {
  reconciled: string[];
  preserved: string[];
}

/**
 * Reconcile active Runs assigned to this Runner that have no valid local
 * manifest, runtime root or expected worktree. Unknown runtime directories are
 * never removed; existing files are copied to the recovery area first.
 */
export async function reconcileHostLoss(
  options: HostLossReconcileOptions,
): Promise<HostLossReconcileResult> {
  const runtimeRoot = path.resolve(options.runtimeRoot);
  const active = await options.client.get<unknown>(
    `/api/runs?assignedRunner=${encodeURIComponent(options.runnerId)}&active=true`,
  );
  if (!Array.isArray(active)) return { reconciled: [], preserved: [] };
  const reconciled: string[] = [];
  const preserved: string[] = [];
  for (const rawRun of active) {
    if (!isPlainObject(rawRun)) continue;
    const runId = typeof rawRun.id === "string" ? rawRun.id : null;
    const status = typeof rawRun.status === "string" ? rawRun.status : null;
    if (!runId || !status || !["assigned", "running"].includes(status))
      continue;
    const runRoot = runRootFor(runtimeRoot, runId);
    const manifest = readManifest(runRoot);
    if (manifest) continue;
    const runtimeAvailable = existsSync(runRoot);
    if (status === "assigned" && !runtimeAvailable) continue;
    const missing: string[] = ["manifest"];
    if (!runtimeAvailable) missing.push("runtime");
    else {
      const worktree = path.join(runRoot, "worktree");
      if (!existsSync(worktree)) missing.push("worktree");
    }
    const reason = "recovery: host loss; unverified runtime preserved for recovery";
    const persistedBaseCommit =
      isPlainObject(rawRun.result) &&
      typeof rawRun.result.baseCommit === "string"
        ? rawRun.result.baseCommit
        : null;
    let reference: RecoveryRecord | null = null;
    let preservationFailure: string | undefined;
    if (runtimeAvailable) {
      try {
        reference = preserveUnmanifestedRuntime(
          runtimeRoot,
          runId,
          reason,
          persistedBaseCommit,
        );
        if (reference) preserved.push(runId);
      } catch {
        reference = null;
        preservationFailure =
          "could not preserve runtime for recovery";
      }
    }
    const descriptor = await buildHostLossDescriptor({
      client: options.client,
      runId,
      missing,
      manifestValid: false,
      runtimeAvailable,
      worktreePreserved:
        runtimeAvailable && existsSync(path.join(runRoot, "worktree")),
      reference,
      preserved: reference
        ? [
            {
              id: `runtime:${runId}`,
              kind: reference.kind ?? "temp-dir",
              path: path.join(runRoot),
              recovery: compactRecoveryReference(reference),
            },
          ]
        : [],
      preservationFailure,
    });
    const events = recoveryEventsFor(options.runnerId, "failed", descriptor);
    const fencingToken =
      typeof rawRun.fencingToken === "number" ? rawRun.fencingToken : undefined;
    await postDedupedEvents(options.client, runId, events, {
      runnerId: options.runnerId,
      fencingToken,
    });
    await options.client.post(`/api/runs/${runId}/status`, {
      runnerId: options.runnerId,
      ...(fencingToken !== undefined ? { fencingToken } : {}),
      status: "failed",
      error: "recovery: host loss; no verified delivery; preserved evidence",
      result: {
        reason: "recovery",
        recovery: descriptor,
        ...(isPlainObject(rawRun.result) &&
        typeof rawRun.result.baseCommit === "string"
          ? { baseCommit: rawRun.result.baseCommit }
          : {}),
      },
    });
    reconciled.push(runId);
  }
  return { reconciled, preserved };
}
