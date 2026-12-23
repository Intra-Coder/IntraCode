import type { DeliveryProof, ResourceEntry } from "@software-factory/core";
import {
  cleanupEvaluationOptions,
  evaluateCandidate,
  makeOutcome,
  type CleanupRunOptions,
} from "./cleanup-common";
import {
  verifyDatabaseProvenance,
  type DatabaseAdapter,
} from "./database";
import { validateDatabaseProof } from "./ownership";
import type {
  CleanupResourceOutcome,
  RunManifest,
} from "./runtime";

export function evaluateDatabaseResource(
  m: RunManifest,
  entry: Partial<ResourceEntry>,
  id: string,
  proof: DeliveryProof,
  database: DatabaseAdapter | undefined,
  options: CleanupRunOptions,
): CleanupResourceOutcome {
  const validated = validateDatabaseProof(m, entry);
  if (validated.reasons.length > 0 || !validated.databaseName) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      validated.reasons.length > 0
        ? validated.reasons
        : ["invalid ownership proof"],
      0,
    );
  }
  if (!database) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      ["database cleanup adapter unavailable"],
      0,
    );
  }
  const databaseName = validated.databaseName;
  const inspection = database.inspect(databaseName);
  if (!inspection.ok) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      [`database inspection inconclusive: ${inspection.reason}`],
      0,
    );
  }
  if (!inspection.exists) {
    return makeOutcome(
      entry,
      id,
      "database",
      "absent",
      ["database already absent"],
      0,
    );
  }
  const proven = verifyDatabaseProvenance(m.runId, entry.proof as {
    provenance: unknown;
    marker: unknown;
  }, {
    marker: inspection.marker,
    owner: inspection.owner,
  });
  if (!proven.ok) {
    return makeOutcome(entry, id, "database", "deferred", proven.reasons, 0);
  }
  const active = inspection.activeConnections;
  if (!Number.isFinite(active) || active < 0) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      ["active consumer inspection inconclusive"],
      0,
    );
  }
  const evaluationOptions = cleanupEvaluationOptions(m, "database", id, options);
  const evaluation = evaluateCandidate(
    m,
    entry,
    "database",
    typeof entry.path === "string" ? entry.path : "",
    active,
    proof,
    evaluationOptions,
  );
  if (!evaluation.decision.allowed) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      evaluation.decision.reasons,
      0,
    );
  }
  const removal = database.remove(databaseName);
  if (!removal.ok) {
    return makeOutcome(
      entry,
      id,
      "database",
      "deferred",
      [`database removal failed: ${removal.reason}`],
      0,
    );
  }
  if (!removal.removed) {
    return makeOutcome(
      entry,
      id,
      "database",
      "absent",
      ["database already absent"],
      0,
    );
  }
  return makeOutcome(
    entry,
    id,
    "database",
    "removed",
    ["ownership proven; delivery persisted; no active consumers"],
    0,
  );
}
