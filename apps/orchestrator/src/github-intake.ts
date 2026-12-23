import {
  buildTriggerOrigin,
  classifyTicket,
  isPlainObject,
  redactSensitiveText,
  TRIGGER_RECURSION_REASON,
} from "@software-factory/core";
import {
  type AcceptedTriggerInput,
  type GitHubClientAdapter,
  type GitHubIntake,
  type HumanResponseAcceptance,
  type HumanResponseInput,
  type IgnoredTriggerInput,
  parseGitHubProjectConfig,
  parseIssueBlockers,
  pollGitHub,
} from "@software-factory/github";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { sanitizeJsonValue } from "./blocked";
import { inspectBlockedRunContext } from "./context";
import type { DecisionObservationRuntime } from "./decision-observations";
import {
  buildBlockedPreconditionAudit,
  persistBlockedOperation,
  resolveKnownSecrets,
} from "./operation-shared";
import {
  prepareRunDecisionSelection,
  recordRunDecisionHistory,
} from "./run-authority";
import { lineageDecisionRunFacts, projectForRun } from "./run-views";
import {
  buildRejectionAudit,
  evaluateTriggerAdmission,
  loadTriggerDerivation,
  recordTriggerRejection,
} from "./trigger-lineage";

function sanitizeIntakeInput<T>(
  value: T,
  knownSecrets: readonly (string | null | undefined)[],
): T {
  return sanitizeJsonValue(value, knownSecrets) as T;
}

export async function evaluateDerivedRunTriggerRejection(input: {
  store: FactoryStore;
  env: Record<string, string | undefined>;
  run: RunRecord;
  relation: "response" | "retry";
  actorId: string;
  surface: string;
  repository?: string | null;
  extra?: Record<string, unknown>;
  knownSecrets?: readonly (string | null | undefined)[];
  operationInput?: Record<string, unknown>;
  recommendation?: unknown;
  confirmation?: unknown;
}): Promise<
  | {
      rejected: true;
      status: number;
      body: Record<string, unknown>;
    }
  | { rejected: false }
> {
  const knownSecrets = resolveKnownSecrets(input.env, input.knownSecrets);
  const project = await projectForRun(input.store, input.run);
  const derivation = await loadTriggerDerivation({
    store: input.store,
    projectId: input.run.projectId,
    sourceRunId: input.run.id,
    sourceTriggerId: input.run.triggerId,
  });
  if (!derivation.ok) return { rejected: false };
  const origin = buildTriggerOrigin({
    kind: "human-decision",
    source:
      input.relation === "response"
        ? "blocked-run-response"
        : "retry-blocked-run",
    actorId: input.actorId,
    surface: input.surface,
    sourceRunId: input.run.id,
    sourceTriggerId:
      derivation.derivation.sourceTrigger?.id ?? input.run.triggerId ?? null,
    repository:
      input.repository ??
      input.run.issueRepository ??
      project.gitRemote ??
      null,
    task: input.run.task,
    knownSecrets,
  });
  const admission = evaluateTriggerAdmission({
    project,
    task: input.run.task,
    origin,
    triggerId: null,
    derivation: derivation.derivation,
    knownSecrets,
  });
  if (admission.allowed) return { rejected: false };
  const reason = admission.reason ?? TRIGGER_RECURSION_REASON;
  const sourceTriggerId =
    derivation.derivation.sourceTrigger?.id ?? input.run.triggerId ?? null;
  const operationAudit = buildBlockedPreconditionAudit({
    kind:
      input.relation === "response"
        ? "respond-to-blocked"
        : "retry-blocked-run",
    actor: { id: input.actorId, surface: input.surface },
    input: { ...(input.operationInput ?? {}), runId: input.run.id },
    projectId: input.run.projectId,
    policy: isPlainObject(project.policy) ? project.policy : {},
    branch:
      input.run.projectSnapshot?.baseBranch || project.baseBranch || "dev",
    task: input.run.task,
    confirmation: input.confirmation,
    recommendation: input.recommendation,
    knownSecrets,
    reason,
    prohibition: {
      reason,
      details: {
        triggerRecursion: true,
        origin: admission.origin,
        lineage: admission.lineage,
        sourceRunId: input.run.id,
        sourceTriggerId,
        runId: null,
        runtimeCreated: false,
        relation: input.relation,
      },
    },
    result: {
      status: "blocked",
      decision: "blocked",
      reason,
      runId: null,
      runtimeCreated: false,
      previousRunId: input.run.id,
      sourceRunId: input.run.id,
      sourceTriggerId,
      origin: admission.origin,
      lineage: admission.lineage,
    },
  });
  const storedOperation = await persistBlockedOperation(
    input.store,
    operationAudit,
    { runId: input.run.id },
  );
  const payload = buildRejectionAudit({
    projectId: input.run.projectId,
    task: input.run.task,
    ticketRef: input.run.ticketRef,
    origin: admission.origin,
    lineage: admission.lineage,
    reason,
    relation: input.relation,
    sourceRunId: input.run.id,
    sourceTriggerId,
    actorId: input.actorId,
    surface: input.surface,
    repository:
      input.repository ??
      input.run.issueRepository ??
      project.gitRemote ??
      null,
    evaluation: admission,
    knownSecrets,
    extra: {
      eventType: input.relation === "response" ? "response" : "manual",
      labelOrCommand:
        input.relation === "response" ? "human-response" : "retry-blocked-run",
      operationId: storedOperation.id,
      ...(input.extra ?? {}),
    },
  });
  await recordTriggerRejection({
    store: input.store,
    sourceRunId: input.run.id,
    payload,
  });
  return {
    rejected: true,
    status: 409,
    body: {
      error: "recursive self-maintenance trigger rejected",
      reason,
      origin: admission.origin,
      lineage: admission.lineage,
      decision: "blocked",
      operation: storedOperation,
    },
  };
}

