import path from "node:path";
import type {
  CleanupTrigger,
  DeliveryProof,
  ResourceEntry,
  ResourceKind,
} from "@software-factory/core";
import {
  TERMINAL_OUTCOMES,
  makeOutcome,
  sameOutcome,
  type CleanupRunOptions,
} from "./cleanup-common";
import { evaluateResource } from "./cleanup-evaluate";
import { observeRunDatabases, type DatabaseAdapter } from "./database";
import {
  errorMessage,
  isPlainObject,
  lstatOrNull,
  manifestResourceEntries,
  resourceId,
  sanitizeCleanupRecord,
  unique,
  validateRunPath,
} from "./ownership";
import { preserveToRecovery } from "./recovery";
import {
  writeManifest,
  worktreeChanges,
  type CleanupRecord,
  type CleanupResourceOutcome,
  type RunManifest,
} from "./runtime";
import { existsSync, readdirSync } from "node:fs";

export { manifestResourceEntries, resourceId } from "./ownership";
export type { CleanupRunOptions } from "./cleanup-common";

export function buildCleanupRecord(
  m: RunManifest,
  resources: CleanupResourceOutcome[],
  evaluatedAt: string,
  trigger: CleanupTrigger = "run-end",
): CleanupRecord {
  const removed = resources.filter((resource) => resource.outcome === "removed");
  const preserved = resources.filter(
    (resource) => resource.outcome === "preserved",
  );
  const deferred = resources.filter(
    (resource) => resource.outcome === "deferred",
  );
  const outcome: CleanupRecord["outcome"] = preserved.length
    ? "blocked"
    : deferred.length
      ? "deferred"
      : "completed";
  const reasons =
    outcome === "completed"
      ? [
          removed.length
            ? "delivery persisted; owned resources cleared"
            : "delivery persisted; no owned resources remained",
        ]
      : unique([
          ...preserved.flatMap((resource) => resource.reasons),
          ...deferred.flatMap((resource) => resource.reasons),
        ]);
  if (reasons.length === 0) {
    reasons.push(
      outcome === "blocked" ? "cleanup blocked" : "cleanup deferred",
    );
  }
  const worktrees = resources.filter((resource) => resource.kind === "worktree");
  const worktreeRemoved =
    worktrees.length > 0
      ? worktrees.every(
          (resource) =>
            resource.outcome === "removed" || resource.outcome === "absent",
        )
      : !existsSync(m.worktreePath);
  return {
    outcome,
    trigger,
    evaluatedAt,
    reasons,
    freedBytes: removed.reduce(
      (total, resource) => total + resource.freedBytes,
      0,
    ),
    resources,
    removed,
    preserved,
    deferred,
    worktreeRemoved,
  };
}

/**
 * Preserve work when delivery verification fails (for example corrupted
 * evidence) without discarding any resource. The Run stays blocked and cleanup
 * never completes.
 */
