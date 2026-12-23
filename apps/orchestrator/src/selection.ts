import {
  classifyFallbackCause,
  classifyTicket,
  formatSelectionDecisionLines,
  isFallbackCause,
  isPlainObject,
  selectExecution,
  selectionDecisionEventData,
  type FallbackCause,
  type SelectExecutionInput,
  type SelectionBudgetFacts,
  type DeliveryEvidence,
  type SelectionCostObservation,
  type SelectionDecision,
  type SelectionFallbackContext,
  type SelectionFallbackPrevious,
  type SelectionQuotaFacts,
  type SelectionModelRecommendation,
  type SelectionRunnerCandidateEvaluation,
  type SelectionRunnerDecision,
} from "@software-factory/core";
import type { ProjectRecord, RunRecord } from "@software-factory/store";

export type SelectionProject = Pick<ProjectRecord, "policy">;

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

export function runnerDecisionFromRun(
  run: Pick<RunRecord, "selection">,
  runnerId: string,
): SelectionRunnerDecision {
  if (isPlainObject(run.selection)) {
    const selection = run.selection;
    const selectedRunnerId =
      typeof selection.selectedRunnerId === "string"
        ? selection.selectedRunnerId
        : selection.selectedRunnerId === null
          ? null
          : undefined;
    if (selectedRunnerId !== undefined) {
      const evaluations: SelectionRunnerCandidateEvaluation[] = Array.isArray(
        selection.evaluations,
      )
        ? selection.evaluations
            .filter(
              (entry): entry is Record<string, unknown> =>
                isPlainObject(entry) &&
                typeof entry.runnerId === "string",
            )
            .map((entry) => ({
              runnerId: entry.runnerId as string,
              runnerName:
                typeof entry.runnerName === "string"
                  ? entry.runnerName
                  : null,
              profile:
                typeof entry.profile === "string" ? entry.profile : null,
              eligible: entry.eligible === true,
              selected: entry.selected === true,
              reasons: stringArray(entry.reasons),
            }))
        : [];
      return {
        selectedRunnerId,
        selectedRunnerName:
          typeof selection.selectedRunnerName === "string"
            ? selection.selectedRunnerName
            : null,
        selectedProfile:
          typeof selection.selectedProfile === "string"
            ? selection.selectedProfile
            : null,
        selectedFitRank:
          typeof selection.selectedFitRank === "number"
            ? selection.selectedFitRank
            : null,
        selectedHeadroom:
          typeof selection.selectedHeadroom === "number"
            ? selection.selectedHeadroom
            : null,
        evaluations,
        reasons: stringArray(selection.reasons),
      };
    }
  }
  // Single-runner compatibility: legacy/assigned Runs without a persisted
  // multi-runner selection still choose the model and keep the assigned
  // Runner as the selected dimension.
  return {
    selectedRunnerId: runnerId,
    selectedRunnerName: null,
    selectedProfile: null,
    selectedFitRank: null,
    selectedHeadroom: null,
    evaluations: [
      {
        runnerId,
        runnerName: null,
        profile: null,
        eligible: true,
        selected: true,
        reasons: [],
      },
    ],
    reasons: [],
  };
}

export function modelRecommendationFromRun(
  run: Pick<RunRecord, "classification">,
): SelectionModelRecommendation | null {
  const classification = run.classification;
  if (classification?.recommendation?.source !== "decision-model") return null;
  return {
    modelTier:
      classification.recommendedModelTier ??
      classification.recommendation.modelTier,
    effort:
      classification.recommendedEffort ??
      classification.recommendation.effort,
    alternativeId: null,
    definitionId: null,
    definitionVersion: null,
    evaluationId: null,
  };
}

export function selectionInputFromRun(input: {
  run: Pick<
    RunRecord,
    | "task"
    | "ticketRef"
    | "prompt"
    | "modelTier"
    | "classification"
  >;
  project: SelectionProject;
  available: readonly string[];
  attempted: readonly string[];
  budget?: SelectionBudgetFacts | null;
  costObservations?: readonly SelectionCostObservation[];
  deliveryEvidence?: readonly DeliveryEvidence[];
  quota?: SelectionQuotaFacts | null;
  fallback?: SelectionFallbackContext | null;
  now?: Date | string;
}): SelectExecutionInput {
  const classification =
    input.run.classification ??
    classifyTicket({
      title: input.run.ticketRef,
      body: input.run.prompt,
    });
  const explicitModelTier =
    input.run.classification === null ||
    input.run.classification === undefined ||
    input.run.modelTier !== input.run.classification.recommendedModelTier;
  return {
    task: input.run.task,
    policy: input.project.policy ?? {},
    catalog: input.available,
    classification,
    modelTier: input.run.modelTier,
    explicitModelTier,
    attempted: input.attempted,
    modelRecommendation: modelRecommendationFromRun(input.run),
    ...(input.budget !== undefined ? { budget: input.budget } : {}),
    ...(input.costObservations !== undefined
      ? { costObservations: input.costObservations }
      : {}),
    ...(input.deliveryEvidence !== undefined
      ? { deliveryEvidence: input.deliveryEvidence }
      : {}),
    ...(input.quota !== undefined ? { quota: input.quota } : {}),
    ...(input.fallback !== undefined ? { fallback: input.fallback } : {}),
    ...(input.now !== undefined ? { now: input.now } : {}),
  };
}

