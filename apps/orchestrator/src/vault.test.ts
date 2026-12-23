import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { FactoryStore } from "@software-factory/store";
import {
  createVaultKeyring,
  generateVaultKey,
  type VaultKeyring,
} from "@software-factory/vault";
import {
  createRecipient,
  sealSecret,
  type SecretBinding,
} from "@software-factory/vault/seal";
import { createBroker } from "@software-factory/vault-broker";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runAccessAdmin } from "./access-admin";
import { listNotices } from "./notices";
import { createOrchestratorFetch } from "./server";

const PASSWORD = "canario-do-cofre-7341";
const RUNNER = "runner-1";
const database = `sf_vault_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, target = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", target, "-qAtc", sql], {
    encoding: "utf8",
  }).trim();
const directory = mkdtempSync(path.join(os.tmpdir(), "sf-vault-"));
const socket = path.join(directory, "vault.sock");
const tokens: Record<string, string> = {};
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;
let local: ReturnType<typeof createOrchestratorFetch>;
let key: string;
let keyring: VaultKeyring;
let broker: ReturnType<typeof Bun.serve> | undefined;

const received: string[] = [];
const mail = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    received.push(`${request.method} ${new URL(request.url).pathname}`);
    return Response.json({
      messages: [
        { ID: "m1", Subject: `eco ${request.headers.get("authorization")}` },
      ],
    });
  },
});

async function startBroker(keys: string) {
  await broker?.stop(true);
  keyring = await createVaultKeyring(keys);
  broker = Bun.serve({ unix: socket, fetch: createBroker(keyring) });
}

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
      input: { reason: "conferir o cadastro", ...input },
    },
  });

const mailbox = (environment = "test"): SecretBinding => ({
  projectId: "shop",
  environment,
  name: "caixa",
  kind: "credential",
  integration: "mailpit",
  origins: [`http://127.0.0.1:${mail.port}`],
});
const login = (environment: string): SecretBinding => ({
  projectId: "shop",
  environment,
  name: "comprador",
  kind: "credential",
  integration: null,
  origins: ["https://staging.shop.test"],
});
async function register(
  binding: SecretBinding,
  over: Record<string, unknown> = {},
  as?: string,
) {
  const sealed = await sealSecret(keyring.publicKey, binding, {
    username: "qa",
    password: PASSWORD,
  });
  return call("/api/vault/secrets", {
    as,
    body: { ...binding, sealed, actor: { id: "x", surface: "cli" }, ...over },
  });
}

async function activeRun(over: { external?: boolean; previous?: string } = {}) {
  const run = await store.createRun({
    projectId: "shop",
    task: "explore",
    ticketRef: "QA",
    prompt: "confira",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  psql(
    `UPDATE runs SET assigned_runner = '${RUNNER}', fencing_token = 1, status = 'running'
       ${over.external ? ", issue_number = 7" : ""}
       ${over.previous ? `, previous_run_id = '${over.previous}'` : ""}
     WHERE id = '${run.id}'`,
    database,
  );
  return run.id;
}
const search = (
  runId: string,
  over: Record<string, unknown> = {},
  as = "runner",
) =>
  call(`/api/runs/${runId}/integration-calls`, {
    as,
    body: {
      runnerId: RUNNER,
      fencingToken: 1,
      action: "mailpit.search",
      environment: "test",
      args: { query: "to:ana@example.test" },
      ...over,
    },
  });
const uses = async (runId: string) =>
  (await call(`/api/vault/uses?runId=${runId}`)).body.map((use: any) => [
    use.action,
    use.outcome,
    use.detail,
  ]);

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  await store.upsertProject({
    id: "shop",
    name: "Shop",
    repoPath: "/tmp/fixture",
    gitRemote: "/tmp/fixture",
    baseBranch: "dev",
    policy: {
      autonomy: 1,
      browse: {
        serve: { command: "bun dev", url: "http://127.0.0.1:{port}" },
        origins: ["https://staging.shop.test"],
      },
    },
  } as any);
  for (const [name, args] of Object.entries({
    person: ["--operator", "alice", "--surface", "cli"],
    agent: ["--operator", "alice", "--surface", "mcp"],
    runner: ["--runner", RUNNER],
    other: ["--runner", "runner-2"],
  }))
    tokens[name] = await runAccessAdmin(["issue", ...args], store, new Date());
  key = await generateVaultKey();
  await startBroker(key);
  const env = { FACTORY_VAULT_SOCKET: socket };
  handler = createOrchestratorFetch(store, {
    ...env,
    FACTORY_AUTH: "required",
  });
  local = createOrchestratorFetch(store, env);
});

afterAll(async () => {
  await broker?.stop(true);
  mail.stop(true);
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  rmSync(directory, { recursive: true, force: true });
});