export async function preserveRunForRecovery(
  m: RunManifest,
  runtimeRoot: string,
  reason: string,
): Promise<CleanupRecord> {
  const entries = manifestResourceEntries(m);
  const outcomes: CleanupResourceOutcome[] = [];
  const seen = new Set<string>();
  let index = 0;
  for (const rawEntry of entries) {
    const id = resourceId(rawEntry, index);
    index += 1;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!isPlainObject(rawEntry)) {
      outcomes.push(
        makeOutcome({}, id, "temp-dir", "deferred", [reason], 0),
      );
      continue;
    }
    const entry = rawEntry as Partial<ResourceEntry>;
    const kind = entry.kind as ResourceKind;
    if (kind !== "worktree" && kind !== "temp-dir") {
      outcomes.push(makeOutcome(entry, id, kind, "deferred", [reason], 0));
      continue;
    }
    const check = validateRunPath(m, entry);
    if (!check.ok || !check.path || !check.relativePath) {
      outcomes.push(
        makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          check.reasons.length ? check.reasons : ["invalid ownership proof"],
          0,
        ),
      );
      continue;
    }
    const target = check.path;
    if (
      kind === "worktree" &&
      path.resolve(target) !== path.resolve(m.worktreePath)
    ) {
      outcomes.push(
        makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          ["worktree resource path does not match manifest worktree"],
          0,
        ),
      );
      continue;
    }
    const stat = lstatOrNull(target);
    if (!stat) {
      outcomes.push(
        makeOutcome(entry, id, kind, "absent", ["resource already absent"], 0),
      );
      continue;
    }
    if (stat.isSymbolicLink()) {
      outcomes.push(
        makeOutcome(entry, id, kind, "deferred", ["resource path is a symlink"], 0),
      );
      continue;
    }
    if (!stat.isDirectory()) {
      outcomes.push(
        makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          [`${kind} is not a directory`],
          0,
        ),
      );
      continue;
    }
    try {
      let extra: { head?: string; status?: string } = {};
      let shouldPreserve = true;
      if (kind === "worktree" && m.baseCommit) {
        try {
          const changes = worktreeChanges(target, m.baseCommit);
          extra = { head: changes.head, status: changes.status };
        } catch {
          // The recovery copy still preserves the files even if git metadata
          // cannot be read.
        }
      }
      if (kind === "temp-dir") {
        const children = readdirSync(target);
        if (children.length === 0) shouldPreserve = false;
        else extra = { status: children.sort().join("\n") };
      }
      if (!shouldPreserve) {
        outcomes.push(makeOutcome(entry, id, kind, "deferred", [reason], 0));
        continue;
      }
      const recovery = preserveToRecovery(
        m,
        runtimeRoot,
        check.relativePath,
        kind,
        reason,
        extra,
      );
      outcomes.push(
        makeOutcome(
          entry,
          id,
          kind,
          "preserved",
          [`${reason}; ${kind} preserved for manual recovery`],
          0,
          { recovery },
        ),
      );
    } catch (error) {
      outcomes.push(
        makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          [`could not preserve unpersisted work: ${errorMessage(error)}`],
          0,
        ),
      );
    }
  }
  const base = buildCleanupRecord(m, outcomes, new Date().toISOString());
  const record: CleanupRecord = {
    ...base,
    outcome: "blocked",
    reasons: unique([reason, ...base.reasons]),
  };
  m.cleanup = record;
  writeManifest(m);
  return record;
}

/**
 * Evaluate and apply cleanup for every resource owned by a Run manifest.
 * The operation is idempotent: terminal outcomes are kept, repeated calls do
 * not remove/terminate again, and absent resources count as successful no-ops.
 */
export async function cleanupRunResources(
  m: RunManifest,
  runtimeRoot: string,
  proof: DeliveryProof,
  database?: DatabaseAdapter,
  options: CleanupRunOptions = {},
): Promise<CleanupRecord> {
  if (m.resources === undefined) {
    m.resources = manifestResourceEntries(m);
  }
  if (m.cleanup !== undefined) {
    m.cleanup = sanitizeCleanupRecord(m.cleanup);
  }
  if (database && options.observeDatabases !== false) {
    const observed = observeRunDatabases(m, database);
    if (observed.length > 0) writeManifest(m);
  }
  const entries = manifestResourceEntries(m);
  const priorById = new Map(
    (m.cleanup?.resources ?? []).map((resource) => [resource.id, resource]),
  );
  const outcomes: CleanupResourceOutcome[] = [];
  const seen = new Set<string>();
  let changed = false;
  let index = 0;
  for (const entry of entries) {
    const id = resourceId(entry, index);
    index += 1;
    if (seen.has(id)) continue;
    seen.add(id);
    const prior = priorById.get(id);
    if (prior && TERMINAL_OUTCOMES.has(prior.outcome)) {
      outcomes.push(prior);
      continue;
    }
    const evaluated = await evaluateResource(
      m,
      runtimeRoot,
      entry,
      proof,
      id,
      database,
      options,
    );
    if (prior && sameOutcome(prior, evaluated)) {
      outcomes.push(prior);
      continue;
    }
    outcomes.push(evaluated);
    changed = true;
  }
  if (!changed && m.cleanup) return m.cleanup;
  const record = buildCleanupRecord(
    m,
    outcomes,
    new Date().toISOString(),
    options.trigger ?? "run-end",
  );
  m.cleanup = record;
  writeManifest(m);
  return record;
}
