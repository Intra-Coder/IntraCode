import {
  type CapacityReservation,
  FALLBACK_TAXONOMY,
  isPlainObject,
  resolveRunHolder,
  type RunnerOffer,
  WRITE_TASKS,
} from "@software-factory/core";
import type {
  ProjectRecord,
  ProofRecord,
  RunRecord,
  RunReviewRecord,
} from "@software-factory/store";
import {
  acceptanceProofsForRun,
  acceptanceReviewFacts,
  evaluateAcceptanceForRun,
  loadAcceptanceVisualContext,
} from "../acceptance";
import { loadDecisionsCenter } from "../decisions-center";
import { listEnvironmentPublicationRecords } from "../environment-publication";
import { json } from "../http";
import { executeIntegrationSpecial } from "../integration-execution";
import {
  executeNaturalLanguageCommandOperation,
  executeOperation,
} from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { evaluateRunProofReadiness } from "../proofs";
import { runReconcile } from "../reconcile";
import { loadRetroDecisionsCenter } from "../retro";
import {
  enrichReworkRecord,
  lineageForRun,
  loadReworkLineageContext,
  reworkForRun,
} from "../reworks";
import {
  groupVisualEvidenceByRun,
  listRunIntegrationRecords,
  listRunnerViews,
  loadMaintenanceOverview,
  loadRatchetOverview,
  loadReferencesByProject,
  storeListRunPublications,
  validationMaps,
  withRunFailure,
} from "../run-views";
import { selectionDecisionFromRun } from "../selection";
import { executeSelfMaintenanceDecisionOperation } from "../self-maintenance";
import { aggregateUsageRecords } from "../usage";
import { integrationProofsForRun, validationFacts } from "../validations";
import {
  resolveRunCaptureContract,
  resolveRunVisualEvidenceBinding,
  runVisualCaptureCoverage,
  visualCaptureCoverageView,
} from "../visual-evidence";
import { RELEASE } from "../release";
import { listAllVisualReviews, mapVisualReviewsByRun } from "../visual-review";
import { withTitles } from "../work-titles";