export function createGitHubIntake(
  store: FactoryStore,
  env: Record<string, string | undefined> = {},
  decisionObservationRuntime: DecisionObservationRuntime,
  extraKnownSecrets: readonly (string | null | undefined)[] = [],
): GitHubIntake {
  const knownSecrets = resolveKnownSecrets(env, extraKnownSecrets);
  return {
    acceptTrigger: async (input) => {
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(input.projectId)
          : null;
      const classification =
        input.run.classification ??
        classifyTicket({
          title: input.run.ticketRef,
          body: input.run.prompt,
        });
      const runId = crypto.randomUUID();
      const prepared = await prepareRunDecisionSelection({
        runtime: decisionObservationRuntime,
        project,
        run: {
          id: runId,
          ticketRef: input.run.ticketRef,
          prompt: input.run.prompt,
          task: input.task,
          status: "queued",
          priority: input.run.priority,
          modelTier: input.run.modelTier,
          requirements: input.run.requirements,
          labels: [],
          baseRef: project ? `refs/remotes/origin/${project.baseBranch}` : null,
          baseCommit: null,
        },
        classification,
        explicitModelTier: false,
      });
      const result = await store.acceptGitHubTrigger(
        sanitizeIntakeInput(
          {
            ...input,
            run: {
              ...input.run,
              id: runId,
              classification: prepared.classification,
              modelTier: prepared.modelTier,
            },
          },
          knownSecrets,
        ) as AcceptedTriggerInput,
      );
      if (result.status === "accepted" && result.runId === runId) {
        try {
          const run = await store.getRun(runId);
          if (run) {
            await recordRunDecisionHistory(
              decisionObservationRuntime,
              run,
              prepared.activeOutcome,
            );
          }
        } catch {
          // Decision history must never interrupt trigger intake.
        }
      }
      return result;
    },
    recordIgnored: (input) =>
      store.recordTriggerIgnored(
        sanitizeIntakeInput(input, knownSecrets) as IgnoredTriggerInput,
      ),
    acceptResponse: async (rawInput): Promise<HumanResponseAcceptance> => {
      const input = sanitizeIntakeInput(
        rawInput,
        knownSecrets,
      ) as HumanResponseInput;
      const ignore = async (
        reason: string,
      ): Promise<HumanResponseAcceptance> => {
        const safeReason = redactSensitiveText(reason, knownSecrets);
        await store.recordTriggerIgnored({
          projectId: input.projectId,
          repository: input.repository,
          issueNumber: input.issueNumber,
          issueId: input.issueId,
          issueAuthor: input.issueAuthor,
          eventType: "response",
          labelOrCommand: "human-response",
          author: input.author,
          identity: input.identity,
          reason: safeReason,
        });
        return { status: "ignored", reason: safeReason };
      };
      const previous = await store.getRun(input.previousRunId);
      if (!previous || previous.projectId !== input.projectId)
        return ignore("blocked run not found");
      if (previous.status !== "blocked") return ignore("run is not blocked");
      const recursion = await evaluateDerivedRunTriggerRejection({
        store,
        env,
        run: previous,
        relation: "response",
        actorId: input.author,
        surface: "github",
        repository: input.repository,
        knownSecrets,
        operationInput: {
          runId: previous.id,
          reason: "human-response",
        },
      });
      if (recursion.rejected) {
        return {
          status: "ignored",
          reason: String(recursion.body.reason ?? TRIGGER_RECURSION_REASON),
        };
      }
      const context = await inspectBlockedRunContext(store, previous, { env });
      if (!context.available)
        return ignore(
          `previous run context unavailable${context.reason ? `: ${context.reason}` : ""}`,
        );
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(previous.projectId)
          : null;
      const prompt = `${previous.prompt}\n\nHuman response:\n${input.response}`;
      const classification = classifyTicket({
        title: previous.ticketRef,
        body: prompt,
      });
      const runId = crypto.randomUUID();
      const prepared = await prepareRunDecisionSelection({
        runtime: decisionObservationRuntime,
        project,
        run: lineageDecisionRunFacts(
          previous,
          project,
          runId,
          prompt,
          classification,
        ),
        classification,
        explicitModelTier: false,
      });
      const acceptance = await store.acceptHumanResponse({
        projectId: input.projectId,
        previousRunId: input.previousRunId,
        response: input.response,
        author: input.author,
        identity: input.identity,
        stateDigest: input.stateDigest,
        repository: input.repository,
        issueNumber: input.issueNumber,
        issueId: input.issueId,
        issueAuthor: input.issueAuthor,
        runId,
        classification: prepared.classification,
        modelTier: prepared.modelTier,
        knownSecrets,
      });
      if (!acceptance) return ignore("run is not blocked");
      if (acceptance.status === "accepted" && acceptance.runId === runId) {
        try {
          const run = acceptance.run ?? (await store.getRun(runId));
          if (run) {
            await recordRunDecisionHistory(
              decisionObservationRuntime,
              run,
              prepared.activeOutcome,
            );
          }
        } catch {
          // Decision history must never interrupt trigger intake.
        }
      }
      if (acceptance.status === "rejected") {
        return { status: "ignored", reason: acceptance.reason };
      }
      return {
        status: acceptance.status,
        triggerId: acceptance.triggerId,
        runId: acceptance.runId,
      };
    },
  };
}

