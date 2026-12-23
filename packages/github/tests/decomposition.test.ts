import { describe, expect, test } from "bun:test";
import {
  computeTriggerIdentity,
  createGitHubHttpAdapter,
  parseGitHubProjectConfig,
  publishDecomposition,
  renderDecompositionComment,
  validateGitHubProjectConfig,
  type GitHubPublisher,
  type DecompositionPublishSlice,
} from "../index";

const slices: DecompositionPublishSlice[] = [
  {
    key: "S1",
    title: "Entrada",
    description: "Criar leitura da entrada.",
    dependencies: [],
    readinessCriteria: ["teste da entrada passa"],
  },
  {
    key: "S2",
    title: "Saída",
    description: "Criar renderização da saída.",
    dependencies: ["S1"],
    readinessCriteria: ["teste da saída passa", "documentação atualizada"],
  },
];

function fixturePublisher() {
  const calls: Array<{ type: string; input: any }> = [];
  let issueId = 500;
  let commentId = 900;
  let failIssueTitle: string | null = null;
  const publisher: GitHubPublisher = {
    async createIssue(input) {
      if (failIssueTitle && input.title.includes(failIssueTitle))
        throw new Error("GitHub API request failed (502)");
      calls.push({ type: "createIssue", input });
      issueId += 1;
      return { id: issueId, number: issueId };
    },
    async linkSubIssue(input) {
      calls.push({ type: "linkSubIssue", input });
    },
    async createComment(input) {
      calls.push({ type: "createComment", input });
      commentId += 1;
      return { id: String(commentId) };
    },
  };
  return {
    publisher,
    calls,
    setFailIssueTitle(title: string | null) {
      failIssueTitle = title;
    },
  };
}

describe("decomposition GitHub policy", () => {
  test("validates publishDecomposition mode with none as default", () => {
    const base = {
      repository: "acme/app",
      allowedLabels: ["factory:decompose"],
      allowedCommands: [],
      taskMapping: { "factory:decompose": "decompose" },
    };
    expect(parseGitHubProjectConfig(base)?.publishDecomposition).toBe("none");
    expect(
      validateGitHubProjectConfig({
        ...base,
        publishDecomposition: "comment",
      }),
    ).toMatchObject({ ok: true });
    expect(
      validateGitHubProjectConfig({
        ...base,
        publishDecomposition: "sub-issues",
      }),
    ).toMatchObject({ ok: true });
    expect(
      validateGitHubProjectConfig({
        ...base,
        publishDecomposition: "auto-merge",
      }).ok,
    ).toBe(false);
  });

  test("factory-authored structured comments do not change trigger identity", () => {
    const issue = {
      id: "I_7",
      number: 7,
      title: "Dividir trabalho",
      body: "Separar em partes.",
      state: "open" as const,
      author: "alice",
      labels: ["factory:decompose"],
      createdAt: "2026-01-01T12:00:00Z",
      comments: [],
    };
    const before = computeTriggerIdentity({
      repository: "acme/app",
      issue,
      eventType: "label",
      labelOrCommand: "factory:decompose",
    });
    const after = computeTriggerIdentity({
      repository: "acme/app",
      issue: {
        ...issue,
        comments: [
          {
            id: "c1",
            createdAt: "2026-01-01T12:00:00Z",
            author: "factory-bot",
            body: "<!-- software-factory:decomposition run=run-1 -->\n## Recortes propostos",
          },
        ],
      },
      eventType: "label",
      labelOrCommand: "factory:decompose",
    });
    expect(after).toEqual(before);
  });
});

