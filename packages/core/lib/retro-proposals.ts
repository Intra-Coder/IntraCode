import { createHash } from "node:crypto";
import { COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1 } from "./cost-per-accepted-delivery";
import { compareCodePoints, isRecord } from "./decision-helpers";
import {
  isMaintenanceTask,
  type MaintenanceAdmissionDecision,
} from "./maintenance";
import {
  type Recurrence,
  RECURRENCE_DEFINITION,
  type TroubleKind,
} from "./recurrence";
import { TASK_KINDS, type TaskKind, type ValidationResult } from "./types";
import { containsSensitiveText, redactSensitiveText } from "./redaction";

export const RETRO_PROPOSAL_CONTRACT_VERSION = 1;
export const RETRO_TRIGGER_KINDS = ["sample", "period"] as const;
export type RetroTriggerKind = (typeof RETRO_TRIGGER_KINDS)[number];

export const RETRO_DEFAULT_SAMPLE_SIZE = 5;
export const RETRO_MAX_SAMPLE_SIZE = 50;

export const RETRO_PROPOSAL_STATUSES = [
  "pending",
  "accepted",
  "rejected",
  "archived",
] as const;
export type RetroProposalStatus = (typeof RETRO_PROPOSAL_STATUSES)[number];

export const RETRO_PROPOSAL_DECISION_ACTIONS = [
  "accept",
  "reject",
  "archive",
] as const;
export type RetroProposalDecisionAction =
  (typeof RETRO_PROPOSAL_DECISION_ACTIONS)[number];

export const RETRO_PROPOSAL_DECISION_STATUS: Record<
  RetroProposalDecisionAction,
  RetroProposalStatus
> = {
  accept: "accepted",
  reject: "rejected",
  archive: "archived",
};

export interface RetroProposalDecisionActor {
  id: string;
  surface: string;
}

export interface RetroProposalDecisionRecord {
  proposalId: string;
  choice: RetroProposalDecisionAction;
  status: RetroProposalStatus;
  reason: string;
  actor: RetroProposalDecisionActor;
  operationId: string | null;
  decidedAt: string;
  materializedWork: boolean;
  triggerId: string | null;
  runId: string | null;
}

export interface RetroProposalAcceptedWork {
  proposalId: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  labelOrCommand: "retro-proposal-accepted";
  decisionId: string;
}

export interface RetroProposalDecisionInput {
  proposalId: string;
  decision: RetroProposalDecisionAction;
  reason: string;
}

export type RetroProposalDecisionInputValidation =
  ValidationResult<RetroProposalDecisionInput>;

export function validateRetroProposalDecisionInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): RetroProposalDecisionInputValidation {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      errors: ["retro proposal decision must be an object"],
    };
  }
  const rawProposalId =
    typeof input.proposalId === "string" ? input.proposalId.trim() : "";
  if (!rawProposalId) {
    return { ok: false, errors: ["proposalId is required"] };
  }
  if (containsSensitiveText(rawProposalId, knownSecrets)) {
    return {
      ok: false,
      errors: ["proposalId must not contain secrets"],
    };
  }
  const decision =
    typeof input.decision === "string" ? input.decision.trim() : "";
  if (
    !(RETRO_PROPOSAL_DECISION_ACTIONS as readonly string[]).includes(decision)
  ) {
    return {
      ok: false,
      errors: [
        `decision must be one of ${RETRO_PROPOSAL_DECISION_ACTIONS.join(", ")}`,
      ],
    };
  }
  const rawReason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!rawReason) {
    return { ok: false, errors: ["reason is required"] };
  }
  const reason = redactSensitiveText(rawReason, knownSecrets);
  if (!reason.trim()) {
    return { ok: false, errors: ["reason is required"] };
  }
  return {
    ok: true,
    value: {
      proposalId: rawProposalId,
      decision: decision as RetroProposalDecisionAction,
      reason,
    },
  };
}

function sanitizedDecisionText(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
  maxLength = 600,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const redacted = redactSensitiveText(trimmed, knownSecrets);
  return redacted.length > maxLength
    ? `${redacted.slice(0, maxLength - 3)}...`
    : redacted;
}

function decisionActor(
  raw: unknown,
  knownSecrets: readonly (string | null | undefined)[],
): RetroProposalDecisionActor | null {
  if (!isPlainRecord(raw)) return null;
  const id =
    typeof raw.id === "string"
      ? redactSensitiveText(raw.id.trim(), knownSecrets).trim()
      : "";
  const surface =
    typeof raw.surface === "string"
      ? redactSensitiveText(raw.surface.trim(), knownSecrets).trim()
      : "";
  if (!id || !surface) return null;
  return { id, surface };
}

