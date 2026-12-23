const RUN_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMMIT_RE = /^[a-f0-9]{40}$/;

/** `.` and `..` are refused: a URL would resolve them to another API path. */
export const REPOSITORY_NAME_PATTERN =
  /^(?!\.{1,2}\/)[A-Za-z0-9_.-]+\/(?!\.{1,2}$)[A-Za-z0-9_.-]+$/;
export const RUN_BRANCH_PREFIX = "factory/run/";

export const PUBLICATION_STATUSES = [
  "prepared",
  "pushed",
  "published",
  "failed",
] as const;

export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];

export const PUBLICATION_TRANSITIONS: Record<
  PublicationStatus,
  readonly PublicationStatus[]
> = {
  prepared: ["prepared", "pushed", "failed"],
  pushed: ["pushed", "published", "failed"],
  published: ["published"],
  failed: ["prepared", "failed"],
};

export function canTransitionPublication(
  from: PublicationStatus,
  to: PublicationStatus,
): boolean {
  return PUBLICATION_TRANSITIONS[from]?.includes(to) ?? false;
}

export const PUBLICATION_REFUSAL_REASONS = [
  "invalid-run-id",
  "invalid-branch-owner",
  "invalid-base-branch",
  "invalid-branch",
  "base-branch",
  "main-branch",
  "promotion",
  "shared-branch",
  "invalid-base-sha",
  "invalid-commit-sha",
  "unchanged-commit",
] as const;

export type PublicationRefusalReason =
  (typeof PUBLICATION_REFUSAL_REASONS)[number];

export interface PublicationPolicyInput {
  runId: string;
  branchOwnerRunId?: string;
  baseBranch: string;
  branch?: string;
  baseSha?: string;
  commitSha?: string;
  policy?: Record<string, unknown>;
}

export interface PublicationPolicyDecision {
  allowed: boolean;
  branch: string;
  baseBranch: string;
  reasons: PublicationRefusalReason[];
  error: string | null;
  forcePushAllowed: boolean;
}

function normalizedRunId(runId: string): string | null {
  const value = runId.trim().toLowerCase();
  return RUN_ID_RE.test(value) ? value : null;
}

function normalizeBranch(value: string): string {
  return value.trim().replace(/^refs\/heads\//, "");
}

function validBranchName(branch: string): boolean {
  if (!branch || branch.length > 200) return false;
  if (branch === "." || branch === "..") return false;
  if (branch.startsWith("/") || branch.endsWith("/")) return false;
  if (branch.startsWith(".") || branch.endsWith(".")) return false;
  if (branch.endsWith(".lock")) return false;
  if (branch.includes("..") || branch.includes("//")) return false;
  if (branch.includes("@{")) return false;
  if (/[\s~^:?*[\\\x00-\x1f\x7f]/.test(branch)) return false;
  if (branch.split("/").some((segment) => segment === "" || segment.startsWith(".") || segment.endsWith(".lock")))
    return false;
  return true;
}

export function runPublicationBranch(runId: string): string {
  const normalized = normalizedRunId(runId);
  if (!normalized) throw new Error("invalid run id");
  return `${RUN_BRANCH_PREFIX}${normalized}`;
}

export function isRunOwnedBranch(branch: string, runId: string): boolean {
  const normalized = normalizedRunId(runId);
  if (!normalized) return false;
  return normalizeBranch(branch) === `${RUN_BRANCH_PREFIX}${normalized}`;
}

export function evaluatePublicationPolicy(
  input: PublicationPolicyInput,
): PublicationPolicyDecision {
  const reasons = new Set<PublicationRefusalReason>();
  const normalizedRun = normalizedRunId(input.runId);
  if (!normalizedRun) reasons.add("invalid-run-id");
  const branchOwner = normalizedRunId(
    input.branchOwnerRunId ?? input.runId,
  );
  if (!branchOwner) reasons.add("invalid-branch-owner");
  const baseBranch = normalizeBranch(input.baseBranch);
  if (!validBranchName(baseBranch)) reasons.add("invalid-base-branch");

  const expectedBranch = branchOwner
    ? `${RUN_BRANCH_PREFIX}${branchOwner}`
    : "";
  const branch =
    input.branch === undefined
      ? expectedBranch
      : normalizeBranch(input.branch);
  if (!validBranchName(branch)) reasons.add("invalid-branch");

  if (baseBranch === "main" || branch === "main") reasons.add("main-branch");
  if (baseBranch === "dev" && branch === "main") reasons.add("promotion");
  if (branch.length > 0 && branch === baseBranch) reasons.add("base-branch");
  if (!expectedBranch || branch !== expectedBranch) reasons.add("shared-branch");

  if (input.baseSha !== undefined && !COMMIT_RE.test(input.baseSha))
    reasons.add("invalid-base-sha");
  if (input.commitSha !== undefined && !COMMIT_RE.test(input.commitSha))
    reasons.add("invalid-commit-sha");
  if (
    input.baseSha !== undefined &&
    input.commitSha !== undefined &&
    COMMIT_RE.test(input.baseSha) &&
    COMMIT_RE.test(input.commitSha) &&
    input.baseSha === input.commitSha
  )
    reasons.add("unchanged-commit");

  const ordered = PUBLICATION_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
  const allowed = ordered.length === 0;
  const forcePushAllowed =
    allowed &&
    input.policy?.allowForcePush === true &&
    Boolean(expectedBranch) &&
    branch === expectedBranch;
  return {
    allowed,
    branch,
    baseBranch,
    reasons: ordered,
    error: allowed ? null : `publication refused: ${ordered.join(", ")}`,
    forcePushAllowed,
  };
}
