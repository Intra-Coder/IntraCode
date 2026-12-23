import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FactoryStore } from "@software-factory/store";
import { createVaultKeyring, generateVaultKey } from "@software-factory/vault";
import {
  createRecipient,
  sealSecret,
  type SecretBinding,
  type SecretValue,
} from "@software-factory/vault/seal";
import { createBroker } from "@software-factory/vault-broker";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { runAccessAdmin } from "./access-admin";
import documentation from "./factory-settings.json";
import {
  editEnvText,
  installedEnvFile,
  openFactorySettings,
} from "./factory-settings";
import { createOrchestratorFetch } from "./server";

const CANARY = "canario-de-ambiente-6620";
const RUNNER = "runner-1";
const database = `sf_env_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, target = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", target, "-qAtc", sql], {
    encoding: "utf8",
  }).trim();
const directory = mkdtempSync(path.join(os.tmpdir(), "sf-env-"));
const socket = path.join(directory, "vault.sock");
const envFile = path.join(directory, "orchestrator.env");
const runnerFile = path.join(directory, "runner.env");
const tokens: Record<string, string> = {};
let store: FactoryStore;
let keyring: Awaited<ReturnType<typeof createVaultKeyring>>;
let broker: ReturnType<typeof Bun.serve>;
let processEnv: Record<string, string | undefined>;
let handler: ReturnType<typeof createOrchestratorFetch>;
let local: ReturnType<typeof createOrchestratorFetch>;

/** What a restart does: the process starts from the file. */
const restart = () => {
  processEnv = {
    FACTORY_AUTH: "required",
    FACTORY_VAULT_SOCKET: socket,
    FACTORY_OFFER_TTL_MS: "9000",
    ...parseEnv(readFileSync(envFile, "utf8")),
  };
  handler = createOrchestratorFetch(store, processEnv, {
    factorySettings: openFactorySettings(processEnv, envFile),
  });
};

async function call(
  pathname: string,
  options: { as?: string; body?: unknown; via?: typeof handler } = {},
) {
  const { as = "person", body, via = handler } = options;
  const response = await via(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        ...(tokens[as] ? { authorization: `Bearer ${tokens[as]}` } : {}),
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}
const operate = (kind: string, input: Record<string, unknown>, as?: string) =>
  call("/api/operations", {
    as,
    body: {
      kind,
      projectId: "shop",
      actor: { id: "x", surface: "cli" },
      confirmation: { confirmed: true, by: "x" },
      input: { reason: "preparar o teste", ...input },
    },
  });
const actor = { id: "x", surface: "cli" };
const variable = (name: string): SecretBinding => ({
  projectId: "shop",
  environment: "test",
  name,
  kind: "variable",
  integration: null,
  origins: ["worktree:"],
});
const account = (name: string): SecretBinding => ({
  ...variable(name),
  kind: "credential",
});
const register = async (
  binding: SecretBinding,
  value: SecretValue,
  over: Record<string, unknown> = {},
) =>
  call("/api/vault/secrets", {
    body: {
      ...binding,
      sealed: await sealSecret(keyring.publicKey, binding, value),
      actor,
      ...over,
    },
  });

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  const repo = path.join(directory, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "dev");
  writeFileSync(
    path.join(repo, ".env.example"),
    `# Banco dos testes
DATABASE_URL=postgres:///loja
MODE=demo
PORT=3000
# Conta criada pelo seed
SEED_DONA_PASSWORD=
SEED_CAIXA_PASSWORD=
API_KEY=sk-aaaaaaaaaaaaaaaaaaaaaaaa
`,
  );
  git("add", "-A");
  git(
    ...["-c", "user.name=t", "-c", "user.email=t@t.invalid"],
    ...["commit", "-qm", "app"],
  );
  await store.upsertProject({
    id: "shop",
    name: "Shop",
    repoPath: repo,
    gitRemote: repo,
    baseBranch: "dev",
    policy: { autonomy: 1 },
  } as any);
  for (const [name, args] of Object.entries({
    person: ["--operator", "alice", "--surface", "cli"],
    agent: ["--operator", "alice", "--surface", "mcp"],
    runner: ["--runner", RUNNER],
  }))
    tokens[name] = await runAccessAdmin(["issue", ...args], store, new Date());
  keyring = await createVaultKeyring(await generateVaultKey());
  broker = Bun.serve({ unix: socket, fetch: createBroker(keyring) });
  writeFileSync(
    envFile,
    `# Minha máquina