function decisionTimestamp(
  raw: Date | string | undefined,
): string | null {
  if (raw === undefined) return new Date().toISOString();
  const parsed = raw instanceof Date ? raw : new Date(String(raw));
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

function buildAcceptedWorkFromProposal(input: {
  proposal: RetroProposalView;
  proposalId: string;
  projectId: string;
  knownSecrets: readonly (string | null | undefined)[];
}): RetroProposalAcceptedWork | null {
  const proposal = input.proposal;
  const knownSecrets = input.knownSecrets;
  const problem = sanitizedDecisionText(proposal.problem, knownSecrets);
  const hypothesis = sanitizedDecisionText(proposal.hypothesis, knownSecrets);
  if (!problem || !hypothesis) return null;
  const scope = isPlainRecord(proposal.suggestedScope)
    ? proposal.suggestedScope
    : {};
  const scopeSummary =
    sanitizedDecisionText(scope.summary, knownSecrets) ?? hypothesis;
  const rawTasks = Array.isArray(scope.tasks) ? scope.tasks : [];
  const suggestedTask = rawTasks.find(
    (entry): entry is TaskKind =>
      typeof entry === "string" &&
      (TASK_KINDS as readonly string[]).includes(entry) &&
      !isMaintenanceTask(entry),
  );
  const task: TaskKind = suggestedTask ?? "implement";
  const expected = isPlainRecord(proposal.expectedMetric)
    ? proposal.expectedMetric
    : {};
  const metric =
    sanitizedDecisionText(expected.metric, knownSecrets) ?? "unspecified";
  const baseline =
    typeof expected.baseline === "number" && Number.isFinite(expected.baseline)
      ? expected.baseline
      : null;
  const target =
    typeof expected.target === "number" && Number.isFinite(expected.target)
      ? expected.target
      : null;
  const definitionId = sanitizedDecisionText(
    expected.definitionId,
    knownSecrets,
  );
  const definitionVersion =
    typeof expected.definitionVersion === "number" &&
    Number.isFinite(expected.definitionVersion)
      ? expected.definitionVersion
      : null;
  const definitionHash = sanitizedDecisionText(
    expected.definitionHash,
    knownSecrets,
    128,
  );
  const estimatedCost =
    typeof proposal.estimatedCostUsd === "number" &&
    Number.isFinite(proposal.estimatedCostUsd) &&
    proposal.estimatedCostUsd >= 0
      ? roundUsd(proposal.estimatedCostUsd)
      : 0;
  const evidenceCount = Array.isArray(proposal.evidence)
    ? proposal.evidence.length
    : 0;
  const inputChecksum =
    sanitizedDecisionText(proposal.inputChecksum, knownSecrets, 128) ?? "—";
  const decisionId = `retro-proposal:${input.proposalId}`;
  const prompt = [
    `Retro proposal ${input.proposalId}`,
    `Problem: ${problem}`,
    `Hypothesis: ${hypothesis}`,
    `Expected metric: ${metric}${
      definitionId ? ` (${definitionId}` : ""
    }${definitionVersion ? ` v${definitionVersion}` : ""}${
      definitionId ? ")" : ""
    }${definitionHash ? ` hash ${definitionHash}` : ""} baseline=${measure(baseline, expected.unit)} target=${measure(target, expected.unit)}`,
    ...recurrenceLines(proposal.evidence),
    `Estimated cost: ${formatUsd(estimatedCost)}`,
    `Suggested scope: ${scopeSummary}`,
    `Evidence items: ${evidenceCount}`,
    `Proposal checksum: ${inputChecksum}`,
  ].join("\n");
  return {
    proposalId: input.proposalId,
    projectId: input.projectId,
    task,
    ticketRef: decisionId,
    prompt: redactSensitiveText(prompt, knownSecrets),
    labelOrCommand: "retro-proposal-accepted",
    decisionId,
  };
}

export interface EvaluateRetroProposalDecisionInput {
  proposal: unknown;
  decision: unknown;
  reason: unknown;
  actor?: unknown;
  operationId?: unknown;
  decidedAt?: Date | string;
  triggerId?: unknown;
  runId?: unknown;
  recommendation?: unknown;
  knownSecrets?: readonly (string | null | undefined)[];
}

export type RetroProposalDecisionEvaluation =
  | {
      ok: true;
      decision: RetroProposalDecisionRecord;
      work: RetroProposalAcceptedWork | null;
    }
  | {
      ok: false;
      reason:
        | "proposal-not-pending"
        | "invalid-decision"
        | "invalid-input"
        | "invalid-actor"
        | "invalid-proposal";
      errors: string[];
    };

/**
 * Pure domain resolution of a human decision over a pending Retro proposal.
 * Model recommendations and proposal content never authorize effects: only
 * an explicit human "accept" produces a linked work specification, while
 * "reject" and "archive" only record the sanitized reason and next status.
 */
export function evaluateRetroProposalDecision(
  input: EvaluateRetroProposalDecisionInput,
): RetroProposalDecisionEvaluation {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["retro proposal decision input must be an object"],
    };
  }
  const knownSecrets = Array.isArray(input.knownSecrets)
    ? input.knownSecrets
    : [];
  const proposal = isPlainRecord(input.proposal)
    ? (input.proposal as RetroProposalView)
    : null;
  if (!proposal) {
    return {
      ok: false,
      reason: "invalid-proposal",
      errors: ["proposal is required"],
    };
  }
  if (proposal.status !== "pending") {
    return {
      ok: false,
      reason: "proposal-not-pending",
      errors: ["retro proposal is not pending"],
    };
  }
  if (
    proposal.requiresHumanDecision !== true ||
    proposal.authorizesEffect !== false
  ) {
    return {
      ok: false,
      reason: "invalid-proposal",
      errors: [
        "retro proposal must require human decision and must not authorize effect",
      ],
    };
  }
  const proposalId =
    typeof proposal.id === "string" ? proposal.id.trim() : "";
  if (!proposalId) {
    return {
      ok: false,
      reason: "invalid-proposal",
      errors: ["proposal id is required"],
    };
  }
  const projectId =
    typeof proposal.projectId === "string" ? proposal.projectId.trim() : "";
  if (!projectId) {
    return {
      ok: false,
      reason: "invalid-proposal",
      errors: ["proposal projectId is required"],
    };
  }
  const validated = validateRetroProposalDecisionInput(
    {
      proposalId,
      decision: input.decision,
      reason: input.reason,
    },
    knownSecrets,
  );
  if (!validated.ok) {
    const decisionInvalid = validated.errors.some((error) =>
      error.startsWith("decision "),
    );
    return {
      ok: false,
      reason: decisionInvalid ? "invalid-decision" : "invalid-input",
      errors: validated.errors,
    };
  }
  const actor = decisionActor(input.actor, knownSecrets);
  if (!actor) {
    return {
      ok: false,
      reason: "invalid-actor",
      errors: ["actor id and surface are required"],
    };
  }
  const decidedAt = decisionTimestamp(input.decidedAt);
  if (!decidedAt) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["decidedAt must be a valid timestamp"],
    };
  }
  const action = validated.value.decision;
  const work =
    action === "accept"
      ? buildAcceptedWorkFromProposal({
          proposal,
          proposalId,
          projectId,
          knownSecrets,
        })
      : null;
  if (action === "accept" && !work) {
    return {
      ok: false,
      reason: "invalid-proposal",
      errors: ["proposal lacks problem or hypothesis for accepted work"],
    };
  }
  // `input.recommendation` is intentionally never consulted here: model
  // recommendations are advisory and cannot authorize or alter the decision.
  const operationId =
    typeof input.operationId === "string" && input.operationId.trim()
      ? redactSensitiveText(input.operationId.trim(), knownSecrets)
      : null;
  const triggerId =
    action === "accept" &&
    typeof input.triggerId === "string" &&
    input.triggerId.trim()
      ? redactSensitiveText(input.triggerId.trim(), knownSecrets)
      : null;
  const runId =
    action === "accept" &&
    typeof input.runId === "string" &&
    input.runId.trim()
      ? redactSensitiveText(input.runId.trim(), knownSecrets)
      : null;
  return {
    ok: true,
    decision: {
      proposalId,
      choice: action,
      status: RETRO_PROPOSAL_DECISION_STATUS[action],
      reason: validated.value.reason,
      actor,
      operationId,
      decidedAt,
      materializedWork: action === "accept",
      triggerId,
      runId,
    },
    work,
  };
}

export interface RetroSampleTrigger {
  kind: "sample";
  sampleSize: number;
}

export interface RetroPeriodTrigger {
  kind: "period";
  since: string;
  until: string;
}

export type RetroTriggerConfig = RetroSampleTrigger | RetroPeriodTrigger;

export interface RetroPublicationFacts {
  repository?: string | null;
  branch?: string | null;
  commitSha?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
}

export interface RetroUsageFacts {
  attempts: number;
  succeeded: number;
  failed: number;
  costUsd: number;
  durationMs: number;
  tokens: number;
  failureCauses?: string[];
}

export interface RetroProofFacts {
  kind: string;
  validity: string;
  runId?: string | null;
  evaluatedCommit?: string | null;
  evidence?: Array<{ kind: string; checksum: string }> | null;
}

export interface RetroArtifactFacts {
  kind: string;
  checksum: string | null;
}

