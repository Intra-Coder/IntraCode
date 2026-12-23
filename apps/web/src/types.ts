/** The parts of the Orchestrator's answers that the panel reads. */

export interface Acceptance {
  state: string | null;
  stateLabel: string | null;
  allowed: boolean;
  reasons: string[];
  missingKinds: string[];
  requiredAction: string | null;
  states: { state: string; label: string; achieved: boolean }[];
}

export interface Publication {
  branch: string | null;
  commitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
}

export interface Proof {
  id: string;
  kind: string;
  validity: "current" | "stale";
  staleReason: string | null;
  evaluatedCommit: string;
}

export interface Run {
  id: string;
  /** The first line of what a person asked for. */
  title: string;
  projectId: string;
  task: string;
  ticketRef: string;
  prompt: string;
  status: string;
  priority: number;
  assignedRunner: string | null;
  error: string | null;
  selection: {
    decision?: {
      telemetry?: {
        applied: boolean;
        reason: string;
        minimumDeliveries: number;
        evidence: {
          spec: string;
          deliveries: number;
          accepted: number;
          costPerAcceptedUsd: number | null;
        }[];
      } | null;
    };
  } | null;
  dispatch?: { runnerId?: string; model?: string } | null;
  sliceId: string | null;
  missionId: string | null;
  previousRunId: string | null;
  createdAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  acceptance?: Acceptance | null;
  proofs?: Proof[];
  publication?: Publication | null;
}

export interface Runner {
  id: string;
  name: string;
  kind: string;
  profile: string;
  host: string;
  stage: string;
  stageReasons: string[];
  lastSeen: string | null;
  capabilities: { tasks: string[] };
  health: { status: string } | null;
  metrics: Record<string, number | null> | null;
  effectiveMaxConcurrentRuns: number;
}

export interface Project {
  id: string;
  name: string;
  repoPath?: string;
  gitRemote?: string;
  baseBranch: string;
  policy: Record<string, unknown> & {
    autonomy?: number;
    allowedModels?: string[];
    maxAttemptCostUsd?: number;
    maxAttempts?: number;
    qa?: { required?: boolean };
    browse?: {
      origins?: string[];
      serve?: { command: string; url: string } | null;
    };
  };
  github: { repository?: string } | null;
}

export interface Status {
  runners: Runner[];
  projects: Project[];
  runsByStatus: Record<string, number>;
  recentRuns: Run[];
  recentTriggers: Trigger[];
  queueRegimes: {
    projectId: string;
    regime: string;
    implementationPaused: boolean;
    reviewQueueLength: number;
    threshold: number;
    reason: string;
  }[];
  capacityReservations: { runId: string; runnerId: string; state: string }[];
  /** What Retro and Ratchet may spend, apart from the project's own work. */
  maintenance?: {
    limits: {
      projectId: string;
      allowed: boolean;
      reason: string | null;
      budget: { limitUsd: number | null; reservedUsd: number };
      capacity: { maxConcurrentRuns: number | null; activeRuns: number };
    }[];
  };
  flowMetrics?: {
    summary: {
      timeToIntegrationMs: number | null;
      timeToIntegrationSamples: number;
      firstReviewApprovalRate: number | null;
      firstReviewApproved: number;
      firstReviewReviewed: number;
      runsPerAcceptedDelivery: number | null;
    };
  } | null;
  reliabilityMetrics?: {
    summary: {
      runs: number;
      functionalRegressions: number;
      infrastructureIncidents: number;
    };
  } | null;
}

export interface Trigger {
  id: string;
  projectId: string;
  task: string;
  eventType: string;
  labelOrCommand: string;
  author: string;
  status: string;
  runId: string | null;
  createdAt: string;
}

export interface Mission {
  id: string;
  projectId: string;
  name: string;
  createdAt: string;
}

export interface Decision {
  id: string;
  kind: string;
  source: string;
  projectId: string;
  runId: string | null;
  operationId: string | null;
  title: string;
  /** The name of the work it belongs to. */
  workTitle: string | null;
  reason: string | null;
  actions: string[];
  createdAt: string | null;
}

export interface DecisionsCenter {
  counts: Record<string, number>;
  pendingDecisions: Decision[];
  reviews: {
    id: string;
    reviewRunId: string;
    sourceRunId: string;
    verdict: string | null;
    status: string;
    findings: Finding[];
  }[];
  retroProposals: {
    id: string;
    projectId: string;
    title?: string;
    status: string;
    createdAt: string;
  }[];
}

export interface Finding {
  severity: string;
  file: string;
  line: number | null;
  description: string;
}

