import { describe, expect, test } from "bun:test";
import {
  StoreError,
  type FactoryStore,
  type ProjectRecord,
  type RunPublicationRecord,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

type Handler = (request: Request) => Promise<Response>;

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "11111111-2222-4333-8444-555555555555",
    projectId: "fixture",
    task: "implement",
    ticketRef: "acme/app#9",
    prompt: "implement",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
    modelTier: "economy",
    assignedRunner: "runner-1",
    result: null,
    error: null,
    triggerId: null,
    issueNumber: 9,
    issueId: "I_9",
    issueRepository: "acme/app",
    issueAuthor: "alice",
    sliceId: null,
    selection: null,
    progressSeq: 0,
    fencingToken: 0,
    createdAt: "2026-12-17T00:00:00.000Z",
    startedAt: "2026-12-17T00:00:01.000Z",
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    projectSnapshot: {
      name: "Fixture",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: ["provider/model#low"],
        allowForcePush: false,
      },
    },
    baseSnapshot: { ref: "refs/remotes/origin/dev", commit: "a".repeat(40) },
    ...overrides,
  };
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: ["provider/model#low"],
      allowForcePush: false,
    },
    github: { repository: "acme/app" },
    createdAt: "2026-12-17T00:00:00.000Z",
    ...overrides,
  };
}

class MemoryPublicationStore {
  run: RunRecord;
  project: ProjectRecord;
  publication: RunPublicationRecord | null = null;
  reworkLink: { reworkRunId: string | null; branchOwnerRunId: string } | null =
    null;
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private eventKeys = new Set<string>();

  constructor(run = makeRun(), project = makeProject()) {
    this.run = structuredClone(run);
    this.project = structuredClone(project);
  }

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async listRuns() {
    return [structuredClone(this.run)];
  }

  async getProject(id: string) {
    return id === this.project.id ? structuredClone(this.project) : null;
  }

  async getRunPublication(runId: string) {
    return this.publication?.runId === runId
      ? structuredClone(this.publication)
      : null;
  }

  async getRunReworkForRun(runId: string) {
    return this.reworkLink && this.run.id === runId
      ? structuredClone(this.reworkLink)
      : null;
  }

  async listRunPublications() {
    return this.publication ? [structuredClone(this.publication)] : [];
  }

  async saveRunPublication(input: any) {
    const existing = this.publication;
    if (
      existing &&
      (existing.branch !== input.branch ||
        existing.commitSha !== input.commitSha ||
        existing.repository !== (input.repository ?? existing.repository))
    )
      throw new StoreError(
        "publication-conflict",
        "publication conflict: branch/Run/commit link changed",
      );
    const record: RunPublicationRecord = {
      runId: input.runId,
      projectId: input.projectId ?? this.project.id,
      repository: input.repository ?? null,
      branch: input.branch,
      branchOwnerRunId: existing?.branchOwnerRunId ?? input.branchOwnerRunId ?? null,
      baseBranch: input.baseBranch,
      baseSha: input.baseSha,
      commitSha: input.commitSha,
      status: input.status,
      remoteCommitSha: input.remoteCommitSha ?? existing?.remoteCommitSha ?? null,
      prNumber: input.prNumber ?? existing?.prNumber ?? null,
      prUrl: input.prUrl ?? existing?.prUrl ?? null,
      forcePush: input.forcePush ?? existing?.forcePush ?? false,
      reason: input.reason ?? null,
      error: input.error ?? null,
      createdAt: existing?.createdAt ?? "2026-12-17T00:00:02.000Z",
      updatedAt: "2026-12-17T00:00:03.000Z",
    };
    this.publication = record;
    return structuredClone(record);
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ) {
    if (idempotencyKey) {
      if (this.eventKeys.has(idempotencyKey)) return;
      this.eventKeys.add(idempotencyKey);
    }
    this.events.push({ runId, type, data, ...(idempotencyKey ? { idempotencyKey } : {}) });
  }

  async listArtifacts() {
    return [];
  }

  async getEvents() {
    return [...this.events];
  }

  async getRunContextArtifact() {
    return null;
  }

