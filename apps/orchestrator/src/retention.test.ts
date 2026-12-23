import { describe, expect, test } from "bun:test";
import {
  FactoryStore,
  type ProjectRecord,
  type RetentionArtifactRecord,
  type RetentionCleanupRecord,
  type RetentionGrantEventRecord,
  type RetentionLocalItemRecord,
  type RetentionLocalReportItemInput,
  type RunRecord,
  type RunReviewRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const HOUR = 60 * 60 * 1000;
const nowIso = new Date().toISOString();
const oldIso = new Date(Date.now() - 2 * HOUR).toISOString();

const projectId = "fixture";
const integrationProjectId = "fixture-integration";
const eligibleRunId = "11111111-1111-4111-8111-111111111111";
const freshRunId = "22222222-2222-4222-8222-222222222222";
const reviewRunId = "33333333-3333-4333-8333-333333333333";
const acceptedRunId = "44444444-4444-4444-8444-444444444444";
const failedRunId = "55555555-5555-4555-8555-555555555555";
const integrationSourceId = "66666666-6666-4666-8666-666666666666";
const integrationValidationId = "77777777-7777-4777-8777-777777777777";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: eligibleRunId,
    projectId,
    task: "explore",
    ticketRef: "TICKET-46",
    prompt: "secret prompt",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "runner-1",
    result: { summary: "result payload" },
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: oldIso,
    startedAt: oldIso,
    finishedAt: oldIso,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

function makeProject(
  id: string,
  ttlSeconds: Record<string, number>,
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id,
    name: id,
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: ["producer/model#low"],
      retention: { ttlSeconds },
    },
    github: {},
    baseSnapshot: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

const retentionTtl = {
  artifact: 60,
  "recovery-copy": 60,
  "run-result": 60,
  "recovery-area": 60,
};

interface ArtifactFixture {
  record: RetentionArtifactRecord;
  content: string | null;
}

class RetentionStore {
  projects = new Map<string, ProjectRecord>([
    [projectId, makeProject(projectId, retentionTtl)],
    [integrationProjectId, makeProject(integrationProjectId, retentionTtl)],
  ]);
  runs = new Map<string, RunRecord>([
    [
      eligibleRunId,
      makeRun({
        id: eligibleRunId,
        result: { summary: "old eligible result" },
      }),
    ],
    [
      freshRunId,
      makeRun({
        id: freshRunId,
        finishedAt: nowIso,
        result: { summary: "fresh result" },
      }),
    ],
    [
      reviewRunId,
      makeRun({
        id: reviewRunId,
        task: "implement",
        result: { summary: "in review result" },
      }),
    ],
    [
      acceptedRunId,
      makeRun({
        id: acceptedRunId,
        task: "implement",
        result: { summary: "accepted result" },
        finishedAt: nowIso,
      }),
    ],
    [
      failedRunId,
      makeRun({
        id: failedRunId,
        status: "failed",
        error: "boom",
        result: { summary: "failed result" },
      }),
    ],
    [
      integrationSourceId,
      makeRun({
        id: integrationSourceId,
        projectId: integrationProjectId,
        task: "implement",
      }),
    ],
    [
      integrationValidationId,
      makeRun({
        id: integrationValidationId,
        projectId: integrationProjectId,
        task: "integration-validation",
        status: "running",
        finishedAt: null,
      }),
    ],
  ]);
  artifacts: ArtifactFixture[] = [
    {
      record: {
        id: "artifact-eligible",
        runId: eligibleRunId,
        projectId,
        kind: "report",
        checksum: "a".repeat(64),
        createdAt: oldIso,
        bytes: 16,
        verified: true,
      },
      content: "eligible-content",
    },
    {
      record: {
        id: "artifact-fresh",
        runId: freshRunId,
        projectId,
        kind: "report",
        checksum: "b".repeat(64),
        createdAt: nowIso,
        bytes: 10,
        verified: true,
      },
      content: "fresh-data",
    },
    {
      record: {
        id: "artifact-review",
        runId: reviewRunId,
        projectId,
        kind: "report",
        checksum: "c".repeat(64),
        createdAt: oldIso,
        bytes: 20,
        verified: true,
      },
      content: "review-content-data",
    },
    {
      record: {
        id: "artifact-accepted",
        runId: acceptedRunId,
        projectId,
        kind: "report",
        checksum: "d".repeat(64),
        createdAt: nowIso,
        bytes: 20,
        verified: true,
      },
      content: "accepted-contentdata",
    },
    {
      record: {
        id: "artifact-failed",
        runId: failedRunId,
        projectId,
        kind: "report",
        checksum: "e".repeat(64),
        createdAt: oldIso,
        bytes: 20,
        verified: true,
      },
      content: "failed-content-data",
    },
    {
      record: {
        id: "artifact-integration",
        runId: integrationSourceId,
        projectId: integrationProjectId,
        kind: "report",
        checksum: "f".repeat(64),
        createdAt: oldIso,
        bytes: 20,
        verified: true,
      },
      content: "integration-content",
    },
  ];
  proofs = new Map<string, Set<string>>(
    [eligibleRunId, freshRunId, reviewRunId, acceptedRunId, integrationSourceId].map(
      (runId) => [runId, new Set(["delivery", "verification"])],
    ),
  );
  reviews: RunReviewRecord[] = [
    {
      id: "review-record",
      reviewRunId: "88888888-8888-4888-8888-888888888888",
      sourceRunId: reviewRunId,
      projectId,
      status: "scheduled",
      baseRef: "refs/remotes/origin/dev",
      baseCommit: "a".repeat(40),
      evaluatedCommit: "b".repeat(40),
      diffChecksum: "c".repeat(64),
      sourceContextChecksum: "d".repeat(64),
      sourceDeliveryChecksum: "e".repeat(64),
      reviewer: null,
      verdict: null,
      findings: [],
      checks: [],
      evidence: [],
      bindingChecksum: null,
      artifactChecksum: null,
      rejectionReasons: [],
      failure: null,
      createdAt: oldIso,
      updatedAt: oldIso,
    },
  ];
  grants: RetentionGrantEventRecord[] = [
    {
      runId: acceptedRunId,
      type: "acceptance.granted",
      data: { state: "delivery-accepted" },
      createdAt: oldIso,
    },
  ];
  cleanups: RetentionCleanupRecord[] = [];
  localItems: RetentionLocalItemRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private eventKeys = new Set<string>();
  upserted: Array<Record<string, unknown>> = [];

  async getProject(id: string) {
    const project = this.projects.get(id);
    return project ? structuredClone(project) : null;
  }

  async getRunner(id: string) {
    return id === "runner-a" || id === "runner-b"
      ? ({ id } as never)
      : null;
  }

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listProjects() {
    return [...this.projects.values()].map((project) => structuredClone(project));
  }

  async upsertProject(input: {
    id: string;
    name: string;
    repoPath: string;
    gitRemote: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
  }) {
    this.upserted.push(input);
    const project: ProjectRecord = {
      id: input.id,
      name: input.name,
      repoPath: input.repoPath,
      gitRemote: input.gitRemote,
      baseBranch: input.baseBranch,
      policy: input.policy ?? {},
      github: {},
      baseSnapshot: null,
      createdAt: new Date().toISOString(),
    };
    this.projects.set(input.id, project);
    return structuredClone(project);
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
    this.events.push({
      runId,
      type,
      data,
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async listRetentionRuns(id?: string) {
    return [...this.runs.values()]
      .filter((run) => !id || run.projectId === id)
      .map((run) => structuredClone(run));
  }

  async listRetentionArtifacts(id?: string) {
    return this.artifacts
      .filter(
        (entry) =>
          entry.content !== null &&
          (!id || entry.record.projectId === id),
      )
      .map((entry) => structuredClone(entry.record));
  }

  async listRetentionGrantEvents(id?: string) {
    return this.grants
      .filter((event) => {
        if (!id) return true;
        return this.runs.get(event.runId)?.projectId === id;
      })
      .map((event) => structuredClone(event));
  }

  async listRunReviews() {
    return structuredClone(this.reviews);
  }

  async listRunReworks() {
    return [];
  }

  async listProofs(options: { projectId?: string } = {}) {
    const result: Array<Record<string, unknown>> = [];
    for (const [runId, kinds] of this.proofs) {
      const run = this.runs.get(runId);
      if (!run || (options.projectId && run.projectId !== options.projectId))
        continue;
      for (const kind of kinds) {
        result.push({
          id: `${kind}-${runId}`,
          runId,
          projectId: run.projectId,
          kind,
          baseRef: "refs/remotes/origin/dev",
          baseCommit: "a".repeat(40),
          evaluatedCommit: "a".repeat(40),
          evidence: [],
          validity: "current",
          staleReason: null,
          staleDetails: {},
          invalidatedAt: null,
          invalidatedByCommit: null,
          createdAt: oldIso,
          updatedAt: oldIso,
        });
      }
    }
    return result as never;
  }

  async listRetentionCleanups(
    options: { projectId?: string; runnerId?: string } = {},
  ) {
    return this.cleanups
      .filter(
        (entry) =>
          (!options.projectId || entry.projectId === options.projectId) &&
          (!options.runnerId || entry.runnerId === options.runnerId),
      )
      .map((entry) => structuredClone(entry));
  }

  async listRetentionLocalItems(
    options: { projectId?: string; runnerId?: string } = {},
  ) {
    return this.localItems
      .filter(
        (entry) =>
          (!options.projectId || entry.projectId === options.projectId) &&
          (!options.runnerId || entry.runnerId === options.runnerId),
      )
      .map((entry) => structuredClone(entry));
  }

  async recordRetentionExpiration(input: {
    projectId: string | null;
    runId: string | null;
    itemKind: string;
    itemId: string;
    ttlSeconds: number;
    ageSeconds: number | null;
    expiresAt?: string | null;
    reason: string;
    runnerId?: string | null;
  }) {
    const key = `retention:expired:${input.itemKind}:${input.itemId}${input.runnerId ? `:${input.runnerId}` : ""}`;
    const before = this.eventKeys.size;
    await this.addEvent(
      input.runId,
      "retention.expired",
      {
        itemId: input.itemId,
        kind: input.itemKind,
        projectId: input.projectId,
        runId: input.runId,
        ttlSeconds: input.ttlSeconds,
        ageSeconds: input.ageSeconds,
        reason: input.reason,
        ...(input.runnerId ? { runnerId: input.runnerId } : {}),
      },
      key,
    );
    return this.eventKeys.size > before;
  }

  private async recordCleanup(
    input: Omit<RetentionCleanupRecord, "id" | "cleanedAt">,
  ) {
    if (
      this.cleanups.some(
        (entry) =>
          entry.itemKind === input.itemKind &&
          entry.itemId === input.itemId &&
          (entry.runnerId ?? "") === (input.runnerId ?? ""),
      )
    )
      return null;
    const record: RetentionCleanupRecord = {
      ...input,
      id: `cleanup-${this.cleanups.length + 1}`,
      cleanedAt: new Date().toISOString(),
    };
    this.cleanups.push(record);
    await this.addEvent(
      input.runId,
      "retention.cleaned",
      {
        itemId: input.itemId,
        kind: input.itemKind,
        projectId: input.projectId,
        runId: input.runId,
        runnerId: input.runnerId,
        reason: input.reason,
        freedBytes: input.freedBytes,
      },
      `retention:cleaned:${input.itemKind}:${input.itemId}${input.runnerId ? `:${input.runnerId}` : ""}`,
    );
    return structuredClone(record);
  }

  async cleanRetentionArtifact(input: {
    artifactId: string;
    projectId: string;
    runId: string;
    reason: string;
  }) {
    const entry = this.artifacts.find(
      (candidate) =>
        candidate.record.id === input.artifactId && candidate.content !== null,
    );
    if (!entry) return { cleaned: false, freedBytes: 0, record: null };
    const freedBytes = entry.record.bytes;
    entry.content = null;
    const record = await this.recordCleanup({
      itemKind: "artifact",
      itemId: input.artifactId,
      projectId: input.projectId,
      runId: input.runId,
      runnerId: null,
      reason: input.reason,
      freedBytes,
      details: {},
    });
    return { cleaned: record !== null, freedBytes, record };
  }

  async cleanRetentionRunResult(input: {
    runId: string;
    projectId: string;
    reason: string;
  }) {
    const run = this.runs.get(input.runId);
    if (!run || run.result === null) {
      return { cleaned: false, freedBytes: 0, record: null };
    }
    const result = run.result as Record<string, unknown>;
    if (Object.keys(result).length === 1 && "failure" in result) {
      return { cleaned: false, freedBytes: 0, record: null };
    }
    const preserved =
      "failure" in result ? { failure: result.failure } : null;
    const freedBytes =
      JSON.stringify(run.result).length -
      (preserved ? JSON.stringify(preserved).length : 0);
    run.result = preserved;
    const record = await this.recordCleanup({
      itemKind: "run-result",
      itemId: input.runId,
      projectId: input.projectId,
      runId: input.runId,
      runnerId: null,
      reason: input.reason,
      freedBytes,
      details: {},
    });
    return { cleaned: record !== null, freedBytes, record };
  }

  async recordRetentionLocalReport(input: {
    runnerId: string;
    items: RetentionLocalReportItemInput[];
  }) {
    this.localItems = this.localItems.filter(
      (entry) => entry.runnerId !== input.runnerId,
    );
    const cleaned: RetentionCleanupRecord[] = [];
    let expiredEvents = 0;
    for (const item of input.items) {
      this.localItems.push({
        runnerId: input.runnerId,
        itemId: item.itemId,
        itemKind: item.itemKind,
        projectId: item.projectId ?? null,
        runId: item.runId ?? null,
        owner: item.owner === "unknown" ? "unknown" : "factory",
        shared: item.shared === true,
        status: item.status,
        expired: item.expired,
        protected: item.protected,
        approximateBytes: item.approximateBytes ?? 0,
        freedBytes: item.freedBytes ?? 0,
        ttlSeconds: item.ttlSeconds ?? null,
        ageSeconds: item.ageSeconds ?? null,
        createdAt: item.createdAt ?? null,
        reasons: item.reasons ?? [],
        reportedAt: new Date().toISOString(),
      });
      const freedBytes = item.freedBytes ?? 0;
      if (item.status === "cleaned" || freedBytes > 0) {
        const record = await this.recordCleanup({
          itemKind: item.itemKind,
          itemId: item.itemId,
          projectId: item.projectId ?? null,
          runId: item.runId ?? null,
          runnerId: input.runnerId,
          reason:
            item.reason ?? item.reasons?.[0] ?? "retention cleanup completed",
          freedBytes,
          details: {},
        });
        if (record) cleaned.push(record);
      }
      if (item.expired) {
        const before = this.eventKeys.size;
        await this.addEvent(
          item.runId ?? null,
          "retention.expired",
          {
            itemId: item.itemId,
            kind: item.itemKind,
            projectId: item.projectId ?? null,
            runId: item.runId ?? null,
            runnerId: input.runnerId,
            reason: item.reason ?? item.reasons?.[0] ?? "retention expired",
          },
          `retention:expired:${item.itemKind}:${item.itemId}:${input.runnerId}`,
        );
        if (this.eventKeys.size > before) expiredEvents += 1;
      }
    }
    return { recorded: input.items.length, cleaned, expiredEvents };
  }
}

function asStore(store: RetentionStore): FactoryStore {
  return store as unknown as FactoryStore;
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
) {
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
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

describe("project retention API", () => {
  test("shows per-project deadlines and retained, protected, expirable and deferred items", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const response = await request(
      handler,
      "GET",
      `/api/retention?projectId=${projectId}`,
    );
    expect(response.status).toBe(200);
    expect(response.body.projects).toHaveLength(1);
    const project = response.body.projects[0];
    expect(project.projectId).toBe(projectId);
    expect(project.policy.ttlSeconds).toEqual(retentionTtl);
    expect(project.summary.byKind).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "artifact" }),
        expect.objectContaining({ kind: "run-result" }),
      ]),
    );

    const items = response.body.items as Array<Record<string, any>>;
    const artifact = (id: string) =>
      items.find(
        (entry) => entry.id === id && entry.kind === "artifact",
      );
    expect(artifact("artifact-eligible")).toMatchObject({
      status: "expirable",
      expired: true,
      cleanupCandidate: true,
      ttlSeconds: 60,
      runId: eligibleRunId,
    });
    expect(artifact("artifact-eligible")!.reason).toContain("retention expired");
    expect(artifact("artifact-fresh")).toMatchObject({
      status: "retained",
      expired: false,
      cleanupCandidate: false,
    });
    expect(artifact("artifact-review")).toMatchObject({
      status: "protected",
      protected: true,
      cleanupCandidate: false,
    });
    expect(artifact("artifact-review")!.reasons.join(" ")).toContain(
      "delivery is in review",
    );
    expect(artifact("artifact-accepted")).toMatchObject({
      status: "protected",
      protected: true,
    });
    expect(artifact("artifact-accepted")!.reasons.join(" ")).toContain(
      "accepted delivery",
    );
    expect(artifact("artifact-failed")).toMatchObject({
      status: "deferred",
      cleanupCandidate: false,
    });
    expect(artifact("artifact-failed")!.reasons.join(" ")).toContain(
      "no verified artifact",
    );

    const runResult = (runId: string) =>
      items.find(
        (entry) => entry.id === runId && entry.kind === "run-result",
      );
    expect(runResult(eligibleRunId)).toMatchObject({
      status: "expirable",
      cleanupCandidate: true,
    });
    expect(runResult(freshRunId)).toMatchObject({
      status: "retained",
    });
    expect(runResult(failedRunId)).toMatchObject({
      status: "deferred",
    });

    const runs = response.body.runs as Array<Record<string, any>>;
    expect(runs.find((run) => run.runId === eligibleRunId)).toMatchObject({
      lifecycle: "terminal",
      deliveryPersisted: true,
    });
    expect(runs.find((run) => run.runId === reviewRunId)).toMatchObject({
      lifecycle: "in-review",
      protected: true,
    });
    expect(runs.find((run) => run.runId === acceptedRunId)).toMatchObject({
      lifecycle: "accepted",
      protected: true,
    });
    expect(JSON.stringify(response.body)).not.toContain("secret prompt");
  });

  test("protects deliveries while an integration validation run is active", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const response = await request(
      handler,
      "GET",
      `/api/retention?projectId=${integrationProjectId}`,
    );
    expect(response.status).toBe(200);
    const integrationItem = (response.body.items as Array<Record<string, any>>).find(
      (entry) =>
        entry.id === "artifact-integration" && entry.kind === "artifact",
    );
    expect(integrationItem).toMatchObject({
      status: "protected",
      protected: true,
      cleanupCandidate: false,
    });
    expect(integrationItem!.reasons.join(" ")).toContain(
      "delivery is in integration",
    );
    const source = (response.body.runs as Array<Record<string, any>>).find(
      (run) => run.runId === integrationSourceId,
    );
    expect(source).toMatchObject({
      lifecycle: "in-integration",
      protected: true,
    });
  });

  test("cleans expired eligible artifacts and run results once, recording reason and freed space, preserving protected items", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const first = await request(handler, "POST", "/api/retention/cleanup", {
      projectId,
    });
    expect(first.status).toBe(200);
    expect(first.body.cleaned).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemKind: "artifact",
          itemId: "artifact-eligible",
          projectId,
          runId: eligibleRunId,
          freedBytes: 16,
        }),
        expect.objectContaining({
          itemKind: "run-result",
          itemId: eligibleRunId,
          projectId,
          runId: eligibleRunId,
        }),
      ]),
    );
    for (const record of first.body.cleaned as Array<Record<string, any>>) {
      expect(typeof record.reason).toBe("string");
      expect(record.reason.length).toBeGreaterThan(0);
      expect(record.freedBytes).toBeGreaterThan(0);
    }
    expect(
      (first.body.cleaned as Array<Record<string, any>>).some(
        (entry) =>
          entry.itemId === "artifact-review" ||
          entry.itemId === "artifact-accepted" ||
          entry.itemId === "artifact-fresh" ||
          entry.itemId === "artifact-failed",
      ),
    ).toBe(false);
    expect(first.body.freedBytes).toBeGreaterThan(0);
    expect(first.body.expired).toBeGreaterThanOrEqual(2);
    expect(
      store.events.filter((event) => event.type === "retention.expired").length,
    ).toBe(first.body.expired);
    expect(
      store.events.find(
        (event) =>
          event.type === "retention.expired" &&
          event.data.itemId === "artifact-eligible",
      )?.data,
    ).toMatchObject({
      kind: "artifact",
      projectId,
      runId: eligibleRunId,
      ttlSeconds: 60,
    });
    expect(
      store.events.filter((event) => event.type === "retention.cleaned"),
    ).toHaveLength(2);

    const after = await request(
      handler,
      "GET",
      `/api/retention?projectId=${projectId}`,
    );
    const remainingIds = (after.body.items as Array<Record<string, any>>).map(
      (entry) => `${entry.kind}:${entry.id}`,
    );
    expect(remainingIds).not.toContain("artifact:artifact-eligible");
    expect(remainingIds).not.toContain(`run-result:${eligibleRunId}`);
    expect(remainingIds).toContain("artifact:artifact-review");
    expect(remainingIds).toContain("artifact:artifact-accepted");
    expect(after.body.cleanups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemKind: "artifact",
          itemId: "artifact-eligible",
          freedBytes: 16,
        }),
      ]),
    );

    const eventsBefore = store.events.length;
    const cleanupsBefore = store.cleanups.length;
    const second = await request(handler, "POST", "/api/retention/cleanup", {
      projectId,
    });
    expect(second.status).toBe(200);
    expect(second.body.cleaned).toEqual([]);
    expect(second.body.freedBytes).toBe(0);
    expect(second.body.expired).toBe(0);
    expect(store.events.length).toBe(eventsBefore);
    expect(store.cleanups.length).toBe(cleanupsBefore);
  });

  test("records Runner recovery copy cleanup reports idempotently with retention events", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const item = {
      itemId: `recovery-copy:${eligibleRunId}:worktree`,
      itemKind: "recovery-copy" as const,
      projectId,
      runId: eligibleRunId,
      owner: "factory" as const,
      shared: false,
      status: "cleaned",
      expired: true,
      protected: false,
      approximateBytes: 512,
      freedBytes: 512,
      ttlSeconds: 60,
      ageSeconds: 7200,
      createdAt: oldIso,
      reasons: ["retention expired; cleanup completed"],
      reason: "retention expired; cleanup completed",
    };
    const protectedItem = {
      itemId: `recovery-copy:${reviewRunId}:worktree`,
      itemKind: "recovery-copy" as const,
      projectId,
      runId: reviewRunId,
      owner: "factory" as const,
      shared: false,
      status: "protected",
      expired: true,
      protected: true,
      approximateBytes: 256,
      freedBytes: 0,
      ttlSeconds: 60,
      ageSeconds: 7200,
      createdAt: oldIso,
      reasons: ["delivery is in review"],
    };
    const unknownItem = {
      itemId: "recovery-copy:unknown:0",
      itemKind: "recovery-copy" as const,
      projectId: null,
      runId: null,
      owner: "unknown" as const,
      shared: false,
      status: "preserved",
      expired: false,
      protected: true,
      approximateBytes: 0,
      freedBytes: 0,
      ttlSeconds: null,
      ageSeconds: null,
      createdAt: null,
      reasons: ["ownership is not proven"],
    };

    const first = await request(handler, "POST", "/api/retention/report", {
      runnerId: "runner-a",
      items: [item, protectedItem, unknownItem],
    });
    expect(first.status).toBe(200);
    expect(first.body.recorded).toBe(3);
    expect(first.body.cleaned).toHaveLength(1);
    expect(first.body.cleaned[0]).toMatchObject({
      itemKind: "recovery-copy",
      itemId: item.itemId,
      runnerId: "runner-a",
      freedBytes: 512,
      reason: "retention expired; cleanup completed",
    });
    expect(first.body.expiredEvents).toBe(2);
    expect(
      store.events.filter((event) => event.type === "retention.cleaned"),
    ).toHaveLength(1);

    const view = await request(
      handler,
      "GET",
      `/api/retention?projectId=${projectId}`,
    );
    const localItems = (view.body.items as Array<Record<string, any>>).filter(
      (entry) => entry.source === "runner",
    );
    expect(localItems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `recovery-copy:${reviewRunId}:worktree`,
          kind: "recovery-copy",
          status: "protected",
          runnerId: "runner-a",
        }),
      ]),
    );
    const cleanedLocal = localItems.find(
      (entry) => entry.id === item.itemId,
    );
    expect(cleanedLocal).toMatchObject({
      status: "cleaned",
      cleanupCandidate: false,
      cleanupAllowed: false,
      lifecycle: "terminal",
      freedBytes: 512,
    });
    const allView = await request(handler, "GET", "/api/retention");
    const unknownLocal = (allView.body.items as Array<Record<string, any>>).find(
      (entry) => entry.id === unknownItem.itemId,
    );
    expect(unknownLocal).toMatchObject({
      status: "preserved",
      cleanupCandidate: false,
      protected: true,
    });
    expect(view.body.summary.cleaned).toBeGreaterThanOrEqual(1);
    expect(allView.body.summary.preserved).toBeGreaterThanOrEqual(1);
    expect(
      view.body.summary.byKind.find(
        (entry: { kind: string }) => entry.kind === "recovery-copy",
      ),
    ).toMatchObject({ cleaned: 1, preserved: 0 });
    expect(view.body.cleanups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          itemKind: "recovery-copy",
          itemId: item.itemId,
          freedBytes: 512,
        }),
      ]),
    );

    const eventsBefore = store.events.length;
    const second = await request(handler, "POST", "/api/retention/report", {
      runnerId: "runner-a",
      items: [item, protectedItem],
    });
    expect(second.status).toBe(200);
    expect(second.body.cleaned).toEqual([]);
    expect(second.body.expiredEvents).toBe(0);
    expect(store.events.length).toBe(eventsBefore);

    const invalid = await request(handler, "POST", "/api/retention/report", {
      runnerId: "",
      items: [],
    });
    expect(invalid.status).toBe(400);
  });

  test("validates malformed, unknown-runner, wrong-kind and duplicate retention reports with 400", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const baseItem = {
      itemId: `recovery-copy:${eligibleRunId}:worktree`,
      itemKind: "recovery-copy",
      projectId,
      runId: eligibleRunId,
      owner: "factory",
      shared: false,
      status: "cleaned",
      expired: true,
      protected: false,
      freedBytes: 10,
      reasons: ["retention expired"],
    };
    for (const [label, body] of [
      [
        "malformed runId",
        { runnerId: "runner-a", items: [{ ...baseItem, runId: "not-a-uuid" }] },
      ],
      [
        "unknown runner",
        { runnerId: "missing-runner", items: [baseItem] },
      ],
      [
        "wrong item kind",
        {
          runnerId: "runner-a",
          items: [{ ...baseItem, itemKind: "artifact" }],
        },
      ],
      [
        "duplicate itemId",
        { runnerId: "runner-a", items: [baseItem, baseItem] },
      ],
      [
        "unknown run",
        {
          runnerId: "runner-a",
          items: [
            {
              ...baseItem,
              itemId: "recovery-copy:99999999-9999-4999-8999-999999999999:worktree",
              runId: "99999999-9999-4999-8999-999999999999",
            },
          ],
        },
      ],
    ] as const) {
      const response = await request(
        handler,
        "POST",
        "/api/retention/report",
        body,
      );
      expect(response.status, label).toBe(400);
    }
    expect(store.localItems).toHaveLength(0);
    expect(store.cleanups).toHaveLength(0);
  });

  test("scopes Runner cleanup records and events by runnerId for the same itemId", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const item = {
      itemId: `recovery-copy:${eligibleRunId}:worktree`,
      itemKind: "recovery-copy",
      projectId,
      runId: eligibleRunId,
      owner: "factory",
      shared: false,
      status: "cleaned",
      expired: true,
      protected: false,
      freedBytes: 123,
      reasons: ["retention expired"],
    };
    const first = await request(handler, "POST", "/api/retention/report", {
      runnerId: "runner-a",
      items: [item],
    });
    expect(first.status).toBe(200);
    expect(first.body.cleaned).toHaveLength(1);
    const second = await request(handler, "POST", "/api/retention/report", {
      runnerId: "runner-b",
      items: [item],
    });
    expect(second.status).toBe(200);
    expect(second.body.cleaned).toHaveLength(1);
    expect(second.body.cleaned[0]).toMatchObject({ runnerId: "runner-b" });
    expect(
      store.cleanups.filter(
        (record) =>
          record.itemId === item.itemId &&
          record.itemKind === "recovery-copy",
      ),
    ).toHaveLength(2);
    expect(
      store.events.filter(
        (event) =>
          event.type === "retention.cleaned" &&
          event.data.itemId === item.itemId,
      ),
    ).toHaveLength(2);
  });

  test("preserves Run failure classification after retention cleanup of the result payload", async () => {
    const store = new RetentionStore();
    const failure = {
      category: "environment",
      cause: "host-loss",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "runner", reason: "environment:host-loss" },
      evidence: [{ source: "run-status", type: "failure-status", value: "failed" }],
      classifiedAt: oldIso,
    };
    store.runs.set(
      failedRunId,
      makeRun({
        id: failedRunId,
        status: "failed",
        error: "boom",
        result: { summary: "failed result", failure },
      }),
    );
    store.proofs.set(failedRunId, new Set(["delivery", "verification"]));
    const handler = createOrchestratorFetch(asStore(store), {});
    const cleanup = await request(handler, "POST", "/api/retention/cleanup", {
      projectId,
    });
    expect(cleanup.status).toBe(200);
    expect(cleanup.body.cleaned).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ itemKind: "run-result", itemId: failedRunId }),
      ]),
    );
    const remaining = store.runs.get(failedRunId);
    expect(remaining?.result).toEqual({ failure });
    const after = await request(
      handler,
      "GET",
      `/api/retention?projectId=${projectId}`,
    );
    expect(
      (after.body.items as Array<Record<string, any>>).some(
        (entry) => entry.kind === "run-result" && entry.id === failedRunId,
      ),
    ).toBe(false);
  });

  test("revalidates protection inside the cleanup transaction and refuses newly protected items", async () => {
    const store = new FactoryStore("postgres://unused/invalid");
    const runRow = {
      id: eligibleRunId,
      project_id: projectId,
      status: "succeeded",
      created_at: oldIso,
      finished_at: oldIso,
      result: { summary: "old" },
    };
    const queries: Array<{ sql: string; values?: unknown[] }> = [];
    const fakeClient = {
      async query(sql: string, values?: unknown[]) {
        queries.push({ sql, values });
        if (sql.trim() === "BEGIN" || sql.trim() === "COMMIT") return { rows: [] };
        if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
        if (sql.includes("FROM artifacts") && sql.includes("FOR UPDATE")) {
          return {
            rows: [
              {
                id: "artifact-protected",
                run_id: eligibleRunId,
                created_at: oldIso,
                bytes: "12",
              },
            ],
          };
        }
        if (sql.includes("FROM runs WHERE id = $1::uuid FOR UPDATE")) {
          return { rows: [runRow] };
        }
        if (sql.includes("SELECT policy FROM projects")) {
          return { rows: [{ policy: { retention: { ttlSeconds: retentionTtl } } }] };
        }
        if (sql.includes("FROM run_reviews rr")) {
          return { rows: [{ exists: 1 }] };
        }
        if (sql.includes("FROM run_reworks rw")) return { rows: [] };
        if (sql.includes("task = 'integration-validation'")) return { rows: [] };
        if (sql.includes("acceptance.granted")) return { rows: [] };
        if (sql.includes("FROM run_proofs")) return { rows: [{ kind: "delivery" }] };
        if (sql.includes("FROM artifacts") && sql.includes("kind IN ('report', 'run-summary')")) {
          return { rows: [{ kind: "report" }, { kind: "run-summary" }] };
        }
        if (sql.includes("SELECT now() AS now")) {
          return { rows: [{ now: new Date() }] };
        }
        return { rows: [] };
      },
      release() {},
    };
    (store as unknown as { pool: { connect: () => Promise<typeof fakeClient> } }).pool = {
      connect: async () => fakeClient,
    };
    const result = await store.cleanRetentionArtifact({
      artifactId: "artifact-protected",
      projectId,
      runId: eligibleRunId,
      reason: "retention expired",
    });
    expect(result).toEqual({ cleaned: false, freedBytes: 0, record: null });
    expect(
      queries.some((entry) => entry.sql.includes("INSERT INTO retention_cleanups")),
    ).toBe(false);
    expect(
      queries.some((entry) => entry.sql.includes("UPDATE artifacts SET content = NULL")),
    ).toBe(false);
  });

  test("validates retention policy on project registration and persists valid deadlines", async () => {
    const store = new RetentionStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const rejected = await request(handler, "POST", "/api/projects", {
      id: "bad-retention",
      name: "Bad",
      repoPath: "/repo",
      gitRemote: "/remote.git",
      policy: {
        autonomy: 4,
        allowedModels: ["producer/model#low"],
        retention: { ttlSeconds: { artifact: -5 } },
      },
    });
    expect(rejected.status).toBe(400);
    expect(rejected.body.error).toContain(
      "retention.ttlSeconds.artifact must be a non-negative finite number",
    );
    expect(store.upserted).toHaveLength(0);

    const accepted = await request(handler, "POST", "/api/projects", {
      id: "good-retention",
      name: "Good",
      repoPath: "/repo",
      gitRemote: "/remote.git",
      policy: {
        autonomy: 4,
        allowedModels: ["producer/model#low"],
        retention: {
          ttlSeconds: {
            artifact: 120,
            "recovery-copy": 60,
            "run-result": 30,
            "recovery-area": 10,
          },
        },
      },
    });
    expect(accepted.status).toBe(201);
    expect(accepted.body.policy.retention.ttlSeconds).toEqual({
      artifact: 120,
      "recovery-copy": 60,
      "run-result": 30,
      "recovery-area": 10,
    });
  });
});
