import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  createReviewArtifact,
  isGitCommitSha,
  isPlainObject,
  parseReviewArtifact,
  redactReviewDecision,
  redactSensitiveText,
  summarizeReview,
  validateReviewArtifact,
  validateReviewDecision,
  verificationCommandsFromPolicy,
  type ReviewArtifact,
  type ReviewCheck,
  type ReviewDecision,
  type ReviewEvidence,
  type ReviewExpectedBinding,
  type ReviewIdentity,
  type ReviewSummary,
} from "@software-factory/core";
import { runGit as git } from "./git";
import { runDeterministicChecks } from "./verification";

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

const byteLength = (value: string) => Buffer.byteLength(value, "utf8");

export function extractReviewOutputObject(text: string): unknown {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1], text.trim()];
  for (const candidate of candidates) {
    if (!candidate) continue;
    try {
      return JSON.parse(candidate) as unknown;
    } catch {
      continue;
    }
  }
  throw new Error("invalid review decision: missing");
}

export function parseReviewOutput(text: string): ReviewDecision {
  const parsed = validateReviewDecision(extractReviewOutputObject(text));
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.decision;
}

const SHA256_PATTERN = /^[a-f0-9]{64}$/;
const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ReviewBinding {
  sourceRunId: string;
  branchOwnerRunId?: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  sourceContextChecksum: string;
  sourceDeliveryChecksum: string;
}

export function parseReviewBinding(raw: unknown): ReviewBinding {
  if (!isPlainObject(raw)) throw new Error("invalid review binding");
  const fields = [
    "sourceRunId",
    "baseRef",
    "baseCommit",
    "evaluatedCommit",
    "diffChecksum",
    "sourceContextChecksum",
    "sourceDeliveryChecksum",
  ] as const;
  for (const field of fields) {
    if (typeof raw[field] !== "string" || !raw[field].trim())
      throw new Error(`invalid review binding: ${field}`);
  }
  const branchOwnerRaw =
    typeof raw.branchOwnerRunId === "string"
      ? raw.branchOwnerRunId.trim()
      : "";
  if (branchOwnerRaw && !RUN_ID_PATTERN.test(branchOwnerRaw))
    throw new Error("invalid review binding: branchOwnerRunId");
  const sourceRunId = (raw.sourceRunId as string).trim();
  if (
    !isGitCommitSha(raw.baseCommit as string) ||
    !isGitCommitSha(raw.evaluatedCommit as string) ||
    !SHA256_PATTERN.test(raw.diffChecksum as string) ||
    !SHA256_PATTERN.test(raw.sourceContextChecksum as string) ||
    !SHA256_PATTERN.test(raw.sourceDeliveryChecksum as string)
  )
    throw new Error("invalid review binding: identifiers");
  return {
    sourceRunId,
    branchOwnerRunId: branchOwnerRaw || sourceRunId,
    baseRef: (raw.baseRef as string).trim(),
    baseCommit: (raw.baseCommit as string).trim(),
    evaluatedCommit: (raw.evaluatedCommit as string).trim(),
    diffChecksum: (raw.diffChecksum as string).trim(),
    sourceContextChecksum: (raw.sourceContextChecksum as string).trim(),
    sourceDeliveryChecksum: (raw.sourceDeliveryChecksum as string).trim(),
  };
}

export function ensureCommitAvailable(input: {
  repoPath: string;
  gitRemote: string;
  commitSha: string;
  branches: readonly string[];
}): void {
  const hasCommit = () =>
    spawnSync(
      "git",
      [
        "-C",
        input.repoPath,
        "cat-file",
        "-e",
        `${input.commitSha}^{commit}`,
      ],
      { stdio: "ignore" },
    ).status === 0;
  if (hasCommit()) return;
  const remote =
    typeof input.gitRemote === "string" ? input.gitRemote.trim() : "";
  if (remote && remote !== "local") {
    for (const branch of input.branches) {
      spawnSync(
        "git",
        [
          "-C",
          input.repoPath,
          "fetch",
          "--quiet",
          remote,
          `refs/heads/${branch}`,
        ],
        { stdio: "ignore" },
      );
      if (hasCommit()) return;
    }
  }
  if (!hasCommit()) throw new Error("review commit unavailable");
}

export function ensureReviewCommitAvailable(input: {
  repoPath: string;
  gitRemote: string;
  binding: ReviewBinding;
}): void {
  const branchOwner =
    input.binding.branchOwnerRunId ?? input.binding.sourceRunId;
  const branches = [
    `factory/run/${branchOwner}`,
    ...(branchOwner === input.binding.sourceRunId
      ? []
      : [`factory/run/${input.binding.sourceRunId}`]),
  ];
  ensureCommitAvailable({
    repoPath: input.repoPath,
    gitRemote: input.gitRemote,
    commitSha: input.binding.evaluatedCommit,
    branches,
  });
}

export interface FinalizedReview {
  artifact: ReviewArtifact;
  summary: ReviewSummary;
  artifactContent: string;
}

