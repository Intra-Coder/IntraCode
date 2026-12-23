import {
  type CapacityReservation,
  classifyTicket,
  failureClassificationFromResult,
  findForbiddenRunContextContent,
  isPlainObject,
  normalizeSharedResources,
  resolveRunHolder,
  type RunnerOffer,
  type RunRequirements,
  TASK_KINDS,
  type TaskKind,
  validateResourceKeysForRun,
  validateVisualCaptureContract,
  type VisualCaptureContract,
  WRITE_TASKS,
} from "@software-factory/core";
import {
  type RunRecord,
  type RunReviewRecord,
  StoreError,
} from "@software-factory/store";
import {
  acceptanceProofsForRun,
  acceptanceReviewFacts,
  buildAcceptanceAudit,
  evaluateAcceptanceForRun,
  loadAcceptanceVisualContext,
} from "../acceptance";
import { listRunBudgets } from "../budgets";
import {
  authorizeContextDelivery,
  inspectRunContext,
  summarizeRunContext,
} from "../context";
import type { ActiveDecisionOutcome } from "../decision-observations";
import { decompositionForRun, publishDecompositionRun } from "../decomposition";
import {
  getEnvironmentPublicationRecord,
  listEnvironmentPublicationRecords,
} from "../environment-publication";
import {
  forbiddenInputResponse,
  json,
  parseOptionalPositiveInteger,
} from "../http";
import { executeCreateTriggerOperation } from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { evaluateRunProofReadiness } from "../proofs";
import { listRunQuotaReservations } from "../quotas";
import { runReconcile } from "../reconcile";
import { ensureReviewScheduled } from "../reviews";
import {
  addRunToLineageContext,
  enrichReworkRecord,
  lineageForRun,
  loadReworkLineageContext,
  reworkForRun,
} from "../reworks";
import { recordRunDecisionHistory } from "../run-authority";
import {
  getLinkedValidation,
  getRunIntegrationRecord,
  groupVisualEvidenceByRun,
  listRunIntegrationRecords,
  listRunProofs,
  loadReferencesByProject,
  projectMapForRuns,
  storeGetRunPublication,
  storeListRunPublications,
  validationMaps,
  withRunFailure,
} from "../run-views";
import { selectionDecisionFromRun } from "../selection";
import { loadSelfMaintenanceState } from "../self-maintenance";
import { withTitles } from "../work-titles";
import { aggregateUsageRecords, summarizeUsageRecords } from "../usage";
import {
  ensureIntegrationValidationScheduled,
  ensureValidationForReviewRun,
  integrationProofsForRun,
  validationFacts,
} from "../validations";
import {
  resolveRunCaptureContract,
  resolveRunVisualEvidenceBinding,
  runVisualCaptureCoverage,
  visualCaptureCoverageView,
} from "../visual-evidence";
import {
  getLinkedVisualReview,
  listAllVisualReviews,
  mapVisualReviewsByRun,
} from "../visual-review";

function runHolderView(
  run: Pick<RunRecord, "id" | "status" | "assignedRunner" | "fencingToken">,
  offers: RunnerOffer[],
  capacityReservations: CapacityReservation[],
  now: Date = new Date(),
) {
  return resolveRunHolder({
    runId: run.id,
    status: run.status,
    assignedRunner: run.assignedRunner,
    fencingToken: run.fencingToken,
    offers,
    capacityReservations,
    now,
  });
}

const MAX_LISTED_RUNS = 500;

