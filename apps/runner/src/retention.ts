import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  DEFAULT_RETENTION_POLICY,
  RETENTION_ITEM_KINDS,
  evaluateRetentionItem,
  isPlainObject,
  resolveRetentionPolicy,
  type RetentionEvaluation,
  type RetentionItemKind,
  type RetentionLifecycle,
  type RetentionPolicy,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import {
  RECOVERY_RECORD_FILE,
  aggregateRecoveryChecksum,
  consumers,
  isInside,
  treeFiles,
} from "./runtime";

export interface RecoveryRetentionCleanup {
  itemId: string;
  itemKind: "recovery-copy" | "recovery-area";
  runId: string | null;
  projectId: string | null;
  freedBytes: number;
  reason: string;
}

export interface RecoveryRetentionReportItem {
  itemId: string;
  itemKind: RetentionItemKind;
  runId: string | null;
  projectId: string | null;
  owner: "factory" | "unknown";
  shared: boolean;
  status: string;
  expired: boolean;
  protected: boolean;
  approximateBytes: number;
  freedBytes: number;
  ttlSeconds: number;
  ageSeconds: number | null;
  createdAt: string | null;
  reasons: string[];
  reason?: string;
}

export interface RecoveryRetentionSweepResult {
  evaluated: number;
  cleaned: RecoveryRetentionCleanup[];
  preserved: number;
  items: RecoveryRetentionReportItem[];
  report: {
    recorded: number;
    cleaned: unknown[];
    expiredEvents: number;
  } | null;
}

export interface RecoveryRetentionSweepOptions {
  runtimeRoot: string;
  runnerId: string;
  client: Pick<RunnerClient, "get" | "post">;
  now?: Date;
  report?: boolean;
  checkConsumers?: (target: string) => number;
}

interface RunnerRunRetentionContext {
  runId: string;
  projectId: string;
  lifecycle: RetentionLifecycle;
  deliveryPersisted: boolean;
}

const RUN_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const PENDING_RETENTION_FILE = "retention-pending.json";

export function retentionPendingPath(runtimeRoot: string): string {
  return path.join(path.resolve(runtimeRoot), PENDING_RETENTION_FILE);
}

function sanitizePendingRetentionItem(
  raw: unknown,
): RecoveryRetentionReportItem | null {
  if (!isPlainObject(raw)) return null;
  if (typeof raw.itemId !== "string" || !raw.itemId) return null;
  if (raw.itemKind !== "recovery-copy" && raw.itemKind !== "recovery-area")
    return null;
  if (typeof raw.status !== "string") return null;
  const reason = typeof raw.reason === "string" ? raw.reason : "";
  const reasons = Array.isArray(raw.reasons)
    ? raw.reasons.filter((entry): entry is string => typeof entry === "string")
    : [];
  const num = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0
      ? value
      : 0;
  return {
    itemId: raw.itemId,
    itemKind: raw.itemKind,
    runId: typeof raw.runId === "string" ? raw.runId : null,
    projectId: typeof raw.projectId === "string" ? raw.projectId : null,
    owner: raw.owner === "unknown" ? "unknown" : "factory",
    shared: raw.shared === true,
    status: raw.status,
    expired: raw.expired === true,
    protected: raw.protected === true,
    approximateBytes: num(raw.approximateBytes),
    freedBytes: num(raw.freedBytes),
    ttlSeconds: num(raw.ttlSeconds),
    ageSeconds:
      typeof raw.ageSeconds === "number" && Number.isFinite(raw.ageSeconds)
        ? raw.ageSeconds
        : null,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : null,
    reasons,
    ...(reason ? { reason } : {}),
  };
}

function readPendingRetentionItems(
  pendingPath: string,
): RecoveryRetentionReportItem[] {
  if (!existsSync(pendingPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(pendingPath, "utf8")) as unknown;
    const rawItems =
      isPlainObject(parsed) && Array.isArray(parsed.items)
        ? parsed.items
        : Array.isArray(parsed)
          ? parsed
          : [];
    return rawItems
      .map(sanitizePendingRetentionItem)
      .filter((item): item is RecoveryRetentionReportItem => item !== null);
  } catch {
    return [];
  }
}

