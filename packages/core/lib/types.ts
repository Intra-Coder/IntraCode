export type TaskKind =
  | "explore"
  | "decompose"
  | "implement"
  | "automated-review"
  | "rework"
  | "integration-validation"
  | "retro"
  | "ratchet"
  | "qa"
  | "dispatch";

export const TASK_KINDS: readonly TaskKind[] = [
  "explore",
  "decompose",
  "implement",
  "automated-review",
  "rework",
  "integration-validation",
  "retro",
  "ratchet",
  "qa",
  "dispatch",
];

export type RunStatus =
  | "queued"
  | "assigned"
  | "running"
  | "blocked"
  | "succeeded"
  | "failed"
  | "cancelled"
  | "expired";

export const RUN_STATUSES: readonly RunStatus[] = [
  "queued",
  "assigned",
  "running",
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
];

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = [
  "blocked",
  "succeeded",
  "failed",
  "cancelled",
  "expired",
];

export const ACTIVE_RUN_STATUSES: readonly RunStatus[] = [
  "queued",
  "assigned",
  "running",
];

export function isActiveRunStatus(status: RunStatus): boolean {
  return ACTIVE_RUN_STATUSES.includes(status);
}

export function isTerminalRunStatus(status: RunStatus): boolean {
  return TERMINAL_RUN_STATUSES.includes(status);
}

export type CapacityStage =
  | "normal"
  | "attention"
  | "pressure"
  | "critical"
  | "emergency"
  | "recovery";

export const CAPACITY_STAGES: readonly CapacityStage[] = [
  "normal",
  "attention",
  "pressure",
  "critical",
  "emergency",
  "recovery",
];

export type RunnerKind = "personal" | "dedicated" | "temporary";

export const RUNNER_KINDS: readonly RunnerKind[] = [
  "personal",
  "dedicated",
  "temporary",
];

export type RunnerSignal =
  | "cpu"
  | "load"
  | "memory"
  | "memoryPressure"
  | "swap"
  | "disk"
  | "diskTrend"
  | "network"
  | "power"
  | "temperature"
  | "dependencies"
  | "processes";

export const RUNNER_SIGNALS: readonly RunnerSignal[] = [
  "cpu",
  "load",
  "memory",
  "memoryPressure",
  "swap",
  "disk",
  "diskTrend",
  "network",
  "power",
  "temperature",
  "dependencies",
  "processes",
];

export const MEMORY_PRESSURE_LEVELS = [
  "normal",
  "warning",
  "critical",
] as const;

export type MemoryPressureLevel = (typeof MEMORY_PRESSURE_LEVELS)[number];

export type DependencyStatus = "ok" | "degraded" | "unavailable";

export interface RunnerDependencyStatus {
  name: string;
  status: DependencyStatus;
  detail?: string;
}

export interface RunnerPowerStatus {
  source: "ac" | "battery" | "unknown";
  batteryPercent?: number;
  charging?: boolean;
}

export interface RunnerCapabilities {
  tasks: TaskKind[];
  /** Where the Runner executes agents; absent on Runners older than this. */
  sandbox?: string;
}

export interface RunnerRegistration {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; errors: string[] };

export interface HeartbeatHealth {
  status: "healthy" | "stale";
  ageMs: number | null;
  ttlMs: number;
}

export type ResourceKind =
  | "worktree"
  | "temp-dir"
  | "cache"
  | "database"
  | "process"
  | "browser"
  | "local-service";

export interface ProcessIdentity {
  pid: number;
  pgid: number;
  startedAt: string;
  command: string;
}

export type OwnershipProof =
  | {
      type: "run-path";
      runId: string;
      relativePath: string;
    }
  | {
      type: "process";
      identity: ProcessIdentity;
    }
  | {
      type: "database";
      runId: string;
      database: string;
      provenance: "postgres-marker" | "run-binding";
      marker: string;
    }
  | {
      type: "process-and-path";
      runId: string;
      identity: ProcessIdentity;
      relativePath: string;
    };