export interface RetroIntegratedDeliveryRecord {
  runId: string;
  projectId: string;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt?: string | null;
  integratedAt: string;
  acceptedAt?: string | null;
  acceptanceState?: string | null;
  publication?: RetroPublicationFacts | null;
  usage?: RetroUsageFacts | null;
  proofs?: RetroProofFacts[] | null;
  artifacts?: RetroArtifactFacts[] | null;
}

export type RetroTriggerValidation = ValidationResult<RetroTriggerConfig>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function isIsoTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || value.trim().length === 0) return false;
  return Number.isFinite(Date.parse(value));
}

function hasOnlyKeys(
  value: Record<string, unknown>,
  allowed: readonly string[],
): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

export function validateRetroTriggerConfig(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): RetroTriggerValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["retro trigger must be an object"] };
  }
  if (
    containsSensitiveText(JSON.stringify(input), knownSecrets)
  ) {
    return {
      ok: false,
      errors: ["retro trigger must not contain secrets"],
    };
  }
  const kind = input.kind;
  if (kind === "sample") {
    if (!hasOnlyKeys(input, ["kind", "sampleSize"])) {
      return {
        ok: false,
        errors: ["retro sample trigger only accepts kind and sampleSize"],
      };
    }
    const sampleSize = input.sampleSize ?? RETRO_DEFAULT_SAMPLE_SIZE;
    if (
      typeof sampleSize !== "number" ||
      !Number.isSafeInteger(sampleSize) ||
      sampleSize < 1 ||
      sampleSize > RETRO_MAX_SAMPLE_SIZE
    ) {
      return {
        ok: false,
        errors: [
          `sampleSize must be an integer between 1 and ${RETRO_MAX_SAMPLE_SIZE}`,
        ],
      };
    }
    return {
      ok: true,
      value: { kind: "sample", sampleSize },
    };
  }
  if (kind === "period") {
    if (!hasOnlyKeys(input, ["kind", "since", "until"])) {
      return {
        ok: false,
        errors: ["retro period trigger only accepts kind, since and until"],
      };
    }
    if (!isIsoTimestamp(input.since) || !isIsoTimestamp(input.until)) {
      return {
        ok: false,
        errors: [
          "period trigger since and until must be valid ISO timestamps",
        ],
      };
    }
    const sinceMs = Date.parse(input.since);
    const untilMs = Date.parse(input.until);
    if (sinceMs > untilMs) {
      return {
        ok: false,
        errors: ["period trigger since must not be after until"],
      };
    }
    return {
      ok: true,
      value: {
        kind: "period",
        since: new Date(sinceMs).toISOString(),
        until: new Date(untilMs).toISOString(),
      },
    };
  }
  return {
    ok: false,
    errors: ["retro trigger kind must be sample or period"],
  };
}

export type RetroSelectionResult =
  | {
      ok: true;
      trigger: RetroTriggerConfig;
      eligibleCount: number;
      selected: RetroIntegratedDeliveryRecord[];
    }
  | { ok: false; reason: "invalid-trigger"; errors: string[] };

function compareDeliveries(
  left: RetroIntegratedDeliveryRecord,
  right: RetroIntegratedDeliveryRecord,
): number {
  const leftAt = Date.parse(left.integratedAt);
  const rightAt = Date.parse(right.integratedAt);
  if (leftAt !== rightAt) return leftAt - rightAt;
  return compareCodePoints(left.runId, right.runId);
}

export function selectRetroDeliveries(input: {
  deliveries: readonly RetroIntegratedDeliveryRecord[];
  trigger: RetroTriggerConfig;
}): RetroSelectionResult {
  const validated = validateRetroTriggerConfig(input.trigger);
  if (!validated.ok) {
    return {
      ok: false,
      reason: "invalid-trigger",
      errors: validated.errors,
    };
  }
  const trigger = validated.value;
  const validDeliveries = (Array.isArray(input.deliveries)
    ? input.deliveries
    : []
  )
    .filter(
      (delivery) =>
        Boolean(delivery) &&
        typeof delivery.runId === "string" &&
        delivery.runId.length > 0 &&
        isIsoTimestamp(delivery.integratedAt),
    )
    .sort(compareDeliveries);
  if (trigger.kind === "period") {
    const sinceMs = Date.parse(trigger.since);
    const untilMs = Date.parse(trigger.until);
    const selected = validDeliveries.filter((delivery) => {
      const at = Date.parse(delivery.integratedAt);
      return at >= sinceMs && at <= untilMs;
    });
    return {
      ok: true,
      trigger,
      eligibleCount: selected.length,
      selected,
    };
  }
  const selected = validDeliveries.slice(-trigger.sampleSize);
  return {
    ok: true,
    trigger,
    eligibleCount: validDeliveries.length,
    selected,
  };
}

export interface RetroMetricReference {
  definitionId: string;
  version: number;
  hash: string;
  scope: "global" | "project" | "sample";
  values: Record<string, number | null>;
}

export interface RetroMaintenanceOriginFacts {
  allowed: boolean;
  reason: string;
  budget: {
    configured: boolean;
    limitUsd: number | null;
    reservedUsd: number;
    remainingUsd: number | null;
  } | null;
  capacity: {
    configured: boolean;
    maxConcurrentRuns: number | null;
    activeRuns: number;
    remainingRuns: number | null;
  } | null;
}

export interface RetroProposalOrigin {
  source: "task-retro";
  contractVersion: number;
  projectId: string;
  trigger: RetroTriggerConfig;
  requestedBy: string | null;
  generatedAt: string;
  selectedRunIds: string[];
  selectedPrs: Array<{
    runId: string;
    repository: string | null;
    prNumber: number | null;
    prUrl: string | null;
    commitSha: string | null;
  }>;
  maintenance: RetroMaintenanceOriginFacts | null;
  metricRefs: Array<{
    definitionId: string;
    version: number;
    hash: string;
    scope: "global" | "project" | "sample";
  }>;
}

export type RetroEvidenceKind =
  | "integrated-delivery"
  | "recurrence"
  | "proof"
  | "artifact";

export interface RetroProposalEvidence {
  kind: RetroEvidenceKind;
  runId?: string | null;
  ticketRef?: string | null;
  task?: string | null;
  status?: string | null;
  integratedAt?: string | null;
  acceptedAt?: string | null;
  acceptanceState?: string | null;
  repository?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  commitSha?: string | null;
  attempts?: number | null;
  succeededAttempts?: number | null;
  failedAttempts?: number | null;
  costUsd?: number | null;
  durationMs?: number | null;
  tokens?: number | null;
  failureCauses?: string[];
  proofKind?: string | null;
  validity?: string | null;
  evaluatedCommit?: string | null;
  checksum?: string | null;
  artifactKind?: string | null;
  /** Only in a recurrence: what repeated, in which Runs, out of how many. */
  cause?: string | null;
  troubleKind?: TroubleKind;
  runIds?: string[];
  occurrences?: number;
  runsInPeriod?: number;
}

