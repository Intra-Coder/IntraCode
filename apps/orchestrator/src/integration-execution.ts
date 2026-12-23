import {
  buildOperationAudit,
  evaluateOperationPolicy,
  isGitCommitSha,
  isPlainObject,
  normalizeBranchName,
  type OperationActor,
  type OperationCleanupAudit,
  type OperationKind,
  type OperationSurface,
  redactSensitiveText,
  sanitizeOperationValue,
} from "@software-factory/core";
import {
  type FactoryStore,
  type OperationRecord,
  type RecordOperationInput,
  type RunIntegrationRecord,
  StoreError,
} from "@software-factory/store";
import {
  acceptanceProofsForRun,
  evaluateAcceptanceForRun,
} from "./acceptance";
import { getEnvironmentPublicationRecord } from "./environment-publication";
import {
  candidateRefsForRun,
  IntegrationExecutionError,
  type IntegrationExecutor,
} from "./integration";
import { evaluateIntegrationGate } from "./integration-gate";
import {
  buildBlockedPreconditionAudit,
  resolveActorInput,
  safeGetRun,
} from "./operation-shared";
import type { OperationSpecialHandler } from "./operations";
import type { OrchestratorContext } from "./orchestrator-context";
import { runReconcile } from "./reconcile";
import {
  getLinkedReview,
  getLinkedValidation,
  getRunIntegrationRecord,
  listRunProofs,
  persistOperationAudit,
  storeGetRunPublication,
  validationEventSummaryFor,
} from "./run-views";
import { loadSelfMaintenanceState } from "./self-maintenance";
import { integrationProofsForRun } from "./validations";

