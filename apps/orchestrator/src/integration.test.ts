import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { validateOperationAudit } from "@software-factory/core";
import type {
  AcceptedIntegrationEvent,
  FactoryStore,
  OperationRecord,
  ProjectBaseObservationResult,
  ProjectBaseSnapshot,
  ProjectRecord,
  ProofRecord,
  RecordOperationInput,
  RecordRunIntegrationInput,
  RunIntegrationRecord,
  RunPublicationRecord,
  RunRecord,
  RunReviewRecord,
  RunValidationRecord,
} from "@software-factory/store";
import { compareProofToBase } from "@software-factory/core";
import { createOrchestratorFetch } from "./server";

const baseRef = "refs/remotes/origin/dev";
const sourceRunId = "11111111-2222-4333-8444-555555555555";
const reviewRunId = "99999999-2222-4333-8444-555555555555";
const validationRunId = "88888888-2222-4333-8444-555555555555";
const SECRET = "pilot-secret-97";

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createGitFixture() {
  const root = mkdtempSync(join(os.tmpdir(), "sf-integration-test-"));
  const repo = join(root, "repo");
  const remote = join(root, "remote.git");
  mkdirSync(repo, { recursive: true });
  git(root, ["init", "-q", "-b", "dev", repo]);
  git(repo, ["config", "user.name", "Fixture"]);
  git(repo, ["config", "user.email", "fixture@example.invalid"]);
  writeFileSync(join(repo, "README.md"), "base\n");
  git(repo, ["add", "-A"]);
  git(repo, ["commit", "-qm", "base"]);
  const baseCommit = git(repo, ["rev-parse", "HEAD"]);
  git(root, ["init", "--bare", "-q", remote]);
  git(repo, ["push", "-q", remote, "HEAD:refs/heads/dev", "HEAD:refs/heads/main"]);
  const worktree = join(root, "candidate-worktree");
  git(repo, ["worktree", "add", "-q", "--detach", worktree, baseCommit]);
  writeFileSync(join(worktree, "implemented.txt"), "approved change\n");
  git(worktree, ["add", "-A"]);
  git(worktree, ["commit", "-qm", "approved candidate"]);
  const evaluatedCommit = git(worktree, ["rev-parse", "HEAD"]);
  git(repo, ["update-ref", `refs/heads/factory/run/${sourceRunId}`, evaluatedCommit]);
  git(repo, ["worktree", "remove", "--force", worktree]);
  return { root, repo, remote, baseCommit, evaluatedCommit };
}