export async function finalizeReviewArtifact(input: {
  runId: string;
  reviewer: ReviewIdentity;
  binding: ReviewBinding;
  worktreePath: string;
  policy: Record<string, unknown>;
  decision: ReviewDecision;
  reportContent: string;
  summaryContent: string;
  knownSecrets: readonly (string | null | undefined)[];
  variables?: Record<string, string>;
  timeoutMs?: number;
  onProgress?: () => void;
  progressIntervalMs?: number;
  abortSignal?: AbortSignal;
}): Promise<FinalizedReview> {
  const head = git(["rev-parse", "HEAD"], input.worktreePath).trim();
  if (head !== input.binding.evaluatedCommit)
    throw new Error("review worktree commit mismatch");
  const before = git(
    ["status", "--porcelain", "--untracked-files=all"],
    input.worktreePath,
  ).trim();
  if (before.length > 0)
    throw new Error("review worktree is not clean");
  const rawDiff = git(
    [
      "diff",
      "--no-color",
      "--no-ext-diff",
      `${input.binding.baseCommit}..${input.binding.evaluatedCommit}`,
    ],
    input.worktreePath,
  );
  const diff = redactSensitiveText(rawDiff, input.knownSecrets);
  const report = redactSensitiveText(
    input.reportContent,
    input.knownSecrets,
  );
  const summaryContent = redactSensitiveText(
    input.summaryContent,
    input.knownSecrets,
  );
  const commands = verificationCommandsFromPolicy(
    input.policy,
    input.binding.baseCommit,
    input.binding.evaluatedCommit,
  );
  const checks: ReviewCheck[] = await runDeterministicChecks({
    worktreePath: input.worktreePath,
    commands,
    timeoutMs: input.timeoutMs,
    knownSecrets: input.knownSecrets,
    onProgress: input.onProgress,
    progressIntervalMs: input.progressIntervalMs,
    abortSignal: input.abortSignal,
    variables: input.variables,
  });
  const after = git(
    ["status", "--porcelain", "--untracked-files=all"],
    input.worktreePath,
  ).trim();
  if (after.length > 0)
    throw new Error("deterministic checks modified the worktree");
  if (git(["rev-parse", "HEAD"], input.worktreePath).trim() !== head)
    throw new Error("deterministic checks changed HEAD");
  const decision = validateReviewDecision(input.decision);
  if (!decision.ok) throw new Error(decision.error);
  const redactedDecision = redactReviewDecision(
    decision.decision,
    input.knownSecrets,
  );
  const evidence: ReviewEvidence[] = [
    {
      kind: "diff",
      checksum: sha256(diff),
      bytes: byteLength(diff),
    },
    { kind: "report", checksum: sha256(report), bytes: byteLength(report) },
    {
      kind: "run-summary",
      checksum: sha256(summaryContent),
      bytes: byteLength(summaryContent),
    },
    {
      kind: "source-context",
      checksum: input.binding.sourceContextChecksum,
      bytes: 0,
    },
    {
      kind: "source-delivery",
      checksum: input.binding.sourceDeliveryChecksum,
      bytes: 0,
    },
  ];
  const expectedBinding: ReviewExpectedBinding = {
    sourceRunId: input.binding.sourceRunId,
    baseRef: input.binding.baseRef,
    baseCommit: input.binding.baseCommit,
    evaluatedCommit: input.binding.evaluatedCommit,
    diffChecksum: input.binding.diffChecksum,
  };
  const artifact = createReviewArtifact({
    sourceRunId: input.binding.sourceRunId,
    baseRef: input.binding.baseRef,
    baseCommit: input.binding.baseCommit,
    evaluatedCommit: input.binding.evaluatedCommit,
    diff,
    checks,
    evidence,
    reviewer: { ...input.reviewer, runId: input.runId },
    verdict: redactedDecision.verdict,
    findings: redactedDecision.findings,
  });
  const validated = validateReviewArtifact(artifact, {
    expectedBinding,
    requiredChecks: commands.map((entry) => ({
      name: redactSensitiveText(entry.name, input.knownSecrets),
      command: redactSensitiveText(entry.command, input.knownSecrets),
    })),
  });
  if (!validated.ok) throw new Error(validated.error);
  const artifactContent = `${JSON.stringify(artifact, null, 2)}\n`;
  const parsed = parseReviewArtifact(artifactContent);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    artifact,
    summary: summarizeReview(artifact),
    artifactContent,
  };
}

export function validateStagedReview(input: {
  content: string;
  runId: string;
  artifactChecksums: Record<string, string>;
}): { artifact: ReviewArtifact; summary: ReviewSummary; artifactContent: string } {
  const parsed = parseReviewArtifact(input.content);
  if (!parsed.ok) throw new Error(parsed.error);
  const { review, summary } = parsed;
  if (review.reviewer.runId !== input.runId)
    throw new Error("review run mismatch");
  for (const required of ["report", "run-summary"] as const) {
    const evidence = review.evidence.find((entry) => entry.kind === required);
    const expected = input.artifactChecksums[required];
    if (!evidence || !expected || evidence.checksum !== expected)
      throw new Error(`review ${required} evidence mismatch`);
  }
  return {
    artifact: review,
    summary,
    artifactContent: input.content,
  };
}
