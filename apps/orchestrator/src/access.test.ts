import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAccessClient } from "@software-factory/access";
import { FactoryStore } from "@software-factory/store";
import { resolveAccessPolicy } from "./access";
import { runAccessAdmin } from "./access-admin";
import { createOrchestratorFetch } from "./server";

describe("access policy", () => {
  test("loopback without settings keeps the local contract", () => {
    const policy = resolveAccessPolicy({});
    expect(policy.bindHost).toBe("127.0.0.1");
    expect(policy.required).toBe(false);
  });

  test("any exposure requires authentication", () => {
    for (const env of [
      { FACTORY_BIND_HOST: "100.100.1.2" },
      { FACTORY_ALLOWED_HOSTS: "factory.example.ts.net" },
      { FACTORY_TAILSCALE_OPERATORS: "alice@example.com" },
      { FACTORY_AUTH: "required" },
    ]) {
      expect(resolveAccessPolicy(env).required).toBe(true);
      if (!("FACTORY_AUTH" in env))
        expect(() =>
          resolveAccessPolicy({ ...env, FACTORY_AUTH: "off" }),
        ).toThrow(/only allowed on loopback/);
    }
  });

  test("public, LAN and unsafe identity settings are refused", () => {
    for (const host of ["0.0.0.0", "::", "192.168.0.10", "8.8.8.8"])
      expect(() => resolveAccessPolicy({ FACTORY_BIND_HOST: host })).toThrow(
        /loopback or a Tailscale address/,
      );
    expect(() =>
      resolveAccessPolicy({
        FACTORY_BIND_HOST: "100.100.1.2",
        FACTORY_TAILSCALE_OPERATORS: "alice@example.com",
      }),
    ).toThrow(/requires a loopback bind/);
    expect(() => resolveAccessPolicy({ FACTORY_AUTH: "maybe" })).toThrow();
  });

  test("an unsafe setting stops the Orchestrator before it listens", () => {
    const child = Bun.spawnSync(
      [process.execPath, path.join(import.meta.dir, "index.ts")],
      { env: { ...process.env, FACTORY_BIND_HOST: "0.0.0.0" } },
    );
    expect(child.exitCode).not.toBe(0);
    expect(child.stderr.toString()).toContain("FACTORY_BIND_HOST must be");
  });
});

