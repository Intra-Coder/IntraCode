import { createHash } from "node:crypto";
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  renameSync,
  lstatSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  RESOURCE_KINDS,
  codeRestorationChecksum,
  parseConsumptionObservation,
  type CleanupTrigger,
  type ConsumptionObservation,
  type DeliveryProof,
  type ProcessIdentity,
  type ResourceEntry,
  type ResourceKind,
} from "@software-factory/core";
import {
  validManifestCleanup,
  validManifestContext,
  validManifestContextFacts,
  validManifestRecovery,
  validManifestSchema,
} from "./manifest-schema";
import {
  isPlainObject,
  processDisplayName,
  sanitizeCleanupRecord,
  sanitizeProcessEntry,
} from "./ownership";

export type { ProcessIdentity } from "@software-factory/core";

export interface ArtifactProof {
  kind: string;
  path: string;
  checksum: string;
}

export interface RecoveryFile {
  path: string;
  checksum: string;
  bytes: number;
}

export interface RecoveryBundle {
  path: string;
  checksum: string;
  bytes: number;
  head?: string;
}

export interface RecoveryRecord {
  path: string;
  reason: string;
  checksum: string;
  files: RecoveryFile[];
  bundle?: RecoveryBundle;
  head?: string;
  status?: string;
  createdAt: string;
  kind?: ResourceKind;
  relativePath?: string;
  baseCommit?: string | null;
}

export type CleanupOutcome =
  | "removed"
  | "preserved"
  | "deferred"
  | "absent";

export interface CleanupResourceOutcome {
  id: string;
  kind: ResourceKind;
  path?: string;
  name?: string;
  outcome: CleanupOutcome;
  reasons: string[];
  freedBytes: number;
  recovery?: RecoveryRecord;
  recordedAt: string;
}

export interface CleanupRecord {
  outcome: "completed" | "deferred" | "blocked";
  trigger?: CleanupTrigger;
  evaluatedAt: string;
  reasons: string[];
  freedBytes: number;
  resources: CleanupResourceOutcome[];
  removed: CleanupResourceOutcome[];
  preserved: CleanupResourceOutcome[];
  deferred: CleanupResourceOutcome[];
  worktreeRemoved: boolean;
}

export interface RunManifestContext {
  version: number;
  checksum: string;
  path: string;
  source: "orchestrator";
}

export interface RunManifestContextFacts {
  baseRef: string;
  task: string;
  ticketRef: string;
  prompt: string;
}

export interface RunManifest {
  version: 1;
  runnerId?: string;
  fencingToken?: number;
  outcome?: {
    status: "succeeded" | "failed" | "cancelled" | "blocked";
    result: Record<string, unknown>;
    error?: string;
  };
  synced?: boolean;
  owner: "factory";
  runId: string;
  projectId: string;
  repoPath: string;
  runRoot: string;
  worktreePath: string;
  phase:
    | "allocated"
    | "running"
    | "delivered"
    | "cleanup-deferred"
    | "cleaned"
    | "failed";
  baseCommit: string | null;
  process: ProcessIdentity | null;
  artifacts: ArtifactProof[];
  deliveryProof: DeliveryProof | null;
  resources?: ResourceEntry[];
  cleanup?: CleanupRecord;
  cleanupEventSignature?: string;
  cleanupEventRejected?: {
    signature: string;
    status: number;
    reason: string;
    recordedAt: string;
  };
  consumption?: ConsumptionObservation;
  recovery?: RecoveryRecord | null;
  context?: RunManifestContext | null;
  contextFacts?: RunManifestContextFacts | null;
  contextFailure?: { reason: string; recordedAt: string } | null;
  createdAt: string;
  updatedAt: string;
}

export function ensureDirectory(pathname: string): void {
  mkdirSync(pathname, { recursive: true });
}

export const RECOVERY_RECORD_FILE = ".factory-recovery.json";
export const RECOVERY_BUNDLE_FILE = ".factory-recovery.bundle";
export const RECOVERY_METADATA_NAMES: ReadonlySet<string> = new Set([
  RECOVERY_RECORD_FILE,
  RECOVERY_BUNDLE_FILE,
  ".factory-recovery.json.bundle",
]);
export const RECOVERY_ONLY_NAMES: ReadonlySet<string> = new Set([
  ".git",
  ...RECOVERY_METADATA_NAMES,
]);

export function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

