import {
  maintenanceBudgetFacts,
  type AttemptBudgetDecision,
  type MaintenanceAdmissionDecision,
  type MaintenanceBlockReason,
  type MaintenanceBudgetFacts,
  type MaintenanceCapacityFacts,
  type TaskKind,
} from "@software-factory/core";
import type { BudgetRecord, RunRecord } from "@software-factory/store";
import type { BudgetBlockPlan } from "./budgets";

export interface MaintenanceBlockDetail {
  task: TaskKind;
  projectId: string;
  reason: MaintenanceBlockReason;
  error: string;
  message: string;
  budget: MaintenanceBudgetFacts | null;
  capacity: MaintenanceCapacityFacts | null;
}

export interface MaintenanceBlockPlan {
  reason: MaintenanceBlockReason;
  error: string;
  detail: MaintenanceBlockDetail;
}

function isBlockReason(
  reason: MaintenanceAdmissionDecision["reason"],
): reason is MaintenanceBlockReason {
  return reason !== "allowed";
}

export function buildMaintenanceBlockPlan(
  decision: MaintenanceAdmissionDecision | null,
): MaintenanceBlockPlan | null {
  if (!decision || decision.allowed || !isBlockReason(decision.reason))
    return null;
  const error =
    decision.message ?? `maintenance limit blocked project:${decision.projectId}`;
  return {
    reason: decision.reason,
    error,
    detail: {
      task: decision.task,
      projectId: decision.projectId,
      reason: decision.reason,
      error,
      message: error,
      budget: decision.budget,
      capacity: decision.capacity,
    },
  };
}

function maintenanceBudgetFromRecords(
  projectId: string,
  budgets: readonly BudgetRecord[],
): MaintenanceBudgetFacts {
  const record = budgets.find((budget) => budget.scope === "maintenance");
  return maintenanceBudgetFacts(
    projectId,
    record
      ? { limitUsd: record.limitUsd, reservedUsd: record.reservedUsd }
      : null,
  );
}

export function buildMaintenanceBudgetBlockPlan(input: {
  run: Pick<RunRecord, "task" | "projectId">;
  budgets: readonly BudgetRecord[];
  plan: BudgetBlockPlan;
  decision?: MaintenanceAdmissionDecision | null;
}): MaintenanceBlockPlan {
  const reason: MaintenanceBlockReason =
    input.plan.reason === "budget-exhausted"
      ? "maintenance-budget-exhausted"
      : "maintenance-budget-insufficient";
  const error = input.plan.error.startsWith("maintenance ")
    ? input.plan.error
    : input.plan.error.replace(/^budget /, "maintenance budget ");
  const budget = maintenanceBudgetFromRecords(
    input.run.projectId,
    input.budgets,
  );
  return {
    reason,
    error,
    detail: {
      task: input.run.task,
      projectId: input.run.projectId,
      reason,
      error,
      message: error,
      budget,
      capacity: input.decision?.capacity ?? null,
    },
  };
}

export function buildMaintenanceBudgetRejectionPlan(input: {
  run: Pick<RunRecord, "task" | "projectId">;
  budgets: readonly BudgetRecord[];
  rejection: AttemptBudgetDecision;
  decision?: MaintenanceAdmissionDecision | null;
}): MaintenanceBlockPlan {
  const reason: MaintenanceBlockReason =
    input.rejection.reason === "exhausted"
      ? "maintenance-budget-exhausted"
      : "maintenance-budget-insufficient";
  const error =
    input.rejection.message ??
    (reason === "maintenance-budget-exhausted"
      ? `maintenance budget exhausted for project:${input.run.projectId}`
      : `maintenance budget insufficient for project:${input.run.projectId}`);
  const budget = maintenanceBudgetFromRecords(
    input.run.projectId,
    input.budgets,
  );
  return {
    reason,
    error,
    detail: {
      task: input.run.task,
      projectId: input.run.projectId,
      reason,
      error,
      message: error,
      budget,
      capacity: input.decision?.capacity ?? null,
    },
  };
}
