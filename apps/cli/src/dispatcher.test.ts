import { expect, test } from "bun:test";
import { formatChoice, formatConversation } from "./dispatcher";

const turn = {
  id: "t1",
  message: "cancele o Run parado",
  actor: "alice",
  at: "2026-12-23T00:00:00Z",
  runId: "r1",
  status: "answered",
  reply: "Falta a sua autorização.",
  error: null,
  sources: [{ label: "Run 1234", path: "runs/1234" }],
  commands: [
    {
      id: "c1",
      label: "Cancelar o Run 1234",
      detail: "máquina local",
      state: "waiting",
      reason: null,
      runId: null,
    },
  ],
};

test("a command that waits says how to answer it", () => {
  const text = formatConversation({ unavailable: null, turns: [turn] });
  expect(text).toContain("[espera você] Cancelar o Run 1234");
  expect(text).toContain("sf dispatch authorize c1");
  expect(text).toContain("Fontes: Run 1234");
});

test("a conversation without a machine says so", () => {
  const text = formatConversation({
    unavailable: "Nenhuma máquina disponível.",
    turns: [{ ...turn, status: "thinking", reply: null, commands: [] }],
  });
  expect(text).toContain("pensando (Run r1)");
  expect(text).toContain("Nenhuma máquina disponível.");
});

test("a choice shows what else was possible", () => {
  const text = formatChoice({
    id: "e1",
    runId: "r1",
    projectId: "shop",
    question: "Qual formato?",
    chosen: "CSV",
    why: "abre em planilhas",
    alternatives: ["PDF"],
    undoable: true,
    state: "pending",
    answer: null,
    resultRunId: null,
  });
  expect(text).toContain("por revisar");
  expect(text).toContain("Também era possível: PDF");
});
