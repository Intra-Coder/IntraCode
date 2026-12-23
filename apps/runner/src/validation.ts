import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  createIntegrationValidationArtifact,
  isGitCommitSha,
  isPlainObject,
  parseIntegrationValidationArtifact,
  redactSensitiveText,
  summarizeIntegrationValidation,
  validateIntegrationValidationArtifact,
  type IntegrationValidationArtifact,
  type IntegrationValidationExpectedBinding,
  type IntegrationValidationSummary,
} from "@software-factory/core";
import { GIT_MAX_BUFFER } from "./git";
import { ensureCommitAvailable } from "./review";

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const byteLength = (value: string) => Buffer.byteLength(value, "utf8");

const BASE_REF_RE = /^[^\s\x00-\x1f\x7f]+$/;
const RUN_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface ValidationBinding {
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger: string;
}

export function parseValidationBinding(raw: unknown): ValidationBinding {
  if (!isPlainObject(raw)) throw new Error("invalid validation binding");
  const validationRunId =
    typeof raw.validationRunId === "string" ? raw.validationRunId.trim() : "";
  const sourceRunId =
    typeof raw.sourceRunId === "string" ? raw.sourceRunId.trim() : "";
  if (!RUN_ID_PATTERN.test(validationRunId))
    throw new Error("invalid validation binding: validationRunId");
  if (!RUN_ID_PATTERN.test(sourceRunId))
    throw new Error("invalid validation binding: sourceRunId");
  const branchOwnerRunId =
    typeof raw.branchOwnerRunId === "string"
      ? raw.branchOwnerRunId.trim()
      : "";
  if (!RUN_ID_PATTERN.test(branchOwnerRunId))
    throw new Error("invalid validation binding: branchOwnerRunId");
  const reviewRunRaw =
    typeof raw.reviewRunId === "string" ? raw.reviewRunId.trim() : "";
  if (reviewRunRaw && !RUN_ID_PATTERN.test(reviewRunRaw))
    throw new Error("invalid validation binding: reviewRunId");
  const baseRef = typeof raw.baseRef === "string" ? raw.baseRef.trim() : "";
  if (!baseRef || baseRef.length > 512 || !BASE_REF_RE.test(baseRef))
    throw new Error("invalid validation binding: baseRef");
  const baseCommit =
    typeof raw.baseCommit === "string" ? raw.baseCommit.trim() : "";
  const evaluatedCommit =
    typeof raw.evaluatedCommit === "string"
      ? raw.evaluatedCommit.trim()
      : "";
  if (!isGitCommitSha(baseCommit) || !isGitCommitSha(evaluatedCommit))
    throw new Error("invalid validation binding: commits");
  const sourceBaseRefRaw =
    typeof raw.sourceBaseRef === "string" ? raw.sourceBaseRef.trim() : "";
  if (
    sourceBaseRefRaw &&
    (sourceBaseRefRaw.length > 512 || !BASE_REF_RE.test(sourceBaseRefRaw))
  )
    throw new Error("invalid validation binding: sourceBaseRef");
  const sourceBaseCommitRaw =
    typeof raw.sourceBaseCommit === "string"
      ? raw.sourceBaseCommit.trim()
      : "";
  if (sourceBaseCommitRaw && !isGitCommitSha(sourceBaseCommitRaw))
    throw new Error("invalid validation binding: sourceBaseCommit");
  const trigger =
    typeof raw.trigger === "string" && raw.trigger.trim()
      ? raw.trigger.trim()
      : "approved-candidate";
  return {
    validationRunId,
    sourceRunId,
    reviewRunId: reviewRunRaw || null,
    branchOwnerRunId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    sourceBaseRef: sourceBaseRefRaw || null,
    sourceBaseCommit: sourceBaseCommitRaw || null,
    trigger,
  };
}

