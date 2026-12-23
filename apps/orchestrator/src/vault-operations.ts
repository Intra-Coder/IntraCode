import {
  MAX_SECRET_GRANT_DAYS,
  TASK_KINDS,
  type TaskKind,
} from "@software-factory/core";
import { type FactoryStore, StoreError } from "@software-factory/store";
import type { ControlEffect, SpecContext } from "./spec-operations";
import { grantProblem } from "./vault";

type Input = Record<string, unknown>;

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

/** Whoever asks through MCP may be an agent, and an agent only asks. */
function requirePerson({ surface, authenticated }: SpecContext) {
  if (!authenticated) throw refuse("o cofre exige FACTORY_AUTH=required");
  if (surface === "mcp")
    throw refuse("concessões do cofre só valem pelo painel ou pela CLI");
}

export const VAULT_EFFECTS = {
  "grant-secret": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    context: SpecContext,
  ): Promise<ControlEffect> => {
    requirePerson(context);
    const secret = (await store.listVaultSecrets({ projectId })).find(
      ({ id }) => id === input.secretId,
    );
    if (!secret) throw refuse("não existe um segredo ativo com este id");
    const actions = [
      ...new Set(
        String(input.actions)
          .split(",")
          .map((action) => action.trim())
          .filter(Boolean),
      ),
    ];
    const problem = grantProblem(secret, actions, {
      runId: input.runId === undefined ? null : String(input.runId),
    });
    if (problem) throw refuse(problem);
    const days = Number(input.days ?? 1);
    if (!(days > 0 && days <= MAX_SECRET_GRANT_DAYS))
      throw refuse(`o prazo vai até ${MAX_SECRET_GRANT_DAYS} dias`);
    const run =
      input.runId === undefined ? null : await store.getRun(String(input.runId));
    if (input.runId !== undefined && run?.projectId !== projectId)
      throw refuse("o Run não é deste projeto");
    const task = run?.task ?? input.task;
    if (!TASK_KINDS.includes(task as TaskKind))
      throw refuse("diga a Task ou o Run que recebe a concessão");
    const grant = await store.grantVaultSecret({
      projectId,
      secretId: secret.id,
      task: task as TaskKind,
      runId: run?.id ?? null,
      actions,
      expiresAt: new Date(Date.now() + days * 86_400_000).toISOString(),
      reason: String(input.reason),
      actor: context.actorId,
    });
    return {
      choice: "secret-granted",
      ...(run ? { runId: run.id } : {}),
      result: {
        grantId: grant.id,
        secretId: secret.id,
        actions,
        expiresAt: grant.expiresAt,
      },
    };
  },
  "revoke-secret-grant": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { actorId }: SpecContext,
  ): Promise<ControlEffect> => {
    const grant = await store.revokeVaultGrant({
      id: String(input.grantId),
      projectId,
      actor: actorId,
      reason: String(input.reason),
    });
    return {
      choice: "secret-grant-revoked",
      result: { grantId: grant.id, secretId: grant.secretId },
    };
  },
  "retire-secret": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    context: SpecContext,
  ): Promise<ControlEffect> => {
    requirePerson(context);
    const secret = await store.retireVaultSecret({
      id: String(input.secretId),
      projectId,
      actor: context.actorId,
      reason: String(input.reason),
    });
    return { choice: "secret-retired", result: { secretId: secret.id } };
  },
};
