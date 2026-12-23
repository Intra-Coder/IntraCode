import { expect, test } from "bun:test";
import { createGitHubHttpAdapter } from "../index";

test("a workflow execution becomes one measurement", async () => {
  const at = (seconds: number) =>
    new Date(Date.UTC(2026, 11, 1) + seconds * 1_000).toISOString();
  const step = (name: string, from: number, to: number) => ({
    name,
    started_at: at(from),
    completed_at: at(to),
  });
  const queries: string[] = [];
  const responses: Record<string, unknown> = {
    "/repos/acme/app/actions/workflows/ci.yml/runs": {
      workflow_runs: [
        {
          id: 7,
          run_attempt: 2,
          head_sha: "a".repeat(40),
          run_started_at: at(0),
          conclusion: "timed_out",
        },
      ],
    },
    "/repos/acme/app/actions/runs/7/jobs": {
      jobs: [
        {
          id: 70,
          name: "types",
          conclusion: "success",
          created_at: at(0),
          started_at: at(4),
          completed_at: at(34),
          steps: [step("Set up job", 4, 6), step("bun run typecheck", 6, 34)],
        },
        {
          id: 71,
          name: "tests",
          conclusion: "timed_out",
          created_at: at(0),
          started_at: at(9),
          completed_at: at(69),
          steps: [step("Checkout", 9, 12), step("Run tests", 12, 69)],
        },
        { id: 72, name: "release", conclusion: "skipped" },
      ],
    },
    "/repos/acme/app/check-runs/71/annotations": [
      { title: "factory-ci", message: "tests=40 cache=hit" },
      { title: "other", message: "tests=999" },
    ],
  };
  using server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      queries.push(url.search);
      return Response.json(responses[url.pathname] ?? []);
    },
  });
  const samples = await createGitHubHttpAdapter({
    baseUrl: `http://127.0.0.1:${server.port}`,
  }).readWorkflowSamples!({
    repository: "acme/app",
    workflow: "ci.yml",
    branch: "dev",
    limit: 20,
  });
  expect(queries[0]).toBe("?branch=dev&status=completed&per_page=20");
  expect(samples).toEqual([
    {
      id: "7.2",
      commit: "a".repeat(40),
      startedAt: at(0),
      conclusion: "failure",
      wallSeconds: 65,
      runnerSeconds: 90,
      queueSeconds: 9,
      setupSeconds: 5,
      cacheHit: true,
      checks: { types: 30, tests: 60 },
      tests: 40,
    },
  ]);
});