export function computeRunSelectionDecision(input: {
  run: Pick<
    RunRecord,
    | "task"
    | "ticketRef"
    | "prompt"
    | "modelTier"
    | "classification"
    | "selection"
  >;
  project: SelectionProject;
  runnerId: string;
  available: readonly string[];
  attempted: readonly string[];
  budget?: SelectionBudgetFacts | null;
  costObservations?: readonly SelectionCostObservation[];
  deliveryEvidence?: readonly DeliveryEvidence[];
  quota?: SelectionQuotaFacts | null;
  fallback?: SelectionFallbackContext | null;
  now?: Date | string;
  runnerSelection?: SelectionRunnerDecision | null;
}): SelectionDecision {
  return selectExecution({
    ...selectionInputFromRun(input),
    runnerSelection:
      input.runnerSelection ??
      runnerDecisionFromRun(input.run, input.runnerId),
  });
}

function normalizeFallbackPrevious(value: unknown): SelectionFallbackPrevious {
  if (!isPlainObject(value)) return {};
  const text = (key: string): string | null | undefined => {
    const entry = value[key];
    if (typeof entry === "string") {
      const trimmed = entry.trim();
      return trimmed.length > 0 ? trimmed : undefined;
    }
    return entry === null ? null : undefined;
  };
  const effort = value.effort;
  return {
    ...(text("runnerId") !== undefined ? { runnerId: text("runnerId") } : {}),
    ...(text("harness") !== undefined ? { harness: text("harness") } : {}),
    ...(text("provider") !== undefined ? { provider: text("provider") } : {}),
    ...(text("model") !== undefined ? { model: text("model") } : {}),
    ...(text("account") !== undefined ? { account: text("account") } : {}),
    ...(effort === "low" || effort === "medium" || effort === "high"
      ? { effort }
      : effort === null
        ? { effort: null }
        : {}),
    ...(text("spec") !== undefined ? { spec: text("spec") } : {}),
  };
}

export function pendingFallbackContextFromRun(
  run: Pick<RunRecord, "selection">,
): SelectionFallbackContext | null {
  if (!isPlainObject(run.selection)) return null;
  const pending = run.selection.pendingFallback;
  if (
    !isPlainObject(pending) ||
    !isFallbackCause(pending.cause) ||
    !isPlainObject(pending.previous)
  )
    return null;
  return {
    cause: pending.cause,
    previous: normalizeFallbackPrevious(pending.previous),
  };
}

export function selectionWithoutPendingFallback(
  selection: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null | undefined {
  if (!isPlainObject(selection)) return selection;
  const copy = { ...selection };
  delete copy.pendingFallback;
  return copy;
}

export function blockedRunnerFallbackDecision(
  decision: SelectionDecision,
  error: string,
): SelectionDecision {
  const reasons = [...new Set([...decision.reasons, error])];
  return {
    ...structuredClone(decision),
    choice: null,
    alternatives: [],
    reasons,
    fallback: decision.fallback
      ? {
          ...decision.fallback,
          changedDimensions: [],
          outcome: "blocked",
          blockedReason: "no-eligible-alternative",
        }
      : null,
    summary: `Seleção determinística bloqueada (fallback runner-saturation): ${error}`,
  };
}

function parseAttemptSpec(
  raw: string,
): { provider: string; model: string; effort: "low" | "medium" | "high"; spec: string } | null {
  const trimmed = raw.trim();
  const hashIndex = trimmed.lastIndexOf("#");
  if (hashIndex <= 0) return null;
  const base = trimmed.slice(0, hashIndex);
  const effort = trimmed.slice(hashIndex + 1);
  if (!["low", "medium", "high"].includes(effort)) return null;
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex).trim();
  const model = base.slice(slashIndex + 1).trim();
  if (!provider || !model) return null;
  return {
    provider,
    model,
    effort: effort as "low" | "medium" | "high",
    spec: `${provider}/${model}#${effort}`,
  };
}