export interface RetroExpectedMetric {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  metric: string;
  baseline: number | null;
  target: number | null;
  unit: "usd" | "ratio" | "count";
  description: string;
}

export interface RetroSuggestedScope {
  summary: string;
  tasks: TaskKind[];
  maxRuns: number;
  estimatedDeliveries: number;
}

export interface RetroProposalArtifact {
  kind: "proposal" | "evidence" | "metrics";
  checksum: string;
  itemCount?: number;
}

export interface RetroProposalDraft {
  contractVersion: number;
  projectId: string;
  trigger: RetroTriggerConfig;
  origin: RetroProposalOrigin;
  problem: string;
  evidence: RetroProposalEvidence[];
  hypothesis: string;
  expectedMetric: RetroExpectedMetric;
  estimatedCostUsd: number;
  suggestedScope: RetroSuggestedScope;
  metrics: RetroMetricReference[];
  artifacts: RetroProposalArtifact[];
  inputChecksum: string;
  requiresHumanDecision: true;
  authorizesEffect: false;
}

export type RetroProposalValidation =
  | { ok: true }
  | { ok: false; errors: string[] };

export type RetroProposalBuildResult =
  | { ok: true; proposal: RetroProposalDraft }
  | {
      ok: false;
      reason:
        | "invalid-trigger"
        | "no-samples"
        | "sensitive-content"
        | "invalid-input";
      errors: string[];
    };

export interface BuildRetroProposalInput {
  projectId: string;
  trigger: RetroTriggerConfig;
  deliveries: readonly RetroIntegratedDeliveryRecord[];
  metrics?: readonly RetroMetricReference[];
  /** Trouble that repeats in the period, from `findRecurrences`. */
  recurrences?: readonly Recurrence[];
  maintenance?: MaintenanceAdmissionDecision | null;
  requestedBy?: string | null;
  generatedAt?: Date | string;
  knownSecrets?: readonly (string | null | undefined)[];
}

const MAX_RECURRENCES = 5;
const TROUBLE_LABEL: Record<TroubleKind, string> = {
  "attempt-failed": "tentativa falhou",
  "run-failed": "Run falhou",
  "run-blocked": "Run terminou bloqueado",
  "review-rejected": "revisão recusou a entrega",
};