describe("registering", () => {
  test("a sealed value is kept, and nothing can read it back", async () => {
    const saved = await register(mailbox());
    expect(saved).toMatchObject({
      status: 201,
      body: { name: "caixa", version: 1, registeredBy: "alice" },
    });
    expect(await register(mailbox())).toMatchObject({ status: 409 });
    expect(await register(mailbox(), { replace: true })).toMatchObject({
      status: 201,
      body: { version: 2, id: saved.body.id },
    });
    const { body: vault } = await call("/api/vault");
    expect(vault.key).toEqual(await keyringKey());
    expect(vault.secrets).toHaveLength(1);
    expect(vault.secrets[0]).not.toHaveProperty("ct");
    expect(vault.integrations[0].actions).toContainEqual({
      name: "mailpit.delete",
      label: "Apagar uma mensagem",
      effect: "destructive",
      costs: false,
      exposes: false,
    });
  });
  const keyringKey = async () => ({
    keyId: keyring.keyId,
    publicKey: keyring.publicKey,
  });

  test("a value sealed for something else is noticed at once", async () => {
    const staging = mailbox("staging");
    const sealed = await sealSecret(keyring.publicKey, mailbox(), {
      username: "qa",
      password: PASSWORD,
    });
    expect((await register(staging, { sealed })).status).toBe(422);
    const { publicKey } = await createRecipient();
    expect(
      (
        await register(staging, {
          sealed: await sealSecret(publicKey, staging, {}),
        })
      ).status,
    ).toBe(422);
  });

  test.each<[string, Partial<SecretBinding>, string]>([
    ["plain http", { origins: ["http://mail.example.test"] }, "https"],
    ["a path", { origins: ["https://mail.example.test/x"] }, "origem"],
    ["an unknown integration", { integration: "other" }, "catálogo"],
    ["the wrong kind", { kind: "api-key" }, "credential"],
    ["a loose API key", { kind: "api-key", integration: null }, "catálogo"],
    [
      "a production login",
      { environment: "production", integration: null },
      "leitura",
    ],
    [
      "the worktree outside the test environment",
      { environment: "staging", integration: null, origins: ["worktree:"] },
      "https",
    ],
    [
      "a service somewhere else",
      {
        kind: "api-key",
        integration: "stripe",
        origins: ["https://api.stripe.com.evil.test"],
      },
      "https://api.stripe.com",
    ],
    [
      "a simulator outside of the test environment",
      {
        kind: "api-key",
        integration: "asaas",
        environment: "production",
        origins: ["http://127.0.0.1:9"],
      },
      "https://api.asaas.com",
    ],
    ["an unknown environment", { environment: "prod" }, "ambiente"],
    ["a bad name", { name: "Caixa 1" }, "nome"],
  ])("refuses %s", async (_, over, reason) => {
    const { status, body } = await register({ ...mailbox(), ...over });
    expect(status).toBe(400);
    expect(body.error).toContain(reason);
  });

  test("a secret about to expire waits for a person", async () => {
    const expiresAt = "2030-06-30T00:00:00.000Z";
    const { body } = await register(mailbox(), { replace: true, expiresAt });
    const waiting = (now: string) =>
      listNotices(store, { projectId: "shop", now: new Date(now) });
    expect(await waiting("2030-01-01")).toEqual([]);
    expect(await waiting("2030-06-20")).toMatchObject([
      {
        id: `secret:${body.id}`,
        title: "Renovar o segredo caixa (test)",
        reason: "vence em 10 dias",
      },
    ]);
    expect((await waiting("2030-07-02"))[0]!.reason).toContain("venceu");
    await register(mailbox(), { replace: true, expiresAt: null });
  });

  test("a value in the clear is refused", async () => {
    const { status, body } = await register(mailbox(), {
      sealed: { password: PASSWORD },
    });
    expect(status).toBe(400);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
  });

  test("agents and Runners cannot register, list, grant or erase", async () => {
    expect((await register(mailbox("staging"), {}, "agent")).status).toBe(403);
    expect((await register(mailbox("staging"), {}, "runner")).status).toBe(403);
    expect((await call("/api/vault", { as: "runner" })).status).toBe(403);
    const [secret] = (await call("/api/vault")).body.secrets;
    const grant = {
      secretId: secret.id,
      actions: "mailpit.search",
      task: "explore",
    };
    expect(await operate("grant-secret", grant, "agent")).toMatchObject({
      status: 409,
      body: { decision: "blocked" },
    });
    expect((await operate("grant-secret", grant, "runner")).status).toBe(403);
    expect(
      (await operate("retire-secret", { secretId: secret.id }, "agent")).status,
    ).toBe(409);
    expect((await call("/api/vault")).body.secrets[0].grants).toEqual([]);
  });

  test("without verified identities there is no vault", async () => {
    const { body } = await call("/api/vault", { via: local });
    expect(body).toMatchObject({ key: null });
    expect(body.unavailable).toContain("FACTORY_AUTH=required");
    expect(
      await call("/api/vault/secrets", {
        via: local,
        body: { actor: { id: "x", surface: "cli" } },
      }),
    ).toMatchObject({ status: 503 });
  });
});

