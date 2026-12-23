import { redactSensitiveText } from "./redaction";

export const SELF_MAINTENANCE_POLICY_VERSION = 1;

export const SELF_MAINTENANCE_DEFAULT_REPOSITORIES = [
  "Intra-Coder/IntraCode",
  // The product's former name. Installations registered under it keep the gate.
  "software-factory",
] as const;

export const SELF_MAINTENANCE_GATE_REASONS = [
  "human-approval-required",
  "human-approval-rejected",
  "independent-review-required",
] as const;

export type SelfMaintenanceGateReason =
  (typeof SELF_MAINTENANCE_GATE_REASONS)[number];

export const SELF_MAINTENANCE_DECISION_KINDS = [
  "approve-decision",
  "reject-decision",
] as const;

export type SelfMaintenanceDecisionKind =
  (typeof SELF_MAINTENANCE_DECISION_KINDS)[number];

export const SELF_MAINTENANCE_MATCH_SOURCES = [
  "policy-enabled",
  "policy-repository",
  "factory-repository",
] as const;

export type SelfMaintenanceMatchSource =
  (typeof SELF_MAINTENANCE_MATCH_SOURCES)[number];

export interface SelfMaintenancePolicy {
  version: 1;
  enabled: boolean;
  repositories: string[];
  requireHumanApproval: true;
  prohibitRecursiveTriggers: true;
}

export interface SelfMaintenanceProjectFacts {
  id: string;
  name?: string | null;
  repoPath?: string | null;
  gitRemote?: string | null;
  policy?: Record<string, unknown> | null;
}

export interface SelfMaintenanceOrigin {
  projectId: string;
  repository: string | null;
  task: string | null;
  runId: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  evaluatedCommit: string | null;
  matchedBy: SelfMaintenanceMatchSource | null;
  policyVersion: 1;
}

export interface SelfMaintenanceIdentification {
  selfMaintenance: boolean;
  origin: SelfMaintenanceOrigin;
  reasons: string[];
  policy: SelfMaintenancePolicy;
}

export interface SelfMaintenanceDecisionFact {
  decisionId?: string | null;
  operationId?: string | null;
  kind: SelfMaintenanceDecisionKind | string;
  decision: "accepted" | "blocked" | "requires-confirmation" | string;
  actor?:
    | {
        id?: string | null;
        surface?: string | null;
      }
    | string
    | null;
  reason?: string | null;
  evaluatedCommit?: string | null;
  createdAt?: string | null;
}

export interface SelfMaintenanceHumanApprovalSummary {
  required: boolean;
  ok: boolean;
  status: "not-required" | "pending" | "approved" | "rejected";
  decisionId: string | null;
  operationId: string | null;
  actorId: string | null;
  reason: string | null;
  decidedAt: string | null;
}

export interface SelfMaintenanceIndependentReviewFacts {
  status?: string | null;
  verdict?: string | null;
  evaluatedCommit?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  proofCurrent?: boolean | null;
}

export interface SelfMaintenanceIndependentReviewSummary {
  required: boolean;
  ok: boolean;
  status: string | null;
  verdict: string | null;
  evaluatedCommit: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  reason: string | null;
}