export function fallbackPreviousChoiceFromRun(
  run: Pick<RunRecord, "selection" | "assignedRunner">,
  attempted: readonly string[],
): SelectionFallbackPrevious {
  const decision = selectionDecisionFromRun(run);
  if (decision?.choice) {
    return {
      runnerId: decision.choice.runnerId,
      harness: decision.choice.harness,
      provider: decision.choice.provider,
      model: decision.choice.model,
      account: decision.choice.account,
      effort: decision.choice.effort,
      spec: decision.choice.spec,
    };
  }
  const last = attempted[attempted.length - 1];
  if (typeof last === "string") {
    const parsed = parseAttemptSpec(last);
    if (parsed)
      return {
        runnerId: run.assignedRunner,
        harness: "opencode",
        provider: parsed.provider,
        model: parsed.model,
        effort: parsed.effort,
        spec: parsed.spec,
      };
  }
  return {};
}

export function fallbackContextFromEvents(input: {
  run: Pick<RunRecord, "selection" | "assignedRunner">;
  attempted: readonly string[];
  events: readonly {
    type?: unknown;
    data?: unknown;
    createdAt?: unknown;
    id?: unknown;
  }[];
}): SelectionFallbackContext | null {
  const lastAttempted = input.attempted[input.attempted.length - 1];
  if (typeof lastAttempted !== "string" || lastAttempted.trim() === "")
    return null;
  const matches = input.events
    .map((event, index) => ({ event, index }))
    .filter(
      ({ event }) =>
        event.type === "model.failed" &&
        isPlainObject(event.data) &&
        event.data.model === lastAttempted,
    );
  if (matches.length === 0) return null;
  const failure = matches
    .sort((left, right) => {
      const leftAt =
        typeof left.event.createdAt === "string"
          ? Date.parse(left.event.createdAt)
          : Number.NaN;
      const rightAt =
        typeof right.event.createdAt === "string"
          ? Date.parse(right.event.createdAt)
          : Number.NaN;
      if (Number.isFinite(leftAt) && Number.isFinite(rightAt) && leftAt !== rightAt)
        return rightAt - leftAt;
      if (
        typeof left.event.id === "number" &&
        typeof right.event.id === "number" &&
        left.event.id !== right.event.id
      )
        return right.event.id - left.event.id;
      return right.index - left.index;
    })[0]!.event;
  if (!isPlainObject(failure.data)) return null;
  const data = failure.data as Record<string, unknown>;
  // Never trust an asserted cause alone; recompute from structured evidence
  // (the classifier ignores claimed causes without matching evidence).
  const cause =
    classifyFallbackCause({ modelFailure: data as never })?.cause ?? null;
  if (!cause) return null;
  return {
    cause,
    previous: fallbackPreviousChoiceFromRun(input.run, input.attempted),
  };
}

export function capSelectionDecision(
  decision: SelectionDecision,
): SelectionDecision {
  const capped = structuredClone(decision);
  capped.alternatives = capped.alternatives.slice(0, 32);
  capped.rejected = capped.rejected.slice(0, 32).map((entry) => {
    const reasons = entry.reasons
      .slice(0, 16)
      .map((reason) => reason.slice(0, 512));
    return {
      ...entry,
      reasons,
      reason: reasons.join("; ").slice(0, 1024),
    };
  });
  capped.reasons = capped.reasons
    .slice(0, 32)
    .map((reason) => reason.slice(0, 512));
  capped.modelDecision = {
    ...capped.modelDecision,
    reasons: capped.modelDecision.reasons
      .slice(0, 16)
      .map((reason) => reason.slice(0, 512)),
  };
  if (typeof capped.summary === "string")
    capped.summary = capped.summary.slice(0, 1024);
  return capped;
}

export function selectionWithDecision(
  selection: Record<string, unknown> | null | undefined,
  decision: SelectionDecision,
): Record<string, unknown> {
  return {
    ...(isPlainObject(selection) ? selection : {}),
    decision: capSelectionDecision(decision),
  };
}

export function selectionDecisionFromRun(
  run: Pick<RunRecord, "selection"> | null | undefined,
): SelectionDecision | null {
  if (!run || !isPlainObject(run.selection)) return null;
  const decision = run.selection.decision;
  if (
    !isPlainObject(decision) ||
    typeof decision.version !== "number" ||
    !Array.isArray(decision.alternatives) ||
    !Array.isArray(decision.rejected) ||
    !Array.isArray(decision.reasons)
  ) {
    return null;
  }
  return structuredClone(decision) as unknown as SelectionDecision;
}

export function selectionEventData(
  run: Pick<RunRecord, "id" | "projectId" | "task">,
  decision: SelectionDecision,
  attempt: number,
): Record<string, unknown> {
  return selectionDecisionEventData(run, decision, attempt);
}

export function selectionExplanation(
  decision: SelectionDecision | null,
): string[] {
  return formatSelectionDecisionLines(decision);
}
