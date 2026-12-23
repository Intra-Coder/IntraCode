import {
  DEFAULT_CAPACITY_POLICY,
  effectiveCapacityForStage,
  evaluateHeartbeatHealth,
  normalizeManifestReports,
  parseRunnerHeartbeat,
  parseRunnerRegistration,
  PROGRESS_KINDS,
  type ProgressKind,
  RESOURCE_AUTHORITY_LOST_MESSAGE,
} from "@software-factory/core";
import { packageTerminalContext } from "../context";
import { json } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { listCapacityReservations } from "../reconcile";
import {
  fencingErrorResponse,
  fencingRejectionStatus,
  renewalResponse,
} from "../run-authority";
import {
  publishBlockedAfterTransition,
  publishTerminalSideEffects,
} from "../run-blocks";
import {
  listRunnerViews,
  outstandingCapacityReservations,
  runnerView,
} from "../run-views";

export async function handleRunnerRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, heartbeatTtlMs, githubAdapter, env } = ctx;
  const { request, path } = call;

  if (path === "/api/runners" && request.method === "GET") {
    return json(await listRunnerViews(store, heartbeatTtlMs));
  }

  if (path === "/api/runners" && request.method === "POST") {
    const parsed = parseRunnerRegistration(await request.json());
    if (!parsed.ok) {
      return json(
        {
          error: parsed.errors.join("; "),
          errors: parsed.errors,
        },
        400,
      );
    }
    const runner = await store.registerRunner(parsed.value);
    await store.addEvent(null, "runner.registered", {
      runnerId: runner.id,
      kind: runner.kind,
      profile: runner.profile,
      capabilities: runner.capabilities,
      measurementLimits: runner.measurementLimits,
      margins: runner.margins,
    });
    return json(runnerView(runner, new Date(), [], heartbeatTtlMs), 201);
  }

  if (path === "/api/runners/heartbeat" && request.method === "POST") {
    const payload = (await request.json()) as Record<string, unknown>;
    const rawProgress = payload.progress;
    let progress:
      | {
          runId: string;
          kind: ProgressKind;
          seq: number;
          phase?: string;
          fencingToken?: unknown;
        }
      | undefined;
    if (rawProgress !== undefined) {
      const validProgress =
        typeof rawProgress === "object" &&
        rawProgress !== null &&
        !Array.isArray(rawProgress) &&
        typeof (rawProgress as Record<string, unknown>).runId === "string" &&
        ((rawProgress as Record<string, unknown>).runId as string).length > 0 &&
        typeof (rawProgress as Record<string, unknown>).kind === "string" &&
        (PROGRESS_KINDS as readonly string[]).includes(
          (rawProgress as Record<string, unknown>).kind as string,
        ) &&
        typeof (rawProgress as Record<string, unknown>).seq === "number" &&
        Number.isSafeInteger(
          (rawProgress as Record<string, unknown>).seq as number,
        ) &&
        ((rawProgress as Record<string, unknown>).seq as number) >= 1;
      if (!validProgress)
        return json(
          {
            error:
              "heartbeat progress requires runId and progress { kind harness-output|harness-step|run-event, seq: positive integer }",
          },
          400,
        );
      const rawPhase = (rawProgress as Record<string, unknown>).phase;
      progress = {
        runId: (rawProgress as Record<string, unknown>).runId as string,
        kind: (rawProgress as Record<string, unknown>).kind as ProgressKind,
        seq: (rawProgress as Record<string, unknown>).seq as number,
        ...(typeof rawPhase === "string"
          ? { phase: rawPhase.trim().slice(0, 64) }
          : {}),
        fencingToken: (rawProgress as Record<string, unknown>).fencingToken,
      };
    }
    const parsed = parseRunnerHeartbeat(payload);
    if (!parsed.ok) {
      return json(
        {
          error: parsed.errors.join("; "),
          errors: parsed.errors,
        },
        400,
      );
    }
    const { reconciled, recoveryVerified, ...measurement } = parsed.value;
    const runner = await store.heartbeatRunner(measurement, {
      heartbeatTtlMs,
      reconciled,
      recoveryVerified,
    });
    const now = new Date();
    const effective = effectiveCapacityForStage(runner.stage, runner.margins);
    const base = {
      ok: true,
      receivedAt: now.toISOString(),
      policy: runner.margins ?? DEFAULT_CAPACITY_POLICY,
      health: evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs),
      reconciliationRequired: runner.reconciliationRequired,
      reconciledAt: runner.reconciledAt,
      stage: runner.stage,
      effectiveMaxConcurrentRuns: effective.effectiveMaxConcurrentRuns,
      effectiveMargins: effective.effectiveMargins,
      stageReasons: runner.stageReasons,
      recoveryVerifiedAt: runner.recoveryVerifiedAt,
    };
    if (!progress) {
      const outstanding = outstandingCapacityReservations(
        await store.listOutstandingCapacityReservations({
          runnerId: runner.id,
          limit: 200,
        }),
        { runnerId: runner.id, now },
      );
      return json({
        ...base,
        capacityReservations: outstanding,
        pendingCapacityReservations: outstanding.length,
      });
    }
    const renewal = await store.renewRunProgress(
      progress.runId,
      measurement.id,
      { ...progress, operation: "progress" },
    );
    if (renewal.status === "fencing-rejected")
      return fencingErrorResponse({
        status: fencingRejectionStatus(renewal.reason),
        error: renewal.error,
        reason: renewal.reason,
        currentFencingToken: renewal.currentFencingToken,
        currentRunnerId: renewal.currentRunnerId,
      });
    if (renewal.status === "lost") {
      const lostRun = await store.getRun(progress.runId!);
      if (lostRun)
        await publishBlockedAfterTransition(store, githubAdapter, env, lostRun);
      return json(
        { error: renewal.error ?? RESOURCE_AUTHORITY_LOST_MESSAGE },
        409,
      );
    }
    if (renewal.status === "inactive")
      return json({ error: "inactive assignment" }, 409);
    if (renewal.status === "stale-progress")
      return json({ error: "stale or duplicate progress" }, 409);
    const outstanding = outstandingCapacityReservations(
      await store.listOutstandingCapacityReservations({
        runnerId: runner.id,
        limit: 200,
      }),
      { runnerId: runner.id, now },
    );
    return json({
      ...base,
      capacityReservations: outstanding,
      pendingCapacityReservations: outstanding.length,
      progress: {
        status: renewal.status,
        ...renewalResponse(renewal),
      },
    });
  }

  const runnerReconcileMatch = path.match(
    /^\/api\/runners\/([^/]+)\/reconcile$/,
  );
  if (runnerReconcileMatch && request.method === "POST") {
    const runnerId = decodeURIComponent(runnerReconcileMatch[1]);
    let body: { manifests?: unknown } = {};
    try {
      body = (await request.json()) as { manifests?: unknown };
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const parsed = normalizeManifestReports(body.manifests ?? []);
    if (!parsed.ok)
      return json(
        { error: parsed.errors.join("; "), errors: parsed.errors },
        400,
      );
    if (typeof store.recordManifestReports !== "function")
      return json({ error: "runner not found" }, 404);
    const recorded = await store.recordManifestReports(runnerId, parsed.value);
    if (!recorded) return json({ error: "runner not found" }, 404);
    for (const runId of recorded.changedRunIds ?? []) {
      try {
        const changed = await store.getRun(runId);
        if (!changed) continue;
        if (changed.status === "blocked") {
          await publishBlockedAfterTransition(
            store,
            githubAdapter,
            env,
            changed,
          );
        } else if (changed.status === "succeeded") {
          await packageTerminalContext(store, changed.id, { env });
          await publishTerminalSideEffects(ctx, changed);
        } else {
          await publishTerminalSideEffects(ctx, changed);
        }
      } catch {
        // Terminal side effects are retried idempotently on read/reconcile.
      }
    }
    return json({
      ...recorded,
      reconciliationRequired: recorded.runner.reconciliationRequired,
      reconciledAt: recorded.runner.reconciledAt,
    });
  }

  const verifyRecoveryMatch = path.match(
    /^\/api\/runners\/([^/]+)\/recovery\/verify$/,
  );
  if (verifyRecoveryMatch && request.method === "POST") {
    let body: { verifiedBy?: unknown; note?: unknown } = {};
    try {
      body = (await request.json()) as {
        verifiedBy?: unknown;
        note?: unknown;
      };
    } catch {
      body = {};
    }
    const verifiedBy =
      typeof body.verifiedBy === "string" && body.verifiedBy.trim()
        ? body.verifiedBy.trim().slice(0, 120)
        : undefined;
    const note =
      typeof body.note === "string" && body.note.trim()
        ? body.note.trim().slice(0, 300)
        : undefined;
    const result = await store.verifyRunnerRecovery(
      verifyRecoveryMatch[1],
      { verifiedBy, note },
      { heartbeatTtlMs },
    );
    if (!result.ok) {
      return json(
        { error: result.error, reasons: result.reasons },
        result.status,
      );
    }
    const activeReservations = await listCapacityReservations(
      store,
      githubAdapter,
      env,
      { state: "active" },
    );
    return json(
      runnerView(result.runner, new Date(), activeReservations, heartbeatTtlMs),
    );
  }

  const resetRecoveryMatch = path.match(
    /^\/api\/runners\/([^/]+)\/recovery\/reset$/,
  );
  if (resetRecoveryMatch && request.method === "POST") {
    let body: { resetBy?: unknown; note?: unknown } = {};
    try {
      body = (await request.json()) as {
        resetBy?: unknown;
        note?: unknown;
      };
    } catch {
      body = {};
    }
    const resetBy =
      typeof body.resetBy === "string" && body.resetBy.trim()
        ? body.resetBy.trim().slice(0, 120)
        : undefined;
    const note =
      typeof body.note === "string" && body.note.trim()
        ? body.note.trim().slice(0, 300)
        : undefined;
    const result = await store.resetStaleRunnerStage(
      resetRecoveryMatch[1],
      { resetBy, note },
      { heartbeatTtlMs },
    );
    if (!result.ok) {
      return json({ error: result.error }, result.status);
    }
    return json(runnerView(result.runner, new Date(), [], heartbeatTtlMs));
  }

  return null;
}