export interface SelfMaintenanceGateInput {
  project: SelfMaintenanceProjectFacts;
  task?: string | null;
  runId: string;
  evaluatedCommit?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  independentReview?: SelfMaintenanceIndependentReviewFacts | null;
  decisions?: readonly SelfMaintenanceDecisionFact[] | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface SelfMaintenanceGateEvaluation {
  required: boolean;
  allowed: boolean;
  reasons: SelfMaintenanceGateReason[];
  requiredAction: "human-approval" | "new-execution" | "rework" | null;
  decisionId: string | null;
  policy: SelfMaintenancePolicy;
  origin: SelfMaintenanceOrigin;
  humanApproval: SelfMaintenanceHumanApprovalSummary;
  independentReview: SelfMaintenanceIndependentReviewSummary;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeRepositoryToken(
  value: unknown,
): { full: string; base: string } | null {
  if (typeof value !== "string") return null;
  let raw = value.trim().toLowerCase();
  if (!raw) return null;
  if (raw.endsWith(".git")) raw = raw.slice(0, -4);
  if (!raw) return null;
  const scp = raw.match(/^[^@\s]+@[^:\s]+:(.+)$/);
  let path = scp ? scp[1]! : raw;
  if (!scp && /^[a-z][a-z0-9+.-]*:\/\//.test(path)) {
    try {
      path = decodeURIComponent(new URL(path).pathname);
    } catch {
      // Fall back to the raw value below.
    }
  }
  path = path.replace(/\\/g, "/").replace(/^\/+/, "").replace(/\/+$/g, "");
  if (!path) return null;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return null;
  return {
    full: segments.join("/"),
    base: segments[segments.length - 1]!,
  };
}

function repositoryMatches(
  candidate: unknown,
  configured: unknown,
): boolean {
  const left = normalizeRepositoryToken(candidate);
  const right = normalizeRepositoryToken(configured);
  if (!left || !right) return false;
  return left.full === right.full || left.base === right.base;
}

function policySection(
  policy: Record<string, unknown> | null | undefined,
): unknown {
  if (!isRecord(policy)) return undefined;
  return policy.selfMaintenance;
}

/**
 * Resolves the project self-maintenance policy. The section can be a boolean or
 * an object; the mandatory human approval and recursion prohibition can never
 * be turned off by configuration.
 */
export function resolveSelfMaintenancePolicy(
  policy: Record<string, unknown> | null | undefined,
): SelfMaintenancePolicy {
  const section = policySection(policy);
  let enabled = false;
  const customRepositories: string[] = [];
  if (section === true) {
    enabled = true;
  } else if (isRecord(section)) {
    if (section.enabled === false) enabled = false;
    else enabled = true;
    if (Array.isArray(section.repositories)) {
      for (const entry of section.repositories) {
        const trimmed = typeof entry === "string" ? entry.trim() : "";
        if (trimmed) customRepositories.push(trimmed);
      }
    }
  }
  const repositories: string[] = [...SELF_MAINTENANCE_DEFAULT_REPOSITORIES];
  const seen = new Set(repositories.map((entry) => entry.toLowerCase()));
  for (const entry of customRepositories) {
    const key = entry.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    repositories.push(entry);
  }
  return {
    version: SELF_MAINTENANCE_POLICY_VERSION,
    enabled,
    repositories,
    requireHumanApproval: true,
    prohibitRecursiveTriggers: true,
  };
}

export function validateSelfMaintenancePolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isRecord(policy)) return errors;
  const section = policy.selfMaintenance;
  if (section === undefined || typeof section === "boolean") return errors;
  if (!isRecord(section)) {
    errors.push("selfMaintenance must be a boolean or an object");
    return errors;
  }
  if (section.enabled !== undefined && typeof section.enabled !== "boolean") {
    errors.push("selfMaintenance.enabled must be a boolean");
  }
  if (section.repositories !== undefined) {
    if (
      !Array.isArray(section.repositories) ||
      !section.repositories.every(
        (entry) => typeof entry === "string" && entry.trim().length > 0,
      )
    ) {
      errors.push(
        "selfMaintenance.repositories must be an array of non-empty strings",
      );
    }
  }
  if (
    section.requireHumanApproval !== undefined &&
    section.requireHumanApproval !== true
  ) {
    errors.push("selfMaintenance.requireHumanApproval must always be true");
  }
  if (
    section.prohibitRecursiveTriggers !== undefined &&
    section.prohibitRecursiveTriggers !== true
  ) {
    errors.push(
      "selfMaintenance.prohibitRecursiveTriggers must always be true",
    );
  }
  if (
    section.version !== undefined &&
    section.version !== SELF_MAINTENANCE_POLICY_VERSION
  ) {
    errors.push(
      `selfMaintenance.version must be ${SELF_MAINTENANCE_POLICY_VERSION}`,
    );
  }
  return errors;
}

function sanitizeRepositoryLocation(
  project: SelfMaintenanceProjectFacts,
  knownSecrets: readonly (string | null | undefined)[],
): string | null {
  for (const candidate of [
    project.gitRemote,
    project.repoPath,
    project.name,
    project.id,
  ]) {
    const value = nonEmptyString(candidate);
    if (value) return redactSensitiveText(value, knownSecrets);
  }
  return null;
}

/**
 * Identifies whether a Run changes IntraCode itself from the consumer
 * project identity and the project self-maintenance policy. The Task that
 * produced the change is recorded as origin but never affects identification.
 */
