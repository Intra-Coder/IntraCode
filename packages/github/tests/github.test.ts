import { describe, expect, test } from "bun:test";
import {
  createGitHubHttpAdapter,
  parseGitHubProjectConfig,
  pollGitHub,
  renderBlockedComment,
  validateGitHubProjectConfig,
  type AcceptedTriggerInput,
  type GitHubAdapter,
  type GitHubIntake,
  type GitHubIssue,
} from "../index";

function createMemoryIntake() {
  const triggers = new Map<
    string,
    AcceptedTriggerInput & { id: string; status: string; runId: string | null }
  >();
  const runs: Array<Record<string, unknown>> = [];
  const events: Array<{ type: string; data: Record<string, unknown> }> = [];
  const intake: GitHubIntake = {
    async acceptTrigger(input) {
      const existing = triggers.get(input.identity);
      if (existing) {
        events.push({
          type: "trigger.deduplicated",
          data: {
            triggerId: existing.id,
            runId: existing.runId,
            identity: input.identity,
          },
        });
        return {
          status: "deduplicated",
          triggerId: existing.id,
          runId: existing.runId,
        };
      }
      const id = `trigger-${triggers.size + 1}`;
      const runId = `run-${runs.length + 1}`;
      triggers.set(input.identity, {
        ...input,
        id,
        status: "accepted",
        runId,
      });
      runs.push({
        id: runId,
        triggerId: id,
        projectId: input.projectId,
        task: input.task,
        ticketRef: input.run.ticketRef,
        prompt: input.run.prompt,
        issueNumber: input.issueNumber,
        issueId: input.issueId,
        issueRepository: input.repository,
        issueAuthor: input.issueAuthor,
      });
      events.push({
        type: "trigger.accepted",
        data: { triggerId: id, runId, identity: input.identity },
      });
      return { status: "accepted", triggerId: id, runId };
    },
    async recordIgnored(input) {
      events.push({
        type: "trigger.ignored",
        data: input as unknown as Record<string, unknown>,
      });
    },
    async acceptResponse() {
      return { status: "ignored", reason: "unexpected human response" };
    },
  };
  return { intake, triggers, runs, events };
}

const AT = "2026-01-01T12:00:00Z";

/** Every label applied once and no text changed since. */
const untouched = async (ids: readonly string[]) =>
  new Map(
    ids.map((id) => [
      id,
      { changes: [], labeledAt: { "factory:explore": AT } },
    ]),
  );

const permissions: Record<string, "admin" | "write" | "read"> = {
  alice: "admin",
  bob: "write",
  carol: "write",
  dave: "write",
  erin: "write",
  reader: "read",
};

function fixtureAdapter(issues: GitHubIssue[]) {
  const calls: string[] = [];
  const adapter: GitHubAdapter = {
    async listIssues(repository) {
      calls.push(repository);
      return issues;
    },
    async getAuthorPermission({ login }) {
      if (login === "offline") throw new Error("GitHub API request failed");
      return permissions[login] ?? "none";
    },
    readIssueHistories: untouched,
  };
  return { adapter, calls };
}

const issue: GitHubIssue = {
  id: "I_fixture_1",
  number: 7,
  title: "Investigar fluxo",
  body: "Detalhes do trabalho.",
  state: "open",
  author: "alice",
  labels: ["factory:explore"],
  createdAt: AT,
  comments: [],
};

const project = {
  id: "project-1",
  github: {
    repository: "acme/app",
    allowedLabels: ["factory:explore"],
    allowedCommands: ["/sf explore"],
    taskMapping: {
      "factory:explore": "explore",
      "/sf explore": "explore",
    },
  },
};