export type OwnershipProofType = OwnershipProof["type"];

export interface ResourceKindMetadata {
  kind: ResourceKind;
  proofTypes: readonly OwnershipProofType[];
  pathBacked: boolean;
  processBacked: boolean;
  defaultTtlSeconds: number;
  ttlEnv: string;
}

const HOUR_SECONDS = 60 * 60;
const DAY_SECONDS = 24 * HOUR_SECONDS;

export const RESOURCE_KIND_METADATA: Record<ResourceKind, ResourceKindMetadata> = {
  worktree: {
    kind: "worktree",
    proofTypes: ["run-path"],
    pathBacked: true,
    processBacked: false,
    defaultTtlSeconds: DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_WORKTREE_SECONDS",
  },
  "temp-dir": {
    kind: "temp-dir",
    proofTypes: ["run-path"],
    pathBacked: true,
    processBacked: false,
    defaultTtlSeconds: DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_TEMP_DIR_SECONDS",
  },
  cache: {
    kind: "cache",
    proofTypes: ["run-path"],
    pathBacked: true,
    processBacked: false,
    defaultTtlSeconds: 7 * DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_CACHE_SECONDS",
  },
  database: {
    kind: "database",
    proofTypes: ["database"],
    pathBacked: false,
    processBacked: false,
    defaultTtlSeconds: DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_DATABASE_SECONDS",
  },
  process: {
    kind: "process",
    proofTypes: ["process"],
    pathBacked: false,
    processBacked: true,
    defaultTtlSeconds: HOUR_SECONDS,
    ttlEnv: "FACTORY_TTL_PROCESS_SECONDS",
  },
  browser: {
    kind: "browser",
    proofTypes: ["process-and-path"],
    pathBacked: true,
    processBacked: true,
    defaultTtlSeconds: DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_BROWSER_SECONDS",
  },
  "local-service": {
    kind: "local-service",
    proofTypes: ["process-and-path"],
    pathBacked: true,
    processBacked: true,
    defaultTtlSeconds: DAY_SECONDS,
    ttlEnv: "FACTORY_TTL_LOCAL_SERVICE_SECONDS",
  },
};

export const RESOURCE_KINDS: readonly ResourceKind[] = Object.keys(
  RESOURCE_KIND_METADATA,
) as ResourceKind[];

export interface ResourceEntry {
  kind: ResourceKind;
  path?: string;
  name?: string;
  proof: OwnershipProof;
  createdAt: string;
  approximateBytes?: number;
}

export interface InventoryResource {
  kind: ResourceKind;
  owner: "factory" | "unknown";
  runId: string | null;
  path?: string;
  name?: string;
  approximateBytes: number;
  createdAt: string | null;
  reasons?: string[];
}

export interface ResourceKindSummary {
  kind: ResourceKind;
  count: number;
  ownedCount: number;
  unknownCount: number;
  approximateBytes: number;
  oldestAgeSeconds: number | null;
}

export interface PendingCacheBudgetSummary {
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessCount: number;
}

export interface PendingResourceSummary {
  totalCount: number;
  ownedCount: number;
  unknownCount: number;
  approximateBytes: number;
  oldestAgeSeconds: number | null;
  byKind: ResourceKindSummary[];
  generatedAt: string;
  cacheBudget?: PendingCacheBudgetSummary;
}

export interface RunnerSnapshot {
  id: string;
  name: string;
  kind: RunnerKind;
  host: string;
  workspaceRoot: string;
  totalDiskMb?: number;
  freeDiskMb?: number;
  totalMemoryMb?: number;
  availableMemoryMb?: number;
  swapUsedMb?: number;
  swapTotalMb?: number;
  cpuCount?: number;
  load1?: number;
  load5?: number;
  load15?: number;
  activeRuns: number;
  measuredAt: string;
  stage?: CapacityStage;
  pending?: number;
  pendingResources?: PendingResourceSummary;
  cpuUsagePercent?: number;
  memoryPressure?: MemoryPressureLevel;
  diskTrendMbPerHour?: number;
  networkRxBytes?: number;
  networkTxBytes?: number;
  power?: RunnerPowerStatus;
  temperatureCelsius?: number;
  dependencies?: RunnerDependencyStatus[];
  activeProcesses?: number;
  unmeasuredSignals?: RunnerSignal[];
}

