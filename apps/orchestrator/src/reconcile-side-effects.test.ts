import { describe, expect, test } from "bun:test";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import type { RunnerManifestReport } from "@software-factory/core";
import { createOrchestratorFetch } from "./server";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-1",
    prompt: "read",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "runner-a",
    result: {},
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
    finishedAt: "2026-12-18T12:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

describe("manifest reconciliation terminal side effects", () => {
  test("applies blocked, write-succeeded and review-succeeded side effects", async () => {
    const blockedRun = makeRun({
      id: "11111111-1111-4111-8111-111111111111",
      task: "implement",
      status: "blocked",
      error: "reassignment blocked",
    });
    const writeRun = makeRun({
      id: "22222222-2222-4222-8222-222222222222",
      task: "implement",
      status: "succeeded",
    });
    const reviewRun = makeRun({
      id: "33333333-3333-4333-8333-333333333333",
      task: "automated-review",
      status: "succeeded",
    });
    const runs = new Map<string, RunRecord>([
      [blockedRun.id, blockedRun],
      [writeRun.id, writeRun],
      [reviewRun.id, reviewRun],
    ]);
    const events: Array<{
      runId: string | null;
      type: string;
      data: Record<string, unknown>;
    }> = [];
    const reviewLookups: string[] = [];
    const review = {
      id: "review-1",
      reviewRunId: reviewRun.id,
      sourceRunId: writeRun.id,
      projectId: "fixture",
      status: "approved" as const,
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      diffChecksum: "c".repeat(64),
      sourceContextChecksum: "d".repeat(64),
      sourceDeliveryChecksum: "e".repeat(64),
      reviewer: null,
      verdict: "approved" as const,
      findings: [],
      checks: [],
      evidence: [],
      bindingChecksum: null,
      artifactChecksum: null,
      rejectionReasons: [],
      failure: null,
      createdAt: "2026-12-18T12:00:02.000Z",
      updatedAt: "2026-12-18T12:00:02.000Z",
    };
    const store = {
      async recordManifestReports(
        _runnerId: string,
        _reports: RunnerManifestReport[],
      ) {
        return {
          runner: {
            id: "runner-a",
            reconciliationRequired: false,
            reconciledAt: "2026-12-18T12:00:03.000Z",
          },
          reportedAt: "2026-12-18T12:00:03.000Z",
          results: [],
          changedRunIds: [blockedRun.id, writeRun.id, reviewRun.id],
        };
      },
      async getRun(id: string) {
        const run = runs.get(id);
        return run ? structuredClone(run) : null;
      },
      async addEvent(
        runId: string | null,
        type: string,
        data: Record<string, unknown>,
      ) {
        events.push({ runId, type, data });
      },
      async getRunReviewForRun(id: string) {
        reviewLookups.push(id);
        if (id === reviewRun.id || id === writeRun.id)
          return structuredClone(review);
        return null;
      },
      async createScheduledReview() {
        return null;
      },
      async getProject() {
        return null;
      },
      async getRunPublication() {
        return null;
      },
    } as unknown as FactoryStore;
    const handler = createOrchestratorFetch(store, {});
    const response = await handler(
      new Request("http://127.0.0.1:4310/api/runners/runner-a/reconcile", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          manifests: [
            {
              runId: blockedRun.id,
              phase: "running",
              synced: false,
              fencingToken: 1,
              outcomeStatus: null,
              runtimeAvailable: true,
              worktreePresent: true,
              deliveryPersisted: false,
              recoveryChecksum: null,
              updatedAt: "2026-12-18T12:00:00.000Z",
            },
          ],
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(
      events.some(
        (event) =>
          event.runId === blockedRun.id &&
          event.type === "context.packaging_failed",
      ),
    ).toBe(true);
    expect(reviewLookups).toContain(writeRun.id);
    expect(reviewLookups).toContain(reviewRun.id);
  });
});