describe("using an integration", () => {
  let secretId: string;
  const grant = async (over: Record<string, unknown> = {}) =>
    operate("grant-secret", {
      secretId,
      actions: "mailpit.search",
      ...(over.runId ? {} : { task: "explore" }),
      ...over,
    });
  const revoke = (grantId: string) =>
    operate("revoke-secret-grant", { grantId });

  beforeAll(async () => {
    secretId = (await call("/api/vault")).body.secrets[0].id;
  });

  test("nothing works before a grant, and revoking ends it at once", async () => {
    const runId = await activeRun();
    received.length = 0;
    expect(await search(runId)).toMatchObject({
      status: 403,
      body: { reason: "not-granted" },
    });
    expect(received).toEqual([]);
    const granted = await grant();
    expect(granted.status).toBe(201);

    const { body: offered } = await call(
      `/api/runs/${runId}/integrations?runnerId=${RUNNER}`,
      { as: "runner" },
    );
    expect(offered.tools.map((tool: any) => tool.name)).toEqual([
      "mailpit_search",
    ]);
    const used = await search(runId);
    expect(used).toMatchObject({
      status: 200,
      body: { ok: true, status: 200 },
    });
    expect(used.body.text).toContain("[oculto]");
    expect(received).toEqual(["GET /api/v1/search"]);

    expect((await revoke(granted.body.grantId)).status).toBe(201);
    expect((await search(runId)).body.reason).toBe("grant-revoked");
    expect(received).toHaveLength(1);
    expect(await uses(runId)).toEqual([
      ["mailpit.search", "refused", "grant-revoked"],
      ["mailpit.search", "done", null],
      ["mailpit.search", "refused", "not-granted"],
    ]);
    const events = (await call(`/api/runs/${runId}`)).body.events.filter(
      (event: any) => event.type === "secret.use",
    );
    expect(events).toHaveLength(3);
  });

  test("a grant covers only the actions that it names", async () => {
    const runId = await activeRun();
    const { body } = await grant();
    received.length = 0;
    expect(
      (await search(runId, { action: "mailpit.delete", args: { id: "m1" } }))
        .body.reason,
    ).toBe("not-granted");
    expect(received).toEqual([]);
    await revoke(body.grantId);
    for (const actions of ["mailpit.*", "browser", "cloudflare.read", ""])
      expect((await grant({ actions })).status).toBeGreaterThanOrEqual(400);
    for (const over of [{ days: 31 }, { days: 0 }, { task: "x" }])
      expect((await grant(over)).status).toBe(409);
  });

  test("a change of DNS needs a grant that names the Run", async () => {
    const zone: SecretBinding = {
      ...mailbox(),
      name: "zona",
      kind: "api-key",
      integration: "cloudflare",
    };
    const saved = await register(zone, {
      sealed: await sealSecret(keyring.publicKey, zone, { token: "canario-cf" }),
    });
    expect(saved.status).toBe(201);
    const secret = { secretId: saved.body.id, actions: "cloudflare.dns_create" };
    const refused = await grant(secret);
    expect(refused.status).toBe(409);
    expect(JSON.stringify(refused.body)).toContain("conceda a um Run");

    const runId = await activeRun();
    expect((await grant({ ...secret, runId })).status).toBe(201);
    const create = (id: string) =>
      search(id, {
        action: "cloudflare.dns_create",
        args: {
          zone: "0".repeat(32),
          name: "previa.example.com",
          type: "CNAME",
          content: "loja.pages.dev",
        },
      });
    received.length = 0;
    expect((await create(await activeRun())).status).toBe(403);
    expect(received).toEqual([]);
    expect((await create(runId)).status).toBe(200);
    expect(received).toEqual([
      `POST /client/v4/zones/${"0".repeat(32)}/dns_records`,
    ]);
    await operate("retire-secret", { secretId: saved.body.id });
  });

  test("text from GitHub needs a grant that names the Run", async () => {
    const issue = await activeRun({ external: true });
    // Rework and retries carry the text of the Run they continue.
    const heir = await activeRun({ previous: issue });
    const general = await grant();
    for (const runId of [issue, heir]) {
      expect((await search(runId)).body.reason).toBe("external-text");
      const { body } = await call(
        `/api/runs/${runId}/integrations?runnerId=${RUNNER}`,
        { as: "runner" },
      );
      expect(body.tools).toEqual([]);
    }
    const named = await grant({ runId: heir });
    expect((await search(heir)).status).toBe(200);
    expect((await search(issue)).status).toBe(403);
    await revoke(general.body.grantId);
    await revoke(named.body.grantId);
  });

  test("only the Runner that holds the Run may ask, while it runs", async () => {
    const runId = await activeRun();
    const { body } = await grant();
    expect((await search(runId, { fencingToken: 9 })).status).toBe(409);
    expect((await search(runId, {}, "other")).status).toBe(403);
    expect(
      (await search(runId, { runnerId: "runner-2" }, "other")).status,
    ).toBe(409);
    psql(
      `UPDATE runs SET status = 'succeeded' WHERE id = '${runId}'`,
      database,
    );
    expect((await search(runId)).body.reason).toBe("run-not-active");
    await revoke(body.grantId);
  });

  test("production only reads, whatever was asked", async () => {
    const saved = await register(mailbox("production"));
    expect(saved.status).toBe(201);
    const actions = "mailpit.search,mailpit.delete";
    expect(
      (await grant({ secretId: saved.body.id, actions })).body.error,
    ).toContain("só há leitura");
    const runId = await activeRun();
    const over = {
      environment: "production",
      action: "mailpit.delete",
      args: { id: "m1" },
    };
    expect((await search(runId, over)).body.reason).toBe(
      "production-is-read-only",
    );
    await operate("retire-secret", { secretId: saved.body.id });
  });

  test("a Broker that is down leaves a record", async () => {
    const runId = await activeRun();
    const { body } = await grant();
    await broker!.stop(true);
    broker = undefined;
    expect(await search(runId)).toMatchObject({ status: 502 });
    expect(await uses(runId)).toEqual([
      ["mailpit.search", "failed", "o Broker do cofre não respondeu"],
    ]);
    await startBroker(key);
    await revoke(body.grantId);
  });

  test("a new key takes over the values and the old one can go", async () => {
    const next = await generateVaultKey();
    await startBroker(`${next}\n${key}`);
    const { body } = await call("/api/vault/rekey", {
      body: { actor: { id: "x", surface: "cli" } },
    });
    expect(body).toEqual({ keyId: keyring.keyId, resealed: 1 });
    key = next;
    await startBroker(key);
    const runId = await activeRun();
    const granted = await grant();
    expect((await search(runId)).status).toBe(200);
    await revoke(granted.body.grantId);
  });
});