export interface RunnerHeartbeat extends RunnerSnapshot {
  reconciled?: boolean;
  recoveryVerified?: boolean;
}

export interface CapacityPolicy {
  minFreeDiskMb: number;
  minFreeMemoryMb: number;
  maxLoadPerCpu: number;
  maxConcurrentRuns: number;
  diskReserveMb: number;
  memoryReserveMb: number;
}

export interface CapacityRequest {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
}

export interface ConsumptionObservation {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  measuredAt?: string;
}

export interface ConsumptionSample {
  runId: string;
  projectId: string;
  task: TaskKind;
  requested: CapacityRequest;
  observed: CapacityRequest;
  observedAt: string;
}

export interface CapacityEstimate {
  requested: CapacityRequest;
  estimated: CapacityRequest;
  factors: CapacityRequest;
  sampleCount: number;
  source: "request" | "history";
  history: ConsumptionSample[];
}

export interface CapacityAdmissionOptions {
  /**
   * Capacity committed to active Reservations that is not yet reflected in
   * the snapshot's measured consumption (for example, an assigned Run whose
   * process has not started or whose heartbeat has not caught up yet).
   */
  pendingReservations?: CapacityRequest[];
  /** Active capacity reservations for the same project. */
  projectActiveRuns?: number;
  /** Maximum concurrent Runs allowed for the project. */
  projectMaxConcurrentRuns?: number;
  /** Persisted Runner stage used to resolve recovery/emergency transitions. */
  previousStage?: CapacityStage;
  /** Explicit verification that recovery may return to normal. */
  recoveryVerified?: boolean;
}

export interface RunRequirements extends CapacityRequest {
  sharedResources?: string[];
}

export type CapacityReservationState =
  | "pending"
  | "active"
  | "expired"
  | "released";

export const CAPACITY_RESERVATION_STATES = [
  "pending",
  "active",
  "expired",
  "released",
  "all",
] as const;

export type CapacityReservationStateFilter =
  (typeof CAPACITY_RESERVATION_STATES)[number];

export interface CapacityReservation {
  id: string;
  runId: string;
  runnerId: string;
  projectId: string;
  task: TaskKind;
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  state: CapacityReservationState;
  acquiredAt: string;
  expiresAt: string;
  version: number;
  ttlMs: number;
  expiredAt: string | null;
  releasedAt: string | null;
  fencingToken: number;
}

export type OfferState = "offered" | "confirmed" | "expired" | "released";

export const OFFER_STATES: readonly OfferState[] = [
  "offered",
  "confirmed",
  "expired",
  "released",
];

export const OFFER_STATE_FILTERS = [
  ...OFFER_STATES,
  "all",
] as const;

export type OfferStateFilter = (typeof OFFER_STATE_FILTERS)[number];

export interface RunnerOffer {
  id: string;
  runId: string;
  runnerId: string;
  projectId: string;
  task: TaskKind;
  state: OfferState;
  leaseMs: number;
  offeredAt: string;
  expiresAt: string;
  confirmedAt: string | null;
  expiredAt: string | null;
  releasedAt: string | null;
  fencingToken: number;
}

export type FencingRejectionReason =
  | "missing-token"
  | "stale-token"
  | "invalid-token"
  | "holder-mismatch";

export const FENCING_REJECTION_REASONS: readonly FencingRejectionReason[] = [
  "missing-token",
  "stale-token",
  "invalid-token",
  "holder-mismatch",
];

export type FencingDecision =
  | { accepted: true; fencingToken: number }
  | {
      accepted: false;
      reason: FencingRejectionReason;
      presentedToken: number | null;
    };

