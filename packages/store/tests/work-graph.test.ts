import { describe, expect, test } from "bun:test";
import {
  classifyTicket,
  DEFAULT_CAPACITY_POLICY,
  type TaskKind,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "../index";
import { type TestStoreContext, withTestStore } from "./helpers";

const project = "graph";
const repository = "acme/shop";
const heartbeatTtlMs = 3_600_000;

async function prepare(store: FactoryStore, runners: string[]) {
  await store.upsertProject({
    id: project,
    name: project,
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["alpha/model#low"],
      allowedRunnerProfiles: ["graph"],
      maxConcurrentRuns: 8,
      maxAttempts: 3,
    },
  });
  for (const id of runners) {
    const identity = {
      id,
      name: id,
      kind: "dedicated" as const,
      host: `${id}-host`,
      workspaceRoot: `/srv/${id}`,
    };
    await store.registerRunner({
      ...identity,
      profile: "graph",
      capabilities: { tasks: ["implement", "explore"] },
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
      { heartbeatTtlMs },
    );
  }
}

const run = (
  store: FactoryStore,
  ticketRef: string,
  extra: { sliceId?: string; task?: TaskKind; priority?: number } = {},
): Promise<RunRecord> =>
  store.createRun({
    projectId: project,
    task: extra.task ?? "implement",
    ticketRef,
    prompt: "fixture",
    priority: extra.priority ?? 50,
    requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    classification: classifyTicket({ title: ticketRef, body: "Ajuste" }),
    sliceId: extra.sliceId,
  });

/** Records the slices a finished decomposition would have left behind. */
async function slices(
  context: TestStoreContext,
  specs: { key: string; after?: string[]; paths?: string[] }[],
): Promise<Record<string, string>> {
  const source = await run(context.store, "EPIC", { task: "explore" });
  await context.query("UPDATE runs SET status = 'succeeded' WHERE id = $1", [
    source.id,
  ]);
  const ids: Record<string, string> = {};
  for (const [index, spec] of specs.entries()) {
    ids[spec.key] = crypto.randomUUID();
    await context.query(
      `INSERT INTO decomposition_slices
         (id, project_id, run_id, repository, slice_key, title, description, dependencies, paths, github_issue_number)
       VALUES ($1, $2, $3, $4, $5, $5, 'd', $6::jsonb, $7::jsonb, $8)`,
      [
        ids[spec.key],
        project,
        source.id,
        repository,
        spec.key,
        JSON.stringify(spec.after ?? []),
        JSON.stringify(spec.paths ?? []),
        100 + index,
      ],
    );
  }
  return ids;
}

/** Lets every Runner ask once, since only the selected one gets the offer. */
async function claim(store: FactoryStore): Promise<string | null> {
  for (const runner of await store.listRunners()) {
    const claimed = await store.claimNextRun(runner.id, {
      heartbeatTtlMs,
      offerTtlMs: 60_000,
    });
    // A Runner that already holds an offer receives the same one again.
    if (claimed && !offered.has(claimed.offer.id)) {
      offered.add(claimed.offer.id);
      return claimed.run.ticketRef;
    }
  }
  return null;
}
const offered = new Set<string>();

const complete = (store: FactoryStore, ref: string) =>
  store.setWorkCompletion({
    projectId: project,
    ref,
    done: true,
    reason: "fixture",
  });

describe("work graph in the queue", () => {
  test("a blocked slice is never offered and is released by its blocker", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, ["one", "two", "three"]);
      const ids = await slices(context, [
        { key: "A" },
        { key: "B", after: ["A"] },
        { key: "C", after: ["B"] },
      ]);
      const last = await run(store, "C", { sliceId: ids.C, priority: 99 });
      await run(store, "B", { sliceId: ids.B, priority: 90 });
      expect(await claim(store)).toBeNull();
      expect(await claim(store)).toBeNull();
      expect(
        await context.query(
          "SELECT data->'reasons' AS reasons FROM events WHERE run_id = $1 AND type = 'queue.blocked-by-dependency'",
          [last.id],
        ),
      ).toEqual([{ reasons: [`waits for slice:${ids.B}`] }]);

      await run(store, "A", { sliceId: ids.A, priority: 1 });
      expect(await claim(store)).toBe("A");
      expect(await claim(store)).toBeNull();

      await complete(store, `slice:${ids.A}`);
      expect((await store.getWorkGraph(project)).criticalPath).toEqual([
        `slice:${ids.B}`,
        `slice:${ids.C}`,
      ]);
      expect(await claim(store)).toBe("B");
      expect(await claim(store)).toBeNull();
    });
  });

  test("an integrated delivery completes its slice without any declaration", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, ["one"]);
      const ids = await slices(context, [
        { key: "A" },
        { key: "B", after: ["A"] },
      ]);
      const first = await run(store, "A", { sliceId: ids.A });
      await context.query("UPDATE runs SET status = 'succeeded' WHERE id = $1", [
        first.id,
      ]);
      await run(store, "B", { sliceId: ids.B });
      // A finished Run is a delivery to review, not code on the base branch.
      expect(await claim(store)).toBeNull();
      await context.query(
        `INSERT INTO run_integrations
           (id, run_id, project_id, branch, base_ref, base_commit, evaluated_commit, integrated_commit)
         VALUES ($1, $2, $3, 'dev', 'r', 'a', 'b', 'c')`,
        [crypto.randomUUID(), first.id, project],
      );
      expect(await claim(store)).toBe("B");
    });
  });

  test("independent slices run in parallel and overlapping paths do not", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, ["one", "two", "three"]);
      const ids = await slices(context, [
        { key: "API", paths: ["apps/api"] },
        { key: "ROUTE", paths: ["apps/api/routes"] },
        { key: "WEB", paths: ["apps/web"] },
      ]);
      await run(store, "API", { sliceId: ids.API, priority: 60 });
      const route = await run(store, "ROUTE", { sliceId: ids.ROUTE });
      await run(store, "WEB", { sliceId: ids.WEB, priority: 40 });
      expect(await claim(store)).toBe("API");
      expect(await claim(store)).toBe("WEB");
      expect(await claim(store)).toBeNull();
      expect((await store.getRun(route.id))?.selection).toMatchObject({
        waiting: { reason: "path-conflict" },
      });
      await complete(store, `slice:${ids.API}`);
      expect(await claim(store)).toBe("ROUTE");
    });
  });

  test("equal priority goes first to the work that holds back the longest chain", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, ["one"]);
      const ids = await slices(context, [
        { key: "LEAF" },
        { key: "ROOT" },
        { key: "NEXT", after: ["ROOT"] },
      ]);
      await run(store, "LEAF", { sliceId: ids.LEAF });
      await run(store, "ROOT", { sliceId: ids.ROOT });
      expect(await claim(store)).toBe("ROOT");
    });
  });
});

