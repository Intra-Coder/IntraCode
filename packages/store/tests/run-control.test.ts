import { expect, test } from "bun:test";
import { DEFAULT_CAPACITY_POLICY } from "@software-factory/core";
import type { FactoryStore } from "../index";
import { withTestStore } from "./helpers";

const TTL = 3_600_000;
const projectId = "shop";

async function addRunner(store: FactoryStore, id: string) {
  const identity = {
    id,
    name: id,
    kind: "dedicated" as const,
    host: `${id}-host`,
    workspaceRoot: `/srv/${id}`,
  };
  await store.registerRunner({
    ...identity,
    profile: "p",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
  });
  await store.heartbeatRunner(
    {
      ...identity,
      totalDiskMb: 100_000,
      freeDiskMb: id === "large" ? 90_000 : 60_000,
      totalMemoryMb: 32_768,
      availableMemoryMb: 24_000,
      swapUsedMb: 0,
      cpuCount: 8,
      load1: 0.1,
      load5: 0.1,
      load15: 0.1,
      activeRuns: 0,
      measuredAt: new Date().toISOString(),
      reconciled: true,
    },
    { heartbeatTtlMs: TTL },
  );
}

const withRun = (
  body: (store: FactoryStore, runId: string) => Promise<void>,
) =>
  withTestStore(async ({ store }) => {
    await store.upsertProject({
      id: projectId,
      name: "Shop",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: { autonomy: 0, allowedRunnerProfiles: ["p"] },
    });
    await addRunner(store, "large");
    await addRunner(store, "small");
    const run = await store.createRun({
      projectId,
      task: "explore",
      ticketRef: "#1",
      prompt: "x",
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    await body(store, run.id);
  });
const claim = (store: FactoryStore, runnerId: string) =>
  store.claimNextRun(runnerId, { heartbeatTtlMs: TTL });

test("a redirected Run is only offered to the Runner a person chose", () =>
  withRun(async (store, runId) => {
    const redirect = (runnerId: string | null) =>
      store.redirectRun({ runId, projectId, runnerId });
    await expect(redirect("unknown")).rejects.toThrow("runner not found");
    expect(await redirect("small")).toEqual({ runnerId: "small" });
    expect(await claim(store, "large")).toBeNull();
    expect((await claim(store, "small"))?.run.id).toBe(runId);
    await expect(redirect(null)).rejects.toThrow("only a queued run");
    await expect(
      store.redirectRun({ runId, projectId: "other", runnerId: null }),
    ).rejects.toThrow("not found in this project");
  }));

test("cancelling frees the capacity and refuses the late Runner", () =>
  withRun(async (store, runId) => {
    const offers = [await claim(store, "large"), await claim(store, "small")];
    const claimed = offers.find(Boolean)!;
    const reason = "pedido errado";
    const { run, previousStatus } = await store.cancelRun({
      runId,
      projectId,
      reason,
    });
    expect(previousStatus).toBe("assigned");
    expect(run).toMatchObject({
      status: "cancelled",
      error: `cancelled: ${reason}`,
    });
    expect(
      await store.listOutstandingCapacityReservations({ runId }),
    ).toEqual([]);
    expect(
      await store.updateRunStatus(runId, "running", {
        runnerId: claimed.run.assignedRunner!,
        fencingToken: claimed.run.fencingToken,
      }),
    ).toBeNull();
    await expect(
      store.cancelRun({ runId, projectId, reason }),
    ).rejects.toThrow("already ended as cancelled");
  }));

test("feedback needs a delivery that was already reviewed", () =>
  withRun(async (store, runId) => {
    await expect(
      store.requestRework({ runId, projectId, findings: [] }),
    ).rejects.toThrow("no finished automated review");
  }));
