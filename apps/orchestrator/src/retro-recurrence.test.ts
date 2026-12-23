import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const database = `sf_recur_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, target = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", target, "-qAtc", sql], {
    encoding: "utf8",
  }).trim();
const SECRET = "o cliente reclamou do frete";
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;

async function call(pathname: string, body?: unknown) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method: body === undefined ? "GET" : "POST",
      headers: body === undefined ? {} : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}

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
    policy: { autonomy: 2 },
  });
  handler = createOrchestratorFetch(store, {});
  await call("/api/maintenance/limits", {
    projectId: "shop",
    budgetUsd: 10,
    maxConcurrentRuns: 1,
  });
});

afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

const createRun = async () =>
  (
    await store.createRun({
      projectId: "shop",
      task: "implement",
      ticketRef: "#1",
      prompt: SECRET,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    })
  ).id;
const propose = () =>
  call("/api/retro-proposals", {
    projectId: "shop",
    trigger: { kind: "sample", sampleSize: 5 },
  });

test("the proposal names what repeats, in which Runs, and waits for a person", async () => {
  const stuck: string[] = [];
  for (let index = 0; index < 5; index += 1) stuck.push(await createRun());
  const failing = stuck.slice(0, 2);
  const fail = (runs: string[]) =>
    psql(
      `UPDATE runs SET status = 'blocked', error = '${SECRET}',
         result = '{"reason":"verification-failed","detail":"${SECRET}"}'
       WHERE id::text IN (${runs.map((id) => `'${id}'`).join(",")})`,
      database,
    );
  fail(failing);
  // Two Runs may be chance, and nothing was delivered: nothing to propose.
  expect((await propose()).body.reason).toBe("no-samples");

  fail(stuck.slice(0, 4));
  const runsBefore = psql("SELECT count(*) FROM runs", database);
  const { status, body: proposal } = await propose();
  expect(status).toBe(201);
  expect(proposal).toMatchObject({
    status: "pending",
    authorizesEffect: false,
    expectedMetric: { metric: "recurrenceRate", baseline: 0.8, target: 0.4 },
    evidence: [
      {
        kind: "recurrence",
        task: "implement",
        troubleKind: "run-blocked",
        cause: "verification-failed",
        runIds: stuck.slice(0, 4).sort(),
        runsInPeriod: 5,
      },
    ],
  });
  expect(proposal.problem).toContain("verification-failed em 4 de 5 Runs");
  expect(JSON.stringify(proposal)).not.toContain(SECRET);
  expect(psql("SELECT count(*) FROM runs", database)).toBe(runsBefore);

  const decided = await call("/api/operations", {
    kind: "decide-retro-proposal",
    projectId: "shop",
    actor: { id: "ana", surface: "api" },
    confirmation: { confirmed: true, by: "ana" },
    input: {
      proposalId: proposal.id,
      decision: "accept",
      reason: "vale corrigir",
    },
  });
  expect(decided.status).toBe(201);
  const [run] = (await store.listRuns()).filter(
    ({ ticketRef }) => ticketRef === `retro-proposal:${proposal.id}`,
  );
  // Whoever does the work can open every Run behind the proposal.
  for (const id of stuck.slice(0, 4)) expect(run!.prompt).toContain(id);
  expect(run!.prompt).toContain("baseline=80.0% target=40.0%");
});
