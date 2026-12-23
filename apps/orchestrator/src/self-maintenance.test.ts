import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { validateOperationAudit } from "@software-factory/core";
import type {
  ArtifactRecord,
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  ProofRecord,
  RecordOperationInput,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
  TriggerRecord,
} from "@software-factory/store";
import type { QueueRecord, QueueRegimeRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-github-secret-53";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const deliveredCommit = "b".repeat(40);
const sourceRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const validationRunId = "33333333-3333-4333-8333-333333333333";
const consumerRunId = "44444444-4444-4444-8444-444444444444";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "factory",
    name: "software-factory",
    repoPath: "/repo-factory",
    gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: ["provider/model#low"],
      selfMaintenance: { enabled: true },
    },
    github: {},
    baseSnapshot: {
      ref: baseRef,
      commit: baseCommit,
      observedAt: "2026-12-18T12:00:00.000Z",
    },
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeConsumerProject(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return makeProject({
    id: "consumer",
    name: "Exemplo",
    repoPath: "/repo-consumer",
    gitRemote: "git@github.com:acme/exemplo.git",
    policy: {
      autonomy: 4,
      allowedModels: ["provider/model#low"],
    },
    ...overrides,
  });
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: sourceRunId,
    projectId: "factory",
    task: "implement",
    ticketRef: "FACTORY-53",
    prompt: "change the factory itself",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "producer-runner",
    result: {
      baseRef,
      baseCommit,
      codeDelivery: { commitSha: deliveredCommit },
      model: "producer/model#low",
    },
    error: null,
    selection: null,
    triggerId: "trigger-source",
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
    finishedAt: "2026-12-18T12:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

function makeProof(
  runId: string,
  kind: ProofRecord["kind"],
  overrides: Partial<ProofRecord> = {},
): ProofRecord {
  return {
    id: `${kind}-${runId}`,
    runId,
    projectId: "factory",
    kind,
    baseRef,
    baseCommit,
    evaluatedCommit: deliveredCommit,
    evidence: [{ kind: `${kind}-evidence`, checksum: "c".repeat(64) }],
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

function makeReview(overrides: Partial<RunReviewRecord> = {}): RunReviewRecord {
  return {
    id: "review-record-1",
    reviewRunId,
    sourceRunId,
    projectId: "factory",
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit: deliveredCommit,
    diffChecksum: "e".repeat(64),
    sourceContextChecksum: "f".repeat(64),
    sourceDeliveryChecksum: "1".repeat(64),
    reviewer: {
      runId: reviewRunId,
      runnerId: "review-runner",
      role: "reviewer",
      harness: "opencode",
      agent: "open-go/review#low",
    },
    verdict: "approved",
    findings: [],
    checks: [
      {
        name: "implemented-file",
        command: "test -f implemented.txt",
        source: "runner",
        status: "passed",
        exitCode: 0,
        timedOut: false,
        outputChecksum: "2".repeat(64),
        durationMs: 3,
      },
    ],
    evidence: [{ kind: "diff", checksum: "e".repeat(64), bytes: 12 }],
    bindingChecksum: "3".repeat(64),
    artifactChecksum: "4".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

function makeValidation(
  overrides: Partial<RunValidationRecord> = {},
): RunValidationRecord {
  return {
    id: "validation-record-1",
    validationRunId,
    sourceRunId,
    reviewRunId,
    branchOwnerRunId: sourceRunId,
    projectId: "factory",
    status: "valid",
    baseRef,
    baseCommit,
    evaluatedCommit: deliveredCommit,
    sourceBaseRef: baseRef,
    sourceBaseCommit: baseCommit,
    trigger: "approved-candidate",
    conflictFiles: [],
    composedTree: "d".repeat(40),
    alreadyIntegrated: false,
    verdict: "valid",
    artifactChecksum: "5".repeat(64),
    bindingChecksum: "6".repeat(64),
    evidence: [],
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:04.000Z",
    ...overrides,
  } as RunValidationRecord;
}

class SelfMaintenanceStore {
  projects = new Map<string, ProjectRecord>([
    ["factory", makeProject()],
    ["consumer", makeConsumerProject()],
  ]);
  runs = new Map<string, RunRecord>();
  proofs: ProofRecord[] = [];
  reviews: RunReviewRecord[] = [];
  validations: RunValidationRecord[] = [];
  operations: OperationRecord[] = [];
  publications: RunPublicationRecord[] = [];
  queues: QueueRecord[] = [];
  regimes: QueueRegimeRecord[] = [];
  triggers: TriggerRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
  }> = [];
  artifactsByRun = new Map<string, ArtifactRecord[]>();

  constructor() {
    this.runs.set(sourceRunId, makeRun());
    this.runs.set(
      reviewRunId,
      makeRun({
        id: reviewRunId,
        task: "automated-review",
        triggerId: null,
        result: {
          baseRef,
          baseCommit,
          commitSha: deliveredCommit,
          model: "open-go/review#low",
        },
        finishedAt: "2026-12-18T12:00:03.000Z",
      }),
    );
    this.runs.set(
      validationRunId,
      makeRun({
        id: validationRunId,
        task: "integration-validation",
        triggerId: null,
        result: {
          baseRef,
          baseCommit,
          commitSha: deliveredCommit,
          model: "validation/model#low",
        },
        finishedAt: "2026-12-18T12:00:04.000Z",
      }),
    );
    this.runs.set(
      consumerRunId,
      makeRun({
        id: consumerRunId,
        projectId: "consumer",
        ticketRef: "EXEMPLO-1",
      }),
    );
    this.proofs = [
      makeProof(sourceRunId, "delivery"),
      makeProof(sourceRunId, "verification"),
      makeProof(reviewRunId, "delivery"),
      makeProof(reviewRunId, "verification"),
      makeProof(reviewRunId, "review"),
      makeProof(validationRunId, "delivery"),
      makeProof(validationRunId, "verification"),
      makeProof(validationRunId, "validation"),
    ];
    this.reviews = [makeReview()];
    this.validations = [makeValidation()];
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ?? null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()];
  }

  async upsertProject(input: Record<string, unknown>): Promise<ProjectRecord> {
    const id = String(input.id);
    const existing = this.projects.get(id);
    const project: ProjectRecord = {
      id,
      name: String(input.name ?? id),
      repoPath: String(input.repoPath ?? ""),
      gitRemote: String(input.gitRemote ?? ""),
      baseBranch: String(input.baseBranch ?? "dev"),
      policy:
        typeof input.policy === "object" && input.policy !== null
          ? (input.policy as Record<string, unknown>)
          : {},
      github:
        typeof input.github === "object" && input.github !== null
          ? (input.github as Record<string, unknown>)
          : {},
      baseSnapshot: existing?.baseSnapshot ?? null,
      createdAt: existing?.createdAt ?? "2026-12-18T12:00:00.000Z",
    };
    this.projects.set(id, project);
    return project;
  }

  async getRun(id: string): Promise<RunRecord | null> {
    return this.runs.get(id) ?? null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()];
  }

  async listArtifacts(runId: string): Promise<ArtifactRecord[]> {
    return this.artifactsByRun.get(runId) ?? [];
  }

  async listProofs(
    options: { projectId?: string; runId?: string } = {},
  ): Promise<ProofRecord[]> {
    return this.proofs.filter(
      (proof) =>
        (!options.projectId || proof.projectId === options.projectId) &&
        (!options.runId || proof.runId === options.runId),
    );
  }

  async listRunProofs(runId: string): Promise<ProofRecord[]> {
    return this.proofs.filter((proof) => proof.runId === runId);
  }

  async listRunReviews(): Promise<RunReviewRecord[]> {
    return this.reviews;
  }

  async getRunReviewForRun(
    runId: string,
  ): Promise<RunReviewRecord | null> {
    return (
      this.reviews.find(
        (review) =>
          review.reviewRunId === runId || review.sourceRunId === runId,
      ) ?? null
    );
  }

  async listRunValidations(): Promise<RunValidationRecord[]> {
    return this.validations;
  }

  async getRunValidationForRun(
    runId: string,
  ): Promise<RunValidationRecord | null> {
    return (
      this.validations.find(
        (validation) =>
          validation.validationRunId === runId ||
          validation.sourceRunId === runId,
      ) ?? null
    );
  }

  async listRunPublications(): Promise<RunPublicationRecord[]> {
    return this.publications;
  }

  async getRunPublication(
    runId: string,
  ): Promise<RunPublicationRecord | null> {
    return this.publications.find((entry) => entry.runId === runId) ?? null;
  }

  async listOperations(
    options: { projectId?: string; kind?: string; limit?: number } = {},
  ): Promise<OperationRecord[]> {
    return this.operations.filter(
      (operation) =>
        (!options.projectId || operation.projectId === options.projectId) &&
        (!options.kind || operation.kind === options.kind),
    );
  }

  async getOperation(id: string): Promise<OperationRecord | null> {
    return this.operations.find((operation) => operation.id === id) ?? null;
  }

  async recordOperation(
    input: RecordOperationInput,
  ): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...input,
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? "2026-12-18T12:00:05.000Z",
    };
    this.operations.unshift(record);
    this.events.push({
      runId: record.runId,
      type: "operation.recorded",
      data: { ...record },
    });
    return record;
  }

  async listRunQueues(
    options: { projectId?: string } = {},
  ): Promise<QueueRecord[]> {
    return this.queues.filter(
      (queue) => !options.projectId || queue.projectId === options.projectId,
    );
  }

  async listQueueRegimes(
    options: { projectId?: string } = {},
  ): Promise<QueueRegimeRecord[]> {
    return this.regimes.filter(
      (regime) => !options.projectId || regime.projectId === options.projectId,
    );
  }

  async syncRunQueues() {}

  async listTriggers(): Promise<TriggerRecord[]> {
    return this.triggers;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ) {
    this.events.push({ runId, type, data });
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event, index) => ({
        id: `event-${index}`,
        ...event,
        createdAt: "2026-12-18T12:00:06.000Z",
      }));
  }

  async reconcile() {
    return { changed: false };
  }
}

