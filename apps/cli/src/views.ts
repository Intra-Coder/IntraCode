import type {
  AttemptUsageAggregation,
  AttemptUsageSummary,
  AttemptUsageTokens,
  BudgetScope,
  CapacityEstimate,
  CapacityReservation,
  CostPerAcceptedDeliveryMetricsResult,
  DeliveryFlowMetricsResult,
  FailureMetrics,
  MaintenanceBlockedRunView,
  MaintenanceLimitState,
  PendingResourceSummary,
  QuotaWindow,
  RatchetConfigView,
  RatchetDebtItemView,
  RatchetScope,
  ReliabilityMetricsResult,
  RetroProposalView,
  RunFailureClassification,
  RunHolder,
  RunnerManifestReport,
  RunReassignment,
  RunRequirements,
  RunStatus,
  SelectionDecision,
  SelectionEstimate,
  TaskKind,
  TicketClassification,
  UsageEstimate,
} from "@software-factory/core";
import type {
  StatusApprovedReferenceView,
  StatusEnvironmentPublicationView,
  StatusIntegrationRecordView,
  StatusLineageView,
  StatusProofReadinessView,
  StatusProofView,
  StatusPublicationView,
  StatusQueueRegimeView,
  StatusQueueView,
  StatusReviewView,
  StatusReworkView,
  StatusSelfMaintenanceView,
  StatusValidationView,
  StatusVisualCaptureContractView,
  StatusVisualCaptureCoverageView,
  StatusVisualEvidenceView,
  StatusVisualReviewView,
} from "./format-status";

export interface RunSelection {
  selectedRunnerId: string | null;
  selectedRunnerName?: string | null;
  selectedProfile?: string | null;
  selectedFitRank?: number | null;
  selectedHeadroom?: number | null;
  evaluations?: Array<{
    runnerId: string;
    profile: string;
    eligible: boolean;
    selected: boolean;
    reasons: string[];
  }>;
  reasons?: string[];
  estimate?: CapacityEstimate | null;
  capacityRejected?: boolean;
  evaluatedAt?: string;
  decision?: SelectionDecision | null;
}

export interface ProofView extends StatusProofView {
  id: string;
  runId: string;
  projectId: string;
  kind: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}

export interface ProofReadinessView extends StatusProofReadinessView {
  allowed: boolean;
  mode: string;
  reasons: string[];
  requiredKinds: string[];
  missingKinds: string[];
  requiredAction: "new-execution" | "rework" | "human-approval" | null;
  state?: string | null;
  stateLabel?: string | null;
  states?: Array<{
    state: string;
    label?: string;
    achieved?: boolean;
    implemented?: boolean;
    reason?: string | null;
  }>;
  audit?: Record<string, unknown>;
}

interface AcceptanceEventView {
  type: string;
  data?: Record<string, unknown>;
}

export interface ProofEnvelopeView {
  runId: string;
  projectId: string;
  base: { ref: string; commit: string; observedAt: string } | null;
  proofs: ProofView[];
  validation?: StatusValidationView | null;
  integrationRecord?: StatusIntegrationRecordView | null;
  environmentPublicationRecord?: StatusEnvironmentPublicationView | null;
  acceptance: ProofReadinessView;
  integration: ProofReadinessView;
  selfMaintenance?: StatusSelfMaintenanceView;
}