describe("releasing to a browser", () => {
  test("only that browser reads it, never next to code of the worktree", async () => {
    const secrets: Record<string, any> = {};
    for (const environment of ["test", "staging"]) {
      secrets[environment] = (await register(login(environment))).body;
      expect(
        (
          await operate("grant-secret", {
            secretId: secrets[environment].id,
            actions: "browser",
            task: "explore",
          })
        ).status,
      ).toBe(201);
    }
    const runId = await activeRun();
    const recipient = await createRecipient();
    const release = (over: Record<string, unknown> = {}) =>
      call(`/api/runs/${runId}/secret-releases`, {
        as: "runner",
        body: {
          runnerId: RUNNER,
          fencingToken: 1,
          environment: "test",
          name: "comprador",
          origin: "https://staging.shop.test",
          recipient: recipient.publicKey,
          ...over,
        },
      });
    const { status, body } = await release();
    expect(status).toBe(200);
    expect(JSON.stringify(body)).not.toContain(PASSWORD);
    expect(await recipient.open(body, login("test"))).toEqual({
      username: "qa",
      password: PASSWORD,
    });
    expect((await release({ environment: "staging" })).body.reason).toBe(
      "browser-runs-project-code",
    );
    expect(
      (await release({ origin: "https://attacker.example.test" })).status,
    ).toBe(502);
    // An integration's secret cannot take this way out.
    expect((await release({ name: "caixa" })).body.reason).toBe("not-granted");
    const { body: offered } = await call(
      `/api/runs/${runId}/integrations?runnerId=${RUNNER}`,
      { as: "runner" },
    );
    expect(offered.secrets).toEqual([login("test")]);
  });
});

test("retiring erases the value, and no table ever had it in the clear", async () => {
  const { secrets } = (await call("/api/vault")).body;
  for (const { id } of secrets)
    expect((await operate("retire-secret", { secretId: id })).status).toBe(201);
  expect((await call("/api/vault")).body.secrets).toEqual([]);
  expect(
    psql("SELECT count(*) FROM vault_secrets WHERE ct IS NOT NULL", database),
  ).toBe("0");
  const dump = execFileSync(
    "pg_dump",
    ["-h", "/tmp", "--data-only", database],
    { encoding: "utf8" },
  );
  expect(dump).toContain("vault.retire");
  expect(dump).not.toContain(PASSWORD);
  expect(dump).not.toContain(Buffer.from(`qa:${PASSWORD}`).toString("base64"));
});
