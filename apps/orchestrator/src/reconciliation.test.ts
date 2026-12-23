import { describe, expect, test } from "bun:test";
import type { FactoryStore } from "@software-factory/store";
import type { RunnerManifestReport } from "@software-factory/core";
import { createOrchestratorFetch } from "./server";

function makeStore() {
  const triggers: string[] = [];
  const reports: Array<{
    runnerId: string;
    manifests: RunnerManifestReport[];
  }> = [];
  const state = {
    generatedAt: "2026-12-18T12:00:00.000Z",
    heartbeatTtlMs: 1500,
    lastCycle: {
      at: "2026-12-18T11:59:00.000Z",
      trigger: "periodic",
      changed: true,
    },
    runners: [],
    activeRuns: [],
    orphanedRuns: [],
    pending: {
      offers: { offered: 0, confirmed: 0, expired: 0, released: 0 },
      capacityReservations: {
        pending: 0,
        active: 0,
        expired: 0,
        released: 0,
      },
      sharedResources: { active: 0, expired: 0, released: 0 },
      manifests: { total: 0, byPhase: {} },
    },
  };
  const store = {
    async reconcile(options?: { trigger?: string }) {
      triggers.push(options?.trigger ?? "reconcile");
      return { changed: false };
    },
    async getReconciliationState() {
      return state;
    },
    async recordManifestReports(
      runnerId: string,
      manifests: RunnerManifestReport[],
    ) {
      if (runnerId === "missing-runner") return null;
      reports.push({ runnerId, manifests });
      return {
        runner: {
          id: runnerId,
          reconciliationRequired: false,
          reconciledAt: "2026-12-18T12:00:00.000Z",
        },
        reportedAt: "2026-12-18T12:00:00.000Z",
        results: [],
        changedRunIds: [],
      };
    },
  };
  return { store: store as unknown as FactoryStore, triggers, reports, state };
}

const request = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1:4310${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });

describe("reconciliation API", () => {
  test("exposes reconciliation state and reconciles on the API operation", async () => {
    const fake = makeStore();
    const fetch = createOrchestratorFetch(fake.store, {
      FACTORY_HEARTBEAT_TTL_MS: "1500",
    });
    const response = await fetch(
      request("/api/reconciliation", { method: "GET" }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as typeof fake.state;
    expect(fake.triggers).toEqual(["api"]);
    expect(body.lastCycle).toMatchObject({
      trigger: "periodic",
      changed: true,
    });
    expect(body.pending.manifests).toEqual({ total: 0, byPhase: {} });
  });

  test("accepts normalized manifest reports, strips secrets and rejects malformed payloads", async () => {
    const fake = makeStore();
    const fetch = createOrchestratorFetch(fake.store, {});
    const secretPrompt = "TOP_SECRET_SHOULD_NOT_STORE";
    const response = await fetch(
      request("/api/runners/runner%20a%2F1/reconcile", {
        method: "POST",
        body: JSON.stringify({
          manifests: [
            {
              runId: "run-1",
              phase: "running",
              synced: false,
              fencingToken: 1,
              runtimeAvailable: true,
              worktreePresent: true,
              prompt: secretPrompt,
            },
          ],
        }),
      }),
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      runnerId?: string;
      reconciliationRequired?: boolean;
      reportedAt?: string;
    };
    expect(body.reportedAt).toBe("2026-12-18T12:00:00.000Z");
    expect(body.reconciliationRequired).toBe(false);
    expect(fake.reports).toHaveLength(1);
    expect(fake.reports[0]?.runnerId).toBe("runner a/1");
    expect(fake.reports[0]?.manifests).toEqual([
      {
        runId: "run-1",
        phase: "running",
        synced: false,
        fencingToken: 1,
        outcomeStatus: null,
        runtimeAvailable: true,
        worktreePresent: true,
        deliveryPersisted: false,
        recoveryChecksum: null,
        updatedAt: null,
      },
    ]);
    expect(JSON.stringify(fake.reports)).not.toContain(secretPrompt);

    const malformed = await fetch(
      request("/api/runners/runner-1/reconcile", {
        method: "POST",
        body: JSON.stringify({
          manifests: [{ runId: "run-1", phase: "nonsense", synced: false }],
        }),
      }),
    );
    expect(malformed.status).toBe(400);
    const missing = await fetch(
      request("/api/runners/missing-runner/reconcile", {
        method: "POST",
        body: JSON.stringify({ manifests: [] }),
      }),
    );
    expect(missing.status).toBe(404);
  });
});