export function ensureValidationCommitsAvailable(input: {
  repoPath: string;
  gitRemote: string;
  baseBranch: string;
  binding: ValidationBinding;
}): void {
  ensureCommitAvailable({
    repoPath: input.repoPath,
    gitRemote: input.gitRemote,
    commitSha: input.binding.baseCommit,
    branches: [input.baseBranch],
  });
  ensureCommitAvailable({
    repoPath: input.repoPath,
    gitRemote: input.gitRemote,
    commitSha: input.binding.evaluatedCommit,
    branches: [
      `factory/run/${input.binding.branchOwnerRunId}`,
      ...(input.binding.branchOwnerRunId === input.binding.sourceRunId
        ? []
        : [`factory/run/${input.binding.sourceRunId}`]),
    ],
  });
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function gitStatus(cwd: string, args: string[]) {
  return spawnSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: GIT_MAX_BUFFER,
  });
}

function restoreWorktree(worktreePath: string): void {
  gitStatus(worktreePath, ["merge", "--abort"]);
  git(worktreePath, ["reset", "--hard", "HEAD"]);
  git(worktreePath, ["clean", "-fd"]);
}

function hasCommit(worktreePath: string, commit: string): boolean {
  return (
    gitStatus(worktreePath, [
      "cat-file",
      "-e",
      `${commit}^{commit}`,
    ]).status === 0
  );
}

export interface FinalizedIntegrationValidation {
  artifact: IntegrationValidationArtifact;
  summary: IntegrationValidationSummary;
  artifactContent: string;
  reportContent: string;
  summaryContent: string;
  summaryPayload?: Record<string, unknown>;
}

export interface ValidationContentFacts {
  binding: ValidationBinding;
  verdict: "valid" | "conflict";
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
}

/**
 * Validates the composition between the approved commit and the current base
 * inside the Run's isolated worktree. The worktree starts at the exact base
 * commit, an in-worktree merge attempt detects conflicts without committing,
 * and the worktree is restored clean before returning the checksummed evidence.
 */
