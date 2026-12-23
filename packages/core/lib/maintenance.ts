import {
  BUDGET_SCOPE_ID_PATTERN,
  MAX_BUDGET_SCOPE_ID_LENGTH,
  budgetRemainingUsd,
  roundBudgetUsd,
} from "./budgets";
import { containsSensitiveText } from "./redaction";
import type { TaskKind, ValidationResult } from "./types";

export const MAINTENANCE_TASKS = ["retro", "ratchet"] as const;
export type MaintenanceTask = (typeof MAINTENANCE_TASKS)[number];

export const MAINTENANCE_BLOCK_REASONS = [
  "maintenance-budget-exhausted",
  "maintenance-budget-insufficient",
  "maintenance-capacity-exhausted",
  "maintenance-budget-unconfigured",
  "maintenance-capacity-unconfigured",
] as const;
export type MaintenanceBlockReason =
  (typeof MAINTENANCE_BLOCK_REASONS)[number];

export type MaintenanceAdmissionReason =
  | "allowed"
  | MaintenanceBlockReason;

export interface MaintenanceLimitsDraft {
  projectId: string;
  budgetUsd?: number;
  maxConcurrentRuns?: number;
}

export type MaintenanceLimitsInputValidation =
  ValidationResult<MaintenanceLimitsDraft>;

export interface MaintenanceBudgetFacts {
  configured: boolean;
  projectId: string;
  scope: "maintenance";
  scopeId: string;
  limitUsd: number | null;
  reservedUsd: number;
  remainingUsd: number | null;
}

export interface MaintenanceCapacityFacts {
  configured: boolean;
  projectId: string;
  maxConcurrentRuns: number | null;
  activeRuns: number;
  remainingRuns: number | null;
}

export interface MaintenanceLimitContext {
  projectId: string;
  budget?: { limitUsd: number; reservedUsd: number } | null;
  capacity?: { maxConcurrentRuns: number } | null;
  activeMaintenanceRuns?: number;
}

export interface MaintenanceLimitState {
  projectId: string;
  allowed: boolean;
  reason: MaintenanceAdmissionReason;
  message: string | null;
  budget: MaintenanceBudgetFacts;
  capacity: MaintenanceCapacityFacts;
}

export interface MaintenanceAdmissionDecision extends MaintenanceLimitState {
  task: TaskKind;
  maintenance: boolean;
}

export interface MaintenanceBlockedRunView {
  id: string;
  projectId: string;
  task: TaskKind | string;
  ticketRef: string;
  status: string;
  reason: string;
  error: string | null;
  createdAt?: string;
  finishedAt?: string | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isMaintenanceTask(value: unknown): value is MaintenanceTask {
  return (
    typeof value === "string" &&
    (MAINTENANCE_TASKS as readonly string[]).includes(value)
  );
}

export function validateMaintenanceLimitsInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): MaintenanceLimitsInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["maintenance limits input must be an object"] };
  }
  const errors: string[] = [];
  const projectId =
    typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!projectId) {
    errors.push("projectId is required");
  } else if (
    projectId.length > MAX_BUDGET_SCOPE_ID_LENGTH ||
    !BUDGET_SCOPE_ID_PATTERN.test(projectId)
  ) {
    errors.push(
      `projectId must match ${BUDGET_SCOPE_ID_PATTERN.source} and be at most ${MAX_BUDGET_SCOPE_ID_LENGTH} characters`,
    );
  }
  const budgetUsd = input.budgetUsd;
  if (
    budgetUsd !== undefined &&
    (typeof budgetUsd !== "number" ||
      !Number.isFinite(budgetUsd) ||
      budgetUsd < 0)
  ) {
    errors.push("budgetUsd must be a finite non-negative number");
  }
  const maxConcurrentRuns = input.maxConcurrentRuns;
  if (
    maxConcurrentRuns !== undefined &&
    (typeof maxConcurrentRuns !== "number" ||
      !Number.isSafeInteger(maxConcurrentRuns) ||
      maxConcurrentRuns < 0)
  ) {
    errors.push("maxConcurrentRuns must be a non-negative integer");
  }
  if (budgetUsd === undefined && maxConcurrentRuns === undefined) {
    errors.push("budgetUsd or maxConcurrentRuns is required");
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: MaintenanceLimitsDraft = {
    projectId,
    ...(budgetUsd !== undefined
      ? { budgetUsd: roundBudgetUsd(budgetUsd as number) }
      : {}),
    ...(maxConcurrentRuns !== undefined
      ? { maxConcurrentRuns: maxConcurrentRuns as number }
      : {}),
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["maintenance limits input must not contain secrets"],
    };
  }
  return { ok: true, value };
}

export function maintenanceBudgetFacts(
  projectId: string,
  budget: { limitUsd: number; reservedUsd: number } | null | undefined,
): MaintenanceBudgetFacts {
  if (!budget) {
    return {
      configured: false,
      projectId,
      scope: "maintenance",
      scopeId: projectId,
      limitUsd: null,
      reservedUsd: 0,
      remainingUsd: null,
    };
  }
  const limitUsd = roundBudgetUsd(
    Number.isFinite(budget.limitUsd) && budget.limitUsd >= 0
      ? budget.limitUsd
      : 0,
  );
  const reservedUsd = roundBudgetUsd(
    Number.isFinite(budget.reservedUsd) && budget.reservedUsd >= 0
      ? budget.reservedUsd
      : 0,
  );
  return {
    configured: true,
    projectId,
    scope: "maintenance",
    scopeId: projectId,
    limitUsd,
    reservedUsd,
    remainingUsd: budgetRemainingUsd({ limitUsd, reservedUsd }),
  };
}