export interface OperationDefinition {
  kind: string;
  label: string;
  input: {
    required: string[];
    optional: string[];
    structured?: string[];
    choices?: Record<string, string[]>;
  };
  requiresConfirmation: boolean;
  irreversible: boolean;
  intendedEffect: string;
  alwaysBlockedReason?: string;
}

export interface Catalog {
  operations: Record<string, OperationDefinition>;
  tasks: { task: string; profile: string | null }[];
  profiles: { id: string; role: string; description: string }[];
}

export interface WorkGraph {
  nodes: {
    ref: string;
    title: string | null;
    done: boolean;
    eligible: boolean;
    inProgress: boolean;
    blockedBy: string[];
    unblocks: number;
    aliases: string[];
    paths: string[];
  }[];
  edges: { blocked: string; blocker: string }[];
  criticalPath: string[];
}

export interface SpecTurn {
  version: number;
  message: string;
  actor: string;
  runId: string | null;
  runStatus: string | null;
  reply: string | null;
  document: {
    goal: string;
    decisions: string[];
    criteria: string[];
    outOfScope: string[];
    questions: string[];
  } | null;
  createdAt: string;
}

export interface Spec {
  id: string;
  projectId: string;
  title: string;
  approvedVersion: number | null;
  approvedBy: string | null;
  currentVersion: number | null;
  issue: { repository: string; number: number } | null;
  missionId: string | null;
  createdAt: string;
  turns: SpecTurn[];
  /** Slices of the current version; only in the detail. */
  slices?: {
    id: string;
    key: string;
    title: string;
    dependencies: string[];
    readinessCriteria: string[];
    githubIssueNumber: number | null;
  }[];
}

export type CostBasis = "actual" | "estimated" | "allocated" | "unknown";

interface Tokens {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface CostSummary {
  runs: number;
  attempts: number;
  acceptedDeliveries: number;
  actualUsd: number;
  estimatedUsd: number;
  allocatedUsd: number;
  expenseUsd: number;
  equivalentApiUsd: number;
  marginalUsd: number;
  unknownAttempts: number;
  costPerAcceptedDeliveryUsd: number | null;
  tokens: Tokens;
}

export interface CostReport {
  summary: CostSummary;
  groups: ({ key: string } & CostSummary)[];
  attempts: {
    runId: string;
    attempt: number;
    task: string;
    model: string;
    runnerId: string;
    basis: CostBasis;
    expenseUsd: number | null;
    tokens: Tokens;
    reportedAt: string;
  }[];
}

/** Something an agent decided because it could not wait for a person. */
export interface Choice {
  id: string;
  runId: string;
  projectId: string;
  question: string;
  chosen: string;
  why: string;
  alternatives: string[];
  /** What the agent said; nobody checked it. */
  undoable: boolean;
  at: string;
  /** `replaced` when a later correction decided the same question again. */
  state: "pending" | "kept" | "changed" | "replaced";
  answer: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  changeEffect: "rework" | "new-run";
  resultRunId: string | null;
}

export interface DispatcherCommand {
  id: string;
  kind: string;
  label: string;
  detail: string | null;
  state: "running" | "waiting" | "done" | "refused" | "discarded";
  reason: string | null;
  runId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

export interface DispatcherTurn {
  id: string;
  projectId: string;
  message: string;
  actor: string;
  at: string;
  runId: string | null;
  status: "thinking" | "answered" | "failed";
  reply: string | null;
  error: string | null;
  sources: { label: string; path: string }[];
  commands: DispatcherCommand[];
}

export interface Dispatcher {
  available: boolean;
  unavailable: string | null;
  turns: DispatcherTurn[];
}

export interface SecretGrant {
  id: string;
  secretId: string;
  task: string | null;
  runId: string | null;
  actions: string[];
  expiresAt: string;
  revokedAt: string | null;
  reason: string;
}

export interface Secret {
  id: string;
  projectId: string;
  environment: string;
  name: string;
  kind: string;
  integration: string | null;
  origins: string[];
  version: number;
  expiresAt: string | null;
  expiresInDays: number | null;
  state: "active" | "expiring" | "expired";
  note?: string | null;
  registeredBy: string;
  registeredAt: string;
  replacedAt: string | null;
  grants: SecretGrant[];
}

export interface Integration {
  id: string;
  name: string;
  purpose: string;
  /** Where the service answers, by environment. Without it, anywhere. */
  origins?: Record<string, string>;
  secret: { kind: string };
  actions: {
    name: string;
    label: string;
    effect: "read" | "write" | "destructive";
    costs?: boolean;
    exposes?: boolean;
  }[];
}

export interface Vault {
  key: { keyId: string; publicKey: string } | null;
  unavailable: string | null;
  integrations: Integration[];
  secrets: Secret[];
}
