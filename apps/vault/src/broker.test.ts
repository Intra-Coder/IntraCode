import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createVaultKeyring, generateVaultKey } from "@software-factory/vault";
import {
  createRecipient,
  sealSecret,
  type SecretBinding,
  type SecretValue,
} from "@software-factory/vault/seal";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createBroker } from "./broker";

const PASSWORD = "canario/senha 7341";
const received: { path: string; authorization: string | null }[] = [];
let answer: (request: Request) => Response | Promise<Response>;
const service = Bun.serve({
  port: 0,
  fetch(request) {
    received.push({
      path: new URL(request.url).pathname,
      authorization: request.headers.get("authorization"),
    });
    return answer(request);
  },
});
const elsewhere = Bun.serve({
  port: 0,
  fetch(request) {
    received.push({
      path: `elsewhere${new URL(request.url).pathname}`,
      authorization: request.headers.get("authorization"),
    });
    return Response.json({});
  },
});
const origin = `http://127.0.0.1:${service.port}`;
let keyring: Awaited<ReturnType<typeof createVaultKeyring>>;
let broker: ReturnType<typeof createBroker>;

const mail: SecretBinding = {
  projectId: "shop",
  environment: "test",
  name: "caixa",
  kind: "credential",
  integration: "mailpit",
  origins: [origin],
};
const login: SecretBinding = {
  ...mail,
  name: "comprador",
  integration: null,
  origins: ["https://staging.shop.test"],
};

