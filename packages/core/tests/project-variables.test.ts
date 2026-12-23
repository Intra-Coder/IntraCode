import { expect, test } from "bun:test";
import { parseEnvExample, seedVariables, variableNameProblem } from "../index";

test.each(["DATABASE_URL", "NODE_ENV", "NEXT_PUBLIC_API", "smtp_host"])(
  "a project may declare %s",
  (name) => expect(variableNameProblem(name)).toBeNull(),
);

test.each([
  ["PATH", "reservado"],
  ["Path", "reservado"],
  ["LD_PRELOAD", "reservado"],
  ["DYLD_INSERT_LIBRARIES", "reservado"],
  ["NODE_OPTIONS", "reservado"],
  ["BUN_CONFIG_REGISTRY", "reservado"],
  ["GIT_SSH_COMMAND", "reservado"],
  ["FACTORY_AUTH", "reservado"],
  ["OPENCODE_CONFIG_CONTENT", "reservado"],
  ["npm_config_registry", "reservado"],
  ["PORT", "reservado"],
  ["SEED_ADMIN_PASSWORD", "contas de teste"],
  ["1A", "não começa com número"],
  ["A-B", "letras"],
  ["", "letras"],
])("%s is refused", (name, reason) =>
  expect(variableNameProblem(name)).toContain(reason),
);

test("the example file gives names, comments and values", () => {
  expect(
    parseEnvExample(`# Loja

# Banco usado pelos testes.
# Não aponte para produção.
DATABASE_URL="postgres:///loja" # local
export API=
# OPCIONAL=1
MODE=demo # curto
COLOR=#fff
ONLY_COMMENT= # preencha
not an assignment
`),
  ).toEqual([
    {
      name: "DATABASE_URL",
      comment: "Banco usado pelos testes. Não aponte para produção. local",
      example: "postgres:///loja",
    },
    { name: "API", comment: null, example: null },
    { name: "MODE", comment: "curto", example: "demo" },
    { name: "COLOR", comment: null, example: "#fff" },
    { name: "ONLY_COMMENT", comment: "preencha", example: null },
  ]);
});

test("an account gives its seed two names", () => {
  expect(seedVariables("dona-da-loja")).toEqual({
    username: "SEED_DONA_DA_LOJA_USERNAME",
    password: "SEED_DONA_DA_LOJA_PASSWORD",
  });
});
