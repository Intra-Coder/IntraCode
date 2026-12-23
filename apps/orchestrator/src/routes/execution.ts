import {
  type AttemptBudgetDecision,
  type AttemptQuotaDecision,
  CAPACITY_AUTHORITY_LOST_MESSAGE,
  CAPACITY_RESERVATION_STATES,
  type CapacityReservation,
  type CapacityReservationStateFilter,
  cleanBaseAttestationPending,
  containsSensitiveText,
  evaluateHeartbeatHealth,
  evaluatePolicyQuotaAvailability,
  evaluateRunResourceAuthority,
  isMaintenanceTask,
  isPlainObject,
  issueCleanBaseProof,
  modelSpec,
  OFFER_STATE_FILTERS,
  type OfferStateFilter,
  PROGRESS_KINDS,
  type ProgressKind,
  redactSensitiveText,
  RESERVATION_STATES,
  type ReservationStateFilter,
  RESOURCE_AUTHORITY_LOST_MESSAGE,
  type SelectionDecision,
} from "@software-factory/core";
import type { ClaimedRunOffer, RunRecord } from "@software-factory/store";
import { authorizationRefusedEvent, writeRefusedEvent } from "../authorization";
import { publishBlockedComment } from "../blocked";
import {
  budgetFactsForSelection,
  buildBudgetBlock,
  listRunBudgets,
} from "../budgets";
import { packageTerminalContext } from "../context";
import { json } from "../http";
import {
  buildMaintenanceBlockPlan,
  buildMaintenanceBudgetBlockPlan,
  buildMaintenanceBudgetRejectionPlan,
} from "../maintenance";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { observeProjectBaseFromGit, projectBaseRefForBranch } from "../proofs";
import {
  buildQuotaBlock,
  loadQuotas,
  quotaFactsForSelection,
  quotaSnapshotsFromRecords,
} from "../quotas";
import {
  listCapacityReservations,
  listReservations,
  reconcileWithBlockedComments,
  runReconcile,
} from "../reconcile";
import {
  fencingErrorResponse,
  fencingRejectionStatus,
  isActiveRun,
  isLostRunForRunner,
  lostAuthorityMessage,
  parseModelSpecEntry,
  renewalResponse,
} from "../run-authority";
import {
  blockRunForBudget,
  blockRunForFallback,
  blockRunForMaintenance,
  blockRunForQuota,
  publishBlockedAfterTransition,
} from "../run-blocks";
import {
  blockedRunnerFallbackDecision,
  computeRunSelectionDecision,
  fallbackContextFromEvents,
  pendingFallbackContextFromRun,
  selectionEventData,
  selectionInputFromRun,
  selectionWithDecision,
  selectionWithoutPendingFallback,
} from "../selection";
import { selfMaintenanceAdmission } from "../self-maintenance-admission";
import { selectionCostObservationsFromUsage } from "../usage";
import {
  cleanBaseRequired,
  evaluateRunAuthorization,
  writeOriginOf,
} from "../write-gate";

const MAX_PERMIT_SPEC_ENTRIES = 256;

function validatePermitSpecList(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
): string[] | null {
  if (!Array.isArray(value)) return null;
  if (value.length > MAX_PERMIT_SPEC_ENTRIES) return null;
  const result: string[] = [];
  for (const entry of value) {
    const normalized = parseModelSpecEntry(entry);
    if (!normalized) return null;
    if (containsSensitiveText(normalized, knownSecrets)) return null;
    result.push(normalized);
  }
  return result;
}