export async function handleStatusRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, heartbeatTtlMs, env, evaluationKnownSecrets } = ctx;
  const { request, url, path } = call;

  if (request.method === "GET" && path === "/health") {
    await store.ping();
    return json({
      ok: true,
      service: "software-factory-orchestrator",
      release: RELEASE,
      database: "ok",
    });
  }

  if (request.method === "GET" && path === "/api/fallback-taxonomy") {
    return json(FALLBACK_TAXONOMY);
  }

  if (request.method === "GET" && path === "/api/status") {
    await runReconcile(ctx, "status");
    const [
      summary,
      runners,
      capacityReservations,
      reconciliation,
      usageRecords,
      maintenance,
      ratchetOverview,
      costMetrics,
      retroProposals,
      reviews,
      visualReviews,
    ] = await Promise.all([
      store.getStatusSummary(),
      listRunnerViews(store, heartbeatTtlMs),
      store.listCapacityReservations({
        state: "active",
        reconcile: false,
      }),
      typeof store.getReconciliationState === "function"
        ? store.getReconciliationState({ heartbeatTtlMs })
        : Promise.resolve(null),
      typeof store.listAttemptUsage === "function"
        ? store.listAttemptUsage({ limit: 10000 })
        : Promise.resolve([]),
      loadMaintenanceOverview(ctx),
      loadRatchetOverview(ctx),
      typeof store.getCostPerAcceptedDeliveryMetrics === "function"
        ? store.getCostPerAcceptedDeliveryMetrics()
        : Promise.resolve(null),
      typeof store.listRetroProposals === "function"
        ? store.listRetroProposals({ status: "pending", limit: 100 })
        : Promise.resolve([]),
      typeof store.listRunReviews === "function"
        ? store.listRunReviews()
        : Promise.resolve([]),
      listAllVisualReviews(store),
    ]);
    if (Array.isArray(summary.recentRuns))
      summary.recentRuns = await withTitles(
        store,
        summary.recentRuns as RunRecord[],
      );
    const usageAggregates = aggregateUsageRecords(usageRecords);
    const visualReviewByRun = mapVisualReviewsByRun(visualReviews);
    const reviewByRun = new Map<string, RunReviewRecord>();
    for (const review of reviews as RunReviewRecord[]) {
      reviewByRun.set(review.reviewRunId, review);
      reviewByRun.set(review.sourceRunId, review);
    }
    const summaryRecord = summary as Record<string, unknown>;
    const queues = Array.isArray(summaryRecord.queues)
      ? summaryRecord.queues
      : typeof store.listRunQueues === "function"
        ? await store.listRunQueues()
        : [];
    const queueRegimes = Array.isArray(summaryRecord.queueRegimes)
      ? summaryRecord.queueRegimes
      : typeof store.listQueueRegimes === "function"
        ? await store.listQueueRegimes()
        : [];
    const statusProofs = Array.isArray(summary.proofs)
      ? (summary.proofs as ProofRecord[])
      : [];
    const statusProofsByRun = new Map<string, ProofRecord[]>();
    for (const proof of statusProofs) {
      const entries = statusProofsByRun.get(proof.runId) ?? [];
      entries.push(proof);
      statusProofsByRun.set(proof.runId, entries);
    }
    for (const rawRun of Array.isArray(summary.recentRuns)
      ? (summary.recentRuns as Array<RunRecord & { proofs?: ProofRecord[] }>)
      : []) {
      for (const proof of rawRun.proofs ?? []) {
        const entries = statusProofsByRun.get(proof.runId) ?? [];
        if (!entries.some((entry) => entry.id === proof.id))
          entries.push(proof);
        statusProofsByRun.set(proof.runId, entries);
      }
    }
    const statusProjects = new Map<string, ProjectRecord>();
    for (const project of Array.isArray(summary.projects)
      ? (summary.projects as ProjectRecord[])
      : [])
      statusProjects.set(project.id, project);
    const statusPublications = await storeListRunPublications(store);
    const statusVisualEvidence =
      typeof store.listVisualEvidence === "function"
        ? await store.listVisualEvidence()
        : [];
    const statusVisualEvidenceByRun =
      groupVisualEvidenceByRun(statusVisualEvidence);
    const statusReferencesByProject = await loadReferencesByProject(
      ctx,
      Array.isArray(summary.recentRuns)
        ? (summary.recentRuns as RunRecord[])
        : [],
    );
    const statusAcceptanceEvents = new Map<
      string,
      Array<{ type: string; data: Record<string, unknown> }>
    >();
    if (
      Array.isArray(summary.recentRuns) &&
      typeof store.getEvents === "function"
    ) {
      await Promise.all(
        (summary.recentRuns as RunRecord[]).map(async (rawRun) => {
          try {
            const events = await store.getEvents(rawRun.id);
            statusAcceptanceEvents.set(
              rawRun.id,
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

    const statusLineageContext = await loadReworkLineageContext(store, {
      runs: Array.isArray(summary.recentRuns)
        ? (summary.recentRuns as RunRecord[])
        : [],
      reviews: reviews as RunReviewRecord[],
      publications: Array.isArray(statusPublications) ? statusPublications : [],
      visualReviews,
      visualEvidence: statusVisualEvidence,
    });
    const statusOffers = Array.isArray(summaryRecord.offers)
      ? (summaryRecord.offers as RunnerOffer[])
      : [];
    const statusReservationsById = new Map<string, CapacityReservation>();
    for (const reservation of [
      ...(Array.isArray(summaryRecord.capacityReservations)
        ? (summaryRecord.capacityReservations as CapacityReservation[])
        : []),
      ...runners.flatMap((runner) => runner.capacityReservations ?? []),
    ])
      statusReservationsById.set(reservation.id, reservation);
    const statusReservations = [...statusReservationsById.values()];
    const statusValidationMaps = await validationMaps(ctx);
    const statusValidationFor = (runId: string) =>
      statusValidationMaps.byValidationRun.get(runId) ??
      statusValidationMaps.bySourceRun.get(runId) ??
      null;
    const statusIntegrationByRun = new Map(
      (await listRunIntegrationRecords(ctx)).map((entry) => [
        entry.runId,
        entry,
      ]),
    );
    const statusEnvironmentPublicationByRun = new Map(
      (await listEnvironmentPublicationRecords(store)).map((entry) => [
        entry.runId,
        entry,
      ]),
    );
    return json({
      ...summary,
      ...(costMetrics ? { costMetrics } : {}),
      maintenance: { ...maintenance, ratchet: ratchetOverview },
      ...(Array.isArray(summary.recentRuns)
        ? {
            recentRuns: await Promise.all(
              (summary.recentRuns as RunRecord[]).map(async (rawRun) => {
                const run = rawRun;
                const runId =
                  typeof run === "object" && run !== null
                    ? (run as { id?: unknown }).id
                    : undefined;
                const runUsage =
                  typeof runId === "string"
                    ? usageAggregates.byRun.find(
                        (group) => group.runId === runId,
                      )
                    : undefined;
                const linkedReview = reviewByRun.get(run.id) ?? null;
                const validation = statusValidationFor(run.id);
                const rework = reworkForRun(statusLineageContext, run);
                const statusReviewProofs =
                  linkedReview && linkedReview.reviewRunId !== run.id
                    ? (statusProofsByRun.get(linkedReview.reviewRunId) ?? [])
                    : [];
                const proofList = acceptanceProofsForRun({
                  runId: run.id,
                  linkedReview,
                  runProofs: statusProofsByRun.get(run.id) ?? [],
                  reviewProofs: statusReviewProofs,
                });
                const publication =
                  statusLineageContext.publications.find(
                    (entry) => entry.runId === run.id,
                  ) ?? null;
                const integrationRecord =
                  statusIntegrationByRun.get(run.id) ?? null;
                const environmentPublicationRecord =
                  statusEnvironmentPublicationByRun.get(run.id) ?? null;
                const statusEvidence =
                  statusVisualEvidenceByRun.get(run.id) ?? [];
                const visualContext = await loadAcceptanceVisualContext(
                  store,
                  run,
                  {
                    mode: "metadata",
                    visualReview: visualReviewByRun.get(run.id) ?? null,
                    visualEvidence: statusEvidence,
                    approvedReferences:
                      statusReferencesByProject.get(run.projectId) ?? [],
                  },
                );
                const acceptance = evaluateAcceptanceForRun({
                  run,
                  project: statusProjects.get(run.projectId) ?? null,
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
                const integrationProofs = integrationProofsForRun({
                  runId: run.id,
                  runProofs: statusProofsByRun.get(run.id) ?? [],
                  validation,
                  validationProofs: validation
                    ? (statusProofsByRun.get(validation.validationRunId) ?? [])
                    : [],
                  linkedReview,
                  reviewProofs: statusReviewProofs,
                });
                const integration = evaluateRunProofReadiness({
                  run,
                  project: statusProjects.get(run.projectId) ?? null,
                  proofs: integrationProofs,
                  publication,
                  mode: "integration",
                  review: acceptanceReviewFacts(linkedReview),
                  validation: validationFacts(validation),
                  requireReviewProof: WRITE_TASKS.includes(run.task),
                });
                const holder = resolveRunHolder({
                  runId: run.id,
                  status: run.status,
                  assignedRunner: run.assignedRunner,
                  fencingToken: run.fencingToken,
                  offers: statusOffers.filter(
                    (offer) => offer.runId === run.id,
                  ),
                  capacityReservations: statusReservations.filter(
                    (reservation) => reservation.runId === run.id,
                  ),
                });
                const captureContract = resolveRunCaptureContract(run);
                const captureExpectedBinding = captureContract
                  ? await resolveRunVisualEvidenceBinding(store, run)
                  : null;
                return withRunFailure({
                  ...rawRun,
                  holder,
                  classification: run.classification ?? null,
                  selectionDecision: selectionDecisionFromRun(run),
                  ...(runUsage ? { usageSummary: runUsage } : {}),
                  review: linkedReview,
                  visualReview: visualReviewByRun.get(run.id) ?? null,
                  acceptance,
                  acceptanceEvents: statusAcceptanceEvents.get(run.id) ?? [],
                  validation,
                  integrationRecord,
                  environmentPublicationRecord,
                  integration,
                  rework: rework
                    ? enrichReworkRecord(statusLineageContext, rework)
                    : null,
                  lineage: lineageForRun(statusLineageContext, run.id),
                  visualEvidence: statusEvidence,
                  ...(captureContract
                    ? {
                        visualCaptureCoverage: visualCaptureCoverageView(
                          runVisualCaptureCoverage(
                            captureContract,
                            statusEvidence,
                            captureExpectedBinding,
                          ),
                        ),
                      }
                    : {}),
                });
              }),
            ),
          }
        : {}),
      runners,
      capacityReservations,
      reconciliation,
      usage: usageRecords,
      usageSummary: usageAggregates.overall,
      usageAggregates,
      retroProposals,
      queues,
      queueRegimes,
    });
  }

  if (request.method === "GET" && path === "/api/queues") {
    const projectId = url.searchParams.get("projectId") ?? undefined;
    if (typeof store.syncRunQueues === "function")
      await store.syncRunQueues(projectId);
    const queues =
      typeof store.listRunQueues === "function"
        ? await store.listRunQueues({ projectId })
        : [];
    const regimes =
      typeof store.listQueueRegimes === "function"
        ? await store.listQueueRegimes({ projectId })
        : [];
    return json({ queues, regimes });
  }

  if (
    request.method === "GET" &&
    (path === "/api/decisions-center" || path === "/api/decisions")
  ) {
    const projectId = url.searchParams.get("projectId") ?? undefined;
    await runReconcile(ctx, "decisions-center");
    if (typeof store.syncRunQueues === "function")
      await store.syncRunQueues(projectId);
    const center = await loadDecisionsCenter(store, {
      projectId,
      env,
      knownSecrets: evaluationKnownSecrets,
    });
    const retroCenter = await loadRetroDecisionsCenter(store, {
      ...(projectId ? { projectId } : {}),
    });
    if (
      retroCenter.retroProposals.length === 0 &&
      typeof store.listRetroProposals !== "function"
    )
      return json(center);
    return json({
      ...center,
      retroProposals: retroCenter.retroProposals,
      counts: {
        ...center.counts,
        pendingProposals: retroCenter.counts.pendingProposals,
        pendingDecisions:
          center.counts.pendingDecisions + retroCenter.counts.pendingDecisions,
      },
      pendingDecisions: [
        ...center.pendingDecisions,
        ...retroCenter.pendingDecisions,
      ],
    });
  }

  if (
    request.method === "POST" &&
    (path === "/api/decisions-center/actions" ||
      path === "/api/decisions/actions")
  ) {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const payload = isPlainObject(body) ? body : {};
    const nestedInput = isPlainObject(payload.input) ? payload.input : null;
    if (
      payload.kind === "approve-self-maintenance" ||
      payload.kind === "reject-self-maintenance"
    ) {
      const source = nestedInput ?? payload;
      const rawDecisionId =
        typeof source.decisionId === "string"
          ? source.decisionId.trim()
          : typeof payload.decisionId === "string"
            ? payload.decisionId.trim()
            : "";
      const derivedRunId = rawDecisionId.startsWith("self-maintenance:")
        ? rawDecisionId.slice("self-maintenance:".length).split(":")[0]
        : "";
      const runId =
        typeof payload.runId === "string" && payload.runId.trim()
          ? payload.runId.trim()
          : typeof source.runId === "string" && source.runId.trim()
            ? source.runId.trim()
            : (derivedRunId ?? "");
      if (!runId) return json({ error: "runId is required" }, 400);
      const result = await executeSelfMaintenanceDecisionOperation({
        store,
        env,
        runId,
        body: {
          decision:
            payload.kind === "approve-self-maintenance" ? "approve" : "reject",
          reason: source.reason ?? payload.reason,
          ...(typeof source.decisionId === "string"
            ? { decisionId: source.decisionId }
            : {}),
          ...(typeof source.evaluatedCommit === "string"
            ? { evaluatedCommit: source.evaluatedCommit }
            : {}),
          actor: payload.actor ?? source.actor,
          recommendation: payload.recommendation ?? source.recommendation,
        },
        defaultSurface: "web",
        knownSecrets: evaluationKnownSecrets,
      });
      return json(result.body, result.status);
    }
    const commandRequest =
      payload.kind === "natural-language-command" ||
      typeof payload.command === "string" ||
      (nestedInput !== null && typeof nestedInput.command === "string");
    const result = commandRequest
      ? await executeNaturalLanguageCommandOperation({
          store,
          env,
          body: payload,
          defaultSurface: "web",
          executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
          knownSecrets: evaluationKnownSecrets,
        })
      : await executeOperation({
          store,
          env,
          body: payload,
          defaultSurface: "web",
          executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
          knownSecrets: evaluationKnownSecrets,
        });
    return json(result.body, result.status);
  }

  if (request.method === "GET" && path === "/api/reconciliation") {
    await runReconcile(ctx, "api");
    if (typeof store.getReconciliationState !== "function")
      return json({
        generatedAt: new Date().toISOString(),
        heartbeatTtlMs,
        lastCycle: null,
        runners: [],
        activeRuns: [],
        orphanedRuns: [],
        pending: {
          offers: {},
          capacityReservations: {},
          sharedResources: {},
          manifests: { total: 0, byPhase: {} },
        },
      });
    return json(await store.getReconciliationState({ heartbeatTtlMs }));
  }

  if (request.method === "GET" && path === "/api/events") {
    const type = url.searchParams.get("type");
    const typesParam = url.searchParams.get("types");
    const rawLimit = Number(url.searchParams.get("limit") ?? 100);
    return json(
      await store.listEvents({
        runId: url.searchParams.get("runId") ?? undefined,
        runnerId: url.searchParams.get("runnerId") ?? undefined,
        types: typesParam
          ? typesParam.split(",").filter(Boolean)
          : type
            ? [type]
            : undefined,
        limit: Number.isFinite(rawLimit) ? rawLimit : 100,
      }),
    );
  }

  return null;
}
