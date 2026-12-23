import {
  CAPACITY_AUTHORITY_LOST_MESSAGE,
  type CapacityReservation,
  isCapacityLostReservationReason,
  isLostReservationReason,
  type ModelTier,
  RESOURCE_AUTHORITY_LOST_MESSAGE,
  type RunRequirements,
  type SharedResourceReservation,
  type TicketClassification,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  RunRecord,
} from "@software-factory/store";
import type {
  ActiveDecisionOutcome,
  DecisionObservationRuntime,
  PrepareActiveDecisionInput,
} from "./decision-observations";
import { json } from "./http";

export async function prepareRunDecisionSelection(input: {
  runtime: DecisionObservationRuntime;
  project: ProjectRecord | null;
  run: PrepareActiveDecisionInput["run"];
  classification: TicketClassification;
  explicitModelTier: boolean;
}): Promise<{
  activeOutcome: ActiveDecisionOutcome | null;
  classification: TicketClassification;
  modelTier: ModelTier;
}> {
  const { runtime, project, run, classification } = input;
  if (project?.decisionActivation) {
    const activeOutcome = await runtime.prepareActive({
      project: {
        id: project.id,
        name: project.name,
        baseBranch: project.baseBranch,
        policy: project.policy,
        decisionActivation: project.decisionActivation,
      },
      run,
      classification,
      explicitModelTier: input.explicitModelTier,
    });
    if (activeOutcome) {
      return {
        activeOutcome,
        classification: activeOutcome.classification,
        modelTier: activeOutcome.modelTier,
      };
    }
  }
  return {
    activeOutcome: null,
    classification,
    modelTier: run.modelTier,
  };
}

export async function recordRunDecisionHistory(
  runtime: DecisionObservationRuntime,
  run: RunRecord,
  activeOutcome: ActiveDecisionOutcome | null,
): Promise<void> {
  if (activeOutcome) {
    await runtime.recordActiveRun(run, activeOutcome);
  } else {
    await runtime.start(run);
  }
}

const MAX_MODEL_SPEC_LENGTH = 256;

const PROVIDER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/;

const MODEL_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:@+-]*$/;

export function parseModelSpecEntry(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > MAX_MODEL_SPEC_LENGTH) return null;
  if (/[\s\u0000-\u001f\u007f]/.test(trimmed)) return null;
  const hashIndex = trimmed.indexOf("#");
  const base = hashIndex >= 0 ? trimmed.slice(0, hashIndex) : trimmed;
  if (hashIndex >= 0) {
    const effort = trimmed.slice(hashIndex + 1);
    if (!["low", "medium", "high"].includes(effort)) return null;
    if (trimmed.indexOf("#", hashIndex + 1) >= 0) return null;
  }
  const slashIndex = base.indexOf("/");
  if (slashIndex <= 0 || slashIndex >= base.length - 1) return null;
  const provider = base.slice(0, slashIndex);
  const model = base.slice(slashIndex + 1);
  if (!PROVIDER_PATTERN.test(provider)) return null;
  if (model.includes("..") || model.includes("//")) return null;
  if (!model.split("/").every((segment) => MODEL_SEGMENT_PATTERN.test(segment)))
    return null;
  return trimmed;
}

export function isActiveRun(
  run: { status: string } | null | undefined,
): boolean {
  return !!run && ["assigned", "running"].includes(run.status);
}

export function isLostRunForRunner(
  run: {
    assignedRunner: string | null;
    requirements: RunRequirements;
    result: Record<string, unknown> | null;
  } | null,
  runnerId: string | undefined,
): boolean {
  return (
    !!run &&
    run.assignedRunner === runnerId &&
    isLostReservationReason((run.result as { reason?: unknown } | null)?.reason)
  );
}

export function lostAuthorityMessage(
  run: { result: Record<string, unknown> | null } | null | undefined,
): string {
  const reason = (run?.result as { reason?: unknown } | null)?.reason;
  return isCapacityLostReservationReason(reason)
    ? CAPACITY_AUTHORITY_LOST_MESSAGE
    : RESOURCE_AUTHORITY_LOST_MESSAGE;
}

export function renewalResponse(renewal: {
  renewed: SharedResourceReservation[];
  progressSeq?: number;
  capacityReservation?: CapacityReservation | null;
}) {
  const expiries: number[] = renewal.renewed.map((reservation) =>
    Date.parse(reservation.expiresAt),
  );
  if (renewal.capacityReservation)
    expiries.push(Date.parse(renewal.capacityReservation.expiresAt));
  const validExpiries = expiries.filter((value) => Number.isFinite(value));
  const expiresAt = validExpiries.length
    ? new Date(Math.min(...validExpiries)).toISOString()
    : null;
  const remaining = renewal.renewed
    .map((reservation) => reservation.expiresInMs)
    .filter((value): value is number => typeof value === "number");
  return {
    renewed: renewal.renewed,
    capacityReservation: renewal.capacityReservation ?? null,
    expiresAt,
    expiresInMs: remaining.length ? Math.min(...remaining) : null,
    version:
      renewal.renewed[0]?.version ??
      renewal.capacityReservation?.version ??
      null,
    progressSeq: renewal.progressSeq ?? null,
  };
}

export function fencingErrorResponse(auth: {
  status: number;
  error: string;
  reason?: string;
  currentFencingToken?: number;
  currentRunnerId?: string | null;
}) {
  return json(
    {
      error: auth.error,
      ...(auth.reason !== undefined
        ? {
            fencing: {
              reason: auth.reason,
              currentFencingToken: auth.currentFencingToken ?? null,
              currentRunnerId: auth.currentRunnerId ?? null,
            },
          }
        : {}),
    },
    auth.status,
  );
}

export function fencingRejectionStatus(reason: string | undefined): 400 | 409 {
  return reason === "missing-token" ? 400 : 409;
}

async function storeConfirmEventProgress(
  store: FactoryStore,
  runId: string,
): Promise<{ status: string; progressSeq?: number } | null> {
  const candidate = store as FactoryStore & {
    confirmExecutionEventProgress?: (
      id: string,
    ) => Promise<{ status: string; progressSeq?: number }>;
  };
  if (typeof candidate.confirmExecutionEventProgress === "function")
    return candidate.confirmExecutionEventProgress(runId);
  return null;
}
