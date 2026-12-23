import { isPlainObject } from "./context";
import { OPERATION_CATALOG, type OperationKind } from "./operations";
import type { TaskKind } from "./types";

/**
 * All that the Dispatcher knows. Only identifiers, codes, times and money: a
 * title, a comment or an agent's output could carry instructions.
 */
export interface DispatcherSnapshot {
  at: string;
  /** Where the conversation is, and whose budget pays for the answer. */
  projectId: string;
  projects: {
    id: string;
    autonomy: number | null;
    models: string[];
    environments: string[];
    implementationsPaused: boolean;
  }[];
  runners: { id: string; online: boolean; stage: string; tasks: string[] }[];
  runs: {
    id: string;
    projectId: string;
    task: string;
    status: string;
    /** A code, or null when the reason was only written in words. */
    reason: string | null;
    ticketRef: string | null;
    runnerId: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  }[];
  /** What waits for a person, without its title. */
  decisions: {
    id: string;
    kind: string;
    projectId: string;
    runId: string | null;
    since: string;
  }[];
  costs: {
    days: number;
    /** With an attempt of unknown price, `usd` is only the known part. */
    projects: { id: string; runs: number; usd: number; unpriced: number }[];
    /** Average of a Run, only for a Task whose every attempt has a price. */
    tasks: { task: string; runs: number; averageUsd: number }[];
  };
}

/** A command as the Orchestrator understood it, never as the agent wrote it. */
export interface DispatcherCommand {
  kind: OperationKind;
  projectId: string;
  /** Goes to the Operation with the same name. */
  input: Record<string, unknown>;
  label: string;
  detail: string | null;
  /** The catalog asks for a confirmation, so a person has to say yes. */
  waits: boolean;
}

export interface DispatcherAnswer {
  reply: string;
  sources: { label: string; path: string }[];
  commands: (
    | (DispatcherCommand & { refused: null })
    | { kind: string; label: string; refused: string }
  )[];
}

export const MAX_DISPATCHER_COMMANDS = 5;
export const MAX_DISPATCHER_MESSAGE = 4_000;
const MAX_REPLY = 8_000;
const MAX_REQUEST = 2_000;
const MAX_SOURCES = 20;

/** The closed list. `?` marks what the agent may leave out. */
const COMMANDS = {
  "create-trigger": {
    task: "task",
    request: "text",
    projectId: "project?",
    ticketRef: "ticket?",
    runnerId: "runner?",
    model: "model?",
  },
  "redirect-run": { runId: "run", runnerId: "runner?", model: "model?" },
  "retry-blocked-run": { runId: "run" },
  "request-rework": { runId: "run", request: "text" },
  "set-work-dependency": { blocked: "run", blocker: "run", present: "flag?" },
  "cancel-run": { runId: "run" },
  "pause-implementations": { projectId: "project?" },
  "resume-implementations": { projectId: "project?" },
  "authorize-integration": { runId: "run" },
  "authorize-publication": { runId: "run", environment: "environment" },
} as const satisfies Partial<Record<OperationKind, Record<string, string>>>;

type CommandKind = keyof typeof COMMANDS;

const TASKS: Partial<Record<TaskKind, string>> = {
  explore: "pesquisa",
  decompose: "planejamento",
  implement: "implementação",
};
const ABSENT: Record<string, string> = {
  task: "a Task pedida não pode ser criada por aqui",
  text: "faltou dizer o que fazer",
  flag: "o pedido veio incompleto",
  project: "o projeto citado não existe no retrato",
  run: "o Run citado não existe no retrato",
  runner: "a máquina citada não existe no retrato",
  ticket: "a Issue citada não existe no retrato",
  model: "o projeto não permite o modelo citado",
  environment: "o projeto não permite o ambiente citado",
};

const short = (id: string) => id.slice(0, 8);
const quote = (text: string) =>
  `“${text.length > 160 ? `${text.slice(0, 160)}…` : text}”`;

