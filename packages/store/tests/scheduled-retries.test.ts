import { expect, test } from "bun:test";
import { withTestStore } from "./helpers";

const base = "a".repeat(40);
const commit = "b".repeat(40);
const requirements = { diskMb: 1, memoryMb: 1, cpuCores: 0.1 };

test("a validation that keeps ending without a verdict waits longer each time", () =>
  withTestStore(async ({ store, query }) => {
    await store.upsertProject({
      id: "shop",
      name: "Shop",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: { autonomy: 2 },
    });
    const source = await store.createRun({
      projectId: "shop",
      task: "implement",
      ticketRef: "#1",
      prompt: "x",
      requirements,
    });
    await query("UPDATE runs SET status = 'succeeded' WHERE id = $1", [
      source.id,
    ]);
    const schedule = async (baseCommit = base) =>
      (await store.createScheduledIntegrationValidation({
        sourceRunId: source.id,
        reviewRunId: null,
        baseRef: "origin/dev",
        baseCommit,
        evaluatedCommit: commit,
        sourceBaseRef: null,
        sourceBaseCommit: null,
        prompt: "x",
        requirements,
        modelTier: "economy",
      }))!;
    const block = (runId: string, secondsAgo: number) =>
      query(
        `UPDATE runs SET status = 'blocked',
           finished_at = now() - $2 * interval '1 second' WHERE id = $1`,
        [runId, secondsAgo],
      );

    const first = await schedule();
    await block(first.run.id, 0);
    const second = await schedule();
    expect(second.created).toBe(true);

    // Two in a row: 10 seconds. Asking again meanwhile creates nothing.
    await block(second.run.id, 5);
    for (const answer of [await schedule(), await schedule()])
      expect([answer.created, answer.run.id]).toEqual([false, second.run.id]);
    await block(second.run.id, 11);
    await block(first.run.id, 60);
    const third = await schedule();
    expect(third.created).toBe(true);

    // Three in a row: 20 seconds. A new base is new work and does not wait.
    await block(third.run.id, 11);
    expect((await schedule()).created).toBe(false);
    expect((await schedule("c".repeat(40))).created).toBe(true);
  }));