export async function handleExecutionRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const {
    store,
    githubAdapter,
    env,
    heartbeatTtlMs,
    offerTtlMs,
    evaluationKnownSecrets,
    options,
    currentDate,
  } = ctx;
  const { request, url, path } = call;

  if (path === "/api/capacity-reservations" && request.method === "GET") {
    const state = url.searchParams.get("state") ?? "all";
    if (!(CAPACITY_RESERVATION_STATES as readonly string[]).includes(state))
      return json(
        {
          error: `invalid capacity reservation state; expected one of ${CAPACITY_RESERVATION_STATES.join(", ")}`,
        },
        400,
      );
    return json(
      await listCapacityReservations(store, githubAdapter, env, {
        state: state as CapacityReservationStateFilter,
        runnerId: url.searchParams.get("runnerId") ?? undefined,
        runId: url.searchParams.get("runId") ?? undefined,
      }),
    );
  }

  if (path === "/api/offers" && request.method === "GET") {
    const state = url.searchParams.get("state") ?? "all";
    if (!(OFFER_STATE_FILTERS as readonly string[]).includes(state))
      return json(
        {
          error: `invalid offer state; expected one of ${OFFER_STATE_FILTERS.join(", ")}`,
        },
        400,
      );
    return json(
      await store.listOffers({
        state: state as OfferStateFilter,
        runId: url.searchParams.get("runId") ?? undefined,
        runnerId: url.searchParams.get("runnerId") ?? undefined,
      }),
    );
  }

  const confirmOfferMatch = path.match(/^\/api\/offers\/([^/]+)\/confirm$/);
  if (confirmOfferMatch && request.method === "POST") {
    const body = (await request.json()) as { runnerId?: string };
    if (!body.runnerId) return json({ error: "runnerId is required" }, 400);
    const outcome = await store.confirmOffer(
      confirmOfferMatch[1],
      body.runnerId,
      { heartbeatTtlMs },
    );
    if (
      outcome.status === "confirmed" ||
      outcome.status === "already-confirmed"
    ) {
      let run = outcome.run;
      if (run.sliceId && typeof store.getSlice === "function") {
        const slice = await store.getSlice(run.sliceId);
        if (slice) run = { ...run, slice } as RunRecord;
      }
      if (typeof store.getRatchetSelectionForRun === "function") {
        const ratchet = await store.getRatchetSelectionForRun(run.id);
        if (ratchet) run = { ...run, ratchet } as RunRecord;
      }
      return json({
        run,
        offer: outcome.offer,
        capacityReservation: outcome.capacityReservation,
      });
    }
    if (outcome.status === "not-found")
      return json({ error: outcome.error }, 404);
    return json(
      {
        error: outcome.error,
        status: outcome.status,
        ...(outcome.reasons ? { reasons: outcome.reasons } : {}),
        ...(outcome.reason
          ? {
              fencing: {
                reason: outcome.reason,
                currentFencingToken: outcome.currentFencingToken ?? null,
                currentRunnerId: outcome.currentRunnerId ?? null,
              },
            }
          : {}),
      },
      409,
    );
  }

  if (path === "/api/reservations" && request.method === "GET") {
    const state = url.searchParams.get("state") ?? "all";
    if (!(RESERVATION_STATES as readonly string[]).includes(state))
      return json(
        {
          error: `invalid reservation state; expected one of ${RESERVATION_STATES.join(", ")}`,
        },
        400,
      );
    const runId = url.searchParams.get("runId") ?? undefined;
    await reconcileWithBlockedComments(ctx);
    return json(
      await listReservations(store, githubAdapter, env, {
        state: state as ReservationStateFilter,
        runId,
      }),
    );
  }

  if (path === "/api/runs/claim" && request.method === "POST") {
    const body = (await request.json()) as { runnerId: string };
    if (!body.runnerId) return json({ error: "runnerId is required" }, 400);
    if (typeof store.getRunner === "function") {
      const runner = await store.getRunner(body.runnerId);
      if (!runner) return json(null);
      const health = evaluateHeartbeatHealth(
        runner.lastSeen,
        new Date(),
        heartbeatTtlMs,
      );
      if (health.status !== "healthy" || runner.reconciliationRequired)
        return json(null);
    }
    const publishBlockedRun = async (blocked: RunRecord) => {
      const blockedProject = await store.getProject(blocked.projectId);
      if (blockedProject) {
        const blockedAuthorization = await evaluateRunAuthorization(
          store,
          githubAdapter,
          env,
          blocked,
          blockedProject,
        );
        const refused = writeRefusedEvent(blocked.id, blockedAuthorization);
        if (refused)
          await store.addEvent(
            blocked.id,
            refused.type,
            refused.data,
            refused.idempotencyKey,
          );
      }
      await packageTerminalContext(store, blocked.id, { env });
      await publishBlockedComment(store, githubAdapter, blocked, env);
    };
    await reconcileWithBlockedComments(ctx, "claim");
    const claimed = (await store.claimNextRun(body.runnerId, {
      heartbeatTtlMs,
      offerTtlMs,
      onBlocked: async (runId) => {
        const blocked = await store.getRun(runId);
        if (blocked) await publishBlockedRun(blocked);
        else await packageTerminalContext(store, runId, { env });
      },
    })) as unknown as ClaimedRunOffer | RunRecord | null;
    await runReconcile(ctx, "claim");
    if (!claimed) {
      if (typeof store.listTerminalRunsWithoutContext === "function") {
        const missingContext = await store.listTerminalRunsWithoutContext(10);
        for (const terminalRun of missingContext) {
          await packageTerminalContext(store, terminalRun.id, { env });
        }
      }
      return json(null);
    }
    const claimedOffer =
      typeof claimed === "object" && claimed !== null && "run" in claimed
        ? (claimed as ClaimedRunOffer)
        : null;
    const run = claimedOffer
      ? claimedOffer.run
      : (claimed as unknown as RunRecord);
    const fencingToken =
      typeof run.fencingToken === "number" ? run.fencingToken : 0;
    const project = await store.getProject(run.projectId);
    if (!project) {
      const blockedRun = await store.updateRunStatus(run.id, "blocked", {
        runnerId: body.runnerId,
        error: "missing project",
        fencingToken,
      });
      if (blockedRun) await publishBlockedRun(blockedRun);
      else await packageTerminalContext(store, run.id, { env });
      return json(null);
    }
    const authorization = await evaluateRunAuthorization(
      store,
      githubAdapter,
      env,
      run,
      project,
      { allowPendingCleanBase: true },
    );
    const selfMaintenanceReasons = await selfMaintenanceAdmission(
      store,
      project,
    );
    if (authorization.authorized && selfMaintenanceReasons.length > 0) {
      const blockedRun = await store.updateRunStatus(run.id, "blocked", {
        runnerId: body.runnerId,
        error: selfMaintenanceReasons.join("; "),
        result: {
          ...(run.result ?? {}),
          reason: selfMaintenanceReasons[0],
          reasons: selfMaintenanceReasons,
        },
        fencingToken,
      });
      if (blockedRun) await publishBlockedRun(blockedRun);
      return json(null);
    }
    if (!authorization.authorized) {
      const refused = writeRefusedEvent(run.id, authorization);
      if (refused)
        await store.addEvent(
          run.id,
          refused.type,
          refused.data,
          refused.idempotencyKey,
        );
      const authorizationRefused = authorizationRefusedEvent(
        run.id,
        authorization,
      );
      if (authorizationRefused)
        await store.addEvent(
          run.id,
          authorizationRefused.type,
          authorizationRefused.data,
          authorizationRefused.idempotencyKey,
        );
      const blockedRun = await store.updateRunStatus(run.id, "blocked", {
        runnerId: body.runnerId,
        error: redactSensitiveText(
          authorization.reasons.join("; "),
          evaluationKnownSecrets,
        ),
        result: {
          ...(run.result ?? {}),
          reason: "authorization",
          reasons: [...authorization.reasons],
        },
        fencingToken,
      });
      await packageTerminalContext(store, run.id, { env });
      if (blockedRun) await publishBlockedRun(blockedRun);
      return json(null);
    }
    let selectedRun = run;
    if (run.sliceId) {
      const slice = await store.getSlice(run.sliceId);
      if (slice) selectedRun = { ...run, slice } as RunRecord;
    }
    if (typeof store.getRatchetSelectionForRun === "function") {
      const ratchet = await store.getRatchetSelectionForRun(run.id);
      if (ratchet) selectedRun = { ...selectedRun, ratchet } as RunRecord;
    }
    if (claimedOffer) return json({ ...claimedOffer, run: selectedRun });
    return json(selectedRun);
  }

  const progressMatch = path.match(/^\/api\/runs\/([^/]+)\/progress$/);
  if (progressMatch && request.method === "POST") {
    const body = (await request.json()) as {
      runnerId?: string;
      fencingToken?: unknown;
      progress?: { kind?: string; seq?: number; phase?: string };
    };
    const progress = body.progress;
    const validProgress =
      !!progress &&
      typeof progress.kind === "string" &&
      (PROGRESS_KINDS as readonly string[]).includes(progress.kind) &&
      typeof progress.seq === "number" &&
      Number.isSafeInteger(progress.seq) &&
      progress.seq >= 1;
    if (!body.runnerId || !validProgress) {
      return json(
        {
          error:
            "runnerId and progress { kind harness-output|harness-step|run-event, seq: positive integer } are required",
        },
        400,
      );
    }
    const renewal = await store.renewRunProgress(
      progressMatch[1],
      body.runnerId,
      {
        kind: progress!.kind as ProgressKind,
        seq: progress!.seq!,
        phase:
          typeof progress!.phase === "string"
            ? progress!.phase.trim().slice(0, 64)
            : undefined,
        fencingToken: body.fencingToken,
        operation: "progress",
      },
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
      const lostRun = await store.getRun(progressMatch[1]);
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
    return json(renewalResponse(renewal));
  }

  const cleanBase = path.match(/^\/api\/runs\/([^/]+)\/clean-base$/);
  if (cleanBase && request.method === "POST") {
    const body: unknown = await request.json();
    if (!isPlainObject(body) || typeof body.runnerId !== "string")
      return json({ error: "runnerId is required" }, 400);
    const fence = await store.verifyFencingToken(
      cleanBase[1],
      body.fencingToken,
      { operation: "permit", runnerId: body.runnerId },
    );
    if (!fence.ok) return fencingErrorResponse(fence);
    const run = await store.getRun(cleanBase[1]);
    if (!run || !isActiveRun(run) || run.assignedRunner !== body.runnerId)
      return json({ error: "inactive assignment" }, 409);
    const project = await store.getProject(run.projectId);
    if (!project) return json({ error: "project not found" }, 404);
    const origin = await writeOriginOf(store, run);
    if (!origin || origin.kind !== "clean-base")
      return json(
        { error: "clean base not applicable to this Run", reason: "origin" },
        422,
      );
    if (origin.proof) return json({ proof: origin.proof });
    const observed = await (options.observeBase ?? observeProjectBaseFromGit)(
      project,
    );
    const issued = cleanBaseAttestationPending(origin)
      ? issueCleanBaseProof({
          runId: run.id,
          runnerId: body.runnerId,
          fencingToken: fence.fencingToken,
          attestation: body.attestation,
          expectedBaseRef: projectBaseRefForBranch(project.baseBranch),
          observedBaseCommit: observed?.commit ?? null,
          now: currentDate(),
        })
      : { ok: false as const, reason: origin.reason ?? "corrupt" };
    if (!issued.ok) {
      await store.addEvent(
        run.id,
        "clean-base.refused",
        { reason: issued.reason, runnerId: body.runnerId },
        `clean-base-refused:${run.id}:${fence.fencingToken}:${issued.reason}`,
      );
      return json(
        {
          error: `clean base proof ${issued.reason}`,
          reason: issued.reason,
        },
        422,
      );
    }
    if (!(await store.recordCleanBaseProof(run.id, issued.proof)))
      return json({ error: "inactive assignment" }, 409);
    return json({ proof: issued.proof });
  }

  const permit = path.match(/^\/api\/runs\/([^/]+)\/permit$/);
  if (permit && request.method === "POST") {
    const body = (await request.json()) as {
      runnerId?: string;
      fencingToken?: unknown;
      confirm?: boolean;
      available?: unknown;
      attempted?: unknown;
    };
    const runnerId = body.runnerId;
    let fencingAuth:
      | { ok: true; fencingToken: number }
      | {
          ok: false;
          status: number;
          error: string;
          reason?: string;
          currentFencingToken?: number;
          currentRunnerId?: string | null;
        };
    if (typeof store.verifyFencingToken === "function") {
      fencingAuth = await store.verifyFencingToken(
        permit[1],
        body.fencingToken,
        { operation: "permit", runnerId },
      );
      if (!fencingAuth.ok) {
        if (fencingAuth.status === 404)
          return json({ error: "inactive assignment" }, 409);
        return fencingErrorResponse(fencingAuth);
      }
    } else {
      fencingAuth = { ok: true, fencingToken: 0 };
    }
    const rejectIfFencedAfterReconcile = async (): Promise<Response | null> => {
      if (typeof store.verifyFencingToken !== "function") return null;
      const fenceAfter = await store.verifyFencingToken(
        permit[1],
        body.fencingToken,
        { operation: "permit", runnerId },
      );
      if (fenceAfter.ok) return null;
      if (fenceAfter.status === 404)
        return json({ error: "inactive assignment" }, 409);
      return fencingErrorResponse(fenceAfter);
    };
    await reconcileWithBlockedComments(ctx, "permit");
    const reservations = await listReservations(store, githubAdapter, env, {
      state: "active",
      runId: permit[1],
    });
    const run = await store.getRun(permit[1]);
    if (
      !run ||
      !runnerId ||
      run.assignedRunner !== runnerId ||
      !isActiveRun(run)
    ) {
      const fenced = await rejectIfFencedAfterReconcile();
      if (fenced) return fenced;
      if (isLostRunForRunner(run, runnerId))
        return json({ error: lostAuthorityMessage(run) }, 409);
      return json({ error: "inactive assignment" }, 409);
    }
    const project = await store.getProject(run.projectId);
    if (!project) return json(null);
    const authorization = await evaluateRunAuthorization(
      store,
      githubAdapter,
      env,
      run,
      project,
      // Confirming reservations hands out no model and no write access.
      { allowPendingCleanBase: body.confirm === true },
    );
    if (!authorization.authorized) {
      const refused = writeRefusedEvent(run.id, authorization);
      if (refused)
        await store.addEvent(
          run.id,
          refused.type,
          refused.data,
          refused.idempotencyKey,
        );
      const authorizationRefused = authorizationRefusedEvent(
        run.id,
        authorization,
      );
      if (authorizationRefused)
        await store.addEvent(
          run.id,
          authorizationRefused.type,
          authorizationRefused.data,
          authorizationRefused.idempotencyKey,
        );
      return json(null);
    }
    let capacityReservation: CapacityReservation | null = null;
    if (typeof store.listOutstandingCapacityReservations === "function") {
      capacityReservation =
        (
          await store.listOutstandingCapacityReservations({
            runId: run.id,
            state: "active",
          })
        )[0] ?? null;
      if (!capacityReservation) {
        await runReconcile(ctx, "permit");
        const fenced = await rejectIfFencedAfterReconcile();
        if (fenced) return fenced;
        const fresh = await store.getRun(run.id);
        if (isLostRunForRunner(fresh, runnerId))
          return json({ error: lostAuthorityMessage(fresh) }, 409);
        if (!fresh || !isActiveRun(fresh))
          return json({ error: "inactive assignment" }, 409);
        return json({ error: CAPACITY_AUTHORITY_LOST_MESSAGE }, 409);
      }
    }
    const budgets = await listRunBudgets(store, run);
    const quotas = await loadQuotas(store);
    const maintenanceDecision =
      isMaintenanceTask(run.task) &&
      typeof store.getMaintenanceAdmission === "function"
        ? await store.getMaintenanceAdmission({
            projectId: run.projectId,
            task: run.task,
            excludeRunId: run.id,
          })
        : null;
    const maintenanceBlock = buildMaintenanceBlockPlan(maintenanceDecision);
    if (body.confirm === true) {
      const authority = evaluateRunResourceAuthority(
        run.requirements.sharedResources ?? [],
        reservations,
        { runId: run.id },
      );
      if (!authority.authorized) {
        await runReconcile(ctx, "permit");
        const fenced = await rejectIfFencedAfterReconcile();
        if (fenced) return fenced;
        return json({ error: RESOURCE_AUTHORITY_LOST_MESSAGE }, 409);
      }
      if (maintenanceBlock) {
        const blocked = await blockRunForMaintenance(ctx, {
          run,
          plan: maintenanceBlock,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
          recordCheck: true,
        });
        if (blocked)
          return json({
            blocked: true,
            reason: maintenanceBlock.reason,
            error: redactSensitiveText(
              maintenanceBlock.error,
              evaluationKnownSecrets,
            ),
            maintenance: maintenanceBlock.detail,
          });
      }
      const budgetBlock = buildBudgetBlock({ budgets });
      if (budgetBlock) {
        const blocked = await blockRunForBudget(ctx, {
          run,
          plan: budgetBlock,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
          recordCheck: true,
        });
        if (blocked)
          return json({
            blocked: true,
            reason: budgetBlock.reason,
            error: redactSensitiveText(
              budgetBlock.error,
              evaluationKnownSecrets,
            ),
            budget: budgetBlock.detail,
          });
      }
      const allowedModels =
        isPlainObject(project.policy) &&
        Array.isArray(project.policy.allowedModels)
          ? project.policy.allowedModels.filter(
              (value): value is string => typeof value === "string",
            )
          : [];
      if (quotas.length > 0 && allowedModels.length > 0) {
        const quotaNow = currentDate();
        const availability = evaluatePolicyQuotaAvailability({
          quotas: quotaSnapshotsFromRecords(quotas),
          allowedModels,
          now: quotaNow,
        });
        if (availability.allExhausted) {
          const quotaBlock = buildQuotaBlock({
            quotas,
            availability,
            now: quotaNow,
          });
          if (quotaBlock) {
            const blocked = await blockRunForQuota(ctx, {
              run,
              plan: quotaBlock,
              runnerId,
              fencingToken: fencingAuth.fencingToken,
              recordCheck: true,
            });
            if (blocked)
              return json({
                blocked: true,
                reason: quotaBlock.reason,
                error: redactSensitiveText(
                  quotaBlock.error,
                  evaluationKnownSecrets,
                ),
                quota: quotaBlock.detail,
              });
          }
        }
      }
      return json({
        project,
        reservations,
        capacityReservation,
        progressSeq: run.progressSeq,
        fencingToken: fencingAuth.fencingToken,
        ...((await cleanBaseRequired(store, run))
          ? { cleanBaseRequired: true }
          : {}),
      });
    }
    const available = validatePermitSpecList(body.available, [
      env.FACTORY_GITHUB_TOKEN,
      ...(options.knownSecrets ?? []),
    ]);
    const attempted = validatePermitSpecList(body.attempted, [
      env.FACTORY_GITHUB_TOKEN,
      ...(options.knownSecrets ?? []),
    ]);
    if (!available || !attempted)
      return json(
        {
          error:
            "permit requires runnerId plus available/attempted with valid provider/model[#low|medium|high] entries, or confirm: true",
        },
        400,
      );
    const authority = evaluateRunResourceAuthority(
      run.requirements.sharedResources ?? [],
      reservations,
      { runId: run.id },
    );
    if (!authority.authorized) {
      await runReconcile(ctx, "permit");
      const fenced = await rejectIfFencedAfterReconcile();
      if (fenced) return fenced;
      return json({ error: RESOURCE_AUTHORITY_LOST_MESSAGE }, 409);
    }
    if (maintenanceBlock) {
      const blocked = await blockRunForMaintenance(ctx, {
        run,
        plan: maintenanceBlock,
        runnerId,
        fencingToken: fencingAuth.fencingToken,
        recordCheck: true,
      });
      if (blocked)
        return json({
          blocked: true,
          reason: maintenanceBlock.reason,
          error: redactSensitiveText(
            maintenanceBlock.error,
            evaluationKnownSecrets,
          ),
          maintenance: maintenanceBlock.detail,
        });
    }
    const budgetFacts =
      budgets.length > 0 ? budgetFactsForSelection(budgets) : null;
    const usageHistory =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({
            projectId: run.projectId,
            task: run.task,
            limit: 200,
            latest: true,
          })
        : [];
    const quotaNow = currentDate();
    const quotaFacts = quotaFactsForSelection(quotas, quotaNow);
    const runEvents =
      typeof store.getEvents === "function"
        ? await store.getEvents(run.id)
        : [];
    const pendingFallback = pendingFallbackContextFromRun(run);
    const fallbackContext =
      pendingFallback ??
      fallbackContextFromEvents({
        run,
        attempted,
        events: runEvents,
      });
    const costObservations = selectionCostObservationsFromUsage(usageHistory);
    // A Fallback is about what failed now, not about how work usually starts.
    const deliveryEvidence =
      attempted.length === 0 &&
      !fallbackContext &&
      typeof store.getDeliveryEvidence === "function"
        ? await store.getDeliveryEvidence({
            projectId: run.projectId,
            task: run.task,
            now: quotaNow,
          })
        : undefined;
    // A model a person fixed is the only candidate, fallback included.
    const selectionProject = run.dispatch?.model
      ? {
          ...project,
          policy: { ...project.policy, allowedModels: [run.dispatch.model] },
        }
      : project;
    const baseSelectionInput = selectionInputFromRun({
      run,
      project: selectionProject,
      available,
      attempted,
      budget: budgetFacts,
      costObservations,
      quota: quotaFacts,
      ...(fallbackContext ? { fallback: fallbackContext } : {}),
      now: quotaNow,
    });
    let decision: SelectionDecision;
    if (
      !pendingFallback &&
      fallbackContext?.cause === "runner-saturation" &&
      typeof store.transferRunForRunnerSaturation === "function"
    ) {
      const transfer = await store.transferRunForRunnerSaturation({
        runId: run.id,
        fromRunnerId: runnerId,
        fencingToken: fencingAuth.fencingToken,
        fallback: fallbackContext,
        selection: baseSelectionInput,
        heartbeatTtlMs,
        offerTtlMs,
        trigger: "permit",
        selectionAttempt: attempted.length,
      });
      if (transfer.status === "inactive") {
        await runReconcile(ctx, "permit");
        const fresh = await store.getRun(run.id);
        if (isLostRunForRunner(fresh, runnerId))
          return json({ error: lostAuthorityMessage(fresh) }, 409);
        return json({ error: "inactive assignment" }, 409);
      }
      if (transfer.status === "transferred") {
        // The store persists selection.decided atomically in the same
        // transfer transaction; no post-commit event is written here.
        return json({
          transferred: true,
          fromRunnerId: runnerId,
          toRunnerId: transfer.run.assignedRunner,
          reason: "runner-saturation",
          fallback: transfer.decision.fallback,
          selection: transfer.decision,
          offer: transfer.offer,
          capacityReservation: transfer.capacityReservation,
          fencingToken: transfer.toFencingToken,
        });
      }
      decision =
        transfer.status === "conflict"
          ? blockedRunnerFallbackDecision(transfer.decision, transfer.error)
          : transfer.decision;
    } else {
      decision = computeRunSelectionDecision({
        run,
        project: selectionProject,
        runnerId,
        available,
        attempted,
        budget: budgetFacts,
        costObservations,
        deliveryEvidence,
        quota: quotaFacts,
        ...(fallbackContext ? { fallback: fallbackContext } : {}),
        now: quotaNow,
      });
    }
    const mergedSelection = selectionWithDecision(
      pendingFallback
        ? selectionWithoutPendingFallback(run.selection)
        : run.selection,
      decision,
    );
    const selectionEvent = {
      type: "selection.decided",
      data: selectionEventData(run, decision, attempted.length),
      idempotencyKey: `selection:${run.id}:${runnerId}:${attempted.length}:${decision.choice?.spec ?? "none"}`,
    };
    const persistDecision = async (): Promise<boolean> => {
      if (typeof store.updateRunSelection === "function") {
        const updated = await store.updateRunSelection(
          run.id,
          mergedSelection,
          {
            runnerId,
            fencingToken: fencingAuth.fencingToken,
          },
        );
        if (!updated) return false;
      }
      await store.addEvent(
        run.id,
        selectionEvent.type,
        selectionEvent.data,
        selectionEvent.idempotencyKey,
      );
      return true;
    };
    const rejectedSelectionAuthority = async () => {
      if (typeof store.verifyFencingToken === "function") {
        const fence = await store.verifyFencingToken(
          run.id,
          body.fencingToken,
          { operation: "permit", runnerId },
        );
        if (!fence.ok) {
          if (fence.status === 404)
            return json({ error: "inactive assignment" }, 409);
          return fencingErrorResponse(fence);
        }
      }
      const fresh = await store.getRun(run.id);
      if (isLostRunForRunner(fresh, runnerId))
        return json({ error: lostAuthorityMessage(fresh) }, 409);
      return json({ error: "inactive assignment" }, 409);
    };
    if (!decision.choice) {
      if (!(await persistDecision())) return rejectedSelectionAuthority();
      const budgetBlock = buildBudgetBlock({ budgets, decision });
      if (budgetBlock && isMaintenanceTask(run.task)) {
        const plan = buildMaintenanceBudgetBlockPlan({
          run,
          budgets,
          plan: budgetBlock,
          decision: maintenanceDecision,
        });
        const blocked = await blockRunForMaintenance(ctx, {
          run,
          plan,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
          recordCheck: true,
        });
        if (blocked)
          return json({
            blocked: true,
            reason: plan.reason,
            error: redactSensitiveText(plan.error, evaluationKnownSecrets),
            maintenance: plan.detail,
            selection: decision,
          });
      } else if (budgetBlock) {
        const blocked = await blockRunForBudget(ctx, {
          run,
          plan: budgetBlock,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
          recordCheck: true,
        });
        if (blocked)
          return json({
            blocked: true,
            reason: budgetBlock.reason,
            error: redactSensitiveText(
              budgetBlock.error,
              evaluationKnownSecrets,
            ),
            budget: budgetBlock.detail,
            selection: decision,
          });
      }
      const quotaBlock = buildQuotaBlock({
        quotas,
        decision,
        now: quotaNow,
      });
      if (quotaBlock) {
        const blocked = await blockRunForQuota(ctx, {
          run,
          plan: quotaBlock,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
          recordCheck: true,
        });
        if (blocked)
          return json({
            blocked: true,
            reason: quotaBlock.reason,
            error: redactSensitiveText(
              quotaBlock.error,
              evaluationKnownSecrets,
            ),
            quota: quotaBlock.detail,
            selection: decision,
          });
      }
      if (fallbackContext) {
        const fallbackBlock = await blockRunForFallback(ctx, {
          run,
          decision,
          cause: fallbackContext.cause,
          previous: fallbackContext.previous,
          runnerId,
          fencingToken: fencingAuth.fencingToken,
        });
        if (fallbackBlock)
          return json({
            blocked: true,
            reason: fallbackBlock.reason,
            error: fallbackBlock.error,
            fallback: decision.fallback,
            selection: decision,
          });
      }
      return json(null);
    }
    const candidate = {
      harness: decision.choice.harness,
      provider: decision.choice.provider,
      model: decision.choice.model,
      effort: decision.choice.effort,
    };
    const attemptOutcome = (await store.reserveAttempt(
      run.id,
      runnerId,
      attempted,
      modelSpec(candidate),
      project.policy,
      fencingAuth.fencingToken,
      { selection: mergedSelection, selectionEvent },
    )) as unknown;
    const reserved =
      attemptOutcome === true ||
      (isPlainObject(attemptOutcome) && attemptOutcome.status === "reserved");
    if (!reserved) {
      const budgetRejection =
        isPlainObject(attemptOutcome) &&
        attemptOutcome.status === "rejected" &&
        attemptOutcome.reason === "budget" &&
        isPlainObject(attemptOutcome.budget)
          ? attemptOutcome.budget
          : null;
      if (budgetRejection) {
        if (!(await persistDecision())) return rejectedSelectionAuthority();
        const budgetBlock = buildBudgetBlock({
          budgets,
          rejection: budgetRejection as unknown as AttemptBudgetDecision,
        });
        if (budgetBlock && isMaintenanceTask(run.task)) {
          const plan = buildMaintenanceBudgetRejectionPlan({
            run,
            budgets,
            rejection: budgetRejection as unknown as AttemptBudgetDecision,
            decision: maintenanceDecision,
          });
          const blocked = await blockRunForMaintenance(ctx, {
            run,
            plan,
            runnerId,
            fencingToken: fencingAuth.fencingToken,
          });
          if (blocked)
            return json({
              blocked: true,
              reason: plan.reason,
              error: redactSensitiveText(plan.error, evaluationKnownSecrets),
              maintenance: plan.detail,
              selection: decision,
            });
        } else if (budgetBlock) {
          const blocked = await blockRunForBudget(ctx, {
            run,
            plan: budgetBlock,
            runnerId,
            fencingToken: fencingAuth.fencingToken,
          });
          if (blocked)
            return json({
              blocked: true,
              reason: budgetBlock.reason,
              error: redactSensitiveText(
                budgetBlock.error,
                evaluationKnownSecrets,
              ),
              budget: budgetBlock.detail,
              selection: decision,
            });
        }
        return json(null);
      }
      const quotaRejection =
        isPlainObject(attemptOutcome) &&
        attemptOutcome.status === "rejected" &&
        attemptOutcome.reason === "quota" &&
        isPlainObject(attemptOutcome.quota)
          ? attemptOutcome.quota
          : null;
      if (quotaRejection) {
        if (!(await persistDecision())) return rejectedSelectionAuthority();
        const quotaBlock = buildQuotaBlock({
          quotas,
          rejection: quotaRejection as unknown as AttemptQuotaDecision,
          now: quotaNow,
        });
        if (quotaBlock) {
          const blocked = await blockRunForQuota(ctx, {
            run,
            plan: quotaBlock,
            runnerId,
            fencingToken: fencingAuth.fencingToken,
          });
          if (blocked)
            return json({
              blocked: true,
              reason: quotaBlock.reason,
              error: redactSensitiveText(
                quotaBlock.error,
                evaluationKnownSecrets,
              ),
              quota: quotaBlock.detail,
              selection: decision,
            });
        }
        return json(null);
      }
      if (typeof store.verifyFencingToken === "function") {
        const fenceAfter = await store.verifyFencingToken(
          run.id,
          body.fencingToken,
          { operation: "permit", runnerId },
        );
        if (!fenceAfter.ok) {
          if (fenceAfter.status === 404)
            return json({ error: "inactive assignment" }, 409);
          return fencingErrorResponse(fenceAfter);
        }
      }
      const fresh = await store.getRun(run.id);
      if (isLostRunForRunner(fresh, runnerId))
        return json({ error: lostAuthorityMessage(fresh) }, 409);
      if (!fresh || !isActiveRun(fresh)) return json(null);
      await runReconcile(ctx, "permit");
      const fenced = await rejectIfFencedAfterReconcile();
      if (fenced) return fenced;
      const afterReconcile = await store.getRun(run.id);
      if (isLostRunForRunner(afterReconcile, runnerId))
        return json({ error: lostAuthorityMessage(afterReconcile) }, 409);
      return json(null);
    }
    const attemptNumber =
      isPlainObject(attemptOutcome) &&
      typeof attemptOutcome.attempt === "number"
        ? attemptOutcome.attempt
        : attempted.length + 1;
    return json({
      project,
      candidate,
      selection: decision,
      attempt: attemptNumber,
      reservations,
      capacityReservation,
      progressSeq: run.progressSeq,
      fencingToken: fencingAuth.fencingToken,
    });
  }

  return null;
}
