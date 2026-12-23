import {
  buildRetroProposal,
  evaluateMaintenanceAdmission,
  findRecurrences,
  isPlainObject,
  redactSensitiveText,
  type MaintenanceAdmissionDecision,
  type RetroMetricReference,
  type RetroProposalDraft,
  type RetroTriggerConfig,
} from "@software-factory/core";
import type {
  FactoryStore,
  RetroProposalRecord,
} from "@software-factory/store";

/** A sample has no period of its own, so its Runs come from the last month. */
const SAMPLE_PERIOD_MS = 30 * 86_400_000;

function pickValues(
  summary: unknown,
  keys: readonly string[],
): Record<string, number | null> {
  const values: Record<string, number | null> = {};
  if (!isPlainObject(summary)) return values;
  for (const key of keys) {
    const value = summary[key];
    if (typeof value === "number" && Number.isFinite(value)) {
      values[key] = value;
    } else if (value === null) {
      values[key] = null;
    }
  }
  return values;
}

function metricReferenceFromResult(
  result: unknown,
  scope: "project" | "global",
  valueKeys: readonly string[],
): RetroMetricReference | null {
  if (!isPlainObject(result)) return null;
  const definition = isPlainObject(result.definition)
    ? result.definition
    : null;
  if (
    !definition ||
    typeof definition.id !== "string" ||
    !Number.isSafeInteger(definition.version) ||
    typeof definition.hash !== "string"
  ) {
    return null;
  }
  const computedScope = isPlainObject(result.scope)
    ? result.scope.kind
    : null;
  return {
    definitionId: definition.id,
    version: definition.version as number,
    hash: definition.hash,
    scope: computedScope === "project" ? "project" : scope,
    values: pickValues(result.summary, valueKeys),
  };
}

/**
 * Loads only structured, persisted metric summaries to feed the Retro
 * proposal. Prompts, errors, conversation and private reasoning never enter
 * this resolution.
 */
export async function loadRetroMetricReferences(
  store: FactoryStore,
  projectId: string,
): Promise<RetroMetricReference[]> {
  const references: RetroMetricReference[] = [];
  const candidate = store as FactoryStore & {
    getCostPerAcceptedDeliveryMetrics?: (options: {
      projectId?: string;
    }) => Promise<unknown>;
    getDeliveryFlowMetrics?: (options: {
      projectId?: string;
    }) => Promise<unknown>;
    getReliabilityMetrics?: (options: {
      projectId?: string;
    }) => Promise<unknown>;
  };
  if (typeof candidate.getCostPerAcceptedDeliveryMetrics === "function") {
    try {
      const result = await candidate.getCostPerAcceptedDeliveryMetrics({
        projectId,
      });
      const ref = metricReferenceFromResult(result, "project", [
        "acceptedDeliveries",
        "runs",
        "runsWithoutAcceptedDelivery",
        "attempts",
        "totalCostUsd",
        "costPerAcceptedDeliveryUsd",
      ]);
      if (ref) references.push(ref);
    } catch {
      // Metrics are best-effort evidence; proposal still consumes the sample.
    }
  }
  if (typeof candidate.getDeliveryFlowMetrics === "function") {
    try {
      const result = await candidate.getDeliveryFlowMetrics({ projectId });
      const ref = metricReferenceFromResult(result, "project", [
        "acceptedDeliveries",
        "runs",
        "attempts",
        "timeToIntegrationMs",
        "timeToIntegrationSamples",
        "firstReviewApproved",
        "firstReviewReviewed",
        "firstReviewApprovalRate",
        "runsPerAcceptedDelivery",
        "timeInReviewAndIntegrationMs",
        "timeInReviewAndIntegrationSamples",
      ]);
      if (ref) references.push(ref);
    } catch {
      // Metrics are best-effort evidence.
    }
  }
  if (typeof candidate.getReliabilityMetrics === "function") {
    try {
      const result = await candidate.getReliabilityMetrics({ projectId });
      const ref = metricReferenceFromResult(result, "project", [
        "runs",
        "failures",
        "functionalRegressions",
        "infrastructureIncidents",
        "otherFailures",
      ]);
      if (ref) references.push(ref);
    } catch {
      // Metrics are best-effort evidence.
    }
  }
  return references;
}

export interface RetroProposalFlowInput {
  projectId: string;
  trigger: RetroTriggerConfig;
  requestedBy?: string | null;
  knownSecrets?: readonly (string | null | undefined)[];
  now?: Date;
}

export type RetroProposalFlowResult = {
  status: number;
  body: unknown;
};