const FORBIDDEN_KEYS = new Set([
  "prompt",
  "error",
  "reasoning",
  "chainOfThought",
  "chain_of_thought",
  "thoughts",
  "privateReasoning",
  "private_reasoning",
  "conversation",
  "messages",
  "rawOutput",
  "raw_output",
  "stdout",
  "stderr",
  "secret",
  "password",
  "apiKey",
  "api_key",
  "authorization",
]);

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((entry) => canonicalJson(entry)).join(",")}]`;
  }
  if (isRecord(value)) {
    const keys = Object.keys(value)
      .filter((key) => value[key] !== undefined)
      .sort(compareCodePoints);
    return `{${keys
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function sha256(value: unknown): string {
  return createHash("sha256")
    .update(typeof value === "string" ? value : canonicalJson(value), "utf8")
    .digest("hex");
}

function roundUsd(value: number): number {
  return Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
}

function formatUsd(value: number): string {
  const rounded = roundUsd(value);
  return `$${
    Number.isInteger(rounded)
      ? String(rounded)
      : rounded.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")
  }`;
}

function median(values: readonly number[]): number {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle]!;
  return (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function sanitizeText(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
  maxLength = 320,
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const redacted = redactSensitiveText(trimmed, knownSecrets);
  return redacted.length > maxLength
    ? `${redacted.slice(0, maxLength - 3)}...`
    : redacted;
}

function finiteNonNegative(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : null;
}

function maintenanceOriginFacts(
  decision: MaintenanceAdmissionDecision | null | undefined,
): RetroMaintenanceOriginFacts | null {
  if (!decision || typeof decision !== "object") return null;
  const budget =
    decision.budget && typeof decision.budget === "object"
      ? {
          configured: decision.budget.configured === true,
          limitUsd: finiteNonNegative(decision.budget.limitUsd),
          reservedUsd: finiteNonNegative(decision.budget.reservedUsd) ?? 0,
          remainingUsd: finiteNonNegative(decision.budget.remainingUsd),
        }
      : null;
  const capacity =
    decision.capacity && typeof decision.capacity === "object"
      ? {
          configured: decision.capacity.configured === true,
          maxConcurrentRuns: finiteNonNegative(
            decision.capacity.maxConcurrentRuns,
          ),
          activeRuns:
            finiteNonNegative(decision.capacity.activeRuns) === null
              ? 0
              : Math.floor(decision.capacity.activeRuns ?? 0),
          remainingRuns: finiteNonNegative(
            decision.capacity.remainingRuns,
          ),
        }
      : null;
  return {
    allowed: decision.allowed === true,
    reason: typeof decision.reason === "string" ? decision.reason : "unknown",
    budget,
    capacity,
  };
}

function normalizeMetricReferences(
  input: readonly RetroMetricReference[] | undefined,
  sampleValues: Record<string, number | null>,
): RetroMetricReference[] {
  const refs: RetroMetricReference[] = [];
  if (Array.isArray(input)) {
    for (const raw of input) {
      if (!raw || typeof raw !== "object") continue;
      const definitionId =
        typeof raw.definitionId === "string" ? raw.definitionId.trim() : "";
      if (!definitionId) continue;
      const version = Number(raw.version);
      if (!Number.isSafeInteger(version) || version < 1) continue;
      const hash = typeof raw.hash === "string" ? raw.hash.trim() : "";
      if (!hash) continue;
      const scope =
        raw.scope === "project" ||
        raw.scope === "global" ||
        raw.scope === "sample"
          ? raw.scope
          : "project";
      const values: Record<string, number | null> = {};
      if (raw.values && typeof raw.values === "object") {
        for (const [key, value] of Object.entries(raw.values)) {
          if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(key)) continue;
          if (typeof value === "number" && Number.isFinite(value)) {
            values[key] = value;
          } else if (value === null) {
            values[key] = null;
          }
        }
      }
      refs.push({ definitionId, version, hash, scope, values });
    }
  }
  if (
    !refs.some(
      (ref) => ref.definitionId === "cost-per-accepted-delivery",
    )
  ) {
    refs.push({
      definitionId: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.id,
      version: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.version,
      hash: COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
      scope: "sample",
      values: sampleValues,
    });
  }
  const byIdentity = new Map<string, RetroMetricReference>();
  for (const ref of refs) {
    const key = `${ref.definitionId}\u0000${ref.version}\u0000${ref.scope}`;
    if (!byIdentity.has(key)) byIdentity.set(key, ref);
  }
  return [...byIdentity.values()].sort((left, right) => {
    const id = compareCodePoints(left.definitionId, right.definitionId);
    if (id !== 0) return id;
    if (left.version !== right.version) return left.version - right.version;
    return compareCodePoints(left.scope, right.scope);
  });
}

function findCostReference(
  metrics: readonly RetroMetricReference[],
): RetroMetricReference | null {
  const candidates = metrics.filter(
    (ref) => ref.definitionId === "cost-per-accepted-delivery",
  );
  return (
    candidates.find((ref) => ref.scope === "project") ??
    candidates.find((ref) => ref.scope === "global") ??
    candidates[0] ??
    null
  );
}

function validateRetroProposalValue(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[],
): RetroProposalValidation {
  const errors: string[] = [];
  const visit = (entry: unknown, path: string): void => {
    if (Array.isArray(entry)) {
      entry.forEach((item, index) => visit(item, `${path}[${index}]`));
      return;
    }
    if (!isRecord(entry)) return;
    for (const [key, nested] of Object.entries(entry)) {
      if (FORBIDDEN_KEYS.has(key)) {
        errors.push(`${path}.${key} is not allowed in a sanitized proposal`);
      }
      visit(nested, `${path}.${key}`);
    }
  };
  visit(value, "proposal");
  if (!isPlainRecord(value)) {
    return { ok: false, errors: ["proposal must be an object"] };
  }
  if (value.contractVersion !== RETRO_PROPOSAL_CONTRACT_VERSION) {
    errors.push("proposal contractVersion must be 1");
  }
  if (typeof value.projectId !== "string" || !value.projectId.trim()) {
    errors.push("proposal projectId is required");
  }
  const triggerCheck = validateRetroTriggerConfig(value.trigger);
  if (!triggerCheck.ok) errors.push(...triggerCheck.errors);
  if (typeof value.problem !== "string" || !value.problem.trim()) {
    errors.push("proposal problem is required");
  }
  if (typeof value.hypothesis !== "string" || !value.hypothesis.trim()) {
    errors.push("proposal hypothesis is required");
  }
  if (!Array.isArray(value.evidence)) {
    errors.push("proposal evidence must be an array");
  }
  const expected = value.expectedMetric;
  if (
    !isPlainRecord(expected) ||
    typeof expected.definitionId !== "string" ||
    typeof expected.definitionHash !== "string" ||
    typeof expected.metric !== "string" ||
    typeof expected.description !== "string"
  ) {
    errors.push("proposal expectedMetric is required");
  } else {
    if (
      !Number.isSafeInteger(expected.definitionVersion) ||
      (expected.definitionVersion as number) < 1
    ) {
      errors.push("proposal expectedMetric definitionVersion is invalid");
    }
    if (
      expected.baseline !== null &&
      (typeof expected.baseline !== "number" ||
        !Number.isFinite(expected.baseline))
    ) {
      errors.push("proposal expectedMetric baseline is invalid");
    }
    if (
      expected.target !== null &&
      (typeof expected.target !== "number" ||
        !Number.isFinite(expected.target))
    ) {
      errors.push("proposal expectedMetric target is invalid");
    }
    if (!["usd", "ratio", "count"].includes(String(expected.unit))) {
      errors.push("proposal expectedMetric unit is invalid");
    }
  }
  if (
    typeof value.estimatedCostUsd !== "number" ||
    !Number.isFinite(value.estimatedCostUsd) ||
    value.estimatedCostUsd < 0
  ) {
    errors.push("proposal estimatedCostUsd must be a non-negative number");
  }
  const scope = value.suggestedScope;
  if (
    !isPlainRecord(scope) ||
    typeof scope.summary !== "string" ||
    !scope.summary.trim() ||
    !Array.isArray(scope.tasks)
  ) {
    errors.push("proposal suggestedScope is required");
  }
  if (!Array.isArray(value.metrics)) {
    errors.push("proposal metrics must be an array");
  }
  if (!Array.isArray(value.artifacts)) {
    errors.push("proposal artifacts must be an array");
  }
  if (typeof value.inputChecksum !== "string" || !value.inputChecksum) {
    errors.push("proposal inputChecksum is required");
  }
  if (value.requiresHumanDecision !== true) {
    errors.push("proposal requiresHumanDecision must be true");
  }
  if (value.authorizesEffect !== false) {
    errors.push("proposal authorizesEffect must be false");
  }
  let serialized = "";
  try {
    serialized = JSON.stringify(value);
  } catch {
    errors.push("proposal must be serializable");
  }
  if (serialized && containsSensitiveText(serialized, knownSecrets)) {
    errors.push("proposal must not contain secrets");
  }
  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}

export function validateRetroProposal(
  value: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): RetroProposalValidation {
  return validateRetroProposalValue(value, knownSecrets);
}

export function retroProposalChecksum(proposal: unknown): string {
  return sha256(proposal);
}

export function buildRetroProposal(
  input: BuildRetroProposalInput,
): RetroProposalBuildResult {
  if (!isPlainRecord(input)) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["retro proposal input must be an object"],
    };
  }
  const projectId =
    typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!projectId) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["projectId is required"],
    };
  }
  const knownSecrets = Array.isArray(input.knownSecrets)
    ? input.knownSecrets
    : [];
  const triggerValidation = validateRetroTriggerConfig(
    input.trigger,
    knownSecrets,
  );
  if (!triggerValidation.ok) {
    return {
      ok: false,
      reason: "invalid-trigger",
      errors: triggerValidation.errors,
    };
  }
  const trigger = triggerValidation.value;
  let generatedAt: string;
  if (input.generatedAt === undefined) {
    generatedAt = new Date().toISOString();
  } else {
    const parsed =
      input.generatedAt instanceof Date
        ? input.generatedAt
        : new Date(String(input.generatedAt));
    if (Number.isNaN(parsed.getTime())) {
      return {
        ok: false,
        reason: "invalid-input",
        errors: ["generatedAt must be a valid timestamp"],
      };
    }
    generatedAt = parsed.toISOString();
  }
  if (
    input.requestedBy !== undefined &&
    input.requestedBy !== null &&
    typeof input.requestedBy !== "string"
  ) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["requestedBy must be a string"],
    };
  }
  const requestedBy =
    typeof input.requestedBy === "string"
      ? sanitizeText(input.requestedBy, knownSecrets, 128)
      : null;
  if (
    typeof input.requestedBy === "string" &&
    input.requestedBy.trim().length > 0 &&
    requestedBy === null
  ) {
    return {
      ok: false,
      reason: "invalid-input",
      errors: ["requestedBy is invalid"],
    };
  }
  const selection = selectRetroDeliveries({
    deliveries: input.deliveries,
    trigger,
  });
  if (!selection.ok) {
    return {
      ok: false,
      reason: "invalid-trigger",
      errors: selection.errors,
    };
  }
  const selected = selection.selected;
  // A project where nothing is integrated is the one that needs a proposal.
  if (selected.length === 0 && !input.recurrences?.length) {
    return {
      ok: false,
      reason: "no-samples",
      errors: ["no integrated deliveries matched the retro trigger"],
    };
  }

  const totalCost = roundUsd(
    selected.reduce((sum, entry) => sum + (entry.usage?.costUsd ?? 0), 0),
  );
  const totalAttempts = selected.reduce(
    (sum, entry) => sum + (entry.usage?.attempts ?? 0),
    0,
  );
  const failedAttempts = selected.reduce(
    (sum, entry) => sum + (entry.usage?.failed ?? 0),
    0,
  );
  const acceptedDeliveries = selected.filter(
    (entry) =>
      entry.acceptanceState === "delivery-accepted" ||
      entry.acceptanceState === "delivery-published",
  ).length;
  const sampleCostPerAccepted =
    acceptedDeliveries > 0
      ? roundUsd(totalCost / acceptedDeliveries)
      : null;
  const sampleValues: Record<string, number | null> = {
    acceptedDeliveries,
    runs: selected.length,
    runsWithoutAcceptedDelivery: selected.length - acceptedDeliveries,
    attempts: totalAttempts,
    totalCostUsd: totalCost,
    costPerAcceptedDeliveryUsd: sampleCostPerAccepted,
  };
  const metrics = normalizeMetricReferences(input.metrics, sampleValues);
  const costRef = findCostReference(metrics);
  const metricBaselineRaw = costRef?.values.costPerAcceptedDeliveryUsd;
  const baseline =
    typeof metricBaselineRaw === "number" && Number.isFinite(metricBaselineRaw)
      ? roundUsd(metricBaselineRaw)
      : sampleCostPerAccepted;
  const target =
    baseline === null ? null : baseline > 0 ? roundUsd(baseline * 0.9) : 0;

  const recurrences = (input.recurrences ?? []).slice(0, MAX_RECURRENCES);
  const evidence: RetroProposalEvidence[] = recurrences.map((entry) => ({
    kind: "recurrence",
    task: entry.task,
    troubleKind: entry.kind,
    cause: sanitizeText(entry.cause, knownSecrets, 120),
    runIds: entry.runIds,
    occurrences: entry.occurrences,
    runsInPeriod: entry.runsInPeriod,
    costUsd: roundUsd(entry.costUsd),
  }));
  const selectedPrs: RetroProposalOrigin["selectedPrs"] = [];
  for (const entry of selected) {
    const publication = entry.publication ?? null;
    const repository = sanitizeText(publication?.repository, knownSecrets, 160);
    const prUrl = sanitizeText(publication?.prUrl, knownSecrets, 320);
    const commitSha = sanitizeText(publication?.commitSha, knownSecrets, 64);
    const prNumber =
      typeof publication?.prNumber === "number" &&
      Number.isSafeInteger(publication.prNumber) &&
      publication.prNumber >= 0
        ? publication.prNumber
        : null;
    selectedPrs.push({
      runId: entry.runId,
      repository,
      prNumber,
      prUrl,
      commitSha,
    });
    const failureCauses = Array.isArray(entry.usage?.failureCauses)
      ? [...new Set(entry.usage!.failureCauses.map((cause) => redactSensitiveText(String(cause), knownSecrets)))]
          .sort(compareCodePoints)
      : [];
    evidence.push({
      kind: "integrated-delivery",
      runId: entry.runId,
      ticketRef: sanitizeText(entry.ticketRef, knownSecrets, 160),
      task: sanitizeText(entry.task, knownSecrets, 64),
      status: sanitizeText(entry.status, knownSecrets, 64),
      integratedAt: entry.integratedAt,
      acceptedAt: entry.acceptedAt ?? null,
      acceptanceState: sanitizeText(entry.acceptanceState, knownSecrets, 64),
      repository,
      prNumber,
      prUrl,
      commitSha,
      attempts: entry.usage?.attempts ?? 0,
      succeededAttempts: entry.usage?.succeeded ?? 0,
      failedAttempts: entry.usage?.failed ?? 0,
      costUsd: entry.usage ? roundUsd(entry.usage.costUsd ?? 0) : 0,
      durationMs: entry.usage?.durationMs ?? 0,
      tokens: entry.usage?.tokens ?? 0,
      failureCauses,
    });
    const proofs = Array.isArray(entry.proofs) ? [...entry.proofs] : [];
    proofs.sort((left, right) => {
      const kind = compareCodePoints(String(left.kind), String(right.kind));
      if (kind !== 0) return kind;
      return compareCodePoints(
        String(left.evaluatedCommit ?? ""),
        String(right.evaluatedCommit ?? ""),
      );
    });
    for (const proof of proofs) {
      const proofEvidence =
        Array.isArray(proof.evidence) && proof.evidence.length > 0
          ? proof.evidence
          : [{ kind: "proof", checksum: null as string | null }];
      for (const item of proofEvidence) {
        evidence.push({
          kind: "proof",
          runId: sanitizeText(proof.runId, knownSecrets, 64) ?? entry.runId,
          proofKind: sanitizeText(proof.kind, knownSecrets, 64),
          validity: sanitizeText(proof.validity, knownSecrets, 32),
          evaluatedCommit: sanitizeText(
            proof.evaluatedCommit,
            knownSecrets,
            64,
          ),
          checksum: sanitizeText(item.checksum, knownSecrets, 128),
          artifactKind: sanitizeText(item.kind, knownSecrets, 64),
        });
      }
    }
    const artifacts = Array.isArray(entry.artifacts)
      ? [...entry.artifacts]
      : [];
    artifacts.sort((left, right) => {
      const kind = compareCodePoints(String(left.kind), String(right.kind));
      if (kind !== 0) return kind;
      return compareCodePoints(
        String(left.checksum ?? ""),
        String(right.checksum ?? ""),
      );
    });
    for (const artifact of artifacts) {
      evidence.push({
        kind: "artifact",
        runId: entry.runId,
        artifactKind: sanitizeText(artifact.kind, knownSecrets, 64),
        checksum: sanitizeText(artifact.checksum, knownSecrets, 128),
      });
    }
  }

  const taskCounts = new Map<string, number>();
  for (const entry of selected) {
    if (typeof entry.task === "string" && entry.task.trim()) {
      taskCounts.set(entry.task, (taskCounts.get(entry.task) ?? 0) + 1);
    }
  }
  const main = recurrences[0];
  const dominantTaskRaw =
    main?.task ??
    [...taskCounts.entries()]
      .sort((left, right) => {
        if (right[1] !== left[1]) return right[1] - left[1];
        return compareCodePoints(left[0], right[0]);
      })[0]?.[0] ?? "implement";
  const dominantTaskCandidate = (TASK_KINDS as readonly string[]).includes(
    dominantTaskRaw,
  )
    ? (dominantTaskRaw as TaskKind)
    : "implement";
  const dominantTask: TaskKind = isMaintenanceTask(dominantTaskCandidate)
    ? "implement"
    : dominantTaskCandidate;

  const costDescription =
    baseline === null
      ? "Estabelecer custo por entrega aceita verificável após a mudança sugerida"
      : `Reduzir custo por entrega aceita de ${formatUsd(baseline)} para ${formatUsd(target ?? 0)} após a mudança sugerida`;
  const expectedMetric: RetroExpectedMetric = main
    ? {
        definitionId: RECURRENCE_DEFINITION.id,
        definitionVersion: RECURRENCE_DEFINITION.version,
        definitionHash: RECURRENCE_DEFINITION.hash,
        metric: "recurrenceRate",
        baseline: main.rate,
        target: main.rate / 2,
        unit: "ratio",
        description: `Reduzir pela metade os Runs ${main.task} com ${main.cause}`,
      }
    : {
    definitionId:
      costRef?.definitionId ??
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.id,
    definitionVersion:
      costRef?.version ??
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.version,
    definitionHash:
      costRef?.hash ??
      COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1.hash,
    metric: "costPerAcceptedDeliveryUsd",
    baseline,
    target,
    unit: "usd",
    description: costDescription,
      };

  const problem = main
    ? (sanitizeText(
        `Repetição: ${TROUBLE_LABEL[main.kind]} por ${main.cause} em ${main.runIds.length} de ${main.runsInPeriod} Runs ${main.task} do projeto ${projectId}${main.costUsd > 0 ? `, ao custo de ${formatUsd(main.costUsd)}` : ""}`,
        knownSecrets,
      ) ?? "")
    : failedAttempts > 0
      ? sanitizeText(
          `Retrabalho: ${failedAttempts} de ${totalAttempts} tentativa(s) falharam em ${selected.length} entrega(s) integrada(s) do projeto ${projectId}`,
          knownSecrets,
        ) ?? ""
      : baseline !== null && baseline > 0
        ? sanitizeText(
            `Custo por entrega aceita de ${formatUsd(baseline)} em ${selected.length} entrega(s) integrada(s) do projeto ${projectId}`,
            knownSecrets,
          ) ?? ""
        : sanitizeText(
            `Oportunidade de melhoria em ${selected.length} entrega(s) integrada(s) do projeto ${projectId} sem custo registrado completo`,
            knownSecrets,
          ) ?? "";
  const hypothesis = main
    ? (sanitizeText(
        `Os ${main.runIds.length} Runs têm a mesma causa (${main.cause}); uma mudança que a elimine reduz a repetição`,
        knownSecrets,
      ) ?? "")
    : failedAttempts > 0
      ? sanitizeText(
          `Reduzir tentativas falhas e custo por entrega aceita com uma mudança delimitada na Task ${dominantTask}`,
          knownSecrets,
        ) ?? ""
      : sanitizeText(
          `Ajustar a Task ${dominantTask} para melhorar o custo por entrega aceita mantendo o aceite`,
          knownSecrets,
        ) ?? "";
  const scopeSummary = main
    ? `Encontrar e corrigir a origem de ${main.cause} na Task ${main.task}, a partir dos Runs citados`
    : failedAttempts > 0
      ? `Mudança delimitada na Task ${dominantTask} para reduzir retrabalho e custo`
      : `Mudança delimitada na Task ${dominantTask} para melhorar custo por entrega aceita`;

  const origin: RetroProposalOrigin = {
    source: "task-retro",
    contractVersion: RETRO_PROPOSAL_CONTRACT_VERSION,
    projectId,
    trigger,
    requestedBy,
    generatedAt,
    selectedRunIds: selected.map((entry) => entry.runId),
    selectedPrs,
    maintenance: maintenanceOriginFacts(input.maintenance),
    metricRefs: metrics.map((ref) => ({
      definitionId: ref.definitionId,
      version: ref.version,
      hash: ref.hash,
      scope: ref.scope,
    })),
  };
  const estimatedCostUsd = roundUsd(
    median(
      selected.map((entry) =>
        entry.usage && Number.isFinite(entry.usage.costUsd)
          ? Math.max(0, entry.usage.costUsd)
          : 0,
      ),
    ),
  );
  const suggestedScope: RetroSuggestedScope = {
    summary: scopeSummary,
    tasks: [dominantTask],
    maxRuns: 1,
    estimatedDeliveries: 1,
  };
  const payloadForProposal = {
    contractVersion: RETRO_PROPOSAL_CONTRACT_VERSION,
    projectId,
    trigger,
    origin,
    problem,
    evidence,
    hypothesis,
    expectedMetric,
    estimatedCostUsd,
    suggestedScope,
    metrics,
  };
  const proposalChecksum = sha256(payloadForProposal);
  const artifacts: RetroProposalArtifact[] = [
    { kind: "proposal", checksum: proposalChecksum },
    {
      kind: "evidence",
      checksum: sha256(evidence),
      itemCount: evidence.length,
    },
    {
      kind: "metrics",
      checksum: sha256(metrics),
      itemCount: metrics.length,
    },
  ];
  const proposal: RetroProposalDraft = {
    ...payloadForProposal,
    artifacts,
    inputChecksum: proposalChecksum,
    requiresHumanDecision: true,
    authorizesEffect: false,
  };
  const validation = validateRetroProposalValue(proposal, knownSecrets);
  if (!validation.ok) {
    return {
      ok: false,
      reason: "sensitive-content",
      errors: validation.errors,
    };
  }
  return { ok: true, proposal };
}

