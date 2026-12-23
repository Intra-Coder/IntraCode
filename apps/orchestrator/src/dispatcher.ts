import {
  buildDispatcherPrompt,
  type DispatcherSnapshot,
  isPlainObject,
  isTerminalRunStatus,
  type OperationKind,
  type OperationSurface,
  parseDispatcherAnswer,
} from "@software-factory/core";
import type {
  DispatcherCommandRecord,
  DispatcherTurnRecord,
  FactoryStore,
  RunRecord,
} from "@software-factory/store";
import { loadDecisionsCenter } from "./decisions-center";
import { executeOperation, type OperationSpecialHandler } from "./operations";
import type { OrchestratorContext } from "./orchestrator-context";
import { listRunnerViews } from "./run-views";

const REQUIREMENTS = { diskMb: 256, memoryMb: 512, cpuCores: 0.5 };
const COST_DAYS = 7;
const LIMITS = { runs: 40, decisions: 40, history: 3 };
/** Forms that carry no words. Anything else stays out of the snapshot. */
const CODE = /^[a-z0-9]+([-_.][a-z0-9]+)*$/;
const TICKET = /^[\w.-]+\/[\w.-]+#\d+$/;

const matching = (form: RegExp, value: unknown) =>
  typeof value === "string" && value.length <= 120 && form.test(value)
    ? value
    : null;
const texts = (value: unknown) =>
  Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];

/** Why the Dispatcher cannot answer now, or null. */
export async function dispatcherUnavailable(
  { store, heartbeatTtlMs }: OrchestratorContext,
  policy: Record<string, unknown> = {},
): Promise<string | null> {
  const allows = (key: string, value: unknown) =>
    !Array.isArray(policy[key]) || policy[key].includes(value);
  const runners = await listRunnerViews(store, heartbeatTtlMs);
  return runners.some(
    ({ health, capabilities, kind, profile }) =>
      health.status === "healthy" &&
      texts(capabilities.tasks).includes("dispatch") &&
      allows("allowedRunnerKinds", kind) &&
      allows("allowedRunnerProfiles", profile) &&
      allows("allowedSandboxes", capabilities.sandbox ?? "native"),
  )
    ? null
    : "Nenhuma máquina disponível pode responder agora. Ligue um Runner que aceite a Task dispatch.";
}

/** IntraCode as the Dispatcher may see it: nothing written by third parties. */
export async function buildSnapshot(
  { store, heartbeatTtlMs }: OrchestratorContext,
  projectId: string,
  now: Date,
): Promise<DispatcherSnapshot> {
  const filter = {
    from: new Date(now.getTime() - COST_DAYS * 86_400_000).toISOString(),
  };
  const [projects, runners, allRuns, regimes, center, byProject, byTask] =
    await Promise.all([
      store.listProjects(),
      listRunnerViews(store, heartbeatTtlMs),
      store.listRuns(500),
      store.listQueueRegimes({}),
      loadDecisionsCenter(store, { now }),
      store.getCostReport({ by: "project", filter, now }),
      store.getCostReport({ by: "task", filter, now }),
    ]);
  const runs = allRuns.filter(({ task }) => task !== "dispatch");
  const ended = (run: RunRecord) => isTerminalRunStatus(run.status);
  return {
    at: now.toISOString(),
    projectId,
    projects: projects.map(({ id, policy }) => ({
      id,
      autonomy: typeof policy.autonomy === "number" ? policy.autonomy : null,
      models: texts(policy.allowedModels),
      environments: Array.isArray(policy.allowedEnvironments)
        ? texts(policy.allowedEnvironments)
        : ["staging"],
      implementationsPaused: regimes.some(
        (regime) => regime.projectId === id && regime.implementationPaused,
      ),
    })),
    runners: runners.map(({ id, health, stage, capabilities }) => ({
      id,
      online: health.status === "healthy",
      stage,
      tasks: texts(capabilities.tasks),
    })),
    runs: [...runs.filter((run) => !ended(run)), ...runs.filter(ended)]
      .slice(0, LIMITS.runs)
      .map((run) => ({
        id: run.id,
        projectId: run.projectId,
        task: run.task,
        status: run.status,
        reason: matching(CODE, run.result?.reason),
        ticketRef: matching(TICKET, run.ticketRef),
        runnerId: run.assignedRunner,
        createdAt: run.createdAt,
        startedAt: run.startedAt,
        finishedAt: run.finishedAt,
      })),
    decisions: center.pendingDecisions
      .slice(0, LIMITS.decisions)
      .map(({ id, kind, projectId, runId, createdAt }) => ({
        id,
        kind,
        projectId,
        runId,
        since: createdAt,
      })),
    costs: {
      days: COST_DAYS,
      projects: byProject.groups.map(
        ({ key, runs, expenseUsd, unknownAttempts }) => ({
          id: key,
          runs,
          usd: expenseUsd,
          unpriced: unknownAttempts,
        }),
      ),
      tasks: byTask.groups
        .filter(({ runs, attempts, unknownAttempts }) =>
          Boolean(runs && attempts && !unknownAttempts),
        )
        .map(({ key, runs, expenseUsd }) => ({
          task: key,
          runs,
          averageUsd: expenseUsd / runs,
        })),
    },
  };
}