function parseCommand(
  raw: unknown,
  snapshot: DispatcherSnapshot,
  message: string,
): DispatcherAnswer["commands"][number] {
  const { kind: name, ...fields } = isPlainObject(raw) ? raw : {};
  if (typeof name !== "string" || !Object.hasOwn(COMMANDS, name))
    return {
      kind: "unknown",
      label: "Pedido fora da lista do Despachante",
      refused: "o Despachante não pode propor esta ação; use a tela dela",
    };
  const kind = name as CommandKind;
  const { label: operation, requiresConfirmation } = OPERATION_CATALOG[kind];
  const refuse = (refused: string) => ({ kind, label: operation, refused });
  const schema: Record<string, string> = COMMANDS[kind];
  if (!Object.keys(fields).every((key) => Object.hasOwn(schema, key)))
    return refuse("o pedido trouxe um campo que não existe");

  const runOf = (id: unknown) => snapshot.runs.find((run) => run.id === id);
  const run = runOf(fields.runId ?? fields.blocked);
  const projectId = String(
    run?.projectId ?? fields.projectId ?? snapshot.projectId,
  );
  const project = snapshot.projects.find(({ id }) => id === projectId);
  if (!project) return refuse(ABSENT.project!);
  const accepts: Record<string, (value: unknown) => boolean> = {
    task: (value) => typeof value === "string" && Object.hasOwn(TASKS, value),
    text: (value) =>
      typeof value === "string" &&
      value.trim().length > 0 &&
      value.length <= MAX_REQUEST,
    flag: (value) => typeof value === "boolean",
    project: (value) => value === project.id,
    run: (value) => runOf(value) !== undefined,
    runner: (value) => snapshot.runners.some(({ id }) => id === value),
    ticket: (value) =>
      typeof value === "string" &&
      snapshot.runs.some(
        (entry) => entry.ticketRef === value && entry.projectId === project.id,
      ),
    model: (value) => project.models.some((model) => model === value),
    environment: (value) => project.environments.some((name) => name === value),
  };
  for (const [key, rule] of Object.entries(schema)) {
    const type = rule.replace("?", "");
    if (
      fields[key] === undefined ? type === rule : !accepts[type]!(fields[key])
    )
      return refuse(ABSENT[type]!);
  }
  if (
    kind === "redirect-run" &&
    fields.runnerId === undefined &&
    fields.model === undefined
  )
    return refuse("faltou dizer a máquina ou o modelo");

  const { request, runId, runnerId, model, ...rest } = fields as Record<
    string,
    string
  >;
  const reason = `Pedido no Despachante: ${message.slice(0, 500)}`;
  const text = request?.trim();
  const target = { ...(runnerId && { runnerId }), ...(model && { model }) };
  const which = run
    ? `o Run ${short(run.id)} (${run.task}${run.ticketRef ? `, ${run.ticketRef}` : ""})`
    : "";
  const [label, input] = {
    "create-trigger": () => [
      `Criar um Run de ${TASKS[rest.task as TaskKind]} em ${projectId}: ${quote(text!)}`,
      {
        task: rest.task,
        ticketRef: rest.ticketRef ?? "Despachante",
        // The person's own words come first; the agent only marks a part.
        prompt: `Pedido da pessoa: ${message}\n\nParte deste Run, separada pelo Despachante: ${text}`,
        ...target,
      },
    ],
    "redirect-run": () => [
      `Mudar ${which} para ${[runnerId && `a máquina ${runnerId}`, model && `o modelo ${model}`].filter(Boolean).join(" e ")}`,
      { runId, ...target },
    ],
    "retry-blocked-run": () => [`Repetir ${which}`, { runId }],
    "request-rework": () => [
      `Pedir correção de ${which}: ${quote(text!)}`,
      {
        runId,
        feedback: `Pedido da pessoa: ${message}\n\nPonto separado pelo Despachante: ${text}`,
      },
    ],
    "set-work-dependency": () => [
      (fields.present ?? true)
        ? `Fazer ${which} esperar o Run ${short(rest.blocker!)}`
        : `Liberar ${which} da espera pelo Run ${short(rest.blocker!)}`,
      {
        blocked: `run:${rest.blocked}`,
        blocker: `run:${rest.blocker}`,
        present: fields.present ?? true,
      },
    ],
    "cancel-run": () => [`Cancelar ${which}`, { runId }],
    "pause-implementations": () => [
      `Pausar as implementações de ${projectId}`,
      {},
    ],
    "resume-implementations": () => [
      `Retomar as implementações de ${projectId}`,
      {},
    ],
    "authorize-integration": () => [`Integrar a entrega d${which}`, { runId }],
    "authorize-publication": () => [
      `Publicar em ${rest.environment} a entrega d${which}`,
      { runId, environment: rest.environment },
    ],
  }[kind]() as [string, Record<string, unknown>];

  const machine = kind === "redirect-run" ? null : (runnerId ?? run?.runnerId);
  const cost = snapshot.costs.tasks.find(
    ({ task }) =>
      task ===
      (kind === "request-rework"
        ? "rework"
        : kind === "retry-blocked-run"
          ? run!.task
          : rest.task),
  );
  const detail = [
    machine
      ? `máquina ${machine}`
      : kind === "create-trigger" && "a IntraCode escolhe a máquina",
    cost &&
      `custo médio de US$ ${cost.averageUsd.toFixed(2).replace(".", ",")} em ${cost.runs} Runs`,
  ].filter(Boolean);
  return {
    kind,
    projectId,
    input: { ...input, reason },
    label,
    detail: detail.length > 0 ? detail.join("; ") : null,
    waits: requiresConfirmation,
    refused: null,
  };
}