describe("work graph changes", () => {
  test("a cycle is refused, also when two writers race or use an Issue alias", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, []);
      const ids = await slices(context, [
        { key: "A" },
        { key: "B", after: ["A"] },
        { key: "X" },
        { key: "Y" },
      ]);
      const link = (blocked: string, blocker: string, present = true) =>
        store.setWorkDependency({ projectId: project, blocked, blocker, present });
      const code = "work-dependency-cycle";
      await expect(
        link(`slice:${ids.A}`, `slice:${ids.B}`),
      ).rejects.toMatchObject({ code });
      // Issue 101 is slice B.
      await expect(
        link(`slice:${ids.A}`, `issue:${repository}#101`),
      ).rejects.toMatchObject({ code });
      const race = await Promise.allSettled([
        link(`slice:${ids.X}`, `slice:${ids.Y}`),
        link(`slice:${ids.Y}`, `slice:${ids.X}`),
      ]);
      expect(race.map(({ status }) => status).sort()).toEqual([
        "fulfilled",
        "rejected",
      ]);
      await expect(
        link(`slice:${ids.A}`, `run:${crypto.randomUUID()}`),
      ).rejects.toMatchObject({ code: "work-ref-invalid" });
      await expect(
        link(`slice:${ids.B}`, `slice:${ids.A}`, false),
      ).rejects.toMatchObject({ code: "work-dependency-not-found" });
    });
  });

  test("GitHub declarations follow the Issue and never close a cycle", async () => {
    await withTestStore(async (context) => {
      const { store } = context;
      await prepare(store, []);
      const issue = (number: number) => `issue:${repository}#${number}`;
      const sync = (
        open: { number: number; blockedBy: string[] }[],
        completed: number[] = [],
      ) =>
        store.syncIssueWork({ projectId: project, repository, open, completed });
      const eligible = async () =>
        (await store.getWorkGraph(project)).nodes
          .filter((node) => node.eligible)
          .map((node) => node.ref);

      const { refused } = await sync([
        { number: 1, blockedBy: [issue(2)] },
        { number: 2, blockedBy: [issue(1)] },
      ]);
      expect(refused).toEqual([{ blocked: issue(2), blocker: issue(1) }]);
      expect(await eligible()).toEqual([issue(2)]);
      expect(await store.listOpenIssueBlockers(project, repository)).toEqual([2]);

      await sync([{ number: 1, blockedBy: [issue(2)] }], [2]);
      expect(await eligible()).toEqual([issue(1)]);
      // Reopening the blocker holds its dependents back again.
      await sync([
        { number: 1, blockedBy: [issue(2)] },
        { number: 2, blockedBy: [] },
      ]);
      expect(await eligible()).toEqual([issue(2)]);
      await sync([{ number: 1, blockedBy: [] }]);
      expect((await store.getWorkGraph(project)).edges).toEqual([]);
    });
  });
});
