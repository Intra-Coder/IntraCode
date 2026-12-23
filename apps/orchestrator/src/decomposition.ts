import {
  type GitHubClientAdapter,
  parseGitHubProjectConfig,
  publishDecomposition,
} from "@software-factory/github";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { sanitizeError } from "./http";

export async function decompositionForRun(store: FactoryStore, run: RunRecord) {
  const artifacts = await store.listArtifacts(run.id);
  const artifactRecord = artifacts.find(
    (artifact) => artifact.kind === "decomposition",
  );
  if (!artifactRecord) return null;
  const recovered = await store.recover(run.id, "decomposition");
  if (!recovered) return null;
  const slices = await store.listSlices({ runId: run.id });
  const publication = await store.getDecompositionPublication(run.id);
  return {
    runId: run.id,
    issue:
      run.issueNumber !== null
        ? {
            repository: run.issueRepository,
            number: run.issueNumber,
            id: run.issueId,
            author: run.issueAuthor,
          }
        : null,
    artifact: {
      kind: artifactRecord.kind,
      path: artifactRecord.path,
      checksum: recovered.checksum as string,
      content: recovered.content as string,
      createdAt: artifactRecord.createdAt,
    },
    slices,
    publication,
  };
}

export async function publishDecompositionRun(
  store: FactoryStore,
  githubAdapter: GitHubClientAdapter,
  token: string | undefined,
  run: RunRecord,
): Promise<void> {
  if (run.task !== "decompose" || run.status !== "succeeded") return;
  if (!run.issueRepository || run.issueNumber === null) return;
  const project = await store.getProject(run.projectId);
  if (!project) return;
  const config = parseGitHubProjectConfig(project.github);
  const mode = config?.publishDecomposition ?? "none";
  if (mode === "none") return;
  const slices = await store.listSlices({ runId: run.id });
  if (slices.length === 0) return;
  const existing = await store.getDecompositionPublication(run.id);
  if (existing?.status === "published" && existing.mode === mode) return;
  const repository = run.issueRepository;
  const issueNumber = run.issueNumber;
  const sliceKeys = slices.map((slice) => slice.key);
  try {
    if (mode === "comment") {
      const result = await publishDecomposition({
        mode,
        publisher: githubAdapter,
        repository,
        issueNumber,
        runId: run.id,
        slices,
      });
      await store.saveDecompositionPublication({
        runId: run.id,
        projectId: run.projectId,
        repository,
        issueNumber,
        mode,
        status: "published",
        externalId: result.commentId ?? null,
      });
      await store.addEvent(run.id, "decomposition.published", {
        runId: run.id,
        mode,
        repository,
        issueNumber,
        sliceKeys,
        commentId: result.commentId ?? null,
      });
      return;
    }
    const result = await publishDecomposition({
      mode,
      publisher: githubAdapter,
      repository,
      issueNumber,
      runId: run.id,
      slices,
      onIssueCreated: async (sliceKey, issue) => {
        const slice = slices.find((candidate) => candidate.key === sliceKey);
        if (!slice) throw new Error("slice missing during publication");
        await store.setSliceGitHubIssue(slice.id, {
          number: issue.number,
          id: String(issue.id),
        });
      },
      onSubIssueLinked: async (sliceKey) => {
        const slice = slices.find((candidate) => candidate.key === sliceKey);
        if (slice) await store.markSliceLinked(slice.id);
      },
    });
    await store.saveDecompositionPublication({
      runId: run.id,
      projectId: run.projectId,
      repository,
      issueNumber,
      mode,
      status: "published",
      externalId:
        result.subIssues
          ?.map((slice) => `${slice.key}:#${slice.issueNumber}`)
          .join(",") || null,
    });
    await store.addEvent(run.id, "decomposition.published", {
      runId: run.id,
      mode,
      repository,
      issueNumber,
      sliceKeys,
      subIssues: result.subIssues ?? [],
    });
  } catch (error) {
    const message = sanitizeError(error, token);
    await store.saveDecompositionPublication({
      runId: run.id,
      projectId: run.projectId,
      repository,
      issueNumber,
      mode,
      status: "failed",
      error: message,
    });
    await store.addEvent(run.id, "decomposition.publish_failed", {
      runId: run.id,
      mode,
      repository,
      issueNumber,
      sliceKeys,
      error: message,
    });
  }
}
