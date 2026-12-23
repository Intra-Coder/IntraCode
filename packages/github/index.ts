// Public interface of @software-factory/github.
// Implementation lives in ./lib and is private to this package.

export {
  parseGitHubProjectConfig,
  validateGitHubProjectConfig,
  type GitHubConfigValidation,
} from "./lib/config";

export {
  computeTriggerIdentity,
  FACTORY_COMMENT_MARKER,
} from "./lib/identity";

export {
  computeResponseTriggerIdentity,
  parseBlockedComment,
  renderBlockedComment,
} from "./lib/blocked";

export { createGitHubHttpAdapter } from "./lib/http";

export {
  pollGitHub,
} from "./lib/poll";

export {
  publishDecomposition,
  renderDecompositionComment,
  renderSliceIssue,
  type DecompositionPublishInput,
  type DecompositionPublishResult,
  type DecompositionPublishSlice,
} from "./lib/decomposition";

export {
  renderDraftPullRequest,
  type DraftPullRequestRenderInput,
  type RenderedDraftPullRequest,
} from "./lib/draft-pr";

export {
  parseReviewComment,
  renderReviewComment,
  type ReviewCommentCheck,
  type ReviewCommentEvidence,
  type ReviewCommentFinding,
  type ReviewCommentIdentity,
  type ReviewCommentRenderInput,
} from "./lib/review-comment";

export type {
  AcceptedTriggerInput,
  DecompositionPublishMode,
  GitHubAdapter,
  GitHubAuthorPermission,
  GitHubClientAdapter,
  GitHubCreatedIssue,
  GitHubEventType,
  GitHubIntake,
  GitHubIssue,
  GitHubIssueComment,
  GitHubIssueCreateInput,
  GitHubIssueHistory,
  GitHubPollProject,
  GitHubProjectConfig,
  GitHubPublisher,
  GitHubPullRequest,
  PullRequestFeedback,
  PullRequestFile,
  PullRequestRef,
  GitHubPullRequestAdapter,
  GitHubPullRequestCreateInput,
  GitHubPullRequestLookupInput,
  GitHubPullRequestUpdateInput,
  HumanResponseAcceptance,
  HumanResponseInput,
  IgnoredTriggerInput,
  PollOutcome,
  PollResult,
  TriggerAcceptance,
} from "./lib/contracts";

export { parseIssueBlockers } from "./lib/blockers";
