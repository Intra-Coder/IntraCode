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
  RunReworkRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const implementedCommit = "b".repeat(40);
const reworkCommit = "c".repeat(40);
const advancedCommit = "d".repeat(40);
const implementRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const reworkRunId = "33333333-3333-4333-8333-333333333333";

function makeRun(overrides: Partial<RunRecord>): RunRecord {
  return {
    id: implementRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-44",
    prompt: "implement with secret-token-44",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "producer-runner",
    result: {
      baseRef,
      baseCommit,
      model: "producer/model#low",
      codeDelivery: { commitSha: implementedCommit },
    },
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: 44,
    issueId: "I_44",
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

const implementRun = makeRun({});
const reviewRun = makeRun({
  id: reviewRunId,
  task: "automated-review",
  ticketRef: "TICKET-44",
  prompt: "review",
  assignedRunner: "review-runner",
  issueNumber: null,
  issueRepository: null,
  issueAuthor: null,
  result: {
    baseRef,
    baseCommit,
    commitSha: implementedCommit,
    model: "open-go/review#low",
  },
});
const reworkRun = makeRun({
  id: reworkRunId,
  task: "rework",
  previousRunId: implementRunId,
  lineageKind: "rework",
  assignedRunner: "cycle-runner",
  result: {
    baseRef,
    baseCommit,
    model: "cycle/model#low",
    codeDelivery: { commitSha: reworkCommit },
  },
});

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "/remote.git",
    baseBranch: "dev",
    policy: { autonomy: 4, allowedModels: ["producer/model#low"] },
    github: { repository: "acme/app" },
    baseSnapshot: {
      ref: baseRef,
      commit: baseCommit,
      observedAt: "2026-12-18T12:00:00.000Z",
    },
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeProof(
  runId: string,
  kind: ProofRecord["kind"],
  overrides: Partial<ProofRecord> = {},
): ProofRecord {
  const evaluatedCommit =
    runId === reviewRunId
      ? implementedCommit
      : runId === reworkRunId
        ? reworkCommit
        : implementedCommit;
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
    createdAt: "2026-12-18T12:00:02.000Z",
    updatedAt: "2026-12-18T12:00:02.000Z",
    ...overrides,
  };
}

function makeReview(overrides: Partial<RunReviewRecord> = {}): RunReviewRecord {
  return {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId: implementRunId,
    projectId: "fixture",
    status: "approved",
    baseRef,
    baseCommit,
    evaluatedCommit: implementedCommit,
    diffChecksum: "d".repeat(64),
    sourceContextChecksum: "e".repeat(64),
    sourceDeliveryChecksum: "f".repeat(64),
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
    evidence: [
      { kind: "diff", checksum: "d".repeat(64), bytes: 12 },
      { kind: "report", checksum: "3".repeat(64), bytes: 10 },
    ],
    bindingChecksum: "4".repeat(64),
    artifactChecksum: "5".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

class AcceptanceStore {
  runs = new Map<string, RunRecord>([
    [implementRun.id, structuredClone(implementRun)],
    [reviewRun.id, structuredClone(reviewRun)],
    [reworkRun.id, structuredClone(reworkRun)],
  ]);
  project = makeProject();
  proofs: ProofRecord[];
  reviews: RunReviewRecord[];
  reworks: RunReworkRecord[] = [];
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
      proofs?: ProofRecord[];
      reviews?: RunReviewRecord[];
      reworks?: RunReworkRecord[];
      publication?: RunPublicationRecord | null;
    } = {},
  ) {
    this.proofs = options.proofs
      ? structuredClone(options.proofs)
      : [
          makeProof(implementRunId, "delivery"),
          makeProof(implementRunId, "verification"),
          makeProof(reviewRunId, "delivery"),
          makeProof(reviewRunId, "verification"),
          makeProof(reviewRunId, "review"),
        ];
    this.reviews = options.reviews
      ? structuredClone(options.reviews)
      : [makeReview()];
    this.reworks = structuredClone(options.reworks ?? []);
    this.publication = options.publication
      ? structuredClone(options.publication)
      : null;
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

  async listRunReworks() {
    return structuredClone(this.reworks);
  }

  async getRunReworkForRun(id: string) {
    const rework = this.reworks.find(
      (entry) =>
        entry.reviewRunId === id ||
        entry.reworkRunId === id ||
        entry.sourceRunId === id,
    );
    return rework ? structuredClone(rework) : null;
  }

  async getRunPublication(id: string) {
    return this.publication?.runId === id
      ? structuredClone(this.publication)
      : null;
  }

  async listRunPublications() {
    return this.publication ? [structuredClone(this.publication)] : [];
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
      observedAt: "2026-12-18T12:00:05.000Z",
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
        invalidatedAt: "2026-12-18T12:00:05.000Z",
        invalidatedByCommit: input.commit,
        updatedAt: "2026-12-18T12:00:05.000Z",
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
        createdAt: "2026-12-18T12:00:05.000Z",
      }));
  }

  async getRunContextArtifact() {
    return null;
  }

  async getStatusSummary() {
    const runs = [...this.runs.values()];
    return {
      projects: [structuredClone(this.project)],
      runners: [],
      recentRuns: runs.map((run) => ({
        ...structuredClone(run),
        proofs: structuredClone(
          this.proofs.filter((proof) => proof.runId === run.id),
        ),
      })),
      recentTriggers: [],
      proofs: structuredClone(this.proofs),
    };
  }

  async listRunners() {
    return [];
  }

  async getReconciliationState() {
    return null;
  }

  async listCapacityReservations() {
    return [];
  }

  async listOffers() {
    return [];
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

function asStore(store: AcceptanceStore): FactoryStore {
  return store as unknown as FactoryStore;
}

const currentBase: CurrentProjectBase = { ref: baseRef, commit: baseCommit };

function handlerFor(
  store: AcceptanceStore,
  observed: { ref: string; commit: string } | null = currentBase,
) {
  return createOrchestratorFetch(asStore(store), {}, {
    observeBase: async () => observed,
  });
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

describe("five-state acceptance orchestrator API", () => {
  test("accepts a delivery with verification and approved independent review over the current commit, with audit identities and evidence", async () => {
    const store = new AcceptanceStore();
    const handler = handlerFor(store);
    const proofs = await request(
      handler,
      "GET",
      `/api/runs/${implementRunId}/proofs`,
    );
    expect(proofs.status).toBe(200);
    expect(proofs.body.acceptance).toMatchObject({
      allowed: true,
      state: "delivery-accepted",
      stateLabel: "Entrega aceita",
      requiredKinds: ["delivery", "verification", "review"],
      missingKinds: [],
      reasons: [],
      requiredAction: null,
    });
    expect(proofs.body.acceptance.states).toHaveLength(5);
    expect(proofs.body.acceptance.states).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          state: "delivery-integrated",
          achieved: false,
          implemented: true,
          reason: "integration-missing",
        }),
        expect.objectContaining({
          state: "delivery-published",
          achieved: false,
          implemented: true,
          reason: "publication-missing",
        }),
      ]),
    );

    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${implementRunId}/acceptance`,
      {},
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body).toMatchObject({
      accepted: true,
      state: "delivery-accepted",
      stateLabel: "Entrega aceita",
      mode: "acceptance",
    });
    expect(accepted.body.audit).toMatchObject({
      producer: {
        runId: implementRunId,
        runnerId: "producer-runner",
        role: "producer",
        harness: "opencode",
        agent: "producer/model#low",
      },
      reviewer: {
        runId: reviewRunId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "open-go/review#low",
      },
      commit: implementedCommit,
      baseRef,
      baseCommit,
      reviewRunId,
      reviewVerdict: "approved",
    });
    expect(accepted.body.audit.evidence).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "diff", checksum: "d".repeat(64) }),
        expect.objectContaining({ kind: "run-summary" }),
      ]),
    );
    const granted = store.events.find(
      (event) => event.type === "acceptance.granted",
    );
    expect(granted?.data).toMatchObject({
      state: "delivery-accepted",
      stateLabel: "Entrega aceita",
      commit: implementedCommit,
      producer: { runId: implementRunId, role: "producer" },
      reviewer: { runId: reviewRunId, role: "reviewer" },
    });
    expect(granted?.data.audit).toBeDefined();
    const serialized = JSON.stringify(granted?.data);
    expect(serialized).not.toContain("secret-token-44");
    expect(serialized).not.toContain("prompt");

    const detail = await request(handler, "GET", `/api/runs/${implementRunId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.acceptance).toMatchObject({
      allowed: true,
      state: "delivery-accepted",
    });
    expect(detail.body.acceptance.audit).toMatchObject({
      reviewer: { runId: reviewRunId },
    });

    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    const listed = list.body.find(
      (run: { id: string }) => run.id === implementRunId,
    );
    expect(listed.acceptance).toMatchObject({
      allowed: true,
      state: "delivery-accepted",
    });
    const status = await request(handler, "GET", "/api/status");
    expect(status.status).toBe(200);
    const recent = status.body.recentRuns.find(
      (run: { id: string }) => run.id === implementRunId,
    );
    expect(recent.acceptance).toMatchObject({
      allowed: true,
      state: "delivery-accepted",
    });
  });

  test("refuses acceptance when verification is missing, review is absent or not approved, or the proof is stale", async () => {
    const missingVerification = new AcceptanceStore({
      proofs: [
        makeProof(implementRunId, "delivery"),
        makeProof(reviewRunId, "review"),
      ],
    });
    const missingVerificationResponse = await request(
      handlerFor(missingVerification),
      "POST",
      `/api/runs/${implementRunId}/acceptance`,
      {},
    );
    expect(missingVerificationResponse.status).toBe(409);
    expect(missingVerificationResponse.body).toMatchObject({
      accepted: false,
      state: "delivery-persisted",
      reasons: ["missing-proof"],
      missingKinds: ["verification"],
      requiredAction: "new-execution",
    });
    expect(
      missingVerification.events.find(
        (event) => event.type === "acceptance.refused",
      )?.data.state,
    ).toBe("delivery-persisted");

    const missingReview = new AcceptanceStore({
      proofs: [
        makeProof(implementRunId, "delivery"),
        makeProof(implementRunId, "verification"),
      ],
      reviews: [],
    });
    const missingReviewResponse = await request(
      handlerFor(missingReview),
      "POST",
      `/api/runs/${implementRunId}/acceptance`,
      {},
    );
    expect(missingReviewResponse.status).toBe(409);
    expect(missingReviewResponse.body).toMatchObject({
      accepted: false,
      reasons: ["missing-proof"],
      missingKinds: ["review"],
      state: "delivery-persisted",
    });

    const findingsReview = new AcceptanceStore({
      reviews: [
        makeReview({
          status: "findings",
          verdict: "findings",
          findings: [
            {
              severity: "high",
              file: "implemented.txt",
              line: 1,
              description: "missing detail",
              evidence: "check output",
            },
          ],
        }),
      ],
    });
    const findingsResponse = await request(
      handlerFor(findingsReview),
      "POST",
      `/api/runs/${implementRunId}/acceptance`,
      {},
    );
    expect(findingsResponse.status).toBe(409);
    expect(findingsResponse.body).toMatchObject({
      accepted: false,
      reasons: ["review-not-approved"],
      requiredAction: "rework",
      state: "delivery-persisted",
    });

    const stale = new AcceptanceStore();
    const staleResponse = await request(
      handlerFor(stale, { ref: baseRef, commit: advancedCommit }),
      "POST",
      `/api/runs/${implementRunId}/acceptance`,
      {},
    );
    expect(staleResponse.status).toBe(409);
    expect(staleResponse.body).toMatchObject({
      accepted: false,
      reasons: ["stale-proof"],
      requiredAction: "rework",
    });
    expect(
      staleResponse.body.staleProofs.some(
        (proof: { kind: string }) => proof.kind === "review",
      ),
    ).toBe(true);
    expect(JSON.stringify(staleResponse.body)).not.toContain(
      "secret-token-44",
    );
  });

  test("audits the actual producing run for retry and human-response lineages", async () => {
    for (const lineageKind of ["retry", "human-response"] as const) {
      const successorId = "66666666-6666-4666-8666-666666666666";
      const blockedProducer = makeRun({
        id: implementRunId,
        status: "blocked",
        result: { baseRef, baseCommit, model: "producer/model#low" },
      });
      const successor = makeRun({
        id: successorId,
        status: "succeeded",
        previousRunId: implementRunId,
        lineageKind,
        result: {
          baseRef,
          baseCommit,
          model: "successor/model#low",
          codeDelivery: { commitSha: implementedCommit },
        },
      });
      const review = makeReview({
        sourceRunId: successorId,
        evaluatedCommit: implementedCommit,
      });
      const store = new AcceptanceStore({
        proofs: [
          makeProof(implementRunId, "delivery", {
            evaluatedCommit: implementedCommit,
          }),
          makeProof(successorId, "delivery", {
            evaluatedCommit: implementedCommit,
          }),
          makeProof(successorId, "verification", {
            evaluatedCommit: implementedCommit,
          }),
          makeProof(reviewRunId, "review", {
            evaluatedCommit: implementedCommit,
          }),
        ],
        reviews: [review],
      });
      store.runs.set(implementRunId, structuredClone(blockedProducer));
      store.runs.set(successorId, structuredClone(successor));
      const response = await request(
        handlerFor(store),
        "POST",
        `/api/runs/${successorId}/acceptance`,
        {},
      );
      expect(response.status).toBe(200);
      expect(response.body.audit.producer).toMatchObject({
        runId: successorId,
        runnerId: "producer-runner",
        role: "producer",
        agent: "successor/model#low",
      });
    }
  });

  test("fails closed when forced base observation fails or throws on acceptance", async () => {
    for (const observeBase of [
      async () => null,
      async () => {
        throw new Error("remote unavailable");
      },
    ]) {
      const mode = "acceptance" as const;
      const store = new AcceptanceStore();
      const handler = createOrchestratorFetch(asStore(store), {}, {
        observeBase,
      });
      const response = await request(
        handler,
        "POST",
        `/api/runs/${implementRunId}/${mode}`,
        {},
      );
      expect(response.status).toBe(409);
      expect(response.body).toMatchObject({
        accepted: false,
        allowed: false,
        base: null,
        baseObservation: { ok: false },
      });
      expect(response.body.reasons).toContain("base-unobserved");
      expect(response.body.baseObservation.error).toBe(
        "project base unavailable",
      );
      expect(
        store.events.some((event) => event.type === `${mode}.granted`),
      ).toBe(false);
      expect(
        store.events.some((event) => event.type === `${mode}.refused`),
      ).toBe(true);
      // The previously observed base snapshot must not be reused.
      expect(store.project.baseSnapshot?.commit).toBe(baseCommit);
    }
  });

  test("audits producer, reviewer and rework author identities, commit and evidence without secrets or private reasoning", async () => {
    const reworkReview = makeReview({
      id: "bbbbbbbb-1111-4111-8111-111111111111",
      reviewRunId: reviewRunId,
      sourceRunId: reworkRunId,
      evaluatedCommit: reworkCommit,
      reviewer: {
        runId: reviewRunId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "open-go/review#low",
      },
    });
    const store = new AcceptanceStore({
      proofs: [
        makeProof(reworkRunId, "delivery"),
        makeProof(reworkRunId, "verification"),
        makeProof(reviewRunId, "review", { evaluatedCommit: reworkCommit }),
      ],
      reviews: [reworkReview],
      reworks: [
        {
          version: 1,
          id: "cccccccc-1111-4111-8111-111111111111",
          reviewRunId: "99999999-9999-4999-8999-999999999999",
          sourceRunId: implementRunId,
          reworkRunId,
          projectId: "fixture",
          status: "completed",
          attempt: 1,
          maxAttempts: 2,
          baseRef,
          baseCommit,
          evaluatedCommit: implementedCommit,
          findings: [
            {
              severity: "high",
              file: "implemented.txt",
              line: 1,
              description: "missing",
              evidence: "check",
            },
          ],
          branchOwnerRunId: implementRunId,
          commitSha: reworkCommit,
          createdAt: "2026-12-18T12:00:04.000Z",
          updatedAt: "2026-12-18T12:00:04.000Z",
        },
      ],
    });
    const handler = handlerFor(store);
    const accepted = await request(
      handler,
      "POST",
      `/api/runs/${reworkRunId}/acceptance`,
      {},
    );
    expect(accepted.status).toBe(200);
    expect(accepted.body.acceptance ?? accepted.body).toBeDefined();
    expect(accepted.body.audit).toMatchObject({
      producer: {
        runId: implementRunId,
        runnerId: "producer-runner",
        role: "producer",
      },
      reworkAuthor: {
        runId: reworkRunId,
        runnerId: "cycle-runner",
        role: "corrector",
        agent: "cycle/model#low",
      },
      reviewer: { runId: reviewRunId, role: "reviewer" },
      commit: reworkCommit,
    });
    const serialized = JSON.stringify(store.events);
    expect(serialized).not.toContain("secret-token-44");
    expect(serialized).not.toContain("prompt");
  });
});
