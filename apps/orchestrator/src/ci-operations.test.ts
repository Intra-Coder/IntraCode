import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const database = `sf_ci_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string) =>
  execFileSync("psql", ["-h", "/tmp", "-d", "postgres", "-qAtc", sql]);
const COMMIT = "c".repeat(40);
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;
/** Seconds of each execution that the GitHub server reports, by branch. */
const durations: Record<string, number[]> = {};
let firstId = 0;

const github = Bun.serve({
  port: 0,
  fetch(request) {
    const url = new URL(request.url);
    const [, runId] = /runs\/(\d+)\/jobs$/.exec(url.pathname) ?? [];
    if (runId) {
      const seconds = Number(runId) % 1_000;
      return Response.json({
        jobs: [
          {
            id: 1,
            name: "tests",
            conclusion: "success",
            created_at: "2026-12-01T00:00:00Z",
            started_at: "2026-12-01T00:00:00Z",
            completed_at: new Date(
              Date.UTC(2026, 11, 1) + seconds * 1_000,
            ).toISOString(),
          },
        ],
      });
    }
    if (!url.pathname.endsWith("/actions/workflows/ci.yml/runs"))
      return Response.json([]);
    const branch = url.searchParams.get("branch")!;
    return Response.json({
      workflow_runs: (durations[branch] ?? []).map((seconds) => ({
        id: (firstId += 1_000) + seconds,
        head_sha: COMMIT,
        run_started_at: "2026-12-01T00:00:00Z",
        conclusion: "success",
      })),
    });
  },
});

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

const operate = (kind: string, input: Record<string, unknown>) =>
  call("/api/operations", {
    kind,
    projectId: "shop",
    actor: { id: "alice", surface: "api" },
    confirmation: { confirmed: true, by: "alice" },
    input,
  });
const open = (over: Record<string, unknown> = {}) =>
  operate("open-ci-experiment", {
    pipeline: "ci.yml",
    metric: "wallSeconds",
    hypothesis: "split the tests in two jobs",
    ...over,
  });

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
    github: {
      repository: "acme/shop",
      allowedLabels: ["implement"],
      taskMapping: { implement: "implement" },
    },
  } as any);
  handler = createOrchestratorFetch(store, {
    FACTORY_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
  });
});

afterAll(async () => {
  github.stop(true);
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

test("a faster change stays and keeps both measurements", async () => {
  durations.dev = [100, 101, 99];
  expect(await open()).toMatchObject({
    status: 409,
    body: { operation: { decision: "blocked" } },
  });
  durations.dev = [100, 101, 99, 102, 98];
  const opened = await open();
  expect(opened).toMatchObject({ status: 201, body: { samples: 5 } });
  expect((await open()).body.error).toContain("already has an open experiment");

  durations["ci/split"] = [60, 61, 59, 62, 58];
  const closed = await operate("close-ci-experiment", {
    experimentId: opened.body.experimentId,
    commit: COMMIT,
    ref: "ci/split",
  });
  expect(closed).toMatchObject({
    status: 201,
    body: { choice: "ci-experiment-accepted", revertRunId: null, reasons: [] },
  });
  const [stored] = (await call("/api/ci/experiments?projectId=shop")).body;
  expect(stored).toMatchObject({
    commit: COMMIT,
    openedBy: "alice",
    verdict: { verdict: "accepted", change: -0.4 },
  });
  expect(stored.baseline).toHaveLength(5);
  expect(stored.candidate).toHaveLength(5);
  expect(
    (await call("/api/ci/report?projectId=shop&workflow=ci.yml")).body.median
      .wallSeconds,
  ).toBe(100);
});

test("a refused change becomes a Run that reverts exactly its commit", async () => {
  const measured = (wall: number, index: number) => ({
    id: `local-${wall}-${index}`,
    commit: COMMIT,
    startedAt: "2026-12-01T00:00:00Z",
    conclusion: "success",
    wallSeconds: wall,
    runnerSeconds: wall,
    checks: { tests: wall },
    tests: 100,
  });
  const baseline = [100, 100, 100, 100, 100].map(measured);
  const opened = await open({ samples: { entries: baseline } });
  const { experimentId } = opened.body;
  const close = (entries: unknown[], commit = COMMIT) =>
    operate("close-ci-experiment", {
      experimentId,
      commit,
      samples: { entries },
    });
  expect((await close(baseline)).body.error).toContain(
    "executions of the baseline",
  );
  expect((await close(baseline, "abc")).body.error).toContain("full SHA");

  const closed = await close(
    [50, 50, 50, 50, 50].map((wall, index) => ({
      ...measured(wall, index),
      tests: 80,
    })),
  );
  expect(closed).toMatchObject({
    status: 201,
    body: {
      choice: "ci-experiment-rejected",
      reasons: ["tests went from 100 to 80"],
    },
  });
  const run = await store.getRun(closed.body.revertRunId);
  expect(run).toMatchObject({
    task: "implement",
    ticketRef: `ci-experiment:${experimentId}`,
  });
  expect(run!.prompt).toContain(COMMIT);
  expect((await close([])).body.error).toContain("no open experiment");
});
