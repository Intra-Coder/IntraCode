import { describe, expect, test } from "bun:test";
import { Client } from "pg";
import {
  DEFAULT_CAPACITY_POLICY,
  classifyTicket,
  recalibrateUsageEstimate,
  type RunnerSnapshot,
} from "@software-factory/core";
import type { FactoryStore, ProjectRecord, RunRecord } from "../index";
import { withTestStore, type TestStoreContext } from "./helpers";

const HEARTBEAT_TTL_MS = 3_600_000;

function runnerSnapshot(
  id: string,
  host: string,
  measuredAt: string,
): RunnerSnapshot {
  return {
    id,
    name: id,
    kind: "dedicated",
    host,
    workspaceRoot: `/srv/${id}`,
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
    measuredAt,
  };
}

async function addRunner(
  store: FactoryStore,
  input: {
    id: string;
    profile: string;
    host: string;
    now?: string;
  },
): Promise<void> {
  await store.registerRunner({
    id: input.id,
    name: input.id,
    kind: "dedicated",
    profile: input.profile,
    host: input.host,
    workspaceRoot: `/srv/${input.id}`,
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
  });
  await store.heartbeatRunner(
    {
      ...runnerSnapshot(input.id, input.host, input.now ?? new Date().toISOString()),
      reconciled: true,
    },
    { heartbeatTtlMs: HEARTBEAT_TTL_MS },
  );
}

async function addProject(
  store: FactoryStore,
  overrides: Partial<ProjectRecord> = {},
): Promise<ProjectRecord> {
  return store.upsertProject({
    id: overrides.id ?? "fixture-project",
    name: overrides.name ?? "Fixture Project",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: overrides.policy ?? {
      autonomy: 0,
      allowedModels: ["alpha/model#low", "beta/model#low"],
      allowedRunnerProfiles: ["a-profile", "b-profile", "c-profile"],
      preferredRunnerProfiles: ["a-profile"],
      maxConcurrentRuns: 4,
      maxAttempts: 3,
      sharedResourceTtlMs: 60_000,
      maxAttemptCostUsd: 0.5,
    },
  });
}

async function createRunWithSharedResources(
  store: FactoryStore,
  input: {
    projectId: string;
    sharedResources: string[];
    priority?: number;
  },
): Promise<RunRecord> {
  return store.createRun({
    projectId: input.projectId,
    task: "explore",
    ticketRef: "REVIEW-FIX",
    prompt: "review fix fixture",
    priority: input.priority ?? 50,
    requirements: {
      diskMb: 16,
      memoryMb: 8,
      cpuCores: 0.1,
      sharedResources: input.sharedResources,
    },
    classification: classifyTicket({
      title: "REVIEW-FIX",
      body: "Ajuste simples de redação",
    }),
  });
}

async function claimAndConfirm(
  store: FactoryStore,
  runnerId: string,
): Promise<{ run: RunRecord; fencingToken: number }> {
  const claimed = await store.claimNextRun(runnerId, {
    heartbeatTtlMs: HEARTBEAT_TTL_MS,
    offerTtlMs: 60_000,
  });
  if (!claimed) throw new Error(`run not claimed by ${runnerId}`);
  const confirmed = await store.confirmOffer(claimed.offer.id, runnerId, {
    heartbeatTtlMs: HEARTBEAT_TTL_MS,
  });
  if (confirmed.status !== "confirmed") {
    throw new Error(`offer not confirmed: ${confirmed.status}`);
  }
  return {
    run: confirmed.run,
    fencingToken: confirmed.run.fencingToken,
  };
}

function fallbackSelectionInput(policy: Record<string, unknown>) {
  return {
    task: "explore" as const,
    policy,
    catalog: ["alpha/model", "beta/model"],
    classification: classifyTicket({
      title: "REVIEW-FIX",
      body: "Ajuste simples de redação",
    }),
    modelTier: "economy" as const,
    explicitModelTier: false,
    attempted: [] as string[],
    now: new Date(),
  };
}

function fallbackContext(previousRunnerId: string) {
  return {
    cause: "runner-saturation" as const,
    previous: {
      runnerId: previousRunnerId,
      harness: "opencode",
      provider: "alpha",
      model: "model",
      effort: "low" as const,
      spec: "alpha/model#low",
    },
  };
}