export function identifySelfMaintenanceChange(input: {
  project: SelfMaintenanceProjectFacts;
  task?: string | null;
  runId?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  evaluatedCommit?: string | null;
  knownSecrets?: readonly (string | null | undefined)[];
}): SelfMaintenanceIdentification {
  const secrets = input.knownSecrets ?? [];
  const policy = resolveSelfMaintenancePolicy(input.project.policy);
  const rawSection = policySection(input.project.policy);
  const customRepositories =
    isRecord(rawSection) && Array.isArray(rawSection.repositories)
      ? rawSection.repositories
          .map((entry) => nonEmptyString(entry))
          .filter((entry): entry is string => entry !== null)
      : [];
  const projectCandidates = [
    input.project.gitRemote,
    input.project.repoPath,
    input.project.name,
    input.project.id,
  ];
  const matchesAny = (configured: readonly unknown[]): boolean =>
    configured.some((repository) =>
      projectCandidates.some((candidate) => repositoryMatches(candidate, repository)),
    );
  let matchedBy: SelfMaintenanceMatchSource | null = null;
  if (customRepositories.length > 0 && matchesAny(customRepositories)) {
    matchedBy = "policy-repository";
  } else if (
    matchesAny(SELF_MAINTENANCE_DEFAULT_REPOSITORIES)
  ) {
    matchedBy = "factory-repository";
  } else if (policy.enabled) {
    matchedBy = "policy-enabled";
  }
  const selfMaintenance = matchedBy !== null;
  const origin: SelfMaintenanceOrigin = {
    projectId: input.project.id,
    repository: sanitizeRepositoryLocation(input.project, secrets),
    task: nonEmptyString(input.task),
    runId: nonEmptyString(input.runId),
    baseRef: nonEmptyString(input.baseRef),
    baseCommit: nonEmptyString(input.baseCommit),
    evaluatedCommit: nonEmptyString(input.evaluatedCommit),
    matchedBy,
    policyVersion: SELF_MAINTENANCE_POLICY_VERSION,
  };
  return {
    selfMaintenance,
    origin,
    reasons: selfMaintenance
      ? []
      : ["project is not the IntraCode repository under self-maintenance policy"],
    policy,
  };
}

export function selfMaintenanceDecisionId(input: {
  runId: string;
  evaluatedCommit: string;
}): string {
  return `self-maintenance:${input.runId.trim()}:${input.evaluatedCommit
    .trim()
    .toLowerCase()}`;
}

function actorIdOf(
  actor: SelfMaintenanceDecisionFact["actor"],
): string | null {
  if (typeof actor === "string") return nonEmptyString(actor);
  if (!isRecord(actor)) return null;
  return nonEmptyString(actor.id);
}

function normalizeDecisionFact(
  fact: SelfMaintenanceDecisionFact,
  knownSecrets: readonly (string | null | undefined)[],
) {
  return {
    decisionId: nonEmptyString(fact.decisionId),
    operationId: nonEmptyString(fact.operationId),
    kind: nonEmptyString(fact.kind),
    decision: nonEmptyString(fact.decision),
    actorId: actorIdOf(fact.actor),
    reason:
      typeof fact.reason === "string"
        ? redactSensitiveText(fact.reason.trim(), knownSecrets) || null
        : null,
    evaluatedCommit: nonEmptyString(fact.evaluatedCommit),
    createdAt: nonEmptyString(fact.createdAt),
  };
}

function resolveHumanDecision(
  decisionId: string | null,
  decisions: readonly SelfMaintenanceDecisionFact[] | null | undefined,
  evaluatedCommit: string | null | undefined,
  knownSecrets: readonly (string | null | undefined)[],
): {
  status: "pending" | "approved" | "rejected";
  operationId: string | null;
  actorId: string | null;
  reason: string | null;
  decidedAt: string | null;
} {
  if (!decisionId) {
    return {
      status: "pending",
      operationId: null,
      actorId: null,
      reason: null,
      decidedAt: null,
    };
  }
  const expectedCommit = nonEmptyString(evaluatedCommit);
  const matching = (decisions ?? [])
    .map((fact) => normalizeDecisionFact(fact, knownSecrets))
    .filter((fact) => {
      if (!fact.decisionId || fact.decisionId !== decisionId) return false;
      if (fact.decision !== "accepted") return false;
      if (
        fact.kind !== "approve-decision" &&
        fact.kind !== "reject-decision"
      )
        return false;
      if (!fact.actorId) return false;
      if (
        expectedCommit &&
        fact.evaluatedCommit &&
        fact.evaluatedCommit.toLowerCase() !== expectedCommit.toLowerCase()
      )
        return false;
      return true;
    })
    .sort((left, right) => {
      const leftTime = left.createdAt ?? "";
      const rightTime = right.createdAt ?? "";
      if (leftTime !== rightTime) return leftTime.localeCompare(rightTime);
      return (left.operationId ?? "").localeCompare(right.operationId ?? "");
    });
  const latest = matching.at(-1);
  if (!latest)
    return {
      status: "pending",
      operationId: null,
      actorId: null,
      reason: null,
      decidedAt: null,
    };
  return {
    status: latest.kind === "reject-decision" ? "rejected" : "approved",
    operationId: latest.operationId,
    actorId: latest.actorId,
    reason: latest.reason,
    decidedAt: latest.createdAt,
  };
}

