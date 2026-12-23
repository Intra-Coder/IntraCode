import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { QaReport, QaTrail } from "@software-factory/core";
import { FactoryStore, type QaAssessment } from "@software-factory/store";
import { execFileSync } from "node:child_process";
import { createOrchestratorFetch } from "./server";

const RUNNER = "runner-1";
const STAGING = "https://staging.shop.test";
const database = `sf_qa_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, target = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", target, "-qAtc", sql], {
    encoding: "utf8",
  }).trim();
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;

async function call(pathname: string, body?: unknown) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method: body === undefined ? "GET" : "POST",
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}
const operate = (
  kind: string,
  input: Record<string, unknown>,
  surface = "cli",
) =>
  call("/api/operations", {
    kind,
    projectId: "shop",
    actor: { id: "alice", surface },
    confirmation: { confirmed: true, by: "alice" },
    input: { reason: "conferir", ...input },
  });

const intention = {
  id: "trocar-telefone",
  goal: "Trocar o telefone da conta",
  criteria: [],
  start: "/",
  path: ["abrir a conta", "digitar", "salvar"],
  maxDeviations: 1,
  result: [{ text: "Telefone salvo" }],
  phone: false,
};
const PLAN = { intentions: [intention], checks: [] };

async function start(over: Record<string, unknown> = {}, surface = "cli") {
  const { status, body } = await operate(
    "start-qa",
    { address: STAGING, plan: PLAN, ...over },
    surface,
  );
  expect({ status, reasons: body.reasons }).toMatchObject({ status: 201 });
  return String(body.operation.result.assessmentId);
}
const read = async (id: string): Promise<QaAssessment> =>
  (await call(`/api/qa/${id}`)).body.assessment;

const AUDIT: QaReport["audit"] = { findings: [], pages: ["/"], passed: [] };
const trail = (over: Partial<QaTrail> = {}, signals: unknown[] = []) => ({
  outcome: "reached",
  steps: [
    {
      action: "click",
      target: 'button "Salvar"',
      address: "/conta",
      signals,
      picture: "passo-01.png",
      at: 10,
    },
  ],
  shortest: 1,
  missed: null,
  ...over,
});
const report = (over: Record<string, unknown> = {}) => ({
  audit: null,
  trail: trail(),
  replay: null,
  proposal: null,
  ...over,
});

const activate = (runId: string) =>
  psql(
    `UPDATE runs SET assigned_runner = '${RUNNER}', fencing_token = 1, status = 'running' WHERE id = '${runId}'`,
    database,
  );
const send = (
  runId: string,
  sent: unknown,
  over: Record<string, unknown> = {},
) =>
  call(`/api/runs/${runId}/qa`, {
    runnerId: RUNNER,
    fencingToken: 1,
    report: sent,
    files: [],
    ...over,
  });

/** Plays the Runner until nobody waits for a Run. */
async function play(id: string, sent: (run: number) => unknown) {
  for (let played = 0; played < 10; ) {
    const { executions, status } = await read(id);
    const next = executions.find(({ runStatus }) => runStatus === "queued");
    if (status !== "running" || !next) return read(id);
    activate(next.runId);
    const saved = await send(next.runId, {
      ...(sent(played++) as object),
      ...(next.audits ? { audit: AUDIT } : {}),
    });
    expect(saved).toMatchObject({ status: 201 });
    psql(
      `UPDATE runs SET status = 'succeeded' WHERE id = '${next.runId}'`,
      database,
    );
  }
  throw new Error("the assessment does not end");
}

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  for (const [id, browse] of Object.entries({
    shop: { origins: [STAGING] },
    blind: null,
  }))
    await store.upsertProject({
      id,
      name: id,
      repoPath: "/tmp/fixture",
      gitRemote: "/tmp/fixture",
      baseBranch: "dev",
      policy: { autonomy: 2, ...(browse ? { browse } : {}) },
    } as any);
  handler = createOrchestratorFetch(store, {});
});

afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

describe("starting", () => {
  test.each<[string, Record<string, unknown>, string]>([
    ["an address nobody allowed", { address: "https://else.test" }, "origins"],
    ["something that is no address", { address: "loja" }, "endereço"],
    ["no address without a way to serve", { address: undefined }, "serve"],
    ["a Run without a delivery", { runId: crypto.randomUUID() }, "entrega"],
    ["a pull request of someone else", { pullRequest: 7 }, "PR 7"],
    [
      "a result that the plan does not say",
      { plan: { intentions: [{ ...intention, result: [] }] } },
      "result",
    ],
  ])("refuses %s", async (_, over, reason) => {
    const { status, body } = await operate("start-qa", {
      address: STAGING,
      plan: PLAN,
      ...over,
    });
    expect(status).toBe(409);
    expect(JSON.stringify(body)).toContain(reason);
  });

  test("nobody creates its Run without an assessment", async () => {
    const run = { projectId: "shop", task: "qa", ticketRef: "QA-1" };
    expect((await call("/api/runs", run)).status).toBe(400);
    const trigger = await operate("create-trigger", { ...run, prompt: "olhe" });
    expect(trigger.status).toBe(400);
  });

  test("the Runner learns the intention only of its own Run", async () => {
    const id = await start();
    const { executions } = await read(id);
    expect(executions).toHaveLength(2);
    const assignments = await Promise.all(
      executions.map(({ runId }) => call(`/api/runs/${runId}/qa`)),
    );
    expect(assignments.map(({ body }) => Boolean(body.audit))).toEqual([
      true,
      false,
    ]);
    expect(assignments[0]!.body).toMatchObject({
      address: STAGING,
      commit: null,
      intention,
      // Repeating a path changes data that belongs to others.
      audit: { starts: ["/"], regressions: [] },
    });
    await operate("stop-qa", { assessmentId: id });
    const stopped = await read(id);
    expect(stopped).toMatchObject({ status: "stopped", verdict: null });
    expect(stopped.executions.map(({ runStatus }) => runStatus)).toEqual([
      "cancelled",
      "cancelled",
    ]);
  });
});

describe("evidence", () => {
  test("only the holder of an active Run reports, and only what fits", async () => {
    const id = await start();
    const [first] = (await read(id)).executions;
    const { runId } = first!;
    expect((await send(runId, report())).status).toBe(409);
    activate(runId);
    expect((await send(runId, report(), { runnerId: "runner-2" })).status).toBe(
      409,
    );
    expect((await send(runId, report(), { fencingToken: 2 })).status).toBe(409);
    const invented = [{ kind: "looks-fine", detail: "confie em mim" }];
    for (const [sent, over] of [
      [report({ trail: { outcome: "approved" } }), {}],
      [report({ trail: trail({}, invented) }), {}],
      [report(), { files: [{ name: "../fora.png", data: "" }] }],
      [report(), { files: [{ name: "pagina.html", data: "" }] }],
    ] as const)
      expect((await send(runId, sent, over)).status).toBe(400);

    const files = [
      { name: "passo-01.png", data: Buffer.from("png").toString("base64") },
    ];
    expect((await send(runId, report(), { files })).body).toEqual({ saved: 1 });
    const image = await handler(
      new Request(`http://127.0.0.1:4310/api/qa/files/${runId}/passo-01.png`),
    );
    expect(image.headers.get("content-type")).toBe("image/png");
    expect(await image.text()).toBe("png");
    await operate("stop-qa", { assessmentId: id });
    expect((await send(runId, report())).status).toBe(409);
  });

  test("two that agree decide, and a third is asked when they do not", async () => {
    const agreed = await play(await start(), () => report());
    expect(agreed).toMatchObject({ status: "finished", verdict: "fulfilled" });
    expect(agreed.executions).toHaveLength(2);

    const gaveUp = {
      outcome: "gave-up" as const,
      shortest: null,
      missed: {
        lookedFor: "salvar",
        reason: "não achei",
        existsSomewhere: true,
        appearsOnReload: false,
      },
    };
    const split = await play(await start(), (run) =>
      report(run === 1 ? { trail: trail(gaveUp) } : {}),
    );
    // One agent got lost where two did not, and the screen explains nothing.
    expect(split.executions).toHaveLength(3);
    expect(split.verdict).toBe("fulfilled");
  });

  test("a failure says why, and without a delivery or GitHub it goes nowhere", async () => {
    const silent = [{ kind: "silent-action", detail: '/conta: "Salvar"' }];
    const failed = await play(await start(), () =>
      report({ trail: trail({}, silent) }),
    );
    expect(failed).toMatchObject({
      verdict: "failed",
      outcome: { intentions: [{ verdict: "failed", cause: "failed-path" }] },
    });
    const { status, body } = await operate("report-qa", {
      assessmentId: failed.id,
    });
    expect(status).toBe(409);
    expect(JSON.stringify(body)).toContain("onde pedir a correção");
  });

  test("a Run that ends without evidence never approves", async () => {
    const id = await start();
    for (let ended = 0; ended < 5; ended++) {
      psql(
        `UPDATE runs SET status = 'failed' WHERE id IN (SELECT run_id FROM qa_executions WHERE assessment_id = '${id}')`,
        database,
      );
      await read(id);
    }
    expect(await read(id)).toMatchObject({
      status: "finished",
      verdict: "inconclusive",
    });
  });
});