describe("authenticated Orchestrator over HTTP", () => {
  const database = `sf_access_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const psql = (sql: string) =>
    execFileSync("psql", ["-h", "/tmp", "-d", "postgres", "-qAtc", sql]);
  const directory = mkdtempSync(path.join(os.tmpdir(), "sf-access-"));
  const operatorLogin = "alice@example.com";
  let store: FactoryStore;
  let server: ReturnType<typeof Bun.serve>;
  let base: string;
  let now = new Date();
  const tokens: Record<string, string> = {};

  const send = async (
    pathname: string,
    options: {
      token?: string;
      body?: unknown;
      headers?: Record<string, string>;
    } = {},
  ) => {
    const response = await fetch(`${base}${pathname}`, {
      method: options.body === undefined ? "GET" : "POST",
      headers: {
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body === undefined
          ? {}
          : { "content-type": "application/json" }),
        ...options.headers,
      },
      body:
        options.body === undefined ? undefined : JSON.stringify(options.body),
    });
    return { status: response.status, body: (await response.json()) as any };
  };
  const registration = (id: string) => ({
    id,
    name: id,
    kind: "personal",
    profile: "local",
    host: `${id}-host`,
    workspaceRoot: "/tmp/fixture",
    capabilities: { tasks: ["implement"] },
    measurementLimits: [],
    margins: {},
  });

  beforeAll(async () => {
    psql(`CREATE DATABASE "${database}"`);
    store = new FactoryStore(`postgres:///${database}?host=/tmp`);
    await store.init();
    await store.upsertProject({
      id: "auth",
      name: "Auth",
      repoPath: "/tmp/fixture",
      gitRemote: "/tmp/fixture",
      baseBranch: "dev",
      policy: {},
    } as any);
    for (const [name, args] of Object.entries({
      one: ["--runner", "one"],
      two: ["--runner", "two"],
      human: ["--operator", "bob", "--surface", "mcp"],
    }))
      tokens[name] = await runAccessAdmin(["issue", ...args], store, now);
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: createOrchestratorFetch(
        store,
        {
          FACTORY_ALLOWED_HOSTS: "factory.example.ts.net",
          FACTORY_TAILSCALE_OPERATORS: operatorLogin,
        },
        { clock: () => now },
      ),
    });
    base = `http://127.0.0.1:${server.port}`;
  });

  afterAll(async () => {
    server?.stop(true);
    await store?.close();
    psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    rmSync(directory, { recursive: true, force: true });
  });

  test("only health answers without a credential", async () => {
    expect((await send("/health")).status).toBe(200);
    // The panel's page holds no data; it asks for a token before any request.
    const page = await fetch(`${base}/`);
    expect([200, 503]).toContain(page.status);
    for (const pathname of ["/api/catalog", "/api/runs", "/api/access/self"])
      expect(await send(pathname)).toMatchObject({
        status: 401,
        body: { reason: "missing-token" },
      });
  });

  test("a Host outside the allowlist is refused even with a valid token", async () => {
    const host = (value: string) =>
      send("/api/access/self", { token: tokens.one, headers: { host: value } });
    expect((await host("evil.example.com")).status).toBe(403);
    expect((await host("factory.example.ts.net")).status).toBe(200);
  });

  test("a Runner registers and claims as itself and never as another", async () => {
    expect(
      (
        await send("/api/runners", {
          token: tokens.one,
          body: registration("one"),
        })
      ).status,
    ).toBeLessThan(300);
    for (const [pathname, body] of [
      ["/api/runners", registration("two")],
      ["/api/runs/claim", { runnerId: "two" }],
      ["/api/runners/heartbeat", { id: "two" }],
      ["/api/runners/heartbeat", { runnerId: "one", id: "two" }],
      ["/api/runners/two/reconcile", { runnerId: "one" }],
      ["/api/runs/claim", {}],
    ] as const)
      expect(await send(pathname, { token: tokens.one, body })).toMatchObject({
        status: 403,
        body: { reason: "other-runner" },
      });
    expect(await store.getRunner("two")).toBeNull();
    // The body the Runner really sends names it by `id`.
    expect(
      (
        await send("/api/runners/heartbeat", {
          token: tokens.one,
          body: { id: "one" },
        })
      ).status,
    ).not.toBe(403);
  });

  test("a Runner cannot perform a human operation", async () => {
    expect(
      await send("/api/operations", {
        token: tokens.one,
        body: { kind: "create-trigger", runnerId: "one", projectId: "auth" },
      }),
    ).toMatchObject({ status: 403, body: { reason: "route-not-allowed" } });
  });

  test("a Runner lists only the Runs it holds", async () => {
    const list = (query: string) =>
      send(`/api/runs${query}`, { token: tokens.one });
    expect((await list("?assignedRunner=one&active=true")).status).toBe(200);
    for (const query of [
      "",
      "?assignedRunner=one",
      "?assignedRunner=two&active=true",
      "?assignedRunner=one&active=true&assignedRunner=two",
      "?runnerId=one&active=true",
    ])
      expect((await list(query)).status).toBe(403);
    expect(
      (await send("/api/retention", { token: tokens.one })).status,
    ).toBe(200);
  });

  const pause = (extra: Record<string, unknown> = {}) => ({
    kind: "pause-implementations",
    projectId: "auth",
    actor: { id: "mallory", surface: "cli" },
    confirmation: { confirmed: true, by: "mallory" },
    input: { reason: "fixture", actor: "mallory" },
    ...extra,
  });

  test("the audited actor is the authenticated operator", async () => {
    await send("/api/operations", { token: tokens.human, body: pause() });
    const operations = (await send("/api/operations", { token: tokens.human }))
      .body;
    const text = JSON.stringify(operations);
    expect(text).toContain('"bob"');
    expect(text).toContain('"mcp"');
    expect(text).not.toContain("mallory");
  });

  test("Tailscale Serve identifies only the listed operators", async () => {
    const as = (login: string) =>
      send("/api/access/self", { headers: { "tailscale-user-login": login } });
    expect(await as("Alice@Example.com")).toMatchObject({
      status: 200,
      body: { subject: { kind: "operator", operatorId: operatorLogin } },
    });
    expect((await as("eve@example.com")).status).toBe(401);
  });

  test("rotation replaces the token and the old one stops after the grace period", async () => {
    const file = path.join(directory, "token");
    const first = await runAccessAdmin(
      ["issue", "--runner", "three"],
      store,
      now,
    );
    writeFileSync(file, first, { mode: 0o600 });
    const client = createAccessClient({
      baseUrl: base,
      env: { FACTORY_ACCESS_TOKEN_FILE: file },
    });
    const start = now;
    const at = (hours: number) => {
      now = new Date(start.getTime() + hours * 3_600_000);
      return now;
    };
    expect(await client.rotateIfDue(at(1))).toBe(false);
    expect(await client.rotateIfDue(at(12))).toBe(true);
    const second = readFileSync(file, "utf8").trim();
    expect(second).not.toBe(first);
    const self = (token: string) => send("/api/access/self", { token });
    expect((await self(first)).status).toBe(200);
    at(12.1);
    expect((await self(first)).body.reason).toBe("revoked-token");
    expect((await self(second)).status).toBe(200);

    const firstId = first.split("_")[1]!;
    await runAccessAdmin(["revoke", firstId], store, now);
    expect((await self(second)).body.reason).toBe("revoked-token");
    at(48);
    expect((await self(tokens.one!)).body.reason).toBe("expired-token");
    now = start;
  });

  test("no secret is stored, listed or logged", async () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...parts: unknown[]) => void warnings.push(parts.join(" "));
    try {
      await send("/api/runs/claim", {
        token: tokens.one,
        body: { runnerId: "two" },
      });
      await send("/api/runs", { token: `${tokens.one!.slice(0, -1)}!` });
    } finally {
      console.warn = warn;
    }
    expect(warnings.length).toBe(2);
    const dump = ["access_tokens", "operations", "events", "runners"]
      .map((table) =>
        execFileSync(
          "psql",
          [
            "-h",
            "/tmp",
            "-d",
            database,
            "-qAtc",
            `SELECT row_to_json(t) FROM ${table} t`,
          ],
          { encoding: "utf8" },
        ),
      )
      .join("\n");
    expect(dump).toContain("token_hash");
    const listed = JSON.stringify(
      (await send("/api/access/tokens", { token: tokens.human })).body,
    );
    expect(listed).not.toContain("tokenHash");
    for (const token of Object.values(tokens))
      for (const text of [dump, listed, warnings.join("\n")])
        expect(text).not.toContain(token.split("_").slice(2).join("_"));
  });
});
