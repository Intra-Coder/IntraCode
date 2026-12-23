import {
  classifyFallbackCause,
  classifyTicket,
  type ConsumptionObservation,
  fallbackAuditFields,
  findForbiddenRunContextContent,
  isPlainObject,
  isTerminalRunStatus,
  parseConsumptionObservation,
  redactSensitiveText,
  RESOURCE_AUTHORITY_LOST_MESSAGE,
  RUN_STATUSES,
  type RunStatus,
} from "@software-factory/core";
import { computeResponseTriggerIdentity } from "@software-factory/github";
import { type RunRecord, StoreError } from "@software-factory/store";
import { sanitizeJsonValue } from "../blocked";
import {
  ensureRunContext,
  inspectBlockedRunContext,
  packageTerminalContext,
  prepareTerminalRunContext,
  recordContextPackagingFailure,
  safeContextReason,
} from "../context";
import type { ActiveDecisionOutcome } from "../decision-observations";
import { evaluateDerivedRunTriggerRejection } from "../github-intake";
import { forbiddenInputResponse, json } from "../http";
import { safeGetRun } from "../operation-shared";
import {
  executeOperation,
  type RetryBlockedRunPreparedInput,
} from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { runReconcile } from "../reconcile";
import {
  fencingErrorResponse,
  fencingRejectionStatus,
  isActiveRun,
  isLostRunForRunner,
  lostAuthorityMessage,
  parseModelSpecEntry,
  prepareRunDecisionSelection,
  recordRunDecisionHistory,
} from "../run-authority";
import { publishTerminalSideEffects } from "../run-blocks";
import { lineageDecisionRunFacts } from "../run-views";
import {
  recordVisualEvidenceRejectedEvent,
  resolveRunCaptureContract,
  resolveRunVisualEvidenceBinding,
  runVisualCaptureCoverage,
} from "../visual-evidence";

const EXECUTION_PROGRESS_EVENT_TYPES = new Set([
  "model.failed",
  "model.attempt",
  "phase.changed",
]);

const RUNNER_CLEANUP_EVENT_TYPES = new Set([
  "cleanup.completed",
  "cleanup.blocked",
  "cleanup.deferred",
]);

const RUNNER_EVENT_TYPES = new Set([
  "model.failed",
  "decomposition.invalid",
  "harness.prepared",
  "sandbox.finished",
  "model.attempt",
  "phase.changed",
  "cleanup.completed",
  "cleanup.blocked",
  "cleanup.deferred",
  "host.lost",
  "recovery.preserved",
  "artifact.verified",
  "restoration.verified",
  "run.reconciled",
]);

const LEGACY_MODEL_FAILURE_REASONS = new Set([
  "authorization",
  "quota",
  "unavailable",
  "timeout",
  "harness",
  "capacity",
  "context",
  "verification",
]);

const CAPACITY_ENVIRONMENT_STAGES = new Set([
  "normal",
  "attention",
  "pressure",
  "critical",
  "emergency",
  "recovery",
]);

function parseEnvironmentFacts(value: unknown): {
  stage?: string;
  capacityDenied?: boolean;
  runnerSaturated?: boolean;
  sharedResourceConflict?: boolean;
  hostLost?: boolean;
  heartbeatLost?: boolean;
} | null {
  if (!isPlainObject(value)) return null;
  const facts: {
    stage?: string;
    capacityDenied?: boolean;
    runnerSaturated?: boolean;
    sharedResourceConflict?: boolean;
    hostLost?: boolean;
    heartbeatLost?: boolean;
  } = {};
  if (
    typeof value.stage === "string" &&
    CAPACITY_ENVIRONMENT_STAGES.has(value.stage.trim().toLowerCase())
  )
    facts.stage = value.stage.trim().toLowerCase();
  for (const key of [
    "capacityDenied",
    "runnerSaturated",
    "sharedResourceConflict",
    "hostLost",
    "heartbeatLost",
  ] as const) {
    if (value[key] === true) facts[key] = true;
  }
  return Object.keys(facts).length > 0 ? facts : null;
}