/** Sends one message: one Run, with a picture of IntraCode at this moment. */
export async function askDispatcher(
  ctx: OrchestratorContext,
  input: {
    projectId: string;
    message: string;
    actor: { id: string; surface: OperationSurface };
  },
): Promise<DispatcherTurnRecord> {
  const { store } = ctx;
  const { projectId, message } = input;
  const snapshot = await buildSnapshot(ctx, projectId, ctx.currentDate());
  const history = (await store.listDispatcherTurns({ projectId, limit: 20 }))
    .flatMap((turn) =>
      turn.reply ? [{ message: turn.message, reply: turn.reply }] : [],
    )
    .slice(-LIMITS.history);
  const run = await store.createRun({
    projectId,
    task: "dispatch",
    ticketRef: "Despachante",
    prompt: buildDispatcherPrompt({ snapshot, history, message }),
    // Somebody is waiting in front of the screen.
    priority: 100,
    requirements: REQUIREMENTS,
    modelTier: "economy",
  });
  const id = await store.createDispatcherTurn({
    ...input,
    runId: run.id,
    snapshot,
  });
  return (await store.listDispatcherTurns({ id }))[0]!;
}

/** What a refusal means to a person. The Operation keeps the technical one. */
const REFUSED: Partial<Record<OperationKind, string>> = {
  "create-trigger": "o projeto não aceitou o novo Run",
  "redirect-run": "o Run já saiu da fila",
  "retry-blocked-run": "o Run não está bloqueado ou já foi repetido",
  "request-rework":
    "a entrega ainda não foi revisada, já tem uma correção ou já foi integrada",
  "set-work-dependency": "essa espera fecharia um ciclo ou não existe",
  "cancel-run": "o Run já terminou",
  "authorize-integration":
    "a entrega ainda não cumpre o que a integração exige",
  "authorize-publication":
    "a entrega ainda não cumpre o que a publicação exige",
};
const REFUSED_POLICY: Record<string, string> = {
  autonomy: "a autonomia do projeto não permite esta ação",
  branch: "a política da branch não permite esta ação",
  environment: "o projeto não permite publicar neste ambiente",
};

function refusalOf(kind: OperationKind, body: Record<string, unknown>): string {
  const { operation } = body;
  const policies =
    isPlainObject(operation) && Array.isArray(operation.policies)
      ? operation.policies
      : [];
  const failed = policies.find((policy) => isPlainObject(policy) && !policy.ok);
  return (
    REFUSED_POLICY[String(failed?.name)] ??
    REFUSED[kind] ??
    "o Orchestrator recusou esta ação"
  );
}

/** Commands whose Operation is running in this process. */
const executing = new Set<string>();

/** Runs a command as the person, through the same Operation as every surface. */
async function execute(
  ctx: OrchestratorContext,
  turn: DispatcherTurnRecord,
  command: DispatcherCommandRecord,
  actor: { id: string; surface: OperationSurface },
  /** Integrates. Only a command that a person authorized needs it. */
  executeSpecial?: OperationSpecialHandler,
): Promise<void> {
  const { store, env, evaluationKnownSecrets, githubAdapter } = ctx;
  const kind = command.kind as OperationKind;
  executing.add(command.id);
  try {
    const { status, body } = await executeOperation({
      store,
      env,
      body: {
        kind,
        projectId: command.projectId,
        actor: { ...actor, type: "human" },
        input: {
          ...command.input,
          // The same command never creates a second Run.
          ...(kind === "create-trigger" && {
            identity: `dispatcher:${command.id}`,
          }),
        },
        ...(command.decidedBy && {
          confirmation: { confirmed: true, by: actor.id },
        }),
        recommendation: {
          source: "dispatcher",
          choice: kind,
          runId: turn.runId,
        },
      },
      defaultSurface: actor.surface,
      executeSpecial,
      knownSecrets: evaluationKnownSecrets,
      github: githubAdapter,
    });
    const runId = body.reworkRunId ?? body.runId ?? command.input?.runId;
    await store.finishDispatcherCommand({
      id: command.id,
      reason: status < 300 ? null : refusalOf(kind, body),
      runId: typeof runId === "string" ? runId : null,
    });
  } finally {
    executing.delete(command.id);
  }
}