function evaluateIndependentReview(input: {
  review: SelfMaintenanceIndependentReviewFacts | null | undefined;
  evaluatedCommit: string | null;
}): SelfMaintenanceIndependentReviewSummary {
  const review = input.review ?? null;
  const status = nonEmptyString(review?.status);
  const verdict = nonEmptyString(review?.verdict);
  const evaluatedCommit = nonEmptyString(review?.evaluatedCommit);
  const baseRef = nonEmptyString(review?.baseRef);
  const baseCommit = nonEmptyString(review?.baseCommit);
  let reason: string | null = null;
  if (!review) reason = "independent review missing";
  else if (status !== "approved" || verdict !== "approved")
    reason = "independent review not approved";
  else if (
    input.evaluatedCommit &&
    (!evaluatedCommit ||
      evaluatedCommit.toLowerCase() !== input.evaluatedCommit.toLowerCase())
  )
    reason = "independent review evaluated commit mismatch";
  else if (review.proofCurrent === false)
    reason = "independent review proof not current";
  return {
    required: true,
    ok: reason === null,
    status,
    verdict,
    evaluatedCommit,
    baseRef,
    baseCommit,
    reason,
  };
}

export function evaluateSelfMaintenanceGate(
  input: SelfMaintenanceGateInput,
): SelfMaintenanceGateEvaluation {
  const secrets = input.knownSecrets ?? [];
  const identification = identifySelfMaintenanceChange({
    project: input.project,
    task: input.task ?? null,
    runId: input.runId,
    baseRef: input.baseRef ?? null,
    baseCommit: input.baseCommit ?? null,
    evaluatedCommit: input.evaluatedCommit ?? null,
    knownSecrets: secrets,
  });
  if (!identification.selfMaintenance) {
    return {
      required: false,
      allowed: true,
      reasons: [],
      requiredAction: null,
      decisionId: null,
      policy: identification.policy,
      origin: identification.origin,
      humanApproval: {
        required: false,
        ok: true,
        status: "not-required",
        decisionId: null,
        operationId: null,
        actorId: null,
        reason: null,
        decidedAt: null,
      },
      independentReview: {
        required: false,
        ok: true,
        status: null,
        verdict: null,
        evaluatedCommit: null,
        baseRef: null,
        baseCommit: null,
        reason: null,
      },
    };
  }

  const evaluatedCommit = nonEmptyString(input.evaluatedCommit);
  const decisionId = evaluatedCommit
    ? selfMaintenanceDecisionId({
        runId: input.runId,
        evaluatedCommit,
      })
    : null;
  const humanDecision = resolveHumanDecision(
    decisionId,
    input.decisions,
    evaluatedCommit,
    secrets,
  );
  const humanApproval: SelfMaintenanceHumanApprovalSummary = {
    required: true,
    ok: humanDecision.status === "approved",
    status: humanDecision.status,
    decisionId,
    operationId: humanDecision.operationId,
    actorId: humanDecision.actorId,
    reason: humanDecision.reason,
    decidedAt: humanDecision.decidedAt,
  };
  const independentReview = evaluateIndependentReview({
    review: input.independentReview,
    evaluatedCommit,
  });
  const reasons: SelfMaintenanceGateReason[] = [];
  if (!humanApproval.ok) {
    reasons.push(
      humanApproval.status === "rejected"
        ? "human-approval-rejected"
        : "human-approval-required",
    );
  }
  if (!independentReview.ok) reasons.push("independent-review-required");
  const allowed = reasons.length === 0;
  let requiredAction: SelfMaintenanceGateEvaluation["requiredAction"] = null;
  if (!allowed) {
    if (!humanApproval.ok) requiredAction = "human-approval";
    else if (
      independentReview.verdict === "findings" ||
      independentReview.status === "findings"
    )
      requiredAction = "rework";
    else requiredAction = "new-execution";
  }
  return {
    required: true,
    allowed,
    reasons,
    requiredAction,
    decisionId,
    policy: identification.policy,
    origin: identification.origin,
    humanApproval,
    independentReview,
  };
}

export const SELF_MAINTENANCE_ADMISSION_REASONS = [
  "self-maintenance-budget-unconfigured",
  "self-maintenance-checkout-in-use",
] as const;
export type SelfMaintenanceAdmissionReason =
  (typeof SELF_MAINTENANCE_ADMISSION_REASONS)[number];

/**
 * What IntraCode needs before it works on itself: a spending limit, and an
 * installation that does not run from the checkout under development.
 */
export function evaluateSelfMaintenanceAdmission(input: {
  project: SelfMaintenanceProjectFacts;
  /** The project's own budget, not one of a single Run. */
  projectBudgetUsd: number | null;
  /** Whether the running IntraCode was started from `project.repoPath`. */
  runsFromCheckout: boolean;
}): SelfMaintenanceAdmissionReason[] {
  const { selfMaintenance } = identifySelfMaintenanceChange({
    project: input.project,
  });
  if (!selfMaintenance) return [];
  return [
    ...(input.projectBudgetUsd === null
      ? (["self-maintenance-budget-unconfigured"] as const)
      : []),
    ...(input.runsFromCheckout
      ? (["self-maintenance-checkout-in-use"] as const)
      : []),
  ];
}
