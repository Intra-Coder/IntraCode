import {
  RESOURCE_KINDS,
  type DeliveryProof,
  type ResourceEntry,
  type ResourceKind,
} from "@software-factory/core";
import {
  makeOutcome,
  type CleanupRunOptions,
} from "./cleanup-common";
import { evaluateDatabaseResource } from "./cleanup-databases";
import { evaluatePathResource } from "./cleanup-paths";
import {
  evaluateProcessAndPathResource,
  evaluateProcessResource,
} from "./cleanup-processes";
import type { DatabaseAdapter } from "./database";
import { isPlainObject } from "./ownership";
import type {
  CleanupResourceOutcome,
  RunManifest,
} from "./runtime";

export async function evaluateResource(
  m: RunManifest,
  runtimeRoot: string,
  rawEntry: unknown,
  proof: DeliveryProof,
  id: string,
  database: DatabaseAdapter | undefined,
  options: CleanupRunOptions,
): Promise<CleanupResourceOutcome> {
  if (!isPlainObject(rawEntry)) {
    return makeOutcome(
      {},
      id,
      "temp-dir",
      "deferred",
      ["invalid resource record"],
      0,
    );
  }
  const entry = rawEntry as Partial<ResourceEntry>;
  const kind = entry.kind as ResourceKind;
  if (!RESOURCE_KINDS.includes(kind)) {
    return makeOutcome(
      entry,
      id,
      "temp-dir",
      "deferred",
      ["unknown resource kind"],
      0,
    );
  }
  if (kind === "worktree" || kind === "temp-dir" || kind === "cache") {
    return evaluatePathResource(
      m,
      runtimeRoot,
      entry,
      kind,
      id,
      proof,
      options,
    );
  }
  if (kind === "process") {
    return evaluateProcessResource(m, entry, id, proof, options);
  }
  if (kind === "database") {
    return evaluateDatabaseResource(
      m,
      entry,
      id,
      proof,
      database,
      options,
    );
  }
  return evaluateProcessAndPathResource(
    m,
    entry,
    kind,
    id,
    proof,
    options,
  );
}