export function treeFiles(root: string): RecoveryFile[] {
  const files: RecoveryFile[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir).sort()) {
      if (name === ".git" || RECOVERY_METADATA_NAMES.has(name)) continue;
      const full = path.join(dir, name);
      const relative = path.relative(root, full).split(path.sep).join("/");
      const stat = lstatSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else if (stat.isSymbolicLink()) {
        files.push({
          path: relative,
          checksum: createHash("sha256")
            .update(`symlink:${readlinkSync(full)}`)
            .digest("hex"),
          bytes: 0,
        });
      } else if (stat.isFile()) {
        const content = readFileSync(full);
        files.push({
          path: relative,
          checksum: createHash("sha256").update(content).digest("hex"),
          bytes: stat.size,
        });
      }
    }
  };
  walk(root);
  return files;
}

export function aggregateRecoveryChecksum(
  files: RecoveryFile[],
  bundle?: RecoveryBundle,
): string {
  return codeRestorationChecksum(files, bundle?.checksum ?? null);
}

export function verifyRecoveryCopy(manifest: RunManifest): {
  ok: boolean;
  reasons: string[];
} {
  const recovery = manifest.recovery;
  if (!recovery)
    return { ok: false, reasons: ["missing recovery reference"] };
  if (!validManifestRecovery(manifest.runRoot, recovery))
    return { ok: false, reasons: ["invalid recovery reference"] };
  let stat;
  try {
    stat = lstatSync(recovery.path);
  } catch {
    return { ok: false, reasons: ["recovery copy missing"] };
  }
  if (stat.isSymbolicLink() || !stat.isDirectory())
    return { ok: false, reasons: ["recovery copy is not a canonical directory"] };
  try {
    if (realpathSync(recovery.path) !== recovery.path)
      return {
        ok: false,
        reasons: ["recovery copy is not a canonical directory"],
      };
    const files = treeFiles(recovery.path);
    const checksum = aggregateRecoveryChecksum(files, recovery.bundle);
    const reasons: string[] = [];
    if (checksum !== recovery.checksum)
      reasons.push("recovery checksum diverged");
    if (JSON.stringify(files) !== JSON.stringify(recovery.files))
      reasons.push("recovery files diverged");
    return { ok: reasons.length === 0, reasons };
  } catch {
    return { ok: false, reasons: ["recovery copy is unreadable"] };
  }
}

export function runRootFor(runtimeRoot: string, runId: string): string {
  return path.join(runtimeRoot, "runs", runId);
}

export function manifestPath(runRoot: string): string {
  return path.join(runRoot, "ownership.json");
}

export function pathResource(
  kind: ResourceKind,
  runId: string,
  runRoot: string,
  relativePath: string,
  createdAt: string = new Date().toISOString(),
): ResourceEntry {
  return {
    kind,
    path: path.join(runRoot, relativePath),
    proof: { type: "run-path", runId, relativePath },
    createdAt,
  };
}

export function processResource(
  identity: ProcessIdentity,
  createdAt: string = new Date().toISOString(),
): ResourceEntry {
  return {
    kind: "process",
    name: processDisplayName(identity.command),
    proof: { type: "process", identity },
    createdAt,
  };
}

export function contextPathFor(runRoot: string): string {
  return path.join(runRoot, "context.json");
}

export function isSafeContextPath(
  runRoot: string,
  worktreePath: string,
  candidate: unknown,
): candidate is string {
  if (typeof candidate !== "string") return false;
  const expected = contextPathFor(runRoot);
  return (
    candidate === expected &&
    path.resolve(candidate) === path.resolve(expected) &&
    isInside(runRoot, candidate) &&
    !isInside(worktreePath, candidate)
  );
}

function sanitizeManifestNames(manifest: RunManifest): RunManifest {
  if (manifest.resources !== undefined) {
    manifest.resources = manifest.resources.map(sanitizeProcessEntry);
  }
  if (manifest.cleanup !== undefined) {
    manifest.cleanup = sanitizeCleanupRecord(manifest.cleanup);
  }
  const outcomeCleanup = manifest.outcome?.result?.cleanup;
  if (
    isPlainObject(outcomeCleanup) &&
    Array.isArray(outcomeCleanup.resources) &&
    Array.isArray(outcomeCleanup.removed) &&
    Array.isArray(outcomeCleanup.preserved) &&
    Array.isArray(outcomeCleanup.deferred)
  ) {
    manifest.outcome!.result.cleanup = sanitizeCleanupRecord(
      outcomeCleanup as unknown as CleanupRecord,
    );
  }
  return manifest;
}