export interface RetroProposalView {
  id?: string;
  projectId?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
  trigger?: unknown;
  origin?: Partial<RetroProposalOrigin>;
  problem?: string;
  hypothesis?: string;
  evidence?: unknown[];
  expectedMetric?: Partial<RetroExpectedMetric>;
  estimatedCostUsd?: number;
  suggestedScope?: Partial<RetroSuggestedScope>;
  metrics?: unknown[];
  artifacts?: unknown[];
  inputChecksum?: string;
  requiresHumanDecision?: boolean;
  authorizesEffect?: boolean;
  decision?: Partial<RetroProposalDecisionRecord> | null;
  [key: string]: unknown;
}

function displayText(value: unknown, fallback = "—"): string {
  return typeof value === "string" && value.trim().length > 0
    ? value.trim()
    : typeof value === "number" && Number.isFinite(value)
      ? String(value)
      : fallback;
}

function measure(value: unknown, unit: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return unit === "ratio" ? `${(value * 100).toFixed(1)}%` : formatUsd(value);
}

/** Names the Runs, so that whoever does the work can open them. */
function recurrenceLines(evidence: unknown): string[] {
  return (Array.isArray(evidence) ? evidence : [])
    .filter((entry) => isRecord(entry) && entry.kind === "recurrence")
    .map(
      (entry: RetroProposalEvidence) =>
        `repetição · ${displayText(entry.task)} · ${displayText(entry.troubleKind)} · ${displayText(entry.cause)} · ${entry.runIds?.length ?? 0}/${displayText(entry.runsInPeriod)} Runs · custo=${displayUsd(entry.costUsd)} · runs=${(entry.runIds ?? []).join(",")}`,
    );
}