export interface RunHolder {
  runId: string;
  runnerId: string | null;
  fencingToken: number;
  active: boolean;
  offerId: string | null;
  offerState: OfferState | null;
  leaseExpiresAt: string | null;
  capacityReservationId: string | null;
  capacityReservationState: CapacityReservationState | null;
  expiresAt: string | null;
}

export interface RunHolderInput {
  runId: string;
  status: RunStatus;
  assignedRunner: string | null;
  fencingToken: number;
  offers: readonly RunnerOffer[];
  capacityReservations: readonly CapacityReservation[];
  now?: Date | string;
}

export type ManifestPhase =
  | "allocated"
  | "running"
  | "delivered"
  | "cleanup-deferred"
  | "cleaned"
  | "failed";

export const MANIFEST_PHASES: readonly ManifestPhase[] = [
  "allocated",
  "running",
  "delivered",
  "cleanup-deferred",
  "cleaned",
  "failed",
];

export type ManifestOutcomeStatus =
  | "succeeded"
  | "failed"
  | "cancelled"
  | "blocked";

export interface RunnerManifestReport {
  runId: string;
  phase: ManifestPhase;
  synced: boolean;
  fencingToken: number | null;
  outcomeStatus: ManifestOutcomeStatus | null;
  runtimeAvailable: boolean;
  worktreePresent: boolean;
  deliveryPersisted: boolean;
  recoveryChecksum: string | null;
  updatedAt: string | null;
}

export type ManifestReconciliationReason =
  | "run-not-active"
  | "runner-mismatch"
  | "stale-fencing-token"
  | "interrupted-no-delivery"
  | "runtime-absent"
  | "delivery-not-persisted"
  | "unverified-success"
  | "local-failure"
  | "verified-delivery"
  | "persisted-delivery-awaiting-runner";

export type ManifestReconciliationDecision =
  | {
      action: "ignore";
      reason:
        | "run-not-active"
        | "runner-mismatch"
        | "stale-fencing-token";
    }
  | {
      action: "noop";
      reason:
        | "persisted-delivery-awaiting-runner";
    }
  | {
      action: "close";
      status: "failed" | "blocked";
      reason: Exclude<
        ManifestReconciliationReason,
        | "run-not-active"
        | "runner-mismatch"
        | "stale-fencing-token"
        | "verified-delivery"
        | "persisted-delivery-awaiting-runner"
      >;
      error: string;
      result: Record<string, unknown>;
    }
  | {
      action: "complete";
      status: "succeeded";
      reason: "verified-delivery";
      result: Record<string, unknown>;
    };

export interface OfferReconciliationRunSlice {
  id: string;
  status: RunStatus;
  assignedRunner: string | null;
  fencingToken: number;
}

export type OfferReconciliationReason =
  | "offer-missing"
  | "offer-expired"
  | "offer-released"
  | "offer-unconfirmed"
  | "offer-holder-mismatch";

export interface OfferReconciliationPlan {
  runId: string;
  runnerId: string | null;
  offerId: string | null;
  offerState: OfferState | null;
  reason: OfferReconciliationReason;
  error: string;
}

export interface ReassignmentPolicy {
  enabled: boolean;
  maxReassignments: number | null;
}

export interface RunReassignment {
  at: string;
  fromRunnerId: string | null;
  toRunnerId: string;
  fromFencingToken: number;
  toFencingToken: number;
  reason: string;
  contextChecksum: string;
  trigger: string | null;
}

export type OrphanReassignmentReason =
  | "runner-missing"
  | "runner-absent"
  | "offer-missing"
  | "offer-expired"
  | "offer-released"
  | "offer-unconfirmed"
  | "offer-holder-mismatch"
  | "capacity-reservation-expired"
  | "capacity-reservation-missing"
  | "reservation-expired"
  | "reservation-missing";

export type OrphanReassignmentBlockReason =
  | "unpersisted-work"
  | "context-unavailable"
  | "reassignment-limit"
  | "no-eligible-runner";

