import type {
  CiSample,
  TaskKind,
  TicketClassification,
} from "@software-factory/core";

export type GitHubEventType = "label" | "command" | "response";

export interface GitHubIssueComment {
  id: string;
  author: string;
  body: string;
  createdAt: string;
}

export interface GitHubIssue {
  id: string;
  number: number;
  title: string;
  body: string;
  state: "open" | "closed";
  author: string;
  labels: string[];
  createdAt: string;
  comments?: GitHubIssueComment[];
}

/** What happened to an Issue that its current state does not tell. */
export interface GitHubIssueHistory {
  /** The latest change of the body and of the title. */
  changes: Array<{ at: string; author: string | null }>;
  /** When each label was last applied. */
  labeledAt: Record<string, string>;
}

export type GitHubAuthorPermission = "admin" | "write" | "read" | "none";

export interface GitHubAdapter {
  listIssues(repository: string): Promise<GitHubIssue[]>;
  /**
   * Effective permission of a login on the repository, or null when GitHub
   * cannot confirm it. Without this method no author can be confirmed.
   */
  getAuthorPermission?(input: {
    repository: string;
    login: string;
  }): Promise<GitHubAuthorPermission | null>;
  /**
   * History by Issue id. An Issue that GitHub cannot confirm is left out, and
   * its commands and labels are refused.
   */
  readIssueHistories?(
    issueIds: readonly string[],
  ): Promise<Map<string, GitHubIssueHistory>>;
  /** Whether GitHub reports the Issue as closed because it was completed. */
  isIssueCompleted?(input: {
    repository: string;
    number: number;
  }): Promise<boolean>;
}

export type DecompositionPublishMode = "none" | "comment" | "sub-issues";

export interface GitHubIssueCreateInput {
  repository: string;
  title: string;
  body: string;
}

export interface GitHubCreatedIssue {
  id: number;
  number: number;
}

export interface GitHubPublisher {
  createIssue(input: GitHubIssueCreateInput): Promise<GitHubCreatedIssue>;
  linkSubIssue(input: {
    repository: string;
    parentNumber: number;
    subIssueId: number;
  }): Promise<void>;
  createComment(input: {
    repository: string;
    issueNumber: number;
    body: string;
  }): Promise<{ id: string }>;
}

export interface GitHubPullRequest {
  number: number;
  url: string;
  state: string;
  draft: boolean;
  headBranch: string;
  baseBranch: string;
}

export interface GitHubPullRequestCreateInput {
  repository: string;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: true;
}

export interface GitHubPullRequestUpdateInput {
  repository: string;
  number: number;
  title: string;
  body: string;
}

export interface GitHubPullRequestLookupInput {
  repository: string;
  head: string;
  base?: string;
}

export interface GitHubPullRequestAdapter {
  findPullRequestByHead(
    input: GitHubPullRequestLookupInput,
  ): Promise<GitHubPullRequest | null>;
  createPullRequest(
    input: GitHubPullRequestCreateInput,
  ): Promise<GitHubPullRequest>;
  updatePullRequest(
    input: GitHubPullRequestUpdateInput,
  ): Promise<GitHubPullRequest>;
}

export interface GitHubClientAdapter
  extends GitHubAdapter,
    GitHubPublisher,
    GitHubPullRequestAdapter {
  listIssueComments?(input: {
    repository: string;
    issueNumber: number;
  }): Promise<GitHubIssueComment[]>;
  listPullRequestFeedback?(
    pull: PullRequestRef,
  ): Promise<PullRequestFeedback[]>;
  listPullRequestFiles?(pull: PullRequestRef): Promise<PullRequestFile[]>;
  /** The latest finished executions of a workflow on one branch. */
  readWorkflowSamples?(input: {
    repository: string;
    workflow: string;
    branch: string;
    limit: number;
  }): Promise<CiSample[]>;
}

export interface PullRequestRef {
  repository: string;
  number: number;
}

/** A review comment on a PR. Its text is untrusted. */
export interface PullRequestFeedback {
  id: number;
  author: string;
  file: string | null;
  line: number | null;
  body: string;
  url: string;
}

export interface PullRequestFile {
  path: string;
  additions: number;
  deletions: number;
  /** Absent for binary and very large files. */
  patch: string | null;
}

export interface GitHubProjectConfig {
  repository: string;
  allowedLabels: string[];
  allowedCommands: string[];
  /**
   * Logins whose commands and human responses are accepted. When empty, the
   * author needs write permission on the repository.
   */
  authorizedAuthors: string[];
  taskMapping: Record<string, TaskKind>;
  publishDecomposition: DecompositionPublishMode;
}

export interface GitHubPollProject {
  id: string;
  github: unknown;
}

export interface AcceptedTriggerInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  task: TaskKind;
  author: string;
  identity: string;
  stateDigest: string;
  /** When the command or label was given. Each one starts a single Run. */
  actedAt: string;
  run: {
    id?: string;
    ticketRef: string;
    prompt: string;
    priority: number;
    requirements: { diskMb: number; memoryMb: number; cpuCores: number };
    modelTier: "economy" | "standard" | "premium";
    classification?: TicketClassification;
  };
}

export interface IgnoredTriggerInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  author: string;
  identity: string;
  reason: string;
}

export interface TriggerAcceptance {
  status: "accepted" | "deduplicated";
  triggerId: string;
  runId: string | null;
}

export interface HumanResponseInput {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  issueAuthor: string;
  previousRunId: string;
  response: string;
  author: string;
  identity: string;
  stateDigest: string;
}

export type HumanResponseAcceptance =
  | TriggerAcceptance
  | { status: "ignored"; reason: string };

export interface GitHubIntake {
  acceptTrigger(input: AcceptedTriggerInput): Promise<TriggerAcceptance>;
  recordIgnored(input: IgnoredTriggerInput): Promise<void>;
  acceptResponse(input: HumanResponseInput): Promise<HumanResponseAcceptance>;
  /** Learns the open Issues of a repository before any Trigger is accepted. */
  observeIssues?(input: {
    projectId: string;
    repository: string;
    issues: readonly GitHubIssue[];
  }): Promise<void>;
}

export interface PollOutcome {
  projectId: string;
  repository: string;
  issueNumber: number;
  issueId: string;
  eventType: GitHubEventType;
  labelOrCommand: string;
  author: string;
  identity: string;
  task: TaskKind | null;
  outcome: "accepted" | "deduplicated" | "ignored";
  reason?: string;
  triggerId?: string;
  runId?: string | null;
}

export interface PollResult {
  accepted: number;
  deduplicated: number;
  ignored: number;
  outcomes: PollOutcome[];
}