function writePendingRetentionItems(
  pendingPath: string,
  items: readonly RecoveryRetentionReportItem[],
): void {
  try {
    if (items.length === 0) {
      if (existsSync(pendingPath)) rmSync(pendingPath, { force: true });
      return;
    }
    const tempPath = `${pendingPath}.tmp-${process.pid}`;
    writeFileSync(
      tempPath,
      `${JSON.stringify({ version: 1, items }, null, 2)}\n`,
      { mode: 0o600 },
    );
    renameSync(tempPath, pendingPath);
  } catch {
    // Local pending file persistence is best effort; the next report retry
    // and server-side idempotency still guard the audit trail.
  }
}

const LIFECYCLES = new Set<string>([
  "active",
  "in-review",
  "in-integration",
  "accepted",
  "terminal",
  "unknown",
]);

function sha256(value: string | Uint8Array): string {
  return createHash("sha256").update(value).digest("hex");
}

function lstatOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

function directoryBytes(dir: string): number {
  let total = 0;
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  for (const name of names) {
    const full = path.join(dir, name);
    const stat = lstatOrNull(full);
    if (!stat || stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) total += directoryBytes(full);
    else if (stat.isFile()) total += stat.size;
  }
  return total;
}

function normalizePolicy(raw: unknown): RetentionPolicy {
  if (!isPlainObject(raw)) return resolveRetentionPolicy(undefined);
  const ttl = isPlainObject(raw.ttlSeconds) ? raw.ttlSeconds : {};
  const ttlSeconds = { ...DEFAULT_RETENTION_POLICY.ttlSeconds };
  for (const kind of RETENTION_ITEM_KINDS) {
    const value = ttl[kind];
    if (typeof value === "number" && Number.isFinite(value) && value >= 0)
      ttlSeconds[kind] = value;
  }
  return { ttlSeconds };
}

async function loadRetentionContext(
  client: Pick<RunnerClient, "get">,
): Promise<{
  policies: Map<string, RetentionPolicy>;
  runs: Map<string, RunnerRunRetentionContext>;
}> {
  const raw = await client.get<unknown>("/api/retention");
  const policies = new Map<string, RetentionPolicy>();
  const runs = new Map<string, RunnerRunRetentionContext>();
  if (!isPlainObject(raw)) return { policies, runs };
  if (Array.isArray(raw.projects)) {
    for (const project of raw.projects) {
      if (!isPlainObject(project)) continue;
      if (typeof project.projectId !== "string" || !project.projectId) continue;
      policies.set(project.projectId, normalizePolicy(project.policy));
    }
  }
  if (Array.isArray(raw.runs)) {
    for (const run of raw.runs) {
      if (!isPlainObject(run)) continue;
      if (typeof run.runId !== "string" || typeof run.projectId !== "string")
        continue;
      const lifecycle =
        typeof run.lifecycle === "string" && LIFECYCLES.has(run.lifecycle)
          ? (run.lifecycle as RetentionLifecycle)
          : "unknown";
      runs.set(run.runId, {
        runId: run.runId,
        projectId: run.projectId,
        lifecycle,
        deliveryPersisted: run.deliveryPersisted === true,
      });
    }
  }
  return { policies, runs };
}