function headOf(directory: string, ref: string): string {
  const args = directory.endsWith(".git")
    ? ["--git-dir", directory, "rev-parse", ref]
    : ["-C", directory, "rev-parse", ref];
  return execFileSync("git", args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function isAncestor(gitDir: string, ancestor: string, descendant: string): boolean {
  const result = execFileSync(
    "git",
    ["--git-dir", gitDir, "merge-base", "--is-ancestor", ancestor, descendant],
    { stdio: "ignore" },
  );
  return result === undefined || true;
}

function makeProject(
  fixture: ReturnType<typeof createGitFixture>,
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: fixture.repo,
    gitRemote: fixture.remote,
    baseBranch: "dev",
    policy: { autonomy: 3, allowedModels: ["provider/model#low"] },
    github: {},
    baseSnapshot: {
      ref: baseRef,
      commit: fixture.baseCommit,
      observedAt: "2026-12-18T12:00:00.000Z",
    },
    createdAt: "2026-12-18T12:00:00.000Z",
    ...overrides,
  };
}

function makeRun(
  fixture: ReturnType<typeof createGitFixture>,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  return {
    id: sourceRunId,
    projectId: "fixture",
    task: "implement",
    ticketRef: "TICKET-97",
    prompt: "implement with secret pilot-secret-97",
    status: "succeeded",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "writer-runner",
    result: {
      baseRef,
      baseCommit: fixture.baseCommit,
      codeDelivery: { commitSha: fixture.evaluatedCommit },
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
    baseSnapshot: { ref: baseRef, commit: fixture.baseCommit },
    ...overrides,
  };
}

function makeProof(
  fixture: ReturnType<typeof createGitFixture>,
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
    baseCommit: fixture.baseCommit,
    evaluatedCommit: fixture.evaluatedCommit,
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

function makeReview(
  fixture: ReturnType<typeof createGitFixture>,
  overrides: Partial<RunReviewRecord> = {},
): RunReviewRecord {
  return {
    id: "aaaaaaaa-1111-4111-8111-111111111111",
    reviewRunId,
    sourceRunId,
    projectId: "fixture",
    status: "approved",
    baseRef,
    baseCommit: fixture.baseCommit,
    evaluatedCommit: fixture.evaluatedCommit,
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
    bindingChecksum: "2".repeat(64),
    artifactChecksum: "3".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:03.000Z",
    updatedAt: "2026-12-18T12:00:03.000Z",
    ...overrides,
  };
}

function makeValidation(
  fixture: ReturnType<typeof createGitFixture>,
  overrides: Partial<RunValidationRecord> = {},
): RunValidationRecord {
  return {
    version: 1,
    id: "bbbbbbbb-1111-4111-8111-111111111111",
    validationRunId,
    sourceRunId,
    reviewRunId,
    branchOwnerRunId: sourceRunId,
    projectId: "fixture",
    status: "valid",
    baseRef,
    baseCommit: fixture.baseCommit,
    evaluatedCommit: fixture.evaluatedCommit,
    sourceBaseRef: baseRef,
    sourceBaseCommit: fixture.baseCommit,
    trigger: "approved-candidate",
    conflictFiles: [],
    composedTree: "c".repeat(40),
    alreadyIntegrated: false,
    verdict: "valid",
    evidence: [
      { kind: "report", checksum: "4".repeat(64), bytes: 10 },
      { kind: "run-summary", checksum: "5".repeat(64), bytes: 12 },
    ],
    bindingChecksum: "6".repeat(64),
    artifactChecksum: "7".repeat(64),
    rejectionReasons: [],
    failure: null,
    createdAt: "2026-12-18T12:00:04.000Z",
    updatedAt: "2026-12-18T12:00:04.000Z",
    ...overrides,
  };
}

class IntegrationStore {
  runs = new Map<string, RunRecord>();
  project: ProjectRecord;
  proofs: ProofRecord[];
  reviews: RunReviewRecord[];
  validations: RunValidationRecord[];
  operations: OperationRecord[] = [];
  integrations: RunIntegrationRecord[] = [];
  integrationIntents: Array<Record<string, any>> = [];
  failAcceptIntegration = false;
  throwObserveBase = false;
  publications: RunPublicationRecord[] = [];
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private eventKeys = new Set<string>();

  constructor(
    fixture: ReturnType<typeof createGitFixture>,
    options: {
      project?: Partial<ProjectRecord>;
      run?: Partial<RunRecord>;
      proofs?: ProofRecord[];
      validations?: RunValidationRecord[];
      reviews?: RunReviewRecord[];
    } = {},
  ) {
    this.project = makeProject(fixture, options.project);
    const run = makeRun(fixture, options.run);
    const reviewRun = makeRun(fixture, {
      id: reviewRunId,
      task: "automated-review",
      result: {
        baseRef,
        baseCommit: fixture.baseCommit,
        commitSha: fixture.evaluatedCommit,
      },
    });
    const validationRun = makeRun(fixture, {
      id: validationRunId,
      task: "integration-validation",
      result: {
        baseRef,
        baseCommit: fixture.baseCommit,
        commitSha: fixture.evaluatedCommit,
      },
    });
    this.runs.set(run.id, run);
    this.runs.set(reviewRunId, reviewRun);
    this.runs.set(validationRunId, validationRun);
    this.proofs = options.proofs
      ? structuredClone(options.proofs)
      : [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, reviewRunId, "review"),
          makeProof(fixture, validationRunId, "validation"),
        ];
    this.reviews = options.reviews
      ? structuredClone(options.reviews)
      : [makeReview(fixture)];
    this.validations = options.validations
      ? structuredClone(options.validations)
      : [makeValidation(fixture)];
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

  async listRunValidations() {
    return structuredClone(this.validations);
  }

  async getRunValidationForRun(id: string) {
    const matches = this.validations
      .filter(
        (validation) =>
          validation.validationRunId === id || validation.sourceRunId === id,
      )
      .sort((left, right) => {
        const leftSelf = left.validationRunId === id ? 0 : 1;
        const rightSelf = right.validationRunId === id ? 0 : 1;
        if (leftSelf !== rightSelf) return leftSelf - rightSelf;
        return right.createdAt.localeCompare(left.createdAt);
      });
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async createScheduledIntegrationValidation() {
    return null;
  }

  async getRunPublication(id: string) {
    return (
      this.publications.find((publication) => publication.runId === id) ??
      null
    );
  }

  async listRunPublications() {
    return structuredClone(this.publications);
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

  async acceptRunIntegration(input: {
    integration: RecordRunIntegrationInput;
    operation: RecordOperationInput;
    events?: AcceptedIntegrationEvent[];
    intentOperationId?: string;
    baseObservation?: {
      projectId: string;
      ref: string;
      commit: string;
    };
  }) {
    if (this.failAcceptIntegration) {
      throw new Error("database unavailable after remote push");
    }
    const existing = this.integrations.find(
      (entry) => entry.runId === input.integration.runId,
    );
    if (existing) {
      const operation = await this.recordOperation({
        ...input.operation,
        runId: input.integration.runId,
        effectiveChoice: "deduplicate-integration",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          deduplicated: true,
          integrated: true,
          integrationId: existing.id,
          integratedCommit: existing.integratedCommit,
        },
      });
      return {
        integration: structuredClone(existing),
        operation,
        deduplicated: true,
      };
    }
    const integration: RunIntegrationRecord = {
      version: 1,
      id: input.integration.id ?? "integration-1",
      runId: input.integration.runId,
      projectId: input.integration.projectId,
      branch: input.integration.branch,
      baseRef: input.integration.baseRef,
      baseCommit: input.integration.baseCommit,
      evaluatedCommit: input.integration.evaluatedCommit,
      integratedCommit: input.integration.integratedCommit,
      alreadyIntegrated: input.integration.alreadyIntegrated === true,
      validationRunId: input.integration.validationRunId ?? null,
      operationId: input.integration.operationId ?? null,
      actor: input.integration.actor,
      status: "integrated",
      cleanup: input.integration.cleanup ?? {
        required: true,
        status: "completed",
        actions: [],
      },
      createdAt: input.integration.createdAt ?? "2026-12-18T12:00:07.000Z",
    };
    this.integrations.push(structuredClone(integration));
    const operation = await this.recordOperation({
      ...input.operation,
      runId: input.integration.runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        integrated: true,
        integrationId: integration.id,
        integratedCommit: integration.integratedCommit,
        alreadyIntegrated: integration.alreadyIntegrated,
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
      integration: structuredClone(integration),
      operation,
      deduplicated: false,
    };
  }

  async getRunIntegrationForRun(runId: string) {
    const integration = this.integrations.find(
      (entry) => entry.runId === runId,
    );
    return integration ? structuredClone(integration) : null;
  }

  async listRunIntegrations() {
    return structuredClone(this.integrations);
  }

  async createRunIntegrationIntent(input: {
    operationId: string;
    runId: string;
    projectId: string;
    branch: string;
    baseRef: string;
    baseCommit: string;
    evaluatedCommit: string;
    actor: Record<string, unknown>;
  }) {
    const existing = this.integrationIntents.find(
      (intent) => intent.operationId === input.operationId,
    );
    if (existing) return structuredClone(existing);
    const record = {
      version: 1,
      ...input,
      status: "pending",
      workspacePath: null,
      workspaceOwned: false,
      cleanup: { required: true, status: "not-required", actions: [] },
      error: null,
      createdAt: "2026-12-18T12:00:06.000Z",
      updatedAt: "2026-12-18T12:00:06.000Z",
    };
    this.integrationIntents.push(record);
    return structuredClone(record);
  }

  async setRunIntegrationIntentWorkspace(
    operationId: string,
    workspacePath: string,
  ) {
    const intent = this.integrationIntents.find(
      (entry) => entry.operationId === operationId,
    );
    if (!intent) return null;
    intent.workspacePath = workspacePath;
    intent.workspaceOwned = true;
    intent.cleanup = {
      required: true,
      status: "pending",
      actions: ["isolated integration workspace registered"],
    };
    return structuredClone(intent);
  }

  async finishRunIntegrationIntent(
    operationId: string,
    input: {
      status: "accepted" | "failed";
      error?: string | null;
      cleanup?: Record<string, unknown>;
      workspacePath?: string | null;
    },
  ) {
    const intent = this.integrationIntents.find(
      (entry) => entry.operationId === operationId,
    );
    if (!intent) return null;
    intent.status = input.status;
    if (input.error !== undefined) intent.error = input.error;
    if (input.workspacePath !== undefined && input.workspacePath !== null)
      intent.workspacePath = input.workspacePath;
    if (input.cleanup) {
      intent.cleanup = input.cleanup;
      if ((input.cleanup as { status?: string }).status === "completed")
        intent.workspaceOwned = false;
    }
    return structuredClone(intent);
  }

  async listPendingIntegrationCleanups() {
    return structuredClone(
      this.integrationIntents.filter(
        (intent) =>
          intent.workspaceOwned === true ||
          intent.cleanup?.status === "pending" ||
          intent.cleanup?.status === "failed" ||
          intent.status === "pending",
      ),
    );
  }

  async listRunIntegrationIntents(
    options: { pendingCleanup?: boolean } = {},
  ) {
    return structuredClone(
      options.pendingCleanup
        ? this.integrationIntents.filter(
            (intent) =>
              intent.workspaceOwned === true ||
              intent.cleanup?.status === "pending" ||
              intent.cleanup?.status === "failed" ||
              intent.status === "pending",
          )
        : this.integrationIntents,
    );
  }

  async markRunIntegrationIntentCleanupCompleted(
    operationId: string,
    action: string,
  ) {
    const intent = this.integrationIntents.find(
      (entry) => entry.operationId === operationId,
    );
    if (!intent) return null;
    intent.workspaceOwned = false;
    intent.cleanup = {
      required: true,
      status: "completed",
      actions: [...(intent.cleanup?.actions ?? []), action],
    };
    return structuredClone(intent);
  }

  async observeProjectBase(input: {
    projectId: string;
    ref: string;
    commit: string;
  }): Promise<ProjectBaseObservationResult | null> {
    if (this.throwObserveBase)
      throw new Error("base observation unavailable");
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
      observedAt: "2026-12-18T12:00:08.000Z",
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
        invalidatedAt: "2026-12-18T12:00:08.000Z",
        invalidatedByCommit: input.commit,
        updatedAt: "2026-12-18T12:00:08.000Z",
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
          currentBaseRef: input.ref,
          currentBaseCommit: input.commit,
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

function handlerFor(store: IntegrationStore, fixture: ReturnType<typeof createGitFixture>) {
  return createOrchestratorFetch(
    store as unknown as FactoryStore,
    { FACTORY_GITHUB_TOKEN: SECRET },
    {
      observeBase: async () => ({ ref: baseRef, commit: fixture.baseCommit }),
    },
  );
}

describe("authorized dev integration operating as a structured operation", () => {
  test("requires confirmation, integrates the validated commit into dev and exposes the integrated delivery state", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture);
      const handler = handlerFor(store, fixture);

      const unconfirmed = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge validated candidate",
        },
      );
      expect(unconfirmed.status).toBe(428);
      expect(unconfirmed.body.decision).toBe("requires-confirmation");
      expect(unconfirmed.body.integrated).toBe(false);
      expect(store.integrations).toHaveLength(0);
      expect(store.operations[0]).toMatchObject({
        kind: "authorize-integration",
        decision: "requires-confirmation",
        effectiveChoice: "requires-confirmation",
        runId: sourceRunId,
      });
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const response = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: `merge validated candidate with ${SECRET}`,
          confirmation: { confirmed: true, by: "operator" },
          recommendation: {
            source: "model/decisions#v1",
            choice: "rejected",
            rationale: "prefer manual review",
            reasoning: "private chain of thought",
          },
        },
      );
      expect(response.status).toBe(200);
      expect(response.body).toMatchObject({
        accepted: true,
        allowed: true,
        decision: "accepted",
        integrated: true,
        prepared: false,
        branch: "dev",
        state: "delivery-integrated",
        stateLabel: "Entrega integrada",
      });
      expect(response.body.integratedCommit).toMatch(/^[a-f0-9]{40}$/);
      expect(response.body.integratedCommit).not.toBe(fixture.baseCommit);
      expect(response.body.integrationRecord).toMatchObject({
        runId: sourceRunId,
        projectId: "fixture",
        branch: "dev",
        baseRef,
        baseCommit: fixture.baseCommit,
        evaluatedCommit: fixture.evaluatedCommit,
        integratedCommit: response.body.integratedCommit,
        validationRunId,
        status: "integrated",
        cleanup: { required: true, status: "completed" },
      });
      const operation = response.body.operation as OperationRecord;
      expect(operation).toMatchObject({
        kind: "authorize-integration",
        decision: "accepted",
        effectiveChoice: "authorize-integration",
        actor: { id: "operator", surface: "api" },
        runId: sourceRunId,
      });
      expect(operation.input).toMatchObject({
        runId: sourceRunId,
        branch: "dev",
      });
      expect(operation.policies.map((entry) => entry.name)).toEqual(
        expect.arrayContaining([
          "actor",
          "input",
          "autonomy",
          "branch",
          "changeNature",
          "confirmation",
          "evidence",
        ]),
      );
      expect(
        operation.policies.find((entry) => entry.name === "autonomy"),
      ).toMatchObject({
        ok: true,
        details: { required: 3, effective: 3, changeNature: "integration" },
      });
      expect(
        operation.policies.find((entry) => entry.name === "evidence"),
      ).toMatchObject({
        ok: true,
        details: { validationRunId, allowed: true },
      });
      expect(operation.alternatives).toHaveLength(3);
      expect(
        operation.alternatives.find((entry) => entry.selected)?.option,
      ).toBe("accepted");
      expect(operation.recommendation).toMatchObject({
        source: "model/decisions#v1",
        choice: "rejected",
      });
      expect(operation.recommendation?.reasoning).toBeUndefined();
      expect(operation.result).toMatchObject({
        status: "accepted",
        integrated: true,
        branch: "dev",
        integratedCommit: response.body.integratedCommit,
        validationRunId,
      });
      expect(operation.cleanup).toMatchObject({
        required: true,
        status: "completed",
      });
      expect(operation.cleanup.actions.length).toBeGreaterThan(0);
      expect(validateOperationAudit(operation)).toEqual({
        ok: true,
        errors: [],
      });
      const serializedOperation = JSON.stringify(operation);
      expect(serializedOperation).not.toContain(SECRET);
      expect(serializedOperation).not.toContain("private chain of thought");
      expect(serializedOperation).not.toContain("reasoning");

      // The approved commit was merged into dev on the remote, main was not
      // promoted, and the consumer checkout stayed untouched.
      const integratedHead = headOf(fixture.remote, "refs/heads/dev");
      expect(integratedHead).toBe(response.body.integratedCommit);
      expect(
        isAncestor(fixture.remote, fixture.evaluatedCommit, integratedHead),
      ).toBe(true);
      expect(
        isAncestor(fixture.remote, fixture.baseCommit, integratedHead),
      ).toBe(true);
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );
      expect(headOf(fixture.repo, "HEAD")).toBe(fixture.baseCommit);
      expect(git(fixture.repo, ["status", "--porcelain"])).toBe("");

      // Events, persisted operations and detail expose the sanitized audit.
      const detail = await request(
        handler,
        "GET",
        `/api/runs/${sourceRunId}`,
      );
      expect(detail.status).toBe(200);
      expect(detail.body.acceptance).toMatchObject({
        state: "delivery-integrated",
        stateLabel: "Entrega integrada",
      });
      expect(detail.body.acceptance.states).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            state: "delivery-integrated",
            achieved: true,
            implemented: true,
            reason: null,
          }),
        ]),
      );
      expect(detail.body.integrationRecord).toMatchObject({
        integratedCommit: response.body.integratedCommit,
      });
      const integrationEvent = detail.body.events.find(
        (event: { type: string }) => event.type === "integration.granted",
      );
      expect(integrationEvent).toBeDefined();
      expect(integrationEvent.data).toMatchObject({
        state: "delivery-integrated",
        stateLabel: "Entrega integrada",
        branch: "dev",
        integratedCommit: response.body.integratedCommit,
        integrated: true,
      });
      expect(integrationEvent.data.operation).toMatchObject({
        id: operation.id,
        kind: "authorize-integration",
      });
      expect(JSON.stringify(integrationEvent.data)).not.toContain(SECRET);
      expect(
        detail.body.events.some(
          (event: { type: string }) => event.type === "integration.recorded",
        ),
      ).toBe(true);
      expect(
        detail.body.events.some(
          (event: { type: string }) => event.type === "operation.recorded",
        ),
      ).toBe(true);

      const proofs = await request(
        handler,
        "GET",
        `/api/runs/${sourceRunId}/proofs`,
      );
      expect(proofs.status).toBe(200);
      expect(proofs.body.acceptance.state).toBe("delivery-integrated");
      expect(proofs.body.integrationRecord).toMatchObject({
        evaluatedCommit: fixture.evaluatedCommit,
      });
      const integrationView = await request(
        handler,
        "GET",
        `/api/runs/${sourceRunId}/integration`,
      );
      expect(integrationView.status).toBe(200);
      expect(integrationView.body.integrationRecord).toMatchObject({
        integratedCommit: response.body.integratedCommit,
      });
      expect(integrationView.body.acceptance.state).toBe(
        "delivery-integrated",
      );

      const listed = await request(handler, "GET", "/api/runs");
      expect(listed.status).toBe(200);
      const listedRun = listed.body.find(
        (entry: { id: string }) => entry.id === sourceRunId,
      );
      expect(listedRun.acceptance.state).toBe("delivery-integrated");
      expect(listedRun.integrationRecord).toMatchObject({
        integratedCommit: response.body.integratedCommit,
      });

      const status = await request(handler, "GET", "/api/status");
      expect(status.status).toBe(200);
      const statusRun = status.body.recentRuns.find(
        (entry: { id: string }) => entry.id === sourceRunId,
      );
      expect(statusRun.acceptance.state).toBe("delivery-integrated");
      expect(statusRun.integrationRecord).toMatchObject({
        integratedCommit: response.body.integratedCommit,
      });

      const center = await request(
        handler,
        "GET",
        "/api/decisions-center?projectId=fixture",
      );
      expect(center.status).toBe(200);
      expect(
        center.body.acceptance.states.find(
          (entry: { state: string }) => entry.state === "delivery-integrated",
        ),
      ).toMatchObject({ implemented: true });
      const centerRun = center.body.acceptance.runs.find(
        (entry: { runId: string }) => entry.runId === sourceRunId,
      );
      expect(centerRun.acceptance.state).toBe("delivery-integrated");
      expect(centerRun.integrationRecord).toMatchObject({
        integratedCommit: response.body.integratedCommit,
      });
      expect(
        center.body.approvals.some(
          (approval: { kind: string; status: string; effectiveChoice: string }) =>
            approval.kind === "authorize-integration" &&
            approval.status === "approved" &&
            approval.effectiveChoice === "authorize-integration",
        ),
      ).toBe(true);
      expect(JSON.stringify(center.body)).not.toContain(SECRET);

      const operations = await request(
        handler,
        "GET",
        "/api/operations?projectId=fixture&kind=authorize-integration",
      );
      expect(operations.status).toBe(200);
      expect(operations.body.length).toBeGreaterThanOrEqual(2);
      expect(
        operations.body.some(
          (entry: OperationRecord) =>
            entry.id === operation.id && entry.decision === "accepted",
        ),
      ).toBe(true);
      expect(JSON.stringify(operations.body)).not.toContain(SECRET);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("does not integrate at autonomy level 2 or with tighter branch/nature overrides and records the impediment", async () => {
    const fixture = createGitFixture();
    try {
      const levelTwo = new IntegrationStore(fixture, {
        project: {
          policy: { autonomy: 2, allowedModels: ["provider/model#low"] },
        },
      });
      const levelTwoHandler = handlerFor(levelTwo, fixture);
      const refused = await request(
        levelTwoHandler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: `try to merge with ${SECRET}`,
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: true,
        decision: "blocked",
        branch: "dev",
        operationKind: "authorize-integration",
      });
      expect(refused.body.reasons.join("; ")).toContain("insufficient autonomy");
      expect(refused.body.operation).toMatchObject({
        kind: "authorize-integration",
        decision: "blocked",
        effectiveChoice: "blocked",
        actor: { id: "operator", surface: "api" },
        runId: sourceRunId,
      });
      expect(refused.body.operation.input).toMatchObject({
        runId: sourceRunId,
        branch: "dev",
      });
      expect(refused.body.operation.result).toMatchObject({
        status: "blocked",
        integrated: false,
        prepared: true,
        requiredAutonomy: 3,
        effectiveAutonomy: 2,
        branch: "dev",
        validationRunId,
      });
      expect(
        refused.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "autonomy",
        ),
      ).toMatchObject({
        ok: false,
        details: { required: 3, effective: 2, changeNature: "integration" },
      });
      expect(
        refused.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "evidence",
        ),
      ).toMatchObject({ ok: true });
      expect(refused.body.operation.cleanup).toMatchObject({
        required: false,
        status: "not-required",
      });
      expect(validateOperationAudit(refused.body.operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(JSON.stringify(refused.body.operation)).not.toContain(SECRET);
      expect(levelTwo.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );
      const refusalEvent = levelTwo.events.find(
        (event) => event.type === "integration.refused",
      );
      expect(refusalEvent?.data).toMatchObject({
        prepared: true,
        integrated: false,
        operationKind: "authorize-integration",
      });
      expect(refusalEvent?.data.operation).toMatchObject({
        id: refused.body.operation.id,
      });
      expect(JSON.stringify(refusalEvent?.data)).not.toContain(SECRET);

      const center = await request(
        levelTwoHandler,
        "GET",
        "/api/decisions-center?projectId=fixture",
      );
      expect(center.body.approvals).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "authorize-integration",
            status: "blocked",
            decision: "blocked",
            effectiveChoice: "blocked",
            reason: expect.stringContaining("insufficient autonomy"),
          }),
        ]),
      );

      const branchOverride = new IntegrationStore(fixture, {
        project: {
          policy: {
            autonomy: 4,
            autonomyByBranch: { dev: 2 },
            allowedModels: ["provider/model#low"],
          },
        },
      });
      const branchRefused = await request(
        handlerFor(branchOverride, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge on restricted branch",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(branchRefused.status).toBe(403);
      expect(branchRefused.body.decision).toBe("blocked");
      expect(branchRefused.body.integration).toBeUndefined();
      expect(branchRefused.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "autonomy",
      )).toMatchObject({ ok: false, details: { effective: 2, required: 3 } });
      expect(branchOverride.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const natureOverride = new IntegrationStore(fixture, {
        project: {
          policy: {
            autonomy: 4,
            autonomyByChangeNature: { integration: 2 },
            allowedModels: ["provider/model#low"],
          },
        },
      });
      const natureRefused = await request(
        handlerFor(natureOverride, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge with restricted change nature",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(natureRefused.status).toBe(403);
      expect(natureRefused.body.decision).toBe("blocked");
      expect(natureRefused.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "autonomy",
      )).toMatchObject({
        ok: false,
        details: { effective: 2, required: 3, changeNature: "integration" },
      });
      expect(natureOverride.integrations).toHaveLength(0);

      const genericOperation = await request(
        levelTwoHandler,
        "POST",
        "/api/operations",
        {
          kind: "authorize-integration",
          actor: { id: "operator-generic", surface: "web" },
          input: { runId: sourceRunId, reason: "generic integration attempt" },
          confirmation: { confirmed: true, by: "operator-generic" },
        },
      );
      expect(genericOperation.status).toBe(403);
      expect(genericOperation.body.decision).toBe("blocked");
      expect(genericOperation.body.integrated).toBe(false);
      expect(genericOperation.body.operation).toMatchObject({
        kind: "authorize-integration",
        decision: "blocked",
        actor: { id: "operator-generic", surface: "web" },
      });
      expect(levelTwo.integrations).toHaveLength(0);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("refuses integration when current integration validation evidence is missing, stale or conflicting", async () => {
    const fixture = createGitFixture();
    try {
      const missing = new IntegrationStore(fixture, {
        proofs: [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, reviewRunId, "review"),
        ],
        validations: [],
      });
      const missingHandler = handlerFor(missing, fixture);
      const missingResponse = await request(
        missingHandler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "integrate without validation",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(missingResponse.status).toBe(409);
      expect(missingResponse.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: false,
        decision: "blocked",
        requiredAction: "new-execution",
      });
      expect(missingResponse.body.reasons).toContain("missing-proof");
      expect(missingResponse.body.missingKinds).toContain("validation");
      expect(missingResponse.body.operation).toMatchObject({
        kind: "authorize-integration",
        decision: "blocked",
        effectiveChoice: "blocked",
        runId: sourceRunId,
      });
      expect(
        missingResponse.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "evidence",
        ),
      ).toMatchObject({
        ok: false,
        details: {
          allowed: false,
          missingKinds: ["validation"],
          requiredAction: "new-execution",
        },
      });
      expect(missingResponse.body.operation.result).toMatchObject({
        status: "blocked",
        integrated: false,
        prepared: false,
        requiredAction: "new-execution",
      });
      expect(validateOperationAudit(missingResponse.body.operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(missing.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );
      expect(
        missing.events.find((event) => event.type === "integration.refused")
          ?.data,
      ).toMatchObject({
        requiredAction: "new-execution",
        operation: { id: missingResponse.body.operation.id },
      });

      const stale = new IntegrationStore(fixture, {
        proofs: [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, reviewRunId, "review"),
          makeProof(fixture, validationRunId, "validation", {
            validity: "stale",
            staleReason: "base-advanced",
          }),
        ],
      });
      const staleResponse = await request(
        handlerFor(stale, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "integrate with stale validation",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(staleResponse.status).toBe(409);
      expect(staleResponse.body).toMatchObject({
        accepted: false,
        decision: "blocked",
        integrated: false,
        prepared: false,
        requiredAction: "new-execution",
      });
      expect(staleResponse.body.reasons).toEqual(["stale-proof"]);
      expect(
        staleResponse.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "evidence",
        ),
      ).toMatchObject({
        ok: false,
        reason: "stale-proof",
        details: { allowed: false, requiredAction: "new-execution" },
      });
      expect(stale.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const conflict = new IntegrationStore(fixture, {
        proofs: [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, reviewRunId, "review"),
        ],
        validations: [
          makeValidation(fixture, {
            validationRunId: reviewRunId,
            status: "conflict",
            verdict: "conflict",
            conflictFiles: ["implemented.txt"],
            composedTree: null,
          }),
        ],
      });
      const conflictResponse = await request(
        handlerFor(conflict, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "integrate conflicting validation",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(conflictResponse.status).toBe(409);
      expect(conflictResponse.body).toMatchObject({
        accepted: false,
        decision: "blocked",
        integrated: false,
        prepared: false,
        requiredAction: "rework",
      });
      expect(conflictResponse.body.reasons).toContain("validation-not-valid");
      expect(conflictResponse.body.validation).toMatchObject({
        status: "conflict",
        conflictFiles: ["implemented.txt"],
      });
      expect(conflictResponse.body.operation.result).toMatchObject({
        requiredAction: "rework",
        integrated: false,
      });
      expect(conflict.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const invalidActor = await request(
        handlerFor(missing, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "", surface: "api" },
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(invalidActor.status).toBe(400);
      expect(invalidActor.body.decision).toBe("blocked");
      expect(invalidActor.body.operation.policies.find(
        (entry: { name: string }) => entry.name === "actor",
      )).toMatchObject({ ok: false });
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("ratchet integration requires level 3 and current approved review evidence and records sanitized audit", async () => {
    const fixture = createGitFixture();
    const ratchetRun = {
      task: "ratchet" as const,
      ticketRef: "ratchet:cleanup-retry-waits",
    };
    const integrationBody = (reason: string) => ({
      actor: { id: "operator-ratchet", surface: "api" as const },
      reason,
      confirmation: { confirmed: true, by: "operator-ratchet" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
        rationale: "ratchet candidate looks good",
        reasoning: "private chain of thought",
      },
    });
    try {
      // Below level 3 the Ratchet integration only prepares and records the
      // impediment, preserving review/validation evidence and the remote.
      const levelTwo = new IntegrationStore(fixture, {
        project: {
          policy: { autonomy: 2, allowedModels: ["provider/model#low"] },
        },
        run: ratchetRun,
      });
      const refused = await request(
        handlerFor(levelTwo, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        integrationBody(`integrate ratchet with ${SECRET}`),
      );
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: true,
        decision: "blocked",
        branch: "dev",
        operationKind: "authorize-integration",
      });
      expect(refused.body.reasons.join("; ")).toContain("insufficient autonomy");
      expect(refused.body.operation).toMatchObject({
        kind: "authorize-integration",
        decision: "blocked",
        effectiveChoice: "blocked",
        runId: sourceRunId,
        result: {
          status: "blocked",
          integrated: false,
          prepared: true,
          requiredAutonomy: 3,
          effectiveAutonomy: 2,
          reviewRunId,
          validationRunId,
        },
      });
      expect(refused.body.operation.recommendation.reasoning).toBeUndefined();
      expect(validateOperationAudit(refused.body.operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(JSON.stringify(refused.body)).not.toContain(SECRET);
      expect(JSON.stringify(refused.body)).not.toContain(
        "private chain of thought",
      );
      expect(levelTwo.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );
      expect(
        levelTwo.events.find((event) => event.type === "integration.refused")
          ?.data,
      ).toMatchObject({
        prepared: true,
        integrated: false,
        operationKind: "authorize-integration",
        reviewRunId,
        validationRunId,
      });

      // Even at level 3, a write delivery cannot integrate without a current
      // approved independent review proof.
      const missingReview = new IntegrationStore(fixture, {
        run: ratchetRun,
        proofs: [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, validationRunId, "validation"),
        ],
      });
      const missingResponse = await request(
        handlerFor(missingReview, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        integrationBody(`integrate ratchet without review ${SECRET}`),
      );
      expect(missingResponse.status).toBe(409);
      expect(missingResponse.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: false,
        decision: "blocked",
        requiredAction: "new-execution",
      });
      expect(missingResponse.body.reasons).toContain("missing-proof");
      expect(missingResponse.body.missingKinds).toContain("review");
      expect(
        missingResponse.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "evidence",
        ),
      ).toMatchObject({ ok: false });
      expect(validateOperationAudit(missingResponse.body.operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(missingReview.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const findingsReview = new IntegrationStore(fixture, {
        run: ratchetRun,
        reviews: [
          makeReview(fixture, {
            status: "findings",
            verdict: "findings",
            findings: [
              {
                severity: "high",
                file: "implemented.txt",
                line: 1,
                description: "needs a bounded fix",
                evidence: "deterministic check output",
              },
            ],
          }),
        ],
      });
      const findingsResponse = await request(
        handlerFor(findingsReview, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        integrationBody(`integrate ratchet with findings ${SECRET}`),
      );
      expect(findingsResponse.status).toBe(409);
      expect(findingsResponse.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: false,
        decision: "blocked",
        requiredAction: "rework",
      });
      expect(findingsResponse.body.reasons).toContain("review-not-approved");
      expect(findingsReview.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      const staleReviewProof = new IntegrationStore(fixture, {
        run: ratchetRun,
        proofs: [
          makeProof(fixture, sourceRunId, "delivery"),
          makeProof(fixture, sourceRunId, "verification"),
          makeProof(fixture, reviewRunId, "review", {
            validity: "stale",
            staleReason: "base-advanced",
          }),
          makeProof(fixture, validationRunId, "validation"),
        ],
      });
      const staleReviewResponse = await request(
        handlerFor(staleReviewProof, fixture),
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        integrationBody(`integrate ratchet with stale review ${SECRET}`),
      );
      expect(staleReviewResponse.status).toBe(409);
      expect(staleReviewResponse.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: false,
        decision: "blocked",
        requiredAction: "rework",
      });
      expect(staleReviewResponse.body.reasons).toContain("stale-proof");
      expect(staleReviewProof.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );

      // At level 3 with current approved review and validation evidence the
      // Ratchet commit is merged into dev with sanitized operation audit.
      const accepted = new IntegrationStore(fixture, { run: ratchetRun });
      const acceptedHandler = handlerFor(accepted, fixture);
      const response = await request(
        acceptedHandler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        integrationBody(`merge ratchet PR into dev with ${SECRET}`),
      );
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body).toMatchObject({
        accepted: true,
        allowed: true,
        decision: "accepted",
        integrated: true,
        prepared: false,
        branch: "dev",
        state: "delivery-integrated",
        stateLabel: "Entrega integrada",
      });
      const operation = response.body.operation as OperationRecord;
      expect(operation).toMatchObject({
        kind: "authorize-integration",
        decision: "accepted",
        effectiveChoice: "authorize-integration",
        actor: { id: "operator-ratchet", surface: "api" },
        runId: sourceRunId,
        recommendation: { source: "model/decisions#v1", choice: "accepted" },
        result: {
          status: "accepted",
          integrated: true,
          branch: "dev",
          integratedCommit: response.body.integratedCommit,
          validationRunId,
          reviewRunId,
          reviewVerdict: "approved",
        },
      });
      expect(operation.recommendation?.reasoning).toBeUndefined();
      expect(validateOperationAudit(operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(JSON.stringify(operation)).not.toContain(SECRET);
      expect(JSON.stringify(operation)).not.toContain(
        "private chain of thought",
      );
      expect(accepted.integrations).toHaveLength(1);
      const devHead = headOf(fixture.remote, "refs/heads/dev");
      expect(devHead).toBe(response.body.integratedCommit);
      expect(
        isAncestor(fixture.remote, fixture.evaluatedCommit, devHead),
      ).toBe(true);
      expect(headOf(fixture.repo, "HEAD")).toBe(fixture.baseCommit);
      expect(git(fixture.repo, ["status", "--porcelain"])).toBe("");

      const grantedEvent = accepted.events.find(
        (event) => event.type === "integration.granted",
      );
      expect(grantedEvent?.data).toMatchObject({
        integrated: true,
        integratedCommit: devHead,
        branch: "dev",
        state: "delivery-integrated",
        review: {
          reviewRunId,
          status: "approved",
          verdict: "approved",
          evaluatedCommit: fixture.evaluatedCommit,
        },
        validation: { validationRunId },
      });
      expect(JSON.stringify(grantedEvent?.data)).not.toContain(SECRET);
      expect(JSON.stringify(grantedEvent?.data)).not.toContain(
        "private chain of thought",
      );
      expect(
        accepted.events.some(
          (event) =>
            event.type === "operation.recorded" && event.data.id === operation.id,
        ),
      ).toBe(true);
      expect(
        accepted.operations.some(
          (entry) =>
            entry.kind === "authorize-integration" &&
            entry.decision === "accepted" &&
            (entry.result as Record<string, unknown>).reviewRunId ===
              reviewRunId &&
            (entry.result as Record<string, unknown>).validationRunId ===
              validationRunId,
        ),
      ).toBe(true);

      const detail = await request(
        acceptedHandler,
        "GET",
        `/api/runs/${sourceRunId}`,
      );
      expect(detail.status).toBe(200);
      expect(detail.body.review.status).toBe("approved");
      expect(detail.body.acceptance).toMatchObject({
        state: "delivery-integrated",
        stateLabel: "Entrega integrada",
      });
      expect(detail.body.integrationRecord).toMatchObject({
        runId: sourceRunId,
        branch: "dev",
        integratedCommit: devHead,
        validationRunId,
      });
      expect(
        detail.body.events.some(
          (event: { type: string }) => event.type === "integration.recorded",
        ),
      ).toBe(true);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("always refuses dev to main promotion even at autonomy level 4 with confirmation", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture, {
        project: {
          policy: { autonomy: 4, allowedModels: ["provider/model#low"] },
        },
      });
      const handler = handlerFor(store, fixture);
      const promotion = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          branch: "main",
          actor: { id: "release-manager", surface: "api" },
          reason: "promote dev to main",
          confirmation: { confirmed: true, by: "release-manager" },
        },
      );
      expect(promotion.status).toBe(403);
      expect(promotion.body).toMatchObject({
        accepted: false,
        allowed: false,
        integrated: false,
        prepared: false,
        decision: "blocked",
        branch: "main",
        operationKind: "promote-dev-to-main",
      });
      expect(promotion.body.reasons.join("; ")).toContain(
        "dev-to-main promotion is never automated; it remains human",
      );
      expect(promotion.body.operation).toMatchObject({
        kind: "promote-dev-to-main",
        decision: "blocked",
        effectiveChoice: "blocked",
        actor: { id: "release-manager", surface: "api" },
        runId: sourceRunId,
      });
      expect(
        promotion.body.operation.policies.find(
          (entry: { name: string }) => entry.name === "prohibition",
        ),
      ).toMatchObject({
        ok: false,
        reason: "dev-to-main promotion is never automated; it remains human",
      });
      expect(promotion.body.operation.cleanup).toMatchObject({
        required: false,
        status: "not-required",
      });
      expect(validateOperationAudit(promotion.body.operation)).toEqual({
        ok: true,
        errors: [],
      });
      expect(store.integrations).toHaveLength(0);
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(
        fixture.baseCommit,
      );
      const promotionEvent = store.events.find(
        (event) =>
          event.type === "integration.refused" &&
          (event.data as Record<string, unknown>).operationKind ===
            "promote-dev-to-main",
      );
      expect(promotionEvent?.data).toMatchObject({
        operationKind: "promote-dev-to-main",
        integrated: false,
      });

      const alias = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/promotion`,
        {
          actor: { id: "release-manager", surface: "api" },
          reason: "promote dev to main via alias",
          confirmation: { confirmed: true, by: "release-manager" },
        },
      );
      expect(alias.status).toBe(403);
      expect(alias.body.operation.kind).toBe("promote-dev-to-main");
      expect(alias.body.integrated).toBe(false);

      // Promotion without confirmation or reason is still refused as blocked,
      // not left pending confirmation.
      const bare = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        { branch: "refs/heads/main" },
      );
      expect(bare.status).toBe(403);
      expect(bare.body.decision).toBe("blocked");
      expect(bare.body.reasons.join("; ")).toContain(
        "dev-to-main promotion is never automated; it remains human",
      );
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );

      const genericPromotion = await request(
        handler,
        "POST",
        "/api/operations/promote-dev-to-main",
        {
          actor: { id: "release-generic", surface: "api" },
          input: { runId: sourceRunId, reason: "promote via operations API" },
          confirmation: { confirmed: true, by: "release-generic" },
        },
      );
      expect(genericPromotion.status).toBe(403);
      expect(genericPromotion.body.operation.kind).toBe("promote-dev-to-main");
      expect(genericPromotion.body.decision).toBe("blocked");
      expect(genericPromotion.body.reasons.join("; ")).toContain(
        "dev-to-main promotion is never automated; it remains human",
      );
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );

      const projectPromotion = await request(
        handler,
        "POST",
        "/api/operations",
        {
          kind: "promote-dev-to-main",
          projectId: "fixture",
          actor: { id: "release-project", surface: "api" },
          input: { reason: "promote project dev to main" },
          confirmation: { confirmed: true, by: "release-project" },
        },
      );
      expect(projectPromotion.status).toBe(403);
      expect(projectPromotion.body).toMatchObject({
        accepted: false,
        integrated: false,
        operationKind: "promote-dev-to-main",
        decision: "blocked",
        branch: "main",
      });
      expect(projectPromotion.body.operation).toMatchObject({
        kind: "promote-dev-to-main",
        decision: "blocked",
        effectiveChoice: "blocked",
        projectId: "fixture",
      });
      expect(projectPromotion.body.reasons.join("; ")).toContain(
        "dev-to-main promotion is never automated; it remains human",
      );
      const projectPromotionRoute = await request(
        handler,
        "POST",
        "/api/projects/fixture/promotion",
        {
          actor: { id: "release-route", surface: "web" },
          reason: "promote project via route",
          confirmation: { confirmed: true, by: "release-route" },
        },
      );
      expect(projectPromotionRoute.status).toBe(403);
      expect(projectPromotionRoute.body.operation.kind).toBe(
        "promote-dev-to-main",
      );
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("repeats a successful integration idempotently without duplicating git side effects", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture);
      const handler = handlerFor(store, fixture);
      const body = {
        actor: { id: "operator", surface: "api" },
        reason: "merge validated candidate",
        confirmation: { confirmed: true, by: "operator" },
      };
      const first = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        body,
      );
      expect(first.status).toBe(200);
      const integratedHead = headOf(fixture.remote, "refs/heads/dev");
      expect(integratedHead).not.toBe(fixture.baseCommit);

      const second = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        body,
      );
      expect(second.status, JSON.stringify(second.body)).toBe(200);
      expect(second.body.deduplicated).toBe(true);
      expect(second.body.integrated).toBe(true);
      expect(second.body.integratedCommit).toBe(integratedHead);
      expect(second.body.operation.effectiveChoice).toBe(
        "deduplicate-integration",
      );
      expect(second.body.operation.result).toMatchObject({
        status: "deduplicated",
        deduplicated: true,
        integrated: true,
        integratedCommit: integratedHead,
      });
      expect(store.integrations).toHaveLength(1);
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(integratedHead);
      expect(second.body.acceptance.state).toBe("delivery-integrated");

      const conflictBranch = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        { ...body, branch: "release" },
      );
      expect(conflictBranch.status).toBe(409);
      expect(conflictBranch.body.reasons.join("; ")).toContain(
        "integration already recorded for another branch",
      );
      expect(headOf(fixture.remote, "refs/heads/dev")).toBe(integratedHead);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("executes accepted integration and refuses promotion through natural-language commands", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture);
      const handler = handlerFor(store, fixture);
      const response = await request(handler, "POST", "/api/commands", {
        projectId: "fixture",
        command: `Autorizar integração do run ${sourceRunId} em dev porque validação atual`,
        actor: { id: "alice", surface: "cli" },
        confirmation: { confirmed: true, by: "alice" },
      });
      expect(response.status, JSON.stringify(response.body)).toBe(200);
      expect(response.body.recognized).toBe(true);
      expect(response.body.proposal.kind).toBe("authorize-integration");
      expect(response.body.accepted).toBe(true);
      expect(response.body.integrated).toBe(true);
      expect(response.body.state).toBe("delivery-integrated");
      expect(response.body.operation).toMatchObject({
        kind: "authorize-integration",
        decision: "accepted",
        effectiveChoice: "authorize-integration",
        actor: { id: "alice", surface: "cli" },
      });
      expect(response.body.operation.input.command).toContain(
        "Autorizar integração",
      );
      expect(store.integrations).toHaveLength(1);
      expect(headOf(fixture.remote, "refs/heads/dev")).not.toBe(
        fixture.baseCommit,
      );

      const promotion = await request(handler, "POST", "/api/commands", {
        projectId: "fixture",
        command: "Promover dev para main porque release aprovada",
        actor: { id: "release", surface: "cli" },
        confirmation: { confirmed: true, by: "release" },
      });
      expect(promotion.status).toBe(403);
      expect(promotion.body.decision).toBe("blocked");
      expect(promotion.body.operation.kind).toBe("promote-dev-to-main");
      expect(headOf(fixture.remote, "refs/heads/main")).toBe(
        fixture.baseCommit,
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("inventories a failed integration workspace cleanup and reconciles it later", async () => {
    const fixture = createGitFixture();
    const workspaceRoot = mkdtempSync(
      join(os.tmpdir(), "sf-integration-test-cleanup-"),
    );
    try {
      const store = new IntegrationStore(fixture);
      const handler = createOrchestratorFetch(
        store as unknown as FactoryStore,
        { FACTORY_GITHUB_TOKEN: SECRET },
        {
          observeBase: async () => ({
            ref: baseRef,
            commit: fixture.baseCommit,
          }),
          executeIntegration: async (input) => {
            await input.onWorkspaceCreated?.(workspaceRoot);
            return {
              integratedCommit: fixture.evaluatedCommit,
              alreadyIntegrated: false,
              mergeCommit: fixture.evaluatedCommit,
              cleanup: {
                required: true,
                status: "failed",
                actions: ["remove isolated integration workspace failed"],
              },
              workspacePath: workspaceRoot,
            };
          },
        },
      );
      const response = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge with failing cleanup",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(response.status).toBe(200);
      expect(response.body.accepted).toBe(true);
      expect(response.body.cleanupPending).toBe(true);
      expect(response.body.cleanup.status).toBe("failed");
      expect(response.body.operation.cleanup).toMatchObject({
        required: true,
        status: "failed",
      });
      expect(existsSync(workspaceRoot)).toBe(true);
      const intent = store.integrationIntents.find(
        (entry) => entry.operationId === response.body.operation.id,
      );
      expect(intent).toMatchObject({
        status: "accepted",
        workspacePath: workspaceRoot,
        workspaceOwned: true,
        cleanup: { required: true, status: "failed" },
      });

      const reconciled = await request(
        handler,
        "GET",
        "/api/projects/fixture/proofs",
      );
      expect(reconciled.status).toBe(200);
      expect(existsSync(workspaceRoot)).toBe(false);
      expect(
        store.integrationIntents.find(
          (entry) => entry.operationId === response.body.operation.id,
        ),
      ).toMatchObject({
        workspaceOwned: false,
        cleanup: { status: "completed" },
      });
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("recovers an interrupted pending integration intent and workspace on reconciliation", async () => {
    const fixture = createGitFixture();
    const workspaceRoot = mkdtempSync(
      join(os.tmpdir(), "sf-integration-crash-"),
    );
    try {
      const store = new IntegrationStore(fixture);
      const operationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      await store.createRunIntegrationIntent({
        operationId,
        runId: sourceRunId,
        projectId: "fixture",
        branch: "dev",
        baseRef,
        baseCommit: fixture.baseCommit,
        evaluatedCommit: fixture.evaluatedCommit,
        actor: { id: "operator", surface: "api" },
      });
      await store.setRunIntegrationIntentWorkspace(operationId, workspaceRoot);
      const handler = handlerFor(store, fixture);
      const response = await request(
        handler,
        "GET",
        "/api/projects/fixture/proofs",
      );
      expect(response.status).toBe(200);
      expect(existsSync(workspaceRoot)).toBe(false);
      expect(
        store.integrationIntents.find(
          (entry) => entry.operationId === operationId,
        ),
      ).toMatchObject({
        status: "failed",
        workspaceOwned: false,
        cleanup: { status: "completed" },
      });
      expect(
        store.integrationIntents.find(
          (entry) => entry.operationId === operationId,
        )?.error,
      ).toContain("interrupted before durable integration record");
    } finally {
      rmSync(workspaceRoot, { recursive: true, force: true });
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("persists a blocked audit and failed intent when integration persistence fails after push", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture);
      store.failAcceptIntegration = true;
      const handler = handlerFor(store, fixture);
      const response = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge then db fails",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(response.status).toBe(500);
      expect(response.body.decision).toBe("blocked");
      expect(response.body.reasons.join("; ")).toContain(
        "integration persistence failed",
      );
      expect(response.body.remoteIntegrated).toBe(true);
      expect(response.body.intentPending).toBe(true);
      expect(store.integrations).toHaveLength(0);
      expect(store.integrationIntents).toHaveLength(1);
      expect(store.integrationIntents[0]).toMatchObject({
        status: "failed",
        cleanup: { status: "completed" },
      });
      expect(JSON.stringify(store.integrationIntents[0])).not.toContain(SECRET);
      expect(store.operations.some(
        (operation) =>
          operation.kind === "authorize-integration" &&
          operation.decision === "blocked",
      )).toBe(true);
      expect(headOf(fixture.remote, "refs/heads/dev")).not.toBe(
        fixture.baseCommit,
      );
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });

  test("surfaces base observation failures instead of swallowing them", async () => {
    const fixture = createGitFixture();
    try {
      const store = new IntegrationStore(fixture);
      store.throwObserveBase = true;
      const handler = handlerFor(store, fixture);
      const response = await request(
        handler,
        "POST",
        `/api/runs/${sourceRunId}/integration`,
        {
          actor: { id: "operator", surface: "api" },
          reason: "merge with base observation failure",
          confirmation: { confirmed: true, by: "operator" },
        },
      );
      expect(response.status).toBe(200);
      expect(response.body.accepted).toBe(true);
      expect(response.body.baseObservationPending).toBe(true);
      expect(response.body.baseObservationError).toContain("unavailable");
      expect(
        store.events.some(
          (event) => event.type === "project.base-observation-failed",
        ),
      ).toBe(true);
    } finally {
      rmSync(fixture.root, { recursive: true, force: true });
    }
  });
});