export async function createRetroProposalFlow(
  store: FactoryStore,
  input: RetroProposalFlowInput,
): Promise<RetroProposalFlowResult> {
  const knownSecrets = input.knownSecrets ?? [];
  let admission: MaintenanceAdmissionDecision;
  if (typeof store.getMaintenanceAdmission === "function") {
    admission = await store.getMaintenanceAdmission({
      projectId: input.projectId,
      task: "retro",
    });
  } else {
    admission = evaluateMaintenanceAdmission({
      projectId: input.projectId,
      task: "retro",
    });
  }
  if (!admission.allowed) {
    const error = redactSensitiveText(
      admission.message ??
        "maintenance limits prevent retro proposal generation",
      knownSecrets,
    );
    if (typeof store.addEvent === "function") {
      await store.addEvent(null, "retro.blocked", {
        projectId: input.projectId,
        task: "retro",
        reason: admission.reason,
        error,
        trigger: input.trigger,
        budget: admission.budget,
        capacity: admission.capacity,
      });
    }
    return {
      status: 409,
      body: {
        blocked: true,
        reason: admission.reason,
        error,
        maintenance: admission,
      },
    };
  }
  const deliveries =
    typeof store.listRetroIntegratedDeliveries === "function"
      ? await store.listRetroIntegratedDeliveries(input.projectId)
      : [];
  const metrics = await loadRetroMetricReferences(store, input.projectId);
  const until = input.now ?? new Date();
  const period =
    input.trigger.kind === "period"
      ? input.trigger
      : {
          since: new Date(until.getTime() - SAMPLE_PERIOD_MS).toISOString(),
          until: until.toISOString(),
        };
  const recurrences =
    typeof store.listRunTroubles === "function"
      ? findRecurrences(
          await store.listRunTroubles({
            projectId: input.projectId,
            since: period.since,
            until: period.until,
          }),
        )
      : [];
  const built = buildRetroProposal({
    projectId: input.projectId,
    trigger: input.trigger,
    deliveries,
    metrics,
    recurrences,
    maintenance: admission,
    requestedBy: input.requestedBy ?? null,
    generatedAt: until,
    knownSecrets,
  });
  if (!built.ok) {
    if (built.reason === "no-samples") {
      return {
        status: 409,
        body: {
          error: "no integrated PRs matched the retro trigger",
          reason: built.reason,
        },
      };
    }
    if (built.reason === "sensitive-content") {
      return {
        status: 400,
        body: {
          error: "retro proposal must not contain secrets or private reasoning",
          errors: built.errors,
        },
      };
    }
    return {
      status: 400,
      body: { error: built.errors.join("; "), errors: built.errors },
    };
  }
  if (typeof store.createRetroProposal !== "function") {
    return { status: 501, body: { error: "retro proposals unavailable" } };
  }
  const record = await store.createRetroProposal(built.proposal);
  return { status: 201, body: record };
}

export interface RetroDecisionsCenterView {
  generatedAt: string;
  projectId: string | null;
  counts: {
    pendingProposals: number;
    pendingDecisions: number;
  };
  pendingDecisions: Array<{
    id: string;
    kind: "retro-proposal";
    source: "retro";
    projectId: string;
    proposalId: string;
    runId: null;
    triggerId: null;
    title: string;
    reason: string;
    status: "pending";
    actions: string[];
    contextAvailable: true;
    createdAt: string;
    expectedMetric: RetroProposalRecord["expectedMetric"];
    estimatedCostUsd: number;
    suggestedScope: RetroProposalRecord["suggestedScope"];
  }>;
  retroProposals: RetroProposalRecord[];
}

export async function loadRetroDecisionsCenter(
  store: FactoryStore,
  options: { projectId?: string; now?: Date } = {},
): Promise<RetroDecisionsCenterView> {
  const proposals =
    typeof store.listRetroProposals === "function"
      ? await store.listRetroProposals({
          ...(options.projectId ? { projectId: options.projectId } : {}),
          status: "pending",
          limit: 200,
        })
      : [];
  const pendingDecisions = proposals.map((proposal) => ({
    id: proposal.id,
    kind: "retro-proposal" as const,
    source: "retro" as const,
    projectId: proposal.projectId,
    proposalId: proposal.id,
    runId: null,
    triggerId: null,
    title: proposal.problem,
    reason: proposal.problem,
    status: "pending" as const,
    actions: ["accept", "reject", "archive"],
    contextAvailable: true as const,
    createdAt: proposal.createdAt,
    expectedMetric: proposal.expectedMetric,
    estimatedCostUsd: proposal.estimatedCostUsd,
    suggestedScope: proposal.suggestedScope,
  }));
  return {
    generatedAt: (options.now ?? new Date()).toISOString(),
    projectId: options.projectId ?? null,
    counts: {
      pendingProposals: proposals.length,
      pendingDecisions: pendingDecisions.length,
    },
    pendingDecisions,
    retroProposals: proposals,
  };
}

export function validateRetroRequestedBy(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): { ok: true; value: string | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== "string") {
    return { ok: false, error: "requestedBy must be a string" };
  }
  const trimmed = value.trim();
  if (!trimmed) return { ok: true, value: null };
  if (trimmed.length > 128) {
    return { ok: false, error: "requestedBy must be at most 128 characters" };
  }
  if (redactSensitiveText(trimmed, knownSecrets) !== trimmed) {
    return { ok: false, error: "requestedBy must not contain secrets" };
  }
  return { ok: true, value: trimmed };
}