describe("github polling", () => {
  test("creates Issue→Trigger→Run from an allowed label", async () => {
    const { intake, triggers, runs, events } = createMemoryIntake();
    const { adapter, calls } = fixtureAdapter([issue]);

    const result = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    expect(result.accepted).toBe(1);
    expect(result.deduplicated).toBe(0);
    expect(result.ignored).toBe(0);
    expect(calls).toEqual(["acme/app"]);
    expect(triggers.size).toBe(1);
    const trigger = [...triggers.values()][0]!;
    expect(trigger.repository).toBe("acme/app");
    expect(trigger.issueNumber).toBe(7);
    expect(trigger.issueId).toBe("I_fixture_1");
    expect(trigger.issueAuthor).toBe("alice");
    expect(trigger.eventType).toBe("label");
    expect(trigger.labelOrCommand).toBe("factory:explore");
    expect(trigger.task).toBe("explore");
    expect(trigger.author).toBe("alice");
    expect(trigger.identity).toContain("acme/app#7:label:");
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      triggerId: trigger.id,
      issueNumber: 7,
      issueId: "I_fixture_1",
      issueRepository: "acme/app",
      issueAuthor: "alice",
      task: "explore",
      prompt: "Investigar fluxo\n\nDetalhes do trabalho.",
    });
    expect(events.map((event) => event.type)).toEqual(["trigger.accepted"]);
  });

  test("propagates the deterministic multidimensional classification with the Run payload", async () => {
    const { intake, triggers } = createMemoryIntake();
    const { adapter } = fixtureAdapter([issue]);

    await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    const trigger = [...triggers.values()][0]!;
    const classification = trigger.run.classification;
    expect(classification).toBeDefined();
    expect(Object.keys(classification!.dimensions)).toHaveLength(10);
    expect(classification!.recommendation.source).toBe("deterministic");
    expect(trigger.run.modelTier).toBe(classification!.recommendedModelTier);
    for (const dimension of Object.values(classification!.dimensions)) {
      expect(dimension.reasons.length).toBeGreaterThan(0);
    }
  });

  test("deduplicates reprocessed polling by stable identity and versions by observed state", async () => {
    const { intake, triggers, runs, events } = createMemoryIntake();
    let appliedAt = AT;
    const issues: GitHubIssue[] = [issue];
    const adapter: GitHubAdapter = {
      async listIssues() {
        return issues;
      },
      async readIssueHistories(ids) {
        const labeledAt = { "factory:explore": appliedAt };
        return new Map(ids.map((id) => [id, { changes: [], labeledAt }]));
      },
    };

    const first = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    const second = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    expect(first.accepted).toBe(1);
    expect(second.accepted).toBe(0);
    expect(second.deduplicated).toBe(1);
    expect(triggers.size).toBe(1);
    expect(runs).toHaveLength(1);
    expect(events.map((event) => event.type)).toEqual([
      "trigger.accepted",
      "trigger.deduplicated",
    ]);
    const identity = [...triggers.keys()][0]!;
    expect(identity).toMatch(/^acme\/app#7:label:[0-9a-f]{64}$/);

    issues[0] = {
      ...issue,
      comments: [
        { id: "comment-1", author: "bob", body: "comentário ordinário", createdAt: AT },
      ],
    };
    const commented = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(commented.accepted).toBe(0);
    expect(commented.deduplicated).toBe(1);
    expect(triggers.size).toBe(1);
    expect(runs).toHaveLength(1);

    issues[0] = { ...issue, body: "Estado observado mudou." };
    appliedAt = "2026-01-01T12:05:00Z";
    const third = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(third.accepted).toBe(1);
    expect(triggers.size).toBe(2);
    expect(runs).toHaveLength(2);
    expect([...triggers.keys()][1]).not.toBe(identity);
  });

  test("ignores labels and commands outside project policy and records sanitized events", async () => {
    const { intake, triggers, runs, events } = createMemoryIntake();
    const { adapter } = fixtureAdapter([
      {
        ...issue,
        id: "I_fixture_2",
        number: 8,
        labels: ["factory:deploy"],
        body: "",
      },
      {
        ...issue,
        id: "I_fixture_3",
        number: 9,
        labels: [],
        body: "/deploy production",
      },
    ]);

    const result = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    expect(result.accepted).toBe(0);
    expect(result.ignored).toBe(2);
    expect(triggers.size).toBe(0);
    expect(runs).toHaveLength(0);
    expect(events.map((event) => event.type)).toEqual([
      "trigger.ignored",
      "trigger.ignored",
    ]);
    const ignored = events.map((event) => event.data);
    expect(ignored[0]).toMatchObject({
      projectId: "project-1",
      repository: "acme/app",
      issueNumber: 8,
      issueId: "I_fixture_2",
      issueAuthor: "alice",
      eventType: "label",
      labelOrCommand: "factory:deploy",
      author: "alice",
      reason: "label not allowed",
    });
    expect(ignored[1]).toMatchObject({
      issueNumber: 9,
      issueId: "I_fixture_3",
      eventType: "command",
      labelOrCommand: "/deploy",
      reason: "command not allowed",
    });
  });

  test("routes allowed commands to mapped Tasks with the command author", async () => {
    const { intake, triggers, runs } = createMemoryIntake();
    const { adapter } = fixtureAdapter([
      {
        ...issue,
        id: "I_fixture_4",
        number: 10,
        labels: [],
        body: "Trabalho pedido",
        author: "dave",
        comments: [
          { id: "comment-1", author: "erin", body: "/sf explore com contexto", createdAt: AT },
        ],
      },
    ]);

    const result = await pollGitHub({
      projects: [
        {
          id: "project-1",
          github: {
            ...project.github,
            allowedLabels: [],
            allowedCommands: ["/sf explore"],
            taskMapping: { "/sf explore": "decompose" },
          },
        },
      ],
      adapter,
      intake,
    });

    expect(result.accepted).toBe(1);
    const trigger = [...triggers.values()][0]!;
    expect(trigger).toMatchObject({
      eventType: "command",
      labelOrCommand: "/sf explore",
      task: "decompose",
      author: "erin",
      issueAuthor: "dave",
    });
    expect(runs[0]).toMatchObject({
      task: "decompose",
      ticketRef: "acme/app#10",
      issueNumber: 10,
      issueId: "I_fixture_4",
    });
  });

  test("ignores factory-authored structured comments for commands and identity", async () => {
    const { intake, triggers, runs } = createMemoryIntake();
    const { adapter } = fixtureAdapter([
      {
        ...issue,
        comments: [
          {
            id: "c1",
            createdAt: AT,
            author: "factory-bot",
            body: "<!-- software-factory:decomposition run=run-1 -->\n/sf explore automatico",
          },
        ],
      },
    ]);

    const result = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    expect(result.accepted).toBe(1);
    expect(triggers.size).toBe(1);
    const trigger = [...triggers.values()][0]!;
    expect(trigger.eventType).toBe("label");
    expect(trigger.labelOrCommand).toBe("factory:explore");
    expect(runs).toHaveLength(1);
  });

  test("validates project GitHub policy configuration", () => {
    const valid = validateGitHubProjectConfig({
      repository: "acme/app",
      allowedLabels: ["factory:explore"],
      allowedCommands: ["/sf explore"],
      taskMapping: {
        "factory:explore": "explore",
        "/sf explore": "decompose",
      },
    });
    expect(valid.ok).toBe(true);

    expect(
      validateGitHubProjectConfig({
        repository: "not-a-repo",
        allowedLabels: [],
        allowedCommands: [],
        taskMapping: {},
      }).ok,
    ).toBe(false);
    expect(
      validateGitHubProjectConfig({
        repository: "acme/app",
        allowedLabels: ["factory:explore"],
        allowedCommands: [],
        taskMapping: {},
      }).ok,
    ).toBe(false);
    expect(
      validateGitHubProjectConfig({
        repository: "acme/app",
        allowedLabels: ["factory:explore"],
        allowedCommands: [],
        taskMapping: { "factory:explore": "deploy-to-prod" },
      }).ok,
    ).toBe(false);
    const normalized = validateGitHubProjectConfig({
      repository: "acme/app",
      allowedLabels: [" factory:explore "],
      allowedCommands: [],
      taskMapping: { " factory:explore ": "explore" },
    });
    expect(normalized.ok).toBe(true);
    if (normalized.ok)
      expect(normalized.config.taskMapping).toEqual({
        "factory:explore": "explore",
      });
    expect(
      validateGitHubProjectConfig({
        repository: "acme/app",
        allowedLabels: ["factory:explore"],
        allowedCommands: [],
        taskMapping: { "   ": "explore", "factory:explore": "explore" },
      }).ok,
    ).toBe(false);
    expect(
      validateGitHubProjectConfig({
        repository: "acme/app",
        allowedLabels: ["factory:explore"],
        allowedCommands: [],
        taskMapping: {
          "factory:explore": "explore",
          " factory:explore ": "explore",
        },
      }).ok,
    ).toBe(false);
    expect(parseGitHubProjectConfig(null)).toBeNull();
  });

  test("HTTP adapter polls a fixture GitHub server and never leaks the token", async () => {
    const seen: { authorization: string | null } = { authorization: null };
    let fail = false;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        seen.authorization = request.headers.get("authorization");
        if (fail) return new Response("boom", { status: 500 });
        if (url.pathname === "/repos/acme/app/issues") {
          return Response.json([
            {
              id: 70,
              node_id: "I_7",
              number: 7,
              title: "Investigar",
              body: "Corpo",
              state: "open",
              user: { login: "alice" },
              labels: [{ name: "factory:explore" }],
              created_at: AT,
              comments: 1,
            },
            {
              id: 71,
              node_id: "PR_8",
              number: 8,
              title: "Pull request",
              body: "",
              state: "open",
              user: { login: "bob" },
              labels: [],
              comments: 0,
              pull_request: { url: "https://example.invalid" },
            },
          ]);
        }
        if (url.pathname === "/repos/acme/app/issues/7/comments") {
          return Response.json([
            {
              id: 900,
              created_at: AT,
              user: { login: "erin" },
              body: "/sf explore com contexto",
            },
          ]);
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const adapter = createGitHubHttpAdapter({
        baseUrl: `http://127.0.0.1:${server.port}`,
        token: "super-secret-token",
      });
      const issues = await adapter.listIssues("acme/app");
      expect(seen.authorization).toBe("Bearer super-secret-token");
      expect(issues).toEqual([
        {
          id: "I_7",
          number: 7,
          title: "Investigar",
          body: "Corpo",
          state: "open",
          author: "alice",
          labels: ["factory:explore"],
          createdAt: AT,
          comments: [
            { id: "900", author: "erin", body: "/sf explore com contexto", createdAt: AT },
          ],
        },
      ]);

      fail = true;
      let message = "";
      try {
        await adapter.listIssues("acme/app");
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("GitHub");
      expect(message).not.toContain("super-secret-token");
    } finally {
      server.stop(true);
    }
  });

  test("reads every page of issues and comments", async () => {
    const comments = Array.from({ length: 101 }, (_, index) => ({
      id: index + 1,
      created_at: AT,
      user: { login: "erin" },
      body: index === 100 ? "/sf explore" : "ordinário",
    }));
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        const url = new URL(request.url);
        const page = Number(url.searchParams.get("page") ?? 1);
        const size = Number(url.searchParams.get("per_page") ?? 30);
        const slice = <T>(entries: T[]) =>
          Response.json(entries.slice((page - 1) * size, page * size));
        if (url.pathname === "/repos/acme/app/issues")
          return slice([
            {
              number: 7,
              node_id: "I_7",
              title: "Investigar",
              body: "",
              state: "open",
              user: { login: "alice" },
              labels: [],
              comments: comments.length,
            },
          ]);
        if (url.pathname === "/repos/acme/app/issues/7/comments")
          return slice(comments);
        if (url.pathname === "/repos/acme/app/collaborators/erin/permission")
          return Response.json({ permission: "write" });
        if (url.pathname === "/graphql")
          return Response.json({ data: { nodes: [{ id: "I_7" }] } });
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const adapter = createGitHubHttpAdapter({
        baseUrl: `http://127.0.0.1:${server.port}`,
      });
      const listed = await adapter.listIssueComments!({
        repository: "acme/app",
        issueNumber: 7,
      });
      expect(listed).toHaveLength(101);
      expect(
        await adapter.getAuthorPermission!({
          repository: "acme/app",
          login: "unknown",
        }),
      ).toBeNull();
      const { intake } = createMemoryIntake();
      const result = await pollGitHub({ projects: [project], adapter, intake });
      expect(result.accepted).toBe(1);
      expect(result.outcomes[0]).toMatchObject({
        eventType: "command",
        author: "erin",
      });
    } finally {
      server.stop(true);
    }
  });
});

