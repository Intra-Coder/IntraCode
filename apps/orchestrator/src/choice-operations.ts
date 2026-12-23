import { type AgentChoice, parseChoices } from "@software-factory/core";
import {
  type FactoryStore,
  type RunRecord,
  StoreError,
} from "@software-factory/store";
import type { ControlEffect, SpecContext } from "./spec-operations";

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

/** Keeps the choices that a finished Run declared, and returns them. */
export async function recordDeclaredChoices(
  store: FactoryStore,
  run: RunRecord,
): Promise<AgentChoice[]> {
  if (typeof store.recordChoices !== "function") return [];
  const summary = await store.recover(run.id, "run-summary");
  const raw = summary?.content ? JSON.parse(summary.content).choices : null;
  if (raw === null || raw === undefined) return [];
  const event = { runId: run.id, projectId: run.projectId };
  const parsed = parseChoices(raw);
  if (!parsed.ok) {
    await store.addEvent(
      run.id,
      "choices.refused",
      { ...event, reason: parsed.error },
      `choices:${run.id}:refused`,
    );
    return [];
  }
  const { choices } = parsed;
  if (await store.recordChoices({ ...event, choices }))
    await store.addEvent(run.id, "choices.recorded", {
      ...event,
      count: choices.length,
    });
  return choices;
}

export const CHOICE_EFFECTS = {
  "review-choice": async (
    store: FactoryStore,
    projectId: string,
    input: Record<string, unknown>,
    { actorId, surface, createTrigger }: SpecContext,
  ): Promise<ControlEffect> => {
    if (surface === "mcp")
      throw refuse("só uma pessoa revisa escolhas, pelo painel ou pela CLI");
    const [choice] = await store.listChoices({
      id: input.choiceId,
      projectId,
    });
    if (!choice) throw refuse("a escolha não existe neste projeto");
    if (choice.state !== "pending") throw refuse("a escolha já foi respondida");
    const reason = String(input.reason);
    const change = input.decision === "change";
    const answer =
      typeof input.answer === "string" && input.answer.trim()
        ? input.answer.trim()
        : null;
    if (change && !answer) throw refuse("diga qual opção o agente deve usar");

    let resultRunId: string | null = null;
    if (change) {
      const request = `Troque uma escolha desta entrega. Pergunta: ${choice.question} O agente escolheu: ${choice.chosen}. A pessoa decidiu: ${answer}.`;
      if (choice.changeEffect === "rework")
        resultRunId = (
          await store.requestRework({
            runId: choice.latestRunId,
            projectId,
            findings: [
              {
                severity: "high",
                file: ".",
                line: null,
                description: request,
                evidence: `Escolha revisada por ${actorId}: ${reason}`,
              },
            ],
          })
        ).reworkRunId;
      else {
        const source = await store.getRun(choice.runId);
        const created = await createTrigger({
          projectId,
          actor: actorId,
          task: "implement",
          ticketRef: source!.ticketRef,
          identity: `choice:${choice.id}`,
          prompt: `${request}\nA entrega já foi integrada: parta da base atual. Motivo: ${reason}`,
        });
        if (typeof created.body.runId !== "string")
          throw refuse(String(created.body.error ?? "o novo Run foi recusado"));
        resultRunId = created.body.runId;
      }
    }
    const state = change ? "changed" : "kept";
    if (
      !(await store.answerChoice({
        id: choice.id,
        state,
        answer: change ? answer : null,
        reason,
        actor: actorId,
        resultRunId,
      }))
    )
      throw refuse("a escolha já foi respondida");
    await store.addEvent(choice.runId, "choice.reviewed", {
      runId: choice.runId,
      projectId,
      choiceId: choice.id,
      state,
      resultRunId,
    });
    return {
      choice: change ? "choice-changed" : "choice-kept",
      runId: resultRunId ?? choice.runId,
      result: { choiceId: choice.id, state, resultRunId },
    };
  },
};
