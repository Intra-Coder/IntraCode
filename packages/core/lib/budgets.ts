import { containsSensitiveText } from "./redaction";
import type {
  SelectionBudgetFacts,
  SelectionEstimate,
} from "./selection-decision";
import type { ValidationResult } from "./types";

export const BUDGET_SCOPES = [
  "run",
  "project",
  "mission",
  "maintenance",
] as const;
export type BudgetScope = (typeof BUDGET_SCOPES)[number];

export const BUDGET_CURRENCY = "USD";
export const MAX_BUDGET_SCOPE_ID_LENGTH = 128;
export const BUDGET_SCOPE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

const USD_EPSILON = 1e-9;
const USD_PRECISION = 1e6;

export interface BudgetDraft {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
}

export type BudgetInputValidation = ValidationResult<BudgetDraft>;

export interface BudgetSnapshot {
  scope: BudgetScope;
  scopeId: string;
  projectId?: string | null;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd?: number;
}

export interface BudgetScopeEvaluation {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  sufficient: boolean;
}

export type AttemptBudgetDecisionReason =
  | "allowed"
  | "exhausted"
  | "insufficient";

export interface AttemptBudgetDecision {
  allowed: boolean;
  reason: AttemptBudgetDecisionReason;
  amountUsd: number;
  remainingUsd: number | null;
  scopes: BudgetScopeEvaluation[];
  message: string | null;
  /** Recalibrated estimate and supporting history that motivated the amount. */
  estimate?: SelectionEstimate | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function roundBudgetUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * USD_PRECISION) / USD_PRECISION;
}

export function isBudgetScope(value: unknown): value is BudgetScope {
  return (
    typeof value === "string" &&
    (BUDGET_SCOPES as readonly string[]).includes(value)
  );
}

export function budgetRemainingUsd(
  budget: Pick<BudgetSnapshot, "limitUsd" | "reservedUsd">,
): number {
  return roundBudgetUsd(Math.max(0, budget.limitUsd - budget.reservedUsd));
}

export function validateBudgetInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): BudgetInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["budget input must be an object"] };
  }
  const errors: string[] = [];
  const scope = input.scope;
  if (!isBudgetScope(scope)) {
    errors.push(`scope must be one of: ${BUDGET_SCOPES.join(", ")}`);
  }
  const scopeId =
    typeof input.scopeId === "string" ? input.scopeId.trim() : "";
  if (!scopeId) {
    errors.push("scopeId is required");
  } else if (
    scopeId.length > MAX_BUDGET_SCOPE_ID_LENGTH ||
    !BUDGET_SCOPE_ID_PATTERN.test(scopeId)
  ) {
    errors.push(
      `scopeId must match ${BUDGET_SCOPE_ID_PATTERN.source} and be at most ${MAX_BUDGET_SCOPE_ID_LENGTH} characters`,
    );
  }
  const limitUsd = input.limitUsd;
  if (
    typeof limitUsd !== "number" ||
    !Number.isFinite(limitUsd) ||
    limitUsd < 0
  ) {
    errors.push("limitUsd must be a finite non-negative number");
  }
  if (errors.length > 0) return { ok: false, errors };
  const value: BudgetDraft = {
    scope: scope as BudgetScope,
    scopeId,
    limitUsd: roundBudgetUsd(limitUsd as number),
  };
  if (containsSensitiveText(JSON.stringify(value), knownSecrets)) {
    return {
      ok: false,
      errors: ["budget input must not contain secrets"],
    };
  }
  return { ok: true, value };
}

export function selectionBudgetFacts(
  budgets: readonly BudgetSnapshot[],
): SelectionBudgetFacts | null {
  if (!Array.isArray(budgets) || budgets.length === 0) return null;
  const remaining = budgets.map((budget) => budgetRemainingUsd(budget));
  return {
    exhausted: remaining.some((value) => value <= 0),
    remainingUsd: Math.min(...remaining),
  };
}