export interface OrphanReassignmentInput {
  run: {
    id: string;
    status: RunStatus;
    assignedRunner: string | null;
    fencingToken: number;
    reassignmentsCount?: number;
  };
  policy: Record<string, unknown>;
  holderLostReason: OrphanReassignmentReason | null;
  context: {
    available: boolean;
    checksum?: string | null;
    reason?: string | null;
  };
  manifestReport?: RunnerManifestReport | null;
  hasPersistedDelivery?: boolean;
}

export type OrphanReassignmentDecision =
  | {
      action: "skip";
      reason:
        | "policy-disabled"
        | "run-not-active"
        | "holder-not-lost"
        | "delivery-persisted";
    }
  | {
      action: "reassign";
      reason: OrphanReassignmentReason;
      contextChecksum: string;
      previousRunnerId: string | null;
      previousFencingToken: number;
    }
  | {
      action: "block";
      reason: OrphanReassignmentBlockReason;
      error: string;
      contextReason?: string;
    };

export type OfferConfirmationReason =
  | "expired"
  | "released"
  | "runner-mismatch"
  | "run-mismatch"
  | "not-offered";

export type OfferConfirmationDecision =
  | { allowed: true; alreadyConfirmed: boolean }
  | { allowed: false; reason: OfferConfirmationReason };

export interface RunnerSelectionCandidate {
  id: string;
  name: string;
  kind: RunnerKind;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: RunnerCapabilities;
  measurementLimits: RunnerSignal[];
  margins: CapacityPolicy;
  snapshot: RunnerSnapshot;
  lastSeen: string | null;
  requiresReconciliation?: boolean;
  stage?: CapacityStage;
  activeReservations?: CapacityReservation[];
}

export interface RunnerSelectionRun {
  projectId: string;
  task: TaskKind;
  requirements: RunRequirements;
}

export interface RunnerSelectionEvaluation {
  runnerId: string;
  runnerName: string;
  profile: string;
  kind: RunnerKind;
  eligible: boolean;
  selected: boolean;
  reasons: string[];
  fitRank: number | null;
  headroom: number | null;
  assessment: CapacityAssessment | null;
}

export interface RunnerSelectionResult {
  selectedRunnerId: string | null;
  selectedRunnerName: string | null;
  selectedProfile: string | null;
  selectedFitRank: number | null;
  selectedHeadroom: number | null;
  evaluations: RunnerSelectionEvaluation[];
  reasons: string[];
  /** Recalibrated demand and the observed history that justified it. */
  estimate: CapacityEstimate;
  /** At least one healthy, compatible Runner failed host capacity admission. */
  capacityRejected: boolean;
}

export type SharedResourceScope = "host" | "project" | "global";

export type SharedResourceReservationState =
  | "active"
  | "released"
  | "expired";

export const RESERVATION_STATES = [
  "active",
  "expired",
  "released",
  "all",
] as const;

export type ReservationStateFilter = (typeof RESERVATION_STATES)[number];

export const PROGRESS_KINDS = [
  "harness-output",
  "harness-step",
  "run-event",
] as const;

export type ProgressKind = (typeof PROGRESS_KINDS)[number];

export const LOST_RESERVATION_REASONS = [
  "reservation-expired",
  "reservation-missing",
] as const;

export const CAPACITY_LOST_RESERVATION_REASONS = [
  "capacity-reservation-expired",
  "capacity-reservation-missing",
] as const;

export type CapacityLostReservationReason =
  (typeof CAPACITY_LOST_RESERVATION_REASONS)[number];

export type LostReservationReason =
  | (typeof LOST_RESERVATION_REASONS)[number]
  | CapacityLostReservationReason;

export interface CapacityReservationRenewalDecision {
  renewable: boolean;
  reason: "renewed" | "no-progress" | "expired" | "released" | "pending";
}

export interface CapacityBlockedRunPlan {
  runId: string;
  runnerId: string | null;
  reservationId: string | null;
  reason: CapacityLostReservationReason;
  error: string;
}

export interface CapacityReconciliationPlan {
  expire: CapacityReservation[];
  releaseTerminal: CapacityReservation[];
  blockRuns: CapacityBlockedRunPlan[];
}

