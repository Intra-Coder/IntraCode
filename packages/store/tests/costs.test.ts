import { expect, test } from "bun:test";
import type { FactoryStore } from "../index";
import { withTestStore } from "./helpers";

const NOW = new Date("2026-07-01T00:00:00Z");

async function addUsage(
  query: (sql: string, params?: unknown[]) => Promise<unknown>,
  runId: string,
  attempt: number,
  provider: string,
  costUsd: number | null,
) {
  await query(
    `INSERT INTO attempt_usage
       (id, run_id, project_id, task, attempt, runner_id, harness, provider, model, spec,
        input_tokens, total_tokens, cost_usd, duration_ms, outcome, reported_at)
     SELECT gen_random_uuid(), id, project_id, task, $2, 'r1', 'opencode', $3, 'm', $4,
            1000000, 1000000, $5, 1, 'succeeded', '2026-06-10T00:00:00Z'
     FROM runs WHERE id = $1`,
    [runId, attempt, provider, `${provider}/m#low`, costUsd],
  );
}

const createRun = async (store: FactoryStore, projectId: string) =>
  (
    await store.createRun({
      projectId,
      task: "explore",
      ticketRef: "#1",
      prompt: "x",
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    })
  ).id;

test("a filtered report keeps the share of a subscription used elsewhere", () =>
  withTestStore(async ({ store, query }) => {
    for (const id of ["shop", "blog"])
      await store.upsertProject({
        id,
        name: id,
        repoPath: "/tmp/repo",
        gitRemote: "local",
        baseBranch: "dev",
        policy: {},
      });
    const effectiveFrom = "2026-06-01T00:00:00.000Z";
    const plan = {
      kind: "plan" as const,
      provider: "sub",
      monthlyUsd: 40,
      source: "invoice",
      effectiveFrom,
    };
    await store.addPrice({ price: plan, createdBy: "ana" });
    await expect(
      store.addPrice({ price: { ...plan, monthlyUsd: 1 }, createdBy: "ana" }),
    ).rejects.toThrow("never changed");

    const shop = await createRun(store, "shop");
    const blog = await createRun(store, "blog");
    await addUsage(query, shop, 1, "sub", 0);
    await addUsage(query, shop, 2, "api", 0.5);
    await addUsage(query, blog, 1, "sub", null);
    await addUsage(query, blog, 2, "unlisted", null);

    const all = await store.getCostReport({ now: NOW });
    expect(all.summary).toMatchObject({
      expenseUsd: 40.5,
      actualUsd: 0.5,
      allocatedUsd: 40,
      unknownAttempts: 1,
      acceptedDeliveries: 0,
      costPerAcceptedDeliveryUsd: null,
    });
    expect(all.groups.map(({ key }) => key)).toEqual(["shop", "blog"]);

    const mine = await store.getCostReport({
      now: NOW,
      by: "model",
      filter: { projectId: "shop" },
    });
    expect(mine.groups).toMatchObject([
      { key: "sub/m#low", expenseUsd: 20 },
      { key: "api/m#low", expenseUsd: 0.5 },
    ]);
    const later = await store.getCostReport({
      now: NOW,
      filter: { from: "2999-01-01" },
    });
    expect(later.summary).toMatchObject({ runs: 0, attempts: 0 });
  }));

test("evidence follows a Run to its accepted Rework and prices all of it", () =>
  withTestStore(async ({ store, query }) => {
    await store.upsertProject({
      id: "shop",
      name: "shop",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: {},
    });
    const first = await createRun(store, "shop");
    const next = await createRun(store, "shop");
    const open = await createRun(store, "shop");
    await query("UPDATE runs SET created_at = '2026-06-10', status = 'failed'");
    await query("UPDATE runs SET previous_run_id = $1 WHERE id = $2", [
      first,
      next,
    ]);
    await query("UPDATE runs SET status = 'running' WHERE id = $1", [open]);
    await addUsage(query, first, 1, "cheap", 0.5);
    await addUsage(query, first, 2, "strong", 1);
    await addUsage(query, next, 1, "strong", 2);
    await addUsage(query, open, 1, "cheap", 50);

    const input = { projectId: "shop", task: "explore", now: NOW };
    expect(await store.getDeliveryEvidence(input)).toEqual([
      {
        spec: "cheap/m#low",
        deliveries: 1,
        accepted: 0,
        expenseUsd: 3.5,
        costPerAcceptedUsd: null,
        unknownAttempts: 0,
      },
    ]);
    const later = new Date("2026-12-01T00:00:00Z");
    expect(await store.getDeliveryEvidence({ ...input, now: later })).toEqual(
      [],
    );
  }));
