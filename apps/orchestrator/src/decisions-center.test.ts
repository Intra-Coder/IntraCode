import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  ACCEPTANCE_STATE_LABELS,
  ACCEPTANCE_STATES,
  buildRunContext,
  serializeRunContext,
  type RunContextInput,
} from "@software-factory/core";
import type {
  ArtifactRecord,
  FactoryStore,
  OperationRecord,
  ProjectRecord,
  ProofRecord,
  RunContextArtifactRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
  TriggerRecord,
} from "@software-factory/store";
import type { QueueRecord, QueueRegimeRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-github-secret-90";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const deliveredCommit = "b".repeat(40);
const blockedRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const acceptedRunId = "33333333-3333-4333-8333-333333333333";

function sha256(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex");
}

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: { autonomy: 2, allowedModels: ["provider/model#low"] },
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

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: blockedRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-90",
    prompt: "implement the decisions center",
    status: "blocked",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "producer-runner",
    result: {
      reason: "implementation-paused",
      model: "producer/model#low",
      reasoning: "private chain of thought",
      note: `failed with ${SECRET}`,
    },
    error: `implementation paused: review queue exceeds threshold (${SECRET})`,
    selection: null,
    triggerId: "trigger-blocked",
    issueNumber: 90,
    issueId: "I_90",
    issueRepository: "acme/app",
    issueAuthor: "alice",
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

function makeArtifact(
  runId: string,
  kind: string,
  overrides: Partial<ArtifactRecord> = {},
): ArtifactRecord {
  const content = `${kind} content for ${runId}`;
  return {
    id: `artifact-${runId}-${kind}`,
    runId,
    kind,
    path: `/tmp/${runId}/${kind}.txt`,
    checksum: sha256(content),
    metadata: { bytes: content.length },
    createdAt: "2026-12-18T12:00:02.000Z",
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
    projectId: "fixture",
    kind,
    baseRef,
    baseCommit,
    evaluatedCommit: deliveredCommit,
    evidence: [
      { kind: "run-summary", checksum: "c".repeat(64) },
      { kind: "report", checksum: "d".repeat(64) },
    ],
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T12:00:02.000Z",
    updatedAt: "2026-12-18T12:00:02.000Z",
    ...overrides,
  };
}

function makeReview(overrides: Partial<RunReviewRecord> = {}): RunReviewRecord {
  return {
    id: "review-record-1",
    reviewRunId,
    sourceRunId: acceptedRunId,
    projectId: "fixture",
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

function makeOperation(
  overrides: Partial<OperationRecord> = {},
): OperationRecord {
  const kind = overrides.kind ?? "authorize-integration";
  return {
    id: `operation-${kind}`,
    projectId: "fixture",
    kind,
    actor: { id: "alice", surface: "api" },
    input: { runId: acceptedRunId },
    decision: "requires-confirmation",
    policies: [
      {
        name: "confirmation",
        ok: false,
        reason: "confirmation required",
        details: { required: true, confirmed: false },
      },
    ],
    alternatives: [
      { option: "accepted", selected: false, reason: "confirmation required" },
      {
        option: "blocked",
        selected: false,
        reason: "confirmation required",
      },
      {
        option: "requires-confirmation",
        selected: true,
        reason: "confirmation required",
      },
    ],
    recommendation: null,
    effectiveChoice: "requires-confirmation",
    result: { status: "requires-confirmation", reason: "confirmation required" },
    cleanup: { required: false, status: "not-required", actions: [] },
    triggerId: null,
    runId: acceptedRunId,
    createdAt: "2026-12-18T12:00:04.000Z",
    ...overrides,
  };
}

function makeContextInput(
  run: RunRecord,
  project: ProjectRecord,
  artifacts: ArtifactRecord[],
): RunContextInput {
  return {
    run: {
      id: run.id,
      task: run.task,
      ticketRef: run.ticketRef,
      prompt: run.prompt,
      createdAt: run.createdAt,
    },
    project: {
      id: project.id,
      name: project.name,
      baseBranch: project.baseBranch,
      policy: project.policy,
    },
    base: { ref: baseRef, commit: baseCommit },
    requirements: run.requirements,
    attempts: [],
    artifacts: artifacts
      .filter((artifact) => artifact.kind !== "run-context")
      .map((artifact) => ({
        kind: artifact.kind,
        path: artifact.path,
        checksum: artifact.checksum ?? "0".repeat(64),
      })),
    delivery: { state: "blocked", proof: null },
    cleanup: { state: "unknown", worktreeRemoved: null, reasons: [] },
  };
}

function makeContextArtifact(
  run: RunRecord,
  project: ProjectRecord,
  artifacts: ArtifactRecord[],
): RunContextArtifactRecord {
  const facts = makeContextInput(run, project, artifacts);
  const content = serializeRunContext(buildRunContext(facts));
  const checksum = sha256(content);
  return {
    id: `run-context-${run.id}`,
    runId: run.id,
    kind: "run-context",
    path: `/tmp/${run.id}/run-context.json`,
    checksum,
    metadata: {},
    createdAt: "2026-12-18T12:00:02.000Z",
    content,
  };
}

class DecisionsCenterStore {
  projects = new Map<string, ProjectRecord>([
    ["fixture", makeProject()],
    [
      "other",
      makeProject({
        id: "other",
        name: "Other",
        baseSnapshot: null,
      }),
    ],
  ]);
  runs = new Map<string, RunRecord>([
    [blockedRunId, makeRun()],
  ]);
  artifactsByRun = new Map<string, ArtifactRecord[]>();
  contextArtifacts = new Map<string, RunContextArtifactRecord>();
  proofs: ProofRecord[] = [makeProof(blockedRunId, "delivery")];
  reviews: RunReviewRecord[] = [];
  validations: RunValidationRecord[] = [];
  reworks: Array<Record<string, unknown>> = [];
  publications: RunPublicationRecord[] = [];
  operations: OperationRecord[] = [];
  queues: QueueRecord[] = [];
  regimes: QueueRegimeRecord[] = [];
  triggers: TriggerRecord[] = [];
  events: Array<Record<string, unknown>> = [];

  constructor() {
    const blockedArtifacts = [
      makeArtifact(blockedRunId, "report", {
        metadata: {
          bytes: 42,
          note: `contains ${SECRET}`,
          reasoning: "private reasoning",
        },
      }),
      makeArtifact(blockedRunId, "run-summary"),
    ];
    const contextArtifact = makeContextArtifact(
      this.runs.get(blockedRunId)!,
      this.projects.get("fixture")!,
      blockedArtifacts,
    );
    this.contextArtifacts.set(blockedRunId, contextArtifact);
    this.artifactsByRun.set(blockedRunId, [
      ...blockedArtifacts,
      {
        id: contextArtifact.id,
        runId: blockedRunId,
        kind: "run-context",
        path: contextArtifact.path,
        checksum: contextArtifact.checksum,
        metadata: contextArtifact.metadata,
        createdAt: contextArtifact.createdAt,
      },
    ]);
    this.queues = [
      {
        projectId: "fixture",
        task: "implement",
        status: "blocked",
        count: 1,
        updatedAt: "2026-12-18T12:00:05.000Z",
      },
      {
        projectId: "fixture",
        task: "implement",
        status: "queued",
        count: 2,
        updatedAt: "2026-12-18T12:00:05.000Z",
      },
    ];
    this.regimes = [
      {
        projectId: "fixture",
        regime: "paused",
        implementationPaused: true,
        threshold: 1,
        reviewQueueLength: 2,
        reviewQueueByTask: {
          "automated-review": 2,
          rework: 0,
          "integration-validation": 0,
        },
        pausedTasks: ["implement", "ratchet"],
        source: "threshold",
        reason: "review/integration queue 2 exceeds threshold 1",
        updatedAt: "2026-12-18T12:00:05.000Z",
      },
    ];
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ?? null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()];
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

  async getRunContextArtifact(
    runId: string,
  ): Promise<RunContextArtifactRecord | null> {
    return this.contextArtifacts.get(runId) ?? null;
  }

  async getRunContextLifecycle(runId: string) {
    const artifact = this.contextArtifacts.get(runId);
    return {
      packagedChecksum: artifact?.checksum ?? null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
    };
  }

  async getRunContextFacts(runId: string): Promise<RunContextInput> {
    const run = this.runs.get(runId);
    if (!run) throw new Error(`missing run ${runId}`);
    const project = this.projects.get(run.projectId);
    if (!project) throw new Error(`missing project ${run.projectId}`);
    return makeContextInput(
      run,
      project,
      this.artifactsByRun.get(runId) ?? [],
    );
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

  async listRunValidations(): Promise<RunValidationRecord[]> {
    return this.validations;
  }

  async listRunReworks(): Promise<Array<Record<string, unknown>>> {
    return this.reworks;
  }

  async listRunPublications(): Promise<RunPublicationRecord[]> {
    return this.publications;
  }

  async getRunPublication(runId: string): Promise<RunPublicationRecord | null> {
    return this.publications.find((entry) => entry.runId === runId) ?? null;
  }

  async getReviewPublication() {
    return null;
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

  async reconcile() {
    return { changed: false };
  }
}

function asStore(store: DecisionsCenterStore): FactoryStore {
  return store as unknown as FactoryStore;
}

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

function seedAcceptedDelivery(store: DecisionsCenterStore): void {
  const acceptedRun = makeRun({
    id: acceptedRunId,
    status: "succeeded",
    ticketRef: "TICKET-90-ACCEPTED",
    triggerId: "trigger-accepted",
    issueNumber: 91,
    issueId: "I_91",
    error: null,
    result: {
      reason: null,
      model: "producer/model#low",
      codeDelivery: { commitSha: deliveredCommit },
    },
    finishedAt: "2026-12-18T12:00:03.000Z",
  });
  store.runs.set(acceptedRunId, acceptedRun);
  store.runs.set(
    reviewRunId,
    makeRun({
      id: reviewRunId,
      task: "automated-review",
      ticketRef: "TICKET-90-ACCEPTED",
      status: "succeeded",
      triggerId: null,
      issueNumber: null,
      issueId: null,
      issueRepository: null,
      issueAuthor: null,
      error: null,
      result: {
        baseRef,
        baseCommit,
        commitSha: deliveredCommit,
        model: "open-go/review#low",
      },
    }),
  );
  store.proofs.push(
    makeProof(acceptedRunId, "delivery"),
    makeProof(acceptedRunId, "verification"),
    makeProof(reviewRunId, "delivery"),
    makeProof(reviewRunId, "verification"),
    makeProof(reviewRunId, "review"),
  );
  store.reviews = [makeReview()];
}

describe("decisions center API", () => {
  test("exposes integration validation evidence, conflict files and rework action in the center", async () => {
    const store = new DecisionsCenterStore();
    const validationRunId = "88888888-2222-4333-8444-555555555555";
    store.validations.push({
      version: 1,
      id: "validation-conflict-1",
      validationRunId,
      sourceRunId: blockedRunId,
      reviewRunId,
      branchOwnerRunId: blockedRunId,
      projectId: "fixture",
      status: "conflict",
      baseRef,
      baseCommit,
      evaluatedCommit: deliveredCommit,
      sourceBaseRef: baseRef,
      sourceBaseCommit: baseCommit,
      trigger: "base-advanced",
      conflictFiles: ["src/conflict.ts"],
      composedTree: null,
      alreadyIntegrated: false,
      verdict: "conflict",
      evidence: [
        { kind: "report", checksum: "1".repeat(64), bytes: 10 },
        { kind: "run-summary", checksum: "2".repeat(64), bytes: 12 },
      ],
      bindingChecksum: "3".repeat(64),
      artifactChecksum: "4".repeat(64),
      rejectionReasons: [],
      failure: null,
      createdAt: "2026-12-18T12:00:04.000Z",
      updatedAt: "2026-12-18T12:00:04.000Z",
    });
    store.proofs.push(
      makeProof(validationRunId, "validation", {
        baseCommit,
        evaluatedCommit: deliveredCommit,
      }),
    );
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    expect(response.body.blockedRuns[0].validation).toMatchObject({
      validationRunId,
      status: "conflict",
      verdict: "conflict",
      conflictFiles: ["src/conflict.ts"],
      trigger: "base-advanced",
      requiredAction: "rework",
      evidence: [
        { kind: "report", checksum: "1".repeat(64) },
        { kind: "run-summary", checksum: "2".repeat(64) },
      ],
    });
    expect(response.body.blockedRuns[0].actions).toContain("rework");
    expect(
      response.body.blockedRuns[0].proofs.some(
        (proof: { runId: string; kind: string }) =>
          proof.runId === validationRunId && proof.kind === "validation",
      ),
    ).toBe(true);
    expect(
      response.body.blockedRuns[0].evidence.some(
        (entry: { source: string; runId: string }) =>
          entry.source === "validation" && entry.runId === validationRunId,
      ),
    ).toBe(true);
    const acceptanceRun = response.body.acceptance.runs.find(
      (entry: { runId: string }) => entry.runId === blockedRunId,
    );
    expect(acceptanceRun.validation).toMatchObject({
      verdict: "conflict",
      conflictFiles: ["src/conflict.ts"],
      requiredAction: "rework",
    });
  });

  test("asks for the integration of a delivery only when nothing else is missing", async () => {
    const store = new DecisionsCenterStore();
    seedAcceptedDelivery(store);
    const validationRunId = "99999999-2222-4333-8444-555555555555";
    const read = async () => {
      const { body } = await request(
        createOrchestratorFetch(asStore(store), {}),
        "GET",
        "/api/decisions-center?projectId=fixture",
      );
      return body.pendingDecisions.filter(
        (entry: any) => entry.kind === "ready-to-integrate",
      );
    };
    expect(await read()).toEqual([]);

    store.proofs.push(makeProof(acceptedRunId, "review"));
    store.validations.push({
      version: 1,
      id: "validation-ok",
      validationRunId,
      sourceRunId: acceptedRunId,
      reviewRunId,
      branchOwnerRunId: acceptedRunId,
      projectId: "fixture",
      status: "valid",
      baseRef,
      baseCommit,
      evaluatedCommit: deliveredCommit,
      sourceBaseRef: baseRef,
      sourceBaseCommit: baseCommit,
      trigger: "review-approved",
      conflictFiles: [],
      composedTree: "e".repeat(40),
      alreadyIntegrated: false,
      verdict: "valid",
      evidence: [],
      bindingChecksum: "3".repeat(64),
      artifactChecksum: "4".repeat(64),
      rejectionReasons: [],
      failure: null,
      createdAt: "2026-12-18T12:00:04.000Z",
      updatedAt: "2026-12-18T12:00:04.000Z",
    } as RunValidationRecord);
    store.proofs.push(makeProof(validationRunId, "validation"));
    expect(await read()).toEqual([
      expect.objectContaining({
        id: `delivery:${acceptedRunId}`,
        runId: acceptedRunId,
        // With autonomy 2, IntraCode prepares and a person integrates.
        actions: [],
      }),
    ]);
    store.projects.set(
      "fixture",
      makeProject({ policy: { autonomy: 3, allowedModels: [] } }),
    );
    expect(await read()).toEqual([
      expect.objectContaining({ actions: ["authorize-integration"] }),
    ]);

    // Somebody already asked, so the confirmation is what waits.
    store.operations = [
      makeOperation({ runId: acceptedRunId, input: { runId: acceptedRunId } }),
    ];
    expect(await read()).toEqual([]);
  });

  test("lists blocked runs with reason, persisted context, artifacts and sanitized evidence", async () => {
    const store = new DecisionsCenterStore();
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    expect(response.body.projectId).toBe("fixture");
    expect(response.body.generatedAt).toEqual(expect.any(String));
    expect(response.body.blockedRuns).toHaveLength(1);
    const blocked = response.body.blockedRuns[0];
    expect(blocked.runId).toBe(blockedRunId);
    expect(blocked.projectId).toBe("fixture");
    expect(blocked.task).toBe("implement");
    expect(blocked.ticketRef).toBe("TICKET-90");
    expect(blocked.reason).toContain("implementation paused");
    expect(blocked.reason).toContain("[redacted]");
    expect(blocked.reason).not.toContain(SECRET);
    expect(blocked.reasonCode).toBe("implementation-paused");
    expect(blocked.issue).toEqual({
      repository: "acme/app",
      number: 90,
      id: "I_90",
      author: "alice",
    });
    expect(blocked.context).toMatchObject({
      available: true,
      version: 1,
      checksum: expect.any(String),
    });
    expect(blocked.artifacts.map((artifact: any) => artifact.kind)).toEqual(
      expect.arrayContaining(["report", "run-summary", "run-context"]),
    );
    expect(blocked.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "report",
          source: "artifact",
          checksum: expect.any(String),
        }),
        expect.objectContaining({
          kind: "run-summary",
          source: "proof",
          checksum: "c".repeat(64),
        }),
      ]),
    );
    expect(blocked.actions).toEqual([
      "respond-to-blocked",
      "retry-blocked-run",
    ]);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain("private chain of thought");
    expect(serialized).not.toContain("private reasoning");
    expect(serialized).not.toContain('"reasoning"');

    const alias = await request(
      handler,
      "GET",
      "/api/decisions?projectId=fixture",
    );
    expect(alias.status).toBe(200);
    expect(alias.body.blockedRuns).toEqual(response.body.blockedRuns);
  });

  test("sanitizes review findings, artifact metadata and never leaks prompts", async () => {
    const store = new DecisionsCenterStore();
    store.reviews = [
      makeReview({
        status: "findings",
        verdict: "findings",
        findings: [
          {
            severity: "high",
            file: "src/app.ts",
            line: 12,
            description: `finding contains ${SECRET}`,
            evidence: "check output",
            reasoning: "private finding reasoning",
          } as any,
        ],
      }),
    ];
    store.artifactsByRun.get(blockedRunId)![0] = {
      ...store.artifactsByRun.get(blockedRunId)![0]!,
      metadata: {
        analysis: "private analysis",
        thoughts: "private thoughts",
        note: `metadata ${SECRET}`,
      },
    };
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    const serialized = JSON.stringify(response.body);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain("private finding reasoning");
    expect(serialized).not.toContain("private analysis");
    expect(serialized).not.toContain("private thoughts");
    expect(serialized).not.toContain('"reasoning"');
    expect(serialized).not.toContain('"analysis"');
    expect(serialized).not.toContain('"thoughts"');
    expect(serialized).not.toContain("implement the decisions center");
    expect(response.body.reviews[0].findings[0].description).toContain(
      "[redacted]",
    );
  });

  test("lists pending decisions, reviews, approvals and queues by task/state", async () => {
    const store = new DecisionsCenterStore();
    seedAcceptedDelivery(store);
    store.operations = [
      makeOperation({
        input: {
          runId: acceptedRunId,
          reason: `integrate with ${SECRET}`,
          reasoning: "private chain of thought",
        },
        recommendation: {
          source: "model/decisions#v1",
          choice: "accepted",
          rationale: "model says yes",
          reasoning: "hidden model reasoning",
        },
      }),
      makeOperation({
        id: "operation-approved",
        kind: "approve-decision",
        decision: "accepted",
        effectiveChoice: "approve-decision",
        input: { decisionId: "run:11111111-1111-4111-8111-111111111111", reason: "approved by human" },
        policies: [
          { name: "autonomy", ok: true, reason: null, details: {} },
          { name: "input", ok: true, reason: null, details: {} },
        ],
        recommendation: {
          source: "model/decisions#v1",
          choice: "rejected",
        },
        result: { status: "accepted", decisionId: "decision-1", choice: "approved" },
        createdAt: "2026-12-18T12:00:05.000Z",
      }),
      makeOperation({
        id: "operation-create-trigger",
        kind: "create-trigger",
        decision: "accepted",
        effectiveChoice: "create-trigger",
        input: { task: "explore", ticketRef: "TICKET-90" },
        createdAt: "2026-12-18T12:00:06.000Z",
      }),
    ];
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    const body = response.body;

    expect(body.pendingDecisions).toHaveLength(2);
    expect(body.pendingDecisions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `run:${blockedRunId}`,
          kind: "blocked-run",
          source: "run",
          projectId: "fixture",
          runId: blockedRunId,
          status: "pending",
          actions: ["respond-to-blocked", "retry-blocked-run"],
          contextAvailable: true,
          contextReason: null,
        }),
        expect.objectContaining({
          id: "operation:operation-authorize-integration",
          kind: "operation-confirmation",
          source: "operation",
          projectId: "fixture",
          runId: acceptedRunId,
          operationId: "operation-authorize-integration",
          operationKind: "authorize-integration",
          status: "pending",
          actions: [
            "approve-decision",
            "reject-decision",
            "cancel-operation",
          ],
          contextAvailable: null,
        }),
      ]),
    );
    const pendingOperation = body.pendingDecisions.find(
      (entry: any) => entry.kind === "operation-confirmation",
    );
    expect(pendingOperation.title).toContain("Autorizar integração");
    expect(pendingOperation.reason).toBe("confirmation required");
    expect(pendingOperation.operation).toMatchObject({
      id: "operation-authorize-integration",
      kind: "authorize-integration",
      decision: "requires-confirmation",
      effectiveChoice: "requires-confirmation",
    });
    expect(pendingOperation.operation.recommendation).toEqual({
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: "model says yes",
    });

    expect(body.reviews).toHaveLength(1);
    expect(body.reviews[0]).toMatchObject({
      id: "review-record-1",
      reviewRunId,
      sourceRunId: acceptedRunId,
      status: "approved",
      verdict: "approved",
      evaluatedCommit: deliveredCommit,
      findingsCount: 0,
      checksCount: 1,
      checksPassed: 1,
      reviewer: expect.objectContaining({ runnerId: "review-runner" }),
    });

    expect(body.approvals).toHaveLength(2);
    expect(body.approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: "operation-authorize-integration",
          operationId: "operation-authorize-integration",
          kind: "authorize-integration",
          label: "Autorizar integração",
          status: "pending",
          decision: "requires-confirmation",
          effectiveChoice: "requires-confirmation",
          reason: "confirmation required",
          recommendation: expect.objectContaining({ choice: "accepted" }),
          runId: acceptedRunId,
        }),
        expect.objectContaining({
          id: "operation-approved",
          operationId: "operation-approved",
          kind: "approve-decision",
          status: "approved",
          decision: "accepted",
          effectiveChoice: "approve-decision",
          reason: "approved by human",
          recommendation: expect.objectContaining({ choice: "rejected" }),
        }),
      ]),
    );
    expect(
      body.approvals.some(
        (entry: any) => entry.operationId === "operation-create-trigger",
      ),
    ).toBe(false);

    expect(body.queues).toEqual(store.queues);
    expect(body.queueRegimes).toEqual(store.regimes);
    expect(body.counts).toEqual({
      blockedRuns: 1,
      choices: 0,
      pendingDecisions: 2,
      reviews: 1,
      approvals: 2,
      queues: 2,
    });
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain("private chain of thought");
    expect(serialized).not.toContain("hidden model reasoning");
    expect(serialized).not.toContain('"reasoning"');
  });

  test("shows explicit pause and resume operations with the regime reason in the center", async () => {
    const store = new DecisionsCenterStore();
    store.regimes[0] = {
      ...store.regimes[0]!,
      source: "policy",
      reason:
        "implementation pause explicitly enabled by policy: drain review queue",
    };
    store.operations = [
      makeOperation({
        id: "operation-pause",
        kind: "pause-implementations",
        decision: "accepted",
        effectiveChoice: "pause-implementations",
        input: { projectId: "fixture", reason: "drain review queue" },
        policies: [
          { name: "autonomy", ok: true, reason: null, details: {} },
          { name: "confirmation", ok: true, reason: null, details: {} },
        ],
        result: {
          status: "accepted",
          projectId: "fixture",
          regime: "paused",
          reason:
            "implementation pause explicitly enabled by policy: drain review queue",
        },
        createdAt: "2026-12-18T12:00:06.000Z",
      }),
      makeOperation({
        id: "operation-resume-pending",
        kind: "resume-implementations",
        decision: "requires-confirmation",
        effectiveChoice: "requires-confirmation",
        input: { projectId: "fixture", reason: "queue drained" },
        result: {
          status: "requires-confirmation",
          reason: "confirmation required",
        },
        createdAt: "2026-12-18T12:00:07.000Z",
      }),
    ];
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    const body = response.body;
    expect(body.queueRegimes[0].reason).toContain("drain review queue");
    const pending = body.pendingDecisions.find(
      (entry: any) => entry.operationId === "operation-resume-pending",
    );
    expect(pending).toMatchObject({
      kind: "operation-confirmation",
      operationKind: "resume-implementations",
      reason: "confirmation required",
      status: "pending",
    });
    expect(pending.title).toContain("Retomar implementações");
    expect(pending.operation.input.reason).toBe("queue drained");
    expect(body.approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operationId: "operation-pause",
          kind: "pause-implementations",
          label: "Pausar implementações",
          status: "approved",
          decision: "accepted",
          reason: "drain review queue",
        }),
        expect.objectContaining({
          operationId: "operation-resume-pending",
          kind: "resume-implementations",
          status: "pending",
          decision: "requires-confirmation",
          reason: "confirmation required",
        }),
      ]),
    );
  });

  test("distinguishes the five acceptance states and filters by project", async () => {
    const store = new DecisionsCenterStore();
    seedAcceptedDelivery(store);
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: SECRET,
    });
    const response = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(response.status).toBe(200);
    const body = response.body;
    expect(body.acceptance.states).toEqual(
      ACCEPTANCE_STATES.map((state) => ({
        state,
        label: ACCEPTANCE_STATE_LABELS[state],
        implemented: [
          "run-closed",
          "delivery-persisted",
          "delivery-integrated",
          "delivery-accepted",
          "delivery-published",
        ].includes(state),
      })),
    );
    expect(new Set(body.acceptance.states.map((entry: any) => entry.label)).size).toBe(5);
    expect(body.acceptance.runs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          runId: acceptedRunId,
          projectId: "fixture",
          status: "succeeded",
          ticketRef: "TICKET-90-ACCEPTED",
          review: expect.objectContaining({
            reviewRunId,
            verdict: "approved",
          }),
        }),
        expect.objectContaining({
          runId: blockedRunId,
          status: "blocked",
        }),
      ]),
    );
    const acceptedEntry = body.acceptance.runs.find(
      (entry: any) => entry.runId === acceptedRunId,
    );
    expect(acceptedEntry.acceptance.state).toBe("delivery-accepted");
    expect(acceptedEntry.acceptance.stateLabel).toBe("Entrega aceita");
    expect(acceptedEntry.acceptance.states.map((entry: any) => entry.state)).toEqual(
      ACCEPTANCE_STATES,
    );
    expect(
      acceptedEntry.acceptance.states.find(
        (entry: any) => entry.state === "delivery-accepted",
      ),
    ).toMatchObject({ achieved: true, implemented: true });
    expect(
      acceptedEntry.acceptance.states.find(
        (entry: any) => entry.state === "delivery-integrated",
      ),
    ).toMatchObject({
      achieved: false,
      implemented: true,
      reason: "integration-missing",
    });
    const blockedEntry = body.acceptance.runs.find(
      (entry: any) => entry.runId === blockedRunId,
    );
    expect(blockedEntry.acceptance.state).toBe("run-closed");
    expect(blockedEntry.acceptance.stateLabel).toBe("Run encerrado");
    expect(blockedEntry.acceptance.allowed).toBe(false);

    const other = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=other",
    );
    expect(other.status).toBe(200);
    expect(other.body.projectId).toBe("other");
    expect(other.body.blockedRuns).toEqual([]);
    expect(other.body.pendingDecisions).toEqual([]);
    expect(other.body.reviews).toEqual([]);
    expect(other.body.approvals).toEqual([]);
    expect(other.body.queues).toEqual([]);
    expect(other.body.queueRegimes).toEqual([]);
    expect(other.body.acceptance.runs).toEqual([]);
    expect(other.body.acceptance.states).toHaveLength(5);
    expect(other.body.counts).toEqual({
      blockedRuns: 0,
      choices: 0,
      pendingDecisions: 0,
      reviews: 0,
      approvals: 0,
      queues: 0,
    });
  });
});
