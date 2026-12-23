import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  normalizeManifestReports,
  type RunnerManifestReport,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { listManifests, type RunManifest } from "./runtime";

export interface RunnerReconciliationResponse {
  runnerId: string;
  reportedAt: string;
  reconciliationRequired?: boolean;
  reconciledAt?: string | null;
  changedRunIds?: string[];
  results?: Array<{
    runId: string;
    action: string;
    reason: string;
    status?: string;
    changed?: boolean;
  }>;
}

function canonicalReports(
  reports: readonly RunnerManifestReport[],
): RunnerManifestReport[] {
  return [...reports].sort((left, right) =>
    left.runId < right.runId ? -1 : left.runId > right.runId ? 1 : 0,
  );
}

/**
 * Builds the fixed local-fact snapshot reported to the Orchestrator. Only
 * manifest metadata is included; prompts, artifact content, process details
 * and absolute paths never cross this boundary.
 */
export function collectManifestReportsFromManifests(
  manifests: readonly RunManifest[],
  runnerId?: string,
): RunnerManifestReport[] {
  const raw = manifests
    .filter(
      (manifest) =>
        runnerId === undefined || manifest.runnerId === runnerId,
    )
    .map((manifest) => ({
      runId: manifest.runId,
      phase: manifest.phase,
      synced: manifest.synced === true,
      fencingToken:
        typeof manifest.fencingToken === "number"
          ? manifest.fencingToken
          : null,
      outcomeStatus: manifest.outcome?.status ?? null,
      runtimeAvailable: existsSync(manifest.runRoot),
      worktreePresent: existsSync(manifest.worktreePath),
      deliveryPersisted: manifest.deliveryProof?.artifactPersisted === true,
      recoveryChecksum: manifest.recovery?.checksum ?? null,
      updatedAt:
        typeof manifest.updatedAt === "string" && manifest.updatedAt.length > 0
          ? manifest.updatedAt
          : null,
    }));
  const parsed = normalizeManifestReports(raw);
  return parsed.ok ? canonicalReports(parsed.value) : [];
}

export function collectManifestReports(
  runtimeRoot: string,
  runnerId: string,
): RunnerManifestReport[] {
  return collectManifestReportsFromManifests(
    listManifests(runtimeRoot),
    runnerId,
  );
}

export function manifestReportsSignature(
  reports: readonly RunnerManifestReport[],
): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalReports(reports)))
    .digest("hex");
}

export async function reportRunnerManifests(
  client: RunnerClient,
  runnerId: string,
  reports: readonly RunnerManifestReport[],
): Promise<RunnerReconciliationResponse> {
  return client.post<RunnerReconciliationResponse>(
    `/api/runners/${encodeURIComponent(runnerId)}/reconcile`,
    { manifests: reports },
  );
}