  async getRunContextLifecycle() {
    return {
      packagedChecksum: null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
    };
  }

  async getTrigger() {
    return null;
  }

  async getSlice() {
    return null;
  }

  async getDecompositionPublication() {
    return null;
  }

  async listSlices() {
    return [];
  }
}

function asStore(store: MemoryPublicationStore): FactoryStore {
  return store as unknown as FactoryStore;
}

async function request(
  handler: Handler,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

const baseCommit = "b".repeat(40);
const baseSha = "a".repeat(40);
const branchFor = (runId: string) => `factory/run/${runId}`;

function preparedBody(run: RunRecord, overrides: Record<string, unknown> = {}) {
  return {
    runnerId: "runner-1",
    repository: "acme/app",
    branch: branchFor(run.id),
    baseBranch: "dev",
    baseSha,
    commitSha: baseCommit,
    status: "prepared",
    forcePush: false,
    ...overrides,
  };
}

describe("orchestrator publication persistence API", () => {
  test("persists the branch/Run link before push and exposes it in API detail and list", async () => {
    const store = new MemoryPublicationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const run = store.run;

    const created = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      preparedBody(run),
    );
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      runId: run.id,
      projectId: "fixture",
      repository: "acme/app",
      branch: branchFor(run.id),
      baseBranch: "dev",
      baseSha,
      commitSha: baseCommit,
      status: "prepared",
      remoteCommitSha: null,
      prNumber: null,
      prUrl: null,
      forcePush: false,
    });

    const fetched = await request(
      handler,
      "GET",
      `/api/runs/${run.id}/publication`,
    );
    expect(fetched.status).toBe(200);
    expect(fetched.body.branch).toBe(branchFor(run.id));

    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.publication).toMatchObject({
      runId: run.id,
      branch: branchFor(run.id),
      commitSha: baseCommit,
      status: "prepared",
    });

    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    expect(list.body[0].publication).toMatchObject({
      branch: branchFor(run.id),
      status: "prepared",
    });
  });

  test("Rework publishes on the lineage branch owner and exposes the branch owner", async () => {
    const rootRunId = "99999999-2222-4333-8444-555555555555";
    const store = new MemoryPublicationStore(
      makeRun({
        id: "88888888-2222-4333-8444-555555555555",
        task: "rework",
        previousRunId: rootRunId,
        lineageKind: "rework",
      }),
    );
    store.reworkLink = {
      reworkRunId: store.run.id,
      branchOwnerRunId: rootRunId,
    };
    const handler = createOrchestratorFetch(asStore(store), {});
    const branch = branchFor(rootRunId);
    const ownBranch = await request(
      handler,
      "POST",
      `/api/runs/${store.run.id}/publication`,
      preparedBody(store.run, { branch: branchFor(store.run.id) }),
    );
    expect(ownBranch.status).toBe(400);
    expect(ownBranch.text).toContain("shared-branch");
    const created = await request(
      handler,
      "POST",
      `/api/runs/${store.run.id}/publication`,
      preparedBody(store.run, { branch }),
    );
    expect(created.status).toBe(200);
    expect(created.body).toMatchObject({
      runId: store.run.id,
      branch,
      branchOwnerRunId: rootRunId,
      commitSha: baseCommit,
      status: "prepared",
    });
  });

  test("refuses base branch, main, promotion and force push without policy before any record", async () => {
    for (const [overrides, expectedText] of [
      [{ branch: "dev" }, "base-branch"],
      [{ branch: "main" }, "main-branch"],
      [{ baseBranch: "main", branch: "main" }, "main-branch"],
      [{ baseBranch: "main" }, "main-branch"],
      [{ policyProject: true }, "allowForcePush"],
    ] as const) {
      const store = new MemoryPublicationStore();
      if ("policyProject" in overrides) {
        store.project.policy.allowForcePush = false;
      }
      const handler = createOrchestratorFetch(asStore(store), {});
      const body = preparedBody(store.run, {
        ...(overrides.policyProject ? { forcePush: true } : {}),
        ...(overrides.branch ? { branch: overrides.branch } : {}),
        ...(overrides.baseBranch ? { baseBranch: overrides.baseBranch } : {}),
      });
      const response = await request(
        handler,
        "POST",
        `/api/runs/${store.run.id}/publication`,
        body,
      );
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.text.toLowerCase()).toContain(
        expectedText.toLowerCase(),
      );
      expect(store.publication).toBeNull();
      expect(store.events).toHaveLength(0);
    }
  });

  test("requires the prepared link before accepting push verification with matching remote commit", async () => {
    const store = new MemoryPublicationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const run = store.run;
    const pushedBody = {
      ...preparedBody(run),
      status: "pushed",
      remoteCommitSha: baseCommit,
    };

    const beforePrepare = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      pushedBody,
    );
    expect(beforePrepare.status).toBe(409);
    expect(beforePrepare.body.error).toContain("prepared");
    expect(store.publication).toBeNull();
    expect(store.events).toHaveLength(0);

    await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      preparedBody(run),
    );

    const mismatch = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      { ...pushedBody, remoteCommitSha: "c".repeat(40) },
    );
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error).toContain("remote commit");
    expect(store.publication?.status).toBe("prepared");
    expect(store.events).toHaveLength(0);

    const pushed = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      pushedBody,
    );
    expect(pushed.status).toBe(200);
    expect(pushed.body).toMatchObject({
      status: "pushed",
      remoteCommitSha: baseCommit,
    });
    expect(store.events).toHaveLength(1);
    expect(store.events[0]).toMatchObject({
      runId: run.id,
      type: "publish.push_verified",
      data: {
        runId: run.id,
        repository: "acme/app",
        branch: branchFor(run.id),
        commitSha: baseCommit,
        remoteCommitSha: baseCommit,
      },
    });

    const repeated = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      pushedBody,
    );
    expect(repeated.status).toBe(200);
    expect(store.events).toHaveLength(1);
  });

  test("records the draft PR link and event idempotently and rejects PR details before push", async () => {
    const store = new MemoryPublicationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const run = store.run;
    await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      preparedBody(run),
    );
    const publishedBody = {
      ...preparedBody(run),
      status: "published",
      remoteCommitSha: baseCommit,
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
    };
    const tooEarly = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      publishedBody,
    );
    expect(tooEarly.status).toBe(409);
    expect(tooEarly.body.error).toContain("push verified");

    await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      { ...preparedBody(run), status: "pushed", remoteCommitSha: baseCommit },
    );
    const published = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      publishedBody,
    );
    expect(published.status).toBe(200);
    expect(published.body).toMatchObject({
      status: "published",
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
    });
    const prEvents = store.events.filter(
      (event) => event.type === "publish.pr_created",
    );
    expect(prEvents).toHaveLength(1);
    expect(prEvents[0]!.data).toMatchObject({
      runId: run.id,
      repository: "acme/app",
      branch: branchFor(run.id),
      commitSha: baseCommit,
      prNumber: 42,
      prUrl: "https://github.example/acme/app/pull/42",
      draft: true,
    });
    await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      publishedBody,
    );
    expect(
      store.events.filter((event) => event.type === "publish.pr_created"),
    ).toHaveLength(1);
  });

  test("records sanitized publish failure events without credentials", async () => {
    const token = "fixture-secret-token";
    const store = new MemoryPublicationStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: token,
    });
    const run = store.run;
    const failed = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      {
        ...preparedBody(run),
        status: "failed",
        reason: "github-api",
        error: `GitHub API rejected token ${token}`,
      },
    );
    expect(failed.status).toBe(200);
    expect(failed.body.status).toBe("failed");
    expect(failed.body.error).not.toContain(token);
    expect(failed.body.error).toContain("[redacted]");
    const failureEvents = store.events.filter(
      (event) => event.type === "publish.failed",
    );
    expect(failureEvents).toHaveLength(1);
    expect(JSON.stringify(failureEvents[0])).not.toContain(token);
    expect(failureEvents[0]!.data).toMatchObject({
      runId: run.id,
      repository: "acme/app",
      branch: branchFor(run.id),
      commitSha: baseCommit,
      reason: "github-api",
    });
    const detail = await request(handler, "GET", `/api/runs/${run.id}`);
    expect(JSON.stringify(detail.body)).not.toContain(token);
  });

  test("rejects non-write tasks, wrong runner and other repositories", async () => {
    const store = new MemoryPublicationStore(makeRun({ task: "explore" }));
    const handler = createOrchestratorFetch(asStore(store), {});
    const readTask = await request(
      handler,
      "POST",
      `/api/runs/${store.run.id}/publication`,
      preparedBody(store.run),
    );
    expect(readTask.status).toBe(409);
    expect(store.publication).toBeNull();

    const wrongRunnerStore = new MemoryPublicationStore();
    const wrongRunnerHandler = createOrchestratorFetch(
      asStore(wrongRunnerStore),
      {},
    );
    const wrongRunner = await request(
      wrongRunnerHandler,
      "POST",
      `/api/runs/${wrongRunnerStore.run.id}/publication`,
      preparedBody(wrongRunnerStore.run, { runnerId: "other" }),
    );
    expect(wrongRunner.status).toBe(404);

    const otherRepoStore = new MemoryPublicationStore();
    const otherRepoHandler = createOrchestratorFetch(
      asStore(otherRepoStore),
      {},
    );
    const wrongRepo = await request(
      otherRepoHandler,
      "POST",
      `/api/runs/${otherRepoStore.run.id}/publication`,
      preparedBody(otherRepoStore.run, { repository: "evil/repo" }),
    );
    expect(wrongRepo.status).toBe(400);
    expect(otherRepoStore.publication).toBeNull();
  });

  test("allows force push flag only when the project policy permits it on the Run branch", async () => {
    const store = new MemoryPublicationStore();
    store.project.policy.allowForcePush = true;
    store.run.projectSnapshot!.policy.allowForcePush = true;
    const handler = createOrchestratorFetch(asStore(store), {});
    const response = await request(
      handler,
      "POST",
      `/api/runs/${store.run.id}/publication`,
      preparedBody(store.run, { forcePush: true }),
    );
    expect(response.status).toBe(200);
    expect(response.body.forcePush).toBe(true);
  });

  test("preserves persisted forcePush=true when a retry reports false or omits it", async () => {
    const store = new MemoryPublicationStore();
    store.project.policy.allowForcePush = true;
    store.run.projectSnapshot!.policy.allowForcePush = true;
    const handler = createOrchestratorFetch(asStore(store), {});
    const run = store.run;
    const prepared = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      preparedBody(run, { forcePush: true }),
    );
    expect(prepared.status).toBe(200);
    expect(prepared.body.forcePush).toBe(true);

    const pushed = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      {
        ...preparedBody(run, { forcePush: false }),
        status: "pushed",
        remoteCommitSha: baseCommit,
      },
    );
    expect(pushed.status).toBe(200);
    expect(pushed.body.forcePush).toBe(true);
    expect(store.publication?.forcePush).toBe(true);

    const published = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      {
        ...preparedBody(run),
        status: "published",
        remoteCommitSha: baseCommit,
        prNumber: 43,
        prUrl: "https://github.example/acme/app/pull/43",
      },
    );
    expect(published.status).toBe(200);
    expect(published.body.forcePush).toBe(true);
    expect(store.publication?.forcePush).toBe(true);
  });

  test("records publish.failed when a failed update conflicts with the persisted link", async () => {
    const store = new MemoryPublicationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const run = store.run;
    await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      preparedBody(run),
    );
    const conflicted = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/publication`,
      {
        ...preparedBody(run, {
          branch: `factory/run/${crypto.randomUUID()}`,
          commitSha: "c".repeat(40),
        }),
        status: "failed",
        reason: "publication-conflict",
        error: "publication link diverged",
      },
    );
    expect(conflicted.status).toBe(409);
    expect(store.publication?.status).toBe("prepared");
    expect(store.publication?.branch).toBe(branchFor(run.id));
    const failureEvents = store.events.filter(
      (event) => event.type === "publish.failed",
    );
    expect(failureEvents).toHaveLength(1);
    expect(failureEvents[0]!.data).toMatchObject({
      runId: run.id,
      reason: "publication-conflict",
      conflict: "publication-conflict",
    });
  });
});
