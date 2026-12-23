import {
  existsSync,
  readdirSync,
  realpathSync,
  rmSync,
} from "node:fs";
import path from "node:path";
import type {
  DeliveryProof,
  ResourceEntry,
  ResourceKind,
} from "@software-factory/core";
import { approximateBytes } from "./inventory";
import {
  cleanupEvaluationOptions,
  evaluateCandidate,
  makeOutcome,
  type CleanupRunOptions,
} from "./cleanup-common";
import {
  errorMessage,
  lstatOrNull,
  validateRunPath,
} from "./ownership";
import { preserveToRecovery } from "./recovery";
import {
  consumers,
  removeOwnedWorktree,
  worktreeChanges,
  type CleanupResourceOutcome,
  type RunManifest,
} from "./runtime";

export async function evaluatePathResource(
  m: RunManifest,
  runtimeRoot: string,
  entry: Partial<ResourceEntry>,
  kind: ResourceKind,
  id: string,
  proof: DeliveryProof,
  options: CleanupRunOptions,
): Promise<CleanupResourceOutcome> {
  const evaluationOptions = cleanupEvaluationOptions(m, kind, id, options);
  const check = validateRunPath(m, entry);
  if (!check.ok || !check.path || !check.relativePath) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      check.reasons.length ? check.reasons : ["invalid ownership proof"],
      0,
    );
  }
  const target = check.path;
  if (
    kind === "worktree" &&
    path.resolve(target) !== path.resolve(m.worktreePath)
  ) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["worktree resource path does not match manifest worktree"],
      0,
    );
  }
  const stat = lstatOrNull(target);
  if (!stat) {
    return makeOutcome(entry, id, kind, "absent", ["resource already absent"], 0);
  }
  if (stat.isSymbolicLink()) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["resource path is a symlink"],
      0,
    );
  }
  try {
    if (realpathSync(target) !== target) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        ["resource path is not canonical"],
        0,
      );
    }
  } catch {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["resource path is not canonical"],
      0,
    );
  }

  if (kind === "worktree") {
    let changes: ReturnType<typeof worktreeChanges>;
    try {
      if (!m.baseCommit) {
        return makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          ["worktree base commit unknown; cannot verify persistence"],
          0,
        );
      }
      changes = worktreeChanges(target, m.baseCommit);
    } catch (error) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        [`cannot verify worktree changes: ${errorMessage(error)}`],
        0,
      );
    }
    const dirty =
      changes.status.length > 0 ||
      (changes.head !== m.baseCommit && proof.commitPersisted !== true) ||
      proof.changesPresent;
    const active = consumers(target);
    if (active < 0) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        ["active consumer inspection inconclusive"],
        0,
      );
    }
    const evaluation = evaluateCandidate(
      m,
      entry,
      kind,
      target,
      active,
      { ...proof, changesPresent: dirty },
      evaluationOptions,
    );
    if (active > 0) {
      return makeOutcome(entry, id, kind, "deferred", evaluation.decision.reasons, 0);
    }
    if (evaluation.eligibility && !evaluation.eligibility.eligible) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        evaluation.eligibility.reasons,
        0,
      );
    }
    if (dirty) {
      try {
        const recovery = preserveToRecovery(
          m,
          runtimeRoot,
          check.relativePath,
          kind,
          "worktree contains unpersisted changes",
          { head: changes.head, status: changes.status },
        );
        return makeOutcome(
          entry,
          id,
          kind,
          "preserved",
          [
            "work contains unpersisted changes; preserved for manual recovery",
          ],
          0,
          { recovery },
        );
      } catch (error) {
        return makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          [`could not preserve unpersisted work: ${errorMessage(error)}`],
          0,
        );
      }
    }
    if (!evaluation.decision.allowed) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        evaluation.decision.reasons,
        0,
      );
    }
    const freedBytes = approximateBytes(target, m.runRoot);
    try {
      removeOwnedWorktree(m, runtimeRoot, {
        allowCommittedHead: proof.commitPersisted === true,
      });
    } catch (error) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        [`worktree removal refused: ${errorMessage(error)}`],
        0,
      );
    }
    if (existsSync(target)) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        ["worktree still exists after removal"],
        0,
      );
    }
    return makeOutcome(
      entry,
      id,
      kind,
      "removed",
      ["ownership proven; delivery persisted; no active consumers"],
      freedBytes,
    );
  }

  if (kind === "temp-dir") {
    if (!stat.isDirectory()) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        ["temp resource is not a directory"],
        0,
      );
    }
    const active = consumers(target);
    if (active < 0) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        ["active consumer inspection inconclusive"],
        0,
      );
    }
    const evaluation = evaluateCandidate(
      m,
      entry,
      kind,
      target,
      active,
      proof,
      evaluationOptions,
    );
    if (active > 0) {
      return makeOutcome(entry, id, kind, "deferred", evaluation.decision.reasons, 0);
    }
    if (evaluation.eligibility && !evaluation.eligibility.eligible) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        evaluation.eligibility.reasons,
        0,
      );
    }
    let children: string[] = [];
    try {
      children = readdirSync(target);
    } catch (error) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        [`cannot inspect temp directory: ${errorMessage(error)}`],
        0,
      );
    }
    if (children.length > 0) {
      try {
        const recovery = preserveToRecovery(
          m,
          runtimeRoot,
          check.relativePath,
          kind,
          "temp directory contains unpersisted files",
          { status: children.sort().join("\n") },
        );
        return makeOutcome(
          entry,
          id,
          kind,
          "preserved",
          [
            "temp directory contains unpersisted files; preserved for manual recovery",
          ],
          0,
          { recovery },
        );
      } catch (error) {
        return makeOutcome(
          entry,
          id,
          kind,
          "deferred",
          [`could not preserve unpersisted work: ${errorMessage(error)}`],
          0,
        );
      }
    }
    if (!evaluation.decision.allowed) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        evaluation.decision.reasons,
        0,
      );
    }
    const freedBytes = approximateBytes(target, m.runRoot);
    try {
      rmSync(target, { recursive: true });
    } catch (error) {
      return makeOutcome(
        entry,
        id,
        kind,
        "deferred",
        [`temp directory removal failed: ${errorMessage(error)}`],
        0,
      );
    }
    return makeOutcome(
      entry,
      id,
      kind,
      "removed",
      ["ownership proven; delivery persisted; no active consumers"],
      freedBytes,
    );
  }

  // Cache is regenerable and may be removed after persisted delivery.
  const active = consumers(target);
  if (active < 0) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["active consumer inspection inconclusive"],
      0,
    );
  }
  const evaluation = evaluateCandidate(
    m,
    entry,
    kind,
    target,
    active,
    proof,
    evaluationOptions,
  );
  if (!evaluation.decision.allowed) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      evaluation.decision.reasons,
      0,
    );
  }
  const freedBytes = approximateBytes(target, m.runRoot);
  try {
    rmSync(target, { recursive: true });
  } catch (error) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      [`cache removal failed: ${errorMessage(error)}`],
      0,
    );
  }
  return makeOutcome(
    entry,
    id,
    kind,
    "removed",
    ["ownership proven; delivery persisted; no active consumers"],
    freedBytes,
  );
}