function validateRecoveryCopy(
  recoveryRoot: string,
  runId: string,
  copyDir: string,
): { ok: true; createdAt: string | null; relativePath: string } | { ok: false; reason: string; createdAt: string | null; relativePath: string } {
  const relativePath = path
    .relative(path.join(recoveryRoot, runId), copyDir)
    .split(path.sep)
    .join("/");
  const stat = lstatOrNull(copyDir);
  if (!stat || stat.isSymbolicLink() || !stat.isDirectory())
    return {
      ok: false,
      reason: "recovery copy is not a canonical directory",
      createdAt: null,
      relativePath,
    };
  try {
    if (realpathSync(copyDir) !== copyDir)
      return {
        ok: false,
        reason: "recovery copy is not a canonical directory",
        createdAt: null,
        relativePath,
      };
  } catch {
    return {
      ok: false,
      reason: "recovery copy is unreadable",
      createdAt: null,
      relativePath,
    };
  }
  if (!isInside(recoveryRoot, copyDir))
    return {
      ok: false,
      reason: "recovery copy is outside the recovery area",
      createdAt: null,
      relativePath,
    };
  const markerPath = path.join(copyDir, RECOVERY_RECORD_FILE);
  const markerStat = lstatOrNull(markerPath);
  if (!markerStat || markerStat.isSymbolicLink() || !markerStat.isFile())
    return {
      ok: false,
      reason: "recovery area has no recovery record",
      createdAt: null,
      relativePath,
    };
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(markerPath, "utf8")) as unknown;
  } catch {
    return {
      ok: false,
      reason: "invalid recovery record",
      createdAt: null,
      relativePath,
    };
  }
  if (!isPlainObject(parsed))
    return {
      ok: false,
      reason: "invalid recovery record",
      createdAt: null,
      relativePath,
    };
  const createdAt =
    typeof parsed.createdAt === "string" && Number.isFinite(Date.parse(parsed.createdAt))
      ? parsed.createdAt
      : null;
  if (
    parsed.path !== copyDir ||
    typeof parsed.checksum !== "string" ||
    !/^[a-f0-9]{64}$/.test(parsed.checksum) ||
    !Array.isArray(parsed.files) ||
    typeof parsed.reason !== "string" ||
    !parsed.reason.trim()
  )
    return {
      ok: false,
      reason: "invalid recovery record",
      createdAt,
      relativePath,
    };
  let bundleChecksum: string | null = null;
  if (parsed.bundle !== undefined) {
    if (
      !isPlainObject(parsed.bundle) ||
      typeof parsed.bundle.path !== "string" ||
      typeof parsed.bundle.checksum !== "string" ||
      !/^[a-f0-9]{64}$/.test(parsed.bundle.checksum) ||
      !isInside(copyDir, parsed.bundle.path) ||
      path.resolve(parsed.bundle.path) !== parsed.bundle.path
    )
      return {
        ok: false,
        reason: "invalid recovery record",
        createdAt,
        relativePath,
      };
    try {
      const bundleStat = lstatOrNull(parsed.bundle.path);
      if (
        !bundleStat ||
        bundleStat.isSymbolicLink() ||
        !bundleStat.isFile() ||
        sha256(readFileSync(parsed.bundle.path)) !== parsed.bundle.checksum
      )
        return {
          ok: false,
          reason: "recovery bundle diverged",
          createdAt,
          relativePath,
        };
      bundleChecksum = parsed.bundle.checksum;
    } catch {
      return {
        ok: false,
        reason: "recovery copy is unreadable",
        createdAt,
        relativePath,
      };
    }
  }
  try {
    const files = treeFiles(copyDir);
    if (
      JSON.stringify(files) !== JSON.stringify(parsed.files) ||
      aggregateRecoveryChecksum(
        files,
        bundleChecksum
          ? {
              path: String(parsed.bundle?.path ?? ""),
              checksum: bundleChecksum,
              bytes: 0,
            }
          : undefined,
      ) !== parsed.checksum
    )
      return {
        ok: false,
        reason: "recovery checksum diverged",
        createdAt,
        relativePath,
      };
  } catch {
    return {
      ok: false,
      reason: "recovery copy is unreadable",
      createdAt,
      relativePath,
    };
  }
  return { ok: true, createdAt, relativePath };
}

interface ScannedCopy {
  runId: string;
  copyDir: string;
  relativePath: string;
  createdAt: string | null;
  valid: boolean;
  invalidReason?: string;
  bytes: number;
}

interface ScannedRunArea {
  runId: string | null;
  runDir: string | null;
  unknown: boolean;
  unknownReasons: string[];
  copies: ScannedCopy[];
  earliestCreatedAt: string | null;
  areaBytes: number;
}

