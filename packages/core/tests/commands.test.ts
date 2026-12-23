import { describe, expect, test } from "bun:test";
import { interpretNaturalLanguageCommand } from "../index";

describe("natural language command interpretation", () => {
  test("proposes structured implementation pause and resume operations with reason", () => {
    const paused = interpretNaturalLanguageCommand(
      "Pausar implementações porque a fila de revisão está cheia",
    );
    expect(paused.recognized).toBe(true);
    expect(paused.kind).toBe("pause-implementations");
    expect(paused.branch).toBeNull();
    expect(paused.input).toEqual({ reason: "a fila de revisão está cheia" });

    const resumed = interpretNaturalLanguageCommand(
      "Retomar implementações porque a fila foi drenada",
    );
    expect(resumed.recognized).toBe(true);
    expect(resumed.kind).toBe("resume-implementations");
    expect(resumed.input).toEqual({ reason: "a fila foi drenada" });
  });

  test("proposes privileged integration, publication and promotion operations with execution context", () => {
    const runId = "11111111-1111-4111-8111-111111111111";
    const integration = interpretNaturalLanguageCommand(
      `Autorizar integração do run ${runId} em dev porque a validação está atual`,
    );
    expect(integration.recognized).toBe(true);
    expect(integration.kind).toBe("authorize-integration");
    expect(integration.input).toEqual({
      runId,
      branch: "dev",
      reason: "a validação está atual",
    });
    expect(integration.branch).toBe("dev");

    const publication = interpretNaturalLanguageCommand(
      `Publicar o run ${runId} no ambiente staging`,
    );
    expect(publication.recognized).toBe(true);
    expect(publication.kind).toBe("authorize-publication");
    expect(publication.input).toEqual({ runId, environment: "staging" });

    const promotion = interpretNaturalLanguageCommand(
      "Promover dev para main porque a release foi aprovada",
    );
    expect(promotion.recognized).toBe(true);
    expect(promotion.kind).toBe("promote-dev-to-main");
    expect(promotion.input).toEqual({ reason: "a release foi aprovada" });
  });

  test("proposes run, decision, operation, response and trigger commands with structured fields", () => {
    const runId = "22222222-2222-4222-8222-222222222222";
    const retry = interpretNaturalLanguageCommand(
      `Repetir o run ${runId} porque falhou por ambiente`,
    );
    expect(retry.recognized).toBe(true);
    expect(retry.kind).toBe("retry-blocked-run");
    expect(retry.input).toEqual({ runId, reason: "falhou por ambiente" });

    const cancel = interpretNaturalLanguageCommand(
      "Cancelar a operação operation:op-1 porque não é mais necessária",
    );
    expect(cancel.kind).toBe("cancel-operation");
    expect(cancel.input).toEqual({
      operationId: "operation:op-1",
      reason: "não é mais necessária",
    });

    const approve = interpretNaturalLanguageCommand(
      "Aprovar a decisão operation:op-2 porque foi revisada",
    );
    expect(approve.kind).toBe("approve-decision");
    expect(approve.input).toEqual({
      decisionId: "operation:op-2",
      reason: "foi revisada",
    });

    const reject = interpretNaturalLanguageCommand(
      "Rejeitar a decisão op-3 porque falta evidência",
    );
    expect(reject.kind).toBe("reject-decision");
    expect(reject.input).toEqual({
      decisionId: "op-3",
      reason: "falta evidência",
    });

    const respond = interpretNaturalLanguageCommand(
      `Responder ao bloqueio do run ${runId} porque continuar conteudo: {"summary":"seguir com o plano","checks":["ler relatório"]}`,
    );
    expect(respond.kind).toBe("respond-to-blocked");
    expect(respond.input).toEqual({
      runId,
      reason: "continuar",
      content: { summary: "seguir com o plano", checks: ["ler relatório"] },
    });

    const freeTextRespond = interpretNaturalLanguageCommand(
      `Responder ao bloqueio do run ${runId} porque continuar`,
    );
    expect(freeTextRespond.kind).toBe("respond-to-blocked");
    expect(freeTextRespond.input.runId).toBe(runId);
    expect(freeTextRespond.input.reason).toBe("continuar");
    expect(freeTextRespond.input.content).toBeUndefined();

    const trigger = interpretNaturalLanguageCommand(
      "Criar trigger para a task explore do ticket NL-1: inspecionar o repositório",
    );
    expect(trigger.kind).toBe("create-trigger");
    expect(trigger.input).toMatchObject({
      task: "explore",
      ticketRef: "NL-1",
      prompt: "inspecionar o repositório",
    });
  });

  test("rejects empty or unrecognized commands and sanitizes secrets and private reasoning", () => {
    const empty = interpretNaturalLanguageCommand("   ");
    expect(empty.recognized).toBe(false);
    expect(empty.kind).toBeNull();
    expect(empty.reasons.length).toBeGreaterThan(0);

    const unknown = interpretNaturalLanguageCommand(
      "Organizar a agenda da semana",
    );
    expect(unknown.recognized).toBe(false);
    expect(unknown.kind).toBeNull();
    expect(unknown.input).toEqual({});
    expect(unknown.reasons.join("; ")).toContain("does not match");

    const secret = "pilot-command-secret";
    const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    const sanitized = interpretNaturalLanguageCommand(
      `Pausar implementações porque drenar fila usando ${secret} e ${token}`,
      { knownSecrets: [secret] },
    );
    expect(sanitized.kind).toBe("pause-implementations");
    expect(sanitized.input.reason).toContain("[redacted]");
    expect(JSON.stringify(sanitized)).not.toContain(secret);
    expect(JSON.stringify(sanitized)).not.toContain(token);

    const withReasoning = interpretNaturalLanguageCommand(
      'Responder ao bloqueio do run 22222222-2222-4222-8222-222222222222 porque continuar conteudo: {"summary":"ok","reasoning":"private chain of thought"}',
    );
    expect(withReasoning.kind).toBe("respond-to-blocked");
    expect(
      (withReasoning.input.content as Record<string, unknown>).reasoning,
    ).toBeUndefined();
    expect(JSON.stringify(withReasoning)).not.toContain(
      "private chain of thought",
    );

    const promptReasoning = interpretNaturalLanguageCommand(
      'Criar trigger para a task explore do ticket NL-2: implemente {"reasoning":"private prompt thought","summary":"ok"}',
    );
    expect(promptReasoning.kind).toBe("create-trigger");
    expect(JSON.stringify(promptReasoning)).not.toContain(
      "private prompt thought",
    );
    expect(String(promptReasoning.input.prompt)).toContain('"summary":"ok"');

    const reasonReasoning = interpretNaturalLanguageCommand(
      'Pausar implementações porque motivo {"reasoning":"private reason thought","note":"fila cheia"}',
    );
    expect(reasonReasoning.kind).toBe("pause-implementations");
    expect(JSON.stringify(reasonReasoning)).not.toContain(
      "private reason thought",
    );
    expect(String(reasonReasoning.input.reason)).toContain(
      '"note":"fila cheia"',
    );

    const unrecognizedReasoning = interpretNaturalLanguageCommand(
      'Organizar {"reasoning":"private trailing thought","x":1} agenda',
    );
    expect(unrecognizedReasoning.recognized).toBe(false);
    expect(JSON.stringify(unrecognizedReasoning)).not.toContain(
      "private trailing thought",
    );
  });

  test("does not invent a motive from the command text when no explicit reason is present", () => {
    const pause = interpretNaturalLanguageCommand("Pausar implementações");
    expect(pause.kind).toBe("pause-implementations");
    expect(pause.input.reason).toBeUndefined();

    const resume = interpretNaturalLanguageCommand("Retomar implementações");
    expect(resume.kind).toBe("resume-implementations");
    expect(resume.input.reason).toBeUndefined();

    const approve = interpretNaturalLanguageCommand("Aprovar a decisão op-1");
    expect(approve.kind).toBe("approve-decision");
    expect(approve.input.decisionId).toBe("op-1");
    expect(approve.input.reason).toBeUndefined();

    const reject = interpretNaturalLanguageCommand("Rejeitar a decisão op-2");
    expect(reject.kind).toBe("reject-decision");
    expect(reject.input.reason).toBeUndefined();

    const cancel = interpretNaturalLanguageCommand("Cancelar a operação op-3");
    expect(cancel.kind).toBe("cancel-operation");
    expect(cancel.input.operationId).toBe("op-3");
    expect(cancel.input.reason).toBeUndefined();

    const respond = interpretNaturalLanguageCommand(
      "Responder ao bloqueio do run 22222222-2222-4222-8222-222222222222 conteúdo: {\"summary\":\"ok\"}",
    );
    expect(respond.kind).toBe("respond-to-blocked");
    expect(respond.input.reason).toBeUndefined();
    expect(respond.input.content).toEqual({ summary: "ok" });

    const promotion = interpretNaturalLanguageCommand("Promover dev para main");
    expect(promotion.kind).toBe("promote-dev-to-main");
    expect(promotion.input.reason).toBeUndefined();
  });
});