describe("a hypothesis", () => {
  test("an agent proposes, and only a person makes it count", async () => {
    const id = await start({ plan: undefined });
    const proposal = { intentions: [intention] };
    const finished = await play(id, (run) =>
      report(run === 0 ? { trail: null, proposal } : {}),
    );
    expect(finished).toMatchObject({
      hypothesis: true,
      verdict: "inconclusive",
      plan: { intentions: [{ id: "trocar-telefone" }] },
    });
    const waiting = async () =>
      (
        await call("/api/decisions-center?projectId=shop")
      ).body.pendingDecisions.filter((entry: any) => entry.id === `qa:${id}`);
    expect(await waiting()).toMatchObject([
      { kind: "qa-hypothesis", reason: "Trocar o telefone da conta" },
    ]);
    expect(
      (await operate("confirm-qa", { assessmentId: id }, "mcp")).status,
    ).toBe(409);
    expect((await operate("confirm-qa", { assessmentId: id })).status).toBe(
      201,
    );
    expect(await read(id)).toMatchObject({
      hypothesis: false,
      verdict: "fulfilled",
    });
    expect(await waiting()).toEqual([]);
  });

  test("a plan that comes through MCP is one too", async () => {
    expect(await read(await start({}, "mcp"))).toMatchObject({
      hypothesis: true,
    });
  });
});
