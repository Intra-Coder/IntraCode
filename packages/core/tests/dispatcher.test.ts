import { describe, expect, test } from "bun:test";
import {
  buildDispatcherPrompt,
  type DispatcherSnapshot,
  extractChoices,
  parseChoices,
  parseDispatcherAnswer,
} from "@software-factory/core";

const RUN = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const run = {
  id: RUN,
  projectId: "shop",
  task: "implement",
  status: "queued",
  reason: null,
  ticketRef: "acme/shop#7",
  runnerId: "local",
  createdAt: "2026-12-23T10:00:00.000Z",
  startedAt: null,
  finishedAt: null,
};
const snapshot: DispatcherSnapshot = {
  at: "2026-12-23T12:00:00.000Z",
  projectId: "shop",
  projects: [
    {
      id: "shop",
      autonomy: 3,
      models: ["openai/small#low"],
      environments: ["staging"],
      implementationsPaused: false,
    },
  ],
  runners: [{ id: "local", online: true, stage: "normal", tasks: [] }],
  runs: [run, { ...run, id: OTHER, runnerId: null }],
  decisions: [],
  costs: {
    days: 7,
    projects: [],
    tasks: [{ task: "implement", runs: 4, averageUsd: 0.5 }],
  },
};
const message = "resolva a fila";
const read = (raw: unknown) =>
  parseDispatcherAnswer(raw, { snapshot, message });
const commandOf = (command: unknown) => {
  const parsed = read({ reply: "ok", commands: [command] });
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.answer.commands[0]!;
};

describe("the answer", () => {
  test.each<[string, unknown]>([
    ["nothing", null],
    ["no text", { reply: " " }],
    ["sources that are no list", { reply: "ok", sources: "runs" }],
    ["six commands", { reply: "ok", commands: Array(6).fill({}) }],
  ])("is refused with %s", (_, raw) => {
    expect(read(raw).ok).toBe(false);
  });

  test("keeps only sources that exist, once", () => {
    const parsed = read({
      reply: "ok",
      sources: [
        `run:${RUN}`,
        `run:${RUN}`,
        "run:33333333",
        "https://else.test",
        "costs",
      ],
    });
    expect(parsed.ok && parsed.answer.sources).toEqual([
      { label: "Run 11111111", path: `runs/${RUN}` },
      { label: "Custos", path: "costs" },
    ]);
  });
});

describe("a command", () => {
  test("runs now or waits, as the catalog says", () => {
    expect(
      commandOf({ kind: "redirect-run", runId: RUN, runnerId: "local" }),
    ).toMatchObject({ waits: false, refused: null, projectId: "shop" });
    expect(commandOf({ kind: "cancel-run", runId: RUN })).toMatchObject({
      waits: true,
      label: "Cancelar o Run 11111111 (implement, acme/shop#7)",
      detail: "máquina local",
    });
  });

  test("carries the person's words and an estimate", () => {
    expect(
      commandOf({
        kind: "create-trigger",
        task: "implement",
        request: "mostrar o frete",
      }),
    ).toMatchObject({
      label: "Criar um Run de implementação em shop: “mostrar o frete”",
      detail: "a IntraCode escolhe a máquina; custo médio de US$ 0,50 em 4 Runs",
      input: {
        prompt: expect.stringContaining(`Pedido da pessoa: ${message}`),
      },
    });
  });

  test("names work the way the graph does", () => {
    expect(
      commandOf({ kind: "set-work-dependency", blocked: RUN, blocker: OTHER }),
    ).toMatchObject({
      input: { blocked: `run:${RUN}`, blocker: `run:${OTHER}`, present: true },
    });
  });

  test.each<[string, unknown, string]>([
    ["off the list", { kind: "approve-decision" }, "não pode propor"],
    ["of an inherited name", { kind: "constructor" }, "não pode propor"],
    ["that grants a secret", { kind: "grant-secret" }, "não pode propor"],
    ["on an unknown Run", { kind: "cancel-run", runId: "x" }, "Run citado"],
    [
      "on an unknown machine",
      { kind: "redirect-run", runId: RUN, runnerId: "x" },
      "máquina citada",
    ],
    [
      "with a model the project refuses",
      { kind: "redirect-run", runId: RUN, model: "x" },
      "modelo citado",
    ],
    [
      "to an environment the project refuses",
      { kind: "authorize-publication", runId: RUN, environment: "production" },
      "ambiente citado",
    ],
    [
      "for a Task it may not create",
      { kind: "create-trigger", task: "ratchet", request: "x" },
      "Task pedida",
    ],
    [
      "with a field nobody asked",
      { kind: "cancel-run", runId: RUN, confirmation: true },
      "campo",
    ],
    ["that changes nothing", { kind: "redirect-run", runId: RUN }, "máquina"],
  ])("%s is refused", (_, command, reason) => {
    expect(commandOf(command).refused).toContain(reason);
  });
});

test("the prompt ends with the message, after the history", () => {
  const prompt = buildDispatcherPrompt({
    snapshot,
    history: [{ message: "antes", reply: "resposta" }],
    message,
  });
  expect(prompt.indexOf("Pessoa: antes")).toBeLessThan(prompt.indexOf(RUN));
  expect(prompt.endsWith(`Mensagem da pessoa: ${message}`)).toBe(true);
});

const choice = {
  question: "Qual formato?",
  chosen: "CSV",
  why: "abre em planilhas",
  alternatives: ["PDF"],
  undoable: true,
};

describe("choices", () => {
  test("leave the text and become a list that a person reads", () => {
    const { text, raw } = extractChoices(
      `Pronto.\n\n\`\`\`json\n${JSON.stringify({ choices: [choice] })}\n\`\`\``,
    );
    expect(raw).toEqual([choice]);
    expect(text).toBe(
      "Pronto.\n\nEscolhas feitas sem esperar:\n- Qual formato? CSV. abre em planilhas",
    );
  });

  test("an answer without them stays as it is", () => {
    expect(extractChoices("Pronto.")).toEqual({ text: "Pronto.", raw: null });
    expect(extractChoices('Pronto.\n```json\n{"choices":[]}\n```')).toEqual({
      text: "Pronto.",
      raw: [],
    });
  });

  test.each<[string, unknown]>([
    ["no list", { choice }],
    ["more than ten", Array(11).fill(choice)],
    ["a missing reason", [{ ...choice, why: "" }]],
    ["an extra field", [{ ...choice, approved: true }]],
  ])("with %s are refused", (_, raw) => {
    expect(parseChoices(raw).ok).toBe(false);
  });
});
