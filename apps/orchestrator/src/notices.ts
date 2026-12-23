import type { FactoryStore } from "@software-factory/store";
import { describeSecret } from "./vault";

/** Something that waits for a person and that no Run or operation holds. */
export interface Notice {
  id: string;
  kind: "secret-expiry" | "qa-hypothesis" | "dispatcher-command";
  source: "vault" | "qa" | "dispatcher";
  projectId: string;
  title: string;
  reason: string;
  actions: string[];
  createdAt: string;
}

/** Secrets about to expire, intentions to confirm, and commands to answer. */
export async function listNotices(
  store: FactoryStore,
  { projectId, now }: { projectId?: string; now: Date },
): Promise<Notice[]> {
  const [secrets, assessments, turns] = await Promise.all([
    typeof store.listVaultSecrets === "function"
      ? store.listVaultSecrets({ projectId })
      : [],
    typeof store.listQaAssessments === "function"
      ? store.listQaAssessments({
          projectId,
          status: "finished",
          hypothesis: true,
        })
      : [],
    typeof store.listDispatcherTurns === "function"
      ? store.listDispatcherTurns({ waiting: true })
      : [],
  ]);
  return [
    ...secrets
      .map((secret) => describeSecret(secret, now))
      .filter(({ state }) => state !== "active")
      .map(
        ({ id, name, state, expiresInDays, ...secret }): Notice => ({
          id: `secret:${id}`,
          kind: "secret-expiry",
          source: "vault",
          projectId: secret.projectId,
          title: `Renovar o segredo ${name} (${secret.environment})`,
          reason:
            state === "expired"
              ? "venceu, e nenhum Run consegue mais usá-lo"
              : expiresInDays === 0
                ? "vence hoje"
                : `vence em ${expiresInDays} ${expiresInDays === 1 ? "dia" : "dias"}`,
          // The value is sealed where the person is, so no button does it.
          actions: [],
          createdAt: secret.replacedAt ?? secret.registeredAt,
        }),
      ),
    ...assessments.map(
      ({ id, plan, finishedAt, createdAt, ...assessment }): Notice => ({
        id: `qa:${id}`,
        kind: "qa-hypothesis",
        source: "qa",
        projectId: assessment.projectId,
        title: `Confirmar ${plan.intentions.length} ${plan.intentions.length === 1 ? "intenção proposta" : "intenções propostas"} pelo QA`,
        reason: plan.intentions.map(({ goal }) => goal).join("; "),
        actions: ["confirm-qa"],
        createdAt: finishedAt ?? createdAt,
      }),
    ),
    ...turns.flatMap(({ actor, message, at, commands }) =>
      commands
        .filter(
          (command) =>
            command.state === "waiting" &&
            (!projectId || command.projectId === projectId),
        )
        .map(
          (command): Notice => ({
            id: `dispatcher:${command.id}`,
            kind: "dispatcher-command",
            source: "dispatcher",
            projectId: command.projectId!,
            title: command.detail
              ? `${command.label}: ${command.detail}`
              : command.label,
            reason: `${actor.id} pediu ao Despachante: ${message}`,
            // The two answers of POST /api/dispatcher/commands/:id.
            actions: ["authorize", "discard"],
            createdAt: at,
          }),
        ),
    ),
  ];
}