export interface RunView {
  id: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  status: RunStatus;
  priority: number;
  requirements: RunRequirements;
  modelTier: "economy" | "standard" | "premium";
  classification?: TicketClassification | null;
  assignedRunner: string | null;
  result: Record<string, unknown> | null;
  error: string | null;
  selection?: RunSelection | null;
  triggerId: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueRepository: string | null;
  issueAuthor: string | null;
  sliceId?: string | null;
  slice?: SliceView | null;
  missionId?: string | null;
  mission?: MissionView | null;
  progressSeq?: number;
  fencingToken?: number;
  holder?: RunHolder;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  previousRunId?: string | null;
  lineageKind?: "retry" | "human-response" | "rework" | null;
  publication?: StatusPublicationView | null;
  review?: StatusReviewView | null;
  rework?: StatusReworkView | null;
  lineage?: StatusLineageView | null;
  validation?: StatusValidationView | null;
  proofs?: ProofView[];
  acceptance?: ProofReadinessView;
  integrationRecord?: StatusIntegrationRecordView | null;
  environmentPublicationRecord?: StatusEnvironmentPublicationView | null;
  acceptanceEvents?: AcceptanceEventView[];
  reassignments?: RunReassignment[];
  failure?: RunFailureClassification | null;
  visualEvidence?: StatusVisualEvidenceView[];
  visualReview?: StatusVisualReviewView | null;
  visualCaptureContract?: StatusVisualCaptureContractView | null;
  visualCaptureCoverage?: StatusVisualCaptureCoverageView | null;
}

export interface ApprovedReferenceView extends StatusApprovedReferenceView {
  id: string;
  referenceVersion: number;
  projectId: string;
  scenario: string;
  source: string;
  sourceKind: string;
  device: {
    name: string;
    viewportWidth: number;
    viewportHeight: number;
    pixelRatio?: number;
  };
  format: string;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  createdAt?: string;
}

export interface MissionView {
  id: string;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
  createdAt: string;
}

export interface MissionDetailView extends MissionView {
  runs: RunView[];
  usage?: AttemptUsageRecordView[];
  usageSummary?: AttemptUsageSummary;
}

export interface AttemptUsageRecordView {
  id?: string;
  runId: string;
  projectId: string;
  missionId?: string | null;
  task: string;
  attempt: number;
  runnerId?: string;
  spec: string;
  harness?: string;
  provider?: string;
  model?: string;
  effort?: string | null;
  tokens: AttemptUsageTokens;
  costUsd: number | null;
  durationMs: number;
  outcome: string;
  failureCause?: string | null;
  reportedAt: string;
  createdAt?: string;
}

interface UsageSummaryView extends AttemptUsageSummary {}

export interface UsageEnvelopeView {
  runId?: string | null;
  projectId?: string | null;
  missionId?: string | null;
  task?: string | null;
  spec?: string | null;
  records: AttemptUsageRecordView[];
  summary: UsageSummaryView;
  aggregates?: AttemptUsageAggregation;
}

export interface EstimatesEnvelopeView {
  projectId: string;
  task: string | null;
  spec: string | null;
  estimates: UsageEstimate[];
}

interface BudgetDebitView {
  scope: string;
  scopeId: string;
  amountUsd: number;
  remainingBeforeUsd: number;
  remainingAfterUsd: number;
}

export interface BudgetReservationView {
  id: string;
  runId: string;
  projectId: string;
  missionId: string | null;
  attempt: number;
  runnerId: string;
  spec: string;
  amountUsd: number;
  createdAt: string;
  scopes: BudgetDebitView[];
  actualCostUsd?: number | null;
  settledUsd?: number | null;
  cappedUsd?: number;
  reconciliationStatus?: string;
  reconciledAt?: string | null;
  estimate?: SelectionEstimate | null;
}

export interface BudgetView {
  scope: BudgetScope;
  scopeId: string;
  projectId: string;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  createdAt: string;
  updatedAt: string;
  reservations?: BudgetReservationView[];
}

interface QuotaDebitView {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  units: number;
  usedBeforeUnits: number;
  usedAfterUnits: number;
  windowStartedAt: string;
  windowResetsAt: string;
}

export interface QuotaReservationView {
  id: string;
  runId: string;
  projectId: string;
  missionId: string | null;
  attempt: number;
  runnerId: string;
  spec: string;
  units: number;
  createdAt: string;
  debits: QuotaDebitView[];
}

export interface QuotaView {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  remainingUnits: number;
  windowStartedAt: string;
  windowResetsAt: string;
  createdAt: string;
  updatedAt: string;
  reservations?: QuotaReservationView[];
}

