import {
  isPlainObject,
  parseAttemptUsageReport,
  WRITE_TASKS,
} from "@software-factory/core";
import {
  acceptanceProofsForRun,
  acceptanceReviewFacts,
  buildAcceptanceAudit,
  evaluateAcceptanceForRun,
  loadAcceptanceVisualContext,
} from "../acceptance";
import {
  executeEnvironmentPublicationOperation,
  getEnvironmentPublicationRecord,
} from "../environment-publication";
import { json } from "../http";
import { executeIntegrationRequest } from "../integration-execution";
import { safeGetRun } from "../operation-shared";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { evaluateRunProofReadiness } from "../proofs";
import { PublicationRequestError, recordRunPublication } from "../publication";
import { runReconcile } from "../reconcile";
import { publishReviewVerdict } from "../review-publication";
import { ensureReviewScheduled } from "../reviews";
import {
  addRunToLineageContext,
  enrichReworkRecord,
  lineageForRun,
  loadReworkLineageContext,
  reworkForRun,
} from "../reworks";
import {
  fencingErrorResponse,
  isActiveRun,
  isLostRunForRunner,
  lostAuthorityMessage,
} from "../run-authority";
import {
  getLinkedReview,
  getLinkedValidation,
  getRunIntegrationRecord,
  listRunProofs,
  storeGetRunPublication,
  validationEventSummaryFor,
} from "../run-views";
import { selectionDecisionFromRun, selectionExplanation } from "../selection";
import {
  executeSelfMaintenanceDecisionOperation,
  loadSelfMaintenanceState,
} from "../self-maintenance";
import { aggregateUsageRecords, summarizeUsageRecords } from "../usage";
import {
  ensureIntegrationValidationScheduled,
  ensureValidationForReviewRun,
  integrationProofsForRun,
  validationFacts,
} from "../validations";
import {
  buildVisualReviewContextView,
  getLinkedVisualReview,
} from "../visual-review";

