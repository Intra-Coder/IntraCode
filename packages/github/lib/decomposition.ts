import type { DecompositionSlice } from "@software-factory/core";
import type {
  DecompositionPublishMode,
  GitHubCreatedIssue,
  GitHubPublisher,
} from "./contracts";

export interface DecompositionPublishSlice extends DecompositionSlice {
  githubIssueNumber?: number | null;
  githubIssueId?: string | null;
  githubLinkedAt?: string | null;
}

export interface DecompositionPublishInput {
  mode: DecompositionPublishMode;
  publisher: GitHubPublisher;
  repository: string;
  issueNumber: number;
  runId: string;
  slices: DecompositionPublishSlice[];
  onIssueCreated?: (
    sliceKey: string,
    issue: GitHubCreatedIssue,
  ) => Promise<void>;
  onSubIssueLinked?: (sliceKey: string) => Promise<void>;
}

export interface DecompositionPublishResult {
  mode: DecompositionPublishMode;
  status: "skipped" | "published";
  commentId?: string;
  subIssues?: Array<{ key: string; issueNumber: number; issueId: string }>;
}

function quote(text: string): string {
  return text
    .split(/\r?\n/)
    .map((line) => `> ${line}`.trimEnd())
    .join("\n");
}

export function renderDecompositionComment(input: {
  repository: string;
  issueNumber: number;
  runId: string;
  slices: DecompositionSlice[];
}): string {
  const lines = [
    `<!-- software-factory:decomposition run=${input.runId} -->`,
    "## Recortes propostos",
    "",
    `- Issue de origem: ${input.repository}#${input.issueNumber}`,
    `- Run de decomposição: ${input.runId}`,
    "",
  ];
  for (const slice of input.slices) {
    lines.push(
      `### ${slice.key} — ${slice.title}`,
      "",
      quote(slice.description),
      "",
    );
    lines.push(
      `- Dependências: ${
        slice.dependencies.length ? slice.dependencies.join(", ") : "nenhuma"
      }`,
    );
    lines.push("- Critérios de prontidão:");
    for (const criterion of slice.readinessCriteria)
      lines.push(`  - [ ] ${criterion}`);
    lines.push("");
  }
  return `${lines.join("\n").trimEnd()}\n`;
}

export function renderSliceIssue(input: {
  repository: string;
  parentNumber: number;
  runId: string;
  slice: DecompositionSlice;
  slices: DecompositionSlice[];
}): { title: string; body: string } {
  const byKey = new Map(input.slices.map((slice) => [slice.key, slice]));
  const lines = [
    `<!-- software-factory:slice run=${input.runId} key=${input.slice.key} -->`,
    `Part of ${input.repository}#${input.parentNumber}`,
    `Run de decomposição: ${input.runId}`,
    "",
    quote(input.slice.description),
    "",
    "## Dependências",
  ];
  if (input.slice.dependencies.length === 0) lines.push("- Nenhuma.");
  for (const dependency of input.slice.dependencies) {
    const title = byKey.get(dependency)?.title;
    lines.push(
      title ? `- ${dependency}: ${title}` : `- ${dependency}`,
    );
  }
  lines.push("", "## Critérios de prontidão");
  for (const criterion of input.slice.readinessCriteria)
    lines.push(`- [ ] ${criterion}`);
  return {
    title: `[${input.slice.key}] ${input.slice.title}`,
    body: `${lines.join("\n")}\n`,
  };
}

export async function publishDecomposition(
  input: DecompositionPublishInput,
): Promise<DecompositionPublishResult> {
  if (input.mode === "none")
    return { mode: input.mode, status: "skipped" };

  if (input.mode === "comment") {
    const comment = await input.publisher.createComment({
      repository: input.repository,
      issueNumber: input.issueNumber,
      body: renderDecompositionComment({
        repository: input.repository,
        issueNumber: input.issueNumber,
        runId: input.runId,
        slices: input.slices,
      }),
    });
    return {
      mode: input.mode,
      status: "published",
      commentId: comment.id,
    };
  }

  const subIssues: Array<{
    key: string;
    issueNumber: number;
    issueId: string;
  }> = [];
  for (const slice of input.slices) {
    let issueNumber = slice.githubIssueNumber ?? null;
    let issueId = slice.githubIssueId ?? null;
    if (issueNumber === null || issueId === null) {
      const created = await input.publisher.createIssue({
        repository: input.repository,
        ...renderSliceIssue({
          repository: input.repository,
          parentNumber: input.issueNumber,
          runId: input.runId,
          slice,
          slices: input.slices,
        }),
      });
      issueNumber = created.number;
      issueId = String(created.id);
      await input.onIssueCreated?.(slice.key, created);
    }
    if (!slice.githubLinkedAt) {
      const numericId = Number(issueId);
      if (!Number.isSafeInteger(numericId))
        throw new Error(`slice ${slice.key} has invalid GitHub issue id`);
      await input.publisher.linkSubIssue({
        repository: input.repository,
        parentNumber: input.issueNumber,
        subIssueId: numericId,
      });
      await input.onSubIssueLinked?.(slice.key);
    }
    subIssues.push({ key: slice.key, issueNumber, issueId });
  }
  return { mode: input.mode, status: "published", subIssues };
}