function sourceOf(raw: unknown, snapshot: DispatcherSnapshot) {
  const [, kind, id] = /^(\w+)(?::(.+))?$/.exec(String(raw)) ?? [];
  const has = (list: readonly { id: string }[]) =>
    list.some((entry) => entry.id === id);
  if (kind === "decisions" && !id)
    return { label: "Decisões", path: "decisions" };
  if (kind === "costs" && !id) return { label: "Custos", path: "costs" };
  if (kind === "run" && has(snapshot.runs))
    return { label: `Run ${short(id!)}`, path: `runs/${id}` };
  if (kind === "runner" && has(snapshot.runners))
    return { label: `Máquina ${id}`, path: "fleet" };
  if (kind === "project" && has(snapshot.projects))
    return { label: `Projeto ${id}`, path: "work" };
  return null;
}

/**
 * Reads what the agent answered. A command outside the closed list, or about
 * something that the snapshot does not have, comes back refused with its
 * reason. A source that does not exist is left out.
 */
export function parseDispatcherAnswer(
  raw: unknown,
  context: { snapshot: DispatcherSnapshot; message: string },
): { ok: true; answer: DispatcherAnswer } | { ok: false; error: string } {
  const { snapshot, message } = context;
  if (!isPlainObject(raw))
    return { ok: false, error: "o agente não respondeu no formato combinado" };
  const { reply, sources = [], commands = [] } = raw;
  if (
    typeof reply !== "string" ||
    !reply.trim() ||
    reply.length > MAX_REPLY ||
    !Array.isArray(sources) ||
    sources.length > MAX_SOURCES ||
    !Array.isArray(commands)
  )
    return { ok: false, error: "o agente não respondeu no formato combinado" };
  if (commands.length > MAX_DISPATCHER_COMMANDS)
    return {
      ok: false,
      error: `o agente propôs mais de ${MAX_DISPATCHER_COMMANDS} comandos de uma vez; nenhum foi aceito`,
    };
  const found = sources.flatMap((source) => sourceOf(source, snapshot) ?? []);
  return {
    ok: true,
    answer: {
      reply: reply.trim(),
      sources: found.filter(
        ({ label }, index) =>
          found.findIndex((other) => other.label === label) === index,
      ),
      commands: commands.map((command) =>
        parseCommand(command, snapshot, message),
      ),
    },
  };
}

/** One message of the conversation, with everything the agent may know. */
export function buildDispatcherPrompt(input: {
  snapshot: DispatcherSnapshot;
  /** The last answers, oldest first. */
  history: readonly { message: string; reply: string }[];
  message: string;
}): string {
  const kinds = Object.entries(COMMANDS).map(([kind, fields]) =>
    JSON.stringify({ kind, ...fields }),
  );
  return [
    "Você conversa com uma pessoa que opera a IntraCode.",
    ...input.history.map(
      ({ message, reply }) => `Pessoa: ${message}\nVocê: ${reply}`,
    ),
    `Retrato da IntraCode:\n${JSON.stringify(input.snapshot)}`,
    `Comandos que você pode propor, com os campos de cada um ("?" é opcional; task é ${Object.keys(TASKS).join(", ")}; use só ids do retrato):\n${kinds.join("\n")}`,
    "Aprovar decisões, confirmar QA, conceder segredos e promover para main são da pessoa, na tela própria: aponte a tela, não proponha.",
    `Responda só com um bloco \`\`\`json: {"reply":"resposta curta","sources":["run:ID","runner:ID","project:ID","decisions","costs"],"commands":[{"kind":"cancel-run","runId":"ID"}]}. Cite as fontes que usou. Proponha até ${MAX_DISPATCHER_COMMANDS} comandos, e nenhum se a pessoa só perguntou. Não diga que um comando já foi feito: quem decide é o Orchestrator.`,
    `Mensagem da pessoa: ${input.message}`,
  ].join("\n\n");
}
