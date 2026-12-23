export interface DispatcherCommandView {
  id: string;
  label: string;
  detail: string | null;
  state: string;
  reason: string | null;
  runId: string | null;
}
export interface DispatcherTurnView {
  id: string;
  message: string;
  actor: string;
  at: string;
  runId: string | null;
  status: string;
  reply: string | null;
  error: string | null;
  sources: { label: string; path: string }[];
  commands: DispatcherCommandView[];
}
export interface DispatcherView {
  unavailable: string | null;
  turns: DispatcherTurnView[];
}
export interface ChoiceView {
  id: string;
  runId: string;
  projectId: string;
  question: string;
  chosen: string;
  why: string;
  alternatives: string[];
  undoable: boolean;
  state: string;
  answer: string | null;
  resultRunId: string | null;
}

const COMMAND_STATES: Record<string, string> = {
  running: "executando",
  waiting: "espera você",
  done: "feito",
  refused: "recusado",
  discarded: "descartado",
};
const CHOICE_STATES: Record<string, string> = {
  pending: "por revisar",
  kept: "mantida",
  changed: "trocada",
};

export const formatCommand = (command: DispatcherCommandView) =>
  [
    `[${COMMAND_STATES[command.state] ?? command.state}] ${command.label}`,
    command.detail && `  ${command.detail}`,
    command.reason && `  Motivo: ${command.reason}`,
    command.runId && `  Run ${command.runId}`,
    command.state === "waiting" &&
      `  sf dispatch authorize ${command.id}\n  sf dispatch discard ${command.id}`,
  ]
    .filter(Boolean)
    .join("\n");

export const formatTurn = (turn: DispatcherTurnView) =>
  [
    `${turn.actor}: ${turn.message}`,
    `Despachante: ${turn.reply ?? turn.error ?? `pensando (Run ${turn.runId})`}`,
    turn.sources.length > 0 &&
      `Fontes: ${turn.sources.map(({ label }) => label).join(", ")}`,
    ...turn.commands.map(formatCommand),
  ]
    .filter(Boolean)
    .join("\n");

export const formatConversation = ({ unavailable, turns }: DispatcherView) =>
  [...turns.map(formatTurn), unavailable].filter(Boolean).join("\n\n") ||
  "Nenhuma mensagem.";

export const formatChoice = (choice: ChoiceView) =>
  [
    `${choice.id}  ${CHOICE_STATES[choice.state] ?? choice.state}  ${choice.projectId}  run ${choice.runId}`,
    `  ${choice.question}`,
    `  Escolheu: ${choice.chosen}. ${choice.why}`,
    choice.alternatives.length > 0 &&
      `  Também era possível: ${choice.alternatives.join("; ")}`,
    !choice.undoable && "  O agente diz que não dá para desfazer.",
    choice.answer && `  Você decidiu: ${choice.answer}`,
    choice.resultRunId && `  Run ${choice.resultRunId}`,
  ]
    .filter(Boolean)
    .join("\n");