describe("github author authorization", () => {
  const command = (author: string, id = author) => ({
    id,
    author,
    body: "/sf explore",
    createdAt: AT,
  });
  const poll = async (
    observed: Partial<GitHubIssue>,
    options: { authorizedAuthors?: string[]; adapter?: GitHubAdapter } = {},
  ) => {
    const memory = createMemoryIntake();
    const result = await pollGitHub({
      projects: [
        {
          ...project,
          github: {
            ...project.github,
            ...(options.authorizedAuthors
              ? { authorizedAuthors: options.authorizedAuthors }
              : {}),
          },
        },
      ],
      adapter:
        options.adapter ??
        fixtureAdapter([{ ...issue, labels: [], ...observed }]).adapter,
      intake: memory.intake,
    });
    return { ...memory, result };
  };

  test.each([
    ["stranger", "author not authorized: stranger"],
    ["reader", "author not authorized: reader"],
    ["offline", "author permission unconfirmed: offline"],
  ])("refuses a command commented by %s", async (author, reason) => {
    const { result, runs, triggers, events } = await poll({
      comments: [command(author)],
    });
    expect(result).toMatchObject({ accepted: 0, ignored: 1 });
    expect(runs).toHaveLength(0);
    expect(triggers.size).toBe(0);
    expect(events).toEqual([
      {
        type: "trigger.ignored",
        data: expect.objectContaining({ author, reason }),
      },
    ]);
  });

  test("refuses a command in the body of an unauthorized author's issue", async () => {
    const { result, runs } = await poll({
      author: "stranger",
      body: "/sf explore",
    });
    expect(result).toMatchObject({ accepted: 0, ignored: 1 });
    expect(runs).toHaveLength(0);
  });

  test("a refused author does not hide the same command from an authorized one", async () => {
    const { result, triggers } = await poll({
      comments: [command("stranger"), command("bob")],
    });
    expect(result).toMatchObject({ accepted: 1, ignored: 1 });
    expect([...triggers.values()][0]!.author).toBe("bob");
  });

  test("the project allowlist replaces the repository permission", async () => {
    const options = { authorizedAuthors: ["Stranger"] };
    expect(
      (await poll({ comments: [command("stranger")] }, options)).result.accepted,
    ).toBe(1);
    expect(
      (await poll({ comments: [command("alice")] }, options)).result.accepted,
    ).toBe(0);
  });

  test("an adapter that cannot confirm permissions refuses commands", async () => {
    const { result } = await poll(
      {},
      {
        adapter: {
          async listIssues() {
            return [{ ...issue, labels: [], comments: [command("alice")] }];
          },
        },
      },
    );
    expect(result.accepted).toBe(0);
    expect(result.outcomes[0]!.reason).toBe(
      "author permission unconfirmed: alice",
    );
  });

  test("refuses a human response from an unauthorized author", async () => {
    const blocked = {
      id: "blocked",
      createdAt: AT,
      author: "factory-bot",
      body: renderBlockedComment({
        runId: crypto.randomUUID(),
        task: "explore",
        reason: "capacity exhausted",
        inspectUrl: "http://127.0.0.1:4310/api/runs/x",
      }),
    };
    const { result, events } = await poll({
      comments: [blocked, { id: "r", author: "stranger", body: "Continue.", createdAt: AT }],
    });
    expect(result).toMatchObject({ accepted: 0, ignored: 1 });
    expect(events[0]).toMatchObject({
      type: "trigger.ignored",
      data: {
        eventType: "response",
        reason: "author not authorized: stranger",
      },
    });
  });
});
