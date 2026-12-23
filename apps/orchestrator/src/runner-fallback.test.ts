import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  FALLBACK_TAXONOMY_VERSION,
  classifyTicket,
  selectRunnerFallbackExecution,
  selectionDecisionEventData,
  type CapacityReservation,
  type RunnerOffer,
  type RunnerSelectionCandidate,
  type RunnerSnapshot,
  type SelectionDecision,
  type SelectExecutionInput,
  type TaskKind,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T18:00:00.000Z";

function makeProject(
  overrides: Partial<ProjectRecord> = {},
): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: ["alpha/model-one#low", "alpha/model-two#low"],
      allowedRunnerProfiles: ["standard"],
      maxAttempts: 3,
    },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "33333333-3333-4333-8333-333333333333",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-RUNNER-FALLBACK",
    prompt: "runner fallback prompt secret-runner-xyz",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.5 },
    modelTier: "economy",
    classification: classifyTicket({
      title: "TICKET-RUNNER-FALLBACK",
      body: "Ajuste simples de redação",
    }),
    assignedRunner: "runner-a",
    result: null,
    error: null,
    selection: {
      selectedRunnerId: "runner-a",
      selectedRunnerName: "Runner A",
      selectedProfile: "standard",
      selectedFitRank: 0,
      selectedHeadroom: 0.9,
      evaluations: [
        {
          runnerId: "runner-a",
          runnerName: "Runner A",
          profile: "standard",
          eligible: true,
          selected: true,
          reasons: [],
        },
      ],
      reasons: [],
      evaluatedAt: now,
    },
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    missionId: null,
    progressSeq: 0,
    fencingToken: 2,
    attempts: ["alpha/model-one#low"],
    createdAt: now,
    startedAt: now,
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

const snapshotNow = () => new Date().toISOString();

function runnerCandidate(
  id: string,
  overrides: {
    profile?: string;
    lastSeen?: string | null;
    freeDiskMb?: number;
    tasks?: string[];
  } = {},
): RunnerSelectionCandidate {
  const snapshot: RunnerSnapshot = {
    id,
    name: id,
    kind: "dedicated",
    host: `host-${id}`,
    workspaceRoot: `/srv/${id}`,
    totalDiskMb: 100_000,
    freeDiskMb: overrides.freeDiskMb ?? 60_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 1,
    load5: 1,
    load15: 1,
    activeRuns: 0,
    measuredAt: snapshotNow(),
  };
  return {
    id,
    name: id,
    kind: "dedicated",
    profile: overrides.profile ?? "standard",
    host: `host-${id}`,
    workspaceRoot: `/srv/${id}`,
    capabilities: {
      tasks: (overrides.tasks ?? ["explore"]) as TaskKind[],
    },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
    snapshot,
    lastSeen:
      overrides.lastSeen === undefined ? snapshotNow() : overrides.lastSeen,
    requiresReconciliation: false,
    activeReservations: [],
  };
}

function offer(input: {
  id: string;
  runId: string;
  runnerId: string;
  state: RunnerOffer["state"];
  fencingToken: number;
}): RunnerOffer {
  return {
    id: input.id,
    runId: input.runId,
    runnerId: input.runnerId,
    projectId: "fixture",
    task: "explore",
    state: input.state,
    leaseMs: 5000,
    offeredAt: now,
    expiresAt: "2026-12-18T18:05:00.000Z",
    confirmedAt: input.state === "confirmed" ? now : null,
    releasedAt: null,
    expiredAt: null,
    fencingToken: input.fencingToken,
  };
}

function capacityReservation(input: {
  id: string;
  runId: string;
  runnerId: string;
  state: CapacityReservation["state"];
  fencingToken: number;
}): CapacityReservation {
  return {
    id: input.id,
    runId: input.runId,
    runnerId: input.runnerId,
    projectId: "fixture",
    task: "explore",
    diskMb: 1,
    memoryMb: 1,
    cpuCores: 0.5,
    state: input.state,
    acquiredAt: now,
    expiresAt: "2026-12-18T18:05:00.000Z",
    version: 1,
    ttlMs: 300_000,
    expiredAt: null,
    releasedAt: null,
    fencingToken: input.fencingToken,
  };
}