function displayUsd(value: unknown): string {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? formatUsd(value)
    : "$—";
}

function shortChecksum(value: unknown): string {
  return typeof value === "string" && value.length > 0
    ? value.slice(0, 12)
    : "—";
}

function triggerDisplay(trigger: unknown): string {
  if (!isPlainRecord(trigger)) return "—";
  if (trigger.kind === "sample") {
    return `amostra(${displayText(trigger.sampleSize, "—")})`;
  }
  if (trigger.kind === "period") {
    return `período(${displayText(trigger.since)}..${displayText(trigger.until)})`;
  }
  return "—";
}

function prDisplay(input: {
  repository?: unknown;
  prNumber?: unknown;
  prUrl?: unknown;
}): string {
  const repository =
    typeof input.repository === "string" && input.repository
      ? input.repository
      : null;
  const number =
    typeof input.prNumber === "number" && Number.isSafeInteger(input.prNumber)
      ? `pr #${input.prNumber}`
      : null;
  const repoAndPr = repository && number
    ? `${repository} ${number}`
    : repository ?? number;
  const url = typeof input.prUrl === "string" && input.prUrl ? input.prUrl : null;
  const parts = [repoAndPr, url].filter(Boolean);
  return parts.length ? parts.join(" ") : "—";
}

export function formatRetroProposalLine(proposal: RetroProposalView): string {
  const status = displayText(proposal?.status, "pending");
  const projectId = displayText(proposal?.projectId);
  const expected = isPlainRecord(proposal?.expectedMetric)
    ? displayText(proposal.expectedMetric.metric)
    : "—";
  const decision =
    proposal?.requiresHumanDecision === false
      ? "decisão humana não exigida"
      : "decisão humana pendente";
  const id =
    typeof proposal?.id === "string" && proposal.id.length > 0
      ? proposal.id.slice(0, 8)
      : "—";
  return `Retro proposta ${id} · projeto=${projectId} · status=${status} · custo estimado=${displayUsd(proposal?.estimatedCostUsd)} · métrica esperada=${expected} · ${decision}`;
}