export async function handleDeliveryRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, env, githubAdapter, evaluationKnownSecrets } = ctx;
  const { request, path } = call;

  const publicationMatch = path.match(/^\/api\/runs\/([^/]+)\/publication$/);
  if (publicationMatch && request.method === "GET") {
    const run = await store.getRun(publicationMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const publication = await storeGetRunPublication(store, run.id);
    return publication
      ? json(publication)
      : json({ error: "publication not found" }, 404);
  }
  if (publicationMatch && request.method === "POST") {
    const run = await store.getRun(publicationMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const body = (await request.json()) as Record<string, unknown>;
    if (
      typeof body.runnerId !== "string" ||
      run.assignedRunner !== body.runnerId ||
      !isActiveRun(run)
    )
      return json(
        { error: "run not found or not assigned to this runner" },
        404,
      );
    const project = await store.getProject(run.projectId);
    if (!project) return json({ error: "project not found" }, 404);
    try {
      const record = await recordRunPublication(store, run, project, body, env);
      return json(record);
    } catch (error) {
      if (error instanceof PublicationRequestError)
        return json({ error: error.message }, error.status);
      throw error;
    }
  }

  const runReviewMatch = path.match(/^\/api\/runs\/([^/]+)\/review$/);
  if (runReviewMatch && request.method === "GET") {
    const existingRun = await store.getRun(runReviewMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    let review = await getLinkedReview(ctx, existingRun.id);
    if (
      existingRun.status === "succeeded" &&
      WRITE_TASKS.includes(existingRun.task)
    ) {
      try {
        const ensured = await ensureReviewScheduled(store, existingRun.id, env);
        if (ensured) review = ensured;
      } catch {
        // Review scheduling is retried idempotently on the next read.
      }
    }
    if (!review) return json({ error: "review not found" }, 404);
    if (review.status === "approved" || review.status === "findings") {
      const reviewRunRecord = await store.getRun(review.reviewRunId);
      if (reviewRunRecord) {
        try {
          await publishReviewVerdict({
            store,
            adapter: githubAdapter,
            reviewRun: reviewRunRecord,
            env,
          });
        } catch {
          // Review publication is retried idempotently on later reads.
        }
      }
    }
    if (review.status === "approved" && review.verdict === "approved") {
      try {
        await ensureValidationForReviewRun(store, review.reviewRunId, env);
      } catch {
        // Validation scheduling is retried idempotently on later reads.
      }
    }
    const reviewPublication =
      typeof store.getReviewPublication === "function"
        ? await store.getReviewPublication(review.reviewRunId)
        : null;
    const reviewValidation = await getLinkedValidation(ctx, review.sourceRunId);
    const reviewLineageContext = await loadReworkLineageContext(store);
    addRunToLineageContext(reviewLineageContext, existingRun);
    const reviewRework = reworkForRun(reviewLineageContext, {
      ...existingRun,
      task: "automated-review",
    });
    const linkedVisualReview = await getLinkedVisualReview(
      store,
      review.reviewRunId,
    );
    const sourceRunForVisual = await store.getRun(review.sourceRunId);
    const visualReviewContext = sourceRunForVisual
      ? await buildVisualReviewContextView(store, sourceRunForVisual)
      : null;
    return json({
      ...review,
      visualReview: linkedVisualReview,
      visualReviewContext,
      publication: reviewPublication,
      validation: reviewValidation,
      rework: reviewRework
        ? enrichReworkRecord(reviewLineageContext, reviewRework)
        : null,
      lineage: lineageForRun(reviewLineageContext, existingRun.id),
    });
  }

  const runVisualReviewMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-review$/,
  );
  if (runVisualReviewMatch && request.method === "GET") {
    const existingRun = await store.getRun(runVisualReviewMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    let visualReview = await getLinkedVisualReview(store, existingRun.id);
    if (
      !visualReview &&
      existingRun.status === "succeeded" &&
      WRITE_TASKS.includes(existingRun.task) &&
      typeof store.getRunReviewForRun === "function"
    ) {
      try {
        await ensureReviewScheduled(store, existingRun.id, env);
        visualReview = await getLinkedVisualReview(store, existingRun.id);
      } catch {
        // Visual review scheduling is retried idempotently on later reads.
      }
    }
    if (!visualReview) return json({ error: "visual review not found" }, 404);
    return json(visualReview);
  }

  const runLineageMatch = path.match(/^\/api\/runs\/([^/]+)\/lineage$/);
  if (runLineageMatch && request.method === "GET") {
    const existingRun = await store.getRun(runLineageMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    const context = await loadReworkLineageContext(store);
    addRunToLineageContext(context, existingRun);
    return json(
      lineageForRun(context, existingRun.id) ?? {
        runId: existingRun.id,
        rootRunId: null,
        attempts: { used: 0, max: 0, exhausted: false },
        steps: [],
      },
    );
  }

  const runReworkMatch = path.match(/^\/api\/runs\/([^/]+)\/rework$/);
  if (runReworkMatch && request.method === "GET") {
    const existingRun = await store.getRun(runReworkMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    const context = await loadReworkLineageContext(store);
    addRunToLineageContext(context, existingRun);
    const rework = reworkForRun(context, existingRun);
    if (!rework) return json({ error: "rework not found" }, 404);
    return json({
      ...enrichReworkRecord(context, rework),
      lineage: lineageForRun(context, existingRun.id),
    });
  }

  const runValidationMatch = path.match(/^\/api\/runs\/([^/]+)\/validation$/);
  if (runValidationMatch && request.method === "GET") {
    const existingRun = await store.getRun(runValidationMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    await runReconcile(ctx, "run-validation");
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    try {
      if (run.task === "automated-review")
        await ensureValidationForReviewRun(store, run.id, env);
      else await ensureIntegrationValidationScheduled(store, run.id, { env });
    } catch {
      // Validation scheduling is retried idempotently on later reads.
    }
    const validation = await getLinkedValidation(ctx, run.id);
    if (!validation) return json({ error: "validation not found" }, 404);
    return json(validation);
  }

  const runProofsMatch = path.match(/^\/api\/runs\/([^/]+)\/proofs$/);
  if (runProofsMatch && request.method === "GET") {
    const existingRun = await store.getRun(runProofsMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    await runReconcile(ctx, "run-proofs");
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    try {
      await ensureIntegrationValidationScheduled(store, run.id, { env });
    } catch {
      // Validation scheduling is retried idempotently on later reads.
    }
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(run.projectId)
        : null;
    const publication = await storeGetRunPublication(store, run.id);
    const proofs = await listRunProofs(ctx, run.id);
    const linkedReview = await getLinkedReview(ctx, run.id);
    const reviewProofs =
      linkedReview && linkedReview.reviewRunId !== run.id
        ? await listRunProofs(ctx, linkedReview.reviewRunId)
        : [];
    const acceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs,
    });
    const validation = await getLinkedValidation(ctx, run.id);
    const validationProofs =
      validation && validation.validationRunId !== run.id
        ? await listRunProofs(ctx, validation.validationRunId)
        : [];
    const integrationProofs = integrationProofsForRun({
      runId: run.id,
      runProofs: proofs,
      validation,
      validationProofs,
      linkedReview,
      reviewProofs,
    });
    const lineageContext = await loadReworkLineageContext(store);
    addRunToLineageContext(lineageContext, run);
    const integrationRecord = await getRunIntegrationRecord(ctx, run.id);
    const environmentPublicationRecord = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const visualContext = await loadAcceptanceVisualContext(store, run);
    const acceptance = {
      ...evaluateAcceptanceForRun({
        run,
        project,
        proofs: acceptanceProofs,
        linkedReview,
        publication,
        integration: integrationRecord,
        environmentPublication: environmentPublicationRecord,
        captureContract: visualContext.captureContract,
        visualReview: visualContext.visualReview,
        currentReferences: visualContext.currentReferences,
        persistedEvidence: visualContext.persistedEvidence,
        knownSecrets: [env.FACTORY_GITHUB_TOKEN],
        verificationMode: visualContext.verificationMode,
      }),
      audit: buildAcceptanceAudit({
        run,
        project,
        proofs: acceptanceProofs,
        linkedReview,
        publication,
        lineage: lineageContext,
        knownSecrets: evaluationKnownSecrets,
      }),
    };
    const proofsSelfMaintenance = await loadSelfMaintenanceState({
      store,
      run,
      project,
      env,
      knownSecrets: evaluationKnownSecrets,
      linkedReview,
      reviewProofs,
      publication,
    });
    return json({
      runId: run.id,
      projectId: run.projectId,
      base: project?.baseSnapshot ?? null,
      proofs,
      validation,
      integrationRecord,
      environmentPublicationRecord,
      acceptance,
      integration: evaluateRunProofReadiness({
        run,
        project,
        proofs: integrationProofs,
        publication,
        mode: "integration",
        review: acceptanceReviewFacts(linkedReview),
        validation: validationFacts(validation),
        requireReviewProof: WRITE_TASKS.includes(run.task),
      }),
      selfMaintenance: proofsSelfMaintenance,
    });
  }

  const environmentPublicationMatch = path.match(
    /^\/api\/runs\/([^/]+)\/environment-publication$/,
  );
  if (environmentPublicationMatch && request.method === "GET") {
    const existingRun = await store.getRun(environmentPublicationMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    await runReconcile(ctx, "run-environment-publication");
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(run.projectId)
        : null;
    const publication = await storeGetRunPublication(store, run.id);
    const proofs = await listRunProofs(ctx, run.id);
    const linkedReview = await getLinkedReview(ctx, run.id);
    const acceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs:
        linkedReview && linkedReview.reviewRunId !== run.id
          ? await listRunProofs(ctx, linkedReview.reviewRunId)
          : [],
    });
    const integrationRecord = await getRunIntegrationRecord(ctx, run.id);
    const environmentPublicationRecord = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const visualContext = await loadAcceptanceVisualContext(store, run);
    const acceptance = evaluateAcceptanceForRun({
      run,
      project,
      proofs: acceptanceProofs,
      linkedReview,
      publication,
      integration: integrationRecord,
      environmentPublication: environmentPublicationRecord,
      captureContract: visualContext.captureContract,
      visualReview: visualContext.visualReview,
      currentReferences: visualContext.currentReferences,
      persistedEvidence: visualContext.persistedEvidence,
      knownSecrets: [env.FACTORY_GITHUB_TOKEN],
      verificationMode: visualContext.verificationMode,
    });
    return json({
      runId: run.id,
      projectId: run.projectId,
      base: project?.baseSnapshot ?? null,
      proofs,
      acceptance,
      environmentPublicationRecord,
    });
  }
  if (environmentPublicationMatch && request.method === "POST") {
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const result = await executeEnvironmentPublicationOperation({
      store,
      env,
      body: isPlainObject(body) ? body : {},
      defaultSurface: "api",
      pathRunId: environmentPublicationMatch[1],
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  const runIntegrationGetMatch = path.match(
    /^\/api\/runs\/([^/]+)\/integration$/,
  );
  if (runIntegrationGetMatch && request.method === "GET") {
    const existingRun = await store.getRun(runIntegrationGetMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    await runReconcile(ctx, "run-integration");
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(run.projectId)
        : null;
    const publication = await storeGetRunPublication(store, run.id);
    const proofs = await listRunProofs(ctx, run.id);
    const linkedReview = await getLinkedReview(ctx, run.id);
    const reviewProofs =
      linkedReview && linkedReview.reviewRunId !== run.id
        ? await listRunProofs(ctx, linkedReview.reviewRunId)
        : [];
    const validation = await getLinkedValidation(ctx, run.id);
    const validationProofs =
      validation && validation.validationRunId !== run.id
        ? await listRunProofs(ctx, validation.validationRunId)
        : [];
    const integrationProofs = integrationProofsForRun({
      runId: run.id,
      runProofs: proofs,
      validation,
      validationProofs,
      linkedReview,
      reviewProofs,
    });
    const integrationRecord = await getRunIntegrationRecord(ctx, run.id);
    const acceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs,
    });
    const environmentPublicationRecord = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const visualContext = await loadAcceptanceVisualContext(store, run);
    const acceptance = evaluateAcceptanceForRun({
      run,
      project,
      proofs: acceptanceProofs,
      linkedReview,
      publication,
      integration: integrationRecord,
      environmentPublication: environmentPublicationRecord,
      captureContract: visualContext.captureContract,
      visualReview: visualContext.visualReview,
      currentReferences: visualContext.currentReferences,
      persistedEvidence: visualContext.persistedEvidence,
      knownSecrets: [env.FACTORY_GITHUB_TOKEN],
      verificationMode: visualContext.verificationMode,
    });
    return json({
      runId: run.id,
      projectId: run.projectId,
      base: project?.baseSnapshot ?? null,
      proofs,
      validation,
      integrationRecord,
      environmentPublicationRecord,
      acceptance,
      integration: evaluateRunProofReadiness({
        run,
        project,
        proofs: integrationProofs,
        publication,
        mode: "integration",
        review: acceptanceReviewFacts(linkedReview),
        validation: validationFacts(validation),
        requireReviewProof: WRITE_TASKS.includes(run.task),
      }),
    });
  }

  const promotionMatch = path.match(
    /^\/api\/runs\/([^/]+)\/(promotion|promote-dev-to-main)$/,
  );
  if (promotionMatch && request.method === "POST") {
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const result = await executeIntegrationRequest(ctx, {
      runId: promotionMatch[1],
      body: isPlainObject(body) ? body : {},
      defaultSurface: "api",
      kindOverride: "promote-dev-to-main",
    });
    return json(result.body, result.status);
  }

  const decisionMatch = path.match(
    /^\/api\/runs\/([^/]+)\/(acceptance|integration)$/,
  );
  if (decisionMatch && request.method === "POST") {
    const mode = decisionMatch[2] as "acceptance" | "integration";
    if (mode === "integration") {
      let body: unknown = {};
      try {
        body = await request.json();
      } catch {
        body = {};
      }
      const result = await executeIntegrationRequest(ctx, {
        runId: decisionMatch[1],
        body: isPlainObject(body) ? body : {},
        defaultSurface: "api",
      });
      return json(result.body, result.status);
    }
    const existingRun = await store.getRun(decisionMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    const reconcileOutcome = await runReconcile(ctx, mode, {
      forceBase: true,
      projectId: existingRun.projectId,
    });
    const baseObservation = reconcileOutcome.baseObservations.get(
      existingRun.projectId,
    );
    const baseObserved = baseObservation?.ok === true;
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(run.projectId)
        : null;
    const currentProject = baseObserved ? project : null;
    const publication = await storeGetRunPublication(store, run.id);
    const proofs = await listRunProofs(ctx, run.id);
    const validation = await getLinkedValidation(ctx, run.id);
    const integrationRecord = await getRunIntegrationRecord(ctx, run.id);
    const environmentPublicationRecord = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const linkedReview = await getLinkedReview(ctx, run.id);
    const reviewProofs =
      linkedReview && linkedReview.reviewRunId !== run.id
        ? await listRunProofs(ctx, linkedReview.reviewRunId)
        : [];
    const evaluatedProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs,
    });
    const lineageContext = await loadReworkLineageContext(store);
    addRunToLineageContext(lineageContext, run);
    const visualContext = await loadAcceptanceVisualContext(store, run);
    const decision = evaluateAcceptanceForRun({
      run,
      project: currentProject,
      proofs: evaluatedProofs,
      linkedReview,
      publication,
      integration: integrationRecord,
      environmentPublication: environmentPublicationRecord,
      captureContract: visualContext.captureContract,
      visualReview: visualContext.visualReview,
      currentReferences: visualContext.currentReferences,
      persistedEvidence: visualContext.persistedEvidence,
      knownSecrets: [env.FACTORY_GITHUB_TOKEN],
      verificationMode: visualContext.verificationMode,
    });
    const audit = buildAcceptanceAudit({
      run,
      project: currentProject,
      proofs: evaluatedProofs,
      linkedReview,
      publication,
      lineage: lineageContext,
      knownSecrets: evaluationKnownSecrets,
    });
    const state = decision.state;
    const stateLabel = decision.stateLabel;
    const validationEventSummary = validationEventSummaryFor(ctx, validation);
    const visualReviewGate = decision.visualReview ?? null;
    const visualReviewKey = visualReviewGate
      ? `${visualReviewGate.validity ?? "none"}:${visualReviewGate.staleReason ?? "none"}:${visualReviewGate.reasons.join("+")}`
      : "none";
    const response = {
      ...decision,
      accepted: decision.allowed,
      runId: run.id,
      proofs: evaluatedProofs,
      validation,
      integrationRecord,
      environmentPublicationRecord,
      base: baseObserved ? (project?.baseSnapshot ?? null) : null,
      ...(baseObserved
        ? {}
        : {
            baseObservation: {
              ok: false,
              error: baseObservation?.error ?? "project base unavailable",
            },
          }),
      audit,
      ...(visualReviewGate !== null ? { visualReview: visualReviewGate } : {}),
    };
    if (decision.allowed) {
      if (typeof store.addEvent === "function")
        await store.addEvent(
          run.id,
          "acceptance.granted",
          {
            runId: run.id,
            projectId: run.projectId,
            mode,
            baseRef: decision.currentBase?.ref ?? null,
            baseCommit: decision.currentBase?.commit ?? null,
            expectedEvaluatedCommit: decision.expectedEvaluatedCommit,
            proofIds: evaluatedProofs.map((proof) => proof.id),
            requiredKinds: decision.requiredKinds,
            validation: validationEventSummary,
            state,
            stateLabel,
            ...(visualReviewGate !== null
              ? { visualReview: visualReviewGate }
              : {}),
            audit,
            commit: audit.commit,
            producer: audit.producer,
            reviewer: audit.reviewer,
            reworkAuthor: audit.reworkAuthor,
            evidence: audit.evidence,
          },
          `acceptance:${run.id}:granted:${decision.currentBase?.ref ?? "none"}:${decision.currentBase?.commit ?? "none"}:${decision.expectedEvaluatedCommit ?? "none"}:${state ?? "none"}:${visualReviewKey}`,
        );
      return json(response, 200);
    }
    if (typeof store.addEvent === "function")
      await store.addEvent(
        run.id,
        "acceptance.refused",
        {
          runId: run.id,
          projectId: run.projectId,
          mode,
          state,
          stateLabel,
          reasons: decision.reasons,
          requiredAction: decision.requiredAction,
          missingKinds: decision.missingKinds,
          staleProofs: decision.staleProofs.map((stale) => ({
            id: stale.id,
            kind: stale.kind,
            reasons: stale.reasons,
            baseRef: stale.baseRef,
            baseCommit: stale.baseCommit,
            evaluatedCommit: stale.evaluatedCommit,
          })),
          baseRef: decision.currentBase?.ref ?? null,
          baseCommit: decision.currentBase?.commit ?? null,
          expectedEvaluatedCommit: decision.expectedEvaluatedCommit,
          validation: validationEventSummary,
          ...(visualReviewGate !== null
            ? { visualReview: visualReviewGate }
            : {}),
          audit,
        },
        `acceptance:${run.id}:refused:${decision.currentBase?.ref ?? "none"}:${decision.currentBase?.commit ?? "none"}:${decision.expectedEvaluatedCommit ?? "none"}:${decision.reasons.join("+")}:${decision.staleProofs.map((stale) => `${stale.kind}:${stale.reasons.join("+")}:${stale.baseCommit}:${stale.evaluatedCommit}`).join(",")}:${state ?? "none"}:${visualReviewKey}`,
      );
    return json(response, 409);
  }

  const runUsageMatch = path.match(/^\/api\/runs\/([^/]+)\/usage$/);
  if (runUsageMatch && request.method === "GET") {
    const run = await store.getRun(runUsageMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const records =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({ runId: run.id, latest: true })
        : [];
    return json({
      runId: run.id,
      projectId: run.projectId,
      missionId: run.missionId ?? null,
      records,
      summary: summarizeUsageRecords(records),
      aggregates: aggregateUsageRecords(records),
    });
  }
  if (runUsageMatch && request.method === "POST") {
    const runId = runUsageMatch[1]!;
    const body = (await request.json()) as unknown;
    if (!isPlainObject(body)) {
      return json({ error: "usage request must be an object" }, 400);
    }
    const extraUsageRequestFields = Object.keys(body).filter(
      (key) => !["runnerId", "fencingToken", "usage"].includes(key),
    );
    if (extraUsageRequestFields.length > 0) {
      return json(
        {
          error: `${extraUsageRequestFields.join(", ")} is not an allowed usage request field`,
        },
        400,
      );
    }
    if (typeof body.runnerId !== "string" || !body.runnerId.trim()) {
      return json({ error: "runnerId is required" }, 400);
    }
    const runnerId = body.runnerId.trim();
    let fencingToken: number | undefined;
    if (typeof store.verifyFencingToken === "function") {
      const fencingAuth = await store.verifyFencingToken(
        runId,
        body.fencingToken,
        { operation: "usage", runnerId },
      );
      if (!fencingAuth.ok) {
        if (fencingAuth.status === 404) {
          return json(
            { error: "run not found or not assigned to this runner" },
            404,
          );
        }
        return fencingErrorResponse(fencingAuth);
      }
      fencingToken = fencingAuth.fencingToken;
    } else if (
      typeof body.fencingToken === "number" &&
      Number.isFinite(body.fencingToken)
    ) {
      fencingToken = body.fencingToken;
    }
    if (fencingToken === undefined) {
      return json({ error: "fencingToken is required" }, 409);
    }
    const parsed = parseAttemptUsageReport(body.usage, evaluationKnownSecrets);
    if (!parsed.ok) {
      return json(
        { error: parsed.errors.join("; "), errors: parsed.errors },
        400,
      );
    }
    if (typeof store.recordAttemptUsage !== "function") {
      return json({ error: "usage unavailable" }, 409);
    }
    const outcome = await store.recordAttemptUsage({
      runId,
      runnerId,
      fencingToken,
      report: parsed.value,
    });
    if (outcome.status === "rejected") {
      if (outcome.reason === "inactive") {
        const currentRun =
          typeof store.getRun === "function" ? await store.getRun(runId) : null;
        if (isLostRunForRunner(currentRun, runnerId)) {
          return json({ error: lostAuthorityMessage(currentRun) }, 409);
        }
        if (!currentRun || currentRun.assignedRunner !== runnerId) {
          return json(
            { error: "run not found or not assigned to this runner" },
            404,
          );
        }
        return json({ error: "inactive assignment" }, 409);
      }
      return json(
        {
          error:
            outcome.reason === "attempt-mismatch"
              ? "usage report attempt does not match a reserved attempt"
              : "usage report spec does not match the reserved attempt",
        },
        409,
      );
    }
    const records =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({ runId, latest: true })
        : [];
    const effectiveRecords = records.length > 0 ? records : [outcome.usage];
    return json(
      {
        status: outcome.status,
        usage: outcome.usage,
        summary: summarizeUsageRecords(effectiveRecords),
        aggregates: aggregateUsageRecords(effectiveRecords),
        budgetReservation: outcome.budgetReservation,
        reconciliation: outcome.reconciliation,
      },
      outcome.status === "recorded" ? 201 : 200,
    );
  }

  const runRatchetMatch = path.match(/^\/api\/runs\/([^/]+)\/ratchet$/);
  if (runRatchetMatch && request.method === "GET") {
    const run = await store.getRun(runRatchetMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const ratchet =
      typeof store.getRatchetSelectionForRun === "function"
        ? await store.getRatchetSelectionForRun(run.id)
        : null;
    return json({ runId: run.id, ratchet });
  }

  const selectionMatch = path.match(/^\/api\/runs\/([^/]+)\/selection$/);
  if (selectionMatch && request.method === "GET") {
    const run = await store.getRun(selectionMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const decision = selectionDecisionFromRun(run);
    return json({
      runId: run.id,
      projectId: run.projectId,
      task: run.task,
      status: run.status,
      selection: run.selection ?? null,
      decision,
      explanation: selectionExplanation(decision),
    });
  }

  const selfMaintenanceMatch = path.match(
    /^\/api\/runs\/([^/]+)\/self-maintenance$/,
  );
  if (selfMaintenanceMatch && request.method === "GET") {
    const run = await safeGetRun(store, selfMaintenanceMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(run.projectId)
        : null;
    const state = await loadSelfMaintenanceState({
      store,
      run,
      project,
      env,
      knownSecrets: evaluationKnownSecrets,
    });
    return json(state);
  }

  const selfMaintenanceDecisionMatch = path.match(
    /^\/api\/runs\/([^/]+)\/self-maintenance\/(approval|approve|reject)$/,
  );
  if (selfMaintenanceDecisionMatch && request.method === "POST") {
    const rawBody = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    > | null;
    const body = isPlainObject(rawBody) ? { ...rawBody } : {};
    if (
      selfMaintenanceDecisionMatch[2] !== "approval" &&
      body.decision === undefined
    ) {
      body.decision = selfMaintenanceDecisionMatch[2];
    }
    const result = await executeSelfMaintenanceDecisionOperation({
      store,
      env,
      runId: selfMaintenanceDecisionMatch[1]!,
      body,
      defaultSurface: "api",
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  return null;
}
