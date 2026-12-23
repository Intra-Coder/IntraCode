import {
  buildSpecPrompt,
  type OperationSurface,
  renderSpecIssue,
  type SpecDocument,
} from "@software-factory/core";
import {
  type GitHubClientAdapter,
  parseGitHubProjectConfig,
  publishDecomposition,
} from "@software-factory/github";
import {
  type FactoryStore,
  type SpecRecord,
  StoreError,
} from "@software-factory/store";
import type { OperationExecutionResult } from "./operation-shared";

export interface ControlEffect {
  /** Stored as the operation's effective choice. */
  choice: string;
  result: Record<string, unknown>;
  runId?: string;
}

export interface SpecContext {
  policy: Record<string, unknown>;
  actorId: string;
  surface: OperationSurface;
  /** Whether the actor was verified by a credential. */
  authenticated: boolean;
  github?: GitHubClientAdapter;
  /** Runs `create-trigger` with its own policy, admission and audit. */
  createTrigger(
    body: Record<string, unknown>,
  ): Promise<OperationExecutionResult>;
}

type Input = Record<string, unknown>;

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

async function specOf(store: FactoryStore, projectId: string, id: unknown) {
  const spec = await store.getSpec(id);
  if (!spec || spec.projectId !== projectId)
    throw new StoreError("spec-not-found", "spec not found in this project");
  return spec;
}

/** The person fixes the version they read, so a newer answer never slips in. */
async function approve(
  store: FactoryStore,
  projectId: string,
  input: Input,
  actor: string,
) {
  const version = Number(input.version);
  if (!Number.isInteger(version) || version < 1)
    throw refuse("version must be a positive integer");
  const spec = await store.approveSpec({
    specId: String(input.specId),
    projectId,
    version,
    actor,
  });
  const turn = spec.turns.find((entry) => entry.version === version)!;
  return {
    spec,
    version,
    document: turn.document as SpecDocument,
    planRunId: turn.runId!,
  };
}

const target = ({ runnerId, model }: Input) => ({
  ...(runnerId ? { runnerId } : {}),
  ...(model ? { model } : {}),
});

async function lastAnswerOf(store: FactoryStore, spec: SpecRecord) {
  const turn = spec.turns.find(
    ({ version }) => version === spec.currentVersion,
  );
  if (!turn?.document || !turn.runId) return null;
  const slices = await store.listSlices({ runId: turn.runId });
  return {
    reply: turn.reply,
    current: {
      version: turn.version,
      document: turn.document,
      slices: slices.map((slice) => ({
        key: slice.key,
        title: slice.title,
        description: slice.description,
        dependencies: slice.dependencies,
        readinessCriteria: slice.readinessCriteria,
        paths: slice.paths,
      })),
    },
  };
}

// One Orchestrator owns the database, so a local guard is enough to keep two
// clicks from creating the same Issue twice.
const publishing = new Set<string>();

async function publishSpec(
  store: FactoryStore,
  projectId: string,
  input: Input,
  { github, actorId }: SpecContext,
): Promise<ControlEffect> {
  const project = await store.getProject(projectId);
  const repository = parseGitHubProjectConfig(project?.github)?.repository;
  if (!github || !repository)
    throw refuse("the project has no GitHub repository configured");
  const specId = String(input.specId);
  if (publishing.has(specId))
    throw new StoreError("spec-conflict", "this spec is being published");
  publishing.add(specId);
  try {
    const { spec, version, document, planRunId } = await approve(
      store,
      projectId,
      input,
      actorId,
    );
    let { issue } = spec;
    if (!issue) {
      const created = await github.createIssue({
        repository,
        title: spec.title,
        body: renderSpecIssue({ specId, version, document }),
      });
      issue = { repository, number: created.number };
      await store.setSpecIssue({ specId, ...issue });
    }
    const slices = await store.listSlices({ runId: planRunId });
    const idOf = (key: string) => slices.find((slice) => slice.key === key)!.id;
    const published = await publishDecomposition({
      mode: "sub-issues",
      publisher: github,
      repository: issue.repository,
      issueNumber: issue.number,
      runId: planRunId,
      slices,
      onIssueCreated: (key, created) =>
        store.setSliceGitHubIssue(idOf(key), {
          number: created.number,
          id: String(created.id),
        }),
      onSubIssueLinked: (key) => store.markSliceLinked(idOf(key)),
    });
    return {
      choice: "spec-published",
      result: { specId, version, issue, slices: published.subIssues ?? [] },
    };
  } finally {
    publishing.delete(specId);
  }
}

