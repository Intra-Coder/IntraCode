import {
  CI_METRICS,
  type CiMetric,
  type CiSample,
  ciSamplesProblem,
  evaluateCiExperiment,
  parseCiSamples,
} from "@software-factory/core";
import {
  type GitHubClientAdapter,
  parseGitHubProjectConfig,
} from "@software-factory/github";
import { type FactoryStore, StoreError } from "@software-factory/store";
import type { ControlEffect, SpecContext } from "./spec-operations";

/** Executions read from GitHub for each side of a comparison. */
export const CI_SAMPLE_LIMIT = 20;

type Input = Record<string, unknown>;

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

/** Measurements of a pipeline, from GitHub Actions. */
export async function githubSamples(input: {
  store: FactoryStore;
  github?: GitHubClientAdapter;
  projectId: string;
  workflow: string;
  branch?: string;
}): Promise<CiSample[]> {
  const project = await input.store.getProject(input.projectId);
  const config = project && parseGitHubProjectConfig(project.github);
  if (!project || !config || !input.github?.readWorkflowSamples)
    throw refuse("the project has no GitHub repository to read from");
  return input.github.readWorkflowSamples({
    repository: config.repository,
    workflow: input.workflow,
    branch: input.branch ?? project.baseBranch,
    limit: CI_SAMPLE_LIMIT,
  });
}

async function samplesOf(
  store: FactoryStore,
  projectId: string,
  pipeline: string,
  input: Input,
  github: GitHubClientAdapter | undefined,
): Promise<CiSample[]> {
  if (input.samples === undefined)
    return githubSamples({
      store,
      github,
      projectId,
      workflow: pipeline,
      branch: input.ref === undefined ? undefined : String(input.ref),
    });
  const parsed = parseCiSamples(
    (input.samples as { entries?: unknown }).entries,
  );
  if (!parsed.ok) throw refuse(parsed.error);
  return parsed.samples;
}

export const CI_EFFECTS = {
  "open-ci-experiment": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { actorId, github }: SpecContext,
  ): Promise<ControlEffect> => {
    const metric = String(input.metric) as CiMetric;
    if (!CI_METRICS.includes(metric))
      throw refuse(`metric must be one of ${CI_METRICS.join(", ")}`);
    const pipeline = String(input.pipeline);
    const baseline = await samplesOf(store, projectId, pipeline, input, github);
    const problem = ciSamplesProblem(baseline, metric);
    if (problem) throw refuse(problem);
    const experiment = await store.openCiExperiment({
      projectId,
      pipeline,
      metric,
      hypothesis: String(input.hypothesis),
      baseline,
      openedBy: actorId,
    });
    return {
      choice: "ci-experiment-opened",
      result: { experimentId: experiment.id, samples: baseline.length },
    };
  },
  "close-ci-experiment": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { actorId, github, createTrigger }: SpecContext,
  ): Promise<ControlEffect> => {
    const experiment = await store.getOpenCiExperiment({
      projectId,
      id: String(input.experimentId),
    });
    const commit = String(input.commit).toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(commit))
      throw refuse("commit must be the full SHA of the change under test");
    const candidate = await samplesOf(
      store,
      projectId,
      experiment.pipeline,
      input,
      github,
    );
    const problem = ciSamplesProblem(candidate, experiment.metric);
    if (problem) throw refuse(problem);
    const known = new Set(experiment.baseline.map(({ id }) => id));
    if (candidate.some(({ id }) => known.has(id)))
      throw refuse("the comparison includes executions of the baseline");
    const verdict = evaluateCiExperiment({
      metric: experiment.metric,
      baseline: experiment.baseline,
      candidate,
    });
    let revertRunId: string | null = null;
    if (verdict.verdict === "rejected") {
      const created = await createTrigger({
        projectId,
        actor: actorId,
        task: "implement",
        ticketRef: `ci-experiment:${experiment.id}`,
        identity: `ci-revert:${experiment.id}`,
        prompt: `Desfaça a mudança do commit ${commit} na pipeline ${experiment.pipeline}, e somente ela. O experimento foi recusado:\n${verdict.reasons.map((reason) => `- ${reason}`).join("\n")}`,
      });
      const { runId, error } = created.body;
      if (typeof runId !== "string")
        throw refuse(String(error ?? "the Run that reverts was refused"));
      revertRunId = runId;
    }
    await store.closeCiExperiment({
      id: experiment.id,
      candidate,
      commit,
      verdict,
      revertRunId,
    });
    return {
      choice: `ci-experiment-${verdict.verdict}`,
      ...(revertRunId ? { runId: revertRunId } : {}),
      result: {
        experimentId: experiment.id,
        verdict: verdict.verdict,
        change: verdict.change,
        reasons: verdict.reasons,
        revertRunId,
      },
    };
  },
};