describe("decomposition publication", () => {
  test("renders a structured comment with slices, dependencies and readiness criteria", () => {
    const comment = renderDecompositionComment({
      repository: "acme/app",
      issueNumber: 7,
      runId: "run-1",
      slices,
    });
    expect(comment).toContain("<!-- software-factory:decomposition run=run-1 -->");
    expect(comment).toContain("acme/app#7");
    expect(comment).toContain("### S1 — Entrada");
    expect(comment).toContain("### S2 — Saída");
    expect(comment).toContain("Dependências: S1");
    expect(comment).toContain("teste da saída passa");
    expect(comment).toContain("documentação atualizada");
  });

  test("publishes structured comment when policy mode is comment", async () => {
    const { publisher, calls } = fixturePublisher();
    const result = await publishDecomposition({
      mode: "comment",
      publisher,
      repository: "acme/app",
      issueNumber: 7,
      runId: "run-1",
      slices,
    });
    expect(result).toMatchObject({ mode: "comment", status: "published" });
    expect(result.commentId).toBeTruthy();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      type: "createComment",
      input: { repository: "acme/app", issueNumber: 7 },
    });
    const body = String(calls[0]!.input.body);
    expect(body).toContain("S1");
    expect(body).toContain("S2");
    expect(body).toContain("teste da entrada passa");
    expect(body).toContain("Dependências: S1");
  });

  test("skips publication when policy mode is none", async () => {
    const { publisher, calls } = fixturePublisher();
    const result = await publishDecomposition({
      mode: "none",
      publisher,
      repository: "acme/app",
      issueNumber: 7,
      runId: "run-1",
      slices,
    });
    expect(result).toEqual({ mode: "none", status: "skipped" });
    expect(calls).toHaveLength(0);
  });

  test("creates and links sub-Issues and resumes partial publication idempotently", async () => {
    const { publisher, calls, setFailIssueTitle } = fixturePublisher();
    const persisted = new Map<string, DecompositionPublishSlice>();
    for (const slice of slices) persisted.set(slice.key, { ...slice });
    const hooks = {
      async onIssueCreated(key: string, issue: { id: number; number: number }) {
        const slice = persisted.get(key)!;
        slice.githubIssueNumber = issue.number;
        slice.githubIssueId = String(issue.id);
      },
      async onSubIssueLinked(key: string) {
        persisted.get(key)!.githubLinkedAt = new Date().toISOString();
      },
    };
    setFailIssueTitle("[S2]");
    await expect(
      publishDecomposition({
        mode: "sub-issues",
        publisher,
        repository: "acme/app",
        issueNumber: 7,
        runId: "run-1",
        slices: [...persisted.values()],
        ...hooks,
      }),
    ).rejects.toThrow("502");
    expect(calls.filter((call) => call.type === "createIssue")).toHaveLength(1);
    expect(
      calls.filter((call) => call.type === "linkSubIssue"),
    ).toHaveLength(1);
    const firstIssue = calls.find((call) => call.type === "createIssue");
    expect(firstIssue?.input.title).toBe("[S1] Entrada");
    expect(String(firstIssue?.input.body)).toContain("Part of acme/app#7");
    expect(String(firstIssue?.input.body)).toContain("run-1");
    expect(String(firstIssue?.input.body)).toContain("teste da entrada passa");
    expect(calls.find((call) => call.type === "linkSubIssue")?.input).toEqual({
      repository: "acme/app",
      parentNumber: 7,
      subIssueId: 501,
    });

    calls.length = 0;
    setFailIssueTitle(null);
    const retried = await publishDecomposition({
      mode: "sub-issues",
      publisher,
      repository: "acme/app",
      issueNumber: 7,
      runId: "run-1",
      slices: [...persisted.values()],
      ...hooks,
    });
    expect(retried.status).toBe("published");
    expect(
      calls.filter((call) => call.type === "createIssue").map((call) => call.input.title),
    ).toEqual(["[S2] Saída"]);
    expect(calls.filter((call) => call.type === "linkSubIssue")).toHaveLength(1);
    const secondIssue = calls.find((call) => call.type === "createIssue");
    expect(String(secondIssue?.input.body)).toContain("S1");
    expect(String(secondIssue?.input.body)).toContain("Dependências");

    calls.length = 0;
    await publishDecomposition({
      mode: "sub-issues",
      publisher,
      repository: "acme/app",
      issueNumber: 7,
      runId: "run-1",
      slices: [...persisted.values()],
      ...hooks,
    });
    expect(calls).toHaveLength(0);
  });

  test("HTTP adapter writes Issues, comments and sub-Issue links without leaking token", async () => {
    const requests: Array<{
      method: string;
      path: string;
      auth: string | null;
      body: unknown;
    }> = [];
    let fail = false;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        const body = request.method === "POST" ? await request.json() : null;
        requests.push({
          method: request.method,
          path: url.pathname,
          auth: request.headers.get("authorization"),
          body,
        });
        if (fail) return new Response("boom", { status: 500 });
        if (request.method === "POST" && url.pathname === "/repos/acme/app/issues")
          return Response.json({ id: 501, node_id: "I_501", number: 12 });
        if (
          request.method === "POST" &&
          url.pathname === "/repos/acme/app/issues/7/comments"
        )
          return Response.json({ id: 901 });
        if (
          request.method === "POST" &&
          url.pathname === "/repos/acme/app/issues/7/sub_issues"
        )
          return Response.json({ ok: true });
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const adapter = createGitHubHttpAdapter({
        baseUrl: `http://127.0.0.1:${server.port}`,
        token: "super-secret-token",
      });
      expect(
        await adapter.createIssue({
          repository: "acme/app",
          title: "[S1] Entrada",
          body: "corpo",
        }),
      ).toEqual({ id: 501, number: 12 });
      expect(
        await adapter.createComment({
          repository: "acme/app",
          issueNumber: 7,
          body: "comentário",
        }),
      ).toEqual({ id: "901" });
      await adapter.linkSubIssue({
        repository: "acme/app",
        parentNumber: 7,
        subIssueId: 501,
      });
      expect(requests.map((request) => request.path)).toEqual([
        "/repos/acme/app/issues",
        "/repos/acme/app/issues/7/comments",
        "/repos/acme/app/issues/7/sub_issues",
      ]);
      expect(requests.every((request) => request.auth === "Bearer super-secret-token")).toBe(true);
      expect(requests[0]?.body).toEqual({
        title: "[S1] Entrada",
        body: "corpo",
      });
      expect(requests[2]?.body).toEqual({ sub_issue_id: 501 });

      fail = true;
      await expect(
        adapter.createComment({
          repository: "acme/app",
          issueNumber: 7,
          body: "comentário",
        }),
      ).rejects.toThrow("GitHub API request failed (500)");
      try {
        await adapter.createIssue({
          repository: "acme/app",
          title: "x",
          body: "y",
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        expect(message).not.toContain("super-secret-token");
      }
    } finally {
      server.stop(true);
    }
  });
});