export async function sweepRecoveryRetention(
  options: RecoveryRetentionSweepOptions,
): Promise<RecoveryRetentionSweepResult> {
  const runtimeRoot = path.resolve(options.runtimeRoot);
  const recoveryRoot = path.join(runtimeRoot, "recovery");
  const now = options.now ?? new Date();
  const checkConsumers = options.checkConsumers ?? consumers;
  const { policies, runs } = await loadRetentionContext(options.client);
  const defaultPolicy = resolveRetentionPolicy(undefined);
  const items: RecoveryRetentionReportItem[] = [];
  const cleaned: RecoveryRetentionCleanup[] = [];
  const pendingPath = retentionPendingPath(runtimeRoot);
  const pendingItems =
    options.report === false ? [] : readPendingRetentionItems(pendingPath);
  let evaluated = 0;
  let preserved = 0;
  let unknownCounter = 0;

  const pushUnknown = (input: {
    itemId: string;
    runId: string | null;
    projectId: string | null;
    itemKind: RetentionItemKind;
    reason: string;
    approximateBytes?: number;
  }) => {
    preserved += 1;
    items.push({
      itemId: input.itemId,
      itemKind: input.itemKind,
      runId: input.runId,
      projectId: input.projectId,
      owner: "unknown",
      shared: false,
      status: "preserved",
      expired: false,
      protected: true,
      approximateBytes: input.approximateBytes ?? 0,
      freedBytes: 0,
      ttlSeconds: 0,
      ageSeconds: null,
      createdAt: null,
      reasons: [input.reason],
    });
  };

  const reportEvaluation = (
    input: {
      itemId: string;
      runId: string;
      projectId: string | null;
      relativePath: string;
      path: string;
      createdAt: string | null;
      approximateBytes: number;
      policy: RetentionPolicy;
      runContext?: RunnerRunRetentionContext;
      evaluation: RetentionEvaluation;
    },
  ): RecoveryRetentionReportItem => {
    const owner = input.evaluation.owner;
    const status =
      owner === "unknown" && input.evaluation.status === "protected"
        ? "preserved"
        : input.evaluation.status;
    if (status === "preserved") preserved += 1;
    const item: RecoveryRetentionReportItem = {
      itemId: input.itemId,
      itemKind: input.evaluation.kind,
      runId: input.runId,
      projectId: input.projectId,
      owner,
      shared: input.evaluation.shared,
      status,
      expired: input.evaluation.expired,
      protected: input.evaluation.protected,
      approximateBytes: input.approximateBytes,
      freedBytes: 0,
      ttlSeconds: input.evaluation.ttlSeconds,
      ageSeconds: input.evaluation.ageSeconds,
      createdAt: input.evaluation.createdAt,
      reasons: input.evaluation.reasons.length
        ? input.evaluation.reasons
        : [input.evaluation.reason],
      reason: input.evaluation.reason,
    };
    items.push(item);
    return item;
  };

  const areas: ScannedRunArea[] = [];
  if (existsSync(recoveryRoot)) {
    const rootStat = lstatOrNull(recoveryRoot);
    if (!rootStat || rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
      pushUnknown({
        itemId: `recovery-area:root:${unknownCounter++}`,
        runId: null,
        projectId: null,
        itemKind: "recovery-area",
        reason: "recovery directory is not a canonical directory",
      });
    } else {
      let names: string[] = [];
      try {
        names = readdirSync(recoveryRoot).sort();
      } catch {
        names = [];
      }
      for (const name of names) {
        const runDir = path.join(recoveryRoot, name);
        const stat = lstatOrNull(runDir);
        if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) {
          pushUnknown({
            itemId: `recovery-copy:unknown-${unknownCounter++}`,
            runId: null,
            projectId: null,
            itemKind: "recovery-copy",
            reason: "recovery entry is not a canonical directory",
          });
          continue;
        }
        if (!RUN_ID_RE.test(name)) {
          pushUnknown({
            itemId: `recovery-copy:unknown-${unknownCounter++}`,
            runId: null,
            projectId: null,
            itemKind: "recovery-copy",
            reason: "recovery entry has invalid run identity",
            approximateBytes: directoryBytes(runDir),
          });
          continue;
        }
        const area: ScannedRunArea = {
          runId: name,
          runDir,
          unknown: false,
          unknownReasons: [],
          copies: [],
          earliestCreatedAt: null,
          areaBytes: 0,
        };
        const foundDirs: string[] = [];
        const visit = (dir: string) => {
          const markerPath = path.join(dir, RECOVERY_RECORD_FILE);
          const markerStat = lstatOrNull(markerPath);
          if (
            markerStat &&
            !markerStat.isSymbolicLink() &&
            markerStat.isFile()
          ) {
            foundDirs.push(dir);
            return;
          }
          let children: string[] = [];
          try {
            children = readdirSync(dir).sort();
          } catch {
            area.unknown = true;
            area.unknownReasons.push("recovery entry is unreadable");
            return;
          }
          for (const child of children) {
            const full = path.join(dir, child);
            const childStat = lstatOrNull(full);
            if (!childStat || childStat.isSymbolicLink()) {
              area.unknown = true;
              area.unknownReasons.push(
                "symlink or unreadable entry in recovery area",
              );
              pushUnknown({
                itemId: `recovery-copy:${name}:unknown-${unknownCounter++}`,
                runId: name,
                projectId: runs.get(name)?.projectId ?? null,
                itemKind: "recovery-copy",
                reason: "symlink or unreadable entry in recovery area",
              });
              continue;
            }
            if (childStat.isDirectory()) visit(full);
            else if (childStat.isFile()) {
              area.unknown = true;
              area.unknownReasons.push(
                "unrecognized recovery entry without record",
              );
              pushUnknown({
                itemId: `recovery-copy:${name}:unknown-${unknownCounter++}`,
                runId: name,
                projectId: runs.get(name)?.projectId ?? null,
                itemKind: "recovery-copy",
                reason: "unrecognized recovery entry without record",
                approximateBytes: childStat.size,
              });
            }
          }
        };
        visit(runDir);
        if (foundDirs.length === 0) {
          area.unknown = true;
          area.unknownReasons.push("recovery area has no recovery record");
          pushUnknown({
            itemId: `recovery-copy:${name}:unknown-${unknownCounter++}`,
            runId: name,
            projectId: runs.get(name)?.projectId ?? null,
            itemKind: "recovery-copy",
            reason: "recovery area has no recovery record",
            approximateBytes: directoryBytes(runDir),
          });
        }
        for (const copyDir of foundDirs) {
          const validation = validateRecoveryCopy(recoveryRoot, name, copyDir);
          const copy: ScannedCopy = {
            runId: name,
            copyDir,
            relativePath: validation.relativePath,
            createdAt: validation.createdAt,
            valid: validation.ok,
            ...(validation.ok ? {} : { invalidReason: validation.reason }),
            bytes: directoryBytes(copyDir),
          };
          area.copies.push(copy);
          if (!validation.ok) {
            area.unknown = true;
            area.unknownReasons.push(validation.reason);
            pushUnknown({
              itemId: `recovery-copy:${name}:${validation.relativePath || `unknown-${unknownCounter++}`}`,
              runId: name,
              projectId: runs.get(name)?.projectId ?? null,
              itemKind: "recovery-copy",
              reason: validation.reason,
              approximateBytes: copy.bytes,
            });
            continue;
          }
          if (
            validation.createdAt &&
            (area.earliestCreatedAt === null ||
              Date.parse(validation.createdAt) <
                Date.parse(area.earliestCreatedAt))
          )
            area.earliestCreatedAt = validation.createdAt;
          const runContext = runs.get(name);
          const projectId = runContext?.projectId ?? null;
          const policy = projectId
            ? (policies.get(projectId) ?? defaultPolicy)
            : defaultPolicy;
          const itemId = `recovery-copy:${name}:${validation.relativePath}`;
          evaluated += 1;
          const activeConsumers = checkConsumers(copyDir);
          const evaluation = evaluateRetentionItem(
            {
              id: itemId,
              kind: "recovery-copy",
              runId: name,
              owner: runContext ? "factory" : "unknown",
              shared: false,
              createdAt: validation.createdAt,
              activeConsumers,
              lifecycle: runContext?.lifecycle ?? "unknown",
              deliveryPersisted: runContext?.deliveryPersisted ?? false,
              changesPresent: false,
              approximateBytes: copy.bytes,
              path: copyDir,
            },
            policy,
            { now },
          );
          if (evaluation.cleanupCandidate) {
            const recheck = validateRecoveryCopy(recoveryRoot, name, copyDir);
            if (
              recheck.ok &&
              checkConsumers(copyDir) === 0 &&
              lstatOrNull(copyDir)?.isDirectory()
            ) {
              const freedBytes = directoryBytes(copyDir);
              const reason = evaluation.reason;
              const cleanedItem: RecoveryRetentionReportItem = {
                itemId,
                itemKind: "recovery-copy",
                runId: name,
                projectId,
                owner: "factory",
                shared: false,
                status: "cleaned",
                expired: true,
                protected: false,
                approximateBytes: freedBytes,
                freedBytes,
                ttlSeconds: evaluation.ttlSeconds,
                ageSeconds: evaluation.ageSeconds,
                createdAt: evaluation.createdAt,
                reasons: [reason],
                reason,
              };
              if (options.report !== false) {
                pendingItems.push(cleanedItem);
                writePendingRetentionItems(pendingPath, pendingItems);
              }
              try {
                rmSync(copyDir, { recursive: true, force: false });
                cleaned.push({
                  itemId,
                  itemKind: "recovery-copy",
                  runId: name,
                  projectId,
                  freedBytes,
                  reason,
                });
                items.push(cleanedItem);
                continue;
              } catch {
                if (options.report !== false) {
                  const index = pendingItems.lastIndexOf(cleanedItem);
                  if (index >= 0) pendingItems.splice(index, 1);
                  writePendingRetentionItems(pendingPath, pendingItems);
                }
                // Defer below without exposing paths.
              }
            }
            reportEvaluation({
              itemId,
              runId: name,
              projectId,
              relativePath: validation.relativePath,
              path: copyDir,
              createdAt: validation.createdAt,
              approximateBytes: copy.bytes,
              policy,
              runContext,
              evaluation: {
                ...evaluation,
                status: "deferred",
                cleanupCandidate: false,
                reasons: [
                  ...evaluation.reasons,
                  "recovery copy changed or gained an active consumer",
                ],
                reason: "recovery copy changed or gained an active consumer",
              },
            });
            continue;
          }
          reportEvaluation({
            itemId,
            runId: name,
            projectId,
            relativePath: validation.relativePath,
            path: copyDir,
            createdAt: validation.createdAt,
            approximateBytes: copy.bytes,
            policy,
            runContext,
            evaluation,
          });
        }
        areas.push(area);
      }
    }
  }

  for (const area of areas) {
    if (!area.runId || !area.runDir) continue;
    const runId = area.runId;
    const runContext = runs.get(runId);
    const projectId = runContext?.projectId ?? null;
    const policy = projectId
      ? (policies.get(projectId) ?? defaultPolicy)
      : defaultPolicy;
    const itemId = `recovery-area:${runId}`;
    let remaining: string[] = [];
    try {
      remaining = readdirSync(area.runDir);
    } catch {
      remaining = [];
    }
    if (area.unknown) {
      evaluated += 1;
      preserved += 1;
      items.push({
        itemId,
        itemKind: "recovery-area",
        runId,
        projectId,
        owner: "unknown",
        shared: false,
        status: "preserved",
        expired: false,
        protected: true,
        approximateBytes: directoryBytes(area.runDir),
        freedBytes: 0,
        ttlSeconds: policy.ttlSeconds["recovery-area"],
        ageSeconds: null,
        createdAt: area.earliestCreatedAt,
        reasons: [
          ...new Set([
            "recovery area contains unrecognized entries",
            ...area.unknownReasons,
          ]),
        ],
      });
      continue;
    }
    const stat = lstatOrNull(area.runDir);
    const createdAt =
      area.earliestCreatedAt ??
      (stat
        ? new Date(stat.birthtimeMs || stat.mtimeMs).toISOString()
        : null);
    const activeConsumers = checkConsumers(area.runDir);
    const evaluation = evaluateRetentionItem(
      {
        id: itemId,
        kind: "recovery-area",
        runId,
        owner: runContext ? "factory" : "unknown",
        shared: false,
        createdAt,
        activeConsumers,
        lifecycle: runContext?.lifecycle ?? "unknown",
        deliveryPersisted: runContext?.deliveryPersisted ?? false,
        changesPresent: false,
        approximateBytes: directoryBytes(area.runDir),
        path: area.runDir,
      },
      policy,
      { now },
    );
    evaluated += 1;
    if (remaining.length > 0) {
      const reason = "recovery area still contains retained recovery copies";
      items.push({
        itemId,
        itemKind: "recovery-area",
        runId,
        projectId,
        owner: evaluation.owner,
        shared: false,
        status: evaluation.protected ? "protected" : "deferred",
        expired: evaluation.expired,
        protected: evaluation.protected,
        approximateBytes: evaluation.approximateBytes,
        freedBytes: 0,
        ttlSeconds: evaluation.ttlSeconds,
        ageSeconds: evaluation.ageSeconds,
        createdAt: evaluation.createdAt,
        reasons: [...evaluation.reasons, reason],
        reason,
      });
      continue;
    }
    if (evaluation.cleanupCandidate) {
      try {
        const current = lstatOrNull(area.runDir);
        if (
          current &&
          !current.isSymbolicLink() &&
          current.isDirectory() &&
          realpathSync(area.runDir) === area.runDir &&
          isInside(recoveryRoot, area.runDir) &&
          readdirSync(area.runDir).length === 0 &&
          checkConsumers(area.runDir) === 0
        ) {
          const cleanedItem: RecoveryRetentionReportItem = {
            itemId,
            itemKind: "recovery-area",
            runId,
            projectId,
            owner: "factory",
            shared: false,
            status: "cleaned",
            expired: true,
            protected: false,
            approximateBytes: 0,
            freedBytes: 0,
            ttlSeconds: evaluation.ttlSeconds,
            ageSeconds: evaluation.ageSeconds,
            createdAt: evaluation.createdAt,
            reasons: [evaluation.reason],
            reason: evaluation.reason,
          };
          if (options.report !== false) {
            pendingItems.push(cleanedItem);
            writePendingRetentionItems(pendingPath, pendingItems);
          }
          try {
            rmdirSync(area.runDir);
          } catch (error) {
            if (options.report !== false) {
              const index = pendingItems.lastIndexOf(cleanedItem);
              if (index >= 0) pendingItems.splice(index, 1);
              writePendingRetentionItems(pendingPath, pendingItems);
            }
            throw error;
          }
          cleaned.push({
            itemId,
            itemKind: "recovery-area",
            runId,
            projectId,
            freedBytes: 0,
            reason: evaluation.reason,
          });
          items.push(cleanedItem);
          continue;
        }
      } catch {
        // Defer below.
      }
      items.push({
        itemId,
        itemKind: "recovery-area",
        runId,
        projectId,
        owner: evaluation.owner,
        shared: false,
        status: "deferred",
        expired: true,
        protected: false,
        approximateBytes: 0,
        freedBytes: 0,
        ttlSeconds: evaluation.ttlSeconds,
        ageSeconds: evaluation.ageSeconds,
        createdAt: evaluation.createdAt,
        reasons: [...evaluation.reasons, "recovery area could not be removed"],
        reason: "recovery area could not be removed",
      });
      continue;
    }
    items.push({
      itemId,
      itemKind: "recovery-area",
      runId,
      projectId,
      owner: evaluation.owner,
      shared: false,
      status:
        evaluation.owner === "unknown" && evaluation.status === "protected"
          ? "preserved"
          : evaluation.status,
      expired: evaluation.expired,
      protected: evaluation.protected,
      approximateBytes: evaluation.approximateBytes,
      freedBytes: 0,
      ttlSeconds: evaluation.ttlSeconds,
      ageSeconds: evaluation.ageSeconds,
      createdAt: evaluation.createdAt,
      reasons: evaluation.reasons.length ? evaluation.reasons : [evaluation.reason],
      reason: evaluation.reason,
    });
  }

  let report: RecoveryRetentionSweepResult["report"] = null;
  if (options.report !== false) {
    for (const pending of pendingItems) {
      if (
        !items.some(
          (item) =>
            item.itemKind === pending.itemKind && item.itemId === pending.itemId,
        )
      )
        items.push(pending);
    }
    report = await options.client.post<RecoveryRetentionSweepResult["report"]>(
      "/api/retention/report",
      {
        runnerId: options.runnerId,
        items,
      },
    );
    writePendingRetentionItems(pendingPath, []);
  }
  return { evaluated, cleaned, preserved, items, report };
}
