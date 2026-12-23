import type {
  CapacityReservation,
  CapacityReservationStateFilter,
  ReservationStateFilter,
  SharedResourceReservation,
} from "@software-factory/core";
import type { GitHubClientAdapter } from "@software-factory/github";
import type { FactoryStore } from "@software-factory/store";
import { reconcileIntegrationWorkspaces } from "./integration";
import type { OrchestratorContext } from "./orchestrator-context";
import { publishBlockedRuns } from "./run-blocks";
import { ensureProjectIntegrationValidations } from "./validations";

async function storeReconcile(
  store: FactoryStore,
  trigger = "reconcile",
  options: { heartbeatTtlMs?: number; offerTtlMs?: number } = {},
): Promise<{ blockedRuns?: string[]; offerBlockedRuns?: string[] } | null> {
  const candidate = store as FactoryStore & {
    reconcile?: (options?: {
      trigger?: string;
      heartbeatTtlMs?: number;
      offerTtlMs?: number;
    }) => Promise<{
      blockedRuns?: string[];
      offerBlockedRuns?: string[];
    } | null>;
    reconcileSharedResources?: (options?: { trigger?: string }) => Promise<{
      blockedRuns?: string[];
      offerBlockedRuns?: string[];
    } | null>;
  };
  if (typeof candidate.reconcile === "function")
    return (
      (await candidate.reconcile({
        trigger,
        heartbeatTtlMs: options.heartbeatTtlMs,
        offerTtlMs: options.offerTtlMs,
      })) ?? null
    );
  if (typeof candidate.reconcileSharedResources === "function")
    return (await candidate.reconcileSharedResources({ trigger })) ?? null;
  return null;
}

export async function reconcileSharedResourcesWithBlockedComments(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  trigger = "reconcile",
  options: { heartbeatTtlMs?: number; offerTtlMs?: number } = {},
): Promise<{ blockedRuns?: string[]; offerBlockedRuns?: string[] } | null> {
  const summary = await storeReconcile(store, trigger, options);
  await publishBlockedRuns(store, adapter, env, [
    ...(summary?.blockedRuns ?? []),
    ...(summary?.offerBlockedRuns ?? []),
  ]);
  return summary;
}

export async function listReservations(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  options: { state: ReservationStateFilter; runId?: string; limit?: number },
): Promise<SharedResourceReservation[]> {
  if (typeof store.listSharedResourceReservations !== "function") return [];
  const blockedRunIds: string[] = [];
  const reservations = await store.listSharedResourceReservations({
    ...options,
    blockedRunIds,
  });
  await publishBlockedRuns(store, adapter, env, blockedRunIds);
  return reservations;
}

export async function listCapacityReservations(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  env: Record<string, string | undefined>,
  options: {
    state?: CapacityReservationStateFilter;
    runnerId?: string;
    runId?: string;
  },
): Promise<CapacityReservation[]> {
  const blockedRunIds: string[] = [];
  const reservations = await store.listCapacityReservations({
    ...options,
    blockedRunIds,
  });
  await publishBlockedRuns(store, adapter, env, blockedRunIds);
  return reservations;
}

type BaseObservationOutcome = { ok: boolean; error?: string };

async function monitorProjectBases(
  ctx: OrchestratorContext,
  monitorOptions?: {
    projectId?: string;
    force?: boolean;
  },
): Promise<Map<string, BaseObservationOutcome>> {
  const { store, baseCacheMs, baseAttempts, observeBase, env } = ctx;
  const outcomes = new Map<string, BaseObservationOutcome>();
  if (typeof store.observeProjectBase !== "function") {
    if (monitorOptions?.force) {
      const projectId = monitorOptions.projectId ?? "*";
      outcomes.set(projectId, {
        ok: false,
        error: "project base observation unavailable",
      });
    }
    return outcomes;
  }
  let projects: Array<Awaited<ReturnType<FactoryStore["getProject"]>>> = [];
  if (monitorOptions?.projectId) {
    if (typeof store.getProject !== "function") {
      if (monitorOptions.force)
        outcomes.set(monitorOptions.projectId, {
          ok: false,
          error: "project base observation unavailable",
        });
      return outcomes;
    }
    const project = await store.getProject(monitorOptions.projectId);
    if (project) projects = [project];
    else if (monitorOptions.force)
      outcomes.set(monitorOptions.projectId, {
        ok: false,
        error: "project not found",
      });
  } else {
    if (typeof store.listProjects !== "function") {
      if (monitorOptions?.force)
        outcomes.set("*", {
          ok: false,
          error: "project base observation unavailable",
        });
      return outcomes;
    }
    projects = await store.listProjects();
  }
  for (const project of projects) {
    if (!project) continue;
    const now = Date.now();
    if (
      monitorOptions?.force !== true &&
      baseCacheMs > 0 &&
      now - (baseAttempts.get(project.id) ?? 0) < baseCacheMs
    ) {
      outcomes.set(project.id, { ok: true });
      continue;
    }
    baseAttempts.set(project.id, now);
    try {
      const observed = await observeBase(project);
      if (!observed) {
        outcomes.set(project.id, {
          ok: false,
          error: "project base unavailable",
        });
        continue;
      }
      const saved = await store.observeProjectBase({
        projectId: project.id,
        ref: observed.ref,
        commit: observed.commit,
        previousCommit: project.baseSnapshot?.commit ?? null,
      });
      outcomes.set(
        project.id,
        saved ? { ok: true } : { ok: false, error: "project base unavailable" },
      );
      if (saved?.changed) {
        try {
          await ensureProjectIntegrationValidations(store, project.id, {
            env,
            trigger: "base-advanced",
          });
        } catch {
          // Validation scheduling is retried idempotently on later reads.
        }
      }
    } catch {
      outcomes.set(project.id, {
        ok: false,
        error: "project base unavailable",
      });
    }
  }
  return outcomes;
}

export async function runReconcile(
  ctx: OrchestratorContext,
  trigger: string,
  reconcileOptions?: { forceBase?: boolean; projectId?: string },
) {
  const { store, githubAdapter, env, heartbeatTtlMs, offerTtlMs } = ctx;
  try {
    await reconcileIntegrationWorkspaces(store);
  } catch {
    // Workspace cleanup reconciliation is retried on later cycles.
  }
  const baseObservations = await monitorProjectBases(ctx, {
    force: reconcileOptions?.forceBase === true,
    projectId: reconcileOptions?.projectId,
  });
  const summary = await reconcileSharedResourcesWithBlockedComments(
    store,
    githubAdapter,
    env,
    trigger,
    { heartbeatTtlMs, offerTtlMs },
  );
  return { summary, baseObservations };
}

export function reconcileWithBlockedComments(
  ctx: OrchestratorContext,
  trigger = "reconcile",
) {
  return runReconcile(ctx, trigger);
}