FACTORY_DATABASE_URL=postgres:///x
FACTORY_RECONCILE_MS=30000 # meio minuto
UNKNOWN=fica
`,
  );
  writeFileSync(runnerFile, `FACTORY_RUNNER_ID=${RUNNER}\n`);
  restart();
  local = createOrchestratorFetch(store, {});
});

afterAll(async () => {
  await broker?.stop(true);
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  rmSync(directory, { recursive: true, force: true });
});

describe("variables of a project", () => {
  const read = async () => (await call("/api/projects/shop/variables")).body;

  test("what the example names is missing until someone gives it", async () => {
    expect(await read()).toEqual({
      variables: [],
      missing: [
        {
          name: "DATABASE_URL",
          comment: "Banco dos testes",
          example: "postgres:///loja",
        },
        { name: "MODE", comment: null, example: "demo" },
        {
          name: "SEED_DONA_PASSWORD",
          comment: "Conta criada pelo seed",
          example: null,
        },
        { name: "SEED_CAIXA_PASSWORD", comment: null, example: null },
        { name: "API_KEY", comment: null, example: null },
      ],
      expectedFrom: "dev:.env.example",
    });
    expect(
      (await operate("set-variable", { name: "MODE", value: "teste" })).status,
    ).toBe(201);
    expect(
      (await register(variable("DATABASE_URL"), { value: CANARY })).status,
    ).toBe(201);
    const dona = await register(
      account("dona"),
      { username: "dona@example.test", password: CANARY },
      { note: "  administradora " },
    );
    expect(dona.body.note).toBe("administradora");
    const { variables, missing } = await read();
    expect(variables).toMatchObject([
      {
        name: "DATABASE_URL",
        kind: "secret",
        value: null,
        expected: true,
        comment: "Banco dos testes",
        updatedBy: "alice",
      },
      { name: "MODE", kind: "plain", value: "teste", secretId: null },
    ]);
    expect(missing.map(({ name }: any) => name)).toEqual([
      "SEED_CAIXA_PASSWORD",
      "API_KEY",
    ]);
    expect((await call("/api/projects/none/variables")).status).toBe(404);
  });

  test.each([
    ["a reserved name", { name: "NODE_OPTIONS", value: "x" }, "reservado"],
    ["a test account", { name: "SEED_A_USERNAME", value: "x" }, "contas"],
    ["a credential", { name: "A", value: "postgres://a:b@c/d" }, "cofre"],
    ["one of the vault", { name: "DATABASE_URL", value: "x" }, "cofre"],
  ])("refuses %s in the clear", async (_, input, reason) => {
    const { status, body } = await operate("set-variable", input);
    expect(status).toBe(409);
    expect(body.error).toContain(reason);
  });

  test("a name is either readable or secret", async () => {
    const both = await register(variable("MODE"), { value: CANARY });
    expect(both).toMatchObject({ status: 409 });
    expect((await operate("remove-variable", { name: "MODE" })).status).toBe(
      201,
    );
    expect((await operate("remove-variable", { name: "MODE" })).status).toBe(
      409,
    );
  });

  test("a secret one belongs to the application of a Run", async () => {
    for (const over of [
      { environment: "staging", origins: ["https://a.example.test"] },
      { origins: ["https://a.example.test"] },
      { name: "LD_PRELOAD" },
      { name: "a-b" },
    ])
      expect(
        (await register({ ...variable("B"), ...over }, { value: CANARY }))
          .status,
      ).toBe(400);
    const noted = await register(
      account("nota"),
      { username: "a", password: CANARY },
      { note: "a\nb" },
    );
    expect(noted.status).toBe(400);
  });

  test("an agent changes none, and a Runner does not even list them", async () => {
    const input = { name: "MODE", value: "x" };
    expect((await operate("set-variable", input, "agent")).status).toBe(409);
    expect((await operate("set-variable", input, "runner")).status).toBe(403);
    expect(
      (await call("/api/projects/shop/variables", { as: "runner" })).status,
    ).toBe(403);
  });

  test("only a granted Run opens them, under its own action", async () => {
    await operate("set-variable", { name: "MODE", value: "teste" });
    const { secrets } = (await call("/api/vault")).body;
    const idOf = (name: string) =>
      secrets.find((secret: any) => secret.name === name).id;
    const grant = (name: string, actions: string) =>
      operate("grant-secret", {
        secretId: idOf(name),
        actions,
        task: "explore",
      });
    expect((await grant("DATABASE_URL", "browser")).status).toBe(409);

    const run = await store.createRun({
      projectId: "shop",
      task: "explore",
      ticketRef: "QA",
      prompt: "confira",
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    psql(
      `UPDATE runs SET assigned_runner = '${RUNNER}', fencing_token = 1, status = 'running' WHERE id = '${run.id}'`,
      database,
    );
    const offered = async () =>
      (
        await call(`/api/runs/${run.id}/integrations?runnerId=${RUNNER}`, {
          as: "runner",
        })
      ).body;
    expect(await offered()).toEqual({
      tools: [],
      secrets: [],
      processSecrets: [],
      variables: { MODE: "teste" },
    });
    const recipient = await createRecipient();
    const release = (name: string, over: Record<string, unknown> = {}) =>
      call(`/api/runs/${run.id}/secret-releases`, {
        as: "runner",
        body: {
          runnerId: RUNNER,
          fencingToken: 1,
          action: "process",
          environment: "test",
          name,
          origin: "worktree:",
          recipient: recipient.publicKey,
          ...over,
        },
      });
    expect((await release("DATABASE_URL")).body.reason).toBe("not-granted");
    expect((await grant("DATABASE_URL", "process")).status).toBe(201);
    expect((await grant("dona", "browser,process")).status).toBe(201);
    expect(await offered()).toMatchObject({
      secrets: [{ name: "dona", note: "administradora" }],
      processSecrets: [{ name: "DATABASE_URL" }, { name: "dona" }],
    });
    const released = await release("DATABASE_URL");
    expect(JSON.stringify(released.body)).not.toContain(CANARY);
    expect(
      await recipient.open(released.body, variable("DATABASE_URL")),
    ).toEqual({ value: CANARY });
    // The page never gets what only the processes may have.
    expect(
      (await release("DATABASE_URL", { action: "browser" })).body.reason,
    ).toBe("not-granted");
    expect((await release("dona", { action: "other" })).status).toBe(400);
  });
});

describe("settings of IntraCode", () => {
  const read = async (via = handler) => {
    const { body } = await call("/api/factory/settings", { via });
    return {
      ...body,
      of: (name: string) =>
        body.settings.find((setting: any) => setting.name === name),
    };
  };
  const change = (name: string, value: string | null, as?: string) =>
    call("/api/factory/settings", { as, body: { name, value, actor } });

  test("every documented name is shown or is not for a person", async () => {
    const shown = new Set((await read()).settings.map(({ name }: any) => name));
    expect(shown.size).toBe((await read()).settings.length);
    expect(
      Object.keys(documentation).filter(
        (name) =>
          !shown.has(name) && !/FIXTURE|PILOT|TEST|_RUN_|VISUAL/.test(name),
      ),
    ).toEqual([
      "FACTORY_BROWSE",
      "FACTORY_COMMENT_MARKER",
      "FACTORY_INTEGRATIONS",
      "FACTORY_RUNNER_WORKSPACE_ROOT",
      "FACTORY_WEB_DIR",
      "PORT",
    ]);
  });

  test("a change waits for the restart and keeps the rest of the file", async () => {
    expect((await read()).of("FACTORY_RECONCILE_MS")).toMatchObject({
      value: "30000",
      source: "file",
      editable: true,
      pending: false,
      restart: true,
      default: "30000",
    });
    const { status, body } = await change("FACTORY_RECONCILE_MS", "5000");
    expect(status).toBe(200);
    expect(
      body.settings.find(({ name }: any) => name === "FACTORY_RECONCILE_MS"),
    ).toMatchObject({ value: "5000", pending: true, updatedBy: "alice" });
    expect(readFileSync(envFile, "utf8")).toBe(`# Minha máquina