export function writeManifest(manifest: RunManifest): RunManifest {
  sanitizeManifestNames(manifest);
  if (
    !validManifestContext(
      manifest.runRoot,
      manifest.worktreePath,
      manifest.context,
    )
  )
    throw new Error("unsafe manifest context");
  if (!validManifestContextFacts(manifest.contextFacts))
    throw new Error("unsafe manifest context facts");
  if (
    manifest.recovery !== undefined &&
    manifest.recovery !== null &&
    !validManifestRecovery(manifest.runRoot, manifest.recovery)
  )
    throw new Error("unsafe manifest recovery");
  if (
    manifest.cleanup !== undefined &&
    !validManifestCleanup(manifest.runRoot, manifest.cleanup)
  )
    throw new Error("unsafe manifest cleanup");
  manifest.updatedAt = new Date().toISOString();
  const tmp = manifestPath(manifest.runRoot) + "." + crypto.randomUUID();
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
    flag: "wx",
  });
  renameSync(tmp, manifestPath(manifest.runRoot));
  return manifest;
}

export function readManifest(runRoot: string): RunManifest | null {
  const file = manifestPath(runRoot);
  if (!existsSync(file)) return null;
  try {
    if (lstatSync(file).isSymbolicLink() || realpathSync(runRoot) !== runRoot)
      return null;
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!validManifestSchema(parsed, runRoot)) return null;
    const manifest = parsed as RunManifest;
    if (
      manifest.consumption !== undefined &&
      !parseConsumptionObservation(manifest.consumption).ok
    ) {
      return null;
    }
    if (
      !validManifestContext(
        manifest.runRoot,
        manifest.worktreePath,
        manifest.context,
      ) ||
      !validManifestContextFacts(manifest.contextFacts)
    )
      return null;
    return sanitizeManifestNames(manifest);
  } catch {
    return null;
  }
}