async function send(route: string, body: unknown) {
  const response = await broker(
    new Request(`http://vault${route}`, {
      method: "POST",
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}
const value = { username: "qa", password: PASSWORD };
const callWith = async (
  binding: SecretBinding,
  action: string,
  args: Record<string, string>,
  sealedFor: SecretBinding = binding,
) =>
  send("/call", {
    binding,
    sealed: await sealSecret(keyring.publicKey, sealedFor, value),
    action,
    args,
  });

beforeAll(async () => {
  keyring = await createVaultKeyring(await generateVaultKey());
  broker = createBroker(keyring, () => new Date(59_000));
});
afterAll(() => {
  service.stop(true);
  elsewhere.stop(true);
});

describe("calls to an integration", () => {
  test("the service gets the credential and the answer never has it", async () => {
    received.length = 0;
    const basic = Buffer.from(`qa:${PASSWORD}`).toString("base64");
    answer = (request) =>
      Response.json({
        ID: "m1",
        Subject: `eco ${request.headers.get("authorization")}`,
        Text: `senha ${PASSWORD} e ${encodeURIComponent(PASSWORD)}`,
        HTML: `<a href="https://x.test/?p=${encodeURIComponent(PASSWORD)}">x</a>`,
      });
    const { status, body } = await callWith(mail, "mailpit.read", { id: "m1" });
    expect(status).toBe(200);
    expect(received).toEqual([
      { path: "/api/v1/message/m1", authorization: `Basic ${basic}` },
    ]);
    expect(body.text).toContain("[oculto]");
    expect(body.text).not.toContain("7341");
    expect(body.text).not.toContain(basic.slice(4, -4));
  });

  test("an error of the service is reported without the credential", async () => {
    answer = () => new Response(`denied ${PASSWORD}`, { status: 401 });
    const { body } = await callWith(mail, "mailpit.read", { id: "m1" });
    expect(body).toEqual({ ok: false, status: 401, text: "denied [oculto]" });
  });

  test("a redirect is not followed", async () => {
    received.length = 0;
    answer = () =>
      Response.redirect(`http://127.0.0.1:${elsewhere.port}/roubo`, 307);
    const { body } = await callWith(mail, "mailpit.read", { id: "m1" });
    expect(body).toMatchObject({ ok: false, status: 307 });
    expect(received.map(({ path }) => path)).toEqual(["/api/v1/message/m1"]);
  });

  test("another destination, integration or argument is refused before any request", async () => {
    received.length = 0;
    const moved = { ...mail, origins: [`http://127.0.0.1:${elsewhere.port}`] };
    expect(
      (await callWith(moved, "mailpit.read", { id: "m1" }, mail)).status,
    ).toBe(500);
    for (const [binding, action, args] of [
      [login, "mailpit.read", { id: "m1" }],
      [mail, "mailpit.read", { id: "../info" }],
      [mail, "mailpit.read", {}],
      [mail, "mailpit.read", { id: "m1", url: "http://x.test" }],
      [mail, "mailpit.nothing", {}],
      [{ ...mail, environment: "production" }, "mailpit.delete", { id: "m1" }],
    ] as const)
      expect(
        (await callWith(binding, action, args as Record<string, string>))
          .status,
      ).toBe(422);
    expect(received).toEqual([]);
  });

  test("a service that is down gives a clear refusal", async () => {
    const dead = Bun.serve({ port: 0, fetch: () => new Response() });
    const origins = [`http://127.0.0.1:${dead.port}`];
    await dead.stop(true);
    expect(
      await callWith({ ...mail, origins }, "mailpit.read", { id: "m1" }),
    ).toEqual({ status: 422, body: { error: "Mailpit não respondeu" } });
  });
});

test("a request carries what the service asks for, never in place of the credential", async () => {
  const machine = `m_${"a2".repeat(13)}`;
  let headers = new Headers();
  answer = (request) => {
    headers = request.headers;
    return Response.json({ machineId: machine, state: "queued", error: null });
  };
  const { body } = await callWith(
    { ...mail, kind: "api-key", integration: "instabox" },
    "instabox.delete",
    { machine },
  );
  expect(JSON.parse(body.text)).toEqual({
    machineId: machine,
    state: "queued",
  });
  expect(headers.get("x-confirm-delete")).toBe(machine);
  expect(headers.get("idempotency-key")).toBeTruthy();
  expect(headers.get("authorization")).toStartWith("Bearer ");
});

describe("a key with an environment", () => {
  const charges: SecretBinding = {
    ...mail,
    name: "cobrancas",
    kind: "api-key",
    integration: "asaas",
  };
  const headers: Record<string, string>[] = [];
  const use = async (route: "/call" | "/reseal", token: string) => {
    answer = (request) => {
      headers.push(Object.fromEntries(request.headers));
      return Response.json({ data: [{ id: "pay_000001", status: token }] });
    };
    return send(route, {
      binding: charges,
      sealed: await sealSecret(keyring.publicKey, charges, { token }),
      action: "asaas.payments",
      args: {},
    });
  };

  test("goes in the header that the service reads, and only there", async () => {
    const token = "$aact_hmlg_canario";
    const { body } = await use("/call", token);
    expect(headers[0]!.access_token).toBe(token);
    expect(headers[0]!.authorization).toBeUndefined();
    expect(JSON.parse(body.text)).toEqual([
      { id: "pay_000001", status: "[oculto]" },
    ]);
  });

  test("of production is refused as a test one, before any request", async () => {
    headers.length = 0;
    for (const route of ["/call", "/reseal"] as const) {
      const { status, body } = await use(route, "$aact_prod_canario");
      expect(status).toBe(422);
      expect(body.error).toContain("não é de teste do Asaas");
      expect(body.error).not.toContain("canario");
    }
    expect(headers).toEqual([]);
  });
});

describe("releases to a browser", () => {
  const releaseTo = async (
    binding: SecretBinding,
    secret: SecretValue,
    at = "https://staging.shop.test",
  ) => {
    const recipient = await createRecipient();
    const { status, body } = await send("/release", {
      binding,
      sealed: await sealSecret(keyring.publicKey, binding, secret),
      origin: at,
      recipient: recipient.publicKey,
    });
    return { status, body, recipient };
  };

  test("only that browser reads the value, at the registered origin", async () => {
    const { body, recipient } = await releaseTo(login, value);
    expect(JSON.stringify(body)).not.toContain("canario");
    expect(await recipient.open(body, login)).toEqual(value);
    expect(
      (await releaseTo(login, value, "https://staging.shop.test.evil")).status,
    ).toBe(422);
  });

  test("a TOTP seed stays; only the code of the moment leaves", async () => {
    const totp: SecretBinding = { ...login, kind: "totp" };
    const seed = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
    const { body, recipient } = await releaseTo(totp, { seed });
    expect(await recipient.open(body, totp)).toEqual({ code: "287082" });
  });

  test("an integration's secret and production never reach a browser", async () => {
    expect((await releaseTo(mail, value, origin)).status).toBe(422);
    expect(
      (await releaseTo({ ...login, environment: "production" }, value)).status,
    ).toBe(422);
  });
});

describe("process", () => {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sf-vault-"));
  const env = {
    ...process.env,
    FACTORY_VAULT_KEY_FILE: path.join(directory, "keys"),
    FACTORY_VAULT_SOCKET: path.join(directory, "vault.sock"),
  };
  const command = [process.execPath, path.join(import.meta.dir, "index.ts")];
  afterAll(() => rmSync(directory, { recursive: true, force: true }));

  test("serves on a socket, rotates keys and refuses an exposed key file", async () => {
    const keygen = () => Bun.spawnSync([...command, "keygen"], { env });
    const first = keygen();
    expect(first.exitCode).toBe(0);
    expect(statSync(env.FACTORY_VAULT_KEY_FILE).mode & 0o777).toBe(0o600);
    const key = readFileSync(env.FACTORY_VAULT_KEY_FILE, "utf8").trim();
    expect(first.stdout.toString()).not.toContain(key.split(".")[0]!);
    const old = await createVaultKeyring(key);
    const sealed = await sealSecret(old.publicKey, mail, value);
    expect(keygen().exitCode).toBe(0);

    const child = Bun.spawn(command, { env, stdout: "pipe", stderr: "pipe" });
    try {
      const { value: line } = await child.stdout.getReader().read();
      const started = new TextDecoder().decode(line);
      const unix = env.FACTORY_VAULT_SOCKET;
      const current = (await (
        await fetch("http://vault/key", { unix })
      ).json()) as { keyId: string };
      expect(started).toContain(current.keyId);
      expect(current.keyId).not.toBe(old.keyId);
      const resealed = (await (
        await fetch("http://vault/reseal", {
          unix,
          method: "POST",
          body: JSON.stringify({ binding: mail, sealed }),
        })
      ).json()) as { keyId: string };
      expect(resealed.keyId).toBe(current.keyId);
      const second = Bun.spawnSync(command, { env });
      expect(second.stderr.toString()).toContain("another Broker answers");
    } finally {
      child.kill();
      await child.exited;
    }

    chmodSync(env.FACTORY_VAULT_KEY_FILE, 0o644);
    const exposed = Bun.spawnSync(command, { env });
    expect(exposed.exitCode).not.toBe(0);
    expect(exposed.stderr.toString()).toContain("chmod 600");
    chmodSync(env.FACTORY_VAULT_KEY_FILE, 0o600);
    writeFileSync(env.FACTORY_VAULT_SOCKET, "a file");
    expect(Bun.spawnSync(command, { env }).stderr.toString()).toContain(
      "is not a socket",
    );
  });
});
