import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, statSync } from "node:fs";
import { sealSecret, type SecretValue } from "@software-factory/vault/seal";
import { type RunnerClient, RunnerClientError } from "./client";
import { openRunGateway } from "./run-gateway";

const tool = {
  name: "mailpit_search",
  action: "mailpit.search",
  description: "",
  inputSchema: {},
};
const open = (client: Partial<RunnerClient>) =>
  openRunGateway({
    client: client as RunnerClient,
    runId: "run-1",
    runnerId: "runner-1",
    fenced: (body) => ({ ...body, fencingToken: 7 }),
  });

test("the socket speaks only for its Run and ends with it", async () => {
  const posts: unknown[] = [];
  const gateway = (await open({
    get: async () => ({ tools: [tool], secrets: [] }) as never,
    post: async (path: string, body: unknown) => {
      posts.push([path, body]);
      if (posts.length > 1)
        throw new RunnerClientError(
          "POST /api/x failed (403): a concessão foi revogada",
          403,
        );
      return { ok: true } as never;
    },
  }))!;
  const send = (path: string, body: unknown) =>
    fetch(`http://runner${path}`, {
      unix: gateway.socket,
      method: "POST",
      body: JSON.stringify(body),
    });
  expect(statSync(gateway.directory).mode & 0o077).toBe(0);
  const forged = {
    action: "mailpit.search",
    environment: "test",
    args: { query: "x" },
    runnerId: "runner-2",
    fencingToken: 99,
    extra: true,
  };
  expect((await send("/call", forged)).status).toBe(200);
  expect(posts).toEqual([
    [
      "/api/runs/run-1/integration-calls",
      {
        action: "mailpit.search",
        environment: "test",
        args: { query: "x" },
        runnerId: "runner-1",
        fencingToken: 7,
      },
    ],
  ]);
  const refused = await send("/call", forged);
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({ error: "a concessão foi revogada" });
  expect((await send("/api/operations", {})).status).toBe(404);
  await gateway[Symbol.asyncDispose]();
  expect(existsSync(gateway.directory)).toBe(false);
});

test("without a grant, or a vault, a Run stays as it was", async () => {
  expect(
    await open({ get: async () => ({ tools: [], secrets: [] }) as never }),
  ).toBeNull();
  expect(
    await open({
      get: async () => {
        throw new RunnerClientError("GET failed (404): not found", 404);
      },
    }),
  ).toBeNull();
});

test("a socket left by a killed Runner is collected, a live one is not", async () => {
  const granted = {
    get: async () => ({ tools: [tool], secrets: [] }) as never,
  };
  const dead = mkdtempSync("/tmp/sf-run-");
  const child = Bun.spawn([
    process.execPath,
    "-e",
    `Bun.serve({ unix: ${JSON.stringify(`${dead}/gateway.sock`)}, fetch: () => new Response() }); console.log("up"); await Bun.sleep(60000)`,
  ]);
  await child.stdout.getReader().read();
  await using live = (await open(granted))!;
  expect(existsSync(dead)).toBe(true);
  child.kill("SIGKILL");
  await child.exited;
  await using other = (await open(granted))!;
  expect(existsSync(dead)).toBe(false);
  expect(existsSync(live.socket) && existsSync(other.socket)).toBe(true);
});

test("only the project's processes get its variables, asked each time", async () => {
  const binding = (name: string, kind: "variable" | "credential") => ({
    projectId: "shop",
    environment: "test",
    name,
    kind,
    integration: null,
    origins: ["worktree:"],
  });
  const values: Record<string, SecretValue> = {
    DATABASE_URL: { value: "canario/banco 1" },
    "dona-da-loja": { username: "dona@example.test", password: "canario-2" },
  };
  const secrets = [
    binding("DATABASE_URL", "variable"),
    binding("dona-da-loja", "credential"),
  ];
  const asked: Record<string, unknown>[] = [];
  let revoked = false;
  await using gateway = (await open({
    get: async () =>
      ({
        tools: [],
        secrets: [],
        variables: { MODE: "demo" },
        processSecrets: secrets,
      }) as never,
    post: async (_path: string, body: any) => {
      asked.push(body);
      if (revoked)
        throw new RunnerClientError(
          "POST /api/x failed (403): a concessão foi revogada",
          403,
        );
      return (await sealSecret(
        body.recipient,
        secrets.find(({ name }) => name === body.name)!,
        values[body.name]!,
      )) as never;
    },
  }))!;
  const project = gateway.project!;
  expect(project.names).toEqual([
    "MODE",
    "DATABASE_URL",
    "SEED_DONA_DA_LOJA_USERNAME",
    "SEED_DONA_DA_LOJA_PASSWORD",
  ]);
  expect(project.hidden()).toEqual([]);
  const send = () =>
    fetch("http://runner/environment", {
      unix: gateway.socket,
      method: "POST",
      body: "{}",
    });
  expect(await (await send()).json()).toEqual({
    environment: {
      MODE: "demo",
      DATABASE_URL: "canario/banco 1",
      SEED_DONA_DA_LOJA_USERNAME: "dona@example.test",
      SEED_DONA_DA_LOJA_PASSWORD: "canario-2",
    },
    hidden: ["canario/banco 1", "canario-2"],
  });
  expect(asked[0]).toMatchObject({
    action: "process",
    origin: "worktree:",
    runnerId: "runner-1",
    fencingToken: 7,
  });
  // A new key for each delivery.
  expect(asked[0]!.recipient).not.toBe(asked[1]!.recipient);
  revoked = true;
  const refused = await send();
  expect(refused.status).toBe(403);
  expect(await refused.json()).toEqual({
    error: "DATABASE_URL: a concessão foi revogada",
  });
  // What was opened before is still hidden after the revocation.
  expect(project.redact("url canario%2Fbanco+1, dona@example.test")).toBe(
    "url [oculto], dona@example.test",
  );
  // Only what a delivery adds can publish a value.
  expect(project.isIn("+const url = 'canario/banco 1'")).toBe(true);
  expect(project.isIn("-const url = 'canario/banco 1'\n+const url = 1")).toBe(
    false,
  );
});