function asStore(store: SelfMaintenanceStore): FactoryStore {
  return store as unknown as FactoryStore;
}

function handlerFor(store: SelfMaintenanceStore) {
  return createOrchestratorFetch(
    asStore(store),
    { FACTORY_GITHUB_TOKEN: SECRET },
    {
      executeIntegration: async () => ({
        integratedCommit: deliveredCommit,
        alreadyIntegrated: false,
        mergeCommit: deliveredCommit,
        cleanup: {
          required: true,
          status: "completed" as const,
          actions: ["mock integration"],
        },
      }),
    },
  );
}

const integrationRequest = {
  actor: { id: "operator", surface: "api" },
  reason: "authorized IntraCode integration",
  confirmation: { confirmed: true, by: "operator" },
};

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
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
  return { status: response.status, body: await response.json() };
}

describe("self-maintenance human approval API", () => {
  test("refuses IntraCode integration without explicit human approval and authorizes after approval", async () => {
    const store = new SelfMaintenanceStore();
    const handler = handlerFor(store);

    const stateBefore = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/self-maintenance`,
    );
    expect(stateBefore.status).toBe(200);
    expect(stateBefore.body).toMatchObject({
      runId: sourceRunId,
      projectId: "factory",
      required: true,
      status: "pending",
      allowed: false,
      reasons: ["human-approval-required"],
      requiredAction: "human-approval",
      decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
      origin: expect.objectContaining({
        projectId: "factory",
        task: "implement",
        runId: sourceRunId,
        evaluatedCommit: deliveredCommit,
        matchedBy: "factory-repository",
      }),
      independentReview: expect.objectContaining({
        required: true,
        ok: true,
        status: "approved",
        verdict: "approved",
      }),
      humanApproval: expect.objectContaining({
        required: true,
        ok: false,
        status: "pending",
      }),
    });

    const refused = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      integrationRequest,
    );
    expect(refused.status).toBe(409);
    expect(refused.body.allowed).toBe(false);
    expect(refused.body.accepted).toBe(false);
    expect(refused.body.reasons).toContain("human-approval-required");
    expect(refused.body.requiredAction).toBe("human-approval");
    expect(refused.body.selfMaintenance).toMatchObject({
      required: true,
      status: "pending",
      decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
    });
    const refusedEvent = store.events.find(
      (event) => event.type === "integration.refused",
    );
    expect(refusedEvent?.data.selfMaintenance).toMatchObject({
      required: true,
      status: "pending",
      origin: expect.objectContaining({
        projectId: "factory",
        task: "implement",
      }),
    });

    const pendingCenter = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=factory",
    );
    expect(pendingCenter.status).toBe(200);
    expect(pendingCenter.body.selfMaintenance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: sourceRunId,
          status: "pending",
          decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
          actions: [
            "approve-self-maintenance",
            "reject-self-maintenance",
          ],
        }),
      ]),
    );
    const pendingDecision = pendingCenter.body.pendingDecisions.find(
      (entry: any) =>
        entry.kind === "self-maintenance-approval" &&
        entry.runId === sourceRunId,
    );
    expect(pendingDecision).toMatchObject({
      id: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
      kind: "self-maintenance-approval",
      source: "self-maintenance",
      projectId: "factory",
      status: "pending",
      actions: ["approve-self-maintenance", "reject-self-maintenance"],
    });

    const blockedApproval = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: "alice", surface: "api" },
        reason: `approve IntraCode change ${SECRET}`,
      },
    );
    expect(blockedApproval.status).toBe(201);
    expect(blockedApproval.body.decision).toBe("accepted");
    expect(blockedApproval.body.choice).toBe("approved");
    expect(blockedApproval.body.decisionId).toBe(
      `self-maintenance:${sourceRunId}:${deliveredCommit}`,
    );
    expect(blockedApproval.body.operation).toMatchObject({
      kind: "approve-decision",
      decision: "accepted",
      actor: { id: "alice", surface: "api" },
      input: expect.objectContaining({
        decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
        reason: expect.stringContaining("[redacted]"),
      }),
      result: expect.objectContaining({
        status: "accepted",
        decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
        choice: "approved",
        approved: true,
        runId: sourceRunId,
        evaluatedCommit: deliveredCommit,
        origin: expect.objectContaining({
          projectId: "factory",
          task: "implement",
          evaluatedCommit: deliveredCommit,
        }),
      }),
    });
    expect(
      validateOperationAudit(blockedApproval.body.operation, {
        knownSecrets: [SECRET],
      }),
    ).toEqual({ ok: true, errors: [] });
    expect(JSON.stringify(blockedApproval.body)).not.toContain(SECRET);

    const stateAfter = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/self-maintenance`,
    );
    expect(stateAfter.status).toBe(200);
    expect(stateAfter.body).toMatchObject({
      status: "approved",
      allowed: true,
      reasons: [],
      humanApproval: expect.objectContaining({
        ok: true,
        status: "approved",
        actorId: "alice",
        operationId: blockedApproval.body.operation.id,
        reason: expect.stringContaining("[redacted]"),
      }),
    });

    const allowed = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      integrationRequest,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.allowed).toBe(true);
    expect(allowed.body.reasons).not.toContain("human-approval-required");
    expect(allowed.body.selfMaintenance).toMatchObject({
      required: true,
      status: "approved",
      allowed: true,
      humanApproval: expect.objectContaining({
        status: "approved",
        actorId: "alice",
      }),
    });
    const grantedEvent = store.events.find(
      (event) => event.type === "integration.granted",
    );
    expect(grantedEvent?.data.selfMaintenance).toMatchObject({
      required: true,
      status: "approved",
      humanApproval: expect.objectContaining({ actorId: "alice" }),
    });
    expect(JSON.stringify(grantedEvent?.data)).not.toContain(SECRET);

    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=factory",
    );
    expect(center.status).toBe(200);
    expect(center.body.selfMaintenance).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: sourceRunId,
          decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
          status: "approved",
          humanApproval: expect.objectContaining({
            status: "approved",
            actorId: "alice",
          }),
          independentReview: expect.objectContaining({ ok: true }),
        }),
      ]),
    );
    expect(
      center.body.approvals.some(
        (approval: any) =>
          approval.operationId === blockedApproval.body.operation.id &&
          approval.kind === "approve-decision" &&
          approval.status === "approved",
      ),
    ).toBe(true);
    expect(JSON.stringify(center.body)).not.toContain(SECRET);

    const consumerRefused = await request(
      handler,
      "POST",
      `/api/runs/${consumerRunId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: "alice", surface: "api" },
        reason: "not applicable",
      },
    );
    expect(consumerRefused.status).toBe(409);
    const consumerState = await request(
      handler,
      "GET",
      `/api/runs/${consumerRunId}/self-maintenance`,
    );
    expect(consumerState.body).toMatchObject({
      required: false,
      status: "not-required",
      allowed: true,
    });
    const consumerIntegration = await request(
      handler,
      "POST",
      `/api/runs/${consumerRunId}/integration`,
      integrationRequest,
    );
    expect(consumerIntegration.body.selfMaintenance.required).toBe(false);
  });

  test("keeps independent review mandatory after human approval and records rejection with reason", async () => {
    const store = new SelfMaintenanceStore();
    store.reviews = [];
    store.proofs = store.proofs.filter((proof) => proof.kind !== "review");
    const handler = handlerFor(store);
    const approval = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: "alice", surface: "cli" },
        reason: "human approves the IntraCode change",
      },
    );
    expect(approval.status).toBe(201);
    const refused = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      integrationRequest,
    );
    expect(refused.status).toBe(409);
    expect(refused.body.reasons).toContain("independent-review-required");
    expect(refused.body.reasons).not.toContain("human-approval-required");
    expect(refused.body.selfMaintenance).toMatchObject({
      required: true,
      status: "approved",
      allowed: false,
      humanApproval: expect.objectContaining({ ok: true, status: "approved" }),
      independentReview: expect.objectContaining({ ok: false }),
    });

    const rejectStore = new SelfMaintenanceStore();
    const rejectHandler = handlerFor(rejectStore);
    const rejected = await request(
      rejectHandler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/reject`,
      {
        actor: { id: "alice", surface: "api" },
        reason: "not safe to integrate",
      },
    );
    expect(rejected.status).toBe(201);
    expect(rejected.body).toMatchObject({
      choice: "rejected",
      operation: expect.objectContaining({
        kind: "reject-decision",
        decision: "accepted",
        result: expect.objectContaining({
          choice: "rejected",
          rejected: true,
          approved: false,
          reason: "not safe to integrate",
        }),
      }),
      selfMaintenance: expect.objectContaining({
        status: "rejected",
        allowed: false,
        reasons: ["human-approval-rejected"],
        requiredAction: "human-approval",
        humanApproval: expect.objectContaining({
          status: "rejected",
          actorId: "alice",
          reason: "not safe to integrate",
        }),
      }),
    });
    const rejectRefused = await request(
      rejectHandler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      integrationRequest,
    );
    expect(rejectRefused.status).toBe(409);
    expect(rejectRefused.body.reasons).toContain("human-approval-rejected");
    expect(rejectRefused.body.requiredAction).toBe("human-approval");

    const rejectedCenter = await request(
      rejectHandler,
      "GET",
      "/api/decisions-center?projectId=factory",
    );
    expect(rejectedCenter.body.selfMaintenance[0]).toMatchObject({
      status: "rejected",
      humanApproval: expect.objectContaining({
        status: "rejected",
        reason: "not safe to integrate",
      }),
    });
    expect(
      rejectedCenter.body.approvals.some(
        (entry: any) =>
          entry.kind === "reject-decision" &&
          entry.status === "rejected" &&
          entry.reason === "not safe to integrate",
      ),
    ).toBe(true);

    const laterApproval = await request(
      rejectHandler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approve`,
      {
        actor: { id: "bob", surface: "web" },
        reason: "reviewed again and safe",
      },
    );
    expect(laterApproval.status).toBe(201);
    const allowed = await request(
      rejectHandler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      integrationRequest,
    );
    expect(allowed.status).toBe(200);
    expect(allowed.body.selfMaintenance).toMatchObject({
      status: "approved",
      allowed: true,
      humanApproval: expect.objectContaining({ actorId: "bob" }),
    });
  });

  test("validates self-maintenance policy on project registration and rejects stale or invalid decisions", async () => {
    const store = new SelfMaintenanceStore();
    const handler = handlerFor(store);
    const invalidPolicy = await request(handler, "POST", "/api/projects", {
      id: "factory-invalid",
      name: "IntraCode Invalid",
      repoPath: "/repo-invalid",
      gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: ["provider/model#low"],
        selfMaintenance: { requireHumanApproval: false },
      },
    });
    expect(invalidPolicy.status).toBe(400);
    expect(invalidPolicy.body.error).toContain("requireHumanApproval");

    const validPolicy = await request(handler, "POST", "/api/projects", {
      id: "factory-valid",
      name: "IntraCode Valid",
      repoPath: "/repo-valid",
      gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: ["provider/model#low"],
        selfMaintenance: {
          enabled: true,
          repositories: ["Intra-Coder/IntraCode"],
          requireHumanApproval: true,
        },
      },
    });
    expect(validPolicy.status).toBe(201);

    const staleCommit = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: "alice", surface: "api" },
        reason: "approves another commit",
        evaluatedCommit: "f".repeat(40),
      },
    );
    expect(staleCommit.status).toBe(409);
    expect(staleCommit.body.expectedEvaluatedCommit).toBe(deliveredCommit);

    const missingActor = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approval`,
      { decision: "approve", reason: "no actor" },
    );
    expect(missingActor.status).toBe(400);
    expect(missingActor.body.operation.decision).toBe("blocked");
    expect(store.operations).toHaveLength(1);

    const sanitized = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: `alice ${SECRET}`, surface: "api" },
        reason: `approves with ${SECRET}`,
        recommendation: {
          source: "model/decisions#v1",
          choice: "rejected",
          reasoning: "private model chain of thought",
        },
        input: { reasoning: "private human reasoning" },
      },
    );
    expect(sanitized.status).toBe(201);
    const serialized = JSON.stringify(sanitized.body);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain("private model chain of thought");
    expect(serialized).not.toContain("private human reasoning");
    expect(serialized).not.toContain('"reasoning"');
    expect(sanitized.body.operation.actor.id).toContain("[redacted]");
    expect(sanitized.body.operation.recommendation).toMatchObject({
      source: "model/decisions#v1",
      choice: "rejected",
    });
    const auditValidation = validateOperationAudit(sanitized.body.operation, {
      knownSecrets: [SECRET],
    });
    expect(auditValidation).toEqual({ ok: true, errors: [] });
    const event = store.events.find(
      (entry) => entry.type === "self-maintenance.decision",
    );
    expect(event?.data).toMatchObject({
      decisionId: `self-maintenance:${sourceRunId}:${deliveredCommit}`,
      origin: expect.objectContaining({
        projectId: "factory",
        task: "implement",
      }),
      humanDecision: expect.objectContaining({
        choice: "approved",
        actorId: expect.stringContaining("[redacted]"),
      }),
      result: expect.objectContaining({
        status: "accepted",
        approved: true,
        rejected: false,
      }),
    });
    expect(JSON.stringify(event?.data)).not.toContain(SECRET);
    expect(JSON.stringify(event?.data)).not.toContain("private");
  });

  test("redacts non-regex provider keys and supports central approve/reject actions", async () => {
    const store = new SelfMaintenanceStore();
    const providerSecret = "AIzaSySelfMaintenanceProviderKey987654321";
    const handler = createOrchestratorFetch(
      asStore(store),
      {
        FACTORY_GITHUB_TOKEN: SECRET,
        FACTORY_GEMINI_API_KEY: providerSecret,
      },
      {
        knownSecrets: [providerSecret],
        executeIntegration: async () => ({
          integratedCommit: deliveredCommit,
          alreadyIntegrated: false,
          mergeCommit: deliveredCommit,
          cleanup: {
            required: true,
            status: "completed" as const,
            actions: ["mock integration"],
          },
        }),
      },
    );
    const approved = await request(
      handler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "approve-self-maintenance",
        input: {
          runId: sourceRunId,
          reason: `approved with ${providerSecret}`,
        },
        actor: { id: "dashboard", surface: "web" },
      },
    );
    expect(approved.status).toBe(201);
    expect(approved.body.status).toBe("accepted");
    expect(approved.body.operation).toMatchObject({
      kind: "approve-decision",
      decision: "accepted",
      actor: { id: "dashboard", surface: "web" },
    });
    expect(JSON.stringify(approved.body)).not.toContain(providerSecret);
    expect(JSON.stringify(store.operations)).not.toContain(providerSecret);
    expect(JSON.stringify(store.events)).not.toContain(providerSecret);

    const state = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/self-maintenance`,
    );
    expect(state.status).toBe(200);
    expect(state.body.status).toBe("approved");
    expect(JSON.stringify(state.body)).not.toContain(providerSecret);

    // Rejecting through the central action records the decision as well.
    const secondStore = new SelfMaintenanceStore();
    const secondHandler = createOrchestratorFetch(
      asStore(secondStore),
      {
        FACTORY_GITHUB_TOKEN: SECRET,
        FACTORY_GEMINI_API_KEY: providerSecret,
      },
      { knownSecrets: [providerSecret] },
    );
    const refusedIntegration = await request(
      secondHandler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        reason: `authorize with ${providerSecret}`,
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(refusedIntegration.status).toBe(409);
    expect(JSON.stringify(refusedIntegration.body)).not.toContain(
      providerSecret,
    );
    expect(JSON.stringify(secondStore.operations)).not.toContain(
      providerSecret,
    );
    expect(JSON.stringify(secondStore.events)).not.toContain(providerSecret);
    const rejected = await request(
      secondHandler,
      "POST",
      "/api/decisions-center/actions",
      {
        kind: "reject-self-maintenance",
        input: { runId: sourceRunId, reason: "not safe yet" },
        actor: { id: "dashboard", surface: "web" },
      },
    );
    expect(rejected.status).toBe(201);
    expect(rejected.body.operation).toMatchObject({
      kind: "reject-decision",
      decision: "accepted",
    });
  });
});
