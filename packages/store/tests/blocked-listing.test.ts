import { describe, expect, test } from "bun:test";
import { withTestStore } from "./helpers";

// The listings reconcile on their own; the caller needs the Runs they blocked
// to finalize their run context.
describe("Runs blocked by a reservation listing", () => {
  for (const listing of [
    "listSharedResourceReservations",
    "listCapacityReservations",
  ] as const) {
    test(`${listing} reports them, and none without reconciliation`, async () => {
      await withTestStore(async ({ store, query }) => {
        await store.upsertProject({
          id: "listing-project",
          name: "Listing Project",
          repoPath: "/tmp/repo",
          gitRemote: "local",
          baseBranch: "dev",
          policy: { autonomy: 0, allowedModels: ["alpha/model#low"] },
        });
        const run = await store.createRun({
          projectId: "listing-project",
          task: "explore",
          ticketRef: "LISTING",
          modelTier: "economy",
          prompt: "listing",
          priority: 0,
          requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
        });
        await query(
          "UPDATE runs SET status = 'running', assigned_runner = 'lost', started_at = now() - interval '1 hour', fencing_token = 1 WHERE id = $1",
          [run.id],
        );

        const readOnly: string[] = [];
        await store[listing]({ blockedRunIds: readOnly, reconcile: false });
        expect(readOnly).toEqual([]);

        const blockedRunIds: string[] = [];
        await store[listing]({ blockedRunIds });
        expect(blockedRunIds).toEqual([run.id]);
        expect((await store.getRun(run.id))?.status).toBe("blocked");
      });
    });
  }
});
