import {
  FALLBACK_TAXONOMY,
  type FallbackCause,
  isPlainObject,
  isTerminalRunStatus,
  redactSensitiveText,
  type SelectionDecision,
  type SelectionFallbackPrevious,
  WRITE_TASKS,
} from "@software-factory/core";
import type { GitHubClientAdapter } from "@software-factory/github";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { publishBlockedComment } from "./blocked";
import type { BudgetBlockPlan } from "./budgets";
import { packageTerminalContext } from "./context";
import { publishDecompositionRun } from "./decomposition";
import { followDispatch } from "./dispatcher";
import type { MaintenanceBlockPlan } from "./maintenance";
import type { OrchestratorContext } from "./orchestrator-context";
import type { QuotaBlockPlan } from "./quotas";
import { publishReviewVerdict } from "./review-publication";
import { followRun } from "./qa";
import { ensureReviewScheduled } from "./reviews";
import { ensureValidationForReviewRun } from "./validations";

export async function publishBlockedAfterTransition(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  run: RunRecord,
): Promise<void> {
  await packageTerminalContext(store, run.id, { env });
  await publishBlockedComment(store, adapter, run, env);
}

export async function publishBlockedRuns(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  runIds: readonly string[],
): Promise<void> {
  for (const runId of new Set(runIds)) {
    const run = await store.getRun(runId);
    if (!run) continue;
    try {
      await publishBlockedAfterTransition(store, adapter, env, run);
    } catch {
      // A blocked comment/bookkeeping failure must not stop the caller.
    }
  }
}