export function listManifests(runtimeRoot: string): RunManifest[] {
  const runsDirectory = path.join(runtimeRoot, "runs");
  if (!existsSync(runsDirectory)) return [];
  const manifests: RunManifest[] = [];
  for (const entry of readdirSync(runsDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const manifest = readManifest(path.join(runsDirectory, entry.name));
    if (manifest) manifests.push(manifest);
  }
  return manifests;
}

function commandOutput(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

/** Does not block the event loop, so the Run keeps its reservations. */
export async function createWorktree(
  repoPath: string,
  ref: string,
  worktreePath: string,
): Promise<{ baseCommit: string }> {
  ensureDirectory(path.dirname(worktreePath));
  await new Promise<void>((resolve, reject) => {
    execFile(
      "git",
      ["-C", repoPath, "worktree", "add", "--detach", worktreePath, ref],
      { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if (!error) return resolve();
        const cause = (stderr || stdout || error.message).trim();
        reject(new Error(`git worktree add failed: ${cause}`));
      },
    );
  });
  const baseCommit = commandOutput("git", [
    "-C",
    worktreePath,
    "rev-parse",
    "HEAD",
  ]);
  if (!baseCommit) throw new Error("could not resolve worktree HEAD");
  return { baseCommit };
}

export function removeOwnedWorktree(
  manifest: RunManifest,
  runtimeRoot: string,
  options: { allowCommittedHead?: boolean } = {},
): void {
  const expectedWorktree = path.join(
    path.resolve(runtimeRoot),
    "runs",
    manifest.runId,
    "worktree",
  );
  if (
    manifest.owner !== "factory" ||
    !manifest.runId ||
    !isInside(runtimeRoot, manifest.worktreePath) ||
    path.resolve(manifest.worktreePath) !== expectedWorktree
  ) {
    throw new Error("refusing to remove worktree without ownership proof");
  }
  if (!existsSync(manifest.worktreePath)) return;
  const changes = manifest.baseCommit
    ? worktreeChanges(expectedWorktree, manifest.baseCommit)
    : null;
  if (
    realpathSync(manifest.worktreePath) !== expectedWorktree ||
    !manifest.baseCommit ||
    !changes ||
    changes.status.length > 0 ||
    (changes.head !== manifest.baseCommit &&
      options.allowCommittedHead !== true) ||
    consumers(expectedWorktree) !== 0
  )
    throw new Error("unsafe worktree");
  const listing = commandOutput("git", [
    "-C",
    manifest.repoPath,
    "worktree",
    "list",
    "--porcelain",
  ]);
  const registeredWorktrees = (listing ?? "")
    .split(/\r?\n/)
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
  if (!registeredWorktrees.includes(manifest.worktreePath)) {
    throw new Error("git no longer recognizes the recorded worktree path");
  }
  const result = spawnSync(
    "git",
    ["-C", manifest.repoPath, "worktree", "remove", manifest.worktreePath],
    { encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `git worktree remove failed: ${(result.stderr || result.stdout || "").trim()}`,
    );
  }
  if (existsSync(manifest.worktreePath)) {
    throw new Error("worktree still exists after git worktree remove");
  }
}

export function worktreeChanges(
  worktreePath: string,
  baseCommit: string,
): {
  changesPresent: boolean;
  status: string;
  head: string;
} {
  const status = commandOutput("git", [
    "-C",
    worktreePath,
    "status",
    "--porcelain",
    "--ignored",
    "--untracked-files=all",
    "--ignore-submodules=none",
  ]);
  if (status === null) throw new Error("cannot verify git status");
  const head =
    commandOutput("git", ["-C", worktreePath, "rev-parse", "HEAD"]) ?? "";
  return {
    changesPresent: status.length > 0 || head !== baseCommit,
    status,
    head,
  };
}

export function captureProcessIdentity(pid: number): ProcessIdentity {
  const meta = commandOutput("ps", [
    "-p",
    String(pid),
    "-o",
    "pgid=,lstart=",
  ]);
  const rawCommand =
    commandOutput("ps", ["-p", String(pid), "-o", "command="]) ?? "";
  if (!meta || !rawCommand) {
    return { pid, pgid: pid, startedAt: "", command: "" };
  }
  const compact = meta.replace(/\s+/g, " ").trim();
  const firstSpace = compact.indexOf(" ");
  const parsedPgid =
    firstSpace > 0 ? Number(compact.slice(0, firstSpace)) : Number.NaN;
  const startedAt =
    firstSpace > 0 ? compact.slice(firstSpace + 1).trim() : "";
  return {
    pid,
    pgid:
      Number.isSafeInteger(parsedPgid) && parsedPgid > 1 ? parsedPgid : pid,
    startedAt,
    // Record the real command line so identity can be re-verified later.
    // Historic manifests that stored the "opencode" marker remain accepted.
    command: rawCommand.trim(),
  };
}

function commandIdentityMatches(recorded: string, current: string): boolean {
  if (!recorded || !current) return false;
  if (recorded === "opencode") return current.includes("opencode");
  return current === recorded;
}

export function processMatches(identity: ProcessIdentity): boolean {
  if (
    !Number.isSafeInteger(identity.pid) ||
    identity.pid <= 1 ||
    !Number.isSafeInteger(identity.pgid) ||
    identity.pgid <= 1 ||
    !identity.startedAt ||
    !identity.command
  )
    return false;
  const current = captureProcessIdentity(identity.pid);
  return (
    current.startedAt === identity.startedAt &&
    current.pgid === identity.pgid &&
    commandIdentityMatches(identity.command, current.command)
  );
}

export function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 1) return false;
  try {
    process.kill(pid, 0);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
  const stat = commandOutput("ps", ["-p", String(pid), "-o", "stat="]);
  if (!stat) return true;
  return !stat.startsWith("Z");
}

export function processGroupAlive(pgid: number): boolean {
  if (!Number.isSafeInteger(pgid) || pgid <= 1) return false;
  try {
    process.kill(-pgid, 0);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    return true;
  }
  const table = commandOutput("ps", ["-ax", "-o", "pgid=,stat="]);
  if (!table) return true;
  const members = table
    .split(/\r?\n/)
    .map((line) => line.trim().match(/^(\d+)\s+(\S+)/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .filter((match) => Number(match[1]) === pgid);
  if (members.length === 0) return false;
  return members.some((match) => !match[2]!.startsWith("Z"));
}

export function terminateProcessGroup(identity: ProcessIdentity): void {
  if (!processMatches(identity)) return;
  try {
    process.kill(-identity.pgid, "SIGTERM");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error;
  }
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    timer.unref?.();
  });
}

/**
 * Terminate a previously recorded process group only while the recorded
 * identity still matches. A diverged identity (possible PID reuse) is never
 * signalled.
 */
export async function terminateOwnedProcess(
  identity: ProcessIdentity,
  options: { graceMs?: number; killWaitMs?: number; pollMs?: number } = {},
): Promise<"terminated" | "absent" | "diverged" | "stuck"> {
  const leaderAlive = processAlive(identity.pid);
  const groupAlive = processGroupAlive(identity.pgid);
  if (!leaderAlive && !groupAlive) return "absent";
  if (!processMatches(identity)) return "diverged";
  try {
    process.kill(-identity.pgid, "SIGTERM");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return "absent";
    return "diverged";
  }
  const pollMs = options.pollMs ?? 25;
  const graceMs = options.graceMs ?? 1000;
  const graceDeadline = Date.now() + graceMs;
  while (Date.now() < graceDeadline) {
    if (!processAlive(identity.pid) && !processGroupAlive(identity.pgid))
      return "terminated";
    await pause(pollMs);
  }
  if (!processAlive(identity.pid) && !processGroupAlive(identity.pgid))
    return "terminated";
  if (processMatches(identity)) {
    try {
      process.kill(-identity.pgid, "SIGKILL");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH")
        return "terminated";
    }
  }
  const killDeadline = Date.now() + (options.killWaitMs ?? 500);
  while (Date.now() < killDeadline) {
    if (!processAlive(identity.pid) && !processGroupAlive(identity.pgid))
      return "terminated";
    await pause(pollMs);
  }
  return "stuck";
}

export interface CommandResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  durationMs: number;
  processIdentity: ProcessIdentity | null;
}