export function formatRetroProposalLines(
  proposals: readonly RetroProposalView[],
): string[] {
  if (!Array.isArray(proposals) || proposals.length === 0) return [];
  return proposals.map((proposal) => formatRetroProposalLine(proposal));
}

export function formatRetroProposalDetail(
  proposal: RetroProposalView,
): string[] {
  const status = displayText(proposal?.status, "pending");
  const expected = isPlainRecord(proposal?.expectedMetric)
    ? proposal.expectedMetric
    : {};
  const scope = isPlainRecord(proposal?.suggestedScope)
    ? proposal.suggestedScope
    : {};
  const origin = isPlainRecord(proposal?.origin) ? proposal.origin : {};
  const trigger = isPlainRecord(proposal?.trigger)
    ? proposal.trigger
    : isPlainRecord(origin.trigger)
      ? origin.trigger
      : null;
  const originPrs = Array.isArray(origin.selectedPrs)
    ? origin.selectedPrs.filter(isRecord)
    : [];
  const selectedRuns = Array.isArray(origin.selectedRunIds)
    ? origin.selectedRunIds.filter(
        (entry): entry is string => typeof entry === "string",
      )
    : [];
  const evidence = Array.isArray(proposal?.evidence)
    ? proposal.evidence.filter(isRecord)
    : [];
  const artifacts = Array.isArray(proposal?.artifacts)
    ? proposal.artifacts.filter(isRecord)
    : [];
  const metrics = Array.isArray(proposal?.metrics)
    ? proposal.metrics.filter(isRecord)
    : [];
  const tasks = Array.isArray(scope.tasks)
    ? scope.tasks.filter((entry): entry is TaskKind => typeof entry === "string")
    : [];
  const decision = isPlainRecord(proposal?.decision)
    ? proposal.decision
    : null;
  const lines = [
    `Retro proposta ${displayText(proposal?.id)} · status: ${status} · criado: ${displayText(proposal?.createdAt)}`,
    `  projeto: ${displayText(proposal?.projectId)} · gatilho: ${triggerDisplay(trigger)}`,
    ...(decision
      ? [
          `  decisão humana: ${displayText(decision.choice)} · motivo: ${displayText(decision.reason)} · materializado=${decision.materializedWork === true ? "sim" : "não"}${decision.triggerId ? ` · trigger=${displayText(decision.triggerId)}` : ""}${decision.runId ? ` · run=${displayText(decision.runId)}` : ""}`,
        ]
      : []),
    `  problema: ${displayText(proposal?.problem)}`,
    `  hipótese: ${displayText(proposal?.hypothesis)}`,
    `  métrica esperada: ${displayText(expected.metric)} · baseline=${measure(expected.baseline, expected.unit)} · meta=${measure(expected.target, expected.unit)} · definição ${displayText(expected.definitionId)} v${displayText(expected.definitionVersion)} (hash ${shortChecksum(expected.definitionHash)})`,
    `  custo estimado: ${displayUsd(proposal?.estimatedCostUsd)}`,
    `  escopo sugerido: ${displayText(scope.summary)} · tasks=${tasks.length ? tasks.join(",") : "—"} · maxRuns=${displayText(scope.maxRuns)} · entregas=${displayText(scope.estimatedDeliveries)}`,
    `  origem: source=${displayText(origin.source)} · solicitadoPor=${displayText(origin.requestedBy)} · geradoEm=${displayText(origin.generatedAt)} · runs=${selectedRuns.length ? selectedRuns.join(",") : "—"} · PRs=${originPrs.length ? originPrs.map((entry) => prDisplay(entry)).join("; ") : "—"}`,
    `  evidências (${evidence.length}):`,
  ];
  for (const entry of evidence) {
    if (entry.kind === "integrated-delivery") {
      lines.push(
        `    - integrated-delivery · run=${displayText(entry.runId)} · PR ${prDisplay(entry)} · estado=${displayText(entry.acceptanceState)} · tentativas=${displayText(entry.attempts)} · custo=${displayUsd(entry.costUsd)}`,
      );
    } else if (entry.kind === "recurrence") {
      lines.push(...recurrenceLines([entry]).map((line) => `    - ${line}`));
    } else if (entry.kind === "proof") {
      lines.push(
        `    - proof · run=${displayText(entry.runId)} · ${displayText(entry.proofKind)}/${displayText(entry.validity)} · checksum=${shortChecksum(entry.checksum)}`,
      );
    } else if (entry.kind === "artifact") {
      lines.push(
        `    - artifact · run=${displayText(entry.runId)} · ${displayText(entry.artifactKind)} · checksum=${shortChecksum(entry.checksum)}`,
      );
    } else {
      lines.push(
        `    - ${displayText(entry.kind, "evidence")} · run=${displayText(entry.runId)}`,
      );
    }
  }
  lines.push(`  artefatos (${artifacts.length}):`);
  for (const artifact of artifacts) {
    lines.push(
      `    - ${displayText(artifact.kind, "artifact")} · checksum=${displayText(artifact.checksum)}${artifact.itemCount !== undefined ? ` · itens=${displayText(artifact.itemCount)}` : ""}`,
    );
  }
  lines.push(`  métricas (${metrics.length}):`);
  for (const metric of metrics) {
    lines.push(
      `    - ${displayText(metric.definitionId)} v${displayText(metric.version)} · escopo=${displayText(metric.scope)} · hash=${shortChecksum(metric.hash)}`,
    );
  }
  return lines;
}
