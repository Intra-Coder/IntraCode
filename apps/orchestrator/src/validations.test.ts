import { describe, expect, test } from "bun:test";
import {
  compareProofToBase,
  type CurrentProjectBase,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectBaseObservationResult,
  ProjectBaseSnapshot,
  ProjectRecord,
  ProofRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);
const sourceRunId = "11111111-2222-4333-8444-555555555555";
const reviewRunId = "99999999-2222-4333-8444-555555555555";
const validationRunId = "88888888-2222-4333-8444-555555555555";

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: sourceRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-95",
    prompt: "implement with secret-token-95",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
    modelTier: "economy",
    assignedRunner: "runner-1",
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
    createdAt: "2026-12-18T00:00:00.000Z",
    startedAt: "2026-12-18T00:00:01.000Z",
    finishedAt: "2026-12-18T00:00:02.000Z",
    previousRunId: null,
    lineageKind: null,
    projectSnapshot: {
      name: "Fixture",
      baseBranch: "dev",
      policy: { autonomy: 4, allowedModels: ["provider/model#low"] },
    },
    baseSnapshot: { ref: baseRef, commit: baseCommit },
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
    policy: { autonomy: 4, allowedModels: ["provider/model#low"] },
    github: {},
    baseSnapshot: {
      ref: baseRef,
      commit: baseCommit,
      observedAt: "2026-12-18T00:00:00.000Z",
    },
    createdAt: "2026-12-18T00:00:00.000Z",
    ...overrides,
  };
}

function makeReview(overrides: Partial<RunReviewRecord> = {}): RunReviewRecord {
  return {
    id: "77777777-2222-4333-8444-555555555555",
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
    evidence: [],
    bindingChecksum: "1".repeat(64),
    artifactChecksum: "2".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T00:00:03.000Z",
    updatedAt: "2026-12-18T00:00:03.000Z",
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
    evidence: [{ kind: "run-summary", checksum: "1".repeat(64) }],
    validity: "current",
    staleReason: null,
    staleDetails: {},
    invalidatedAt: null,
    invalidatedByCommit: null,
    createdAt: "2026-12-18T00:00:02.000Z",
    updatedAt: "2026-12-18T00:00:02.000Z",
    ...overrides,
  };
}

function makeValidation(
  overrides: Partial<RunValidationRecord> = {},
): RunValidationRecord {
  return {
    version: 1,
    id: "66666666-2222-4333-8444-555555555555",
    validationRunId,
    sourceRunId,
    reviewRunId,
    branchOwnerRunId: sourceRunId,
    projectId: "fixture",
    status: "valid",
    baseRef,
    baseCommit,
    evaluatedCommit,
    sourceBaseRef: baseRef,
    sourceBaseCommit: baseCommit,
    trigger: "approved-candidate",
    conflictFiles: [],
    composedTree: "d".repeat(40),
    alreadyIntegrated: false,
    verdict: "valid",
    evidence: [
      { kind: "report", checksum: "3".repeat(64), bytes: 10 },
      { kind: "run-summary", checksum: "4".repeat(64), bytes: 12 },
    ],
    bindingChecksum: "5".repeat(64),
    artifactChecksum: "6".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T00:00:04.000Z",
    updatedAt: "2026-12-18T00:00:04.000Z",
    ...overrides,
  };
}

class MemoryValidationStore {
  runs = new Map<string, RunRecord>([
    [sourceRunId, makeRun()],
    [
      reviewRunId,
      makeRun({
        id: reviewRunId,
        task: "automated-review",
        result: {
          baseRef,
          baseCommit,
          commitSha: evaluatedCommit,
          model: "review/model#low",
        },
      }),
    ],
  ]);
  project = makeProject();
  proofs: ProofRecord[];
  reviews: RunReviewRecord[];
  validations: RunValidationRecord[];
  publications: RunPublicationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  scheduledCalls: Array<Record<string, any>> = [];
  private eventKeys = new Set<string>();
  private nextId = 1;