export interface SliceView {
  id: string;
  projectId: string;
  runId: string;
  repository: string | null;
  issueNumber: number | null;
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  readinessCriteria: string[];
  githubIssueNumber: number | null;
  githubIssueId: string | null;
  githubLinkedAt: string | null;
  implementRunIds: string[];
  createdAt: string;
}

export interface DecompositionView {
  runId: string;
  issue: {
    repository: string | null;
    number: number;
    id: string | null;
    author: string | null;
  } | null;
  artifact: {
    kind: string;
    path: string;
    checksum: string;
    content: string;
    createdAt: string;
  };
  slices: SliceView[];
  publication: {
    mode: string;
    status: string;
    externalId: string | null;
    error: string | null;
  } | null;
}

export interface TriggerView {
  id: string;
  projectId: string;
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
  issueAuthor: string | null;
  eventType: string;
  labelOrCommand: string;
  task: TaskKind;
  author: string;
  identity: string;
  stateDigest: string;
  status: string;
  runId: string | null;
  createdAt: string;
  origin?: {
    kind?: string;
    source?: string | null;
    actorId?: string | null;
    sourceRunId?: string | null;
    sourceTriggerId?: string | null;
    decisionId?: string | null;
  } | null;
  lineage?: {
    rootTriggerId?: string | null;
    rootRunId?: string | null;
    parentTriggerId?: string | null;
    parentRunId?: string | null;
    depth?: number;
    selfMaintenance?: boolean;
  } | null;
}

export interface OperationView {
  id: string;
  projectId: string;
  kind: string;
  actor: { id: string; surface: string };
  decision: string;
  effectiveChoice: string;
  policies?: Array<Record<string, unknown>>;
  alternatives?: Array<Record<string, unknown>>;
  recommendation?: Record<string, unknown> | null;
  result?: Record<string, unknown>;
  cleanup?: Record<string, unknown>;
  triggerId?: string | null;
  runId?: string | null;
  createdAt?: string;
}

export interface TriggerCreateView {
  status: string;
  decision: string;
  triggerId: string | null;
  runId: string | null;
  trigger?: TriggerView;
  run?: RunView | null;
  operation: OperationView;
}

export interface OperationExecutionView {
  status: string;
  decision: string;
  reasons?: string[];
  triggerId?: string | null;
  runId?: string | null;
  previousRunId?: string | null;
  lineageKind?: string | null;
  choice?: string;
  decisionId?: string;
  operationId?: string;
  cancelled?: boolean;
  targetOperationId?: string;
  assessmentId?: string;
  resultRunId?: string | null;
  issueNumber?: number | null;
  trigger?: TriggerView | null;
  run?: RunView | null;
  operation: OperationView;
}

export interface CommandExecutionView extends OperationExecutionView {
  recognized: boolean;
  command: string;
  proposal: {
    kind: string;
    input: Record<string, unknown>;
    branch: string | null;
  } | null;
  interpretation?: Record<string, unknown>;
}

interface RunnerMetrics {
  stage?: string;
  pending?: number;
  pendingResources?: PendingResourceSummary;
  freeDiskMb?: number;
  availableMemoryMb?: number;
  cpuCount?: number;
  load1?: number;
  unmeasuredSignals?: string[];
  measuredAt?: string;
  [key: string]: unknown;
}

export interface RunnerView {
  id: string;
  name: string;
  kind: string;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities?: { tasks: string[] };
  measurementLimits?: string[];
  margins?: Record<string, number>;
  metrics: RunnerMetrics;
  lastSeen: string | null;
  reconciliationRequired?: boolean;
  health?: { status: string; ageMs: number | null; ttlMs: number };
  stage?: string;
  stageUpdatedAt?: string | null;
  stageReasons?: string[];
  stageValues?: Record<string, unknown>;
  effectiveMaxConcurrentRuns?: number;
  effectiveMargins?: Record<string, number>;
  capacityReservations?: CapacityReservation[];
  pendingCapacityReservations?: number;
  manifestReports?: RunnerManifestReport[];
  manifestReportedAt?: string | null;
}