function resolveReservationAmount(input: {
  estimatedCostUsd?: number | null;
  policyMaxAttemptCostUsd?: number | null;
  remainingUsd: number;
}): number {
  const estimate = input.estimatedCostUsd;
  if (
    typeof estimate === "number" &&
    Number.isFinite(estimate) &&
    estimate >= 0
  ) {
    return roundBudgetUsd(estimate);
  }
  const cap = input.policyMaxAttemptCostUsd;
  if (typeof cap === "number" && Number.isFinite(cap) && cap > 0) {
    return roundBudgetUsd(cap);
  }
  return roundBudgetUsd(Math.max(0, input.remainingUsd));
}

function formatBudgetUsd(value: number): string {
  const rounded = roundBudgetUsd(value);
  const text = Number.isInteger(rounded)
    ? String(rounded)
    : rounded.toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
  return `$${text}`;
}

function scopeLabel(scope: BudgetScope, scopeId: string): string {
  return `${scope}:${scopeId}`;
}

export function evaluateAttemptBudgetReservation(input: {
  budgets: readonly BudgetSnapshot[];
  estimatedCostUsd?: number | null;
  policyMaxAttemptCostUsd?: number | null;
  estimate?: SelectionEstimate | null;
}): AttemptBudgetDecision {
  const budgets = Array.isArray(input.budgets) ? input.budgets : [];
  const estimate = isPlainRecord(input.estimate)
    ? (input.estimate as unknown as SelectionEstimate)
    : null;
  const estimationFields = estimate === null ? {} : { estimate };
  if (budgets.length === 0) {
    return {
      allowed: true,
      reason: "allowed",
      amountUsd: 0,
      remainingUsd: null,
      scopes: [],
      message: null,
      ...estimationFields,
    };
  }
  const remainingByScope = budgets.map((budget) =>
    budgetRemainingUsd(budget),
  );
  const remainingUsd = Math.min(...remainingByScope);
  const amountUsd = resolveReservationAmount({
    estimatedCostUsd: input.estimatedCostUsd,
    policyMaxAttemptCostUsd: input.policyMaxAttemptCostUsd,
    remainingUsd,
  });
  const exhausted = budgets.filter(
    (_budget, index) => remainingByScope[index]! <= 0,
  );
  const insufficient = budgets.filter(
    (_budget, index) =>
      remainingByScope[index]! > 0 &&
      remainingByScope[index]! + USD_EPSILON < amountUsd,
  );
  const scopes: BudgetScopeEvaluation[] = budgets.map((budget, index) => {
    const remaining = remainingByScope[index]!;
    return {
      scope: budget.scope,
      scopeId: budget.scopeId,
      limitUsd: roundBudgetUsd(budget.limitUsd),
      reservedUsd: roundBudgetUsd(budget.reservedUsd),
      remainingUsd: remaining,
      sufficient:
        remaining > 0 && remaining + USD_EPSILON >= amountUsd,
    };
  });
  if (exhausted.length > 0) {
    const labels = exhausted
      .map((budget) => scopeLabel(budget.scope, budget.scopeId))
      .join(", ");
    return {
      allowed: false,
      reason: "exhausted",
      amountUsd,
      remainingUsd,
      scopes,
      message: `budget exhausted for ${labels}: no remaining budget`,
      ...estimationFields,
    };
  }
  if (insufficient.length > 0) {
    const labels = insufficient
      .map((budget) => scopeLabel(budget.scope, budget.scopeId))
      .join(", ");
    return {
      allowed: false,
      reason: "insufficient",
      amountUsd,
      remainingUsd,
      scopes,
      message: `attempt reservation ${formatBudgetUsd(amountUsd)} exceeds remaining budget ${formatBudgetUsd(remainingUsd)} for ${labels}`,
      ...estimationFields,
    };
  }
  return {
    allowed: true,
    reason: "allowed",
    amountUsd,
    remainingUsd,
    scopes,
    message: null,
    ...estimationFields,
  };
}

export function formatBudgetLine(budget: BudgetSnapshot): string {
  return `Orçamento ${budget.scope}:${budget.scopeId}: limite ${formatBudgetUsd(budget.limitUsd)} · reservado ${formatBudgetUsd(budget.reservedUsd)} · restante ${formatBudgetUsd(budgetRemainingUsd(budget))}`;
}

export function formatBudgetLines(
  budgets: readonly BudgetSnapshot[],
): string[] {
  if (!Array.isArray(budgets) || budgets.length === 0) return [];
  return budgets.map((budget) => formatBudgetLine(budget));
}