  constructor(
    options: {
      project?: Partial<ProjectRecord>;
      proofs?: ProofRecord[];
      reviews?: RunReviewRecord[];
      validations?: RunValidationRecord[];
    } = {},
  ) {
    this.project = makeProject(options.project);
    this.proofs = options.proofs
      ? structuredClone(options.proofs)
      : [
          makeProof(sourceRunId, "delivery"),
          makeProof(sourceRunId, "verification"),
          makeProof(reviewRunId, "review"),
          makeProof(validationRunId, "validation"),
        ];
    this.reviews = structuredClone(options.reviews ?? [makeReview()]);
    this.validations = structuredClone(
      options.validations ?? [
        makeValidation(),
      ],
    );
    for (const validation of this.validations) {
      if (!this.runs.has(validation.validationRunId)) {
        this.runs.set(
          validation.validationRunId,
          makeRun({
            id: validation.validationRunId,
            task: "integration-validation",
            result: {
              baseRef: validation.baseRef,
              baseCommit: validation.baseCommit,
              commitSha: validation.evaluatedCommit,
            },
          }),
        );
      }
    }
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

  async getRunReviewForRun(id: string) {
    const review = this.reviews.find(
      (entry) => entry.reviewRunId === id || entry.sourceRunId === id,
    );
    return review ? structuredClone(review) : null;
  }

  async listRunReviews() {
    return structuredClone(this.reviews);
  }

  async getRunValidationForRun(id: string) {
    const matches = this.validations
      .filter(
        (entry) =>
          entry.validationRunId === id || entry.sourceRunId === id,
      )
      .sort((left, right) => {
        const leftSelf = left.validationRunId === id ? 0 : 1;
        const rightSelf = right.validationRunId === id ? 0 : 1;
        if (leftSelf !== rightSelf) return leftSelf - rightSelf;
        return right.createdAt.localeCompare(left.createdAt);
      });
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async listRunValidations() {
    return structuredClone(this.validations);
  }

  async createScheduledIntegrationValidation(input: Record<string, any>) {
    this.scheduledCalls.push(structuredClone(input));
    const validationRunIdNew = `77770000-0000-4000-8000-00000000000${this.nextId++}`;
    const validation: RunValidationRecord = makeValidation({
      id: `66660000-0000-4000-8000-00000000000${this.nextId}`,
      validationRunId: validationRunIdNew,
      sourceRunId: input.sourceRunId,
      reviewRunId: input.reviewRunId,
      baseRef: input.baseRef,
      baseCommit: input.baseCommit,
      evaluatedCommit: input.evaluatedCommit,
      sourceBaseRef: input.sourceBaseRef,
      sourceBaseCommit: input.sourceBaseCommit,
      trigger: input.trigger,
      status: "scheduled",
      verdict: null,
      conflictFiles: [],
      composedTree: null,
      alreadyIntegrated: false,
      evidence: [],
      bindingChecksum: null,
      artifactChecksum: null,
    });
    this.validations.unshift(validation);
    const run = makeRun({
      id: validationRunIdNew,
      task: "integration-validation",
      status: "queued",
      result: null,
    });
    this.runs.set(validationRunIdNew, run);
    return {
      validation: structuredClone(validation),
      run: structuredClone(run),
      created: true,
    };
  }

  async getRunPublication(id: string) {
    return (
      this.publications.find((entry) => entry.runId === id) ?? null
    );
  }

  async listRunPublications() {
    return structuredClone(this.publications);
  }

  async listRunProofs(id: string) {
    return structuredClone(
      this.proofs.filter((proof) => proof.runId === id),
    );
  }

  async listProofs() {
    return structuredClone(this.proofs);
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
        createdAt: "2026-12-18T00:00:05.000Z",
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

  async listRunners() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async listOutstandingCapacityReservations() {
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

  async getStatusSummary() {
    return {
      recentRuns: await this.listRuns(),
      projects: [structuredClone(this.project)],
      proofs: structuredClone(this.proofs),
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
    const changed =
      previousBase === null ||
      previousBase.ref !== input.ref ||
      previousBase.commit !== input.commit;
    const base: ProjectBaseSnapshot = {
      ref: input.ref,
      commit: input.commit,
      observedAt: "2026-12-18T00:00:05.000Z",
    };
    this.project = { ...this.project, baseSnapshot: base };
    const invalidated: ProofRecord[] = [];
    for (let index = 0; index < this.proofs.length; index += 1) {
      const proof = this.proofs[index]!;
      if (proof.projectId !== input.projectId || proof.validity !== "current")
        continue;
      const comparison = compareProofToBase(proof, {
        ref: input.ref,
        commit: input.commit,
      });
      if (!comparison.stale) continue;
      const updated: ProofRecord = {
        ...proof,
        validity: "stale",
        staleReason: comparison.staleReason,
        invalidatedAt: "2026-12-18T00:00:05.000Z",
        invalidatedByCommit: input.commit,
        updatedAt: "2026-12-18T00:00:05.000Z",
      };
      this.proofs[index] = updated;
      invalidated.push(updated);
    }
    return { projectId: input.projectId, base, previousBase, changed, invalidated };
  }
}

type Handler = (request: Request) => Promise<Response>;

async function request(
  handler: Handler,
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

const currentBase: CurrentProjectBase = { ref: baseRef, commit: baseCommit };

function handlerFor(
  store: MemoryValidationStore,
  observed: { ref: string; commit: string } | null = currentBase,
): Handler {
  return createOrchestratorFetch(store as unknown as FactoryStore, {
    FACTORY_GITHUB_TOKEN: "pilot-token-95",
  }, {
    observeBase: async () => observed,
    executeIntegration: async (input) => ({
      integratedCommit: "e".repeat(40),
      alreadyIntegrated: false,
      mergeCommit: "e".repeat(40),
      cleanup: {
        required: true,
        status: "completed",
        actions: ["removed isolated integration workspace"],
      },
    }),
  });
}

describe("orchestrator integration validation API", () => {
  test("schedules validation from an approved candidate once and exposes it in API surfaces", async () => {
    const store = new MemoryValidationStore({ validations: [] });
    store.proofs = store.proofs.filter(
      (proof) => proof.runId !== validationRunId,
    );
    const handler = handlerFor(store);
    const first = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/validation`,
    );
    expect(first.status).toBe(200);
    expect(store.scheduledCalls).toHaveLength(1);
    expect(store.scheduledCalls[0]).toMatchObject({
      sourceRunId,
      reviewRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      sourceBaseRef: baseRef,
      sourceBaseCommit: baseCommit,
      trigger: "approved-candidate",
    });
    expect(store.scheduledCalls[0]!.prompt).toContain("integration-validation");
    expect(store.scheduledCalls[0]!.prompt).not.toContain("pilot-token-95");
    expect(store.scheduledCalls[0]!.prompt).not.toContain("secret-token-95");
    expect(first.body).toMatchObject({
      sourceRunId,
      reviewRunId,
      status: "scheduled",
      baseRef,
      baseCommit,
      evaluatedCommit,
    });
    expect(typeof first.body.validationRunId).toBe("string");

    const repeated = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/validation`,
    );
    expect(repeated.status).toBe(200);
    expect(store.scheduledCalls).toHaveLength(1);

    const detail = await request(handler, "GET", `/api/runs/${sourceRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.validation).toMatchObject({
      sourceRunId,
      baseRef,
      baseCommit,
      evaluatedCommit,
    });
    const list = await request(handler, "GET", "/api/runs");
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body.find((run: any) => run.id === sourceRunId)?.validation).toMatchObject({
      sourceRunId,
    });
    const status = await request(handler, "GET", "/api/status");
    expect(
      status.body.recentRuns.find((run: any) => run.id === sourceRunId)
        ?.validation,
    ).toMatchObject({ sourceRunId });
  });

  test("refuses integration with validation-not-valid and requires Rework on conflict, and triggers new validation when dev advances", async () => {
    const store = new MemoryValidationStore();
    const advancedHandler = handlerFor(store, {
      ref: baseRef,
      commit: advancedCommit,
    });
    const baseCheck = await request(
      advancedHandler,
      "POST",
      "/api/projects/fixture/base/check",
      {},
    );
    expect(baseCheck.status).toBe(200);
    expect(baseCheck.body.changed).toBe(true);
    expect(store.scheduledCalls).toHaveLength(1);
    expect(store.scheduledCalls[0]).toMatchObject({
      baseCommit: advancedCommit,
      evaluatedCommit,
      trigger: "base-advanced",
    });
    const oldValidationProof = store.proofs.find(
      (proof) => proof.kind === "validation",
    );
    expect(oldValidationProof?.validity).toBe("stale");
    expect(oldValidationProof?.staleReason).toBe("base-advanced");

    // The revalidation run detected a conflict on the advanced base.
    const conflictRunId = "88888888-3333-4333-8444-555555555555";
    store.validations.unshift(
      makeValidation({
        id: "66666666-3333-4333-8444-555555555555",
        validationRunId: conflictRunId,
        status: "conflict",
        verdict: "conflict",
        baseCommit: advancedCommit,
        conflictFiles: ["implemented.txt"],
        composedTree: null,
        trigger: "base-advanced",
      }),
    );
    store.runs.set(
      conflictRunId,
      makeRun({
        id: conflictRunId,
        task: "integration-validation",
        result: { baseRef, baseCommit: advancedCommit, commitSha: evaluatedCommit },
      }),
    );
    store.proofs = store.proofs.filter(
      (proof) => proof.runId !== conflictRunId,
    );

    const proofs = await request(
      advancedHandler,
      "GET",
      `/api/runs/${sourceRunId}/proofs`,
    );
    expect(proofs.status).toBe(200);
    expect(proofs.body.validation).toMatchObject({
      validationRunId: conflictRunId,
      status: "conflict",
      conflictFiles: ["implemented.txt"],
    });
    expect(proofs.body.integration).toMatchObject({
      allowed: false,
      reasons: ["stale-proof", "validation-not-valid"],
      requiredAction: "rework",
      missingKinds: [],
    });
    const integration = await request(
      advancedHandler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(integration.status).toBe(409);
    expect(integration.body).toMatchObject({
      accepted: false,
      allowed: false,
      requiredAction: "rework",
    });
    expect(integration.body.reasons).toContain("validation-not-valid");
    expect(integration.body.validation.status).toBe("conflict");
    const refusedEvent = store.events.find(
      (event) => event.type === "integration.refused",
    );
    expect(refusedEvent?.data).toMatchObject({
      reasons: integration.body.reasons,
      requiredAction: "rework",
    });
    expect(JSON.stringify(refusedEvent?.data)).not.toContain("secret-token-95");
  });

  test("allows integration when the linked validation proof is current and rejects a stale linked proof", async () => {
    const store = new MemoryValidationStore();
    const handler = handlerFor(store);
    const proofs = await request(
      handler,
      "GET",
      `/api/runs/${sourceRunId}/proofs`,
    );
    expect(proofs.status).toBe(200);
    expect(proofs.body.integration).toMatchObject({
      allowed: true,
      mode: "integration",
      reasons: [],
      missingKinds: [],
      requiredAction: null,
    });
    expect(proofs.body.validation.status).toBe("valid");
    const integration = await request(
      handler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
        reason: "integrate validated candidate",
      },
    );
    expect(integration.status).toBe(200);
    expect(integration.body).toMatchObject({
      accepted: true,
      allowed: true,
      mode: "integration",
      requiredAction: null,
    });
    const granted = store.events.find(
      (event) => event.type === "integration.granted",
    );
    expect(granted?.data.proofIds).toContain(`validation-${validationRunId}`);

    const stale = new MemoryValidationStore({
      proofs: [
        makeProof(sourceRunId, "delivery"),
        makeProof(sourceRunId, "verification"),
        makeProof(reviewRunId, "review"),
        makeProof(validationRunId, "validation", {
          validity: "stale",
          staleReason: "base-advanced",
        }),
      ],
    });
    const staleHandler = handlerFor(stale, {
      ref: baseRef,
      commit: baseCommit,
    });
    const staleResponse = await request(
      staleHandler,
      "POST",
      `/api/runs/${sourceRunId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(staleResponse.status).toBe(409);
    expect(staleResponse.body.reasons).toEqual(["stale-proof"]);
    expect(staleResponse.body.requiredAction).toBe("new-execution");
  });
});