export const SPEC_EFFECTS = {
  "discuss-spec": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { actorId, createTrigger }: SpecContext,
  ): Promise<ControlEffect> => {
    const message = String(input.message);
    const existing = input.specId
      ? await specOf(store, projectId, input.specId)
      : null;
    const title =
      existing?.title ??
      (typeof input.title === "string" && input.title.trim()
        ? input.title.trim()
        : message.split("\n")[0]!
      ).slice(0, 120);
    const answer = existing ? await lastAnswerOf(store, existing) : null;
    const specId =
      existing?.id ?? (await store.createSpec({ projectId, title }));
    const version = await store.addSpecTurn({
      specId,
      projectId,
      message,
      actor: actorId,
    });
    const created = await createTrigger({
      projectId,
      actor: actorId,
      task: "decompose",
      ticketRef: `spec:${specId}`,
      identity: `spec:${specId}:${version}`,
      prompt: buildSpecPrompt({
        title,
        current: answer?.current ?? null,
        lastReply: answer?.reply ?? null,
        message,
      }),
      ...target(input),
    });
    const runId = created.body.runId;
    if (typeof runId !== "string")
      throw refuse(
        String(created.body.error ?? "the planning Run was refused"),
      );
    await store.setSpecTurnRun({ specId, version, runId });
    return {
      choice: "spec-discussed",
      runId,
      result: { specId, version, runId },
    };
  },
  "publish-spec": publishSpec,
  "dispatch-spec": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { actorId, createTrigger }: SpecContext,
  ): Promise<ControlEffect> => {
    const { spec, version, document, planRunId } = await approve(
      store,
      projectId,
      input,
      actorId,
    );
    let { missionId } = spec;
    if (!missionId) {
      // The Mission groups the Runs, their budget and their cost.
      missionId = (
        await store.createMission({
          projectId,
          name: spec.title,
          scope: { specId: spec.id, version },
        })
      ).id;
      await store.setSpecMission({ specId: spec.id, missionId });
    }
    const runs = [];
    for (const slice of await store.listSlices({ runId: planRunId })) {
      const created = await createTrigger({
        projectId,
        actor: actorId,
        task: "implement",
        ticketRef:
          slice.repository && slice.githubIssueNumber
            ? `${slice.repository}#${slice.githubIssueNumber}`
            : `spec:${spec.id}/${slice.key}`,
        // Dispatching again only fills in what a refusal left out.
        identity: `spec:${spec.id}:${version}:${slice.key}`,
        prompt: `${slice.title}\n\nParte da Spec "${spec.title}": ${document.goal}${
          document.decisions.length > 0
            ? `\nDecisões:\n${document.decisions.map((entry) => `- ${entry}`).join("\n")}`
            : ""
        }`,
        sliceId: slice.id,
        missionId,
        ...target(input),
      });
      const { runId, error } = created.body;
      runs.push({
        slice: slice.key,
        runId: typeof runId === "string" ? runId : null,
        ...(error ? { error: String(error) } : {}),
      });
    }
    if (runs.every(({ runId }) => runId === null))
      throw refuse(
        `no slice was accepted: ${runs.map(({ slice, error }) => `${slice}: ${error}`).join("; ")}`,
      );
    return {
      choice: "spec-dispatched",
      result: { specId: spec.id, version, missionId, runs },
    };
  },
};
