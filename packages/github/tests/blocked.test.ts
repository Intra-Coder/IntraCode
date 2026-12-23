import { describe, expect, test } from "bun:test";
import {
  computeResponseTriggerIdentity,
  parseBlockedComment,
  pollGitHub,
  renderBlockedComment,
  type GitHubAdapter,
  type GitHubIntake,
  type GitHubIssue,
  type HumanResponseInput,
} from "../index";

function createResponseIntake() {
  const triggers = new Map<string, { id: string; runId: string | null }>();
  const runs: Array<Record<string, unknown>> = [];
  const responses = new Map<
    string,
    HumanResponseInput & { id: string; runId: string }
  >();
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
      triggers.set(input.identity, { id, runId });
      runs.push({
        id: runId,
        triggerId: id,
        task: input.task,
        issueNumber: input.issueNumber,
        issueId: input.issueId,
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
    async acceptResponse(input) {
      const existing = responses.get(input.identity);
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
      const id = `response-trigger-${responses.size + 1}`;
      const runId = `run-${runs.length + 1}`;
      const record = { ...input, id, runId };
      responses.set(input.identity, record);
      runs.push({
        id: runId,
        triggerId: id,
        previousRunId: input.previousRunId,
        lineageKind: "human-response",
        prompt: `original\n\nHuman response:\n${input.response}`,
        issueNumber: input.issueNumber,
        issueId: input.issueId,
      });
      events.push({
        type: "trigger.accepted",
        data: { triggerId: id, runId, identity: input.identity },
      });
      return { status: "accepted", triggerId: id, runId };
    },
  };
  return { intake, triggers, runs, responses, events };
}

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

const AT = "2026-01-01T12:00:00Z";
const untouched = async (ids: readonly string[]) =>
  new Map(
    ids.map((id) => [
      id,
      { changes: [], labeledAt: { "factory:explore": AT } },
    ]),
  );

describe("blocked GitHub comments and human responses", () => {
  test("renders a marked blocked comment with reason and inspection link", () => {
    const runId = crypto.randomUUID();
    const body = renderBlockedComment({
      runId,
      task: "explore",
      reason: "capacity exhausted",
      inspectUrl: `http://127.0.0.1:4310/api/runs/${runId}`,
    });

    expect(body.startsWith("<!-- software-factory:blocked ")).toBe(true);
    expect(body).toContain(`run=${runId}`);
    expect(body).toContain("task=explore");
    expect(body).toContain("capacity exhausted");
    expect(body).toContain(`http://127.0.0.1:4310/api/runs/${runId}`);
    expect(parseBlockedComment(body)).toEqual({ runId, task: "explore" });
    expect(parseBlockedComment("regular human comment")).toBeNull();
    expect(
      parseBlockedComment(
        "<!-- software-factory:blocked run=not-a-run task=explore -->",
      ),
    ).toBeNull();
    expect(
      parseBlockedComment(
        `<!-- software-factory:blocked run=${runId} task=deploy -->`,
      ),
    ).toBeNull();
  });

  test("computes stable response trigger identities for issue and non-issue runs", () => {
    const first = computeResponseTriggerIdentity({
      repository: "acme/app",
      issueNumber: 7,
      previousRunId: "run-1",
      response: "  Continue\r\na investigação.  ",
    });
    const second = computeResponseTriggerIdentity({
      repository: "acme/app",
      issueNumber: 7,
      previousRunId: "run-1",
      response: "Continue\na investigação.",
    });
    const otherRun = computeResponseTriggerIdentity({
      repository: "acme/app",
      issueNumber: 7,
      previousRunId: "run-2",
      response: "Continue\na investigação.",
    });

    expect(first.identity).toBe(second.identity);
    expect(first.digest).toBe(second.digest);
    expect(first.identity).toMatch(/^acme\/app#7:response:[0-9a-f]{64}$/);
    expect(first.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(otherRun.identity).not.toBe(first.identity);

    const local = computeResponseTriggerIdentity({
      repository: null,
      issueNumber: null,
      previousRunId: "run-1",
      response: "Continue",
    });
    expect(local.identity).toMatch(/^run:run-1:response:[0-9a-f]{64}$/);
  });

  test("polls a human comment after a blocked marker as a deduplicated response trigger without retriggering the label", async () => {
    const runId = crypto.randomUUID();
    const issue: GitHubIssue = {
      id: "I_7",
      number: 7,
      title: "Investigar fluxo",
      body: "Detalhes do trabalho.",
      state: "open",
      author: "alice",
      createdAt: AT,
      labels: ["factory:explore"],
      comments: [
        { id: "c0", author: "alice", body: "contexto inicial", createdAt: AT },
        { id: "c1", author: "bob", body: "comentário anterior ao bloqueio", createdAt: AT },
      ],
    };
    const adapter: GitHubAdapter = {
      async listIssues() {
        return [issue];
      },
      async getAuthorPermission() {
        return "write";
      },
      readIssueHistories: untouched,
    };
    const { intake, triggers, runs, responses, events } =
      createResponseIntake();

    const first = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(first.accepted).toBe(1);
    expect(triggers.size).toBe(1);
    expect(responses.size).toBe(0);

    issue.comments = [
      ...(issue.comments ?? []),
      {
        createdAt: AT,
        id: "factory-blocked",
        author: "factory-bot",
        body: renderBlockedComment({
          runId,
          task: "explore",
          reason: "capacity exhausted",
          inspectUrl: `http://127.0.0.1:4310/api/runs/${runId}`,
        }),
      },
      {
        createdAt: AT,
        id: "human-1",
        author: "erin",
        body: "Continue a investigação.",
      },
    ];
    const second = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(second.accepted).toBe(1);
    expect(second.deduplicated).toBe(1);
    expect(triggers.size).toBe(1);
    expect(responses.size).toBe(1);
    expect(runs).toHaveLength(2);
    const response = [...responses.values()][0]!;
    expect(response).toMatchObject({
      projectId: "project-1",
      repository: "acme/app",
      issueNumber: 7,
      issueId: "I_7",
      issueAuthor: "alice",
      previousRunId: runId,
      response: "Continue a investigação.",
      author: "erin",
    });
    expect(response.identity).toMatch(/^acme\/app#7:response:/);
    expect(second.outcomes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          eventType: "response",
          labelOrCommand: "human-response",
          task: "explore",
          author: "erin",
          outcome: "accepted",
          triggerId: response.id,
          runId: response.runId,
        }),
      ]),
    );
    const acceptedEvent = events.find(
      (event) =>
        event.type === "trigger.accepted" &&
        event.data.runId === response.runId,
    );
    expect(acceptedEvent).toBeDefined();

    const third = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(third.accepted).toBe(0);
    expect(third.deduplicated).toBe(2);
    expect(triggers.size).toBe(1);
    expect(responses.size).toBe(1);
    expect(runs).toHaveLength(2);

    issue.comments = [
      ...(issue.comments ?? []),
      {
        createdAt: AT,
        id: "human-2",
        author: "erin",
        body: "Continue a investigação.",
      },
    ];
    const fourth = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });
    expect(fourth.accepted).toBe(0);
    expect(fourth.deduplicated).toBe(2);
    expect(responses.size).toBe(1);
    expect(runs).toHaveLength(2);
  });

  test("does not treat commands after a blocked marker as human responses", async () => {
    const runId = crypto.randomUUID();
    const issue: GitHubIssue = {
      id: "I_8",
      number: 8,
      title: "Outro trabalho",
      body: "Detalhes.",
      state: "open",
      author: "alice",
      createdAt: AT,
      labels: [],
      comments: [
        {
          createdAt: AT,
          id: "factory-blocked",
          author: "factory-bot",
          body: renderBlockedComment({
            runId,
            task: "explore",
            reason: "capacity exhausted",
            inspectUrl: `http://127.0.0.1:4310/api/runs/${runId}`,
          }),
        },
        {
          createdAt: AT,
          id: "human-command",
          author: "erin",
          body: "/sf explore de novo",
        },
      ],
    };
    const adapter: GitHubAdapter = {
      async listIssues() {
        return [issue];
      },
      async getAuthorPermission() {
        return "write";
      },
      readIssueHistories: untouched,
    };
    const { intake, triggers, responses } = createResponseIntake();

    const result = await pollGitHub({
      projects: [project],
      adapter,
      intake,
    });

    expect(result.accepted).toBe(1);
    expect(responses.size).toBe(0);
    const trigger = [...triggers.keys()][0]!;
    expect(trigger).toContain("acme/app#8:command:");
  });
});
