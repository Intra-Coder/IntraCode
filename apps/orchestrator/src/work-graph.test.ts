import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import type { GitHubClientAdapter, GitHubIssue } from "@software-factory/github";
import { FactoryStore } from "@software-factory/store";
import { pollGitHubProjects } from "./github-intake";
import { createOrchestratorFetch } from "./server";

const database = `sf_graph_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string) =>
  execFileSync("psql", ["-h", "/tmp", "-d", "postgres", "-qAtc", sql]);
const repository = "acme/shop";
const ref = (number: number) => `issue:${repository}#${number}`;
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
    github: {
      repository,
      allowedLabels: ["implement"],
      taskMapping: { implement: "implement" },
    },
  } as any);
  handler = createOrchestratorFetch(store, {});
});

afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

const operate = (kind: string, input: Record<string, unknown>) =>
  call("/api/operations", {
    kind,
    projectId: "shop",
    actor: { id: "alice", surface: "api" },
    input: { reason: "fixture", ...input },
  });
const graph = async () => (await call("/api/projects/shop/work-graph")).body;

test("a person edits the graph through audited operations", async () => {
  expect(
    await operate("set-work-dependency", { blocked: ref(2), blocker: ref(1) }),
  ).toMatchObject({
    status: 201,
    body: { choice: "dependency-added", operation: { actor: { id: "alice" } } },
  });
  expect(
    await operate("set-work-dependency", { blocked: ref(1), blocker: ref(2) }),
  ).toMatchObject({
    status: 409,
    body: { decision: "blocked", error: expect.stringContaining("cycle") },
  });
  expect((await graph()).criticalPath).toEqual([ref(1), ref(2)]);
  await operate("set-work-completion", { ref: ref(1) });
  expect((await graph()).criticalPath).toEqual([ref(2)]);
  await operate("set-work-completion", { ref: ref(1), done: false });
  await operate("set-work-dependency", {
    blocked: ref(2),
    blocker: ref(1),
    present: false,
  });
  expect((await graph()).nodes).toEqual([]);
  const audited = (await call("/api/operations?projectId=shop")).body;
  expect(audited).toHaveLength(5);
  expect((await call("/api/projects/none/work-graph")).status).toBe(404);
});

test("polling GitHub learns blockers before the Run can be claimed", async () => {
  const issue = (number: number, body: string): GitHubIssue => ({
    id: String(number),
    number,
    title: `Issue ${number}`,
    body,
    state: "open",
    author: "alice",
    labels: ["implement"],
    createdAt: "2026-01-01T12:00:00Z",
  });
  let open = [issue(11, "Blocked by: #10"), issue(10, "")];
  const adapter = {
    listIssues: async () => open,
    getAuthorPermission: async () => "write",
    readIssueHistories: async (ids: readonly string[]) =>
      new Map(
        ids.map((id) => [
          id,
          { changes: [], labeledAt: { implement: "2026-01-01T12:00:00Z" } },
        ]),
      ),
    isIssueCompleted: async ({ number }: { number: number }) => number === 10,
  } as unknown as GitHubClientAdapter;
  const order: string[] = [];
  const intake = {
    acceptTrigger: async (input: { issueNumber: number }) => {
      const { nodes } = await store.getWorkGraph("shop");
      const node = nodes.find((entry) => entry.ref === ref(input.issueNumber));
      order.push(`${input.issueNumber}:${node?.eligible ?? true}`);
      return { status: "accepted", triggerId: "t", runId: null };
    },
    recordIgnored: async () => {},
  } as any;
  await pollGitHubProjects(store, adapter, intake, "shop");
  expect(order).toEqual(["10:true", "11:false"]);
  open = [open[0]!];
  await pollGitHubProjects(store, adapter, intake, "shop");
  expect(order.at(-1)).toBe("11:true");
});
