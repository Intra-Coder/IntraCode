import {
  containsSensitiveText,
  parseEnvExample,
  seedVariables,
  variableNameProblem,
} from "@software-factory/core";
import {
  type FactoryStore,
  type ProjectRecord,
  StoreError,
} from "@software-factory/store";
import { spawnSync } from "node:child_process";
import type { ControlEffect, SpecContext } from "./spec-operations";
import { servesProcesses } from "./vault";

const MAXIMUM_VALUE_LENGTH = 10_000;
const EXAMPLE_FILE = ".env.example";

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

const variableSecrets = async (store: FactoryStore, projectId: string) =>
  (await store.listVaultSecrets({ projectId })).filter(
    ({ kind }) => kind === "variable",
  );

/** Reads the project's own objects, and never fetches. */
function readExample(project: ProjectRecord) {
  for (const ref of [
    `refs/remotes/origin/${project.baseBranch}`,
    `refs/heads/${project.baseBranch}`,
  ]) {
    const shown = spawnSync(
      "git",
      ["-C", project.repoPath, "show", `${ref}:${EXAMPLE_FILE}`],
      {
        encoding: "utf8",
        timeout: 10_000,
        maxBuffer: 1024 * 1024,
        env: { PATH: process.env.PATH, GIT_OPTIONAL_LOCKS: "0" },
      },
    );
    if (shown.status === 0)
      return {
        ref: `${project.baseBranch}:${EXAMPLE_FILE}`,
        text: shown.stdout,
      };
  }
  return null;
}

/** What the project's processes receive, and what it says that they need. */
export async function describeVariables(
  store: FactoryStore,
  project: ProjectRecord,
) {
  const example = readExample(project);
  const documented = parseEnvExample(example?.text ?? "");
  const facts = (name: string) => {
    const found = documented.find((entry) => entry.name === name);
    return { expected: found !== undefined, comment: found?.comment ?? null };
  };
  const secrets = await store.listVaultSecrets({ projectId: project.id });
  const variables = [
    ...(await store.listProjectVariables(project.id)).map((variable) => ({
      name: variable.name,
      kind: "plain" as const,
      value: variable.value as string | null,
      secretId: null as string | null,
      ...facts(variable.name),
      updatedBy: variable.updatedBy,
      updatedAt: variable.updatedAt,
    })),
    ...secrets
      .filter(({ kind }) => kind === "variable")
      .map((secret) => ({
        name: secret.name,
        kind: "secret" as const,
        value: null,
        secretId: secret.id,
        ...facts(secret.name),
        updatedBy: secret.replacedBy ?? secret.registeredBy,
        updatedAt: secret.replacedAt ?? secret.registeredAt,
      })),
  ].sort((left, right) => left.name.localeCompare(right.name));
  const given = new Set([
    ...variables.map(({ name }) => name),
    ...secrets
      .filter(
        (secret) => secret.kind === "credential" && servesProcesses(secret),
      )
      .flatMap(({ name }) => Object.values(seedVariables(name))),
  ]);
  return {
    variables,
    missing: documented
      .filter(
        ({ name }) =>
          !given.has(name) &&
          // IntraCode gives the reserved ones, such as PORT.
          (name.startsWith("SEED_") || variableNameProblem(name) === null),
      )
      .map((entry) => ({
        ...entry,
        example:
          entry.example && containsSensitiveText(entry.example)
            ? null
            : entry.example,
      })),
    /** Where `expected` comes from, or null when there is no such file. */
    expectedFrom: example?.ref ?? null,
  };
}

function requireHuman({ surface }: SpecContext) {
  if (surface === "mcp")
    throw refuse("variáveis do projeto só mudam pelo painel ou pela CLI");
}

export const VARIABLE_EFFECTS = {
  "set-variable": async (
    store: FactoryStore,
    projectId: string,
    input: Record<string, unknown>,
    context: SpecContext,
  ): Promise<ControlEffect> => {
    requireHuman(context);
    const { name, value } = input;
    if (typeof name !== "string" || typeof value !== "string")
      throw refuse("name e value são textos");
    const problem = variableNameProblem(name);
    if (problem) throw refuse(problem);
    if (value.length > MAXIMUM_VALUE_LENGTH || value.includes("\0"))
      throw refuse(`o valor tem até ${MAXIMUM_VALUE_LENGTH} caracteres`);
    // The policy already took out whatever looks like a credential.
    if (value.includes("[redacted]"))
      throw refuse("o valor parece um segredo; cadastre a variável no cofre");
    if (
      (await variableSecrets(store, projectId)).some(
        (secret) => secret.name === name,
      )
    )
      throw refuse(`${name} já existe no cofre; aposente o segredo antes`);
    await store.setProjectVariable({
      projectId,
      name,
      value,
      actor: context.actorId,
    });
    return { choice: "variable-set", result: { name } };
  },
  "remove-variable": async (
    store: FactoryStore,
    projectId: string,
    input: Record<string, unknown>,
    context: SpecContext,
  ): Promise<ControlEffect> => {
    requireHuman(context);
    const name = String(input.name);
    if (!(await store.removeProjectVariable({ projectId, name })))
      throw refuse(`não existe uma variável legível chamada ${name}`);
    return { choice: "variable-removed", result: { name } };
  },
};