export const RESOURCE_AUTHORITY_LOST_MESSAGE =
  "shared resource reservation expired; run reconciled";

export const RESOURCE_AUTHORITY_LOST_FAILURE_MESSAGE =
  "shared resource authority lost: inactive assignment, stale progress or expired reservation; workspace preserved";

export const CAPACITY_AUTHORITY_LOST_MESSAGE =
  "capacity reservation expired; run reconciled preserving work";

export const CAPACITY_AUTHORITY_LOST_FAILURE_MESSAGE =
  "capacity reservation authority lost: inactive assignment, stale progress or expired reservation; workspace preserved";

export interface SharedResourceReservation {
  id: string;
  resourceKey: string;
  scope: SharedResourceScope;
  runId: string;
  runnerId: string;
  state: SharedResourceReservationState;
  acquiredAt: string;
  expiresAt: string;
  version: number;
  releasedAt: string | null;
  fencingToken: number;
  /**
   * Remaining validity in milliseconds, computed with the database clock when
   * the reservation was read or renewed (0 when no longer active). Runners
   * derive local deadlines from it instead of comparing `expiresAt` with
   * their own wall clock.
   */
  expiresInMs?: number;
}

export interface ResourceConflict {
  resourceKey: string;
  runId: string;
  expiresAt: string;
}

export type ResourceAcquisitionDecision =
  | { allowed: true }
  | { allowed: false; conflicts: ResourceConflict[] };

export interface ReservationRenewalDecision {
  renewable: boolean;
  reason: "renewed" | "no-progress" | "expired" | "released";
}

export interface ReconciliationRunSlice {
  id: string;
  status: RunStatus;
  assignedRunner?: string | null;
  sharedResources?: string[];
}

export interface BlockedRunPlan {
  runId: string;
  runnerId: string | null;
  keys: string[];
  reason: LostReservationReason;
  error: string;
}

export interface ResourceReconciliationPlan {
  expire: SharedResourceReservation[];
  releaseTerminal: SharedResourceReservation[];
  blockRuns: BlockedRunPlan[];
}

export interface CapacityStageInput {
  snapshot: RunnerSnapshot;
  policy: CapacityPolicy;
  previousStage?: CapacityStage;
  recoveryVerified?: boolean;
}

export interface CapacityStageValues {
  freeDiskMb: number | null;
  availableMemoryMb: number | null;
  cpuCount: number | null;
  load1: number | null;
  loadPerCpu: number | null;
  cpuUsagePercent: number | null;
  memoryPressure: MemoryPressureLevel | null;
  activeRuns: number;
  minFreeDiskMb: number;
  diskReserveMb: number;
  minFreeMemoryMb: number;
  memoryReserveMb: number;
  maxLoadPerCpu: number;
  maxConcurrentRuns: number;
  dependencies: RunnerDependencyStatus[];
  unavailableSignals: RunnerSignal[];
}

export interface EffectiveCapacity {
  stage: CapacityStage;
  effectiveMaxConcurrentRuns: number;
  effectiveMargins: CapacityPolicy;
  blocked: boolean;
}

export interface CapacityStageAssessment extends EffectiveCapacity {
  baseStage: CapacityStage;
  previousStage: CapacityStage;
  transitioned: boolean;
  reasons: string[];
  values: CapacityStageValues;
  recoveryRequired: boolean;
  verificationAccepted: boolean;
}

export interface CapacityAssessment {
  allowed: boolean;
  stage: CapacityStage;
  reasons: string[];
  freeDiskAfterMb: number;
  freeMemoryAfterMb: number;
  loadPerCpuAfter: number;
  unavailableSignals: RunnerSignal[];
  effectiveMaxConcurrentRuns: number;
  effectivePolicy: CapacityPolicy;
  stageReasons: string[];
  stageValues: CapacityStageValues;
}

export type ClassificationLevel = "low" | "medium" | "high";

export const CLASSIFICATION_LEVELS: readonly ClassificationLevel[] = [
  "low",
  "medium",
  "high",
];

