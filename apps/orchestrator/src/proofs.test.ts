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
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const runId = "11111111-2222-4333-8444-555555555555";
const reviewRunId = "99999999-2222-4333-8444-555555555555";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const advancedCommit = "c".repeat(40);

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: runId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-40",
    prompt: "implement",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 1 },
    modelTier: "economy",
    assignedRunner: "runner-1",
    result: {
      baseRef,
      baseCommit,
      codeDelivery: { commitSha: evaluatedCommit },
      publication: {
        commitSha: evaluatedCommit,
        baseSha: baseCommit,
        branch: `factory/run/${runId}`,
        status: "published",
      },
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

function makeProject(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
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

function makeProof(
  kind: ProofRecord["kind"],
  overrides: Partial<ProofRecord> = {},
): ProofRecord {
  return {
    id: `${kind}-id`,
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

function makeReview(
  overrides: Partial<RunReviewRecord> = {},
): RunReviewRecord {
  return {
    id: "88888888-2222-4333-8444-555555555555",
    reviewRunId,
    sourceRunId: runId,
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

class MemoryProofStore {
  run: RunRecord;
  project: ProjectRecord;
  proofs: ProofRecord[];
  reviews: RunReviewRecord[];
  publication: RunPublicationRecord | null = null;
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private eventKeys = new Set<string>();

  constructor(
    options: {
      run?: Partial<RunRecord>;
      project?: Partial<ProjectRecord>;
      proofs?: ProofRecord[];
    } = {},
  ) {
    this.run = makeRun(options.run);
    this.project = makeProject(options.project);
    this.proofs = options.proofs
      ? structuredClone(options.proofs)
      : [
          makeProof("delivery"),
          makeProof("verification"),
          makeProof("review", { id: "review-id", runId: reviewRunId }),
        ];
    this.reviews = [makeReview()];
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

  async getRun(id: string) {
    return id === this.run.id ? structuredClone(this.run) : null;
  }

  async listRuns() {
    return [structuredClone(this.run)];
  }

  async getProject(id: string) {
    return id === this.project.id ? structuredClone(this.project) : null;
  }

  async listProjects() {
    return [structuredClone(this.project)];
  }

  async getRunPublication(id: string) {
    return this.publication?.runId === id
      ? structuredClone(this.publication)
      : null;
  }

  async listRunPublications() {
    return this.publication ? [structuredClone(this.publication)] : [];
  }

  async listRunProofs(id: string) {
    return structuredClone(
      this.proofs.filter((proof) => proof.runId === id),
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
    if (previousBase && changed)
      await this.addEvent(
        null,
        "project.base-advanced",
        {
          projectId: input.projectId,
          baseRef: input.ref,
          previousBaseCommit: previousBase.commit,
          baseCommit: input.commit,
        },
        `project-base:${input.projectId}:${previousBase.commit}:${input.commit}`,
      );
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
        staleDetails: {
          previousBaseRef: proof.baseRef,
          previousBaseCommit: proof.baseCommit,
          currentBaseRef: input.ref,
          currentBaseCommit: input.commit,
        },
        invalidatedAt: "2026-12-18T00:00:05.000Z",
        invalidatedByCommit: input.commit,
        updatedAt: "2026-12-18T00:00:05.000Z",
      };
      this.proofs[index] = updated;
      invalidated.push(updated);
      await this.addEvent(
        updated.runId,
        "proof.invalidated",
        {
          proofId: updated.id,
          runId: updated.runId,
          projectId: updated.projectId,
          kind: updated.kind,
          reason: updated.staleReason,
          baseRef: updated.baseRef,
          baseCommit: updated.baseCommit,
          evaluatedCommit: updated.evaluatedCommit,
          currentBaseRef: input.ref,
          currentBaseCommit: input.commit,
          invalidatedByCommit: input.commit,
        },
        `proof:${updated.id}:invalidated:${input.ref}:${input.commit}`,
      );
    }
    return {
      projectId: input.projectId,
      base,
      previousBase,
      changed,
      invalidated,
    };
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

function asStore(store: MemoryProofStore): FactoryStore {
  return store as unknown as FactoryStore;
}

type Handler = (request: Request) => Promise<Response>;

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

const currentBase: CurrentProjectBase = {
  ref: baseRef,
  commit: baseCommit,
};

function handlerFor(
  store: MemoryProofStore,
  observed: { ref: string; commit: string } | null = currentBase,
): Handler {
  return createOrchestratorFetch(asStore(store), {}, {
    observeBase: async () => observed,
    executeIntegration: async () => ({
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

describe("orchestrator proof validity and base invalidation API", () => {
  test("exposes proofs with validity, stale reason and readiness in run detail and proof endpoints", async () => {
    const current = new MemoryProofStore();
    const currentHandler = handlerFor(current, currentBase);
    const currentProofs = await request(
      currentHandler,
      "GET",
      `/api/runs/${runId}/proofs`,
    );
    expect(currentProofs.status).toBe(200);
    expect(currentProofs.body.base).toMatchObject({
      ref: baseRef,
      commit: baseCommit,
    });
    expect(currentProofs.body.proofs).toHaveLength(2);
    expect(currentProofs.body.acceptance).toMatchObject({
      allowed: true,
      mode: "acceptance",
      state: "delivery-accepted",
      reasons: [],
      requiredAction: null,
    });
    expect(currentProofs.body.integration).toMatchObject({
      allowed: false,
      reasons: ["missing-proof"],
      missingKinds: ["validation"],
    });

    const detail = await request(currentHandler, "GET", `/api/runs/${runId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.proofs).toHaveLength(2);
    expect(detail.body.proofs[0]).toMatchObject({
      kind: "delivery",
      baseRef,
      baseCommit,
      evaluatedCommit,
      validity: "current",
      staleReason: null,
    });
    expect(detail.body.acceptance.allowed).toBe(true);
    expect(detail.body.acceptance.reasons).toEqual([]);

    const stale = new MemoryProofStore({
      project: {
        baseSnapshot: {
          ref: baseRef,
          commit: advancedCommit,
          observedAt: "2026-12-18T00:00:05.000Z",
        },
      },
      proofs: [
        makeProof("delivery", {
          validity: "stale",
          staleReason: "base-advanced",
          staleDetails: {
            previousBaseCommit: baseCommit,
            currentBaseCommit: advancedCommit,
          },
          invalidatedAt: "2026-12-18T00:00:05.000Z",
          invalidatedByCommit: advancedCommit,
        }),
        makeProof("verification", {
          validity: "stale",
          staleReason: "base-advanced",
        }),
        makeProof("review", {
          id: "review-id",
          runId: reviewRunId,
          validity: "stale",
          staleReason: "base-advanced",
        }),
      ],
    });
    const staleProofs = await request(
      handlerFor(stale, { ref: baseRef, commit: advancedCommit }),
      "GET",
      `/api/runs/${runId}/proofs`,
    );
    expect(staleProofs.status).toBe(200);
    expect(staleProofs.body.proofs[0]).toMatchObject({
      validity: "stale",
      staleReason: "base-advanced",
    });
    expect(staleProofs.body.acceptance).toMatchObject({
      allowed: false,
      reasons: ["stale-proof"],
      requiredAction: "rework",
    });

    const projectProofs = await request(
      currentHandler,
      "GET",
      "/api/projects/fixture/proofs",
    );
    expect(projectProofs.status).toBe(200);
    expect(projectProofs.body.projectId).toBe("fixture");
    expect(projectProofs.body.proofs).toHaveLength(3);
    expect(projectProofs.body.base.commit).toBe(baseCommit);
  });

  test("checks project base and invalidates proofs when origin/dev advances", async () => {
    const store = new MemoryProofStore();
    const handler = handlerFor(store, { ref: baseRef, commit: advancedCommit });
    const checked = await request(
      handler,
      "POST",
      "/api/projects/fixture/base/check",
      {},
    );
    expect(checked.status).toBe(200);
    expect(checked.body).toMatchObject({
      projectId: "fixture",
      changed: true,
      base: { ref: baseRef, commit: advancedCommit },
      previousBase: { ref: baseRef, commit: baseCommit },
    });
    expect(checked.body.invalidated).toHaveLength(3);
    expect(store.proofs.every((proof) => proof.validity === "stale")).toBe(true);
    expect(store.proofs[0]).toMatchObject({
      staleReason: "base-advanced",
      invalidatedByCommit: advancedCommit,
    });
    expect(store.events.map((event) => event.type)).toEqual(
      expect.arrayContaining(["project.base-advanced", "proof.invalidated"]),
    );
    const invalidatedEvent = store.events.find(
      (event) => event.type === "proof.invalidated",
    );
    expect(invalidatedEvent?.data).toMatchObject({
      reason: "base-advanced",
      baseCommit,
      currentBaseCommit: advancedCommit,
    });

    const invalidatedEventsBefore = store.events.filter(
      (event) => event.type === "proof.invalidated",
    ).length;
    expect(invalidatedEventsBefore).toBe(3);
    const repeated = await request(
      handler,
      "POST",
      "/api/projects/fixture/base/check",
      {},
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.changed).toBe(false);
    expect(repeated.body.invalidated).toEqual([]);
    expect(
      store.events.filter((event) => event.type === "proof.invalidated"),
    ).toHaveLength(invalidatedEventsBefore);

    const missing = await request(handler, "POST", "/api/projects/unknown/base/check", {});
    expect(missing.status).toBe(404);
    const unavailable = await request(
      handlerFor(store, null),
      "POST",
      "/api/projects/fixture/base/check",
      {},
    );
    expect(unavailable.status).toBe(409);
  });

  test("accepts only current proofs and refuses stale acceptance with reason and event", async () => {
    const current = new MemoryProofStore();
    const currentHandler = handlerFor(current, currentBase);
    const accepted = await request(
      currentHandler,
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      accepted: true,
      allowed: true,
      mode: "acceptance",
      requiredAction: null,
      runId,
    });
    expect(
      current.events.filter((event) => event.type === "acceptance.granted"),
    ).toHaveLength(1);
    await request(currentHandler, "POST", `/api/runs/${runId}/acceptance`, {});
    expect(
      current.events.filter((event) => event.type === "acceptance.granted"),
    ).toHaveLength(1);

    const store = new MemoryProofStore();
    const handler = handlerFor(store, { ref: baseRef, commit: advancedCommit });
    const refused = await request(
      handler,
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      accepted: false,
      allowed: false,
      mode: "acceptance",
      reasons: ["stale-proof"],
      requiredAction: "rework",
    });
    expect(refused.body.staleProofs).toEqual([
      expect.objectContaining({
        kind: "delivery",
        reasons: ["base-advanced"],
        baseCommit,
        evaluatedCommit,
      }),
      expect.objectContaining({
        kind: "verification",
        reasons: ["base-advanced"],
      }),
      expect.objectContaining({
        kind: "review",
        reasons: ["base-advanced"],
      }),
    ]);
    expect(refused.body.error).toContain("stale-proof");
    expect(refused.body.error).toContain("rework");
    expect(
      store.events.filter((event) => event.type === "proof.invalidated"),
    ).toHaveLength(3);
    const refusalEvent = store.events.find(
      (event) => event.type === "acceptance.refused",
    );
    expect(refusalEvent?.data).toMatchObject({
      runId,
      mode: "acceptance",
      reasons: ["stale-proof"],
      requiredAction: "rework",
      state: "delivery-persisted",
      baseCommit: advancedCommit,
    });
    expect(JSON.stringify(refusalEvent?.data)).not.toContain("prompt");

    const repeated = await request(
      handler,
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(repeated.status).toBe(409);
    expect(
      store.events.filter((event) => event.type === "acceptance.refused"),
    ).toHaveLength(1);
  });

  test("refuses acceptance when proof evaluated another commit or run is not succeeded", async () => {
    const mismatch = new MemoryProofStore({
      proofs: [
        makeProof("delivery", { evaluatedCommit: advancedCommit }),
        makeProof("verification"),
        makeProof("review", { id: "review-id", runId: reviewRunId }),
      ],
    });
    const mismatchResponse = await request(
      handlerFor(mismatch, currentBase),
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(mismatchResponse.status).toBe(409);
    expect(mismatchResponse.body.reasons).toEqual(["stale-proof"]);
    expect(mismatchResponse.body.staleProofs[0].reasons).toEqual([
      "evaluated-commit-mismatch",
    ]);

    const notSucceeded = new MemoryProofStore({ run: { status: "running" } });
    const notSucceededHandler = handlerFor(notSucceeded, currentBase);
    const notSucceededResponse = await request(
      notSucceededHandler,
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(notSucceededResponse.status).toBe(409);
    expect(notSucceededResponse.body).toMatchObject({
      accepted: false,
      allowed: false,
      reasons: ["run-not-succeeded"],
      requiredAction: "new-execution",
      state: null,
      stateLabel: null,
    });
    expect(notSucceededResponse.body.states).toHaveLength(5);
    expect(notSucceededResponse.body.audit).toMatchObject({
      runId,
      commit: evaluatedCommit,
    });
    expect(
      notSucceeded.events.filter(
        (event) => event.type === "acceptance.refused",
      ),
    ).toHaveLength(1);
    await request(
      notSucceededHandler,
      "POST",
      `/api/runs/${runId}/acceptance`,
      {},
    );
    expect(
      notSucceeded.events.filter(
        (event) => event.type === "acceptance.refused",
      ),
    ).toHaveLength(1);
    expect(
      notSucceeded.events.find(
        (event) => event.type === "acceptance.refused",
      )?.data,
    ).toMatchObject({
      state: null,
      stateLabel: null,
      reasons: ["run-not-succeeded"],
    });
  });

  test("integration requires current validation proof and rejects stale validation", async () => {
    const missing = new MemoryProofStore();
    const missingResponse = await request(
      handlerFor(missing, currentBase),
      "POST",
      `/api/runs/${runId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(missingResponse.status).toBe(409);
    expect(missingResponse.body).toMatchObject({
      accepted: false,
      allowed: false,
      mode: "integration",
      reasons: ["missing-proof"],
      missingKinds: ["validation"],
      requiredAction: "new-execution",
    });

    const ready = new MemoryProofStore({
      run: { task: "integration-validation" },
      proofs: [
        makeProof("delivery"),
        makeProof("verification"),
        makeProof("validation"),
      ],
    });
    const readyResponse = await request(
      handlerFor(ready, currentBase),
      "POST",
      `/api/runs/${runId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
        reason: "integrate validated candidate",
      },
    );
    expect(readyResponse.status).toBe(200);
    expect(readyResponse.body).toMatchObject({
      accepted: true,
      allowed: true,
      mode: "integration",
      requiredAction: null,
    });
    expect(
      ready.events.filter((event) => event.type === "integration.granted"),
    ).toHaveLength(1);

    const stale = new MemoryProofStore({
      run: { task: "integration-validation" },
      proofs: [
        makeProof("delivery"),
        makeProof("verification"),
        makeProof("validation"),
      ],
    });
    const staleResponse = await request(
      handlerFor(stale, { ref: baseRef, commit: advancedCommit }),
      "POST",
      `/api/runs/${runId}/integration`,
      {
        actor: { id: "operator", surface: "api" },
        confirmation: { confirmed: true, by: "operator" },
      },
    );
    expect(staleResponse.status).toBe(409);
    expect(staleResponse.body).toMatchObject({
      accepted: false,
      mode: "integration",
      reasons: ["stale-proof"],
      requiredAction: "new-execution",
    });
    expect(
      stale.events.filter((event) => event.type === "integration.refused"),
    ).toHaveLength(1);
  });
});