export async function handleRunRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const {
    store,
    env,
    decisionObservationRuntime,
    evaluationKnownSecrets,
    heartbeatTtlMs,
    githubAdapter,
  } = ctx;
  const { request, url, path } = call;

  if (path === "/api/runs" && request.method === "GET") {
    if (typeof store.expireOffers === "function") await store.expireOffers();
    const assignedRunner = url.searchParams.get("assignedRunner");
    if (assignedRunner && url.searchParams.get("active") === "true")
      return json(await store.listActiveRunsForRunner(assignedRunner));
    const rawMissionId = url.searchParams.get("missionId");
    if (rawMissionId !== null && !rawMissionId.trim()) {
      return json({ error: "missionId must be a non-empty string" }, 400);
    }
    const missionId = rawMissionId?.trim() || undefined;
    await runReconcile(ctx, "list-runs");
    const limit = parseOptionalPositiveInteger(url.searchParams.get("limit"));
    if (!limit.ok) return json({ error: `limit ${limit.error}` }, 400);
    const listedRuns = await store.listRuns({
      limit: Math.min(limit.value ?? 50, MAX_LISTED_RUNS),
      missionId,
    });
    const runs = await withTitles(
      store,
      missionId
        ? listedRuns.filter((run) => run.missionId === missionId)
        : listedRuns,
    );
    const publications = await storeListRunPublications(store);
    const byRunId = new Map(
      publications.map((publication) => [publication.runId, publication]),
    );
    const allProofs =
      typeof store.listProofs === "function" ? await store.listProofs() : [];
    const proofsByRunId = new Map<string, typeof allProofs>();
    for (const proof of allProofs) {
      const entries = proofsByRunId.get(proof.runId) ?? [];
      entries.push(proof);
      proofsByRunId.set(proof.runId, entries);
    }
    const allVisualEvidence =
      typeof store.listVisualEvidence === "function"
        ? await store.listVisualEvidence()
        : [];
    const allVisualEvidenceByRun = groupVisualEvidenceByRun(allVisualEvidence);
    const allReviews =
      typeof store.listRunReviews === "function"
        ? await store.listRunReviews()
        : [];
    const listVisualReviews = await listAllVisualReviews(store);
    const visualReviewByRun = mapVisualReviewsByRun(listVisualReviews);
    const reviewByRunId = new Map<string, unknown>();
    for (const review of allReviews) {
      reviewByRunId.set(review.reviewRunId, review);
      reviewByRunId.set(review.sourceRunId, review);
    }
    const listValidationMaps = await validationMaps(ctx);
    const listIntegrationByRun = new Map(
      (await listRunIntegrationRecords(ctx)).map((entry) => [
        entry.runId,
        entry,
      ]),
    );
    const listEnvironmentPublicationByRun = new Map(
      (await listEnvironmentPublicationRecords(store)).map((entry) => [
        entry.runId,
        entry,
      ]),
    );
    const listLineageContext = await loadReworkLineageContext(store, {
      runs,
      reviews: allReviews,
      publications,
      visualReviews: listVisualReviews,
      visualEvidence: allVisualEvidence,
    });
    const listReviewPublications =
      typeof store.listReviewPublications === "function"
        ? await store.listReviewPublications()
        : [];
    const reviewPublicationByReviewRun = new Map(
      listReviewPublications.map((entry) => [entry.reviewRunId, entry]),
    );
    const projectsByRun = await projectMapForRuns(ctx, runs);
    const listReferencesByProject = await loadReferencesByProject(ctx, runs);
    const listAcceptanceEvents = new Map<
      string,
      Array<{ type: string; data: Record<string, unknown> }>
    >();
    if (typeof store.getEvents === "function") {
      await Promise.all(
        runs.map(async (run) => {
          try {
            const events = await store.getEvents(run.id);
            listAcceptanceEvents.set(
              run.id,
              events
                .filter(
                  (event) =>
                    typeof event.type === "string" &&
                    event.type.startsWith("acceptance."),
                )
                .map((event) => ({
                  type: String(event.type),
                  data: isPlainObject(event.data) ? event.data : {},
                })),
            );
          } catch {
            // Acceptance event enrichment is best effort.
          }
        }),
      );
    }
    const hasHolder =
      typeof store.listOffers === "function" &&
      typeof store.listCapacityReservations === "function";
    const [offers, capacityReservations] = hasHolder
      ? await Promise.all([
          store.listOffers({ state: "all", limit: 1000, expire: false }),
          store.listCapacityReservations({
            state: "all",
            limit: 1000,
            reconcile: false,
          }),
        ])
      : [[], []];
    const now = new Date();
    return json(
      await Promise.all(
        runs.map(async (run) => {
          const publication = byRunId.get(run.id) ?? null;
          const linkedReview =
            (reviewByRunId.get(run.id) as RunReviewRecord | undefined) ?? null;
          const rework = reworkForRun(listLineageContext, run);
          const proofList = acceptanceProofsForRun({
            runId: run.id,
            linkedReview,
            runProofs: proofsByRunId.get(run.id) ?? [],
            reviewProofs: linkedReview
              ? (proofsByRunId.get(linkedReview.reviewRunId) ?? [])
              : [],
          });
          const integrationRecord = listIntegrationByRun.get(run.id) ?? null;
          const environmentPublicationRecord =
            listEnvironmentPublicationByRun.get(run.id) ?? null;
          const runEvidence = allVisualEvidenceByRun.get(run.id) ?? [];
          const visualContext = await loadAcceptanceVisualContext(store, run, {
            mode: "metadata",
            visualReview: visualReviewByRun.get(run.id) ?? null,
            visualEvidence: runEvidence,
            approvedReferences:
              listReferencesByProject.get(run.projectId) ?? [],
          });
          const acceptance = evaluateAcceptanceForRun({
            run,
            project: projectsByRun.get(run.projectId) ?? null,
            proofs: proofList,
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
          const listValidation =
            listValidationMaps.byValidationRun.get(run.id) ??
            listValidationMaps.bySourceRun.get(run.id) ??
            null;
          const captureContract = resolveRunCaptureContract(run);
          const captureExpectedBinding = captureContract
            ? await resolveRunVisualEvidenceBinding(store, run)
            : null;
          return withRunFailure({
            ...run,
            classification: run.classification ?? null,
            selectionDecision: selectionDecisionFromRun(run),
            ...(publication ? { publication } : {}),
            review: linkedReview
              ? {
                  ...linkedReview,
                  publication:
                    reviewPublicationByReviewRun.get(
                      linkedReview.reviewRunId,
                    ) ?? null,
                }
              : null,
            visualReview: visualReviewByRun.get(run.id) ?? null,
            acceptance,
            acceptanceEvents: listAcceptanceEvents.get(run.id) ?? [],
            validation: listValidation,
            integrationRecord,
            environmentPublicationRecord,
            rework: rework
              ? enrichReworkRecord(listLineageContext, rework)
              : null,
            lineage: lineageForRun(listLineageContext, run.id),
            visualEvidence: runEvidence,
            ...(captureContract
              ? {
                  visualCaptureCoverage: visualCaptureCoverageView(
                    runVisualCaptureCoverage(
                      captureContract,
                      runEvidence,
                      captureExpectedBinding,
                    ),
                  ),
                }
              : {}),
            proofs: proofsByRunId.get(run.id) ?? [],
            ...(hasHolder
              ? {
                  holder: runHolderView(run, offers, capacityReservations, now),
                }
              : {}),
          });
        }),
      ),
    );
  }
  if (path === "/api/runs" && request.method === "POST") {
    const body = (await request.json()) as {
      projectId: string;
      task: string;
      ticketRef: string;
      prompt?: string;
      priority?: number;
      requirements?: {
        diskMb: number;
        memoryMb: number;
        cpuCores: number;
        sharedResources?: unknown;
      };
      modelTier?: "economy" | "standard" | "premium";
      sliceId?: string;
      missionId?: unknown;
      labels?: unknown;
      captureContract?: unknown;
      visualCaptureContract?: unknown;
    };
    if (
      body.labels !== undefined &&
      (!Array.isArray(body.labels) ||
        !body.labels.every((label) => typeof label === "string"))
    ) {
      return json({ error: "labels must be a string array" }, 400);
    }
    if (!body.projectId || !body.task || !body.ticketRef) {
      return json({ error: "projectId, task and ticketRef are required" }, 400);
    }
    if (
      body.requirements?.sharedResources !== undefined &&
      (!Array.isArray(body.requirements.sharedResources) ||
        !body.requirements.sharedResources.every(
          (item) => typeof item === "string",
        ))
    ) {
      return json(
        { error: "requirements.sharedResources must be a string array" },
        400,
      );
    }
    const forbiddenInput = findForbiddenRunContextContent({
      ticketRef: body.ticketRef,
      prompt: body.prompt ?? "",
      sharedResources: Array.isArray(body.requirements?.sharedResources)
        ? body.requirements.sharedResources
        : [],
    });
    if (forbiddenInput.length > 0)
      return forbiddenInputResponse(forbiddenInput);
    const rawCaptureContract =
      body.captureContract ?? body.visualCaptureContract;
    let visualCaptureContract: VisualCaptureContract | null = null;
    if (rawCaptureContract !== undefined && rawCaptureContract !== null) {
      const parsedContract = validateVisualCaptureContract(rawCaptureContract, {
        knownSecrets: [env.FACTORY_GITHUB_TOKEN],
      });
      if (!parsedContract.ok)
        return json(
          {
            error: parsedContract.error,
            reasons: parsedContract.reasons,
          },
          400,
        );
      visualCaptureContract = parsedContract.contract;
    }
    if (typeof store.acceptStructuredTrigger === "function") {
      let missionId: string | null | undefined;
      if (body.missionId === undefined) {
        missionId = undefined;
      } else if (body.missionId === null) {
        missionId = null;
      } else if (typeof body.missionId !== "string" || !body.missionId.trim()) {
        return json({ error: "missionId must be a non-empty string" }, 400);
      } else {
        const mission =
          typeof store.getMission === "function"
            ? await store.getMission(body.missionId.trim())
            : null;
        if (!mission) return json({ error: "mission not found" }, 400);
        if (mission.projectId !== body.projectId) {
          return json({ error: "mission belongs to another project" }, 400);
        }
        missionId = mission.id;
      }
      const classification = classifyTicket({
        title: body.ticketRef,
        body: body.prompt ?? "",
        ...(Array.isArray(body.labels)
          ? { labels: body.labels as string[] }
          : {}),
      });
      const decisionProject =
        typeof store.getProject === "function"
          ? await store.getProject(body.projectId)
          : null;
      const generatedRunId = crypto.randomUUID();
      let activeOutcome: ActiveDecisionOutcome | null = null;
      if (decisionProject?.decisionActivation) {
        activeOutcome = await decisionObservationRuntime.prepareActive({
          project: {
            id: decisionProject.id,
            name: decisionProject.name,
            baseBranch: decisionProject.baseBranch,
            policy: decisionProject.policy,
            decisionActivation: decisionProject.decisionActivation,
          },
          run: {
            id: generatedRunId,
            ticketRef: body.ticketRef,
            prompt: body.prompt ?? "",
            task: body.task as TaskKind,
            status: "queued",
            priority: body.priority ?? 50,
            modelTier: body.modelTier ?? classification.recommendedModelTier,
            requirements: isPlainObject(body.requirements)
              ? (body.requirements as unknown as RunRequirements)
              : { diskMb: 2048, memoryMb: 1024, cpuCores: 1 },
            labels: Array.isArray(body.labels) ? (body.labels as string[]) : [],
            baseRef: `refs/remotes/origin/${decisionProject.baseBranch}`,
            baseCommit: null,
          },
          classification,
          explicitModelTier: body.modelTier !== undefined,
        });
      }
      const effectiveClassification =
        activeOutcome?.classification ?? classification;
      const effectiveModelTier =
        body.modelTier ??
        activeOutcome?.modelTier ??
        classification.recommendedModelTier;
      const result = await executeCreateTriggerOperation({
        store,
        env,
        body: {
          ...(isPlainObject(body) ? body : {}),
          ...(missionId !== undefined ? { missionId } : {}),
        },
        defaultSurface: "api",
        knownSecrets: evaluationKnownSecrets,
        prepared: {
          runId: generatedRunId,
          ...(missionId !== undefined ? { missionId } : {}),
          ...(typeof body.sliceId === "string"
            ? { sliceId: body.sliceId }
            : {}),
          classification: effectiveClassification,
          modelTier: effectiveModelTier,
          ...(Array.isArray(body.labels)
            ? { labels: body.labels as string[] }
            : {}),
          ...(visualCaptureContract ? { visualCaptureContract } : {}),
        },
      });
      if (
        (result.status === 200 || result.status === 201) &&
        isPlainObject(result.body.run)
      ) {
        const createdRun = result.body.run as unknown as RunRecord;
        try {
          if (activeOutcome && createdRun.id === generatedRunId) {
            await recordRunDecisionHistory(
              decisionObservationRuntime,
              createdRun,
              activeOutcome,
            );
          } else {
            await decisionObservationRuntime.start(createdRun);
          }
        } catch {
          // Decision observation is best effort for legacy creation.
        }
        return json(
          {
            ...createdRun,
            classification:
              createdRun.classification ?? effectiveClassification,
            operation: result.body.operation,
            audit: result.body.operation,
          },
          result.status,
        );
      }
      return json(result.body, result.status);
    }
    if (!TASK_KINDS.includes(body.task as TaskKind)) {
      return json(
        { error: `invalid task; expected one of ${TASK_KINDS.join(", ")}` },
        400,
      );
    }
    if (body.task === "qa")
      return json({ error: "qa Runs are created by start-qa" }, 400);
    if (body.task === "dispatch")
      return json({ error: "dispatch Runs are created by a message" }, 400);
    if (body.task === "ratchet") {
      return json(
        {
          error:
            "ratchet tasks must be created by the ratchet schedule with a bounded debt item selection",
        },
        400,
      );
    }
    if (
      body.modelTier !== undefined &&
      !["economy", "standard", "premium"].includes(body.modelTier)
    )
      return json({ error: "invalid tier" }, 400);
    let sliceId: string | null = null;
    if (body.sliceId !== undefined) {
      if (typeof body.sliceId !== "string" || !body.sliceId.trim())
        return json({ error: "sliceId must be a string" }, 400);
      const slice = await store.getSlice(body.sliceId.trim());
      if (!slice) return json({ error: "slice not found" }, 400);
      if (slice.projectId !== body.projectId)
        return json({ error: "slice belongs to another project" }, 400);
      sliceId = slice.id;
    }
    let missionId: string | null = null;
    if (body.missionId !== undefined && body.missionId !== null) {
      if (typeof body.missionId !== "string" || !body.missionId.trim()) {
        return json({ error: "missionId must be a non-empty string" }, 400);
      }
      const mission =
        typeof store.getMission === "function"
          ? await store.getMission(body.missionId.trim())
          : null;
      if (!mission) return json({ error: "mission not found" }, 400);
      if (mission.projectId !== body.projectId) {
        return json({ error: "mission belongs to another project" }, 400);
      }
      missionId = mission.id;
    }
    let requirements: RunRequirements;
    if (body.requirements) {
      const { sharedResources: rawResources, ...rest } = body.requirements;
      if (rawResources !== undefined) {
        const normalized = normalizeSharedResources(rawResources);
        if (normalized.errors.length)
          return json({ error: normalized.errors.join("; ") }, 400);
        const scopeErrors = validateResourceKeysForRun(normalized.keys, {
          projectId: body.projectId,
        });
        if (scopeErrors.length)
          return json({ error: scopeErrors.join("; ") }, 400);
        requirements = { ...rest, sharedResources: normalized.keys };
      } else {
        requirements = rest;
      }
    } else {
      requirements = { diskMb: 2048, memoryMb: 1024, cpuCores: 1 };
    }
    const classification = classifyTicket({
      title: body.ticketRef,
      body: body.prompt,
      ...(Array.isArray(body.labels)
        ? { labels: body.labels as string[] }
        : {}),
    });
    const decisionProject =
      typeof store.getProject === "function"
        ? await store.getProject(body.projectId)
        : null;
    const generatedRunId = crypto.randomUUID();
    let activeOutcome = null;
    if (decisionProject?.decisionActivation) {
      activeOutcome = await decisionObservationRuntime.prepareActive({
        project: {
          id: decisionProject.id,
          name: decisionProject.name,
          baseBranch: decisionProject.baseBranch,
          policy: decisionProject.policy,
          decisionActivation: decisionProject.decisionActivation,
        },
        run: {
          id: generatedRunId,
          ticketRef: body.ticketRef,
          prompt: body.prompt ?? "",
          task: body.task as TaskKind,
          status: "queued",
          priority: body.priority ?? 50,
          modelTier: body.modelTier ?? classification.recommendedModelTier,
          requirements,
          labels: Array.isArray(body.labels) ? (body.labels as string[]) : [],
          baseRef: `refs/remotes/origin/${decisionProject.baseBranch}`,
          baseCommit: null,
        },
        classification,
        explicitModelTier: body.modelTier !== undefined,
      });
    }
    const effectiveClassification =
      activeOutcome?.classification ?? classification;
    try {
      const run = await store.createRun({
        ...(activeOutcome ? { id: generatedRunId } : {}),
        projectId: body.projectId,
        task: body.task as TaskKind,
        ticketRef: body.ticketRef,
        prompt: body.prompt ?? "",
        priority: body.priority,
        requirements,
        modelTier:
          body.modelTier ??
          activeOutcome?.modelTier ??
          classification.recommendedModelTier,
        sliceId,
        ...(missionId ? { missionId } : {}),
        classification: effectiveClassification,
        visualCaptureContract,
      });
      if (activeOutcome) {
        await decisionObservationRuntime.recordActiveRun(run, activeOutcome);
      } else {
        await decisionObservationRuntime.start(run);
      }
      return json(
        {
          ...run,
          classification: run.classification ?? effectiveClassification,
        },
        201,
      );
    } catch (error) {
      if (error instanceof StoreError) {
        if (
          error.code === "mission-not-found" ||
          error.code === "mission-project-mismatch" ||
          error.code === "mission-invalid" ||
          error.code === "project-not-found"
        ) {
          return json({ error: error.message }, 400);
        }
      }
      throw error;
    }
  }

  const runMatch = path.match(/^\/api\/runs\/([^/]+)$/);
  if (runMatch && request.method === "GET") {
    const existingRun = await store.getRun(runMatch[1]);
    if (!existingRun) return json({ error: "run not found" }, 404);
    await runReconcile(ctx, "run-detail");
    const run = (await store.getRun(existingRun.id)) ?? existingRun;
    if (
      run.status === "succeeded" &&
      WRITE_TASKS.includes(run.task) &&
      typeof store.getRunReviewForRun === "function"
    ) {
      try {
        await ensureReviewScheduled(store, run.id, env);
      } catch {
        // Review scheduling is retried idempotently on the next read.
      }
    }
    if (run.status === "succeeded" && run.task === "automated-review") {
      try {
        await ensureValidationForReviewRun(store, run.id, env);
      } catch {
        // Validation scheduling is retried idempotently on the next read.
      }
    }
    if (
      run.status === "succeeded" &&
      WRITE_TASKS.includes(run.task) &&
      typeof store.getRunReviewForRun === "function"
    ) {
      try {
        await ensureIntegrationValidationScheduled(store, run.id, {
          env,
        });
      } catch {
        // Validation scheduling is retried idempotently on the next read.
      }
    }
    const linkedReview =
      typeof store.getRunReviewForRun === "function"
        ? await store.getRunReviewForRun(run.id)
        : null;
    const linkedVisualReview = await getLinkedVisualReview(store, run.id);
    const [
      artifacts,
      events,
      trigger,
      slice,
      decomposition,
      context,
      capacityReservations,
      consumption,
      offers,
      reconciliation,
      publication,
      project,
      mission,
      proofs,
      budgets,
      budgetReservations,
      usage,
      quotaReservations,
      ratchet,
    ] = await Promise.all([
      store.listArtifacts(run.id),
      store.getEvents(run.id),
      typeof store.getTrigger === "function" && run.triggerId
        ? store.getTrigger(run.triggerId)
        : Promise.resolve(null),
      typeof store.getSlice === "function" && run.sliceId
        ? store.getSlice(run.sliceId)
        : Promise.resolve(null),
      typeof store.listSlices === "function"
        ? decompositionForRun(store, run)
        : Promise.resolve(null),
      inspectRunContext(store, run, { env }),
      typeof store.listCapacityReservations === "function"
        ? store.listCapacityReservations({
            state: "all",
            runId: run.id,
            reconcile: false,
          })
        : Promise.resolve([]),
      typeof store.getConsumptionObservation === "function"
        ? store.getConsumptionObservation(run.id)
        : Promise.resolve(null),
      typeof store.listOffers === "function"
        ? store.listOffers({ state: "all", runId: run.id, expire: false })
        : Promise.resolve(null),
      typeof store.getRunReconciliation === "function"
        ? store.getRunReconciliation(run.id, { heartbeatTtlMs })
        : Promise.resolve(null),
      storeGetRunPublication(store, run.id),
      typeof store.getProject === "function"
        ? store.getProject(run.projectId)
        : Promise.resolve(null),
      typeof store.getMission === "function" && run.missionId
        ? store.getMission(run.missionId)
        : Promise.resolve(null),
      listRunProofs(ctx, run.id),
      listRunBudgets(store, run),
      typeof store.listBudgetReservations === "function"
        ? store.listBudgetReservations({ runId: run.id, latest: true })
        : Promise.resolve([]),
      typeof store.listAttemptUsage === "function"
        ? store.listAttemptUsage({ runId: run.id, latest: true })
        : Promise.resolve([]),
      listRunQuotaReservations(store, run),
      typeof store.getRatchetSelectionForRun === "function"
        ? store.getRatchetSelectionForRun(run.id)
        : Promise.resolve(null),
    ]);
    const visualEvidence =
      typeof store.listVisualEvidence === "function"
        ? await store.listVisualEvidence(run.id)
        : [];
    const failure = failureClassificationFromResult(run.result);
    const decisionObservation = await decisionObservationRuntime.refresh(run);
    const detailLineageContext = await loadReworkLineageContext(store);
    addRunToLineageContext(detailLineageContext, run);
    const detailRework = reworkForRun(detailLineageContext, run);
    const detailReviewPublication =
      linkedReview && typeof store.getReviewPublication === "function"
        ? await store.getReviewPublication(linkedReview.reviewRunId)
        : null;
    const detailReviewProofs =
      linkedReview && linkedReview.reviewRunId !== run.id
        ? await listRunProofs(ctx, linkedReview.reviewRunId)
        : [];
    const detailAcceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs: detailReviewProofs,
    });
    const detailValidation = await getLinkedValidation(ctx, run.id);
    const detailValidationProofs =
      detailValidation && detailValidation.validationRunId !== run.id
        ? await listRunProofs(ctx, detailValidation.validationRunId)
        : [];
    const detailIntegrationProofs = integrationProofsForRun({
      runId: run.id,
      runProofs: proofs,
      validation: detailValidation,
      validationProofs: detailValidationProofs,
      linkedReview,
      reviewProofs: detailReviewProofs,
    });
    const detailIntegrationRecord = await getRunIntegrationRecord(ctx, run.id);
    const detailEnvironmentPublication = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const detailVisualContext = await loadAcceptanceVisualContext(store, run, {
      mode: "full",
      visualReview: linkedVisualReview,
      visualEvidence,
    });
    const detailAcceptance = {
      ...evaluateAcceptanceForRun({
        run,
        project,
        proofs: detailAcceptanceProofs,
        linkedReview,
        publication,
        integration: detailIntegrationRecord,
        environmentPublication: detailEnvironmentPublication,
        captureContract: detailVisualContext.captureContract,
        visualReview: detailVisualContext.visualReview,
        currentReferences: detailVisualContext.currentReferences,
        persistedEvidence: detailVisualContext.persistedEvidence,
        knownSecrets: [env.FACTORY_GITHUB_TOKEN],
        verificationMode: detailVisualContext.verificationMode,
      }),
      audit: buildAcceptanceAudit({
        run,
        project,
        proofs: detailAcceptanceProofs,
        linkedReview,
        publication,
        lineage: detailLineageContext,
        knownSecrets: evaluationKnownSecrets,
      }),
    };
    const detailSelfMaintenance = await loadSelfMaintenanceState({
      store,
      run,
      project,
      env,
      knownSecrets: evaluationKnownSecrets,
      linkedReview,
      reviewProofs: detailReviewProofs,
      publication,
    });
    const detailCaptureContract = resolveRunCaptureContract(run);
    const detailCaptureExpectedBinding = detailCaptureContract
      ? await resolveRunVisualEvidenceBinding(store, run)
      : null;
    const [titled] = await withTitles(store, [run]);
    return json({
      run: withRunFailure({
        ...titled!,
        classification: run.classification ?? null,
      }),
      failure,
      fallback: failure?.fallbackTaxonomy ?? null,
      classification: run.classification ?? null,
      selectionDecision: selectionDecisionFromRun(run),
      decisionObservation,
      artifacts,
      events,
      trigger,
      slice,
      mission,
      decomposition,
      publication,
      ratchet,
      review: linkedReview
        ? { ...linkedReview, publication: detailReviewPublication }
        : null,
      visualReview: linkedVisualReview,
      rework: detailRework
        ? enrichReworkRecord(detailLineageContext, detailRework)
        : null,
      lineage: lineageForRun(detailLineageContext, run.id),
      proofs,
      validation: detailValidation,
      integrationRecord: detailIntegrationRecord,
      environmentPublicationRecord: detailEnvironmentPublication,
      acceptance: detailAcceptance,
      integration: evaluateRunProofReadiness({
        run,
        project,
        proofs: detailIntegrationProofs,
        publication,
        mode: "integration",
        review: acceptanceReviewFacts(linkedReview),
        validation: validationFacts(detailValidation),
        requireReviewProof: WRITE_TASKS.includes(run.task),
      }),
      selfMaintenance: detailSelfMaintenance,
      capacityReservations,
      consumption,
      budgets,
      budgetReservations,
      usage,
      usageSummary: summarizeUsageRecords(usage),
      usageAggregates: aggregateUsageRecords(usage),
      quotaReservations,
      offers,
      holder: runHolderView(run, offers ?? [], capacityReservations),
      reconciliation,
      reassignments: run.reassignments ?? [],
      context: summarizeRunContext(context),
      visualEvidence: visualEvidence ?? [],
      ...(detailCaptureContract
        ? {
            visualCaptureCoverage: visualCaptureCoverageView(
              runVisualCaptureCoverage(
                detailCaptureContract,
                visualEvidence ?? [],
                detailCaptureExpectedBinding,
              ),
            ),
          }
        : {}),
    });
  }

  const decompositionPublishMatch = path.match(
    /^\/api\/runs\/([^/]+)\/decomposition\/publish$/,
  );
  if (decompositionPublishMatch && request.method === "POST") {
    const run = await store.getRun(decompositionPublishMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    if (run.task !== "decompose" || run.status !== "succeeded")
      return json({ error: "only succeeded decompose runs can publish" }, 409);
    await publishDecompositionRun(
      store,
      githubAdapter,
      env.FACTORY_GITHUB_TOKEN,
      run,
    );
    const view = await decompositionForRun(store, run);
    return view
      ? json(view)
      : json({ error: "no decomposition artifact" }, 404);
  }

  const decompositionMatch = path.match(
    /^\/api\/runs\/([^/]+)\/decomposition$/,
  );
  if (decompositionMatch && request.method === "GET") {
    const run = await store.getRun(decompositionMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    const view = await decompositionForRun(store, run);
    return view
      ? json(view)
      : json({ error: "no decomposition artifact" }, 404);
  }

  const contextMatch = path.match(/^\/api\/runs\/([^/]+)\/context$/);
  if (contextMatch && request.method === "GET") {
    const run = await store.getRun(contextMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    if (
      authorizeContextDelivery(run, url.searchParams.get("runnerId")) !== null
    )
      return json({ error: "run context restricted to assigned runner" }, 403);
    return json(await inspectRunContext(store, run, { env }));
  }

  const checkpointMatch = path.match(/^\/api\/runs\/([^/]+)\/checkpoint$/);
  if (checkpointMatch && request.method === "GET") {
    const run = await store.getRun(checkpointMatch[1]);
    if (!run) return json({ error: "run not found" }, 404);
    if (
      authorizeContextDelivery(run, url.searchParams.get("runnerId")) !== null
    )
      return json({ error: "checkpoint restricted to assigned runner" }, 403);
    return json({ checkpoint: await store.getRunCheckpoint(run.id) });
  }

  return null;
}