const tell = async (
  store: FactoryStore,
  { id, runId, projectId }: DispatcherTurnRecord,
  type: string,
  data: Record<string, unknown> = {},
) => {
  if (runId)
    await store.addEvent(runId, type, {
      runId,
      projectId,
      turnId: id,
      ...data,
    });
};

/** Reads the answer of a Run that ended, once, and does what needs nobody. */
export async function settleTurn(
  ctx: OrchestratorContext,
  turn: DispatcherTurnRecord,
): Promise<void> {
  const { store } = ctx;
  if (turn.endedAt || (turn.runStatus && !isTerminalRunStatus(turn.runStatus)))
    return;
  const summary =
    turn.runId && turn.runStatus === "succeeded"
      ? await store.recover(turn.runId, "run-summary")
      : null;
  const parsed: ReturnType<typeof parseDispatcherAnswer> = summary?.content
    ? parseDispatcherAnswer(JSON.parse(summary.content).answer, turn)
    : {
        ok: false,
        error:
          turn.runStatus === "blocked"
            ? "a resposta foi bloqueada antes de terminar; o Run diz por quê"
            : "o agente não conseguiu responder; o Run diz por quê",
      };
  const direct = await store.endDispatcherTurn(
    turn.id,
    parsed.ok ? parsed.answer : { error: parsed.error },
  );
  if (!direct) return;
  // All of them from now on: the second one also runs while the first does.
  for (const id of direct) executing.add(id);
  try {
    const [ended] = await store.listDispatcherTurns({ id: turn.id });
    for (const command of ended!.commands)
      if (direct.includes(command.id))
        await execute(ctx, turn, command, turn.actor);
  } finally {
    for (const id of direct) executing.delete(id);
  }
  await tell(store, turn, "dispatcher.answered", { ok: parsed.ok });
}

export async function followDispatch(
  ctx: OrchestratorContext,
  run: RunRecord,
): Promise<void> {
  if (run.task !== "dispatch") return;
  for (const turn of await ctx.store.listDispatcherTurns({ runId: run.id }))
    await settleTurn(ctx, turn);
}

/** The person's answer to a command that waits. Null when nothing waits. */
export async function decideCommand(
  ctx: OrchestratorContext,
  input: {
    id: string;
    decision: "authorize" | "discard";
    actor: { id: string; surface: OperationSurface };
    executeSpecial: OperationSpecialHandler;
  },
): Promise<DispatcherCommandRecord | null> {
  const { store } = ctx;
  const { id, decision, actor, executeSpecial } = input;
  if (!(await store.decideDispatcherCommand({ id, decision, actor: actor.id })))
    return null;
  const read = async () => {
    const turn = (await store.listDispatcherTurns({ commandId: id }))[0]!;
    return { turn, command: turn.commands.find((entry) => entry.id === id)! };
  };
  const { turn, command } = await read();
  if (decision === "authorize")
    await execute(ctx, turn, command, actor, executeSpecial);
  const decided = (await read()).command;
  await tell(store, turn, "dispatcher.command", {
    commandId: id,
    state: decided.state,
  });
  return decided;
}

export const commandView = ({
  projectId: _projectId,
  input: _input,
  ...command
}: DispatcherCommandRecord) => ({
  ...command,
  ...(executing.has(command.id) && { state: "running", reason: null }),
});

export const turnView = ({
  actor,
  runStatus: _runStatus,
  snapshot: _snapshot,
  endedAt,
  commands,
  ...turn
}: DispatcherTurnRecord) => ({
  ...turn,
  actor: actor.id,
  status: !endedAt ? "thinking" : turn.error ? "failed" : "answered",
  commands: commands.map(commandView),
});