class RunnerFallbackMemoryStore {
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  attempts = new Map<string, string[]>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
    createdAt?: string;
  }> = [];
  offers: RunnerOffer[] = [];
  capacityReservations: CapacityReservation[] = [];
  runners: RunnerSelectionCandidate[] = [];
  selectionUpdates: Array<{
    runId: string;
    selection: Record<string, unknown>;
    options?: unknown;
  }> = [];
  private keys = new Set<string>();

  seedProject(project: ProjectRecord): void {
    this.projects.set(project.id, structuredClone(project));
  }

  seedRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
    if (run.attempts) this.attempts.set(run.id, [...run.attempts]);
  }

  seedRunners(candidates: RunnerSelectionCandidate[]): void {
    this.runners = candidates.map((candidate) => structuredClone(candidate));
  }

  seedOffer(entry: RunnerOffer): void {
    this.offers.push(structuredClone(entry));
  }

  seedCapacity(entry: CapacityReservation): void {
    this.capacityReservations.push(structuredClone(entry));
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const project = this.projects.get(id);
    return project ? structuredClone(project) : null;
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    if (!run) return null;
    return {
      ...structuredClone(run),
      attempts: [...(this.attempts.get(id) ?? [])],
    };
  }

  async verifyFencingToken(
    runId: string,
    presentedToken: unknown,
    options: { operation: string; runnerId?: string },
  ) {
    const run = this.runs.get(runId);
    if (!run) return { ok: false as const, status: 404, error: "run not found" };
    if (presentedToken !== run.fencingToken) {
      await this.addEvent(runId, "fencing.rejected", {
        runId,
        operation: options.operation,
        runnerId: options.runnerId ?? null,
        presentedToken,
        reason: "stale-token",
        currentFencingToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      });
      return {
        ok: false as const,
        status: 409,
        error: "stale fencing token",
        reason: "stale-token",
        currentFencingToken: run.fencingToken,
        currentRunnerId: run.assignedRunner,
      };
    }
    return { ok: true as const, fencingToken: run.fencingToken };
  }

  async updateRunSelection(
    runId: string,
    selection: Record<string, unknown>,
    options?: unknown,
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.selection = structuredClone(selection);
    this.selectionUpdates.push({
      runId,
      selection: structuredClone(selection),
      options,
    });
    return this.getRun(runId);
  }

  async updateRunStatus(
    runId: string,
    status: RunRecord["status"],
    options: {
      error?: string;
      result?: Record<string, unknown>;
    } = {},
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (!run) return null;
    run.status = status;
    if (options.error !== undefined) run.error = options.error;
    if (options.result !== undefined)
      run.result = structuredClone(options.result);
    if (["failed", "blocked", "cancelled", "expired", "succeeded"].includes(status))
      run.finishedAt = now;
    return this.getRun(runId);
  }

  async reserveAttempt(
    id: string,
    runner: string,
    prior: string[],
    spec: string,
    _policy: Record<string, unknown>,
    _fencingToken: number,
    options: {
      selection?: Record<string, unknown>;
      selectionEvent?: {
        type: string;
        data: Record<string, unknown>;
        idempotencyKey?: string;
      };
    } = {},
  ): Promise<boolean> {
    const run = this.runs.get(id);
    if (!run || run.assignedRunner !== runner) return false;
    const current = this.attempts.get(id) ?? [];
    if (
      current.length !== prior.length ||
      current.some((entry, index) => entry !== prior[index])
    )
      return false;
    current.push(spec);
    this.attempts.set(id, current);
    if (options.selection) {
      run.selection = structuredClone(options.selection);
      this.selectionUpdates.push({
        runId: id,
        selection: structuredClone(options.selection),
        options: { runnerId: runner, fencingToken: _fencingToken },
      });
    }
    await this.addEvent(id, "model.attempt", {
      model: spec,
      attempt: current.length,
    });
    if (options.selectionEvent) {
      await this.addEvent(
        id,
        options.selectionEvent.type,
        options.selectionEvent.data,
        options.selectionEvent.idempotencyKey,
      );
    }
    return true;
  }

  async transferRunForRunnerSaturation(input: {
    runId: string;
    fromRunnerId: string;
    fencingToken: number;
    fallback: {
      cause: "runner-saturation";
      previous: Record<string, unknown>;
    };
    selection: SelectExecutionInput;
    heartbeatTtlMs?: number;
    offerTtlMs?: number;
    trigger?: string;
    selectionAttempt?: number;
  }) {
    const run = this.runs.get(input.runId);
    if (
      !run ||
      run.assignedRunner !== input.fromRunnerId ||
      run.fencingToken !== input.fencingToken ||
      !["assigned", "running"].includes(run.status)
    )
      return { status: "inactive" as const };
    const project = this.projects.get(run.projectId);
    if (!project) return { status: "inactive" as const };
    const selectionNow =
      input.selection.now instanceof Date
        ? input.selection.now
        : typeof input.selection.now === "string"
          ? new Date(input.selection.now)
          : new Date();
    const computed = selectRunnerFallbackExecution({
      run: {
        projectId: run.projectId,
        task: run.task,
        requirements: run.requirements,
      },
      candidates: this.runners,
      policy: project.policy,
      now: selectionNow,
      heartbeatTtlMs: input.heartbeatTtlMs,
      excludedRunnerId: input.fromRunnerId,
      selection: input.selection,
      fallback: input.fallback as never,
    });
    if (!computed.decision.choice) {
      return { status: "blocked" as const, decision: computed.decision };
    }
    const targetRunnerId = computed.decision.choice.runnerId!;
    const oldToken = run.fencingToken;
    const newToken = oldToken + 1;
    for (const entry of this.offers) {
      if (
        entry.runId === run.id &&
        (entry.state === "offered" || entry.state === "confirmed")
      ) {
        entry.state = "released";
        entry.releasedAt = now;
      }
    }
    for (const reservation of this.capacityReservations) {
      if (
        reservation.runId === run.id &&
        (reservation.state === "pending" || reservation.state === "active")
      ) {
        reservation.state = "released";
        reservation.releasedAt = now;
      }
    }
    const newOffer = offer({
      id: "offer-runner-b",
      runId: run.id,
      runnerId: targetRunnerId,
      state: "offered",
      fencingToken: newToken,
    });
    const newCapacity = capacityReservation({
      id: "capacity-runner-b",
      runId: run.id,
      runnerId: targetRunnerId,
      state: "pending",
      fencingToken: newToken,
    });
    this.offers.push(newOffer);
    this.capacityReservations.push(newCapacity);
    const selection = {
      ...(run.selection ?? {}),
      selectedRunnerId: computed.runnerSelection.selectedRunnerId,
      selectedRunnerName: computed.runnerSelection.selectedRunnerName,
      selectedProfile: computed.runnerSelection.selectedProfile,
      selectedFitRank: computed.runnerSelection.selectedFitRank,
      selectedHeadroom: computed.runnerSelection.selectedHeadroom,
      evaluations: computed.runnerSelection.evaluations,
      reasons: computed.runnerSelection.reasons,
      estimate: computed.result.estimate,
      capacityRejected: computed.result.capacityRejected,
      evaluatedAt: selectionNow.toISOString(),
      decision: structuredClone(computed.decision),
      pendingFallback: {
        cause: input.fallback.cause,
        previous: structuredClone(input.fallback.previous),
      },
    };
    run.assignedRunner = targetRunnerId;
    run.status = "assigned";
    run.fencingToken = newToken;
    run.startedAt = null;
    run.finishedAt = null;
    run.error = null;
    run.selection = structuredClone(selection);
    await this.addEvent(run.id, "offer.created", {
      offerId: newOffer.id,
      runId: run.id,
      runnerId: targetRunnerId,
      fencingToken: newToken,
    });
    await this.addEvent(run.id, "capacity.reserved", {
      reservationId: newCapacity.id,
      runId: run.id,
      runnerId: targetRunnerId,
      state: "pending",
      fencingToken: newToken,
    });
    await this.addEvent(run.id, "run.assigned", {
      runnerId: targetRunnerId,
      fencingToken: newToken,
    });
    const attemptCount = input.selectionAttempt ?? 0;
    await this.addEvent(
      run.id,
      "selection.decided",
      selectionDecisionEventData(run, computed.decision, attemptCount),
      `selection:${run.id}:${input.fromRunnerId}:${attemptCount}:${computed.decision.choice?.spec ?? "none"}`,
    );
    return {
      status: "transferred" as const,
      run: await this.getRun(run.id),
      decision: computed.decision,
      selection,
      offer: newOffer,
      capacityReservation: newCapacity,
      fromFencingToken: oldToken,
      toFencingToken: newToken,
    };
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (idempotencyKey) {
      if (this.keys.has(idempotencyKey)) return;
      this.keys.add(idempotencyKey);
    }
    this.events.push({
      runId,
      type,
      data: structuredClone(data),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      createdAt: now,
    });
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .map((event) => ({ ...event, createdAt: event.createdAt ?? now }));
  }

  async listQuotas() {
    return [];
  }

  async listApplicableBudgets() {
    return [];
  }

  async listSharedResourceReservations() {
    return [];
  }

  async reconcileSharedResources() {
    return { expired: 0, blockedRuns: [], released: 0, reconciledRuns: [] };
  }

  async listArtifacts() {
    return [];
  }

  async listCapacityReservations() {
    return this.capacityReservations.map((entry) => structuredClone(entry));
  }

  async listOffers() {
    return this.offers.map((entry) => structuredClone(entry));
  }

  async getRunReconciliation() {
    return null;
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

  async getSlice() {
    return null;
  }

  async getMission() {
    return null;
  }

  async listProofs() {
    return [];
  }

  async getRunPublication() {
    return null;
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
  return { status: response.status, body: await response.json() };
}

describe("orchestrator runner-saturation fallback", () => {
  test("passes the active Run to another eligible Runner with a pending confirmed Offer, preserving model, effort, Task and policy", async () => {
    const store = new RunnerFallbackMemoryStore();
    store.seedProject(makeProject());
    const run = makeRun();
    store.seedRun(run);
    store.seedRunners([
      runnerCandidate("runner-a"),
      runnerCandidate("runner-b"),
      runnerCandidate("runner-c"),
      runnerCandidate("runner-stale", { lastSeen: new Date(Date.now() - 600_000).toISOString() }),
      runnerCandidate("runner-tight", { freeDiskMb: 100 }),
    ]);
    store.seedOffer(
      offer({
        id: "offer-runner-a",
        runId: run.id,
        runnerId: "runner-a",
        state: "confirmed",
        fencingToken: 2,
      }),
    );
    store.seedCapacity(
      capacityReservation({
        id: "capacity-runner-a",
        runId: run.id,
        runnerId: "runner-a",
        state: "active",
        fencingToken: 2,
      }),
    );
    await store.addEvent(run.id, "model.failed", {
      model: "alpha/model-one#low",
      reason: "unavailable",
      fallbackCause: "runner-saturation",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      fallbackEvidence: [
        { source: "environment", code: "capacity-denied", state: "pressure" },
      ],
      agentText: "private reasoning secret-runner-xyz",
    });
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const transferred = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-a",
        fencingToken: 2,
        available: ["alpha/model-one", "alpha/model-two"],
        attempted: ["alpha/model-one#low"],
      },
    );
    expect(transferred.status).toBe(200);
    expect(transferred.body.transferred).toBe(true);
    expect(transferred.body.toRunnerId).toBe("runner-b");
    expect(transferred.body.candidate).toBeUndefined();
    expect(transferred.body.offer).toMatchObject({
      runnerId: "runner-b",
      state: "offered",
      fencingToken: 3,
    });
    expect(transferred.body.capacityReservation).toMatchObject({
      runnerId: "runner-b",
      state: "pending",
      fencingToken: 3,
    });
    const selection = transferred.body.selection as SelectionDecision;
    expect(selection.choice).toMatchObject({
      runnerId: "runner-b",
      harness: "opencode",
      provider: "alpha",
      model: "model-one",
      effort: "low",
      spec: "alpha/model-one#low",
    });
    expect(selection.fallback).toMatchObject({
      cause: "runner-saturation",
      taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
      allowedDimensions: ["runner"],
      changedDimensions: ["runner"],
      outcome: "selected",
      blockedReason: null,
    });
    expect(selection.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
    expect(selection.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "heartbeat stale",
    );
    expect(selection.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "insufficient disk",
    );
    const current = await store.getRun(run.id);
    expect(current?.assignedRunner).toBe("runner-b");
    expect(current?.status).toBe("assigned");
    expect(current?.fencingToken).toBe(3);
    expect(current?.task).toBe("explore");
    expect(store.attempts.get(run.id)).toEqual(["alpha/model-one#low"]);
    expect(
      store.offers.find((entry) => entry.id === "offer-runner-a")?.state,
    ).toBe("released");
    expect(
      store.capacityReservations.find(
        (entry) => entry.id === "capacity-runner-a",
      )?.state,
    ).toBe("released");
    const decided = store.events.filter(
      (event) => event.type === "selection.decided",
    );
    expect(decided.at(-1)?.data).toMatchObject({
      outcome: "selected",
      fallback: {
        cause: "runner-saturation",
        outcome: "selected",
        changedDimensions: ["runner"],
      },
      choice: { runnerId: "runner-b", spec: "alpha/model-one#low" },
    });
    expect(JSON.stringify(decided.at(-1)?.data)).not.toContain(
      "secret-runner-xyz",
    );
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(0);
  });

  test("blocks cleanly without a new attempt or Offer when no other Runner is eligible", async () => {
    const store = new RunnerFallbackMemoryStore();
    store.seedProject(makeProject());
    const run = makeRun();
    store.seedRun(run);
    store.seedRunners([
      runnerCandidate("runner-a"),
      runnerCandidate("runner-stale", {
        lastSeen: new Date(Date.now() - 600_000).toISOString(),
      }),
      runnerCandidate("runner-tight", { freeDiskMb: 100 }),
      runnerCandidate("runner-wrong-profile", { profile: "custom" }),
    ]);
    store.seedOffer(
      offer({
        id: "offer-runner-a",
        runId: run.id,
        runnerId: "runner-a",
        state: "confirmed",
        fencingToken: 2,
      }),
    );
    store.seedCapacity(
      capacityReservation({
        id: "capacity-runner-a",
        runId: run.id,
        runnerId: "runner-a",
        state: "active",
        fencingToken: 2,
      }),
    );
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const failed = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/events`,
      {
        runnerId: "runner-a",
        fencingToken: 2,
        type: "model.failed",
        data: {
          model: "alpha/model-one#low",
          reason: "unavailable",
          fallbackCause: "runner-saturation",
          taxonomyVersion: FALLBACK_TAXONOMY_VERSION,
          fallbackEvidence: [
            { source: "environment", code: "capacity-denied", state: "pressure" },
          ],
          agentText: "private reasoning secret-runner-xyz",
        },
      },
    );
    expect(failed.status).toBe(201);
    const blocked = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-a",
        fencingToken: 2,
        available: ["alpha/model-one", "alpha/model-two"],
        attempted: ["alpha/model-one#low"],
      },
    );
    expect(blocked.status).toBe(200);
    expect(blocked.body.blocked).toBe(true);
    expect(blocked.body.reason).toBe("fallback-blocked");
    expect(blocked.body.error).toContain("runner-saturation");
    expect(blocked.body.selection.choice).toBeNull();
    expect(blocked.body.selection.fallback).toMatchObject({
      cause: "runner-saturation",
      outcome: "blocked",
      blockedReason: "no-eligible-alternative",
    });
    const reasons = (blocked.body.selection.reasons as string[]).join(" ");
    expect(reasons).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
    expect(reasons).toContain("heartbeat stale");
    expect(reasons).toContain("insufficient disk");
    expect(reasons).toContain("runner profile not allowed by policy");
    const current = await store.getRun(run.id);
    expect(current?.status).toBe("blocked");
    expect(current?.result?.reason).toBe("fallback-blocked");
    expect(
      (current?.result?.fallback as Record<string, unknown>).cause,
    ).toBe("runner-saturation");
    expect(current?.error).toContain("runner-saturation");
    expect(store.attempts.get(run.id)).toEqual(["alpha/model-one#low"]);
    expect(
      store.offers.filter((entry) => entry.runnerId !== "runner-a"),
    ).toHaveLength(0);
    expect(
      store.events.filter((event) => event.type === "model.attempt"),
    ).toHaveLength(0);
    expect(
      store.events.some(
        (event) =>
          event.type === "fallback.blocked" &&
          event.data.cause === "runner-saturation" &&
          event.data.reason === "fallback-blocked",
      ),
    ).toBe(true);
    expect(
      store.events.some(
        (event) =>
          event.type === "selection.decided" &&
          event.data.outcome === "rejected" &&
          (
            event.data.fallback as
              | Record<string, unknown>
              | undefined
          )?.cause === "runner-saturation" &&
          (
            event.data.fallback as
              | Record<string, unknown>
              | undefined
          )?.outcome === "blocked",
      ),
    ).toBe(true);
    expect(JSON.stringify(store.events)).not.toContain("secret-runner-xyz");
  });

  test("the receiving Runner confirms and permits the same model and effort under the runner-saturation fallback audit", async () => {
    const store = new RunnerFallbackMemoryStore();
    store.seedProject(makeProject());
    const previous = {
      runnerId: "runner-a",
      harness: "opencode",
      provider: "alpha",
      model: "model-one",
      effort: "low" as const,
      spec: "alpha/model-one#low",
    };
    const run = makeRun({
      assignedRunner: "runner-b",
      fencingToken: 3,
      status: "running",
      selection: {
        selectedRunnerId: "runner-b",
        selectedRunnerName: "runner-b",
        selectedProfile: "standard",
        selectedFitRank: 0,
        selectedHeadroom: 0.8,
        evaluations: [
          {
            runnerId: "runner-a",
            runnerName: "runner-a",
            profile: "standard",
            eligible: false,
            selected: false,
            reasons: [
              "fallback cause runner-saturation must change one of runner (previous runner-a)",
            ],
          },
          {
            runnerId: "runner-b",
            runnerName: "runner-b",
            profile: "standard",
            eligible: true,
            selected: true,
            reasons: [],
          },
        ],
        reasons: [],
        evaluatedAt: now,
        pendingFallback: { cause: "runner-saturation", previous },
      },
    });
    store.seedRun(run);
    const handler = createOrchestratorFetch(
      store as unknown as FactoryStore,
      {},
    );
    const permitted = await request(
      handler,
      "POST",
      `/api/runs/${run.id}/permit`,
      {
        runnerId: "runner-b",
        fencingToken: 3,
        available: ["alpha/model-one", "alpha/model-two"],
        attempted: ["alpha/model-one#low"],
      },
    );
    expect(permitted.status).toBe(200);
    expect(permitted.body.candidate).toEqual({
      harness: "opencode",
      provider: "alpha",
      model: "model-one",
      effort: "low",
    });
    const selection = permitted.body.selection as SelectionDecision;
    expect(selection.choice).toMatchObject({
      runnerId: "runner-b",
      provider: "alpha",
      model: "model-one",
      effort: "low",
      spec: "alpha/model-one#low",
    });
    expect(selection.fallback).toMatchObject({
      cause: "runner-saturation",
      outcome: "selected",
      changedDimensions: ["runner"],
      previous: { runnerId: "runner-a", spec: "alpha/model-one#low" },
      blockedReason: null,
    });
    expect(selection.rejected.map((entry) => entry.reason).join(" ")).toContain(
      "fallback cause runner-saturation must change one of runner",
    );
    expect(store.attempts.get(run.id)).toEqual([
      "alpha/model-one#low",
      "alpha/model-one#low",
    ]);
    const stored = await store.getRun(run.id);
    expect(stored?.task).toBe("explore");
    expect(stored?.selection?.pendingFallback).toBeUndefined();
    expect(
      (stored?.selection?.decision as SelectionDecision).fallback,
    ).toMatchObject({
      cause: "runner-saturation",
      outcome: "selected",
      changedDimensions: ["runner"],
    });
    const decided = store.events.filter(
      (event) => event.type === "selection.decided",
    );
    expect(decided.at(-1)?.data).toMatchObject({
      outcome: "selected",
      fallback: {
        cause: "runner-saturation",
        outcome: "selected",
        changedDimensions: ["runner"],
      },
      choice: {
        runnerId: "runner-b",
        provider: "alpha",
        model: "model-one",
        effort: "low",
      },
    });
    expect(JSON.stringify(decided.at(-1)?.data)).not.toContain(
      "secret-runner-xyz",
    );
  });
});