export async function runProcessGroup(input: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdoutPath: string;
  stderrPath: string;
  timeoutMs: number;
  onSpawn?: (identity: ProcessIdentity) => void;
  onOutput?: (chunk: string) => void;
  abortSignal?: AbortSignal;
}): Promise<CommandResult> {
  const startedAt = Date.now();
  const stdout = createWriteStream(input.stdoutPath, {
    flags: "wx",
    mode: 0o600,
  });
  const stderr = createWriteStream(input.stderrPath, {
    flags: "wx",
    mode: 0o600,
  });
  let timedOut = false;

  const child = spawn(input.command, input.args, {
    cwd: input.cwd,
    env: input.env,
    detached: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    stdout.write(chunk);
    input.onOutput?.(chunk.toString("utf8"));
  });
  child.stderr?.on("data", (chunk) => stderr.write(chunk));
  const identity = child.pid ? captureProcessIdentity(child.pid) : null;
  if (identity) input.onSpawn?.(identity);

  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const terminate = () => {
    if (!child.pid) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      // The process group already exited.
    }
    killTimer = setTimeout(() => {
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        // The process group already exited.
      }
    }, 2_000);
    killTimer.unref();
  };
  const timeout = setTimeout(() => {
    timedOut = true;
    terminate();
  }, input.timeoutMs);
  timeout.unref();
  const abort = () => terminate();
  input.abortSignal?.addEventListener("abort", abort, { once: true });

  let result: CommandResult;
  try {
    result = await new Promise<CommandResult>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code, signal) => {
        resolve({
          code,
          signal,
          timedOut,
          durationMs: Date.now() - startedAt,
          processIdentity: identity,
        });
      });
    });
  } finally {
    clearTimeout(timeout);
    clearTimeout(killTimer);
    input.abortSignal?.removeEventListener("abort", abort);
    stdout.end();
    stderr.end();
    await Promise.all([
      stdout.writableFinished ? Promise.resolve() : once(stdout, "finish"),
      stderr.writableFinished ? Promise.resolve() : once(stderr, "finish"),
    ]);
  }

  return result;
}

export function fileIsNonEmpty(pathname: string): boolean {
  try {
    return statSync(pathname).size > 0;
  } catch {
    return false;
  }
}

export function consumers(target: string): number {
  let isDirectory = false;
  try {
    isDirectory = statSync(target).isDirectory();
  } catch {
    // An absent path has no consumers; callers also check existence first.
    return 0;
  }
  const args = isDirectory
    ? ["-nP", "-t", "+D", target]
    : ["-nP", "-t", "--", target];
  const scan = spawnSync("lsof", args, {
    encoding: "utf8",
    timeout: 15000,
  });
  if (scan.error || scan.stderr || ![0, 1].includes(scan.status ?? -1))
    return -1;
  if (scan.status === 1 && !scan.stdout.trim()) return 0;
  const lines = scan.stdout.trim();
  if (!lines) return 0;
  return lines.split(/\s+/).length;
}