export async function publishTerminalSideEffects(
  ctx: OrchestratorContext,
  updated: RunRecord | null,
) {
  const { env, decisionObservationRuntime, store, githubAdapter } = ctx;
  if (!updated) return;
  const token = env.FACTORY_GITHUB_TOKEN;
  if (isTerminalRunStatus(updated.status)) {
    try {
      await decisionObservationRuntime.refresh(updated);
    } catch {
      // Observation audit must never interrupt Run finalization.
    }
  }
  if (isTerminalRunStatus(updated.status))
    try {
      await followRun(store, updated);
    } catch (error) {
      // The next look at the assessments tries again.
      console.error(
        `[orchestrator] qa could not follow ${updated.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  if (isTerminalRunStatus(updated.status))
    try {
      await followDispatch(ctx, updated);
    } catch (error) {
      // The next look at the conversation tries again.
      console.error(
        `[orchestrator] the dispatcher could not follow ${updated.id}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  if (updated.status === "succeeded" && updated.task === "decompose")
    await publishDecompositionRun(store, githubAdapter, token, updated);
  if (updated.status === "succeeded" && WRITE_TASKS.includes(updated.task)) {
    try {
      await ensureReviewScheduled(store, updated.id, env);
    } catch {
      // Review scheduling is retried idempotently on read/reconcile.
    }
  }
  if (
    updated.task === "automated-review" &&
    (updated.status === "succeeded" || updated.status === "blocked")
  ) {
    try {
      await publishReviewVerdict({
        store,
        adapter: githubAdapter,
        reviewRun: updated,
        env,
      });
    } catch {
      // Review verdict publication is retried idempotently on read.
    }
  }
  if (updated.task === "automated-review" && updated.status === "succeeded") {
    try {
      await ensureValidationForReviewRun(store, updated.id, env);
    } catch {
      // Validation scheduling is retried idempotently on read.
    }
  }
  if (updated.status === "blocked")
    await publishBlockedComment(store, githubAdapter, updated, env);
}

async function finalizeBlockedRun(
  ctx: OrchestratorContext,
  blocked: RunRecord,
): Promise<void> {
  const { store, env, githubAdapter, decisionObservationRuntime } = ctx;
  try {
    await packageTerminalContext(store, blocked.id, { env });
  } catch {
    // Blocking must not fail because terminal context packaging failed.
  }
  try {
    await publishBlockedComment(store, githubAdapter, blocked, env);
  } catch {
    // Blocked comment publication is best effort.
  }
  try {
    await decisionObservationRuntime.refresh(blocked);
  } catch {
    // Observation audit is best effort.
  }
}

export async function blockRunForBudget(
  ctx: OrchestratorContext,
  input: {
    run: RunRecord;
    plan: BudgetBlockPlan;
    runnerId: string;
    fencingToken: number;
    recordCheck?: boolean;
  },
): Promise<RunRecord | null> {
  const { evaluationKnownSecrets, store } = ctx;
  const error = redactSensitiveText(input.plan.error, evaluationKnownSecrets);
  if (input.recordCheck) {
    await store.addEvent(
      input.run.id,
      "budget.checked",
      {
        runId: input.run.id,
        projectId: input.run.projectId,
        ...(input.run.missionId ? { missionId: input.run.missionId } : {}),
        amountUsd: input.plan.detail.amountUsd,
        remainingUsd: input.plan.detail.remainingUsd,
        outcome:
          input.plan.reason === "budget-exhausted"
            ? "exhausted"
            : "insufficient",
        scopes: input.plan.detail.scopes,
        ...(input.plan.detail.estimate
          ? { estimate: input.plan.detail.estimate }
          : {}),
        message: error,
      },
      `budget:checked:${input.run.id}:${input.run.fencingToken}:${input.plan.reason}`,
    );
  }
  const preexisting = isPlainObject(input.run.result) ? input.run.result : {};
  const blocked = await store.updateRunStatus(input.run.id, "blocked", {
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    error,
    result: {
      ...preexisting,
      reason: input.plan.reason,
      budget: input.plan.detail,
    },
  });
  const target = blocked ?? (await store.getRun(input.run.id));
  if (!target || target.status !== "blocked") return null;
  await store.addEvent(
    target.id,
    "budget.blocked",
    {
      runId: target.id,
      projectId: target.projectId,
      ...(target.missionId ? { missionId: target.missionId } : {}),
      reason: input.plan.reason,
      error,
      amountUsd: input.plan.detail.amountUsd,
      remainingUsd: input.plan.detail.remainingUsd,
      scopes: input.plan.detail.scopes,
      ...(input.plan.detail.estimate
        ? { estimate: input.plan.detail.estimate }
        : {}),
    },
    `budget:blocked:${target.id}:${input.plan.reason}`,
  );
  if (blocked) await finalizeBlockedRun(ctx, blocked);
  return target;
}

export async function blockRunForMaintenance(
  ctx: OrchestratorContext,
  input: {
    run: RunRecord;
    plan: MaintenanceBlockPlan;
    runnerId: string;
    fencingToken: number;
    recordCheck?: boolean;
  },
): Promise<RunRecord | null> {
  const {
    evaluationKnownSecrets,
    store,
    env,
    githubAdapter,
    decisionObservationRuntime,
  } = ctx;
  const error = redactSensitiveText(input.plan.error, evaluationKnownSecrets);
  if (input.recordCheck) {
    await store.addEvent(
      input.run.id,
      "maintenance.checked",
      {
        runId: input.run.id,
        projectId: input.run.projectId,
        task: input.run.task,
        outcome: "blocked",
        reason: input.plan.reason,
        error,
        budget: input.plan.detail.budget,
        capacity: input.plan.detail.capacity,
      },
      `maintenance:checked:${input.run.id}:${input.run.fencingToken}:${input.plan.reason}`,
    );
  }
  const preexisting = isPlainObject(input.run.result) ? input.run.result : {};
  const blocked = await store.updateRunStatus(input.run.id, "blocked", {
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    error,
    result: {
      ...preexisting,
      reason: input.plan.reason,
      maintenance: {
        ...input.plan.detail,
        error,
        message: error,
      },
    },
  });
  const target = blocked ?? (await store.getRun(input.run.id));
  if (!target || target.status !== "blocked") return null;
  await store.addEvent(
    target.id,
    "maintenance.blocked",
    {
      runId: target.id,
      projectId: target.projectId,
      task: target.task,
      reason: input.plan.reason,
      error,
      budget: input.plan.detail.budget,
      capacity: input.plan.detail.capacity,
    },
    `maintenance:blocked:${target.id}:${input.plan.reason}`,
  );
  if (blocked) {
    try {
      await packageTerminalContext(store, blocked.id, { env });
    } catch {
      // Maintenance blocking must not fail because context packaging failed.
    }
    try {
      await publishBlockedComment(store, githubAdapter, blocked, env);
    } catch {
      // Blocked comment publication is best effort.
    }
    try {
      await decisionObservationRuntime.refresh(blocked);
    } catch {
      // Observation audit is best effort.
    }
  }
  return target;
}

export async function blockRunForQuota(
  ctx: OrchestratorContext,
  input: {
    run: RunRecord;
    plan: QuotaBlockPlan;
    runnerId: string;
    fencingToken: number;
    recordCheck?: boolean;
  },
): Promise<RunRecord | null> {
  const { evaluationKnownSecrets, store } = ctx;
  const error = redactSensitiveText(input.plan.error, evaluationKnownSecrets);
  if (input.recordCheck) {
    await store.addEvent(
      input.run.id,
      "quota.checked",
      {
        runId: input.run.id,
        projectId: input.run.projectId,
        ...(input.run.missionId ? { missionId: input.run.missionId } : {}),
        outcome: "exhausted",
        reason: "quota-exhausted",
        error,
        entries: input.plan.detail.entries,
        ...(input.plan.detail.exhaustedSpecs
          ? { exhaustedSpecs: input.plan.detail.exhaustedSpecs }
          : {}),
      },
      `quota:checked:${input.run.id}:${input.run.fencingToken}:quota-exhausted`,
    );
  }
  const preexisting = isPlainObject(input.run.result) ? input.run.result : {};
  const blocked = await store.updateRunStatus(input.run.id, "blocked", {
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    error,
    result: {
      ...preexisting,
      reason: "quota-exhausted",
      quota: input.plan.detail,
    },
  });
  const target = blocked ?? (await store.getRun(input.run.id));
  if (!target || target.status !== "blocked") return null;
  await store.addEvent(
    target.id,
    "quota.blocked",
    {
      runId: target.id,
      projectId: target.projectId,
      ...(target.missionId ? { missionId: target.missionId } : {}),
      reason: "quota-exhausted",
      error,
      entries: input.plan.detail.entries,
      ...(input.plan.detail.exhaustedSpecs
        ? { exhaustedSpecs: input.plan.detail.exhaustedSpecs }
        : {}),
    },
    `quota:blocked:${target.id}:quota-exhausted`,
  );
  if (blocked) await finalizeBlockedRun(ctx, blocked);
  return target;
}

export async function blockRunForFallback(
  ctx: OrchestratorContext,
  input: {
    run: RunRecord;
    decision: SelectionDecision;
    cause: FallbackCause;
    previous: SelectionFallbackPrevious;
    runnerId: string;
    fencingToken: number;
  },
): Promise<{ run: RunRecord; reason: string; error: string } | null> {
  const { env, store } = ctx;
  const summary = input.decision.fallback;
  const reason =
    input.cause === "invalid-authorization"
      ? "invalid-authorization"
      : "fallback-blocked";
  const reasons = input.decision.reasons
    .slice(0, 16)
    .map((reason) => reason.slice(0, 512));
  const error = redactSensitiveText(
    `fallback blocked for ${input.cause}: ${reasons.join("; ") || "no eligible alternative"}`,
    [env.FACTORY_GITHUB_TOKEN],
  ).slice(0, 2048);
  const preexisting = isPlainObject(input.run.result) ? input.run.result : {};
  const alternatives = input.decision.alternatives
    .slice(0, 32)
    .map((entry) => ({
      runnerId: entry.runnerId,
      harness: entry.harness,
      provider: entry.provider,
      model: entry.model,
      effort: entry.effort,
      spec: entry.spec,
      tier: entry.tier,
      rank: entry.rank,
      selected: entry.selected,
    }));
  const rejected = input.decision.rejected.slice(0, 32).map((entry) => ({
    source: entry.source,
    runnerId: entry.runnerId,
    harness: entry.harness,
    provider: entry.provider,
    model: entry.model,
    effort: entry.effort,
    spec: entry.spec,
    reasons: entry.reasons.slice(0, 16).map((reason) => reason.slice(0, 512)),
  }));
  const fallback = {
    ...(summary
      ? {
          taxonomyVersion: summary.taxonomyVersion,
          cause: summary.cause,
          fallbackAllowed: summary.fallbackAllowed,
          allowedDimensions: [...summary.allowedDimensions],
          restrictions: [...summary.restrictions],
          previous: { ...summary.previous },
          changedDimensions: [...summary.changedDimensions],
          outcome: summary.outcome,
          blockedReason: summary.blockedReason,
        }
      : {
          taxonomyVersion: FALLBACK_TAXONOMY.version,
          cause: input.cause,
          fallbackAllowed: false,
          allowedDimensions: [],
          restrictions: [],
          previous: { ...input.previous },
          changedDimensions: [],
          outcome: "blocked",
          blockedReason: "no-eligible-alternative",
        }),
    reasons: [...reasons],
    alternatives,
    rejected,
  };
  const blocked = await store.updateRunStatus(input.run.id, "blocked", {
    runnerId: input.runnerId,
    fencingToken: input.fencingToken,
    error,
    result: {
      ...preexisting,
      reason,
      fallback,
    },
  });
  const target = blocked ?? (await store.getRun(input.run.id));
  if (!target || target.status !== "blocked") return null;
  await store.addEvent(
    target.id,
    "fallback.blocked",
    {
      runId: target.id,
      projectId: target.projectId,
      ...(target.missionId ? { missionId: target.missionId } : {}),
      reason,
      cause: input.cause,
      taxonomyVersion: fallback.taxonomyVersion,
      fallbackAllowed: fallback.fallbackAllowed,
      allowedDimensions: fallback.allowedDimensions,
      restrictions: fallback.restrictions,
      previous: fallback.previous,
      changedDimensions: [],
      outcome: "blocked",
      blockedReason: fallback.blockedReason,
      error,
      reasons,
      selection: {
        choice: null,
        alternatives,
        rejected,
        summary: input.decision.summary,
      },
    },
    `fallback:blocked:${target.id}:${input.cause}:${reason}`,
  );
  if (blocked) await finalizeBlockedRun(ctx, blocked);
  return { run: target, reason, error };
}