export async function executeProjectPromotionRefusal(
  ctx: OrchestratorContext,
  input: {
    body: Record<string, unknown>;
    projectId?: string;
    defaultSurface: OperationSurface;
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { evaluationKnownSecrets, store } = ctx;
  const knownSecrets = evaluationKnownSecrets;
  const body = isPlainObject(input.body) ? input.body : {};
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const source = nestedInput ?? body;
  const projectId =
    typeof input.projectId === "string" && input.projectId.trim()
      ? input.projectId.trim()
      : typeof body.projectId === "string" && body.projectId.trim()
        ? body.projectId.trim()
        : typeof source.projectId === "string" && source.projectId.trim()
          ? source.projectId.trim()
          : "";
  if (!projectId)
    return {
      status: 400,
      body: { error: "projectId or runId is required" },
    };
  const project =
    typeof store.getProject === "function"
      ? await store.getProject(projectId)
      : null;
  if (!project) return { status: 404, body: { error: "project not found" } };
  const rawActor = body.actor ?? source.actor;
  const rawAuthor = source.author ?? body.author;
  const rawSurface =
    typeof body.surface === "string"
      ? body.surface
      : typeof source.surface === "string"
        ? source.surface
        : input.defaultSurface;
  const actorInput = resolveActorInput({
    rawActor,
    rawAuthor,
    surface: rawSurface as OperationSurface,
    explicitRequired: true,
  });
  const rawReason = source.reason ?? body.reason;
  const reason = typeof rawReason === "string" ? rawReason : "";
  const rawRunId = source.runId ?? body.runId;
  const operationInput: Record<string, unknown> = {
    reason,
    branch: "main",
    ...(typeof rawRunId === "string" && rawRunId.trim()
      ? { runId: rawRunId.trim() }
      : {}),
  };
  const rawRecommendation = body.recommendation ?? source.recommendation;
  const rawConfirmation = body.confirmation ?? source.confirmation;
  const evaluation = evaluateOperationPolicy({
    kind: "promote-dev-to-main",
    actor: actorInput as Parameters<typeof evaluateOperationPolicy>[0]["actor"],
    input: operationInput,
    projectId,
    policy: isPlainObject(project.policy) ? project.policy : {},
    branch: "main",
    confirmation: rawConfirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(rawRecommendation) ? rawRecommendation : null,
    knownSecrets,
  });
  const operationId = crypto.randomUUID();
  const audit = buildOperationAudit(evaluation, {
    id: operationId,
    result: {
      status: "blocked",
      reason: evaluation.reasons[0] ?? null,
      reasons: evaluation.reasons,
      projectId,
      branch: "main",
      operationKind: "promote-dev-to-main",
      integrated: false,
      prepared: false,
    },
    knownSecrets,
  });
  const storedOperation = await persistOperationAudit(
    ctx,
    audit,
    typeof rawRunId === "string" && rawRunId.trim() ? rawRunId.trim() : null,
  );
  if (typeof store.addEvent === "function") {
    await store.addEvent(
      typeof rawRunId === "string" && rawRunId.trim() ? rawRunId.trim() : null,
      "integration.refused",
      sanitizeOperationValue(
        {
          projectId,
          mode: "integration",
          operationKind: "promote-dev-to-main",
          decision: "blocked",
          effectiveChoice: "blocked",
          reasons: evaluation.reasons,
          branch: "main",
          prepared: false,
          integrated: false,
          operation: storedOperation,
          audit: storedOperation,
        },
        knownSecrets,
      ),
      `integration:promotion-refused:${projectId}:${operationId}`,
    );
  }
  return {
    status: 403,
    body: {
      accepted: false,
      allowed: false,
      integrated: false,
      prepared: false,
      decision: "blocked",
      branch: "main",
      operationKind: "promote-dev-to-main",
      reasons: evaluation.reasons,
      operation: storedOperation,
      audit: storedOperation,
      error: `operation blocked: ${evaluation.reasons.join("; ")}`,
    },
  };
}

export async function executeIntegrationRequest(
  ctx: OrchestratorContext,
  input: {
    runId: string;
    body: Record<string, unknown>;
    defaultSurface: OperationSurface;
    kindOverride?: "promote-dev-to-main";
  },
): Promise<{ status: number; body: Record<string, unknown> }> {
  const { evaluationKnownSecrets, store, env, executeIntegration } = ctx;
  const knownSecrets = evaluationKnownSecrets;
  const existingRun = await safeGetRun(store, input.runId);
  if (!existingRun) {
    const missingBody = isPlainObject(input.body) ? input.body : {};
    const missingNested = isPlainObject(missingBody.input)
      ? missingBody.input
      : null;
    const missingSource = missingNested ?? missingBody;
    const projectIdHint =
      typeof missingBody.projectId === "string" && missingBody.projectId.trim()
        ? missingBody.projectId.trim()
        : typeof missingSource.projectId === "string" &&
            missingSource.projectId.trim()
          ? missingSource.projectId.trim()
          : "";
    if (!projectIdHint)
      return { status: 404, body: { error: "run not found" } };
    const missingProject =
      typeof store.getProject === "function"
        ? await store.getProject(projectIdHint)
        : null;
    if (!missingProject)
      return { status: 404, body: { error: "project not found" } };
    const rawActor = missingBody.actor ?? missingSource.actor;
    const rawAuthor = missingSource.author ?? missingBody.author;
    const rawSurface =
      typeof missingBody.surface === "string"
        ? missingBody.surface
        : typeof missingSource.surface === "string"
          ? missingSource.surface
          : input.defaultSurface;
    const actorInput = resolveActorInput({
      rawActor,
      rawAuthor,
      surface: rawSurface as OperationSurface,
      explicitRequired: true,
    });
    const rawReason = missingSource.reason ?? missingBody.reason;
    const reason = typeof rawReason === "string" ? rawReason : "";
    const rawBranch = missingBody.branch ?? missingSource.branch;
    const requestedBranch =
      typeof rawBranch === "string" && rawBranch.trim()
        ? rawBranch.trim()
        : typeof missingProject.baseBranch === "string" &&
            missingProject.baseBranch.trim()
          ? missingProject.baseBranch.trim()
          : "dev";
    const normalizedBranch = normalizeBranchName(requestedBranch);
    const promotion =
      input.kindOverride === "promote-dev-to-main" ||
      missingBody.kind === "promote-dev-to-main" ||
      normalizedBranch === "main";
    const operationKind: OperationKind = promotion
      ? "promote-dev-to-main"
      : "authorize-integration";
    const branch = promotion ? "main" : normalizedBranch;
    const missingCommand =
      typeof missingSource.command === "string"
        ? {
            command: redactSensitiveText(missingSource.command, knownSecrets),
          }
        : {};
    const operationInput: Record<string, unknown> =
      operationKind === "promote-dev-to-main"
        ? { reason, runId: input.runId, branch: "main", ...missingCommand }
        : {
            runId: input.runId,
            branch,
            ...(reason.trim() ? { reason } : {}),
            ...missingCommand,
          };
    const missingEvaluation = evaluateOperationPolicy({
      kind: operationKind,
      actor: actorInput as Parameters<
        typeof evaluateOperationPolicy
      >[0]["actor"],
      input: operationInput,
      projectId: missingProject.id,
      policy: isPlainObject(missingProject.policy) ? missingProject.policy : {},
      branch,
      confirmation: (missingBody.confirmation ??
        missingSource.confirmation) as Parameters<
        typeof evaluateOperationPolicy
      >[0]["confirmation"],
      recommendation: isPlainObject(
        missingBody.recommendation ?? missingSource.recommendation,
      )
        ? ((missingBody.recommendation ??
            missingSource.recommendation) as Record<string, unknown>)
        : null,
      knownSecrets,
    });
    const operationId = crypto.randomUUID();
    if (missingEvaluation.decision !== "accepted") {
      const audit = buildOperationAudit(missingEvaluation, {
        id: operationId,
        result: {
          status: missingEvaluation.decision,
          reason: missingEvaluation.reasons[0] ?? null,
          reasons: missingEvaluation.reasons,
          runId: input.runId,
          branch,
          operationKind,
          integrated: false,
          prepared: false,
          requiredAction: null,
        },
        knownSecrets,
      });
      const storedOperation = await persistOperationAudit(ctx, audit, null);
      const eventType =
        missingEvaluation.decision === "requires-confirmation"
          ? "integration.confirmation_required"
          : "integration.refused";
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          eventType,
          sanitizeOperationValue(
            {
              runId: input.runId,
              projectId: missingProject.id,
              mode: "integration",
              operationKind,
              decision: missingEvaluation.decision,
              effectiveChoice: missingEvaluation.effectiveChoice,
              reasons: missingEvaluation.reasons,
              requiredAction: null,
              branch,
              prepared: false,
              integrated: false,
              operation: storedOperation,
              audit: storedOperation,
            },
            knownSecrets,
          ),
          `integration:${input.runId}:${eventType}:${operationKind}:${branch}:${missingEvaluation.effectiveChoice}:${missingEvaluation.reasons.join("+")}`,
        );
      }
      const status =
        !missingEvaluation.checks.actor.ok || !missingEvaluation.checks.input.ok
          ? 400
          : promotion
            ? 403
            : missingEvaluation.decision === "requires-confirmation"
              ? 428
              : 403;
      return {
        status,
        body: {
          accepted: false,
          allowed: false,
          runId: input.runId,
          decision: missingEvaluation.decision,
          reasons: missingEvaluation.reasons,
          requiredAction: null,
          branch,
          operationKind,
          integrated: false,
          prepared: false,
          operation: storedOperation,
          audit: storedOperation,
          error:
            status === 400
              ? `invalid operation: ${missingEvaluation.reasons.join("; ")}`
              : missingEvaluation.decision === "requires-confirmation"
                ? "confirmation required"
                : `operation blocked: ${missingEvaluation.reasons.join("; ")}`,
        },
      };
    }
    const missingAudit = buildBlockedPreconditionAudit({
      kind: operationKind,
      actor: actorInput,
      input: operationInput,
      projectId: missingProject.id,
      policy: isPlainObject(missingProject.policy) ? missingProject.policy : {},
      branch,
      confirmation:
        missingBody.confirmation ?? missingSource.confirmation ?? null,
      recommendation:
        missingBody.recommendation ?? missingSource.recommendation ?? null,
      knownSecrets,
      reason: "run not found",
      result: {
        runId: input.runId,
        branch,
        operationKind,
        integrated: false,
        prepared: false,
        requiredAction: null,
      },
    });
    const storedOperation = await persistOperationAudit(
      ctx,
      missingAudit,
      null,
    );
    return {
      status: 404,
      body: {
        accepted: false,
        allowed: false,
        runId: input.runId,
        decision: "blocked",
        reasons: Array.isArray(missingAudit.result.reasons)
          ? missingAudit.result.reasons
          : ["run not found"],
        requiredAction: null,
        branch,
        operationKind,
        integrated: false,
        prepared: false,
        operation: storedOperation,
        audit: storedOperation,
        error: "run not found",
      },
    };
  }
  await runReconcile(ctx, "integration", { forceBase: true });
  const run = (await safeGetRun(store, existingRun.id)) ?? existingRun;
  const project =
    typeof store.getProject === "function"
      ? await store.getProject(run.projectId)
      : null;
  if (!project) return { status: 404, body: { error: "project not found" } };
  const body = isPlainObject(input.body) ? input.body : {};
  const nestedInput = isPlainObject(body.input) ? body.input : null;
  const source = nestedInput ?? body;
  const rawActor = body.actor ?? source.actor;
  const rawAuthor = source.author ?? body.author;
  const rawSurface =
    typeof body.surface === "string"
      ? body.surface
      : typeof source.surface === "string"
        ? source.surface
        : input.defaultSurface;
  const actorInput = resolveActorInput({
    rawActor,
    rawAuthor,
    surface: rawSurface as OperationSurface,
    explicitRequired: true,
  });
  const rawReason = source.reason ?? body.reason;
  const reason = typeof rawReason === "string" ? rawReason : "";
  const rawBranch = body.branch ?? source.branch;
  const requestedBranch =
    typeof rawBranch === "string" && rawBranch.trim()
      ? rawBranch.trim()
      : typeof project.baseBranch === "string" && project.baseBranch.trim()
        ? project.baseBranch.trim()
        : "dev";
  const normalizedBranch = normalizeBranchName(requestedBranch);
  const promotion =
    input.kindOverride === "promote-dev-to-main" ||
    body.kind === "promote-dev-to-main" ||
    normalizedBranch === "main";
  const operationKind: OperationKind = promotion
    ? "promote-dev-to-main"
    : "authorize-integration";
  const branch = promotion ? "main" : normalizedBranch;
  const rawRecommendation = body.recommendation ?? source.recommendation;
  const rawConfirmation = body.confirmation ?? source.confirmation;
  const commandInput =
    typeof source.command === "string"
      ? {
          command: redactSensitiveText(source.command, knownSecrets),
        }
      : {};
  const operationInput: Record<string, unknown> =
    operationKind === "promote-dev-to-main"
      ? {
          reason,
          runId: run.id,
          branch: "main",
          ...commandInput,
        }
      : {
          runId: run.id,
          branch,
          ...(reason.trim() ? { reason } : {}),
          ...commandInput,
        };
  const operationId = crypto.randomUUID();
  const integrationId = crypto.randomUUID();
  const sanitizedReason =
    typeof reason === "string" && reason.trim()
      ? redactSensitiveText(reason.trim(), knownSecrets)
      : null;
  const publication = await storeGetRunPublication(store, run.id);
  const proofs = await listRunProofs(ctx, run.id);
  const linkedReview = await getLinkedReview(ctx, run.id);
  const integrationLinkedReviewProofs =
    linkedReview && linkedReview.reviewRunId !== run.id
      ? await listRunProofs(ctx, linkedReview.reviewRunId)
      : [];
  const integrationReviewSummary = linkedReview
    ? {
        reviewRunId: linkedReview.reviewRunId,
        status: linkedReview.status,
        verdict: linkedReview.verdict,
        evaluatedCommit: linkedReview.evaluatedCommit,
        baseRef: linkedReview.baseRef,
        baseCommit: linkedReview.baseCommit,
      }
    : null;
  const validation = await getLinkedValidation(ctx, run.id);
  const validationProofs =
    validation && validation.validationRunId !== run.id
      ? await listRunProofs(ctx, validation.validationRunId)
      : [];
  const evaluatedProofs = integrationProofsForRun({
    runId: run.id,
    runProofs: proofs,
    validation,
    validationProofs,
    linkedReview,
    reviewProofs: integrationLinkedReviewProofs,
  });
  const existingIntegration =
    operationKind === "authorize-integration"
      ? await getRunIntegrationRecord(ctx, run.id)
      : null;
  const selfMaintenance = await loadSelfMaintenanceState({
    store,
    run,
    project,
    env,
    knownSecrets: evaluationKnownSecrets,
    linkedReview,
    reviewProofs: integrationLinkedReviewProofs,
    publication,
  });
  if (existingIntegration) {
    const bindingValid =
      typeof existingIntegration.branch === "string" &&
      existingIntegration.branch.trim().length > 0 &&
      typeof existingIntegration.baseRef === "string" &&
      existingIntegration.baseRef.trim().length > 0 &&
      isGitCommitSha(existingIntegration.baseCommit) &&
      isGitCommitSha(existingIntegration.evaluatedCommit) &&
      isGitCommitSha(existingIntegration.integratedCommit);
    const matchesExisting =
      bindingValid &&
      existingIntegration.branch === branch &&
      existingIntegration.projectId === run.projectId &&
      existingIntegration.runId === run.id;
    const existingSummary = {
      id: existingIntegration.id,
      branch: existingIntegration.branch,
      baseRef: existingIntegration.baseRef,
      baseCommit: existingIntegration.baseCommit,
      evaluatedCommit: existingIntegration.evaluatedCommit,
      integratedCommit: existingIntegration.integratedCommit,
    };
    if (!matchesExisting) {
      const reasonText =
        existingIntegration.branch !== branch
          ? `integration already recorded for another branch: ${existingIntegration.branch}`
          : "stored integration binding is invalid";
      const conflictEvaluation = evaluateOperationPolicy({
        kind: operationKind,
        actor: actorInput as Parameters<
          typeof evaluateOperationPolicy
        >[0]["actor"],
        input: operationInput,
        projectId: run.projectId,
        policy: isPlainObject(project.policy) ? project.policy : {},
        branch,
        confirmation: rawConfirmation as Parameters<
          typeof evaluateOperationPolicy
        >[0]["confirmation"],
        recommendation: isPlainObject(rawRecommendation)
          ? rawRecommendation
          : null,
        evidence: {
          ok: false,
          reason: reasonText,
          details: { existingIntegration: existingSummary },
        },
        knownSecrets,
      });
      const audit = buildOperationAudit(conflictEvaluation, {
        id: operationId,
        result: {
          status: "blocked",
          reason: reasonText,
          reasons: [reasonText],
          runId: run.id,
          branch,
          operationKind,
          integrated: false,
          prepared: true,
          deduplicated: false,
          existingIntegration: existingSummary,
        },
        cleanup: existingIntegration.cleanup,
        knownSecrets,
      });
      const storedOperation = await persistOperationAudit(ctx, audit, run.id);
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          run.id,
          "integration.refused",
          sanitizeOperationValue(
            {
              runId: run.id,
              projectId: run.projectId,
              mode: "integration",
              operationKind,
              decision: "blocked",
              effectiveChoice: "blocked",
              reasons: [reasonText],
              requiredAction: null,
              branch,
              prepared: true,
              integrated: false,
              existingIntegration: existingSummary,
              operation: storedOperation,
              audit: storedOperation,
            },
            knownSecrets,
          ),
          `integration:${run.id}:refused:existing-binding:${branch}:${existingIntegration.branch}:${existingIntegration.evaluatedCommit}`,
        );
      }
      return {
        status: 409,
        body: {
          accepted: false,
          allowed: false,
          runId: run.id,
          decision: "blocked",
          reasons: [reasonText],
          requiredAction: null,
          proofs: evaluatedProofs,
          validation,
          base: project.baseSnapshot ?? null,
          state: null,
          stateLabel: null,
          states: [],
          audit: storedOperation,
          operation: storedOperation,
          operationKind,
          integrated: false,
          prepared: true,
          deduplicated: false,
          branch,
          error: `integration refused: ${reasonText}`,
        },
      };
    }
    const dedupEvaluation = evaluateOperationPolicy({
      kind: operationKind,
      actor: actorInput as Parameters<
        typeof evaluateOperationPolicy
      >[0]["actor"],
      input: operationInput,
      projectId: run.projectId,
      policy: isPlainObject(project.policy) ? project.policy : {},
      branch,
      confirmation: rawConfirmation as Parameters<
        typeof evaluateOperationPolicy
      >[0]["confirmation"],
      recommendation: isPlainObject(rawRecommendation)
        ? rawRecommendation
        : null,
      evidence: {
        ok: true,
        reason: null,
        details: {
          alreadyIntegrated: true,
          deduplicated: true,
          integrationId: existingIntegration.id,
          branch: existingIntegration.branch,
          baseRef: existingIntegration.baseRef,
          baseCommit: existingIntegration.baseCommit,
          evaluatedCommit: existingIntegration.evaluatedCommit,
          integratedCommit: existingIntegration.integratedCommit,
          validationRunId: existingIntegration.validationRunId,
        },
      },
      knownSecrets,
    });
    if (dedupEvaluation.decision !== "accepted") {
      const status =
        !dedupEvaluation.checks.actor.ok || !dedupEvaluation.checks.input.ok
          ? 400
          : dedupEvaluation.decision === "requires-confirmation"
            ? 428
            : 403;
      const audit = buildOperationAudit(dedupEvaluation, {
        id: operationId,
        result: {
          status: dedupEvaluation.decision,
          reason: dedupEvaluation.reasons[0] ?? null,
          reasons: dedupEvaluation.reasons,
          runId: run.id,
          branch,
          operationKind,
          integrated: false,
          prepared: true,
          deduplicated: false,
          existingIntegration: existingSummary,
          reviewRunId: linkedReview?.reviewRunId ?? null,
          reviewStatus: linkedReview?.status ?? null,
          reviewVerdict: linkedReview?.verdict ?? null,
          validationRunId: existingIntegration.validationRunId,
          evaluatedCommit: existingIntegration.evaluatedCommit,
          baseRef: existingIntegration.baseRef,
          baseCommit: existingIntegration.baseCommit,
          requiredAction: null,
        },
        cleanup: existingIntegration.cleanup,
        knownSecrets,
      });
      const storedOperation = await persistOperationAudit(ctx, audit, run.id);
      const eventType =
        dedupEvaluation.decision === "requires-confirmation"
          ? "integration.confirmation_required"
          : "integration.refused";
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          run.id,
          eventType,
          sanitizeOperationValue(
            {
              runId: run.id,
              projectId: run.projectId,
              mode: "integration",
              operationKind,
              decision: dedupEvaluation.decision,
              effectiveChoice: dedupEvaluation.effectiveChoice,
              reasons: dedupEvaluation.reasons,
              requiredAction: null,
              branch,
              prepared: true,
              integrated: false,
              deduplicated: false,
              existingIntegration: existingSummary,
              operation: storedOperation,
              audit: storedOperation,
            },
            knownSecrets,
          ),
          `integration:${run.id}:${eventType}:existing-binding:${branch}:${dedupEvaluation.effectiveChoice}:${dedupEvaluation.reasons.join("+")}`,
        );
      }
      return {
        status,
        body: {
          accepted: false,
          allowed: false,
          runId: run.id,
          decision: dedupEvaluation.decision,
          reasons: dedupEvaluation.reasons,
          requiredAction: null,
          proofs: evaluatedProofs,
          validation,
          base: project.baseSnapshot ?? null,
          state: null,
          stateLabel: null,
          states: [],
          audit: storedOperation,
          operation: storedOperation,
          operationKind,
          integrated: false,
          prepared: true,
          deduplicated: false,
          branch,
          error:
            dedupEvaluation.decision === "requires-confirmation"
              ? "confirmation required"
              : `operation blocked: ${dedupEvaluation.reasons.join("; ")}`,
        },
      };
    }
    const dedupAudit = buildOperationAudit(dedupEvaluation, {
      id: operationId,
      effectiveChoice: "authorize-integration",
      result: {
        status: "accepted",
        reason: sanitizedReason,
        runId: run.id,
        branch,
        operationKind,
        integrated: true,
        prepared: false,
        integrationId: existingIntegration.id,
        integratedCommit: existingIntegration.integratedCommit,
        mergeCommit: null,
        alreadyIntegrated: existingIntegration.alreadyIntegrated,
        baseRef: existingIntegration.baseRef,
        baseCommit: existingIntegration.baseCommit,
        evaluatedCommit: existingIntegration.evaluatedCommit,
        reviewRunId: linkedReview?.reviewRunId ?? null,
        reviewStatus: linkedReview?.status ?? null,
        reviewVerdict: linkedReview?.verdict ?? null,
        validationRunId: existingIntegration.validationRunId,
        validationVerdict: validation?.verdict ?? null,
        operationId,
        deduplicated: true,
      },
      cleanup: existingIntegration.cleanup,
      knownSecrets,
    });
    const dedupIntegrationInput = {
      id: existingIntegration.id,
      runId: run.id,
      projectId: run.projectId,
      branch,
      baseRef: existingIntegration.baseRef,
      baseCommit: existingIntegration.baseCommit,
      evaluatedCommit: existingIntegration.evaluatedCommit,
      integratedCommit: existingIntegration.integratedCommit,
      alreadyIntegrated: existingIntegration.alreadyIntegrated,
      validationRunId: existingIntegration.validationRunId,
      operationId,
      actor: dedupEvaluation.actor,
      cleanup: existingIntegration.cleanup,
      status: "integrated" as const,
    };
    const dedupStore = store as FactoryStore & {
      acceptRunIntegration?: (input: {
        integration: typeof dedupIntegrationInput;
        operation: RecordOperationInput;
        events?: Array<{
          runId: string | null;
          type: string;
          data: Record<string, unknown>;
          idempotencyKey?: string;
        }>;
      }) => Promise<{
        integration: RunIntegrationRecord;
        operation: OperationRecord;
        deduplicated: boolean;
      }>;
    };
    let storedDedupIntegration = existingIntegration;
    let storedDedupOperation: OperationRecord;
    if (typeof dedupStore.acceptRunIntegration === "function") {
      try {
        const accepted = await dedupStore.acceptRunIntegration({
          integration: dedupIntegrationInput,
          operation: dedupAudit as unknown as RecordOperationInput,
          events: [],
        });
        storedDedupIntegration = accepted.integration;
        storedDedupOperation = accepted.operation;
      } catch (error) {
        const conflictReason = redactSensitiveText(
          error instanceof Error ? error.message : String(error),
          knownSecrets,
        );
        const blockedEvaluation = {
          ...dedupEvaluation,
          decision: "blocked" as const,
          effectiveChoice: "blocked",
          reasons: [conflictReason],
          result: {
            status: "blocked",
            reason: conflictReason,
            reasons: [conflictReason],
          },
          alternatives: dedupEvaluation.alternatives.map((alternative) => ({
            ...alternative,
            selected: alternative.option === "blocked",
            reason:
              alternative.option === "blocked"
                ? conflictReason
                : alternative.reason,
          })),
        };
        const blockedAudit = buildOperationAudit(blockedEvaluation, {
          id: operationId,
          result: {
            status: "blocked",
            reason: conflictReason,
            reasons: [conflictReason],
            runId: run.id,
            branch,
            operationKind,
            integrated: false,
            prepared: true,
            deduplicated: false,
            existingIntegration: existingSummary,
          },
          cleanup: existingIntegration.cleanup,
          knownSecrets,
        });
        const storedOperation = await persistOperationAudit(
          ctx,
          blockedAudit,
          run.id,
        );
        return {
          status: 409,
          body: {
            accepted: false,
            allowed: false,
            runId: run.id,
            decision: "blocked",
            reasons: [conflictReason],
            requiredAction: null,
            proofs: evaluatedProofs,
            validation,
            base: project.baseSnapshot ?? null,
            state: null,
            stateLabel: null,
            states: [],
            audit: storedOperation,
            operation: storedOperation,
            operationKind,
            integrated: false,
            prepared: true,
            deduplicated: false,
            branch,
            error: `integration refused: ${conflictReason}`,
          },
        };
      }
    } else {
      storedDedupOperation = await persistOperationAudit(
        ctx,
        buildOperationAudit(dedupEvaluation, {
          id: operationId,
          effectiveChoice: "deduplicate-integration",
          result: {
            ...dedupAudit.result,
            status: "deduplicated",
            deduplicated: true,
          },
          cleanup: existingIntegration.cleanup,
          knownSecrets,
        }),
        run.id,
      );
    }
    const dedupReviewProofs =
      linkedReview && linkedReview.reviewRunId !== run.id
        ? await listRunProofs(ctx, linkedReview.reviewRunId)
        : [];
    const dedupAcceptanceProofs = acceptanceProofsForRun({
      runId: run.id,
      linkedReview,
      runProofs: proofs,
      reviewProofs: dedupReviewProofs,
    });
    const dedupEnvironmentPublication = await getEnvironmentPublicationRecord(
      store,
      run.id,
    );
    const dedupAcceptance = evaluateAcceptanceForRun({
      run,
      project,
      proofs: dedupAcceptanceProofs,
      linkedReview,
      publication,
      integration: storedDedupIntegration,
      environmentPublication: dedupEnvironmentPublication,
    });
    return {
      status: 200,
      body: {
        accepted: true,
        allowed: true,
        runId: run.id,
        decision: storedDedupOperation.decision,
        reasons: [],
        requiredAction: null,
        proofs: dedupAcceptanceProofs,
        validation,
        base: project.baseSnapshot ?? null,
        state: dedupAcceptance.state,
        stateLabel: dedupAcceptance.stateLabel,
        states: dedupAcceptance.states,
        acceptance: dedupAcceptance,
        audit: storedDedupOperation,
        operation: storedDedupOperation,
        operationKind,
        integrated: true,
        prepared: false,
        branch,
        integratedCommit: storedDedupIntegration.integratedCommit,
        integrationRecord: storedDedupIntegration,
        deduplicated: true,
        selfMaintenance,
      },
    };
  }
  const gate = await evaluateIntegrationGate(store, {
    run,
    project,
    proofs: evaluatedProofs,
    publication,
    linkedReview,
    validation,
    selfMaintenance,
  });
  const evaluationBaseCommit = gate.currentBase?.commit ?? null;
  const evaluationCommit = gate.expectedEvaluatedCommit ?? null;
  let evidenceReason: string | null = null;
  if (!gate.allowed)
    evidenceReason =
      gate.reasons.join(", ") || "integration validation unavailable";
  else if (!isGitCommitSha(evaluationCommit))
    evidenceReason = "evaluated-commit-unavailable";
  else if (!isGitCommitSha(evaluationBaseCommit))
    evidenceReason = "base-unobserved";
  const evidenceReady = evidenceReason === null;
  const evaluation = evaluateOperationPolicy({
    kind: operationKind,
    actor: actorInput as Parameters<typeof evaluateOperationPolicy>[0]["actor"],
    input: operationInput,
    projectId: run.projectId,
    policy: isPlainObject(project.policy) ? project.policy : {},
    branch,
    confirmation: rawConfirmation as Parameters<
      typeof evaluateOperationPolicy
    >[0]["confirmation"],
    recommendation: isPlainObject(rawRecommendation) ? rawRecommendation : null,
    evidence:
      operationKind === "authorize-integration"
        ? {
            ok: evidenceReady,
            reason: evidenceReason,
            details: {
              allowed: gate.allowed,
              reasons: gate.reasons,
              missingKinds: gate.missingKinds,
              requiredAction: gate.requiredAction,
              validationRunId: validation?.validationRunId ?? null,
              validationStatus: validation?.status ?? null,
              staleProofs: gate.staleProofs,
              baseRef: gate.currentBase?.ref ?? null,
              baseCommit: evaluationBaseCommit,
              evaluatedCommit: evaluationCommit,
            },
          }
        : null,
    knownSecrets,
  });
  if (evaluation.decision !== "accepted") {
    const prepared = operationKind === "authorize-integration" && gate.allowed;
    const result: Record<string, unknown> = {
      status: evaluation.decision,
      reason: evaluation.reasons[0] ?? null,
      reasons: evaluation.reasons,
      runId: run.id,
      branch,
      operationKind,
      integrated: false,
      prepared,
      ...(operationKind === "authorize-integration"
        ? {
            requiredAutonomy: evaluation.requiredAutonomy,
            effectiveAutonomy: evaluation.effectiveAutonomy,
            reviewRunId: linkedReview?.reviewRunId ?? null,
            reviewStatus: linkedReview?.status ?? null,
            reviewVerdict: linkedReview?.verdict ?? null,
            validationRunId: validation?.validationRunId ?? null,
            evaluatedCommit: evaluationCommit,
            baseRef: gate.currentBase?.ref ?? null,
            baseCommit: evaluationBaseCommit,
            requiredAction: gate.requiredAction,
          }
        : {}),
    };
    const audit = buildOperationAudit(evaluation, {
      id: operationId,
      result,
      knownSecrets,
    });
    const storedOperation = await persistOperationAudit(ctx, audit, run.id);
    const evidenceCheck = evaluation.checks.evidence;
    const policyReasons = evaluation.reasons.filter(
      (reason) =>
        !(
          evidenceCheck &&
          !evidenceCheck.ok &&
          reason === evidenceCheck.reason
        ),
    );
    const responseReasons = promotion
      ? evaluation.reasons
      : gate.allowed
        ? evaluation.reasons
        : Array.from(new Set([...gate.reasons, ...policyReasons]));
    let status: number;
    if (promotion) status = 403;
    else if (!evaluation.checks.actor.ok || !evaluation.checks.input.ok)
      status = 400;
    else if (evidenceCheck && !evidenceCheck.ok) status = 409;
    else if (evaluation.decision === "requires-confirmation") status = 428;
    else status = 403;
    const error =
      status === 400
        ? `invalid operation: ${responseReasons.join("; ")}`
        : evaluation.decision === "requires-confirmation"
          ? "confirmation required"
          : !gate.allowed && operationKind === "authorize-integration"
            ? `integration refused: ${gate.reasons.join(", ")}; required action: ${gate.requiredAction}`
            : `operation blocked: ${evaluation.reasons.join("; ")}`;
    const validationEventSummary = validationEventSummaryFor(ctx, validation);
    const eventType =
      evaluation.decision === "requires-confirmation"
        ? "integration.confirmation_required"
        : "integration.refused";
    if (typeof store.addEvent === "function") {
      await store.addEvent(
        run.id,
        eventType,
        sanitizeOperationValue(
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "integration",
            operationKind,
            decision: evaluation.decision,
            effectiveChoice: evaluation.effectiveChoice,
            reasons: responseReasons,
            requiredAction: gate.requiredAction,
            missingKinds: gate.missingKinds,
            staleProofs: gate.staleProofs.map((stale) => ({
              id: stale.id,
              kind: stale.kind,
              reasons: stale.reasons,
              baseRef: stale.baseRef,
              baseCommit: stale.baseCommit,
              evaluatedCommit: stale.evaluatedCommit,
            })),
            baseRef: gate.currentBase?.ref ?? null,
            baseCommit: evaluationBaseCommit,
            expectedEvaluatedCommit: evaluationCommit,
            branch,
            prepared,
            integrated: false,
            reviewRunId: linkedReview?.reviewRunId ?? null,
            validationRunId: validation?.validationRunId ?? null,
            review: integrationReviewSummary,
            validation: validationEventSummary,
            selfMaintenance,
            operation: storedOperation,
            audit: storedOperation,
          },
          knownSecrets,
        ),
        `integration:${run.id}:${eventType}:${operationKind}:${branch}:${gate.currentBase?.ref ?? "none"}:${evaluationBaseCommit ?? "none"}:${evaluationCommit ?? "none"}:${responseReasons.join("+")}:${evaluation.effectiveChoice}`,
      );
    }
    return {
      status,
      body: {
        ...gate,
        accepted: false,
        allowed: false,
        runId: run.id,
        decision: evaluation.decision,
        reasons: responseReasons,
        requiredAction: gate.requiredAction,
        missingKinds: gate.missingKinds,
        staleProofs: gate.staleProofs,
        proofs: evaluatedProofs,
        validation,
        base: project.baseSnapshot ?? null,
        state: null,
        stateLabel: null,
        states: [],
        audit: storedOperation,
        operation: storedOperation,
        operationKind,
        integrated: false,
        prepared,
        branch,
        selfMaintenance,
        error,
      },
    };
  }
  const integrationIntentStore = store as FactoryStore & {
    createRunIntegrationIntent?: (input: {
      operationId: string;
      runId: string;
      projectId: string;
      branch: string;
      baseRef: string;
      baseCommit: string;
      evaluatedCommit: string;
      actor: OperationActor;
    }) => Promise<unknown>;
    setRunIntegrationIntentWorkspace?: (
      operationId: string,
      workspacePath: string,
    ) => Promise<unknown>;
    finishRunIntegrationIntent?: (
      operationId: string,
      input: {
        status: "accepted" | "failed";
        error?: string | null;
        cleanup?: OperationCleanupAudit;
        workspacePath?: string | null;
      },
    ) => Promise<unknown>;
  };
  let integrationIntentCreated = false;
  if (typeof integrationIntentStore.createRunIntegrationIntent === "function") {
    try {
      await integrationIntentStore.createRunIntegrationIntent({
        operationId,
        runId: run.id,
        projectId: run.projectId,
        branch,
        baseRef: gate.currentBase!.ref,
        baseCommit: gate.currentBase!.commit,
        evaluatedCommit: evaluationCommit!,
        actor: evaluation.actor,
      });
      integrationIntentCreated = true;
    } catch (error) {
      const reason = `integration intent persistence failed: ${redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        knownSecrets,
      )}`;
      const blockedEvaluation = {
        ...evaluation,
        decision: "blocked" as const,
        effectiveChoice: "blocked",
        reasons: [reason],
        result: { status: "blocked", reason, reasons: [reason] },
        alternatives: evaluation.alternatives.map((alternative) => ({
          ...alternative,
          selected: alternative.option === "blocked",
          reason:
            alternative.option === "blocked" ? reason : alternative.reason,
        })),
      };
      const audit = buildOperationAudit(blockedEvaluation, {
        id: operationId,
        result: {
          status: "blocked",
          reason,
          reasons: [reason],
          runId: run.id,
          branch,
          operationKind,
          integrated: false,
          prepared: true,
          requiredAction: null,
        },
        knownSecrets,
      });
      const storedOperation = await persistOperationAudit(ctx, audit, run.id);
      return {
        status: 500,
        body: {
          accepted: false,
          allowed: false,
          runId: run.id,
          decision: "blocked",
          reasons: [reason],
          requiredAction: null,
          proofs: evaluatedProofs,
          validation,
          base: project.baseSnapshot ?? null,
          state: null,
          stateLabel: null,
          states: [],
          audit: storedOperation,
          operation: storedOperation,
          operationKind,
          integrated: false,
          prepared: true,
          branch,
          error: reason,
        },
      };
    }
  }
  let execution: Awaited<ReturnType<IntegrationExecutor>>;
  try {
    execution = await executeIntegration({
      project,
      branch,
      baseCommit: evaluationBaseCommit!,
      evaluatedCommit: evaluationCommit!,
      candidateRefs: candidateRefsForRun({
        runId: run.id,
        branchOwnerRunId: linkedReview?.branchOwnerRunId ?? null,
      }),
      knownSecrets,
      ...(integrationIntentCreated &&
      typeof integrationIntentStore.setRunIntegrationIntentWorkspace ===
        "function"
        ? {
            onWorkspaceCreated: async (workspacePath: string) => {
              await integrationIntentStore.setRunIntegrationIntentWorkspace!(
                operationId,
                workspacePath,
              );
            },
          }
        : {}),
    });
  } catch (error) {
    const executionError =
      error instanceof IntegrationExecutionError
        ? error
        : new IntegrationExecutionError(
            "integration-failed",
            redactSensitiveText(
              error instanceof Error ? error.message : String(error),
              knownSecrets,
            ),
          );
    const failureReason = redactSensitiveText(
      `${executionError.reason}: ${executionError.message}`,
      knownSecrets,
    );
    if (
      integrationIntentCreated &&
      typeof integrationIntentStore.finishRunIntegrationIntent === "function"
    ) {
      try {
        await integrationIntentStore.finishRunIntegrationIntent(operationId, {
          status: "failed",
          error: failureReason,
          cleanup: executionError.cleanup,
          workspacePath: executionError.workspacePath ?? null,
        });
      } catch {
        // Intent remains pending and is reconciled later.
      }
    }
    const failedEvaluation = {
      ...evaluation,
      decision: "blocked" as const,
      effectiveChoice: "blocked",
      reasons: [failureReason],
      result: { status: "blocked", reason: failureReason },
      alternatives: evaluation.alternatives.map((alternative) => ({
        ...alternative,
        selected: alternative.option === "blocked",
        reason:
          alternative.option === "blocked" ? failureReason : alternative.reason,
      })),
    };
    const audit = buildOperationAudit(failedEvaluation, {
      id: operationId,
      result: {
        status: "blocked",
        reason: failureReason,
        reasons: [failureReason],
        runId: run.id,
        branch,
        operationKind,
        integrated: false,
        prepared: true,
        validationRunId: validation?.validationRunId ?? null,
        requiredAction: "new-execution",
      },
      cleanup: executionError.cleanup,
      knownSecrets,
    });
    const storedOperation = await persistOperationAudit(ctx, audit, run.id);
    if (typeof store.addEvent === "function") {
      await store.addEvent(
        run.id,
        "integration.refused",
        sanitizeOperationValue(
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "integration",
            operationKind,
            decision: "blocked",
            reasons: [failureReason],
            requiredAction: "new-execution",
            branch,
            prepared: true,
            integrated: false,
            validation: validationEventSummaryFor(ctx, validation),
            operation: storedOperation,
            audit: storedOperation,
          },
          knownSecrets,
        ),
        `integration:${run.id}:refused:${operationKind}:${branch}:${evaluationBaseCommit}:${evaluationCommit}:${failureReason}`,
      );
    }
    return {
      status: 409,
      body: {
        ...gate,
        accepted: false,
        allowed: false,
        runId: run.id,
        decision: "blocked",
        reasons: [failureReason],
        requiredAction: "new-execution",
        proofs: evaluatedProofs,
        validation,
        base: project.baseSnapshot ?? null,
        state: null,
        stateLabel: null,
        states: [],
        audit: storedOperation,
        operation: storedOperation,
        operationKind,
        integrated: false,
        prepared: true,
        branch,
        cleanup: executionError.cleanup,
        cleanupPending: executionError.cleanup.status !== "completed",
        workspaceCleanupStatus: executionError.cleanup.status,
        error: `integration refused: ${failureReason}`,
      },
    };
  }
  const cleanup = execution.cleanup ?? {
    required: true,
    status: "completed" as const,
    actions: ["removed isolated integration workspace"],
  };
  const audit = buildOperationAudit(evaluation, {
    id: operationId,
    effectiveChoice: "authorize-integration",
    result: {
      status: "accepted",
      reason: sanitizedReason,
      runId: run.id,
      branch,
      operationKind,
      integrated: true,
      prepared: false,
      integrationId,
      integratedCommit: execution.integratedCommit,
      mergeCommit: execution.mergeCommit,
      alreadyIntegrated: execution.alreadyIntegrated,
      baseRef: gate.currentBase!.ref,
      baseCommit: gate.currentBase!.commit,
      evaluatedCommit: evaluationCommit,
      reviewRunId: linkedReview?.reviewRunId ?? null,
      reviewStatus: linkedReview?.status ?? null,
      reviewVerdict: linkedReview?.verdict ?? null,
      validationRunId: validation?.validationRunId ?? null,
      validationVerdict: validation?.verdict ?? null,
      operationId,
    },
    cleanup,
    knownSecrets,
  });
  const integrationInput = {
    id: integrationId,
    runId: run.id,
    projectId: run.projectId,
    branch,
    baseRef: gate.currentBase!.ref,
    baseCommit: gate.currentBase!.commit,
    evaluatedCommit: evaluationCommit!,
    integratedCommit: execution.integratedCommit,
    alreadyIntegrated: execution.alreadyIntegrated,
    validationRunId: validation?.validationRunId ?? null,
    operationId,
    actor: evaluation.actor,
    cleanup,
    status: "integrated" as const,
  };
  const integrationEventData = sanitizeOperationValue(
    {
      runId: run.id,
      projectId: run.projectId,
      mode: "integration",
      operationKind,
      branch,
      baseRef: gate.currentBase!.ref,
      baseCommit: gate.currentBase!.commit,
      evaluatedCommit: evaluationCommit,
      expectedEvaluatedCommit: evaluationCommit,
      proofIds: evaluatedProofs.map((proof) => proof.id),
      requiredKinds: gate.requiredKinds,
      reviewRunId: linkedReview?.reviewRunId ?? null,
      validationRunId: validation?.validationRunId ?? null,
      review: integrationReviewSummary,
      validation: validationEventSummaryFor(ctx, validation),
      state: "delivery-integrated",
      stateLabel: "Entrega integrada",
      integrated: true,
      integratedCommit: execution.integratedCommit,
      alreadyIntegrated: execution.alreadyIntegrated,
      selfMaintenance,
      audit,
      operation: audit,
    },
    knownSecrets,
  );
  const integrationStore = store as FactoryStore & {
    acceptRunIntegration?: (input: {
      integration: typeof integrationInput;
      operation: RecordOperationInput;
      events?: Array<{
        runId: string | null;
        type: string;
        data: Record<string, unknown>;
        idempotencyKey?: string;
      }>;
      intentOperationId?: string;
      baseObservation?: {
        projectId: string;
        ref: string;
        commit: string;
      };
    }) => Promise<{
      integration: RunIntegrationRecord;
      operation: OperationRecord;
      deduplicated: boolean;
      baseObservation?: {
        projectId: string;
        base: { ref: string; commit: string };
        previousBase: { ref: string; commit: string } | null;
        changed: boolean;
        invalidated: unknown[];
      } | null;
    }>;
  };
  const grantedKey = `integration:${run.id}:granted:${operationKind}:${branch}:${gate.currentBase!.ref}:${gate.currentBase!.commit}:${evaluationCommit}:${execution.integratedCommit}`;
  const recordedKey = `integration:${run.id}:recorded:${branch}:${execution.integratedCommit}`;
  let storedIntegration: RunIntegrationRecord;
  let storedOperation: OperationRecord;
  let deduplicated = false;
  let baseObservationHandled = false;
  if (typeof integrationStore.acceptRunIntegration === "function") {
    try {
      const accepted = await integrationStore.acceptRunIntegration({
        integration: integrationInput,
        operation: audit as unknown as RecordOperationInput,
        events: [
          {
            runId: run.id,
            type: "integration.granted",
            data: integrationEventData,
            idempotencyKey: grantedKey,
          },
          {
            runId: run.id,
            type: "integration.recorded",
            data: integrationEventData,
            idempotencyKey: recordedKey,
          },
        ],
        ...(integrationIntentCreated ? { intentOperationId: operationId } : {}),
        baseObservation: {
          projectId: run.projectId,
          ref: gate.currentBase!.ref,
          commit: execution.integratedCommit,
        },
      });
      storedIntegration = accepted.integration;
      storedOperation = accepted.operation;
      deduplicated = accepted.deduplicated;
      baseObservationHandled =
        "baseObservation" in accepted && accepted.baseObservation != null;
    } catch (error) {
      const failureReason = redactSensitiveText(
        `integration persistence failed: ${
          error instanceof Error ? error.message : String(error)
        }`,
        knownSecrets,
      );
      if (
        integrationIntentCreated &&
        typeof integrationIntentStore.finishRunIntegrationIntent === "function"
      ) {
        try {
          await integrationIntentStore.finishRunIntegrationIntent(operationId, {
            status: "failed",
            error: failureReason,
            cleanup,
            workspacePath: execution.workspacePath ?? null,
          });
        } catch {
          // Intent remains pending and is reconciled later.
        }
      }
      const blockedEvaluation = {
        ...evaluation,
        decision: "blocked" as const,
        effectiveChoice: "blocked",
        reasons: [failureReason],
        result: {
          status: "blocked",
          reason: failureReason,
          reasons: [failureReason],
        },
        alternatives: evaluation.alternatives.map((alternative) => ({
          ...alternative,
          selected: alternative.option === "blocked",
          reason:
            alternative.option === "blocked"
              ? failureReason
              : alternative.reason,
        })),
      };
      const failureAudit = buildOperationAudit(blockedEvaluation, {
        id: operationId,
        result: {
          status: "blocked",
          reason: failureReason,
          reasons: [failureReason],
          runId: run.id,
          branch,
          operationKind,
          integrated: false,
          prepared: true,
          remoteIntegrated: true,
          integratedCommit: execution.integratedCommit,
          requiredAction: "new-execution",
        },
        cleanup,
        knownSecrets,
      });
      let storedFailure: OperationRecord | null = null;
      try {
        storedFailure = await persistOperationAudit(ctx, failureAudit, run.id);
        if (typeof store.addEvent === "function") {
          await store.addEvent(
            run.id,
            "integration.refused",
            sanitizeOperationValue(
              {
                runId: run.id,
                projectId: run.projectId,
                mode: "integration",
                operationKind,
                decision: "blocked",
                reasons: [failureReason],
                requiredAction: "new-execution",
                branch,
                prepared: true,
                integrated: false,
                remoteIntegrated: true,
                integratedCommit: execution.integratedCommit,
                cleanup,
                validation: validationEventSummaryFor(ctx, validation),
                operation: storedFailure,
                audit: storedFailure,
              },
              knownSecrets,
            ),
            `integration:${run.id}:refused:persistence:${operationId}:${failureReason}`,
          );
        }
      } catch {
        // The durable intent remains for reconciliation/audit recovery.
      }
      const isConflict =
        error instanceof StoreError && error.code === "integration-conflict";
      return {
        status: isConflict ? 409 : 500,
        body: {
          accepted: false,
          allowed: false,
          runId: run.id,
          decision: "blocked",
          reasons: [failureReason],
          requiredAction: "new-execution",
          proofs: evaluatedProofs,
          validation,
          base: project.baseSnapshot ?? null,
          state: null,
          stateLabel: null,
          states: [],
          audit: storedFailure,
          operation: storedFailure,
          operationKind,
          integrated: false,
          prepared: true,
          remoteIntegrated: true,
          integratedCommit: execution.integratedCommit,
          cleanup,
          cleanupPending: cleanup.status !== "completed",
          intentPending: integrationIntentCreated,
          branch,
          error: failureReason,
        },
      };
    }
  } else {
    storedIntegration = {
      version: 1,
      ...integrationInput,
      createdAt: new Date().toISOString(),
    };
    storedOperation = await persistOperationAudit(ctx, audit, run.id);
    if (typeof store.addEvent === "function") {
      await store.addEvent(
        run.id,
        "integration.granted",
        integrationEventData,
        grantedKey,
      );
      await store.addEvent(
        run.id,
        "integration.recorded",
        integrationEventData,
        recordedKey,
      );
    }
  }
  if (
    integrationIntentCreated &&
    typeof integrationIntentStore.finishRunIntegrationIntent === "function"
  ) {
    try {
      await integrationIntentStore.finishRunIntegrationIntent(operationId, {
        status: "accepted",
        cleanup,
        workspacePath: execution.workspacePath ?? null,
      });
    } catch {
      // The durable intent is reconciled against run_integrations later.
    }
  }
  let baseObservationPending = false;
  let baseObservationError: string | null = null;
  if (
    !baseObservationHandled &&
    typeof store.observeProjectBase === "function"
  ) {
    try {
      await store.observeProjectBase({
        projectId: run.projectId,
        ref: gate.currentBase!.ref,
        commit: execution.integratedCommit,
      });
    } catch (error) {
      baseObservationPending = true;
      baseObservationError = redactSensitiveText(
        error instanceof Error ? error.message : String(error),
        knownSecrets,
      );
      if (typeof store.addEvent === "function") {
        try {
          await store.addEvent(
            null,
            "project.base-observation-failed",
            sanitizeOperationValue(
              {
                projectId: run.projectId,
                runId: run.id,
                operationId,
                integrationId,
                ref: gate.currentBase!.ref,
                commit: execution.integratedCommit,
                error: baseObservationError,
              },
              knownSecrets,
            ),
            `project-base-observation-failed:${run.projectId}:${execution.integratedCommit}`,
          );
        } catch {
          // Base monitoring retries observation on later reconciliation.
        }
      }
    }
  }
  const freshProject =
    typeof store.getProject === "function"
      ? ((await store.getProject(run.projectId)) ?? project)
      : project;
  const freshProofs = await listRunProofs(ctx, run.id);
  const freshReview = (await getLinkedReview(ctx, run.id)) ?? linkedReview;
  const freshReviewProofs =
    freshReview && freshReview.reviewRunId !== run.id
      ? await listRunProofs(ctx, freshReview.reviewRunId)
      : [];
  const freshAcceptanceProofs = acceptanceProofsForRun({
    runId: run.id,
    linkedReview: freshReview,
    runProofs: freshProofs,
    reviewProofs: freshReviewProofs,
  });
  const freshValidation =
    (await getLinkedValidation(ctx, run.id)) ?? validation;
  const freshEnvironmentPublication = await getEnvironmentPublicationRecord(
    store,
    run.id,
  );
  const freshAcceptance = evaluateAcceptanceForRun({
    run,
    project: freshProject,
    proofs: freshAcceptanceProofs,
    linkedReview: freshReview,
    publication,
    integration: storedIntegration,
    environmentPublication: freshEnvironmentPublication,
  });
  return {
    status: 200,
    body: {
      ...gate,
      accepted: true,
      allowed: true,
      runId: run.id,
      decision: storedOperation.decision,
      reasons: [],
      requiredAction: null,
      proofs: freshAcceptanceProofs,
      validation: freshValidation,
      base: freshProject?.baseSnapshot ?? project.baseSnapshot ?? null,
      state: freshAcceptance.state,
      stateLabel: freshAcceptance.stateLabel,
      states: freshAcceptance.states,
      acceptance: freshAcceptance,
      audit: storedOperation,
      operation: storedOperation,
      operationKind,
      integrated: true,
      prepared: false,
      branch,
      integratedCommit: storedIntegration.integratedCommit,
      integrationRecord: storedIntegration,
      deduplicated,
      selfMaintenance,
      cleanup,
      cleanupPending: cleanup.status !== "completed",
      workspaceCleanupStatus: cleanup.status,
      baseObservationPending,
      baseObservationError,
    },
  };
}

export async function executeIntegrationSpecial(
  ctx: OrchestratorContext,
  input: Parameters<OperationSpecialHandler>[0],
): ReturnType<OperationSpecialHandler> {
  if (
    input.kind !== "authorize-integration" &&
    input.kind !== "promote-dev-to-main"
  )
    return null;
  const body = isPlainObject(input.body) ? input.body : {};
  const nested = isPlainObject(body.input) ? body.input : null;
  const rawRunId =
    input.pathRunId ??
    (typeof body.runId === "string"
      ? body.runId
      : typeof nested?.runId === "string"
        ? nested.runId
        : "");
  const runId = typeof rawRunId === "string" ? rawRunId.trim() : "";
  if (input.kind === "promote-dev-to-main" && !runId)
    return executeProjectPromotionRefusal(ctx, {
      body,
      defaultSurface: input.defaultSurface,
    });
  if (!runId)
    return {
      status: 400,
      body: { error: "runId is required for integration operations" },
    };
  return executeIntegrationRequest(ctx, {
    runId,
    body: { ...body, kind: input.kind },
    defaultSurface: input.defaultSurface,
    ...(input.kind === "promote-dev-to-main"
      ? { kindOverride: "promote-dev-to-main" as const }
      : {}),
  });
}
