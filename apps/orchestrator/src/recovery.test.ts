import { describe, expect, test } from "bun:test";
import { rehydrateOrchestrator } from "./recovery";

describe("orchestrator rehydration", () => {
  test("records the persisted state summary on startup", async () => {
    const events: Array<{
      runId: string | null;
      type: string;
      data: Record<string, unknown>;
    }> = [];
    const summary = {
      runs: 3,
      activeRuns: 1,
      attempts: 2,
      artifacts: 4,
      events: 9,
      projects: 1,
      runners: 1,
    };
    const store = {
      async rehydrationSummary() {
        return summary;
      },
      async addEvent(
        runId: string | null,
        type: string,
        data: Record<string, unknown>,
      ) {
        events.push({ runId, type, data });
      },
    };
    const result = await rehydrateOrchestrator(store);
    expect(result).toEqual(summary);
    expect(events).toEqual([
      {
        runId: null,
        type: "orchestrator.rehydrated",
        data: summary,
      },
    ]);
  });
});
