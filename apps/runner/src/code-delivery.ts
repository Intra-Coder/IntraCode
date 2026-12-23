import { createHash } from "node:crypto";
import {
  codeDeliveryDiffChecksum,
  createCodeDeliveryContract,
  parseCodeDeliveryArtifact,
  redactSensitiveText,
  summarizeCodeDelivery,
  type CodeDeliveryContract,
  type CodeDeliveryEvidence,
  type CodeDeliverySummary,
  type TaskKind,
  verificationCommandsFromPolicy,
  type VerificationCommand,
} from "@software-factory/core";

import { runGit } from "./git";
import { runDeterministicChecks } from "./verification";

export { verificationCommandsFromPolicy, type VerificationCommand };

const sha256 = (value: string | Buffer) =>
  createHash("sha256").update(value).digest("hex");

const byteLength = (value: string) => Buffer.byteLength(value, "utf8");

export function commitApprovedChanges(input: {
  worktreePath: string;
  baseCommit: string;
  startCommit?: string;
  runId: string;
  task: TaskKind;
}): { commitSha: string; diff: string } {
  const startCommit = input.startCommit ?? input.baseCommit;
  const statusBefore = runGit(
    ["status", "--porcelain", "--untracked-files=all"],
    input.worktreePath,
  ).trim();
  let head = runGit(["rev-parse", "HEAD"], input.worktreePath).trim();
  if (statusBefore.length > 0) {
    runGit(["add", "-A"], input.worktreePath);
    const staged = runGit(["status", "--porcelain"], input.worktreePath).trim();
    if (staged.length === 0 && head === startCommit)
      throw new Error("no approved code changes");
    if (staged.length > 0) {
      runGit(
        [
          "-c",
          "user.name=IntraCode",
          "-c",
          "user.email=factory@software-factory.invalid",
          "commit",
          "-q",
          "-m",
          `factory: ${input.task} ${input.runId}`,
        ],
        input.worktreePath,
      );
      head = runGit(["rev-parse", "HEAD"], input.worktreePath).trim();
    }
  }
  if (!/^[a-f0-9]{40}$/.test(head) || head === startCommit)
    throw new Error("no approved code changes");
  const statusAfter = runGit(
    ["status", "--porcelain", "--untracked-files=all"],
    input.worktreePath,
  ).trim();
  if (statusAfter.length > 0)
    throw new Error("worktree still has uncommitted changes after commit");
  const changeDiff = runGit(
    ["diff", "--no-color", "--no-ext-diff", `${startCommit}..${head}`],
    input.worktreePath,
  );
  if (!changeDiff.trim()) throw new Error("no approved code changes");
  const diff = runGit(
    ["diff", "--no-color", "--no-ext-diff", `${input.baseCommit}..${head}`],
    input.worktreePath,
  );
  if (!diff.trim()) throw new Error("no approved code changes");
  return { commitSha: head, diff };
}

export interface FinalizedCodeDelivery {
  contract: CodeDeliveryContract;
  summary: CodeDeliverySummary;
  artifactContent: string;
}

export async function finalizeCodeDeliveryArtifact(input: {
  runId: string;
  task: TaskKind;
  worktreePath: string;
  baseCommit: string;
  commitSha: string;
  diff: string;
  policy: Record<string, unknown>;
  reportContent: string;
  summaryContent: string;
  knownSecrets: readonly (string | null | undefined)[];
  timeoutMs?: number;
  onProgress?: () => void;
  progressIntervalMs?: number;
  abortSignal?: AbortSignal;
  sandbox?: Parameters<typeof runDeterministicChecks>[0]["sandbox"];
  variables?: Record<string, string>;
}): Promise<FinalizedCodeDelivery> {
  const commands = verificationCommandsFromPolicy(
    input.policy,
    input.baseCommit,
    input.commitSha,
  );
  const checks = await runDeterministicChecks({
    worktreePath: input.worktreePath,
    commands,
    timeoutMs: input.timeoutMs,
    knownSecrets: input.knownSecrets,
    onProgress: input.onProgress,
    progressIntervalMs: input.progressIntervalMs,
    abortSignal: input.abortSignal,
    sandbox: input.sandbox,
    variables: input.variables,
  });
  const failed = checks.filter((check) => check.status !== "passed");
  if (failed.length > 0)
    throw new Error(
      `deterministic checks failed: ${failed.map((check) => check.name).join(", ")}`,
    );
  const postCheckStatus = runGit(
    ["status", "--porcelain", "--untracked-files=all"],
    input.worktreePath,
  ).trim();
  if (postCheckStatus.length > 0)
    throw new Error("deterministic checks modified the worktree");

  const diff = redactSensitiveText(input.diff, input.knownSecrets);
  const report = redactSensitiveText(input.reportContent, input.knownSecrets);
  const summary = redactSensitiveText(input.summaryContent, input.knownSecrets);
  if (!diff.trim()) throw new Error("no approved code changes");
  const evidence: CodeDeliveryEvidence[] = [
    {
      kind: "diff",
      checksum: codeDeliveryDiffChecksum(diff),
      bytes: byteLength(diff),
    },
    { kind: "report", checksum: sha256(report), bytes: byteLength(report) },
    {
      kind: "run-summary",
      checksum: sha256(summary),
      bytes: byteLength(summary),
    },
  ];
  const contract = createCodeDeliveryContract({
    runId: input.runId,
    task: input.task,
    baseSha: input.baseCommit,
    commitSha: input.commitSha,
    diff,
    checks,
    evidence,
  });
  const artifactContent = `${JSON.stringify(contract, null, 2)}\n`;
  const parsed = parseCodeDeliveryArtifact(artifactContent);
  if (!parsed.ok) throw new Error(parsed.error);
  return {
    contract,
    summary: summarizeCodeDelivery(contract),
    artifactContent,
  };
}

export function validateStagedCodeDelivery(input: {
  content: string;
  runId: string;
  task: TaskKind;
  baseCommit: string;
  commitSha: string | null;
  artifactChecksums: Record<string, string>;
}): FinalizedCodeDelivery {
  const parsed = parseCodeDeliveryArtifact(input.content);
  if (!parsed.ok) throw new Error(parsed.error);
  const { contract, summary } = parsed;
  if (contract.runId !== input.runId)
    throw new Error("code delivery run mismatch");
  if (contract.task !== input.task)
    throw new Error("code delivery task mismatch");
  if (contract.baseSha !== input.baseCommit)
    throw new Error("code delivery base mismatch");
  if (input.commitSha !== null && contract.commitSha !== input.commitSha)
    throw new Error("code delivery commit mismatch");
  for (const required of ["report", "run-summary"] as const) {
    const evidence = contract.evidence.find((entry) => entry.kind === required);
    const expected = input.artifactChecksums[required];
    if (!evidence || !expected || evidence.checksum !== expected)
      throw new Error(`code delivery ${required} evidence mismatch`);
  }
  return { contract, summary, artifactContent: input.content };
}