export function maintenanceCapacityFacts(
  projectId: string,
  capacity: { maxConcurrentRuns: number } | null | undefined,
  activeMaintenanceRuns = 0,
): MaintenanceCapacityFacts {
  const activeRuns =
    typeof activeMaintenanceRuns === "number" &&
    Number.isFinite(activeMaintenanceRuns) &&
    activeMaintenanceRuns > 0
      ? Math.floor(activeMaintenanceRuns)
      : 0;
  if (!capacity) {
    return {
      configured: false,
      projectId,
      maxConcurrentRuns: null,
      activeRuns,
      remainingRuns: null,
    };
  }
  const maxConcurrentRuns =
    typeof capacity.maxConcurrentRuns === "number" &&
    Number.isFinite(capacity.maxConcurrentRuns) &&
    capacity.maxConcurrentRuns >= 0
      ? Math.floor(capacity.maxConcurrentRuns)
      : 0;
  return {
    configured: true,
    projectId,
    maxConcurrentRuns,
    activeRuns,
    remainingRuns: Math.max(0, maxConcurrentRuns - activeRuns),
  };
}

function formatUsd(value: number): string {
  const rounded = roundBudgetUsd(value);
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `$${text}`;
}

export function evaluateMaintenanceLimits(
  input: MaintenanceLimitContext,
): MaintenanceLimitState {
  const budget = maintenanceBudgetFacts(input.projectId, input.budget);
  const capacity = maintenanceCapacityFacts(
    input.projectId,
    input.capacity,
    input.activeMaintenanceRuns,
  );
  if (!budget.configured) {
    return {
      projectId: input.projectId,
      allowed: false,
      reason: "maintenance-budget-unconfigured",
      message: `maintenance budget is not configured for project:${input.projectId}`,
      budget,
      capacity,
    };
  }
  if ((budget.remainingUsd ?? 0) <= 0) {
    return {
      projectId: input.projectId,
      allowed: false,
      reason: "maintenance-budget-exhausted",
      message: `maintenance budget exhausted for project:${input.projectId}: no remaining maintenance budget`,
      budget,
      capacity,
    };
  }
  if (!capacity.configured) {
    return {
      projectId: input.projectId,
      allowed: false,
      reason: "maintenance-capacity-unconfigured",
      message: `maintenance capacity is not configured for project:${input.projectId}`,
      budget,
      capacity,
    };
  }
  if (
    capacity.activeRuns >= (capacity.maxConcurrentRuns ?? 0)
  ) {
    return {
      projectId: input.projectId,
      allowed: false,
      reason: "maintenance-capacity-exhausted",
      message: `maintenance capacity exhausted for project:${input.projectId} (${capacity.activeRuns}/${capacity.maxConcurrentRuns} active maintenance runs)`,
      budget,
      capacity,
    };
  }
  return {
    projectId: input.projectId,
    allowed: true,
    reason: "allowed",
    message: null,
    budget,
    capacity,
  };
}

export function buildMaintenanceLimitState(
  input: MaintenanceLimitContext,
): MaintenanceLimitState {
  return evaluateMaintenanceLimits(input);
}

export function evaluateMaintenanceAdmission(
  input: MaintenanceLimitContext & { task: TaskKind },
): MaintenanceAdmissionDecision {
  if (!isMaintenanceTask(input.task)) {
    const budget = maintenanceBudgetFacts(input.projectId, input.budget);
    const capacity = maintenanceCapacityFacts(
      input.projectId,
      input.capacity,
      input.activeMaintenanceRuns,
    );
    return {
      task: input.task,
      maintenance: false,
      projectId: input.projectId,
      allowed: true,
      reason: "allowed",
      message: null,
      budget,
      capacity,
    };
  }
  return {
    ...evaluateMaintenanceLimits(input),
    task: input.task,
    maintenance: true,
  };
}

export function formatMaintenanceLimitLine(
  state: MaintenanceLimitState,
): string {
  const budget = state.budget.configured
    ? `orçamento ${formatUsd(state.budget.limitUsd ?? 0)} reservado ${formatUsd(state.budget.reservedUsd)} restante ${formatUsd(state.budget.remainingUsd ?? 0)}`
    : "orçamento não configurado";
  const capacity = state.capacity.configured
    ? `capacidade ${state.capacity.activeRuns}/${state.capacity.maxConcurrentRuns} ativos (restante ${state.capacity.remainingRuns})`
    : `capacidade não configurada (${state.capacity.activeRuns} ativo(s))`;
  const admission = state.allowed
    ? "admissão permitida"
    : `admissão bloqueada (${state.reason}${state.message ? `: ${state.message}` : ""})`;
  return `Manutenção ${state.projectId}: ${budget} · ${capacity} · ${admission}`;
}

export function formatMaintenanceLimitLines(
  limits: readonly MaintenanceLimitState[],
): string[] {
  if (!Array.isArray(limits) || limits.length === 0) return [];
  return limits.map((limit) => formatMaintenanceLimitLine(limit));
}

export function formatMaintenanceBlockedRunLine(
  run: MaintenanceBlockedRunView,
): string {
  return `Run ${String(run.id).slice(0, 8)} · ${run.task} · ${run.ticketRef} · projeto=${run.projectId} · ${run.status} · ${run.reason}${run.error ? ` · ${run.error}` : ""}`;
}

export function formatMaintenanceBlockedRunLines(
  runs: readonly MaintenanceBlockedRunView[],
): string[] {
  if (!Array.isArray(runs) || runs.length === 0) return [];
  return runs.map((run) => formatMaintenanceBlockedRunLine(run));
}
