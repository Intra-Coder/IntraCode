import { realpathSync } from "node:fs";
import type {
  DeliveryProof,
  ProcessIdentity,
  ResourceEntry,
  ResourceKind,
} from "@software-factory/core";
import {
  cleanupEvaluationOptions,
  evaluateCandidate,
  makeOutcome,
  type CleanupRunOptions,
} from "./cleanup-common";
import {
  lstatOrNull,
  unique,
  validateProcessIdentity,
  validateRunPath,
} from "./ownership";
import {
  processAlive,
  processGroupAlive,
  processMatches,
  terminateOwnedProcess,
  type CleanupResourceOutcome,
  type RunManifest,
} from "./runtime";

async function terminateProcessBackedResource(
  m: RunManifest,
  entry: Partial<ResourceEntry>,
  id: string,
  kind: ResourceKind,
  identity: ProcessIdentity,
  proof: DeliveryProof,
  resourcePath: string,
  options: CleanupRunOptions,
): Promise<CleanupResourceOutcome> {
  const leaderAlive = processAlive(identity.pid);
  const groupAlive = processGroupAlive(identity.pgid);
  if (!leaderAlive && !groupAlive) {
    return makeOutcome(entry, id, kind, "absent", ["process already exited"], 0);
  }
  if (!leaderAlive && groupAlive) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      [
        "process identity diverged; refusing to terminate process group without leader",
      ],
      0,
    );
  }
  if (!processMatches(identity)) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["process identity diverged; refusing to terminate (possible PID reuse)"],
      0,
    );
  }
  const evaluationOptions = cleanupEvaluationOptions(m, kind, id, options);
  const evaluation = evaluateCandidate(
    m,
    entry,
    kind,
    resourcePath,
    0,
    proof,
    evaluationOptions,
    true,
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
  const termination = await terminateOwnedProcess(identity);
  if (termination === "terminated") {
    return makeOutcome(
      entry,
      id,
      kind,
      "removed",
      ["ownership proven; delivery persisted; process group terminated"],
      0,
    );
  }
  if (termination === "absent") {
    return makeOutcome(entry, id, kind, "absent", ["process already exited"], 0);
  }
  if (termination === "diverged") {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["process identity diverged; refusing to terminate"],
      0,
    );
  }
  return makeOutcome(
    entry,
    id,
    kind,
    "deferred",
    ["process did not terminate after verified signal"],
    0,
  );
}

export async function evaluateProcessResource(
  m: RunManifest,
  entry: Partial<ResourceEntry>,
  id: string,
  proof: DeliveryProof,
  options: CleanupRunOptions,
): Promise<CleanupResourceOutcome> {
  if (!entry.proof || entry.proof.type !== "process") {
    return makeOutcome(
      entry,
      id,
      "process",
      "deferred",
      ["ownership proof does not match resource kind"],
      0,
    );
  }
  const validated = validateProcessIdentity(entry.proof.identity);
  if (!validated.identity) {
    return makeOutcome(
      entry,
      id,
      "process",
      "deferred",
      validated.reasons,
      0,
    );
  }
  return terminateProcessBackedResource(
    m,
    entry,
    id,
    "process",
    validated.identity,
    proof,
    typeof entry.path === "string" ? entry.path : "",
    options,
  );
}

export async function evaluateProcessAndPathResource(
  m: RunManifest,
  entry: Partial<ResourceEntry>,
  kind: ResourceKind,
  id: string,
  proof: DeliveryProof,
  options: CleanupRunOptions,
): Promise<CleanupResourceOutcome> {
  if (!entry.proof || entry.proof.type !== "process-and-path") {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["ownership proof does not match resource kind"],
      0,
    );
  }
  const pathCheck = validateRunPath(m, entry, ["process-and-path"]);
  const identityCheck = validateProcessIdentity(entry.proof.identity);
  const reasons = unique([...pathCheck.reasons, ...identityCheck.reasons]);
  if (reasons.length > 0 || !pathCheck.path || !identityCheck.identity) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      reasons.length > 0 ? reasons : ["invalid ownership proof"],
      0,
    );
  }
  const runtimeDirectory = pathCheck.path;
  const stat = lstatOrNull(runtimeDirectory);
  const processGone =
    !processAlive(identityCheck.identity.pid) &&
    !processGroupAlive(identityCheck.identity.pgid);
  if (!stat) {
    if (processGone) {
      return makeOutcome(
        entry,
        id,
        kind,
        "absent",
        ["process already exited", "runtime directory already absent"],
        0,
      );
    }
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["runtime directory is missing; ownership not proven"],
      0,
    );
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
  if (!stat.isDirectory()) {
    return makeOutcome(
      entry,
      id,
      kind,
      "deferred",
      ["runtime directory is not a directory"],
      0,
    );
  }
  try {
    if (realpathSync(runtimeDirectory) !== runtimeDirectory) {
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
  return terminateProcessBackedResource(
    m,
    entry,
    id,
    kind,
    identityCheck.identity,
    proof,
    runtimeDirectory,
    options,
  );
}
