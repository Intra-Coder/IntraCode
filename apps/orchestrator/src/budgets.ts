import {
  budgetRemainingUsd,
  selectionBudgetFacts,
  type AttemptBudgetDecision,
  type BudgetScopeEvaluation,
  type SelectionBudgetFacts,
  type SelectionDecision,
  type SelectionEstimate,
} from "@software-factory/core";
import type {
  BudgetRecord,
  FactoryStore,
  RunRecord,
} from "@software-factory/store";

export type BudgetBlockReason = "budget-exhausted" | "budget-insufficient";

export interface BudgetBlockDetails {
  reason: BudgetBlockReason;
  error: string;
  amountUsd: number | null;
  remainingUsd: number | null;
  scopes: BudgetScopeEvaluation[];
  estimate?: SelectionEstimate | null;
}

export interface BudgetBlockPlan {
  reason: BudgetBlockReason;
  error: string;
  detail: BudgetBlockDetails;
}

export async function listRunBudgets(
  store: FactoryStore,
  run: Pick<RunRecord, "id" | "projectId" | "missionId" | "task">,
): Promise<BudgetRecord[]> {
  if (typeof store.listApplicableBudgets !== "function") return [];
  return store.listApplicableBudgets({
    runId: run.id,
    projectId: run.projectId,
    missionId: run.missionId ?? null,
    task: run.task,
  });
}

export function budgetFactsForSelection(
  budgets: readonly BudgetRecord[],
): SelectionBudgetFacts | null {
  return selectionBudgetFacts(
    budgets.map((budget) => ({
      scope: budget.scope,
      scopeId: budget.scopeId,
      limitUsd: budget.limitUsd,
      reservedUsd: budget.reservedUsd,
    })),
  );
}

function scopeSnapshots(
  budgets: readonly BudgetRecord[],
): BudgetScopeEvaluation[] {
  return budgets.map((budget) => {
    const remainingUsd = budgetRemainingUsd(budget);
    return {
      scope: budget.scope,
      scopeId: budget.scopeId,
      limitUsd: budget.limitUsd,
      reservedUsd: budget.reservedUsd,
      remainingUsd,
      sufficient: remainingUsd > 0,
    };
  });
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.filter((value) => value.length > 0))];
}

function budgetEstimateForDecision(
  decision: SelectionDecision | null | undefined,
): SelectionEstimate | null {
  if (!decision) return null;
  const rejected = decision.rejected.find(
    (entry) =>
      entry.estimate !== undefined &&
      entry.estimate !== null &&
      /budget/i.test(entry.reason),
  );
  if (rejected?.estimate) return rejected.estimate;
  return decision.choice?.estimate ?? null;
}

export function buildBudgetBlock(input: {
  budgets: readonly BudgetRecord[];
  decision?: SelectionDecision | null;
  rejection?: AttemptBudgetDecision | null;
}): BudgetBlockPlan | null {
  const budgets = Array.isArray(input.budgets) ? input.budgets : [];
  if (budgets.length === 0 && !input.rejection) return null;
  if (input.rejection) {
    const reason: BudgetBlockReason =
      input.rejection.reason === "exhausted"
        ? "budget-exhausted"
        : "budget-insufficient";
    const error =
      input.rejection.message ??
      (reason === "budget-exhausted"
        ? "budget exhausted"
        : "budget insufficient for attempt reservation");
    return {
      reason,
      error,
      detail: {
        reason,
        error,
        amountUsd: input.rejection.amountUsd,
        remainingUsd: input.rejection.remainingUsd,
        scopes: input.rejection.scopes.map((scope) => ({ ...scope })),
        ...(input.rejection.estimate
          ? { estimate: input.rejection.estimate }
          : {}),
      },
    };
  }
  const scopes = scopeSnapshots(budgets);
  const remainingUsd = Math.min(...scopes.map((scope) => scope.remainingUsd));
  const exhausted = scopes.filter((scope) => scope.remainingUsd <= 0);
  if (exhausted.length > 0) {
    const labels = exhausted
      .map((scope) => `${scope.scope}:${scope.scopeId}`)
      .join(", ");
    const error = `budget exhausted for ${labels}: no remaining budget`;
    return {
      reason: "budget-exhausted",
      error,
      detail: {
        reason: "budget-exhausted",
        error,
        amountUsd: null,
        remainingUsd,
        scopes,
      },
    };
  }
  if (input.decision && input.decision.choice === null) {
    // Only structured `cost` rejections can represent a budget block; policy
    // rejections whose model/identifier text contains "budget" must never be
    // misclassified as budget exhaustion/insufficiency.
    const reasons = uniqueStrings(
      input.decision.rejected
        .filter((entry) => entry.source === "cost")
        .flatMap((entry) => entry.reasons),
    ).filter(
      (reason) =>
        reason === "budget exhausted" ||
        reason.startsWith("budget exhausted ") ||
        reason.startsWith("budget insufficient") ||
        reason.includes("exceeds remaining budget") ||
        reason.includes("exceeds max attempt cost"),
    );
    if (reasons.length > 0) {
      const error = reasons.join("; ");
      const estimate = budgetEstimateForDecision(input.decision);
      return {
        reason: "budget-insufficient",
        error,
        detail: {
          reason: "budget-insufficient",
          error,
          amountUsd: estimate?.costUsd ?? null,
          remainingUsd,
          scopes,
          ...(estimate ? { estimate } : {}),
        },
      };
    }
  }
  return null;
}