export function finalizeIntegrationValidationArtifact(input: {
  runId: string;
  binding: ValidationBinding;
  worktreePath: string;
  reportContent?: string;
  summaryContent?: string;
  buildContent?: (
    facts: ValidationContentFacts,
  ) => { reportContent: string; summary: Record<string, unknown> };
  knownSecrets: readonly (string | null | undefined)[];
}): FinalizedIntegrationValidation {
  const head = git(input.worktreePath, ["rev-parse", "HEAD"]).trim();
  if (head !== input.binding.baseCommit)
    throw new Error("validation worktree base mismatch");
  const before = git(input.worktreePath, [
    "status",
    "--porcelain",
    "--untracked-files=all",
  ]).trim();
  if (before.length > 0)
    throw new Error("validation worktree is not clean");
  if (!hasCommit(input.worktreePath, input.binding.evaluatedCommit))
    throw new Error("validation evaluated commit unavailable");

  const ancestor = gitStatus(input.worktreePath, [
    "merge-base",
    "--is-ancestor",
    input.binding.evaluatedCommit,
    input.binding.baseCommit,
  ]);
  if (ancestor.status !== 0 && ancestor.status !== 1)
    throw new Error("validation merge-base failed");

  let verdict: "valid" | "conflict" = "valid";
  let conflictFiles: string[] = [];
  let composedTree: string | null = null;
  const alreadyIntegrated = ancestor.status === 0;
  if (alreadyIntegrated) {
    composedTree = git(input.worktreePath, [
      "rev-parse",
      "HEAD^{tree}",
    ]).trim();
  } else {
    const merge = gitStatus(input.worktreePath, [
      "-c",
      "user.name=IntraCode",
      "-c",
      "user.email=factory@software-factory.invalid",
      "merge",
      "--no-commit",
      "--no-ff",
      "--no-edit",
      input.binding.evaluatedCommit,
    ]);
    try {
      if (merge.status === 0) {
        composedTree = git(input.worktreePath, ["write-tree"]).trim();
      } else if (merge.status === 1) {
        const unmerged = git(input.worktreePath, [
          "diff",
          "--name-only",
          "--diff-filter=U",
        ]);
        conflictFiles = [
          ...new Set(
            unmerged
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter((line) => line.length > 0),
          ),
        ].sort((left, right) => left.localeCompare(right));
        if (conflictFiles.length === 0)
          throw new Error(
            `validation merge failed without conflict files: ${(merge.stderr ?? "").trim()}`,
          );
        verdict = "conflict";
        composedTree = null;
      } else {
        throw new Error(
          `validation merge failed: ${(merge.stderr ?? "").trim() || String(merge.status)}`,
        );
      }
    } finally {
      restoreWorktree(input.worktreePath);
    }
  }
  if (git(input.worktreePath, ["rev-parse", "HEAD"]).trim() !== head)
    throw new Error("validation worktree HEAD changed");
  if (
    git(input.worktreePath, [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]).trim().length > 0
  )
    throw new Error("validation worktree is not clean after composition check");

  let reportRaw = input.reportContent;
  let summaryRaw = input.summaryContent;
  let summaryPayload: Record<string, unknown> | undefined;
  if (input.buildContent) {
    const generated = input.buildContent({
      binding: input.binding,
      verdict,
      conflictFiles: [...conflictFiles],
      composedTree,
      alreadyIntegrated,
    });
    reportRaw = generated.reportContent;
    summaryPayload = generated.summary;
    summaryRaw = `${JSON.stringify(generated.summary, null, 2)}\n`;
  }
  if (typeof reportRaw !== "string" || typeof summaryRaw !== "string")
    throw new Error("validation content missing");
  const reportContent = redactSensitiveText(reportRaw, input.knownSecrets);
  const summaryContent = redactSensitiveText(summaryRaw, input.knownSecrets);
  const evidence = [
    {
      kind: "report",
      checksum: sha256(reportContent),
      bytes: byteLength(reportContent),
    },
    {
      kind: "run-summary",
      checksum: sha256(summaryContent),
      bytes: byteLength(summaryContent),
    },
  ];
  const artifact = createIntegrationValidationArtifact({
    validationRunId: input.runId,
    sourceRunId: input.binding.sourceRunId,
    reviewRunId: input.binding.reviewRunId,
    baseRef: input.binding.baseRef,
    baseCommit: input.binding.baseCommit,
    evaluatedCommit: input.binding.evaluatedCommit,
    sourceBaseRef: input.binding.sourceBaseRef,
    sourceBaseCommit: input.binding.sourceBaseCommit,
    verdict,
    conflictFiles,
    composedTree,
    alreadyIntegrated,
    evidence,
  });
  const expectedBinding: IntegrationValidationExpectedBinding = {
    validationRunId: input.runId,
    sourceRunId: input.binding.sourceRunId,
    reviewRunId: input.binding.reviewRunId,
    baseRef: input.binding.baseRef,
    baseCommit: input.binding.baseCommit,
    evaluatedCommit: input.binding.evaluatedCommit,
    sourceBaseRef: input.binding.sourceBaseRef,
    sourceBaseCommit: input.binding.sourceBaseCommit,
  };
  const validated = validateIntegrationValidationArtifact(artifact, {
    expectedBinding,
    persistedEvidence: {
      report: sha256(reportContent),
      "run-summary": sha256(summaryContent),
    },
  });
  if (!validated.ok) throw new Error(validated.error);
  const artifactContent = `${JSON.stringify(artifact, null, 2)}\n`;
  const parsed = parseIntegrationValidationArtifact(artifactContent);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    artifact,
    summary: summarizeIntegrationValidation(artifact),
    artifactContent,
    reportContent,
    summaryContent,
    ...(summaryPayload ? { summaryPayload } : {}),
  };
}

export function validateStagedValidation(input: {
  content: string;
  runId: string;
  artifactChecksums: Record<string, string>;
}): {
  artifact: IntegrationValidationArtifact;
  summary: IntegrationValidationSummary;
  artifactContent: string;
} {
  const parsed = parseIntegrationValidationArtifact(input.content);
  if (!parsed.ok) throw new Error(parsed.error);
  const { validation, summary } = parsed;
  if (validation.validationRunId !== input.runId)
    throw new Error("validation run mismatch");
  for (const required of ["report", "run-summary"] as const) {
    const evidence = validation.evidence.find(
      (entry) => entry.kind === required,
    );
    const expected = input.artifactChecksums[required];
    if (!evidence || !expected || evidence.checksum !== expected)
      throw new Error(`validation ${required} evidence mismatch`);
  }
  return {
    artifact: validation,
    summary,
    artifactContent: input.content,
  };
}
