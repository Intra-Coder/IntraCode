import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  classifyTicket,
  type TaskKind,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "../index";
import { withTestStore } from "./helpers";

const HEARTBEAT_TTL_MS = 3_600_000;

async function addRunner(
  store: FactoryStore,
  id: string,
  tasks: TaskKind[],
): Promise<void> {
  const identity = {
    id,
    name: id,
    kind: "dedicated" as const,
    host: `${id}-host`,
    workspaceRoot: `/srv/${id}`,
  };
  await store.registerRunner({
    ...identity,
    profile: "queue-profile",
    capabilities: { tasks },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
  });
  await store.heartbeatRunner(
    {
      ...identity,
      totalDiskMb: 100_000,
      freeDiskMb: 80_000,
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
    { heartbeatTtlMs: HEARTBEAT_TTL_MS },
  );
}

async function addProject(store: FactoryStore): Promise<void> {
  await store.upsertProject({
    id: "queue-project",
    name: "Queue Project",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: ["alpha/model#low"],
      allowedRunnerProfiles: ["queue-profile"],
      maxConcurrentRuns: 8,
      maxAttempts: 3,
    },
  });
}

async function enqueue(
  store: FactoryStore,
  input: { task: TaskKind; priority: number; diskMb?: number },
): Promise<RunRecord> {
  return store.createRun({
    projectId: "queue-project",
    task: input.task,
    ticketRef: "QUEUE",
    prompt: "queue fixture",
    priority: input.priority,
    requirements: { diskMb: input.diskMb ?? 16, memoryMb: 8, cpuCores: 0.1 },
    classification: classifyTicket({ title: "QUEUE", body: "Ajuste simples" }),
  });
}

const claim = (store: FactoryStore, runnerId: string) =>
  store.claimNextRun(runnerId, {
    heartbeatTtlMs: HEARTBEAT_TTL_MS,
    offerTtlMs: 60_000,
  });

const waitingEvents = `SELECT run_id FROM events WHERE type = 'queue.no-eligible-runner'`;

describe("queue claim", () => {
  test("a Run without an eligible Runner does not hold back the ones behind it", async () => {
    await withTestStore(async ({ store, query }) => {
      await addProject(store);
      await addRunner(store, "explorer", ["explore"]);
      const stuck = await enqueue(store, { task: "decompose", priority: 90 });
      const low = await enqueue(store, { task: "explore", priority: 10 });
      const high = await enqueue(store, { task: "explore", priority: 50 });

      expect((await claim(store, "explorer"))?.run.id).toBe(high.id);
      const waiting = await store.getRun(stuck.id);
      expect(waiting?.status).toBe("queued");
      expect(waiting?.selection).toMatchObject({
        selectedRunnerId: null,
        waiting: { reason: "no-eligible-runner" },
      });
      expect((await store.getRun(low.id))?.status).toBe("queued");
      expect(await query(waitingEvents)).toEqual([{ run_id: stuck.id }]);
    });
  });

  test("repeated polls record an unchanged impediment once", async () => {
    await withTestStore(async ({ store, query }) => {
      await addProject(store);
      await addRunner(store, "explorer", ["explore"]);
      const first = await enqueue(store, { task: "decompose", priority: 90 });
      const second = await enqueue(store, { task: "decompose", priority: 80 });
      for (let poll = 0; poll < 4; poll += 1)
        expect(await claim(store, "explorer")).toBeNull();
      const recorded = await query<{ run_id: string }>(waitingEvents);
      expect(recorded.map((row) => row.run_id).sort()).toEqual(
        [first.id, second.id].sort(),
      );

      // Once a capable Runner appears the oldest highest priority goes first.
      await addRunner(store, "reviewer", ["decompose"]);
      expect((await claim(store, "reviewer"))?.run.id).toBe(first.id);
    });
  });

  test("a Run better placed on another Runner is left for it", async () => {
    await withTestStore(async ({ store, query }) => {
      await addProject(store);
      await addRunner(store, "explorer", ["explore"]);
      await addRunner(store, "reviewer", ["decompose"]);
      const review = await enqueue(store, { task: "decompose", priority: 90 });
      const explore = await enqueue(store, { task: "explore", priority: 10 });
      expect((await claim(store, "explorer"))?.run.id).toBe(explore.id);
      expect((await claim(store, "reviewer"))?.run.id).toBe(review.id);
      expect(await query(waitingEvents)).toEqual([]);
    });
  });

  test("concurrent claims never hand out the same Run twice", async () => {
    await withTestStore(async ({ store }) => {
      await addProject(store);
      const runners = ["r1", "r2", "r3"];
      for (const id of runners) await addRunner(store, id, ["explore"]);
      await enqueue(store, { task: "decompose", priority: 90 });
      for (let index = 0; index < 3; index += 1)
        await enqueue(store, { task: "explore", priority: 50 });
      const claimed: string[] = [];
      for (let round = 0; round < 4; round += 1) {
        const offers = await Promise.all(runners.map((id) => claim(store, id)));
        for (const [index, offer] of offers.entries()) {
          if (!offer) continue;
          expect(offer.run.assignedRunner).toBe(runners[index]!);
          claimed.push(offer.run.id);
        }
      }
      expect(new Set(claimed).size).toBe(3);
    });
  });
});

describe("an Offer that expires during a reconciliation", () => {
  test("returns its Run to the queue within the same millisecond", async () => {
    await withTestStore(async ({ store, query }) => {
      await addProject(store);
      await addRunner(store, "slow", ["explore"]);
      const run = await enqueue(store, { task: "explore", priority: 50 });
      expect((await claim(store, "slow"))?.run.id).toBe(run.id);

      // Hold the reconciliation at its lock to read the time that it will use.
      const lock = "hashtext('capacity-selection')";
      await query(`SELECT pg_advisory_lock(${lock})`);
      const reconciling = store.reconcile({ heartbeatTtlMs: HEARTBEAT_TTL_MS });
      const waiting = `FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event = 'advisory'`;
      while (!(await query(`SELECT 1 ${waiting}`)).length) await Bun.sleep(5);
      // PostgreSQL keeps microseconds; the domain rules see milliseconds.
      const moved = await query(
        `UPDATE runner_offers SET expires_at =
           (SELECT date_trunc('milliseconds', xact_start) ${waiting})
             + interval '999 microseconds'
         RETURNING id`,
      );
      expect(moved).toHaveLength(1);
      await query(`SELECT pg_advisory_unlock(${lock})`);
      await reconciling;

      expect((await store.getRun(run.id))?.status).toBe("queued");
    });
  });
});