export const CLASSIFICATION_DIMENSIONS = [
  "complexity",
  "scope",
  "risk",
  "ambiguity",
  "specialization",
  "context",
  "tools",
  "resources",
  "verifiability",
  "reversibility",
] as const;

export type ClassificationDimension =
  (typeof CLASSIFICATION_DIMENSIONS)[number];

export type ModelTier = "economy" | "standard" | "premium";

export type ModelEffort = "low" | "medium" | "high";

export interface DimensionClassification {
  level: ClassificationLevel;
  reasons: string[];
}

export type ClassificationRecommendationSource =
  | "deterministic"
  | "decision-model";

export interface ClassificationRecommendation {
  modelTier: ModelTier;
  effort: ModelEffort;
  source: ClassificationRecommendationSource;
  reasons: string[];
}

export interface TicketClassification {
  complexity: ClassificationLevel;
  risk: ClassificationLevel;
  ambiguity: ClassificationLevel;
  resources: string[];
  reasons: string[];
  recommendedModelTier: ModelTier;
  recommendedEffort: ModelEffort;
  recommendation: ClassificationRecommendation;
  dimensions: Record<ClassificationDimension, DimensionClassification>;
}

export interface ClassificationModelRecommendation {
  modelId?: string;
  modelVersion?: string;
  recommendedModelTier?: ModelTier;
  recommendedEffort?: ModelEffort;
}

export interface ResolvedClassificationRecommendation {
  modelTier: ModelTier;
  effort: ModelEffort;
  source: "deterministic";
  overridden: boolean;
  deterministic: {
    modelTier: ModelTier;
    effort: ModelEffort;
  };
  modelRecommendation: ClassificationModelRecommendation | null;
  reasons: string[];
}

export interface ModelCandidate {
  harness: string;
  provider: string;
  model: string;
  effort: "low" | "medium" | "high";
}

export interface DeliveryProof {
  artifactPersisted: boolean;
  changesPresent: boolean;
  commitPersisted: boolean;
  bundlePersisted: boolean;
  verificationNote?: string;
}

export type CleanupTrigger = "run-end" | "periodic" | "disk-pressure";

export interface CleanupPolicy {
  ttlSeconds: Record<ResourceKind, number>;
  cacheBudgetBytes: number;
  cacheBudgetBytesByProject?: Record<string, number>;
  diskPressureFreeMb?: number;
}

export interface ResourceExpiry {
  kind: ResourceKind;
  ageSeconds: number | null;
  ttlSeconds: number;
  expired: boolean;
}

export interface CleanupEligibility {
  expired: boolean;
  cacheExcess: boolean;
  eligible: boolean;
  reasons: string[];
  expiry: ResourceExpiry;
}

export interface CleanupEvaluationOptions {
  trigger?: CleanupTrigger;
  policy?: CleanupPolicy;
  now?: Date | string;
  cacheExcess?: boolean;
  /** Precomputed eligibility, so callers gate on expiry without evaluating it twice. */
  eligibility?: CleanupEligibility;
}

export interface CacheBudgetResource {
  id?: string;
  runId?: string | null;
  projectId?: string | null;
  approximateBytes?: number;
  createdAt?: string | null;
}

export interface CacheBudgetProjectSummary {
  projectId: string | null;
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessIds: string[];
}

export interface CacheBudgetEvaluation {
  totalBytes: number;
  budgetBytes: number;
  excessBytes: number;
  overBudget: boolean;
  excessIds: string[];
  byProject: CacheBudgetProjectSummary[];
}

export interface CleanupCandidate {
  path: string;
  runId: string;
  owner: "factory" | "unknown";
  kind: ResourceKind;
  activeConsumers: number;
  /**
   * Present for process-backed resources (process, browser, local-service).
   * False means the recorded identity no longer matches the live process.
   */
  identityMatches?: boolean;
  createdAt?: string;
}

export interface CleanupDecision {
  allowed: boolean;
  reasons: string[];
}