export async function pollGitHubProjects(
  store: FactoryStore,
  adapter: GitHubClientAdapter,
  intake: GitHubIntake,
  projectId?: string,
) {
  const all = projectId
    ? [await store.getProject(projectId)].filter(
        (project): project is NonNullable<typeof project> => project !== null,
      )
    : await store.listProjects();
  const configured = all.filter(
    (project) => parseGitHubProjectConfig(project.github) !== null,
  );
  const observeIssues: GitHubIntake["observeIssues"] = async (observed) => {
    const { projectId: id, repository, issues } = observed;
    const open = issues.filter((issue) => issue.state === "open");
    const openNumbers = new Set(open.map((issue) => issue.number));
    const completed: number[] = [];
    for (const number of await store.listOpenIssueBlockers(id, repository))
      if (
        !openNumbers.has(number) &&
        (await adapter.isIssueCompleted?.({ repository, number }))
      )
        completed.push(number);
    const { refused } = await store.syncIssueWork({
      projectId: id,
      repository,
      completed,
      open: open.map((issue) => ({
        number: issue.number,
        blockedBy: parseIssueBlockers(repository, issue),
      })),
    });
    for (const { blocked, blocker } of refused)
      console.warn(
        `[github] ignored dependency cycle: ${blocked} waits for ${blocker}`,
      );
  };
  return pollGitHub({
    projects: configured.map((project) => ({
      id: project.id,
      github: project.github,
    })),
    adapter,
    intake: { ...intake, observeIssues },
  });
}