interface ReconciliationRunnerView {
  id: string;
  name: string;
  profile: string;
  host: string;
  lastSeen: string | null;
  present: boolean;
  health: { status: string; ageMs: number | null; ttlMs: number };
  state: string;
  reconciliationRequired: boolean;
  reconciledAt: string | null;
  manifestReportedAt: string | null;
  manifestCount: number;
  manifests: RunnerManifestReport[];
}

interface ReconciliationActiveRunView {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  holder: RunHolder;
  state: string;
  reasons: string[];
  manifest: (RunnerManifestReport & { runnerId: string }) | null;
}

export interface ReconciliationStateView {
  generatedAt: string;
  heartbeatTtlMs: number;
  lastCycle: (Record<string, unknown> & { at?: string }) | null;
  runners: ReconciliationRunnerView[];
  activeRuns: ReconciliationActiveRunView[];
  orphanedRuns: Array<{
    runId: string;
    runnerId: string | null;
    reasons: string[];
  }>;
  pending: {
    offers: Record<string, number>;
    capacityReservations: Record<string, number>;
    sharedResources: Record<string, number>;
    manifests: { total: number; byPhase: Record<string, number> };
  };
}

export interface RunReconciliationView {
  runId: string;
  status: RunStatus;
  runnerId: string | null;
  fencingToken: number;
  runnerPresent: boolean;
  runner: {
    id: string;
    profile: string;
    present: boolean;
    health: { status: string; ageMs: number | null; ttlMs: number };
    reconciliationRequired: boolean;
    reconciledAt: string | null;
    manifestReportedAt: string | null;
  } | null;
  holder: RunHolder;
  state: string;
  reasons: string[];
  manifestReports: Array<RunnerManifestReport & { runnerId: string }>;
  lastReport: (RunnerManifestReport & { runnerId: string }) | null;
}

export interface RatchetSelectionView {
  id: string;
  projectId: string;
  runId: string | null;
  debtItemId: string | null;
  debtItemKey: string | null;
  title: string | null;
  status: string;
  reason: string | null;
  triggerSource: string;
  triggerAt: string;
  scope: RatchetScope | null;
  evidence: string[];
  limits: { maxFiles?: number; maxChangedLines?: number };
  admission?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
  run?: {
    id: string;
    status: string;
    task: string;
    ticketRef: string;
    error: string | null;
    createdAt: string;
    finishedAt: string | null;
  } | null;
  publication?: {
    status: string;
    branch?: string;
    commitSha?: string;
    prNumber?: number | null;
    prUrl?: string | null;
  } | null;
}

export interface RatchetOverviewView {
  configs: RatchetConfigView[];
  debtItems: RatchetDebtItemView[];
  selections: RatchetSelectionView[];
  generatedAt: string;
}

export interface MaintenanceOverviewView {
  limits: MaintenanceLimitState[];
  blockedRuns: MaintenanceBlockedRunView[];
  ratchet?: RatchetOverviewView;
  generatedAt: string;
}

export interface StatusSummary {
  projects: Array<{
    id: string;
    name: string;
    repoPath: string;
    baseBranch: string;
  }>;
  runners: RunnerView[];
  runsByStatus: Record<string, number>;
  recentRuns: RunView[];
  recentTriggers?: TriggerView[];
  triggerEvents?: Array<Record<string, unknown>>;
  failureMetrics?: FailureMetrics;
  flowMetrics?: DeliveryFlowMetricsResult;
  maintenance?: MaintenanceOverviewView;
  reliabilityMetrics?: ReliabilityMetricsResult;
  costMetrics?: CostPerAcceptedDeliveryMetricsResult;
  retroProposals?: RetroProposalView[];
  queues?: StatusQueueView[];
  queueRegimes?: StatusQueueRegimeView[];
  generatedAt: string;
  reconciliation?: ReconciliationStateView | null;
}

export interface WorkGraphView {
  nodes: {
    ref: string;
    title: string | null;
    aliases: string[];
    done: boolean;
    eligible: boolean;
    inProgress: boolean;
    blockedBy: string[];
    unblocks: number;
  }[];
  criticalPath: string[];
}