export async function handleOutcomeRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, env, evaluationKnownSecrets, decisionObservationRuntime } =
    ctx;
  const { request, url, path } = call;

  const statusMatch = path.match(/^\/api\/runs\/([^/]+)\/status$/);
  if (statusMatch && request.method === "POST") {
    const body = (await request.json()) as {
      status: string;
      result?: Record<string, unknown>;
      error?: string;
      runnerId?: string;
      fencingToken?: unknown;
      consumption?: unknown;
    };
    if (!body.runnerId || !RUN_STATUSES.includes(body.status as RunStatus)) {
      return json(
        {
          error: `invalid status; expected one of ${RUN_STATUSES.join(", ")}`,
        },
        400,
      );
    }
    const status = body.status as RunStatus;
    let fencingToken: number;
    if (typeof store.verifyFencingToken === "function") {
      const fencingAuth = await store.verifyFencingToken(
        statusMatch[1],
        body.fencingToken,
        { operation: "status", runnerId: body.runnerId },
      );
      if (!fencingAuth.ok) {
        if (fencingAuth.status === 404)
          return json(
            { error: "run not found or not assigned to this runner" },
            404,
          );
        return fencingErrorResponse(fencingAuth);
      }
      fencingToken = fencingAuth.fencingToken;
    } else {
      const currentRun = await store.getRun(statusMatch[1]);
      if (
        !currentRun ||
        currentRun.assignedRunner !== body.runnerId ||
        (currentRun.status !== "assigned" && currentRun.status !== "running") ||
        (status === "succeeded" && currentRun.status !== "running")
      ) {
        return json(
          { error: "run not found or not assigned to this runner" },
          404,
        );
      }
      fencingToken = currentRun.fencingToken ?? 0;
    }
    const statusFailure = async () => {
      if (typeof store.verifyFencingToken === "function") {
        const fenceAfter = await store.verifyFencingToken(
          statusMatch[1],
          body.fencingToken,
          { operation: "status", runnerId: body.runnerId },
        );
        if (!fenceAfter.ok) {
          if (fenceAfter.status === 404)
            return json(
              { error: "run not found or not assigned to this runner" },
              404,
            );
          return fencingErrorResponse(fenceAfter);
        }
      }
      const existing = await store.getRun(statusMatch[1]);
      if (existing && isLostRunForRunner(existing, body.runnerId))
        return json({ error: lostAuthorityMessage(existing) }, 409);
      return json(
        { error: "run not found or not assigned to this runner" },
        404,
      );
    };
    let consumption: ConsumptionObservation | undefined;
    if (body.consumption !== undefined) {
      const parsed = parseConsumptionObservation(body.consumption);
      if (!parsed.ok) {
        return json(
          { error: parsed.errors.join("; "), errors: parsed.errors },
          400,
        );
      }
      consumption = parsed.value;
    }
    const token = env.FACTORY_GITHUB_TOKEN;
    const statusKnownSecrets = evaluationKnownSecrets;
    const sanitizedResult =
      body.result === undefined
        ? undefined
        : (sanitizeJsonValue(body.result, statusKnownSecrets) as Record<
            string,
            unknown
          >);
    if (isPlainObject(sanitizedResult) && "failure" in sanitizedResult)
      delete sanitizedResult.failure;
    const sanitizedError =
      typeof body.error === "string"
        ? redactSensitiveText(body.error, statusKnownSecrets)
        : body.error;
    await runReconcile(ctx, "status");
    const currentRun = await store.getRun(statusMatch[1]);
    if (
      !currentRun ||
      currentRun.assignedRunner !== body.runnerId ||
      (currentRun.status !== "assigned" && currentRun.status !== "running") ||
      (status === "succeeded" && currentRun.status !== "running")
    ) {
      if (typeof store.verifyFencingToken === "function") {
        const fenceAfter = await store.verifyFencingToken(
          statusMatch[1],
          body.fencingToken,
          { operation: "status", runnerId: body.runnerId },
        );
        if (!fenceAfter.ok) {
          if (fenceAfter.status === 404)
            return json(
              { error: "run not found or not assigned to this runner" },
              404,
            );
          return fencingErrorResponse(fenceAfter);
        }
      }
      if (isLostRunForRunner(currentRun, body.runnerId))
        return json({ error: lostAuthorityMessage(currentRun) }, 409);
      return json(
        { error: "run not found or not assigned to this runner" },
        404,
      );
    }
    const consumptionOption = consumption ? { consumption } : {};
    if (status === "succeeded") {
      const captureContract = resolveRunCaptureContract(currentRun);
      if (captureContract) {
        const evidence =
          typeof store.listVisualEvidence === "function"
            ? await store.listVisualEvidence(currentRun.id)
            : [];
        const expectedBinding = await resolveRunVisualEvidenceBinding(
          store,
          currentRun,
        );
        const coverage = runVisualCaptureCoverage(
          captureContract,
          evidence,
          expectedBinding,
        );
        if (!coverage.ok) {
          const reasons = coverage.reasons;
          const missingScenarios = coverage.missing.map(
            (scenario) => scenario.scenario,
          );
          await recordVisualEvidenceRejectedEvent(store, {
            runId: currentRun.id,
            reasons,
            runnerId: body.runnerId,
            missingScenarios,
          });
          return json(
            {
              error: "visual capture rejected: missing-capture",
              reasons,
              missingScenarios,
            },
            422,
          );
        }
      }
    }
    if (url.searchParams.get("preflight") === "1") {
      if (!isTerminalRunStatus(status))
        return json({ error: "preflight requires terminal status" }, 400);
      try {
        await prepareTerminalRunContext(
          store,
          statusMatch[1],
          { status, result: sanitizedResult, error: sanitizedError },
          { env },
        );
        return json({ ok: true });
      } catch (error) {
        const reason = safeContextReason(error);
        await recordContextPackagingFailure(store, statusMatch[1], error);
        return json(
          { error: `context packaging failed: ${reason}`, reason },
          422,
        );
      }
    }
    if (isTerminalRunStatus(status)) {
      let prepared: Awaited<ReturnType<typeof prepareTerminalRunContext>>;
      try {
        prepared = await prepareTerminalRunContext(
          store,
          statusMatch[1],
          { status, result: sanitizedResult, error: sanitizedError },
          { env },
        );
      } catch (error) {
        const reason = safeContextReason(error);
        await recordContextPackagingFailure(store, statusMatch[1], error);
        if (status === "succeeded") {
          const failed = await store.updateRunStatus(statusMatch[1], "failed", {
            runnerId: body.runnerId,
            error: `context packaging failed: ${reason}`,
            fencingToken,
            ...consumptionOption,
          });
          if (!failed) return statusFailure();
          try {
            await decisionObservationRuntime.refresh(failed);
          } catch {
            // Observation audit must never interrupt Run finalization.
          }
          return json(
            { error: `context packaging failed: ${reason}`, reason },
            422,
          );
        }
        const fallback = await store.updateRunStatus(statusMatch[1], status, {
          result: sanitizedResult,
          error: sanitizedError,
          runnerId: body.runnerId,
          fencingToken,
          ...(consumption ? { consumption } : {}),
        });
        if (!fallback) return statusFailure();
        await publishTerminalSideEffects(ctx, fallback);
        return json(fallback);
      }
      const completeTerminal = (
        store as unknown as {
          completeTerminalRun?: (
            runId: string,
            input: {
              status: RunStatus;
              runnerId: string;
              result?: Record<string, unknown>;
              error?: string;
              fencingToken?: number;
              consumption?: ConsumptionObservation;
              context: {
                mode: "persist" | "finalize";
                content: string;
                checksum: string;
                version: number;
                previousChecksum?: string;
                maxBytes?: number;
              };
            },
          ) => Promise<Awaited<ReturnType<typeof store.updateRunStatus>>>;
        }
      ).completeTerminalRun;
      if (typeof completeTerminal === "function") {
        try {
          const completed = await completeTerminal.call(store, statusMatch[1], {
            status,
            runnerId: body.runnerId,
            result: sanitizedResult,
            error: sanitizedError,
            fencingToken,
            ...(consumption ? { consumption } : {}),
            context: {
              mode: prepared.mode,
              content: prepared.content,
              checksum: prepared.checksum,
              version: prepared.version,
              ...(prepared.previousChecksum !== undefined
                ? { previousChecksum: prepared.previousChecksum }
                : {}),
              maxBytes: prepared.maxBytes,
            },
          });
          if (!completed) return statusFailure();
          await publishTerminalSideEffects(ctx, completed);
          return json(completed);
        } catch (error) {
          const reason = safeContextReason(error);
          await recordContextPackagingFailure(store, statusMatch[1], error);
          if (status === "succeeded") {
            const failed = await store.updateRunStatus(
              statusMatch[1],
              "failed",
              {
                runnerId: body.runnerId,
                error: `context packaging failed: ${reason}`,
                fencingToken,
                ...consumptionOption,
              },
            );
            if (!failed) return statusFailure();
            try {
              await decisionObservationRuntime.refresh(failed);
            } catch {
              // Observation audit must never interrupt Run finalization.
            }
            return json(
              { error: `context packaging failed: ${reason}`, reason },
              422,
            );
          }
          const fallback = await store.updateRunStatus(statusMatch[1], status, {
            result: sanitizedResult,
            error: sanitizedError,
            runnerId: body.runnerId,
            fencingToken,
            ...(consumption ? { consumption } : {}),
          });
          if (!fallback) return statusFailure();
          await publishTerminalSideEffects(ctx, fallback);
          return json(fallback);
        }
      }
      if (status === "succeeded") {
        const updated = await store.updateRunStatus(statusMatch[1], status, {
          result: sanitizedResult,
          error: sanitizedError,
          runnerId: body.runnerId,
          fencingToken,
          ...(consumption ? { consumption } : {}),
        });
        if (!updated) return statusFailure();
        try {
          if (prepared.mode === "finalize") {
            await store.finalizeRunContext(statusMatch[1], {
              content: prepared.content,
              checksum: prepared.checksum,
              version: prepared.version,
              previousChecksum: prepared.previousChecksum!,
              maxBytes: prepared.maxBytes,
            });
          } else {
            await store.persistRunContext(statusMatch[1], {
              content: prepared.content,
              checksum: prepared.checksum,
              version: prepared.version,
              maxBytes: prepared.maxBytes,
              packagedStatus: "succeeded",
            });
          }
        } catch (error) {
          const reason = safeContextReason(error);
          await recordContextPackagingFailure(store, statusMatch[1], error);
          await store.updateRunStatus(statusMatch[1], "failed", {
            runnerId: body.runnerId,
            error: `context packaging failed: ${reason}`,
            fencingToken,
            ...consumptionOption,
          });
          return json(
            { error: `context packaging failed: ${reason}`, reason },
            422,
          );
        }
        await publishTerminalSideEffects(ctx, updated);
        return json(updated);
      }
      const run = await store.updateRunStatus(statusMatch[1], status, {
        result: sanitizedResult,
        error: sanitizedError,
        runnerId: body.runnerId,
        fencingToken,
        ...(consumption ? { consumption } : {}),
      });
      if (!run) return statusFailure();
      await packageTerminalContext(store, run.id, { env });
      await publishTerminalSideEffects(ctx, run);
      return json(run);
    }
    const run = await store.updateRunStatus(statusMatch[1], status, {
      result: sanitizedResult,
      error: sanitizedError,
      runnerId: body.runnerId,
      fencingToken,
      ...(consumption ? { consumption } : {}),
    });
    if (!run) return statusFailure();
    if (status === "running") {
      try {
        await ensureRunContext(store, run.id, { env });
      } catch (error) {
        const reason = safeContextReason(error);
        await store.updateRunStatus(run.id, "failed", {
          runnerId: body.runnerId,
          error: `context packaging failed: ${reason}`,
          fencingToken,
          ...consumptionOption,
        });
        await recordContextPackagingFailure(store, run.id, error);
        return json({ error: "context packaging failed", reason }, 422);
      }
    }
    await publishTerminalSideEffects(ctx, run);
    return json(run);
  }

  const requeueMatch = path.match(/^\/api\/runs\/([^/]+)\/requeue$/);
  if (requeueMatch && request.method === "POST") {
    const rawBody = await request.json().catch(() => ({}));
    const body = isPlainObject(rawBody) ? rawBody : {};
    const runForRetry = await store.getRun(requeueMatch[1]);
    let preparedRetry: RetryBlockedRunPreparedInput = {};
    let retryActiveOutcome: ActiveDecisionOutcome | null = null;
    let retryGeneratedId: string | null = null;
    if (runForRetry && runForRetry.status === "blocked") {
      const recursion = await evaluateDerivedRunTriggerRejection({
        store,
        env,
        run: runForRetry,
        relation: "retry",
        actorId:
          isPlainObject(body.actor) && typeof body.actor.id === "string"
            ? body.actor.id
            : "human",
        surface:
          isPlainObject(body.actor) && typeof body.actor.surface === "string"
            ? body.actor.surface
            : "api",
        knownSecrets: evaluationKnownSecrets,
        operationInput: isPlainObject(body.input) ? body.input : body,
        recommendation: body.recommendation,
        confirmation: body.confirmation,
      });
      if (recursion.rejected) {
        return json(recursion.body, recursion.status as 409);
      }
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(runForRetry.projectId)
          : null;
      const classification = classifyTicket({
        title: runForRetry.ticketRef,
        body: runForRetry.prompt,
      });
      const generatedId = crypto.randomUUID();
      const prepared = await prepareRunDecisionSelection({
        runtime: decisionObservationRuntime,
        project,
        run: lineageDecisionRunFacts(
          runForRetry,
          project,
          generatedId,
          runForRetry.prompt,
          classification,
        ),
        classification,
        explicitModelTier: false,
      });
      retryActiveOutcome = prepared.activeOutcome;
      retryGeneratedId = generatedId;
      preparedRetry = {
        id: generatedId,
        classification: prepared.classification,
        modelTier: prepared.modelTier,
        ...(body.missionId !== undefined
          ? { missionId: body.missionId as string | null }
          : {}),
      };
    }
    const result = await executeOperation({
      store,
      env,
      body: { ...body, kind: "retry-blocked-run" },
      defaultSurface: "api",
      pathRunId: requeueMatch[1],
      preparedRetry,
      knownSecrets: evaluationKnownSecrets,
    });
    if (result.status === 201 || result.status === 200) {
      const successor = result.body.run as RunRecord | null;
      if (successor) {
        try {
          if (retryActiveOutcome && successor.id === retryGeneratedId) {
            await recordRunDecisionHistory(
              decisionObservationRuntime,
              successor,
              retryActiveOutcome,
            );
          } else {
            await decisionObservationRuntime.start(successor);
          }
        } catch {
          // Decision observation is best effort for legacy retry.
        }
      }
      return json(successor, 200);
    }
    return json(result.body, result.status);
  }

  const respondMatch = path.match(/^\/api\/runs\/([^/]+)\/respond$/);
  if (respondMatch && request.method === "POST") {
    const rawBody = await request.json().catch(() => ({}));
    if (
      isPlainObject(rawBody) &&
      rawBody.reason === undefined &&
      rawBody.content === undefined &&
      typeof rawBody.response === "string"
    ) {
      const body = rawBody as { response?: unknown; author?: unknown };
      if (typeof body.response !== "string" || !body.response.trim()) {
        return json({ error: "response is required" }, 400);
      }
      const forbiddenResponse = findForbiddenRunContextContent({
        response: body.response,
      });
      if (forbiddenResponse.length > 0)
        return forbiddenInputResponse(forbiddenResponse);
      const run = await store.getRun(respondMatch[1]);
      if (!run) return json({ error: "run not found" }, 404);
      if (run.task === "ratchet") {
        return json(
          {
            error:
              "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
            decision: "blocked",
          },
          400,
        );
      }
      if (run.status !== "blocked") {
        return json(
          { error: "only blocked runs can receive a human response" },
          409,
        );
      }
      const recursion = await evaluateDerivedRunTriggerRejection({
        store,
        env,
        run,
        relation: "response",
        actorId:
          typeof body.author === "string" && body.author.trim()
            ? redactSensitiveText(body.author.trim(), evaluationKnownSecrets)
            : "human",
        surface: "api",
        knownSecrets: evaluationKnownSecrets,
        operationInput: { runId: run.id },
      });
      if (recursion.rejected) {
        return json(recursion.body, recursion.status as 409);
      }
      const context = await inspectBlockedRunContext(store, run, { env });
      if (!context.available) {
        return json(
          {
            error: "previous run context unavailable",
            reason: context.reason,
          },
          409,
        );
      }
      const responseText = redactSensitiveText(
        body.response,
        evaluationKnownSecrets,
      );
      const { identity, digest } = computeResponseTriggerIdentity({
        repository: run.issueRepository,
        issueNumber: run.issueNumber,
        previousRunId: run.id,
        response: body.response,
      });
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(run.projectId)
          : null;
      const prompt = `${run.prompt}\n\nHuman response:\n${responseText}`;
      const classification = classifyTicket({
        title: run.ticketRef,
        body: prompt,
      });
      const runId = crypto.randomUUID();
      const prepared = await prepareRunDecisionSelection({
        runtime: decisionObservationRuntime,
        project,
        run: lineageDecisionRunFacts(
          run,
          project,
          runId,
          prompt,
          classification,
        ),
        classification,
        explicitModelTier: false,
      });
      let created: Awaited<ReturnType<typeof store.acceptHumanResponse>>;
      try {
        created = await store.acceptHumanResponse({
          projectId: run.projectId,
          previousRunId: run.id,
          response: responseText,
          author:
            typeof body.author === "string" && body.author.trim()
              ? redactSensitiveText(body.author.trim(), evaluationKnownSecrets)
              : "human",
          identity,
          stateDigest: digest,
          repository: run.issueRepository,
          issueNumber: run.issueNumber,
          issueId: run.issueId,
          issueAuthor: run.issueAuthor,
          runId,
          classification: prepared.classification,
          modelTier: prepared.modelTier,
          surface: "api",
          knownSecrets: evaluationKnownSecrets,
        });
      } catch (error) {
        if (error instanceof StoreError && error.code === "lineage-conflict")
          return json(
            {
              error: "another human response is still pending for this run",
            },
            409,
          );
        throw error;
      }
      if (!created) {
        return json(
          { error: "only blocked runs can receive a human response" },
          409,
        );
      }
      if (created.status === "rejected") {
        return json(
          {
            error: "recursive self-maintenance trigger rejected",
            reason: created.reason,
            origin: created.origin,
            lineage: created.lineage,
            decision: "blocked",
            ...(created.operation ? { operation: created.operation } : {}),
          },
          409,
        );
      }
      const successor =
        created.run ??
        (created.runId ? await store.getRun(created.runId) : null);
      if (!successor) return json({ error: "successor run unavailable" }, 409);
      if (successor.id === runId) {
        await recordRunDecisionHistory(
          decisionObservationRuntime,
          successor,
          prepared.activeOutcome,
        );
      } else {
        await decisionObservationRuntime.start(successor);
      }
      return json(successor, created.status === "accepted" ? 201 : 200);
    }
    const body = isPlainObject(rawBody) ? rawBody : {};
    const runForResponse = await safeGetRun(store, respondMatch[1]);
    if (runForResponse) {
      const recursion = await evaluateDerivedRunTriggerRejection({
        store,
        env,
        run: runForResponse,
        relation: "response",
        actorId:
          typeof body.author === "string" && body.author.trim()
            ? redactSensitiveText(body.author.trim(), evaluationKnownSecrets)
            : "human",
        surface: "api",
        knownSecrets: evaluationKnownSecrets,
        operationInput: isPlainObject(body.input) ? body.input : body,
        recommendation: body.recommendation,
        confirmation: body.confirmation,
      });
      if (recursion.rejected) {
        return json(recursion.body, recursion.status as 409);
      }
    }
    let result;
    try {
      result = await executeOperation({
        store,
        env,
        body: { ...body, kind: "respond-to-blocked" },
        defaultSurface: "api",
        pathRunId: respondMatch[1],
        knownSecrets: evaluationKnownSecrets,
      });
    } catch (error) {
      if (error instanceof StoreError && error.code === "lineage-conflict")
        return json(
          {
            error: "another human response is still pending for this run",
          },
          409,
        );
      throw error;
    }
    if (result.status === 201 || result.status === 200) {
      return json(result.body.run, result.status);
    }
    return json(result.body, result.status);
  }

  const eventMatch = path.match(/^\/api\/runs\/([^/]+)\/events$/);
  if (eventMatch && request.method === "POST") {
    const body = (await request.json()) as {
      type?: unknown;
      data?: unknown;
      idempotencyKey?: unknown;
      runnerId?: unknown;
      fencingToken?: unknown;
    };
    if (typeof body.type === "string" && body.type.startsWith("resource."))
      return json(
        { error: "resource events are generated by the orchestrator" },
        400,
      );
    if (typeof body.type !== "string" || !RUNNER_EVENT_TYPES.has(body.type)) {
      return json({ error: "event type is not allowed for runners" }, 400);
    }
    if (body.data !== undefined && !isPlainObject(body.data)) {
      return json({ error: "event data must be an object" }, 400);
    }
    if (body.type.startsWith("fencing."))
      return json(
        { error: "fencing events are generated by the orchestrator" },
        400,
      );
    if (
      body.idempotencyKey !== undefined &&
      (typeof body.idempotencyKey !== "string" ||
        body.idempotencyKey.trim() === "")
    ) {
      return json({ error: "invalid idempotencyKey" }, 400);
    }
    if (
      body.runnerId !== undefined &&
      (typeof body.runnerId !== "string" || body.runnerId.trim() === "")
    ) {
      return json({ error: "runnerId must be a non-empty string" }, 400);
    }
    const eventData = sanitizeJsonValue(
      body.data ?? {},
      evaluationKnownSecrets,
    ) as Record<string, unknown>;
    if (body.type === "model.failed") {
      const model = parseModelSpecEntry(eventData.model);
      const rawReason =
        typeof eventData.reason === "string"
          ? eventData.reason.trim().toLowerCase()
          : "";
      const reason = LEGACY_MODEL_FAILURE_REASONS.has(rawReason)
        ? rawReason
        : null;
      // Classify only from closed structured evidence fields plus the
      // whitelisted legacy reason token, never from client-claimed causes.
      const environment = parseEnvironmentFacts(eventData.environment);
      const fallback = classifyFallbackCause({
        modelFailure: {
          model: model ?? null,
          reason,
          code: typeof eventData.code === "string" ? eventData.code : null,
          status:
            typeof eventData.status === "number" ? eventData.status : null,
          state: typeof eventData.state === "string" ? eventData.state : null,
          evidence: Array.isArray(eventData.evidence)
            ? eventData.evidence
            : null,
          evidenceSummary: Array.isArray(eventData.evidenceSummary)
            ? eventData.evidenceSummary
            : null,
          fallbackEvidence: Array.isArray(eventData.fallbackEvidence)
            ? eventData.fallbackEvidence
            : null,
        },
        ...(environment ? { environment } : {}),
      });
      const normalized: Record<string, unknown> = {};
      if (model) normalized.model = model;
      if (reason) normalized.reason = reason;
      if (fallback) {
        Object.assign(normalized, fallbackAuditFields(fallback));
        normalized.classifiedAt = fallback.classifiedAt;
      }
      for (const key of Object.keys(eventData)) delete eventData[key];
      Object.assign(eventData, normalized);
    }
    const idempotencyKey = body.idempotencyKey as string | undefined;
    if (RUNNER_CLEANUP_EVENT_TYPES.has(body.type)) {
      // Cleanup outcomes do not feed the run context and periodic sweeps
      // report them after the terminal transition, so an active assignment
      // is not required; the current holder and its token still are. The
      // idempotency key deduplicates retries.
      // Runs this Orchestrator never knew keep the legacy append-only path.
      if (
        typeof body.runnerId !== "string" &&
        (await store.getRun(eventMatch[1])) !== null
      )
        return json({ error: "runnerId is required" }, 400);
      if (typeof store.addFencedEvent === "function") {
        const outcome = await store.addFencedEvent({
          runId: eventMatch[1],
          type: body.type,
          data: eventData,
          idempotencyKey,
          runnerId: body.runnerId,
          fencingToken: body.fencingToken,
        });
        if (!outcome.ok) return fencingErrorResponse(outcome);
      } else {
        await store.addEvent(
          eventMatch[1],
          body.type,
          eventData,
          idempotencyKey,
        );
      }
      await decisionObservationRuntime.refreshForRunId(eventMatch[1], {
        cleanupEvent: eventData,
      });
      return json({ ok: true }, 201);
    }
    const currentRun = await store.getRun(eventMatch[1]);
    if (!currentRun) return json({ error: "run not found" }, 404);
    if (typeof body.runnerId !== "string" || !body.runnerId.trim()) {
      return json({ error: "runnerId is required" }, 400);
    }
    const runnerId = body.runnerId;
    // Terminal contexts are rebuilt from these events, so only the
    // assigned runner of an active run may append them.
    if (!isActiveRun(currentRun) || currentRun.assignedRunner !== runnerId) {
      if (isLostRunForRunner(currentRun, runnerId))
        return json({ error: lostAuthorityMessage(currentRun) }, 409);
      return json({ error: "inactive assignment" }, 409);
    }
    if (
      EXECUTION_PROGRESS_EVENT_TYPES.has(body.type) &&
      typeof store.confirmExecutionEventProgress === "function"
    ) {
      const tokenMissing =
        body.fencingToken === undefined || body.fencingToken === null;
      if (tokenMissing) {
        if (currentRun.status !== "running") {
          return json({ error: "inactive assignment" }, 409);
        }
        await runReconcile(ctx, "event");
        const refreshed = await store.getRun(eventMatch[1]);
        if (isLostRunForRunner(refreshed, runnerId))
          return json({ error: lostAuthorityMessage(refreshed) }, 409);
      }
      const renewal = await store.confirmExecutionEventProgress(
        eventMatch[1],
        runnerId,
        {
          type: body.type,
          data: eventData,
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        body.fencingToken,
      );
      if (renewal.status === "fencing-rejected")
        return fencingErrorResponse({
          status: fencingRejectionStatus(renewal.reason),
          error: renewal.error,
          reason: renewal.reason,
          currentFencingToken: renewal.currentFencingToken,
          currentRunnerId: renewal.currentRunnerId,
        });
      if (renewal.status === "lost")
        return json(
          { error: renewal.error ?? RESOURCE_AUTHORITY_LOST_MESSAGE },
          409,
        );
      if (renewal.status === "inactive")
        return json({ error: "inactive assignment" }, 409);
      if (renewal.status === "stale-progress")
        return json({ error: "stale or duplicate progress" }, 409);
      if (renewal.status !== "renewed" && renewal.status !== "no-resources")
        return json({ error: "execution event authority unavailable" }, 409);
      return json(
        {
          ok: true,
          progressSeq: "progressSeq" in renewal ? renewal.progressSeq : null,
        },
        201,
      );
    }
    if (
      typeof store.addFencedEvent === "function" &&
      typeof store.verifyFencingToken === "function"
    ) {
      const eventOutcome = await store.addFencedEvent({
        runId: eventMatch[1],
        type: body.type,
        data: eventData,
        idempotencyKey,
        runnerId,
        fencingToken: body.fencingToken,
      });
      if (!eventOutcome.ok) return fencingErrorResponse(eventOutcome);
      if (body.type.startsWith("cleanup.")) {
        await decisionObservationRuntime.refreshForRunId(eventMatch[1], {
          cleanupEvent: eventData,
        });
      }
      return json({ ok: true, progressSeq: null }, 201);
    }
    if (typeof store.addRunnerEvent === "function") {
      const recorded = await store.addRunnerEvent(
        eventMatch[1],
        runnerId,
        body.type,
        eventData,
      );
      if (!recorded) return json({ error: "inactive assignment" }, 409);
      return json({ ok: true, progressSeq: null }, 201);
    }
    await store.addEvent(eventMatch[1], body.type, eventData, idempotencyKey);
    if (body.type.startsWith("cleanup.")) {
      await decisionObservationRuntime.refreshForRunId(eventMatch[1], {
        cleanupEvent: eventData,
      });
    }
    return json({ ok: true, progressSeq: null }, 201);
  }

  return null;
}
