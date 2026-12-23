import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { DEFAULT_CAPACITY_POLICY } from "@software-factory/core";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const database = `sf_self_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string) =>
  execFileSync("psql", ["-h", "/tmp", "-d", "postgres", "-qAtc", sql]);
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;

async function post(pathname: string, body: unknown) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  const answer = (await response.json()) as any;
  if (!response.ok) throw new Error(`${pathname}: ${answer.error}`);
  return answer;
}

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  handler = createOrchestratorFetch(store, {});
});

afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

const register = (id: string, repoPath: string) =>
  post("/api/projects", {
    id,
    name: id,
    repoPath,
    gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model#low"],
      allowedRunnerProfiles: ["p"],
    },
  });

/** Queues a read-only Run and asks for it as a healthy Runner. */
async function claimRun(projectId: string) {
  const run = await store.createRun({
    projectId,
    task: "explore",
    ticketRef: "#1",
    prompt: "x",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  const identity = {
    id: `runner-${run.id}`,
    name: "one",
    kind: "dedicated",
    host: `host-${run.id}`,
    workspaceRoot: "/srv/one",
  };
  await post("/api/runners", {
    ...identity,
    profile: "p",
    capabilities: { tasks: ["explore"] },
    measurementLimits: [],
    margins: DEFAULT_CAPACITY_POLICY,
  });
  await post("/api/runners/heartbeat", {
    ...identity,
    totalDiskMb: 100_000,
    freeDiskMb: 90_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 24_000,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0.1,
    load5: 0.1,
    load15: 0.1,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    reconciled: true,
  });
  const offered = await post("/api/runs/claim", { runnerId: identity.id });
  return { offered, run: (await store.getRun(run.id))! };
}

test("IntraCode works on itself only within a budget", async () => {
  await register("factory", "/srv/software-factory-dev");
  const refused = await claimRun("factory");
  expect(refused.offered).toBeNull();
  expect(refused.run).toMatchObject({
    status: "blocked",
    result: { reason: "self-maintenance-budget-unconfigured" },
  });

  await post("/api/budgets", {
    scope: "project",
    scopeId: "factory",
    limitUsd: 5,
  });
  const allowed = await claimRun("factory");
  expect(allowed.offered.run.id).toBe(allowed.run.id);
});

test("and never from the checkout it would change", async () => {
  await register("running", path.resolve(import.meta.dir, "../../.."));
  await post("/api/budgets", {
    scope: "project",
    scopeId: "running",
    limitUsd: 5,
  });
  const { offered, run } = await claimRun("running");
  expect(offered).toBeNull();
  expect(run.result?.reason).toBe("self-maintenance-checkout-in-use");
});