async function activeRunState(
  store: FactoryStore,
  runId: string,
  context: TestStoreContext,
) {
  const run = await store.getRun(runId);
  const offers = await store.listOffers({ runId });
  const capacity = await store.listCapacityReservations({
    runId,
    state: "all",
    reconcile: false,
  });
  const shared = await store.listSharedResourceReservations({
    runId,
    state: "active",
    reconcile: false,
  });
  const rows = await context.query<{ count: number }>(
    "SELECT count(*)::int AS count FROM events WHERE run_id = $1::uuid AND type IN ('resource.released', 'capacity.released', 'offer.released')",
    [runId],
  );
  return { run, offers, capacity, shared, releaseEvents: rows[0]?.count ?? 0 };
}

describe("real PostgreSQL store review fixes", () => {
  test("claim reports a capacity block only after committing it", async () => {
    await withTestStore(async ({ store, query }) => {
      const project = await addProject(store);
      const runnerId = "capacity-runner";
      await addRunner(store, {
        id: runnerId,
        profile: "a-profile",
        host: "capacity-host",
      });
      const existing = await createRunWithSharedResources(store, {
        projectId: project.id,
        sharedResources: [],
      });
      await claimAndConfirm(store, runnerId);

      // The HTTP claim's preflight saw an active lease; simulate its
      // deadline passing before the claim transaction without real sleeps.
      const preflight = await store.reconcile({ trigger: "claim" });
      expect(preflight.blockedRuns).toEqual([]);
      expect(await query(
        `UPDATE capacity_reservations SET expires_at = now() - interval '1 second'
         WHERE run_id = $1 AND state = 'active' RETURNING run_id`,
        [existing.id],
      )).toEqual([{ run_id: existing.id }]);

      const notices: { id: string; status: string | null }[] = [];
      const onBlocked = async (id: string) => {
        const persisted = await store.getRun(id);
        notices.push({ id, status: persisted?.status ?? null });
      };
      expect(await store.claimNextRun(runnerId, {
        heartbeatTtlMs: HEARTBEAT_TTL_MS,
        onBlocked,
      })).toBeNull();
      expect((await store.getRun(existing.id))?.status).toBe("blocked");
      const later = await store.reconcile({ trigger: "claim" });
      expect(later.blockedRuns).toEqual([]);
      await store.claimNextRun(runnerId, {
        heartbeatTtlMs: HEARTBEAT_TTL_MS,
        onBlocked,
      });

      expect(notices).toEqual([{ id: existing.id, status: "blocked" }]);
    });
  });

  test(
    "runner-saturation transfer rolls back on host-scope validation conflict and keeps old authority",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const now = new Date();
        const project = await addProject(store);
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
          now: now.toISOString(),
        });
        await addRunner(store, {
          id: "runner-b",
          profile: "b-profile",
          host: "host-b",
          now: now.toISOString(),
        });
        const created = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: ["host:host-a/exclusive:1"],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(created.id);
        const before = await activeRunState(store, created.id, context);
        expect(before.run?.assignedRunner).toBe("runner-a");
        expect(before.run?.status).toBe("running");
        expect(before.shared).toHaveLength(1);
        expect(before.capacity.some((entry) => entry.state === "active")).toBe(
          true,
        );
        expect(
          before.offers.some((entry) => entry.state === "confirmed"),
        ).toBe(true);

        const outcome = await store.transferRunForRunnerSaturation({
          runId: created.id,
          fromRunnerId: "runner-a",
          fencingToken: confirmed.fencingToken,
          fallback: fallbackContext("runner-a"),
          selection: {
            ...fallbackSelectionInput(project.policy),
            now,
          },
          heartbeatTtlMs: HEARTBEAT_TTL_MS,
          offerTtlMs: 60_000,
          trigger: "permit",
          selectionAttempt: 0,
        });
        expect(outcome.status).toBe("conflict");
        if (outcome.status === "conflict") {
          expect(outcome.error).toContain("does not belong to runner host");
        }

        const after = await activeRunState(store, created.id, context);
        expect(after.run?.assignedRunner).toBe("runner-a");
        expect(after.run?.status).toBe("running");
        expect(after.run?.fencingToken).toBe(confirmed.fencingToken);
        expect(after.shared).toHaveLength(1);
        expect(after.shared[0]?.state).toBe("active");
        expect(after.capacity.some((entry) => entry.state === "active")).toBe(
          true,
        );
        expect(
          after.offers.some((entry) => entry.state === "confirmed"),
        ).toBe(true);
        expect(
          after.offers.some((entry) => entry.runnerId === "runner-b"),
        ).toBe(false);
        expect(after.releaseEvents).toBe(0);
        expect(
          (await store.getEvents(created.id)).some(
            (event) => event.type === "selection.decided",
          ),
        ).toBe(false);

        // With authority intact the Run can still be blocked cleanly.
        const blocked = await store.updateRunStatus(created.id, "blocked", {
          runnerId: "runner-a",
          fencingToken: confirmed.fencingToken,
          error: "fallback blocked after conflict",
          result: { reason: "fallback-blocked" },
        });
        expect(blocked?.status).toBe("blocked");
      });
    },
    20_000,
  );

  test(
    "runner-saturation transfer rolls back when an occupied shared resource conflicts",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const now = new Date();
        const project = await addProject(store);
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
          now: now.toISOString(),
        });
        await addRunner(store, {
          id: "runner-b",
          profile: "b-profile",
          host: "host-b",
          now: now.toISOString(),
        });
        const created = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: ["project:fixture-project/shared-a"],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(created.id);

        const otherRun = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        await context.query(
          `INSERT INTO shared_resource_reservations
             (id, resource_key, run_id, runner_id, scope, state, acquired_at, expires_at, version, ttl_ms, fencing_token)
           VALUES (gen_random_uuid(), 'project:fixture-project/occupied', $1::uuid,
                   'runner-c', 'project', 'active', now(),
                   now() + interval '5 minutes', 1, 300000, 1)`,
          [otherRun.id],
        );
        await context.query(
          `UPDATE runs
           SET requirements = jsonb_set(
             requirements,
             '{sharedResources}',
             '["project:fixture-project/shared-a","project:fixture-project/occupied"]'::jsonb
           )
           WHERE id = $1::uuid`,
          [created.id],
        );
        const before = await activeRunState(store, created.id, context);
        expect(before.shared).toHaveLength(1);
        expect(before.shared[0]?.resourceKey).toBe(
          "project:fixture-project/shared-a",
        );

        const outcome = await store.transferRunForRunnerSaturation({
          runId: created.id,
          fromRunnerId: "runner-a",
          fencingToken: confirmed.fencingToken,
          fallback: fallbackContext("runner-a"),
          selection: {
            ...fallbackSelectionInput(project.policy),
            now,
          },
          heartbeatTtlMs: HEARTBEAT_TTL_MS,
          offerTtlMs: 60_000,
          trigger: "permit",
          selectionAttempt: 0,
        });
        expect(outcome.status).toBe("conflict");
        if (outcome.status === "conflict") {
          expect(outcome.error).toContain("occupied");
        }

        const after = await activeRunState(store, created.id, context);
        expect(after.run?.assignedRunner).toBe("runner-a");
        expect(after.run?.status).toBe("running");
        expect(after.shared).toHaveLength(1);
        expect(after.shared[0]?.resourceKey).toBe(
          "project:fixture-project/shared-a",
        );
        expect(after.shared[0]?.state).toBe("active");
        expect(after.capacity.some((entry) => entry.state === "active")).toBe(
          true,
        );
        expect(
          after.offers.some((entry) => entry.state === "confirmed"),
        ).toBe(true);
        expect(after.releaseEvents).toBe(0);
      });
    },
    20_000,
  );

  test(
    "runner-saturation transfer persists selection.decided atomically with the new offer",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const now = new Date();
        const project = await addProject(store);
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
          now: now.toISOString(),
        });
        await addRunner(store, {
          id: "runner-b",
          profile: "b-profile",
          host: "host-b",
          now: now.toISOString(),
        });
        const created = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(created.id);

        const outcome = await store.transferRunForRunnerSaturation({
          runId: created.id,
          fromRunnerId: "runner-a",
          fencingToken: confirmed.fencingToken,
          fallback: fallbackContext("runner-a"),
          selection: {
            ...fallbackSelectionInput(project.policy),
            now,
          },
          heartbeatTtlMs: HEARTBEAT_TTL_MS,
          offerTtlMs: 60_000,
          trigger: "permit",
          selectionAttempt: 0,
        });
        expect(outcome.status).toBe("transferred");
        if (outcome.status !== "transferred") return;
        expect(outcome.run.assignedRunner).toBe("runner-b");
        expect(outcome.toFencingToken).toBe(confirmed.fencingToken + 1);
        expect(outcome.offer.runnerId).toBe("runner-b");
        expect(outcome.offer.state).toBe("offered");
        const events = await store.getEvents(created.id);
        const selectionEvents = events.filter(
          (event) => event.type === "selection.decided",
        );
        expect(selectionEvents).toHaveLength(1);
        expect(selectionEvents[0]?.data).toMatchObject({
          runId: created.id,
          outcome: "selected",
          fallback: { cause: "runner-saturation", outcome: "selected" },
          choice: { runnerId: "runner-b", spec: "alpha/model#low" },
        });
      });
    },
    20_000,
  );

  test(
    "terminal transitions persist budget/fallback block classification without verification regression",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const project = await addProject(store, {
          id: "classification-project",
          policy: {
            autonomy: 0,
            allowedModels: ["alpha/model#low"],
            allowedRunnerProfiles: ["a-profile"],
            maxConcurrentRuns: 4,
            maxAttempts: 2,
            maxAttemptCostUsd: 0.5,
          },
        });
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
        });
        const budgetRun = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmedBudget = await claimAndConfirm(store, "runner-a");
        expect(confirmedBudget.run.id).toBe(budgetRun.id);
        const blockedBudget = await store.updateRunStatus(
          budgetRun.id,
          "blocked",
          {
            runnerId: "runner-a",
            fencingToken: confirmedBudget.fencingToken,
            error: "budget exhausted",
            result: {
              reason: "budget-exhausted",
              budget: { reason: "budget-exhausted", remainingUsd: 0 },
            },
          },
        );
        expect(blockedBudget?.status).toBe("blocked");
        const budgetFailure = blockedBudget?.result?.failure as Record<
          string,
          unknown
        >;
        expect(budgetFailure).toMatchObject({
          category: "quota",
          cause: "quota",
          functionalRegression: false,
          retryable: true,
          fallbackTaxonomy: { cause: "quota-exhausted" },
        });
        expect(
          Array.isArray(budgetFailure.evidence) &&
            budgetFailure.evidence.some(
              (entry: { source?: string }) => entry.source === "verification",
            ),
        ).toBe(false);
        const budgetEvents = await store.getEvents(budgetRun.id);
        expect(
          budgetEvents.some(
            (event) =>
              event.type === "run.failure-classified" &&
              (event.data as Record<string, unknown>).category === "quota",
          ),
        ).toBe(true);

        const fallbackRun = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmedFallback = await claimAndConfirm(store, "runner-a");
        expect(confirmedFallback.run.id).toBe(fallbackRun.id);
        const blockedFallback = await store.updateRunStatus(
          fallbackRun.id,
          "blocked",
          {
            runnerId: "runner-a",
            fencingToken: confirmedFallback.fencingToken,
            error: "fallback blocked for runner-saturation",
            result: {
              reason: "fallback-blocked",
              fallback: { cause: "runner-saturation" },
            },
          },
        );
        const fallbackFailure = blockedFallback?.result?.failure as Record<
          string,
          unknown
        >;
        expect(fallbackFailure).toMatchObject({
          category: "environment",
          cause: "runner-saturated",
          functionalRegression: false,
          fallbackTaxonomy: { cause: "runner-saturation" },
        });
        expect(
          Array.isArray(fallbackFailure.evidence) &&
            fallbackFailure.evidence.some(
              (entry: { source?: string }) => entry.source === "verification",
            ),
        ).toBe(false);
      });
    },
    20_000,
  );

  test(
    "latest history windows keep the newest rows for usage, budget and quota reservations",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const project = await addProject(store, {
          id: "history-project",
          policy: {
            autonomy: 0,
            allowedModels: ["alpha/model#low"],
            allowedRunnerProfiles: ["a-profile"],
            maxConcurrentRuns: 4,
            maxAttempts: 1,
          },
        });
        const run = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        await context.query(
          `INSERT INTO attempt_usage
             (id, run_id, project_id, mission_id, task, attempt, runner_id,
              harness, provider, model, effort, spec, input_tokens,
              output_tokens, reasoning_tokens, cache_read_tokens,
              cache_write_tokens, total_tokens, cost_usd, duration_ms,
              outcome, failure_cause, reported_at)
           SELECT gen_random_uuid(), $1::uuid, 'history-project', NULL, 'explore',
                  g, 'runner-a', 'opencode', 'alpha', 'model', 'low',
                  'alpha/model#low', 1, 0, 0, 0, 0, 1, g / 1000.0, 10,
                  'succeeded', NULL,
                  timestamptz '2026-01-01T00:00:00Z' + (g || ' minutes')::interval
           FROM generate_series(1, 205) g`,
          [run.id],
        );
        const latestUsage = await store.listAttemptUsage({
          projectId: project.id,
          task: "explore",
          limit: 5,
          latest: true,
        });
        expect(latestUsage.map((record) => record.attempt)).toEqual([
          201, 202, 203, 204, 205,
        ]);
        expect(latestUsage.map((record) => record.costUsd)).toEqual([
          0.201, 0.202, 0.203, 0.204, 0.205,
        ]);
        const estimate = recalibrateUsageEstimate({
          projectId: project.id,
          task: "explore",
          spec: "alpha/model#low",
          history: latestUsage,
        });
        expect(estimate.sampleCount).toBe(5);
        expect(estimate.costUsd).toBe(0.203);
        expect(estimate.history[0]?.attempt).toBe(205);

        const cappedUsage = await store.listAttemptUsage({
          projectId: project.id,
          task: "explore",
          limit: 200,
          latest: true,
        });
        expect(cappedUsage).toHaveLength(200);
        expect(cappedUsage[0]?.attempt).toBe(6);
        expect(cappedUsage.at(-1)?.attempt).toBe(205);

        await context.query(
          `INSERT INTO budget_reservations
             (id, run_id, project_id, mission_id, attempt, runner_id, spec, amount_usd, created_at)
           SELECT gen_random_uuid(), $1::uuid, 'history-project', NULL, g,
                  'runner-a', 'alpha/model#low', g / 1000.0,
                  timestamptz '2026-01-01T00:00:00Z' + (g || ' minutes')::interval
           FROM generate_series(1, 205) g`,
          [run.id],
        );
        await context.query(
          `INSERT INTO budget_debits
             (reservation_id, scope, scope_id, amount_usd, remaining_before_usd, remaining_after_usd)
           SELECT id, 'project', 'history-project', amount_usd, 10, 10 - amount_usd
           FROM budget_reservations
           WHERE project_id = 'history-project'`,
        );
        const latestReservations = await store.listBudgetReservations({
          scope: "project",
          scopeId: project.id,
          limit: 5,
          latest: true,
        });
        expect(latestReservations.map((entry) => entry.attempt)).toEqual([
          201, 202, 203, 204, 205,
        ]);

        await context.query(
          `INSERT INTO quota_reservations
             (id, run_id, project_id, mission_id, attempt, runner_id, spec, units, created_at)
           SELECT gen_random_uuid(), $1::uuid, 'history-project', NULL, g,
                  'runner-a', 'alpha/model#low', 1,
                  timestamptz '2026-01-01T00:00:00Z' + (g || ' minutes')::interval
           FROM generate_series(1, 205) g`,
          [run.id],
        );
        const latestQuota = await store.listQuotaReservations({
          runId: run.id,
          limit: 5,
          latest: true,
        });
        expect(latestQuota.map((entry) => entry.attempt)).toEqual([
          201, 202, 203, 204, 205,
        ]);
      });
    },
    20_000,
  );

  test(
    "usage and selection APIs require the current fencing token and reject stale writes",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const project = await addProject(store, {
          id: "fencing-project",
          policy: {
            autonomy: 0,
            allowedModels: ["alpha/model#low"],
            allowedRunnerProfiles: ["a-profile"],
            maxConcurrentRuns: 2,
            maxAttempts: 2,
          },
        });
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
        });
        const run = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(run.id);
        const reservation = await store.reserveAttempt(
          run.id,
          "runner-a",
          [],
          "alpha/model#low",
          project.policy,
          confirmed.fencingToken,
          {},
        );
        expect(reservation.status).toBe("reserved");

        const staleUsage = await store.recordAttemptUsage({
          runId: run.id,
          runnerId: "runner-a",
          fencingToken: confirmed.fencingToken + 1,
          report: {
            version: 1,
            attempt: 1,
            spec: "alpha/model#low",
            harness: "opencode",
            provider: "alpha",
            model: "model",
            effort: "low",
            tokens: {
              input: 1,
              output: 0,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 1,
            },
            costUsd: 0.01,
            durationMs: 10,
            outcome: "succeeded",
            failureCause: null,
            reportedAt: new Date().toISOString(),
          },
        });
        expect(staleUsage).toEqual({ status: "rejected", reason: "inactive" });
        expect(await store.listAttemptUsage({ runId: run.id })).toHaveLength(0);
        const missingUsage = await store.recordAttemptUsage({
          runId: run.id,
          runnerId: "runner-a",
          fencingToken: undefined as never,
          report: {
            version: 1,
            attempt: 1,
            spec: "alpha/model#low",
            harness: "opencode",
            provider: "alpha",
            model: "model",
            effort: "low",
            tokens: {
              input: 1,
              output: 0,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 1,
            },
            costUsd: 0.01,
            durationMs: 10,
            outcome: "succeeded",
            failureCause: null,
            reportedAt: new Date().toISOString(),
          },
        });
        expect(missingUsage).toEqual({ status: "rejected", reason: "inactive" });
        expect(
          await store.updateRunSelection(
            run.id,
            { selectedRunnerId: "runner-a" },
            {
              runnerId: "runner-a",
              fencingToken: confirmed.fencingToken + 1,
            },
          ),
        ).toBeNull();
        expect(
          await store.updateRunSelection(
            run.id,
            { selectedRunnerId: "runner-a" },
            { runnerId: "runner-b", fencingToken: confirmed.fencingToken },
          ),
        ).toBeNull();
        const updated = await store.updateRunSelection(
          run.id,
          { selectedRunnerId: "runner-a", marker: "fenced" },
          { runnerId: "runner-a", fencingToken: confirmed.fencingToken },
        );
        expect(updated?.selection).toMatchObject({ marker: "fenced" });
        expect(
          await store.updateRunSelection(run.id, {}, {
            runnerId: "runner-a",
          } as never),
        ).toBeNull();
      });
    },
    20_000,
  );

  test(
    "records timeout/crash usage with null cost and reconciles the reservation as no-usage",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const project = await addProject(store, {
          id: "no-cost-project",
          policy: {
            autonomy: 0,
            allowedModels: ["alpha/model#low"],
            allowedRunnerProfiles: ["a-profile"],
            maxConcurrentRuns: 2,
            maxAttempts: 2,
            maxAttemptCostUsd: 0.5,
          },
        });
        await store.upsertBudget({
          scope: "project",
          scopeId: project.id,
          limitUsd: 0.5,
        });
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
        });
        const run = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(run.id);
        const reservation = await store.reserveAttempt(
          run.id,
          "runner-a",
          [],
          "alpha/model#low",
          project.policy,
          confirmed.fencingToken,
          {},
        );
        expect(reservation.status).toBe("reserved");
        const outcome = await store.recordAttemptUsage({
          runId: run.id,
          runnerId: "runner-a",
          fencingToken: confirmed.fencingToken,
          report: {
            version: 1,
            attempt: 1,
            spec: "alpha/model#low",
            harness: "opencode",
            provider: "alpha",
            model: "model",
            effort: "low",
            tokens: {
              input: 120,
              output: 30,
              reasoning: 0,
              cacheRead: 0,
              cacheWrite: 0,
              total: 150,
            },
            costUsd: null,
            durationMs: 800,
            outcome: "failed",
            failureCause: "harness-failure",
            reportedAt: new Date().toISOString(),
          },
        });
        expect(outcome.status).toBe("recorded");
        if (outcome.status !== "recorded") return;
        expect(outcome.usage).toMatchObject({
          attempt: 1,
          costUsd: null,
          durationMs: 800,
          outcome: "failed",
          failureCause: "harness-failure",
          tokens: { total: 150 },
        });
        expect(outcome.budgetReservation).toMatchObject({
          reconciliationStatus: "no-usage",
          actualCostUsd: null,
          settledUsd: null,
          amountUsd: 0.5,
        });
        expect(outcome.reconciliation).toMatchObject({
          reconciled: false,
          reason: "no-usage",
          actualCostUsd: null,
        });
        const budget = await store.getBudget("project", project.id);
        expect(budget?.reservedUsd).toBe(0.5);
        const events = await store.getEvents(run.id);
        expect(
          events.some(
            (event) =>
              event.type === "usage.recorded" &&
              (event.data as Record<string, unknown>).costUsd === null,
          ),
        ).toBe(true);
        expect(
          events.some(
            (event) =>
              event.type === "budget.reconciled" &&
              (event.data as Record<string, unknown>).reason === "no-usage" &&
              (event.data as Record<string, unknown>).actualCostUsd === null,
          ),
        ).toBe(true);
      });
    },
    20_000,
  );

  test(
    "reserveAttempt rechecks project policy under a concurrent update and never reserves under stale policy",
    async () => {
      await withTestStore(async (context) => {
        const { store } = context;
        const project = await addProject(store, {
          id: "policy-project",
          policy: {
            autonomy: 0,
            allowedModels: ["alpha/model#low"],
            allowedRunnerProfiles: ["a-profile"],
            maxConcurrentRuns: 2,
            maxAttempts: 3,
            maxAttemptCostUsd: 0.5,
          },
        });
        await store.upsertBudget({
          scope: "project",
          scopeId: project.id,
          limitUsd: 1,
        });
        await addRunner(store, {
          id: "runner-a",
          profile: "a-profile",
          host: "host-a",
        });
        const created = await createRunWithSharedResources(store, {
          projectId: project.id,
          sharedResources: [],
        });
        const confirmed = await claimAndConfirm(store, "runner-a");
        expect(confirmed.run.id).toBe(created.id);
        const oldPolicy = (await store.getProject(project.id))!.policy;
        const nextPolicy = {
          ...oldPolicy,
          allowedModels: ["beta/model#low"],
          forbiddenProviders: ["alpha"],
        };

        const updater = new Client({
          connectionString: context.connectionString,
        });
        await updater.connect();
        try {
          await updater.query("BEGIN");
          await updater.query(
            "UPDATE projects SET policy = $2::jsonb WHERE id = $1",
            [project.id, JSON.stringify(nextPolicy)],
          );
          const reservationPromise = store.reserveAttempt(
            created.id,
            "runner-a",
            [],
            "alpha/model#low",
            oldPolicy,
            confirmed.fencingToken,
            {},
          );
          await Bun.sleep(150);
          await updater.query("COMMIT");
          const outcome = await reservationPromise;
          expect(outcome.status).toBe("rejected");
          if (outcome.status === "rejected") {
            expect(outcome.reason).toBe("inactive");
          }
        } finally {
          await updater.end().catch(() => {});
        }

        const run = await store.getRun(created.id);
        expect(run?.attempts).toEqual([]);
        expect(
          (await store.getEvents(created.id)).some(
            (event) => event.type === "model.attempt",
          ),
        ).toBe(false);
        const budget = await store.getBudget("project", project.id);
        expect(budget?.reservedUsd).toBe(0);
        expect(
          await store.listBudgetReservations({ projectId: project.id }),
        ).toHaveLength(0);
      });
    },
    20_000,
  );
});