FACTORY_DATABASE_URL=postgres:///x
FACTORY_RECONCILE_MS='5000'
UNKNOWN=fica
`);
    expect(statSync(envFile).mode & 0o777).toBe(0o600);
    restart();
    expect((await read()).of("FACTORY_RECONCILE_MS").pending).toBe(false);
    await change("FACTORY_RECONCILE_MS", null);
    expect((await read()).of("FACTORY_RECONCILE_MS")).toMatchObject({
      value: null,
      isSet: false,
      source: "default",
      pending: true,
    });
  });

  test("a secret goes to both services and never comes back", async () => {
    const answer = await change("FACTORY_GITHUB_TOKEN", CANARY);
    expect(answer.status).toBe(200);
    expect(JSON.stringify(answer.body)).not.toContain(CANARY);
    for (const file of [envFile, runnerFile])
      expect(readFileSync(file, "utf8")).toContain(
        `FACTORY_GITHUB_TOKEN='${CANARY}'`,
      );
    expect((await read()).of("FACTORY_GITHUB_TOKEN")).toMatchObject({
      value: null,
      secret: true,
      isSet: true,
      services: ["orchestrator", "runner"],
    });
    // The Runner only takes it when it starts again.
    restart();
    expect((await read()).of("FACTORY_GITHUB_TOKEN").pending).toBe(true);
    await store.addEvent(null, "runner.registered", { runnerId: RUNNER });
    expect((await read()).of("FACTORY_GITHUB_TOKEN").pending).toBe(false);
    const dump = execFileSync(
      "pg_dump",
      ["-h", "/tmp", "--data-only", database],
      { encoding: "utf8" },
    );
    expect(dump).toContain("FACTORY_GITHUB_TOKEN");
    expect(dump).not.toContain(CANARY);
  });

  test.each([
    ["FACTORY_AUTH", "off", "quem entra"],
    ["FACTORY_ALLOWED_HOSTS", "evil.example", "quem entra"],
    ["FACTORY_VAULT_KEY_FILE", "/tmp/x", "cofre"],
    ["FACTORY_DATABASE_URL", "postgres:///y", "banco"],
    ["FACTORY_GITHUB_API_URL", "https://evil.example", "credencial"],
    ["FACTORY_BROWSE_COMMAND", "sh -c x", "executa"],
    ["FACTORY_OFFER_TTL_MS", "1", "ambiente do serviço"],
    ["FACTORY_RECONCILE_MS", "logo", "número"],
    ["FACTORY_RUNNER_NAME", "a\nFACTORY_AUTH=off", "uma linha"],
    ["FACTORY_RUNNER_NAME", "a'b", "aspas"],
    ["UNKNOWN", "x", "não existe"],
    ["toString", "x", "não existe"],
  ])("refuses to change %s to %p", async (name, value, reason) => {
    const before = readFileSync(envFile, "utf8");
    const { status, body } = await change(name, value);
    expect(status).toBe(409);
    expect(body.error).toContain(reason);
    expect(readFileSync(envFile, "utf8")).toBe(before);
  });

  test("agents, Runners and strangers change nothing", async () => {
    const name = "FACTORY_RECONCILE_MS";
    expect((await change(name, "1", "agent")).status).toBe(409);
    expect((await change(name, "1", "runner")).status).toBe(403);
    expect((await change(name, "1", "nobody")).status).toBe(401);
    const { editable, reason } = await read(local);
    expect(editable).toBe(false);
    expect(reason).toContain("bun run release");
  });

  test("only an installed Orchestrator has a file to edit", () => {
    expect(installedEnvFile(["--no-env-file"])).toBeNull();
    expect(installedEnvFile(["--env-file=/srv/other.env"])).toBeNull();
    expect(installedEnvFile(["--smol", `--env-file=${envFile}`])).toBe(envFile);
  });

  test("the text that is written is what Bun reads", () => {
    const value = `{"a":1} # "b" \\n c`;
    const text = editEnvText("A=1\nexport A=2\nB='x\nA=3'\n", "C", value);
    const file = path.join(directory, "round.env");
    writeFileSync(file, text);
    const seen = execFileSync(
      process.execPath,
      [
        "--no-env-file",
        `--env-file=${file}`,
        "-e",
        "console.log(process.env.C)",
      ],
      { encoding: "utf8", env: { PATH: process.env.PATH } },
    );
    expect(seen).toBe(`${value}\n`);
    // A value of several lines that looks like the assignment is not touched.
    expect(() => editEnvText("B='x\nA=3'\n", "A", null)).toThrow("não sei");
    expect(editEnvText("A=1\nexport A=2\n", "A", null)).toBe("");
  });
});
