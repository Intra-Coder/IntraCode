import { describe, expect, test } from "bun:test";
import { validateOperationAudit } from "@software-factory/core";
import type {
  AcceptedEnvironmentPublicationEvent,
  AcceptedIntegrationEvent,
  FactoryStore,
  OperationRecord,
  ProjectBaseObservationResult,
  ProjectBaseSnapshot,
  ProjectRecord,
  ProofRecord,
  RecordOperationInput,
  RecordRunEnvironmentPublicationInput,
  RunEnvironmentPublicationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SECRET = "pilot-secret-98";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const sourceRunId = "11111111-2222-4333-8444-555555555555";
const reviewRunId = "99999999-2222-4333-8444-555555555555";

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
      allowedEnvironments: ["staging"],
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

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: sourceRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-98",
    prompt: "implement with secret pilot-secret-98",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "writer-runner",
    result: {
      baseRef,
      baseCommit,
      codeDelivery: { commitSha: evaluatedCommit },
    },
    error: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    selection: null,
    progressSeq: 0,
    fencingToken: 1,
    createdAt: "2026-12-18T12:00:00.000Z",
    startedAt: "2026-12-18T12:00:01.000Z",
    finishedAt: "2026-12-18T12:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    baseSnapshot: { ref: baseRef, commit: baseCommit },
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
    evaluatedCommit,
    evidence: [
      { kind: "run-summary", checksum: "1".repeat(64) },
      { kind: "report", checksum: "2".repeat(64) },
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
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId,
    projectId: "fixture",
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit,
    diffChecksum: "d".repeat(64),
    sourceContextChecksum: "e".repeat(64),
    sourceDeliveryChecksum: "f".repeat(64),
    reviewer: {
      runId: reviewRunId,
      runnerId: "review-runner",
      role: "reviewer",
      harness: "opencode",
      agent: "review/model#low",
    },
    verdict: "approved",
    findings: [],
    checks: [],
    evidence: [{ kind: "diff", checksum: "d".repeat(64), bytes: 12 }],
    bindingChecksum: "3".repeat(64),
    artifactChecksum: "4".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

class EnvironmentPublicationStore {
  runs = new Map<string, RunRecord>();
  project: ProjectRecord;
  proofs: ProofRecord[];
  reviews: RunReviewRecord[];
  operations: OperationRecord[] = [];
  publications: RunEnvironmentPublicationRecord[] = [];
  codePublications: RunPublicationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private eventKeys = new Set<string>();

  constructor(options: {
    project?: Partial<ProjectRecord>;
    run?: Partial<RunRecord>;
    proofs?: ProofRecord[];
    reviews?: RunReviewRecord[];
  } = {}) {
    this.project = makeProject(options.project);
    const run = makeRun(options.run);
    const reviewRun = makeRun({
      id: reviewRunId,
      task: "automated-review",
      ticketRef: "TICKET-98-REVIEW",
      result: {
        baseRef,
        baseCommit,
        commitSha: evaluatedCommit,
      },
    });
    this.runs.set(run.id, run);
    this.runs.set(reviewRunId, reviewRun);
    this.proofs = options.proofs
      ? structuredClone(options.proofs)
      : [
          makeProof(sourceRunId, "delivery"),
          makeProof(sourceRunId, "verification"),
          makeProof(reviewRunId, "review"),
        ];
    this.reviews = options.reviews
      ? structuredClone(options.reviews)
      : [makeReview()];
  }

  async getRun(id: string) {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns() {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }

  async getProject(id: string) {
    return id === this.project.id ? structuredClone(this.project) : null;
  }

  async listProjects() {
    return [structuredClone(this.project)];
  }

  async listRunProofs(runId: string) {
    return structuredClone(
      this.proofs.filter((proof) => proof.runId === runId),
    );
  }

  async listProofs(
    options: { projectId?: string; runId?: string; validity?: string } = {},
  ) {
    return structuredClone(
      this.proofs.filter(
        (proof) =>
          (!options.projectId || proof.projectId === options.projectId) &&
          (!options.runId || proof.runId === options.runId) &&
          (!options.validity || proof.validity === options.validity),
      ),
    );
  }

  async listRunReviews() {
    return structuredClone(this.reviews);
  }

  async getRunReviewForRun(id: string) {
    const review = this.reviews.find(
      (entry) => entry.reviewRunId === id || entry.sourceRunId === id,
    );
    return review ? structuredClone(review) : null;
  }

  async listRunPublications() {
    return structuredClone(this.codePublications);
  }

  async getRunPublication(id: string) {
    return (
      this.codePublications.find((entry) => entry.runId === id) ?? null
    );
  }

  async listRunIntegrations() {
    return [];
  }

  async getRunIntegrationForRun() {
    return null;
  }

  async listRunValidations() {
    return [];
  }

  async getRunValidationForRun() {
    return null;
  }

  async createScheduledIntegrationValidation() {
    return null;
  }

  async listReviewPublications() {
    return [];
  }

  async listArtifacts() {
    return [];
  }

  async getEvents(id?: string) {
    return this.events
      .filter((event) => id === undefined || event.runId === id)
      .map((event, index) => ({
        id: String(index + 1),
        runId: event.runId,
        type: event.type,
        data: event.data,
        createdAt: "2026-12-18T12:00:05.000Z",
      }));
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

  async recordOperation(input: RecordOperationInput): Promise<OperationRecord> {
    const record: OperationRecord = {
      ...input,
      triggerId: input.triggerId ?? null,
      runId: input.runId ?? null,
      createdAt: input.createdAt ?? "2026-12-18T12:00:06.000Z",
    };
    this.operations.unshift(record);
    await this.addEvent(
      record.runId,
      "operation.recorded",
      { ...record },
      `operation:${record.id}:recorded`,
    );
    return structuredClone(record);
  }

  async listOperations(
    options: { projectId?: string; kind?: string; limit?: number } = {},
  ) {
    return structuredClone(
      this.operations.filter(
        (operation) =>
          (!options.projectId || operation.projectId === options.projectId) &&
          (!options.kind || operation.kind === options.kind),
      ),
    );
  }

  async getOperation(id: string) {
    const operation = this.operations.find((entry) => entry.id === id);
    return operation ? structuredClone(operation) : null;
  }

  async listRunEnvironmentPublications(
    options: { projectId?: string; runId?: string } = {},
  ) {
    return structuredClone(
      this.publications.filter(
        (entry) =>
          (!options.projectId || entry.projectId === options.projectId) &&
          (!options.runId || entry.runId === options.runId),
      ),
    );
  }

  async getRunEnvironmentPublicationForRun(runId: string) {
    const record = this.publications.find((entry) => entry.runId === runId);
    return record ? structuredClone(record) : null;
  }

  async acceptRunEnvironmentPublication(input: {
    publication: RecordRunEnvironmentPublicationInput;
    operation: RecordOperationInput;
    events?: AcceptedEnvironmentPublicationEvent[];
  }) {
    const existing = this.publications.find(
      (entry) => entry.runId === input.publication.runId,
    );
    if (existing) {
      if (existing.environment !== input.publication.environment) {
        throw new Error("run already published to another environment");
      }
      const operation = await this.recordOperation({
        ...input.operation,
        runId: input.publication.runId,
        effectiveChoice: "deduplicate-publication",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          deduplicated: true,
          published: true,
          publicationId: existing.id,
          evaluatedCommit: existing.evaluatedCommit,
        },
      });
      return {
        publication: structuredClone(existing),
        operation,
        deduplicated: true,
      };
    }
    const publication: RunEnvironmentPublicationRecord = {
      version: 1,
      id: input.publication.id ?? "environment-publication-1",
      runId: input.publication.runId,
      projectId: input.publication.projectId,
      environment: input.publication.environment,
      baseRef: input.publication.baseRef,
      baseCommit: input.publication.baseCommit,
      evaluatedCommit: input.publication.evaluatedCommit,
      operationId: input.publication.operationId ?? null,
      actor: input.publication.actor,
      status: "published",
      proofIds: input.publication.proofIds ?? [],
      evidence: input.publication.evidence ?? [],
      cleanup: input.publication.cleanup ?? {
        required: false,
        status: "not-required",
        actions: [],
      },
      createdAt:
        input.publication.createdAt ?? "2026-12-18T12:00:07.000Z",
    };
    this.publications.push(structuredClone(publication));
    const operation = await this.recordOperation({
      ...input.operation,
      runId: input.publication.runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        published: true,
        publicationId: publication.id,
        evaluatedCommit: publication.evaluatedCommit,
      },
    });
    for (const event of input.events ?? []) {
      await this.addEvent(
        event.runId,
        event.type,
        event.data,
        event.idempotencyKey,
      );
    }
    return {
      publication: structuredClone(publication),
      operation,
      deduplicated: false,
    };
  }

  async observeProjectBase(input: {
    projectId: string;
    ref: string;
    commit: string;
  }): Promise<ProjectBaseObservationResult | null> {
    if (input.projectId !== this.project.id) return null;
    const previous = this.project.baseSnapshot ?? null;
    const previousBase = previous
      ? { ref: previous.ref, commit: previous.commit }
      : null;
    const base: ProjectBaseSnapshot = {
      ref: input.ref,
      commit: input.commit,
      observedAt: "2026-12-18T12:00:08.000Z",
    };
    this.project = { ...this.project, baseSnapshot: base };
    return {
      projectId: input.projectId,
      base,
      previousBase,
      changed:
        previousBase === null ||
        previousBase.ref !== input.ref ||
        previousBase.commit !== input.commit,
      invalidated: [],
    };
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

  async getStatusSummary() {
    return {
      projects: [structuredClone(this.project)],
      runners: [],
      recentRuns: await this.listRuns(),
      recentTriggers: [],
      proofs: structuredClone(this.proofs),
      queues: [],
      queueRegimes: [],
    };
  }

  async listRunners() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async listOutstandingCapacityReservations() {
    return [];
  }

  async listOffers() {
    return [];
  }

  async getReconciliationState() {
    return null;
  }

  async listRunQueues() {
    return [];
  }

  async listQueueRegimes() {
    return [];
  }

  async listRunReworks() {
    return [];
  }

  async getRunReconciliation() {
    return null;
  }

  async getConsumptionObservation() {
    return null;
  }

  async getTrigger() {
    return null;
  }

  async getSlice() {
    return null;
  }

  async listSlices() {
    return [];
  }

  async getDecompositionPublication() {
    return null;
  }

  async reconcile() {
    return { changed: false };
  }
}

function asStore(store: EnvironmentPublicationStore): FactoryStore {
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
  const text = await response.text();
  return { status: response.status, body: text ? JSON.parse(text) : null };
}

function handlerFor(store: EnvironmentPublicationStore) {
  return createOrchestratorFetch(
    asStore(store),
    { FACTORY_GITHUB_TOKEN: SECRET },
    {
      observeBase: async () => ({ ref: baseRef, commit: baseCommit }),
    },
  );
}

describe("authorized environment publication as a structured operation", () => {
  test("refuses publication below autonomy level 4 and records the impediment with full sanitized audit", async () => {
    const store = new EnvironmentPublicationStore({
      project: {
        policy: {
          autonomy: 3,
          allowedModels: ["provider/model#low"],
          allowedEnvironments: ["staging"],
        },
      },
    });
    const handler = handlerFor(store);
    const refused = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "operator-level3", surface: "api" },
        environment: "staging",
        reason: `publish at level 3 with ${SECRET}`,
        confirmation: { confirmed: true, by: "operator-level3" },
        recommendation: {
          source: "model/decisions#v1",
          choice: "accepted",
          rationale: "looks safe",
          reasoning: "private chain of thought",
        },
      },
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      accepted: false,
      allowed: false,
      published: false,
      decision: "blocked",
      environment: "staging",
      operationKind: "authorize-publication",
    });
    expect(refused.body.reasons.join("; ")).toContain(
      "insufficient autonomy: requires level 4",
    );
    expect(refused.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      effectiveChoice: "blocked",
      actor: { id: "operator-level3", surface: "api" },
      runId: sourceRunId,
    });
    expect(refused.body.operation.input).toMatchObject({
      runId: sourceRunId,
      environment: "staging",
    });
    expect(refused.body.operation.result).toMatchObject({
      status: "blocked",
      published: false,
      requiredAutonomy: 4,
      effectiveAutonomy: 3,
      environment: "staging",
    });
    expect(
      refused.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "autonomy",
      ),
    ).toMatchObject({
      ok: false,
      details: { required: 4, effective: 3, changeNature: "publication" },
    });
    expect(
      refused.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "environment",
      ),
    ).toMatchObject({
      ok: true,
      details: { environment: "staging", allowedEnvironments: ["staging"] },
    });
    expect(refused.body.operation.cleanup).toMatchObject({
      required: false,
      status: "not-required",
    });
    expect(validateOperationAudit(refused.body.operation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(refused.body.operation)).not.toContain(SECRET);
    expect(JSON.stringify(refused.body.operation)).not.toContain(
      "private chain of thought",
    );
    expect(JSON.stringify(refused.body.operation)).not.toContain("reasoning");
    expect(store.publications).toHaveLength(0);
    const refusalEvent = store.events.find(
      (event) => event.type === "publication.refused",
    );
    expect(refusalEvent?.data).toMatchObject({
      published: false,
      operationKind: "authorize-publication",
      environment: "staging",
      decision: "blocked",
    });
    expect(JSON.stringify(refusalEvent?.data)).not.toContain(SECRET);
    expect(JSON.stringify(refusalEvent?.data)).not.toContain("reasoning");

    const detail = await request(handler, "GET", `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.acceptance.state).toBe("delivery-accepted");
    expect(detail.body.environmentPublicationRecord).toBeNull();

    const generic = await request(handler, "POST", "/api/operations", {
      kind: "authorize-publication",
      actor: { id: "operator-generic", surface: "web" },
      input: {
        runId: sourceRunId,
        environment: "staging",
        reason: "generic attempt",
      },
      confirmation: { confirmed: true, by: "operator-generic" },
    });
    expect(generic.status).toBe(403);
    expect(generic.body.decision).toBe("blocked");
    expect(generic.body.published).toBe(false);
    expect(generic.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      actor: { id: "operator-generic", surface: "web" },
    });
    expect(store.publications).toHaveLength(0);
  });

  test("refuses an unauthorized environment and audits the impediment even at level 4", async () => {
    const store = new EnvironmentPublicationStore();
    const handler = handlerFor(store);
    const refused = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "operator", surface: "api" },
        environment: "production",
        reason: `publish to production with ${SECRET}`,
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({
      accepted: false,
      allowed: false,
      published: false,
      decision: "blocked",
      environment: "production",
      operationKind: "authorize-publication",
    });
    expect(refused.body.reasons.join("; ")).toContain(
      "environment not authorized: production",
    );
    expect(refused.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: sourceRunId,
    });
    expect(
      refused.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "environment",
      ),
    ).toMatchObject({
      ok: false,
      reason: "environment not authorized: production",
      details: {
        environment: "production",
        allowedEnvironments: ["staging"],
      },
    });
    expect(refused.body.operation.result).toMatchObject({
      status: "blocked",
      published: false,
      environment: "production",
      requiredAutonomy: 4,
      effectiveAutonomy: 4,
    });
    expect(validateOperationAudit(refused.body.operation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(refused.body.operation)).not.toContain(SECRET);
    expect(store.publications).toHaveLength(0);
    const refusalEvent = store.events.find(
      (event) => event.type === "publication.refused",
    );
    expect(refusalEvent?.data).toMatchObject({
      published: false,
      environment: "production",
      operationKind: "authorize-publication",
    });
    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(center.status).toBe(200);
    expect(center.body.approvals).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operationId: refused.body.operation.id,
          kind: "authorize-publication",
          status: "blocked",
          decision: "blocked",
          effectiveChoice: "blocked",
          reason: expect.stringContaining("environment not authorized"),
        }),
      ]),
    );
    expect(JSON.stringify(center.body)).not.toContain(SECRET);
  });

  test("requires structured confirmation and current acceptance proofs before publishing", async () => {
    const store = new EnvironmentPublicationStore();
    const handler = handlerFor(store);
    const unconfirmed = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "operator-pending", surface: "api" },
        environment: "staging",
        reason: "prepare publication",
      },
    );
    expect(unconfirmed.status).toBe(428);
    expect(unconfirmed.body).toMatchObject({
      accepted: false,
      published: false,
      decision: "requires-confirmation",
      operationKind: "authorize-publication",
    });
    expect(unconfirmed.body.operation).toMatchObject({
      kind: "authorize-publication",
      effectiveChoice: "requires-confirmation",
      runId: sourceRunId,
    });
    expect(store.publications).toHaveLength(0);
    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      center.body.pendingDecisions.some(
        (decision: { kind: string; operationId: string }) =>
          decision.kind === "operation-confirmation" &&
          decision.operationId === unconfirmed.body.operation.id,
      ),
    ).toBe(true);

    const missingProofs = new EnvironmentPublicationStore({
      proofs: [
        makeProof(sourceRunId, "delivery"),
        makeProof(sourceRunId, "verification"),
      ],
      reviews: [],
    });
    const missing = await request(
      handlerFor(missingProofs),
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "operator", surface: "api" },
        environment: "staging",
        reason: "publish without review",
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(missing.status).toBe(409);
    expect(missing.body).toMatchObject({
      accepted: false,
      allowed: false,
      published: false,
      decision: "blocked",
      requiredAction: "new-execution",
    });
    expect(missing.body.reasons).toContain("missing-proof");
    expect(
      missing.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "evidence",
      ),
    ).toMatchObject({
      ok: false,
      details: { allowed: false, missingKinds: ["review"] },
    });
    expect(missingProofs.publications).toHaveLength(0);

    const stale = new EnvironmentPublicationStore({
      proofs: [
        makeProof(sourceRunId, "delivery"),
        makeProof(sourceRunId, "verification", {
          validity: "stale",
          staleReason: "base-advanced",
        }),
        makeProof(reviewRunId, "review"),
      ],
    });
    const staleResponse = await request(
      handlerFor(stale),
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "operator", surface: "api" },
        environment: "staging",
        reason: "publish with stale verification",
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(staleResponse.status).toBe(409);
    expect(staleResponse.body.decision).toBe("blocked");
    expect(staleResponse.body.published).toBe(false);
    expect(staleResponse.body.reasons).toContain("stale-proof");
    expect(staleResponse.body.requiredAction).toBe("new-execution");
    expect(stale.publications).toHaveLength(0);
  });

  test("publishes accepted delivery at level 4, persists the proof and exposes the published state across API and decisions center", async () => {
    const store = new EnvironmentPublicationStore();
    const handler = handlerFor(store);
    const published = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: `publish accepted delivery with ${SECRET}`,
        confirmation: { confirmed: true, by: "release-manager" },
        recommendation: {
          source: "model/decisions#v1",
          choice: "rejected",
          rationale: "prefer manual confirmation",
          reasoning: "private chain of thought",
        },
      },
    );
    expect(published.status, JSON.stringify(published.body)).toBe(200);
    expect(published.body).toMatchObject({
      accepted: true,
      allowed: true,
      published: true,
      decision: "accepted",
      runId: sourceRunId,
      environment: "staging",
      operationKind: "authorize-publication",
      state: "delivery-published",
      stateLabel: "Entrega publicada",
    });
    expect(published.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "accepted",
      effectiveChoice: "authorize-publication",
      actor: { id: "release-manager", surface: "api" },
      runId: sourceRunId,
    });
    expect(published.body.operation.input).toMatchObject({
      runId: sourceRunId,
      environment: "staging",
    });
    expect(published.body.operation.policies.map((entry: any) => entry.name)).toEqual(
      expect.arrayContaining([
        "actor",
        "input",
        "autonomy",
        "branch",
        "changeNature",
        "environment",
        "confirmation",
        "evidence",
      ]),
    );
    expect(
      published.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "autonomy",
      ),
    ).toMatchObject({
      ok: true,
      details: { required: 4, effective: 4, changeNature: "publication" },
    });
    expect(
      published.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "environment",
      ),
    ).toMatchObject({
      ok: true,
      details: { environment: "staging" },
    });
    expect(
      published.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "evidence",
      ),
    ).toMatchObject({ ok: true });
    expect(published.body.operation.alternatives).toHaveLength(3);
    expect(
      published.body.operation.alternatives.find(
        (entry: { selected: boolean }) => entry.selected,
      )?.option,
    ).toBe("accepted");
    expect(published.body.operation.recommendation).toMatchObject({
      source: "model/decisions#v1",
      choice: "rejected",
    });
    expect(published.body.operation.recommendation.reasoning).toBeUndefined();
    expect(published.body.operation.result).toMatchObject({
      status: "accepted",
      published: true,
      environment: "staging",
      evaluatedCommit,
      requiredAutonomy: 4,
      effectiveAutonomy: 4,
    });
    expect(validateOperationAudit(published.body.operation)).toEqual({
      ok: true,
      errors: [],
    });
    expect(JSON.stringify(published.body.operation)).not.toContain(SECRET);
    expect(JSON.stringify(published.body.operation)).not.toContain(
      "private chain of thought",
    );
    expect(JSON.stringify(published.body.operation)).not.toContain("reasoning");

    const record = published.body.environmentPublicationRecord;
    expect(record).toMatchObject({
      runId: sourceRunId,
      projectId: "fixture",
      environment: "staging",
      baseRef,
      baseCommit,
      evaluatedCommit,
      status: "published",
    });
    expect(record.proofIds).toEqual(
      expect.arrayContaining([
        `delivery-${sourceRunId}`,
        `verification-${sourceRunId}`,
        `review-${reviewRunId}`,
      ]),
    );
    expect(record.evidence.length).toBeGreaterThan(0);
    expect(record.cleanup).toMatchObject({ status: "not-required" });

    const detail = await request(handler, "GET", `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.acceptance).toMatchObject({
      state: "delivery-published",
      stateLabel: "Entrega publicada",
    });
    expect(detail.body.acceptance.states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "delivery-published",
          achieved: true,
          implemented: true,
          reason: null,
        }),
      ]),
    );
    expect(detail.body.environmentPublicationRecord).toMatchObject({
      environment: "staging",
      evaluatedCommit,
      status: "published",
    });
    const grantedEvent = detail.body.events.find(
      (event: { type: string }) => event.type === "publication.granted",
    );
    expect(grantedEvent).toBeDefined();
    expect(grantedEvent.data).toMatchObject({
      state: "delivery-published",
      stateLabel: "Entrega publicada",
      environment: "staging",
      evaluatedCommit,
      published: true,
    });
    expect(grantedEvent.data.operation).toMatchObject({
      id: published.body.operation.id,
      kind: "authorize-publication",
    });
    expect(JSON.stringify(grantedEvent.data)).not.toContain(SECRET);
    expect(
      detail.body.events.some(
        (event: { type: string }) => event.type === "publication.recorded",
      ),
    ).toBe(true);

    const proofs = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/proofs`,
    );
    expect(proofs.status).toBe(200);
    expect(proofs.body.acceptance.state).toBe("delivery-published");
    expect(proofs.body.environmentPublicationRecord).toMatchObject({
      environment: "staging",
      evaluatedCommit,
    });
    const publicationView = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/environment-publication`,
    );
    expect(publicationView.status).toBe(200);
    expect(publicationView.body.acceptance.state).toBe(
      "delivery-published",
    );
    expect(publicationView.body.environmentPublicationRecord).toMatchObject({
      environment: "staging",
      evaluatedCommit,
    });
    const listed = await request(handler, "GET", "/api/runs");
    const listedRun = listed.body.find(
      (entry: { id: string }) => entry.id === sourceRunId,
    );
    expect(listedRun.acceptance.state).toBe("delivery-published");
    expect(listedRun.environmentPublicationRecord).toMatchObject({
      environment: "staging",
    });
    const status = await request(handler, "GET", "/api/status");
    const statusRun = status.body.recentRuns.find(
      (entry: { id: string }) => entry.id === sourceRunId,
    );
    expect(statusRun.acceptance.state).toBe("delivery-published");
    expect(statusRun.environmentPublicationRecord).toMatchObject({
      environment: "staging",
    });

    const center = await request(
      handler,
      "GET",
      "/api/decisions-center?projectId=fixture",
    );
    expect(
      center.body.acceptance.states.find(
        (entry: { state: string }) => entry.state === "delivery-published",
      ),
    ).toMatchObject({ implemented: true });
    const centerRun = center.body.acceptance.runs.find(
      (entry: { runId: string }) => entry.runId === sourceRunId,
    );
    expect(centerRun.acceptance.state).toBe("delivery-published");
    expect(centerRun.environmentPublicationRecord).toMatchObject({
      environment: "staging",
      evaluatedCommit,
    });
    expect(
      center.body.approvals.some(
        (approval: {
          kind: string;
          status: string;
          effectiveChoice: string;
        }) =>
          approval.kind === "authorize-publication" &&
          approval.status === "approved" &&
          approval.effectiveChoice === "authorize-publication",
      ),
    ).toBe(true);
    expect(JSON.stringify(center.body)).not.toContain(SECRET);
    expect(JSON.stringify(center.body)).not.toContain("reasoning");

    const repeated = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: "repeat publication",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.deduplicated).toBe(true);
    expect(repeated.body.operation.effectiveChoice).toBe(
      "deduplicate-publication",
    );
    expect(store.publications).toHaveLength(1);

    const operations = await request(
      handler,
      "GET",
      "/api/operations?projectId=fixture&kind=authorize-publication",
    );
    expect(operations.status).toBe(200);
    expect(
      operations.body.some(
        (entry: OperationRecord) =>
          entry.id === published.body.operation.id &&
          entry.decision === "accepted",
      ),
    ).toBe(true);
    expect(JSON.stringify(operations.body)).not.toContain(SECRET);
  });

  test("executes accepted publication through natural language commands on the same operation layer", async () => {
    const store = new EnvironmentPublicationStore();
    const handler = handlerFor(store);
    const command = await request(handler, "POST", "/api/commands", {
      projectId: "fixture",
      command: `Publicar o run ${sourceRunId} no ambiente staging porque entrega aceita`,
      actor: { id: "operator-command", surface: "cli" },
      confirmation: { confirmed: true, by: "operator-command" },
    });
    expect(command.status, JSON.stringify(command.body)).toBe(200);
    expect(command.body.recognized).toBe(true);
    expect(command.body.accepted).toBe(true);
    expect(command.body.published).toBe(true);
    expect(command.body.state).toBe("delivery-published");
    expect(command.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "accepted",
      effectiveChoice: "authorize-publication",
      actor: { id: "operator-command", surface: "cli" },
    });
    expect(command.body.operation.input.environment).toBe("staging");
    expect(command.body.operation.input.command).toContain("Publicar o run");
    expect(store.publications).toHaveLength(1);
  });

  test("refuses publication to another environment with a sanitized 409 audit and no false published state", async () => {
    const store = new EnvironmentPublicationStore({
      project: {
        policy: {
          autonomy: 4,
          allowedModels: ["provider/model#low"],
          allowedEnvironments: ["staging", "production"],
        },
      },
    });
    const handler = handlerFor(store);
    const staging = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: `publish staging ${SECRET}`,
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(staging.status).toBe(200);
    expect(store.publications).toHaveLength(1);

    const production = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "production",
        reason: "try production after staging",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(production.status).toBe(409);
    expect(production.body).toMatchObject({
      accepted: false,
      allowed: false,
      published: false,
      decision: "blocked",
      environment: "production",
      existingEnvironment: "staging",
    });
    expect(production.body.reasons.join("; ")).toContain(
      "already published to another environment",
    );
    expect(production.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    expect(production.body.operation.result).toMatchObject({
      status: "blocked",
      published: false,
      environment: "production",
      existingEnvironment: "staging",
    });
    expect(production.body.operation.cleanup.actions).toContain(
      "no disposable publication workspace required",
    );
    expect(JSON.stringify(production.body)).not.toContain(SECRET);
    expect(store.publications).toHaveLength(1);
    expect(store.publications[0]?.environment).toBe("staging");
    const refused = store.events.find(
      (event) =>
        event.type === "publication.refused" &&
        (event.data as Record<string, unknown>).existingEnvironment ===
          "staging",
    );
    expect(refused?.data).toMatchObject({
      decision: "blocked",
      published: false,
      environment: "production",
      existingEnvironment: "staging",
    });

    // Store-without-method fallback must also compare environment before dedup.
    (
      store as unknown as {
        acceptRunEnvironmentPublication?: unknown;
      }
    ).acceptRunEnvironmentPublication = undefined;
    const repeatedStaging = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: "repeat staging",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(repeatedStaging.status).toBe(200);
    expect(repeatedStaging.body.deduplicated).toBe(true);
    const fallbackProduction = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "production",
        reason: "fallback production",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(fallbackProduction.status).toBe(409);
    expect(fallbackProduction.body.published).toBe(false);
    expect(store.publications).toHaveLength(1);
  });

  test("handles malformed non-UUID publication run ids without SQL errors", async () => {
    const store = new EnvironmentPublicationStore();
    const originalGetRun = store.getRun.bind(store);
    store.getRun = async (id: string) => {
      if (
        !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          id,
        )
      ) {
        const error = new Error(
          `invalid input syntax for type uuid: "${id}"`,
        ) as Error & { code: string };
        error.code = "22P02";
        throw error;
      }
      return originalGetRun(id);
    };
    const handler = handlerFor(store);
    const response = await request(
      handler,
      "POST",
      "/api/runs/run-command-93/environment-publication",
      {
        projectId: "fixture",
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: "publish malformed run id",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(response.status).toBe(404);
    expect(response.body.decision).toBe("blocked");
    expect(response.body.reasons).toContain("run not found");
    expect(response.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
      effectiveChoice: "blocked",
      input: { runId: "run-command-93" },
    });
    expect(store.publications).toHaveLength(0);
  });

  test("uses the authoritative run branch for publication policy", async () => {
    const store = new EnvironmentPublicationStore({
      project: {
        policy: {
          autonomy: 4,
          allowedModels: ["provider/model#low"],
          allowedEnvironments: ["staging"],
          allowedBranches: ["*"],
          autonomyByBranch: { dev: 0 },
        },
      },
    });
    const handler = handlerFor(store);
    const hinted = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        branch: "release",
        reason: "try branch bypass",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(hinted.status).toBe(400);
    expect(hinted.body.error).toContain("branch does not match");
    expect(hinted.body.operation).toMatchObject({
      kind: "authorize-publication",
      decision: "blocked",
    });
    expect(store.publications).toHaveLength(0);

    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/environment-publication`,
      {
        actor: { id: "release-manager", surface: "api" },
        environment: "staging",
        reason: "authoritative dev branch",
        confirmation: { confirmed: true, by: "release-manager" },
      },
    );
    expect(blocked.status).toBe(403);
    expect(
      blocked.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "autonomy",
      ),
    ).toMatchObject({
      ok: false,
      details: { branch: "dev", effective: 0, required: 4 },
    });
    expect(store.publications).toHaveLength(0);
  });
});
