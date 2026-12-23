import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_CAPACITY_POLICY } from "@software-factory/core";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const database = `sf_panel_http_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, db = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", db, "-qAtc", sql]);
const ORIGIN = "http://127.0.0.1:4310";
const directory = mkdtempSync(join(tmpdir(), "sf-panel-http-"));
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;

const get = (path: string, init?: RequestInit) =>
  handler(new Request(`${ORIGIN}${path}`, init));
const operate = async (
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
) => {
  const response = await get("/api/operations", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({
      projectId: "shop",
      actor: { id: "ana", surface: "web" },
      ...body,
    }),
  });
  return { status: response.status, body: await response.json() };
};
const createRun = () =>
  store.createRun({
    projectId: "shop",
    task: "explore",
    ticketRef: "#7",
    prompt: "x",
    requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
  });

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  await store.upsertProject({
    id: "shop",
    name: "Shop",
    repoPath: directory,
    gitRemote: "local",
    baseBranch: "dev",
    policy: { autonomy: 2, allowedModels: ["a/cheap#low", "a/strong#high"] },
  });
  await store.registerRunner({
    id: "r1",
    name: "r1",
    kind: "dedicated",
    host: "h1",
    workspaceRoot: "/srv/r1",
    profile: "p",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
  });
  handler = createOrchestratorFetch(store, {
    FACTORY_WEB_DIR: join(directory, "web"),
  });
});
afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
  rmSync(directory, { recursive: true, force: true });
});

test("a page of the Orchestrator may write, another site may not", async () => {
  const graph = {
    kind: "set-work-dependency",
    input: { blocked: "issue:a/b#2", blocker: "issue:a/b#1", reason: "ordem" },
  };
  expect((await operate(graph, { origin: ORIGIN })).status).toBe(201);
  for (const origin of ["https://evil.test", "http://127.0.0.1:9", "null"])
    expect((await operate(graph, { origin })).status).toBe(403);
  // Tailscale Serve ends TLS, so only the scheme differs from the listener's.
  expect(
    (await operate(graph, { origin: ORIGIN.replace("http", "https") })).status,
  ).toBe(201);
});

test("a Trigger can fix the Runner and one of the allowed models", async () => {
  const trigger = (input: Record<string, unknown>) =>
    operate({
      kind: "create-trigger",
      input: { task: "explore", ticketRef: "#8", ...input },
    });
  const created = await trigger({ runnerId: "r1", model: "a/strong#high" });
  expect(created.status).toBeLessThan(300);
  const [run] = await store.listRuns(1);
  expect(run).toMatchObject({
    ticketRef: "#8",
    dispatch: { runnerId: "r1", model: "a/strong#high" },
  });
  const refused = await trigger({ model: "b/forbidden#high" });
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(JSON.stringify(refused.body)).toContain("not allowed by the project");
});

test("cancel needs confirmation, and a refusal keeps the Run", async () => {
  const { id } = await createRun();
  const cancel = { kind: "cancel-run", input: { runId: id, reason: "erro" } };
  expect((await operate(cancel)).status).toBeGreaterThanOrEqual(400);
  expect((await store.getRun(id))?.status).toBe("queued");
  const confirmed = await operate({
    ...cancel,
    confirmation: { confirmed: true, by: "ana" },
  });
  expect(confirmed.status).toBe(201);
  expect((await store.getRun(id))?.status).toBe("cancelled");
  // Without a project the operation takes the one of its Run.
  const unknown = await operate({ ...cancel, projectId: undefined });
  expect(unknown.body.operation.projectId).toBe("shop");
  const redirect = await operate({
    kind: "redirect-run",
    input: { runId: id, runnerId: "r1", reason: "carga" },
  });
  expect(redirect.status).toBeGreaterThanOrEqual(400);
});

test("the event stream resumes after the last event the client saw", async () => {
  const { id } = await createRun();
  const { lastId } = await store.listEventsAfter({});
  await store.addEvent(id, "panel.one", { n: 1 });
  await store.addEvent(id, "panel.two", { n: 2 });
  const abort = new AbortController();
  const response = await get(`/api/stream?runId=${id}&after=${lastId}`, {
    signal: abort.signal,
  });
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  const reader = response
    .body!.pipeThrough(new TextDecoderStream())
    .getReader();
  let text = "";
  while (!text.includes("panel.two")) text += (await reader.read()).value;
  abort.abort();
  await reader.cancel();
  expect(text.indexOf("panel.one")).toBeLessThan(text.indexOf("panel.two"));
  expect(text).not.toContain("run.created");
  expect((await get("/api/stream?after=x")).status).toBe(400);
});

test("a diff comes from the commits of the delivery, with secrets removed", async () => {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t.invalid",
        "-C",
        directory,
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "-qb", "dev");
  writeFileSync(join(directory, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-qm", "base");
  const baseCommit = git("rev-parse", "HEAD");
  const secret = `ghp_${"a1B2".repeat(9)}`;
  writeFileSync(join(directory, "a.txt"), `two ${secret}\n`);
  git("commit", "-qam", "change");
  const { id } = await createRun();
  expect((await get(`/api/runs/${id}/diff`)).status).toBe(404);
  psql(
    `UPDATE runs SET result = '${JSON.stringify({ baseCommit, commitSha: git("rev-parse", "HEAD") })}' WHERE id = '${id}'`,
    database,
  );
  const diff = await (await get(`/api/runs/${id}/diff`)).json();
  expect(diff).toMatchObject({
    source: "git",
    files: [{ path: "a.txt", additions: 1, deletions: 1 }],
  });
  expect(diff.files[0].patch).toContain("+two");
  expect(JSON.stringify(diff)).not.toContain(secret);
});

test("without a build the panel says how to make one", async () => {
  const response = await get("/");
  expect(response.status).toBe(503);
  expect(await response.text()).toContain("web:build");
  expect((await get("/assets/..%2Findex.html")).status).toBe(404);
});

test("every Run of a work carries the name that a person gave it", async () => {
  const work = (task: "implement" | "automated-review", prompt: string) =>
    store.createRun({
      projectId: "shop",
      task,
      ticketRef: "acme/shop#41",
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
  const { id } = await work(
    "implement",
    "# Mostrar o frete no pedido\n\nAntes do pagamento.",
  );
  const review = await work("automated-review", "Task automated-review.");
  const listed = (await (await get("/api/runs")).json()) as {
    id: string;
    title: string;
  }[];
  for (const run of [id, review.id])
    expect(listed.find((entry) => entry.id === run)?.title).toBe(
      "Mostrar o frete no pedido",
    );
  const detail = await (await get(`/api/runs/${review.id}`)).json();
  expect(detail.run.title).toBe("Mostrar o frete no pedido");
  // Without a text of its own, the reference is all there is.
  const plain = await store.createRun({
    projectId: "shop",
    task: "automated-review",
    ticketRef: "acme/shop#42",
    prompt: "Task automated-review.",
    requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
  });
  expect((await (await get(`/api/runs/${plain.id}`)).json()).run.title).toBe(
    "acme/shop#42",
  );
});
