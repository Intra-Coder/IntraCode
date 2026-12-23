import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  RUN_CONTEXT_KIND,
  deriveRunContextCleanup,
  deriveRunContextDelivery,
  isGitCommitSha,
  runContextChecksum,
  verifyRunContext,
  type RunContextAttemptInput,
  type RunContextInput,
  type RunContextPreviousRunInput,
  type RunLineageKind,
  type RunStatus,
} from "@software-factory/core";
import {
  createGitHubHttpAdapter,
  parseBlockedComment,
} from "@software-factory/github";
import {
  StoreError,
  type ArtifactRecord,
  type BlockedCommentPublicationRecord,
  type FactoryStore,
  type HumanResponseAcceptance,
  type HumanResponseTriggerInput,
  type ProjectRecord,
  type RunContextArtifactRecord,
  type RunContextLifecycle,
  type RunRecord,
  type TriggerRecord,
} from "@software-factory/store";
import { publishBlockedComment } from "./blocked";
import { ensureRunContext, packageTerminalContext } from "./context";

type Handler = (request: Request) => Promise<Response>;

interface FakeEvent {
  id: string;
  runId: string;
  type: string;
  data: Record<string, unknown>;
  idempotencyKey?: string;
  createdAt: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deriveBase(run: RunRecord): {
  ref: string;
  commit: string | null;
} {
  const result = isRecord(run.result) ? run.result : {};
  return {
    ref:
      typeof result.baseRef === "string" && result.baseRef.length > 0
        ? result.baseRef
        : "refs/remotes/origin/dev",
    commit: isGitCommitSha(result.baseCommit) ? result.baseCommit : null,
  };
}

class LineageStore {
  private readonly runs = new Map<string, RunRecord>();
  private readonly artifacts = new Map<string, RunContextArtifactRecord[]>();
  private readonly events = new Map<string, FakeEvent[]>();
  private readonly triggers = new Map<string, TriggerRecord>();
  private readonly blockedPublications = new Map<
    string,
    BlockedCommentPublicationRecord
  >();
  private readonly eventKeys = new Set<string>();
  failBlockedSaveStatus: string | null = null;
  failEventTypeOnce: string | null = null;
  pendingReconcileBlocked: string[] = [];
  failNextRenewalLost = false;

  addRun(run: RunRecord): void {
    this.runs.set(run.id, structuredClone(run));
    if (!this.artifacts.has(run.id)) this.artifacts.set(run.id, []);
    if (!this.events.has(run.id)) this.events.set(run.id, []);
  }

  addVerifiedArtifact(
    runId: string,
    kind: string,
    path: string,
    content: string,
  ): RunContextArtifactRecord {
    const record: RunContextArtifactRecord = {
      id: crypto.randomUUID(),
      runId,
      kind,
      path,
      checksum: runContextChecksum(content),
      metadata: {},
      createdAt: new Date().toISOString(),
      content,
    };
    const list = this.artifacts.get(runId) ?? [];
    list.push(record);
    this.artifacts.set(runId, list);
    return record;
  }

  removeContextArtifact(runId: string): void {
    const list = this.artifacts.get(runId) ?? [];
    const index = list.findIndex(
      (artifact) => artifact.kind === RUN_CONTEXT_KIND,
    );
    if (index >= 0) list.splice(index, 1);
  }

  corruptContextArtifact(runId: string): void {
    const artifact = (this.artifacts.get(runId) ?? []).find(
      (entry) => entry.kind === RUN_CONTEXT_KIND,
    );
    if (!artifact?.content) throw new Error("missing run-context artifact");
    artifact.content = artifact.content + " ";
  }

  mutateContext(
    runId: string,
    mutate: (context: Record<string, any>) => void,
    options: { updateEvents?: boolean } = {},
  ): RunContextArtifactRecord {
    const artifact = this.artifacts
      .get(runId)
      ?.find((entry) => entry.kind === RUN_CONTEXT_KIND);
    if (!artifact?.content) throw new Error("missing run-context artifact");
    const parsed = JSON.parse(artifact.content) as Record<string, any>;
    mutate(parsed);
    const content = JSON.stringify(parsed);
    artifact.content = content;
    artifact.checksum = runContextChecksum(content);
    if (options.updateEvents) {
      for (const event of this.events.get(runId) ?? []) {
        if (
          event.type === "context.packaged" ||
          event.type === "context.finalized"
        ) {
          event.data.checksum = artifact.checksum;
        }
      }
    }
    return artifact;
  }

  private verifiedArtifacts(runId: string) {
    return (this.artifacts.get(runId) ?? [])
      .filter(
        (artifact) =>
          artifact.kind !== RUN_CONTEXT_KIND &&
          typeof artifact.content === "string" &&
          artifact.checksum === runContextChecksum(artifact.content),
      )
      .map((artifact) => ({
        kind: artifact.kind,
        path: artifact.path,
        checksum: artifact.checksum!,
      }))
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path));
  }

  private previousRunSummary(
    run: RunRecord,
  ): RunContextPreviousRunInput | null {
    if (!run.previousRunId) return null;
    const previousRun = this.runs.get(run.previousRunId);
    if (!previousRun) {
      throw new StoreError(
        "previous-context-unavailable",
        "previous run context unavailable",
      );
    }
    const artifact = (this.artifacts.get(previousRun.id) ?? []).find(
      (entry) => entry.kind === RUN_CONTEXT_KIND && entry.content !== null,
    );
    if (!artifact?.content || !artifact.checksum) {
      throw new StoreError(
        "previous-context-unavailable",
        "previous run context unavailable",
      );
    }
    const verification = verifyRunContext(artifact.content, artifact.checksum);
    if (
      !verification.ok ||
      verification.value.run.id !== previousRun.id ||
      verification.value.project.id !== previousRun.projectId
    ) {
      throw new StoreError(
        "previous-context-unavailable",
        "previous run context unavailable",
      );
    }
    const result = isRecord(previousRun.result) ? previousRun.result : {};
    return {
      runId: previousRun.id,
      lineageKind:
        run.lineageKind === "human-response" ? "human-response" : "retry",
      status: previousRun.status,
      contextVersion: verification.value.version,
      contextChecksum: artifact.checksum,
      baseCommit: isGitCommitSha(result.baseCommit)
        ? result.baseCommit
        : null,
      deliveryState: deriveRunContextDelivery(
        previousRun,
        this.verifiedArtifacts(previousRun.id),
      ).state,
      cleanupState: deriveRunContextCleanup(previousRun).state,
      artifactChecksums: this.verifiedArtifacts(previousRun.id).map(
        (artifact) => ({ kind: artifact.kind, checksum: artifact.checksum }),
      ),
    };
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    if (id !== "fixture") return null;
    return {
      id: "fixture",
      name: "Fixture",
      repoPath: "/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: {
        autonomy: 2,
        allowedModels: ["provider/model#low"],
      },
      github: {},
      baseSnapshot: null,
      createdAt: "2026-12-17T00:00:00.000Z",
    };
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(limit = 50): Promise<RunRecord[]> {
    return [...this.runs.values()]
      .slice(-limit)
      .reverse()
      .map((run) => structuredClone(run));
  }

  async reconcileSharedResources() {
    const blockedRuns = this.pendingReconcileBlocked;
    this.pendingReconcileBlocked = [];
    for (const runId of blockedRuns) {
      const run = this.runs.get(runId);
      if (!run || !["assigned", "running"].includes(run.status)) continue;
      run.status = "blocked";
      run.error = "shared resource reservation lost: reservation-expired";
      run.result = { reason: "reservation-expired", reconciled: true };
      run.finishedAt = run.finishedAt ?? new Date().toISOString();
      await this.addEvent(runId, "run.blocked", {
        error: run.error,
        result: run.result,
      });
    }
    return { expired: 0, blockedRuns, released: 0, reconciledRuns: [] };
  }

  async listSharedResourceReservations(
    options: { blockedRunIds?: string[] } = {},
  ) {
    const summary = await this.reconcileSharedResources();
    options.blockedRunIds?.push(...summary.blockedRuns);
    return [];
  }

  async renewRunProgress(runId?: string) {
    if (this.failNextRenewalLost) {
      this.failNextRenewalLost = false;
      const run = runId ? this.runs.get(runId) : undefined;
      if (run) {
        run.status = "blocked";
        run.error = "shared resource reservation lost: reservation-expired";
        run.result = { reason: "reservation-expired", reconciled: true };
        run.finishedAt = run.finishedAt ?? new Date().toISOString();
        await this.addEvent(run.id, "run.blocked", {
          error: run.error,
          result: run.result,
        });
      }
      return {
        status: "lost" as const,
        reason: "reservation-expired" as const,
        keys: [],
        renewed: [] as [],
      };
    }
    return {
      status: "no-resources" as const,
      renewed: [],
      progressSeq: 0,
    };
  }

  async listArtifacts(runId: string): Promise<ArtifactRecord[]> {
    return (this.artifacts.get(runId) ?? []).map(
      ({ content: _content, ...artifact }) => structuredClone(artifact),
    );
  }

  async getEvents(runId: string): Promise<FakeEvent[]> {
    return [...(this.events.get(runId) ?? [])].reverse().map((event) =>
      structuredClone(event),
    );
  }

  async expireOffers() {
    return [];
  }

  async listCapacityReservations() {
    return [];
  }

  async listOffers() {
    return [];
  }

  async getConsumptionObservation() {
    return null;
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (this.failEventTypeOnce === type) {
      this.failEventTypeOnce = null;
      throw new Error("simulated event persistence failure");
    }
    if (runId === null) return;
    if (idempotencyKey) {
      if (this.eventKeys.has(idempotencyKey)) return;
      this.eventKeys.add(idempotencyKey);
    }
    const list = this.events.get(runId) ?? [];
    list.push({
      id: crypto.randomUUID(),
      runId,
      type,
      data: structuredClone(data),
      ...(idempotencyKey ? { idempotencyKey } : {}),
      createdAt: new Date().toISOString(),
    });
    this.events.set(runId, list);
  }

  async addRunnerEvent(
    runId: string,
    runnerId: string,
    type: string,
    data: Record<string, unknown>,
  ): Promise<boolean> {
    const run = this.runs.get(runId);
    if (
      !run ||
      run.assignedRunner !== runnerId ||
      (run.status !== "assigned" && run.status !== "running")
    )
      return false;
    await this.addEvent(runId, type, data);
    return true;
  }

  // Execution events confirm progress; lineage fixtures hold no reservations.
  async confirmExecutionEventProgress(
    runId: string,
    _runnerId?: string,
    event?: {
      type: string;
      data: Record<string, unknown>;
      idempotencyKey?: string;
    },
  ) {
    const run = this.runs.get(runId);
    if (!run || (run.status !== "assigned" && run.status !== "running"))
      return { status: "inactive" as const, renewed: [] as [] };
    if (event)
      await this.addEvent(
        runId,
        event.type,
        event.data,
        event.idempotencyKey,
      );
    run.progressSeq = (run.progressSeq ?? 0) + 1;
    return {
      status: "no-resources" as const,
      renewed: [] as [],
      progressSeq: run.progressSeq,
    };
  }

  async getRunContextArtifact(
    runId: string,
  ): Promise<RunContextArtifactRecord | null> {
    const artifact = [...(this.artifacts.get(runId) ?? [])]
      .reverse()
      .find((entry) => entry.kind === RUN_CONTEXT_KIND);
    return artifact ? structuredClone(artifact) : null;
  }

  async getRunContextLifecycle(runId: string): Promise<RunContextLifecycle> {
    let packagedChecksum: string | null = null;
    let finalizedChecksum: string | null = null;
    let previousChecksum: string | null = null;
    for (const event of this.events.get(runId) ?? []) {
      if (
        event.type === "context.packaged" &&
        typeof event.data.checksum === "string"
      )
        packagedChecksum = event.data.checksum;
      if (
        event.type === "context.finalized" &&
        typeof event.data.checksum === "string"
      ) {
        finalizedChecksum = event.data.checksum;
        previousChecksum =
          typeof event.data.previousChecksum === "string"
            ? event.data.previousChecksum
            : null;
      }
    }
    return {
      packagedChecksum,
      finalizedChecksum,
      previousChecksum,
      finalized: finalizedChecksum !== null,
    };
  }

  async getRunContextFacts(runId: string): Promise<RunContextInput> {
    const run = this.runs.get(runId);
    if (!run) throw new StoreError("run-not-found", "run not found");
    const verified = this.verifiedArtifacts(runId);
    const attempts: RunContextAttemptInput[] = [];
    return {
      run: {
        id: run.id,
        task: run.task,
        ticketRef: run.ticketRef,
        prompt: run.prompt,
        createdAt: run.createdAt,
      },
      project: {
        id: run.projectId,
        name: "Fixture",
        baseBranch: "dev",
        policy: {
          autonomy: 0,
          allowedModels: ["provider/model#low"],
          maxAttempts: 2,
        },
      },
      base: deriveBase(run),
      requirements: {
        diskMb: run.requirements.diskMb,
        memoryMb: run.requirements.memoryMb,
        cpuCores: run.requirements.cpuCores,
        sharedResources: run.requirements.sharedResources ?? [],
      },
      attempts,
      artifacts: verified,
      delivery: deriveRunContextDelivery(run, verified),
      cleanup: deriveRunContextCleanup(run),
      previousRun: this.previousRunSummary(run),
    };
  }

  async persistRunContext(
    runId: string,
    input: {
      content: string;
      checksum: string;
      version: number;
      maxBytes?: number;
      packagedStatus?: string;
    },
  ): Promise<{ record: RunContextArtifactRecord; created: boolean }> {
    const existing = (this.artifacts.get(runId) ?? []).find(
      (artifact) => artifact.kind === RUN_CONTEXT_KIND,
    );
    if (existing) {
      if (
        existing.content === input.content &&
        existing.checksum === input.checksum
      ) {
        return { record: structuredClone(existing), created: false };
      }
      throw new StoreError("context-conflict", "already persisted");
    }
    if (!this.runs.has(runId))
      throw new StoreError("run-not-found", "run not found");
    const record: RunContextArtifactRecord = {
      id: crypto.randomUUID(),
      runId,
      kind: RUN_CONTEXT_KIND,
      path: "run-context.json",
      checksum: input.checksum,
      metadata: {
        version: input.version,
        checksum: input.checksum,
        ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
        ...(input.packagedStatus !== undefined
          ? { packagedStatus: input.packagedStatus }
          : {}),
      },
      createdAt: new Date().toISOString(),
      content: input.content,
    };
    const list = this.artifacts.get(runId) ?? [];
    list.push(record);
    this.artifacts.set(runId, list);
    await this.addEvent(runId, "context.packaged", {
      version: input.version,
      checksum: input.checksum,
      artifactId: record.id,
      bytes: new TextEncoder().encode(input.content).length,
    });
    return { record: structuredClone(record), created: true };
  }

  async finalizeRunContext(
    runId: string,
    input: {
      content: string;
      checksum: string;
      version: number;
      previousChecksum: string;
    },
  ): Promise<{ record: RunContextArtifactRecord; updated: boolean }> {
    const artifact = (this.artifacts.get(runId) ?? []).find(
      (entry) => entry.kind === RUN_CONTEXT_KIND,
    );
    if (!artifact)
      throw new StoreError("context-missing", "run context missing");
    if (artifact.checksum !== input.previousChecksum)
      throw new StoreError("context-conflict", "changed");
    if (
      (this.events.get(runId) ?? []).some(
        (event) => event.type === "context.finalized",
      )
    )
      throw new StoreError(
        "context-already-finalized",
        "already finalized",
      );
    artifact.content = input.content;
    artifact.checksum = input.checksum;
    artifact.metadata = {
      version: input.version,
      checksum: input.checksum,
      finalized: true,
    };
    await this.addEvent(runId, "context.finalized", {
      version: input.version,
      checksum: input.checksum,
      previousChecksum: input.previousChecksum,
      artifactId: artifact.id,
      bytes: new TextEncoder().encode(input.content).length,
    });
    return { record: structuredClone(artifact), updated: true };
  }

  async updateRunStatus(
    runId: string,
    status: RunStatus,
    options: {
      result?: Record<string, unknown>;
      error?: string;
      runnerId?: string;
    } = {},
  ): Promise<RunRecord | null> {
    const run = this.runs.get(runId);
    if (
      !run ||
      !["assigned", "running"].includes(run.status) ||
      (options.runnerId !== undefined && run.assignedRunner !== options.runnerId)
    )
      return null;
    run.status = status;
    if (options.result !== undefined) run.result = structuredClone(options.result);
    if (options.error !== undefined) run.error = options.error;
    if (["blocked", "failed", "expired", "cancelled", "succeeded"].includes(status))
      run.finishedAt = run.finishedAt ?? new Date().toISOString();
    const updated = structuredClone(run);
    await this.addEvent(runId, `run.${status}`, {
      runnerId: options.runnerId,
      error: options.error,
      result: options.result,
    });
    return updated;
  }

  async completeTerminalRun(
    runId: string,
    input: {
      status: RunStatus;
      runnerId: string;
      result?: Record<string, unknown>;
      error?: string;
      context: {
        mode: "persist" | "finalize";
        content: string;
        checksum: string;
        version: number;
        previousChecksum?: string;
        maxBytes?: number;
      };
    },
  ): Promise<RunRecord | null> {
    const updated = await this.updateRunStatus(runId, input.status, {
      result: input.result,
      error: input.error,
      runnerId: input.runnerId,
    });
    if (!updated) return null;
    if (input.context.mode === "finalize") {
      await this.finalizeRunContext(runId, {
        content: input.context.content,
        checksum: input.context.checksum,
        version: input.context.version,
        previousChecksum: input.context.previousChecksum ?? "",
      });
    } else {
      await this.persistRunContext(runId, {
        content: input.context.content,
        checksum: input.context.checksum,
        version: input.context.version,
      });
    }
    return structuredClone(this.runs.get(runId)!);
  }

  async acceptHumanResponse(
    input: HumanResponseTriggerInput,
  ): Promise<HumanResponseAcceptance | null> {
    const previous = this.runs.get(input.previousRunId);
    if (
      !previous ||
      previous.projectId !== input.projectId ||
      previous.status !== "blocked"
    )
      return null;
    const expectedPrompt = `${previous.prompt}\n\nHuman response:\n${input.response}`;
    const active = [...this.runs.values()].find(
      (candidate) =>
        candidate.previousRunId === input.previousRunId &&
        candidate.lineageKind === "human-response" &&
        ["queued", "assigned", "running"].includes(candidate.status),
    );
    if (active && active.prompt !== expectedPrompt)
      throw new StoreError(
        "lineage-conflict",
        "an active successor already carries a different human response",
      );
    const existing = [...this.triggers.values()].find(
      (trigger) => trigger.identity === input.identity,
    );
    if (existing) {
      await this.addEvent(existing.runId, "trigger.deduplicated", {
        triggerId: existing.id,
        runId: existing.runId,
        identity: input.identity,
        previousRunId: input.previousRunId,
      });
      return {
        status: "deduplicated",
        triggerId: existing.id,
        runId: existing.runId,
        run: existing.runId
          ? structuredClone(this.runs.get(existing.runId) ?? null)
          : null,
      };
    }
    const trigger: TriggerRecord = {
      id: crypto.randomUUID(),
      projectId: input.projectId,
      repository: input.repository ?? previous.issueRepository,
      issueNumber: input.issueNumber ?? previous.issueNumber,
      issueId: input.issueId ?? previous.issueId,
      issueAuthor: input.issueAuthor ?? previous.issueAuthor,
      eventType: "response",
      labelOrCommand: "human-response",
      task: previous.task,
      author: input.author,
      identity: input.identity,
      stateDigest: input.stateDigest,
      status: "accepted",
      runId: null,
      createdAt: new Date().toISOString(),
    };
    const run: RunRecord = {
      ...structuredClone(previous),
      id: crypto.randomUUID(),
      prompt: `${previous.prompt}\n\nHuman response:\n${input.response}`,
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      triggerId: trigger.id,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: "human-response",
    };
    trigger.runId = run.id;
    this.triggers.set(trigger.id, trigger);
    this.addRun(run);
    await this.addEvent(run.id, "trigger.accepted", {
      triggerId: trigger.id,
      runId: run.id,
      previousRunId: previous.id,
      lineageKind: "human-response",
      identity: input.identity,
    });
    await this.addEvent(run.id, "run.created", {
      task: previous.task,
      ticketRef: previous.ticketRef,
      triggerId: trigger.id,
      previousRunId: previous.id,
      lineageKind: "human-response",
    });
    await this.addEvent(run.id, "run.responded", {
      previousRunId: previous.id,
      kind: "human-response",
    });
    return {
      status: "accepted",
      triggerId: trigger.id,
      runId: run.id,
      run: structuredClone(run),
    };
  }

  async listTriggers(
    options: { projectId?: string; limit?: number } = {},
  ): Promise<TriggerRecord[]> {
    return [...this.triggers.values()]
      .filter(
        (trigger) =>
          !options.projectId || trigger.projectId === options.projectId,
      )
      .slice(0, options.limit ?? 100)
      .map((trigger) => structuredClone(trigger));
  }

  async getTrigger(id: string): Promise<TriggerRecord | null> {
    const trigger = this.triggers.get(id);
    return trigger ? structuredClone(trigger) : null;
  }

  async getBlockedCommentPublication(
    runId: string,
  ): Promise<BlockedCommentPublicationRecord | null> {
    const publication = this.blockedPublications.get(runId);
    return publication ? structuredClone(publication) : null;
  }

  async saveBlockedCommentPublication(input: {
    runId: string;
    projectId: string;
    repository: string;
    issueNumber: number;
    status: string;
    commentId?: string | null;
    error?: string | null;
  }): Promise<void> {
    if (this.failBlockedSaveStatus === input.status) {
      this.failBlockedSaveStatus = null;
      throw new Error("simulated blocked publication bookkeeping failure");
    }
    this.blockedPublications.set(input.runId, {
      runId: input.runId,
      projectId: input.projectId,
      repository: input.repository,
      issueNumber: input.issueNumber,
      status: input.status,
      commentId: input.commentId ?? null,
      error: input.error ?? null,
      updatedAt: new Date().toISOString(),
    });
  }

  async listEvents(
    options: { runId?: string; types?: string[]; limit?: number } = {},
  ): Promise<FakeEvent[]> {
    const all: FakeEvent[] = [];
    for (const [runId, events] of this.events.entries()) {
      if (options.runId && options.runId !== runId) continue;
      for (const event of events) all.push(structuredClone(event));
    }
    return all
      .filter(
        (event) =>
          !options.types?.length || options.types.includes(event.type),
      )
      .slice(0, options.limit ?? 100);
  }

  async recordTriggerIgnored(_input: unknown): Promise<void> {}

  async requeueBlockedRun(
    runId: string,
    options: { kind?: RunLineageKind; response?: string } = {},
  ): Promise<RunRecord | null> {
    const previous = this.runs.get(runId);
    if (!previous || previous.status !== "blocked") return null;
    const kind: RunLineageKind =
      options.kind === "human-response" ? "human-response" : "retry";
    const response =
      kind === "human-response" && options.response
        ? options.response
        : null;
    const prompt =
      response === null
        ? previous.prompt
        : `${previous.prompt}\n\nHuman response:\n${response}`;
    const existing = [...this.runs.values()].find(
      (candidate) =>
        candidate.previousRunId === runId &&
        candidate.lineageKind === kind &&
        ["queued", "assigned", "running"].includes(candidate.status),
    );
    if (existing) {
      if (existing.prompt !== prompt)
        throw new StoreError(
          "lineage-conflict",
          "an active successor already carries a different human response",
        );
      return structuredClone(existing);
    }
    const run: RunRecord = {
      ...structuredClone(previous),
      id: crypto.randomUUID(),
      prompt,
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      createdAt: new Date().toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: kind,
    };
    this.addRun(run);
    await this.addEvent(
      run.id,
      kind === "human-response" ? "run.responded" : "run.retry",
      { previousRunId: previous.id, kind },
    );
    return structuredClone(run);
  }

  snapshot(runId: string) {
    return {
      run: structuredClone(this.runs.get(runId)),
      artifacts: structuredClone(this.artifacts.get(runId)),
      events: structuredClone(this.events.get(runId)),
    };
  }
}

function asStore(store: LineageStore): FactoryStore {
  return store as unknown as FactoryStore;
}

function makeRun(id: string, overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id,
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-24",
    prompt: "Investigar o fluxo de entrega.",
    status: "blocked",
    priority: 50,
    requirements: {
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 0.1,
      sharedResources: ["port:5432"],
    },
    modelTier: "economy",
    progressSeq: 0,
    assignedRunner: null,
    result: { reason: "capacity" },
    error: "no capacity",
    selection: null,
    fencingToken: 0,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    startedAt: null,
    finishedAt: "2026-12-17T00:00:05.000Z",
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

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
  return { status: response.status, body: await response.json() };
}

async function setupBlockedRun(store: LineageStore): Promise<string> {
  const run = makeRun(crypto.randomUUID());
  store.addRun(run);
  store.addVerifiedArtifact(
    run.id,
    "report",
    "deliverable.md",
    "persisted report\n",
  );
  await packageTerminalContext(asStore(store), run.id);
  return run.id;
}

describe("orchestrator retry and human-response lineage API", () => {
  test("retry creates a successor with verifiable lineage and preserves the blocked run", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const blockedBefore = store.snapshot(blockedId);
    const blockedContextBefore = await request(
      handler,
      "GET",
      `/api/runs/${blockedId}/context`,
    );
    expect(blockedContextBefore.body.available).toBe(true);

    const created = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/requeue`,
      {},
    );
    expect(created.status).toBe(200);
    expect(created.body.id).not.toBe(blockedId);
    expect(created.body.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(created.body.status).toBe("queued");
    expect(created.body.previousRunId).toBe(blockedId);
    expect(created.body.lineageKind).toBe("retry");
    expect(created.body.prompt).toBe(blockedBefore.run!.prompt);
    expect(created.body.projectId).toBe("fixture");
    expect(created.body.ticketRef).toBe("TICKET-24");
    expect(created.body.requirements).toEqual(blockedBefore.run!.requirements);
    expect(created.body.assignedRunner).toBeNull();
    expect(created.body.result).toBeNull();
    expect(created.body.error).toBeNull();
    expect(created.body.startedAt).toBeNull();
    expect(created.body.finishedAt).toBeNull();

    const successorDetail = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(successorDetail.status).toBe(200);
    expect(successorDetail.body.run.previousRunId).toBe(blockedId);
    expect(successorDetail.body.run.lineageKind).toBe("retry");
    const retryEvent = successorDetail.body.events.find(
      (event: FakeEvent) => event.type === "run.retry",
    );
    expect(retryEvent?.data).toEqual({ previousRunId: blockedId, kind: "retry" });

    const list = await request(handler, "GET", "/api/runs");
    expect(list.status).toBe(200);
    const listed = list.body.find((run: RunRecord) => run.id === created.body.id);
    expect(listed.previousRunId).toBe(blockedId);
    expect(listed.lineageKind).toBe("retry");

    await ensureRunContext(asStore(store), created.body.id);
    const successorContext = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}/context`,
    );
    expect(successorContext.status).toBe(200);
    expect(successorContext.body.available).toBe(true);
    expect(successorContext.body.context.previousRun).toEqual({
      runId: blockedId,
      lineageKind: "retry",
      status: "blocked",
      contextVersion: 1,
      contextChecksum: blockedContextBefore.body.checksum,
      baseCommit: null,
      deliveryState: "blocked",
      cleanupState: "unknown",
      artifactChecksums: [
        {
          kind: "report",
          checksum: blockedBefore.artifacts!.find(
            (artifact) => artifact.kind === "report",
          )!.checksum,
        },
      ],
    });
    const serializedSuccessor = JSON.stringify(
      successorContext.body.context,
    );
    expect(serializedSuccessor).not.toContain("transcript");
    expect(serializedSuccessor).not.toContain("session");
    expect(serializedSuccessor).not.toContain("messages");
    expect(
      Object.keys(successorContext.body.context.previousRun).sort(),
    ).toEqual(
      [
        "runId",
        "lineageKind",
        "status",
        "contextVersion",
        "contextChecksum",
        "baseCommit",
        "deliveryState",
        "cleanupState",
        "artifactChecksums",
      ].sort(),
    );

    expect(store.snapshot(blockedId)).toEqual(blockedBefore);
    const blockedContextAfter = await request(
      handler,
      "GET",
      `/api/runs/${blockedId}/context`,
    );
    expect(blockedContextAfter.body.checksum).toBe(
      blockedContextBefore.body.checksum,
    );
    expect(blockedContextAfter.body.content).toBe(
      blockedContextBefore.body.content,
    );
  });

  test("human response creates a successor appending the response without leaking it into audit events or the blocked run", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const blockedBefore = store.snapshot(blockedId);
    const responseText = "Continue com a verificação do relatório.";

    const created = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      {
        reason: "continue verification",
        content: { summary: responseText },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.id).not.toBe(blockedId);
    expect(created.body.previousRunId).toBe(blockedId);
    expect(created.body.lineageKind).toBe("human-response");
    expect(created.body.status).toBe("queued");
    expect(created.body.prompt).toContain(
      `${blockedBefore.run!.prompt}\n\nHuman response:\n`,
    );
    expect(created.body.prompt).toContain(responseText);
    expect(created.body.prompt).toContain("continue verification");

    const successorDetail = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    const respondedEvent = successorDetail.body.events.find(
      (event: FakeEvent) => event.type === "run.responded",
    );
    expect(respondedEvent?.data).toEqual({
      previousRunId: blockedId,
      kind: "human-response",
    });
    expect(JSON.stringify(respondedEvent?.data)).not.toContain(responseText);

    await ensureRunContext(asStore(store), created.body.id);
    const successorContext = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}/context`,
    );
    expect(successorContext.body.available).toBe(true);
    expect(successorContext.body.context.run.prompt).toContain(responseText);
    expect(successorContext.body.context.previousRun.lineageKind).toBe(
      "human-response",
    );
    expect(successorContext.body.context.previousRun.runId).toBe(blockedId);

    expect(store.snapshot(blockedId)).toEqual(blockedBefore);
  });

  test("rejects lineage operations when the previous context is missing, corrupt, tampered or unknown version", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const modes = [
      { name: "missing", reason: "missing" },
      { name: "corrupt", reason: "corrupt" },
      { name: "tampered", reason: "divergent" },
      { name: "unsupported-version", reason: "unsupported-version" },
    ] as const;

    for (const mode of modes) {
      const store = new LineageStore();
      const blockedId = await setupBlockedRun(store);
      if (mode.name === "missing") {
        store.removeContextArtifact(blockedId);
      } else if (mode.name === "corrupt") {
        store.corruptContextArtifact(blockedId);
      } else if (mode.name === "tampered") {
        store.mutateContext(
          blockedId,
          (context) => {
            context.base.commit = "f".repeat(40);
          },
          { updateEvents: true },
        );
      } else {
        const artifact = store.mutateContext(
          blockedId,
          (context) => {
            context.version = 2;
          },
          { updateEvents: true },
        );
        expect(artifact).toBeDefined();
      }
      const handler = createOrchestratorFetch(asStore(store), {});
      const before = store.snapshot(blockedId);
      const runsBefore = await request(handler, "GET", "/api/runs");
      const contextBefore = await request(
        handler,
        "GET",
        `/api/runs/${blockedId}/context`,
      );
      expect(contextBefore.body.available).toBeFalse();

      for (const [pathname, body] of [
        [`/api/runs/${blockedId}/requeue`, {}],
        [
          `/api/runs/${blockedId}/respond`,
          { reason: "continue", content: { summary: "continue" } },
        ],
      ] as const) {
        const failed = await request(handler, "POST", pathname, body);
        expect(failed.status).toBe(409);
        expect(failed.body.error).toBe("previous run context unavailable");
        expect(failed.body.reason).toBe(mode.reason);
      }
      const runsAfter = await request(handler, "GET", "/api/runs");
      expect(runsAfter.body.length).toBe(runsBefore.body.length);
      expect(store.snapshot(blockedId)).toEqual(before);
      const contextAfter = await request(
        handler,
        "GET",
        `/api/runs/${blockedId}/context`,
      );
      expect(contextAfter.body.available).toBeFalse();
      expect(contextAfter.body.reason).toBe(mode.reason);
    }
  });

  test("responds through a new Trigger and Run, preserving the blocked run and deduplicating repeated responses", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = crypto.randomUUID();
    const blocked = makeRun(blockedId, {
      issueRepository: "acme/app",
      issueNumber: 7,
      issueId: "I_7",
      issueAuthor: "alice",
    });
    store.addRun(blocked);
    store.addVerifiedArtifact(
      blockedId,
      "report",
      "deliverable.md",
      "persisted report\n",
    );
    await packageTerminalContext(asStore(store), blockedId);
    const handler = createOrchestratorFetch(asStore(store), {});
    const blockedBefore = store.snapshot(blockedId);

    const responsePayload = {
      reason: "continuar a verificação",
      content: { summary: "Continue a verificação." },
    };
    const created = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      responsePayload,
    );
    expect(created.status).toBe(201);
    expect(created.body.id).not.toBe(blockedId);
    expect(created.body.previousRunId).toBe(blockedId);
    expect(created.body.lineageKind).toBe("human-response");
    expect(created.body.triggerId).toBeTruthy();
    expect(created.body.prompt).toContain("Continue a verificação.");
    expect(created.body.prompt).toContain("continuar a verificação");

    const triggers = await request(handler, "GET", "/api/triggers");
    expect(triggers.status).toBe(200);
    expect(triggers.body).toHaveLength(1);
    expect(triggers.body[0]).toMatchObject({
      id: created.body.triggerId,
      projectId: "fixture",
      repository: "acme/app",
      issueNumber: 7,
      issueId: "I_7",
      issueAuthor: "alice",
      eventType: "response",
      labelOrCommand: "human-response",
      task: "explore",
      author: "human",
      status: "accepted",
      runId: created.body.id,
    });

    const successorDetail = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(
      successorDetail.body.events.some(
        (event: FakeEvent) =>
          event.type === "run.responded" &&
          event.data.previousRunId === blockedId,
      ),
    ).toBe(true);
    expect(
      successorDetail.body.events.some(
        (event: FakeEvent) =>
          event.type === "trigger.accepted" &&
          event.data.previousRunId === blockedId &&
          event.data.lineageKind === "human-response",
      ),
    ).toBe(true);
    expect(store.snapshot(blockedId)).toEqual(blockedBefore);

    const repeated = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      responsePayload,
    );
    expect(repeated.status).toBe(200);
    expect(repeated.body.id).toBe(created.body.id);
    const runs = await request(handler, "GET", "/api/runs");
    expect(runs.body).toHaveLength(2);
    const triggersAfter = await request(handler, "GET", "/api/triggers");
    expect(triggersAfter.body).toHaveLength(1);
    expect(store.snapshot(blockedId)).toEqual(blockedBefore);
    const successorAfter = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(
      successorAfter.body.events.some(
        (event: FakeEvent) => event.type === "trigger.deduplicated",
      ),
    ).toBe(true);

    const different = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      {
        reason: "outra verificação",
        content: { summary: "Outra resposta." },
      },
    );
    expect(different.status).toBe(409);
    expect(different.body.error).toBe(
      "another human response is still pending for this run",
    );
    expect((await request(handler, "GET", "/api/runs")).body).toHaveLength(2);
    expect((await request(handler, "GET", "/api/triggers")).body).toHaveLength(
      1,
    );
    expect(store.snapshot(blockedId)).toEqual(blockedBefore);
  });

  test("redacts secrets from responses, events and artifacts", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const token = "fixture-secret-token";
    const blockedId = crypto.randomUUID();
    store.addRun(makeRun(blockedId));
    store.addVerifiedArtifact(
      blockedId,
      "report",
      "deliverable.md",
      "persisted report\n",
    );
    await packageTerminalContext(asStore(store), blockedId);
    const handler = createOrchestratorFetch(asStore(store), {
      FACTORY_GITHUB_TOKEN: token,
    });

    const created = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      {
        reason: `use ${token} carefully`,
        content: { summary: `Use ${token} com cuidado.` },
      },
    );
    expect(created.status).toBe(201);
    expect(created.body.prompt).toContain("[redacted]");
    expect(created.body.prompt).not.toContain(token);
    await ensureRunContext(asStore(store), created.body.id);
    const successorContext = await request(
      handler,
      "GET",
      `/api/runs/${created.body.id}/context`,
    );
    expect(successorContext.body.available).toBe(true);
    expect(successorContext.body.content).not.toContain(token);
    for (const pathname of [
      `/api/runs/${blockedId}`,
      `/api/runs/${created.body.id}`,
      `/api/triggers`,
      `/api/events?limit=500`,
    ]) {
      const payload = await request(handler, "GET", pathname);
      expect(JSON.stringify(payload.body)).not.toContain(token);
    }

    const running = makeRun(crypto.randomUUID(), {
      status: "running",
      assignedRunner: "runner-1",
      result: null,
      error: null,
      finishedAt: null,
      startedAt: "2026-12-17T00:00:02.000Z",
    });
    store.addRun(running);
    const eventResponse = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/events`,
      {
        runnerId: "runner-1",
        type: "model.failed",
        data: { model: "provider/model#low", reason: `secret ${token}` },
      },
    );
    expect(eventResponse.status).toBe(201);
    const eventDetail = await request(
      handler,
      "GET",
      `/api/runs/${running.id}`,
    );
    expect(JSON.stringify(eventDetail.body.events)).not.toContain(token);

    const artifactContent = `report with ${token}`;
    const artifactResponse = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/artifacts`,
      {
        kind: "report",
        path: "deliverable.md",
        content: artifactContent,
        checksum: runContextChecksum(artifactContent),
        runnerId: "runner-1",
      },
    );
    expect(artifactResponse.status).toBe(400);
    expect(JSON.stringify(artifactResponse.body)).not.toContain(token);
  });

  test("concurrent retry and human-response requests create one active successor per lineage kind", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const runsBefore = (await request(handler, "GET", "/api/runs")).body.length;

    const [retryA, retryB] = await Promise.all([
      request(handler, "POST", `/api/runs/${blockedId}/requeue`, {}),
      request(handler, "POST", `/api/runs/${blockedId}/requeue`, {}),
    ]);
    expect(retryA.status).toBe(200);
    expect(retryB.status).toBe(200);
    expect(retryA.body.id).toBe(retryB.body.id);
    expect((await request(handler, "GET", "/api/runs")).body.length).toBe(
      runsBefore + 1,
    );
    const retryDetail = await request(
      handler,
      "GET",
      `/api/runs/${retryA.body.id}`,
    );
    expect(
      retryDetail.body.events.filter(
        (event: FakeEvent) => event.type === "run.retry",
      ),
    ).toHaveLength(1);

    const [respondA, respondB] = await Promise.all([
      request(handler, "POST", `/api/runs/${blockedId}/respond`, {
        reason: "concurrent response",
        content: { summary: "concurrent response" },
      }),
      request(handler, "POST", `/api/runs/${blockedId}/respond`, {
        reason: "concurrent response",
        content: { summary: "concurrent response" },
      }),
    ]);
    expect([respondA.status, respondB.status].sort()).toEqual([200, 201]);
    expect(respondA.body.id).toBe(respondB.body.id);
    expect((await request(handler, "GET", "/api/runs")).body.length).toBe(
      runsBefore + 2,
    );

    // A different response while the first is still pending is refused
    // instead of being silently dropped behind the existing successor.
    const conflicting = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      {
        reason: "second response",
        content: { summary: "second" },
      },
    );
    expect(conflicting.status).toBe(409);
    expect(conflicting.body.error).toBe(
      "another human response is still pending for this run",
    );
    expect(conflicting.body.id).toBeUndefined();
    expect((await request(handler, "GET", "/api/runs")).body.length).toBe(
      runsBefore + 2,
    );
    const respondDetail = await request(
      handler,
      "GET",
      `/api/runs/${respondA.body.id}`,
    );
    expect(respondDetail.body.run.prompt).toContain("concurrent response");
    expect(respondDetail.body.run.prompt).not.toContain("second response");
    expect(
      respondDetail.body.events.filter(
        (event: FakeEvent) => event.type === "run.responded",
      ),
    ).toHaveLength(1);
  });

  test("a finished successor does not close the lineage of the blocked run", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const finish = async (id: string, status: "failed" | "blocked") => {
      const run = (await store.getRun(id))!;
      store.addRun({ ...run, status, finishedAt: new Date().toISOString() });
    };

    const firstRetry = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/requeue`,
      {},
    );
    expect(firstRetry.status).toBe(200);
    await finish(firstRetry.body.id, "failed");
    const secondRetry = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/requeue`,
      {},
    );
    expect(secondRetry.status).toBe(200);
    expect(secondRetry.body.id).not.toBe(firstRetry.body.id);
    expect(secondRetry.body.previousRunId).toBe(blockedId);
    expect(secondRetry.body.status).toBe("queued");

    const firstResponse = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      { response: "first" },
    );
    expect(firstResponse.status).toBe(201);
    await finish(firstResponse.body.id, "failed");
    const secondResponse = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      { response: "second" },
    );
    expect(secondResponse.status).toBe(201);
    expect(secondResponse.body.id).not.toBe(firstResponse.body.id);
    expect(secondResponse.body.prompt).toContain("Human response:\nsecond");
    expect((await store.getRun(blockedId))!.status).toBe("blocked");
  });

  test("refuses secret-like run input before creating a run", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const runsBefore = (await request(handler, "GET", "/api/runs")).body.length;
    const prompt = "O campo token: refreshAccessToken() não é renovado";

    const created = await request(handler, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "TICKET-1",
      prompt,
    });
    expect(created.status).toBe(400);
    expect(created.body.reason).toBe("forbidden-content");
    expect(created.body.details).toEqual(["forbidden content at $.prompt"]);
    expect(JSON.stringify(created.body)).not.toContain("refreshAccessToken");

    const responded = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/respond`,
      { response: "Authorization: Bearer abcdefghijklmnop1234" },
    );
    expect(responded.status).toBe(400);
    expect(responded.body.reason).toBe("forbidden-content");
    expect(JSON.stringify(responded.body)).not.toContain("abcdefghijklmnop");
    expect((await request(handler, "GET", "/api/runs")).body.length).toBe(
      runsBefore,
    );
  });

  test("rejects forged orchestrator lifecycle and artifact event types and runner events outside an active assignment", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const before = store.snapshot(blockedId);
    for (const forged of [
      "context.packaged",
      "context.finalized",
      "context.packaging_failed",
      "run.succeeded",
      "artifact.recorded",
    ]) {
      const response = await request(
        handler,
        "POST",
        `/api/runs/${blockedId}/events`,
        { type: forged, data: { checksum: "f".repeat(64) } },
      );
      expect(response.status).toBe(400);
      expect(store.snapshot(blockedId)).toEqual(before);
    }
    const badData = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      { type: "model.failed", data: "not-an-object" },
    );
    expect(badData.status).toBe(400);
    const failure = {
      type: "model.failed",
      data: { model: "provider/model#low", reason: "timeout" },
    };
    const anonymous = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      failure,
    );
    expect(anonymous.status).toBe(400);
    expect(anonymous.body.error).toBe("runnerId is required");
    // A late event on a terminal run would change its finalized context.
    const late = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      { ...failure, runnerId: "runner-1" },
    );
    expect(late.status).toBe(409);
    expect(store.snapshot(blockedId)).toEqual(before);

    const running = makeRun(crypto.randomUUID(), {
      status: "running",
      result: null,
      error: null,
      finishedAt: null,
      startedAt: "2026-12-17T00:00:02.000Z",
      assignedRunner: "runner-1",
    });
    store.addRun(running);
    const runningBefore = store.snapshot(running.id);
    const intruder = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/events`,
      { ...failure, runnerId: "runner-2" },
    );
    expect(intruder.status).toBe(409);
    expect(store.snapshot(running.id)).toEqual(runningBefore);
    const runnerEvent = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/events`,
      { ...failure, runnerId: "runner-1" },
    );
    expect(runnerEvent.status).toBe(201);
    const after = store.snapshot(running.id);
    expect(after.events?.length).toBe((runningBefore.events?.length ?? 0) + 1);
    expect(after.events?.at(-1)?.type).toBe("model.failed");
  });

  test("accepts idempotent cleanup events after the terminal transition without changing the finalized context", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const contextBefore = await request(
      handler,
      "GET",
      `/api/runs/${blockedId}/context`,
    );
    expect(contextBefore.body.available).toBeTrue();
    const before = store.snapshot(blockedId);
    const cleanup = {
      type: "cleanup.completed",
      idempotencyKey: `cleanup:${blockedId}:signature`,
      runnerId: "runner-1",
      data: { outcome: "completed", reasons: [] },
    };
    const { runnerId: _runnerId, ...anonymousCleanup } = cleanup;
    const anonymous = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      anonymousCleanup,
    );
    expect(anonymous.status).toBe(400);
    expect(store.snapshot(blockedId).events?.length).toBe(
      before.events?.length,
    );
    // Periodic sweeps report cleanup after the Run is terminal.
    const first = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      cleanup,
    );
    expect(first.status).toBe(201);
    const retried = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      cleanup,
    );
    expect(retried.status).toBe(201);
    const after = store.snapshot(blockedId);
    expect(after.events?.length).toBe((before.events?.length ?? 0) + 1);
    expect(after.events?.at(-1)?.type).toBe("cleanup.completed");
    const blankKey = await request(
      handler,
      "POST",
      `/api/runs/${blockedId}/events`,
      { ...cleanup, idempotencyKey: " " },
    );
    expect(blankKey.status).toBe(400);
    const contextAfter = await request(
      handler,
      "GET",
      `/api/runs/${blockedId}/context`,
    );
    expect(contextAfter.body).toEqual(contextBefore.body);
  });

  test("rejects lineage operations on non-blocked runs and empty human responses", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const running = makeRun(crypto.randomUUID(), {
      status: "running",
      result: null,
      error: null,
      finishedAt: null,
      startedAt: "2026-12-17T00:00:02.000Z",
      assignedRunner: "runner-1",
    });
    store.addRun(running);
    const blockedId = await setupBlockedRun(store);
    const handler = createOrchestratorFetch(asStore(store), {});
    const runsBefore = await request(handler, "GET", "/api/runs");

    const requeueRunning = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/requeue`,
      {},
    );
    expect(requeueRunning.status).toBe(409);
    expect(requeueRunning.body.error).toBe("only blocked runs can be requeued");

    const respondRunning = await request(
      handler,
      "POST",
      `/api/runs/${running.id}/respond`,
      { reason: "x", content: { summary: "x" } },
    );
    expect(respondRunning.status).toBe(409);
    expect(respondRunning.body.error).toBe(
      "only blocked runs can receive a human response",
    );

    const blockedBefore = store.snapshot(blockedId);
    for (const invalidBody of [
      { content: { summary: "missing reason" } },
      { reason: "missing content" },
      { reason: "free text", content: "free text" },
    ]) {
      const invalid = await request(
        handler,
        "POST",
        `/api/runs/${blockedId}/respond`,
        invalidBody,
      );
      expect(invalid.status).toBe(400);
      expect(invalid.body.error).toContain("invalid operation");
    }
    expect(store.snapshot(blockedId)).toEqual(blockedBefore);

    const runsAfter = await request(handler, "GET", "/api/runs");
    expect(runsAfter.body.length).toBe(runsBefore.body.length);
  });
});

const EXECUTED_BASE = {
  baseRef: "refs/remotes/origin/dev",
  baseCommit: "a".repeat(40),
};

function blockForReservation(
  run: RunRecord,
  overrides: Partial<RunRecord> = {},
): RunRecord {
  return {
    ...run,
    ...overrides,
    status: "blocked",
    error: "shared resource reservation expired: port:5432",
    result: {
      ...(isRecord(run.result) ? run.result : {}),
      reason: "reservation-expired",
      reconciled: true,
    },
    finishedAt: "2026-12-17T00:00:09.000Z",
  };
}

// Assigned Run blocked at claim: never executed and never packaged.
function assignedRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return makeRun(crypto.randomUUID(), {
    status: "assigned",
    assignedRunner: "runner-1",
    result: null,
    error: null,
    finishedAt: null,
    startedAt: "2026-12-17T00:00:02.000Z",
    ...overrides,
  });
}

// Running Run with its execution snapshot packaged at `running`.
async function runningRunWithSnapshot(
  store: LineageStore,
  overrides: Partial<RunRecord> = {},
): Promise<RunRecord> {
  const run = makeRun(crypto.randomUUID(), {
    status: "running",
    assignedRunner: "runner-1",
    result: EXECUTED_BASE,
    error: null,
    finishedAt: null,
    startedAt: "2026-12-17T00:00:02.000Z",
    ...overrides,
  });
  store.addRun(run);
  const packaged = await ensureRunContext(asStore(store), run.id);
  expect(packaged.available).toBeTrue();
  return run;
}

/** Fake reservation subsystem: each entry point blocks its queued Runs. */
class ReservationStore extends LineageStore {
  readonly reconcileQueue: string[] = [];
  readonly listQueue: string[] = [];
  readonly claimQueue: string[] = [];
  readonly capacityQueue: string[] = [];
  listSkips = 0;
  claimed: RunRecord | null = null;

  private async blockQueued(queue: string[]): Promise<string[]> {
    const blocked: string[] = [];
    for (const id of queue.splice(0)) {
      const run = await this.getRun(id);
      if (!run || (run.status !== "assigned" && run.status !== "running"))
        continue;
      this.addRun(blockForReservation(run));
      blocked.push(id);
    }
    return blocked;
  }

  async reconcileSharedResources() {
    const blockedRuns = await this.blockQueued(this.reconcileQueue);
    return { expired: 0, blockedRuns, released: 0, reconciledRuns: [] };
  }

  async listSharedResourceReservations(
    options: { blockedRunIds?: string[] } = {},
  ) {
    if (this.listSkips > 0) this.listSkips -= 1;
    else
      options.blockedRunIds?.push(...(await this.blockQueued(this.listQueue)));
    return [];
  }

  async listCapacityReservations(options: { blockedRunIds?: string[] } = {}) {
    options.blockedRunIds?.push(
      ...(await this.blockQueued(this.capacityQueue)),
    );
    return [];
  }

  async verifyRunnerRecovery(runnerId: string) {
    return {
      ok: true,
      runner: {
        id: runnerId,
        stage: "normal",
        margins: DEFAULT_CAPACITY_POLICY,
        metrics: {},
        lastSeen: new Date().toISOString(),
      },
    };
  }

  async claimNextRun(
    _runnerId: string,
    options: { onBlocked?: (runId: string) => void | Promise<void> } = {},
  ) {
    const blocked = await this.blockQueued(this.claimQueue);
    for (const runId of blocked) await options.onBlocked?.(runId);
    return this.claimed;
  }
}

describe("terminal context of Runs blocked by the reservations", () => {
  test("claim, reconciliation and reservation listing finalize the context of every Run they block", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new ReservationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const entryPoints = [
      {
        queue: store.claimQueue,
        call: () =>
          request(handler, "POST", "/api/runs/claim", {
            runnerId: "runner-1",
          }),
      },
      {
        queue: store.reconcileQueue,
        call: () => request(handler, "GET", "/api/reservations"),
      },
      {
        queue: store.listQueue,
        call: () => request(handler, "GET", "/api/reservations"),
      },
      {
        queue: store.capacityQueue,
        call: () => request(handler, "GET", "/api/capacity-reservations"),
      },
      {
        queue: store.capacityQueue,
        call: () =>
          request(
            handler,
            "POST",
            "/api/runners/runner-1/recovery/verify",
            {},
          ),
      },
    ];
    for (const entry of entryPoints) {
      const neverRan = assignedRun();
      store.addRun(neverRan);
      const executed = await runningRunWithSnapshot(store);
      entry.queue.push(neverRan.id, executed.id);
      const response = await entry.call();
      expect(response.status).toBe(200);

      const packaged = await request(
        handler,
        "GET",
        `/api/runs/${neverRan.id}/context`,
      );
      expect(packaged.body.available).toBeTrue();
      expect(packaged.body.context.run.id).toBe(neverRan.id);
      expect(packaged.body.context.base.commit).toBeNull();
      const finalized = await request(
        handler,
        "GET",
        `/api/runs/${executed.id}/context`,
      );
      expect(finalized.body.available).toBeTrue();
      expect(finalized.body.finalized).toBeTrue();
      expect(finalized.body.context.delivery.state).toBe("blocked");
    }
  });

  test("permit and reservation listing finalize context and keep blocked comments", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new ReservationStore();
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
        FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
      });

      const listed = assignedRun({
        issueRepository: "acme/app",
        issueNumber: 20,
        issueId: "I_20",
        issueAuthor: "alice",
      });
      store.addRun(listed);
      store.listQueue.push(listed.id);
      const listResponse = await request(
        handler,
        "GET",
        "/api/reservations?state=all",
      );
      expect(listResponse.status).toBe(200);
      const listedContext = await request(
        handler,
        "GET",
        `/api/runs/${listed.id}/context`,
      );
      expect(listedContext.body.available).toBeTrue();
      expect(listedContext.body.context.delivery.state).toBe("blocked");
      const listedComment = fixture.requests.find(
        (entry) => entry.path === "/repos/acme/app/issues/20/comments",
      );
      expect(listedComment).toBeDefined();
      expect(String((listedComment!.body as { body?: unknown }).body)).toContain(
        `http://127.0.0.1:4310/api/runs/${listed.id}`,
      );

      const permitted = await runningRunWithSnapshot(store, {
        issueRepository: "acme/app",
        issueNumber: 21,
        issueId: "I_21",
        issueAuthor: "alice",
      });
      store.listQueue.push(permitted.id);
      const permitResponse = await request(
        handler,
        "POST",
        `/api/runs/${permitted.id}/permit`,
        { runnerId: "runner-1" },
      );
      expect(permitResponse.status).toBe(409);
      const permittedContext = await request(
        handler,
        "GET",
        `/api/runs/${permitted.id}/context`,
      );
      expect(permittedContext.body.available).toBeTrue();
      expect(permittedContext.body.finalized).toBeTrue();
      expect(permittedContext.body.context.delivery.state).toBe("blocked");
      const permitComment = fixture.requests.find(
        (entry) => entry.path === "/repos/acme/app/issues/21/comments",
      );
      expect(permitComment).toBeDefined();
      const detail = await request(handler, "GET", `/api/runs/${permitted.id}`);
      expect(
        detail.body.events.some(
          (event: FakeEvent) => event.type === "blocked.comment_published",
        ),
      ).toBeTrue();
    } finally {
      fixture.stop();
    }
  });

  test("the reservation lookup of an authorization finalizes the context of the Runs it blocks", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new ReservationStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    store.claimed = assignedRun();
    store.addRun(store.claimed);
    const other = await runningRunWithSnapshot(store);
    store.listQueue.push(other.id);

    const response = await request(handler, "POST", "/api/runs/claim", {
      runnerId: "runner-1",
    });

    expect(response.status).toBe(200);
    const finalized = await request(
      handler,
      "GET",
      `/api/runs/${other.id}/context`,
    );
    expect(finalized.body.available).toBeTrue();
    expect(finalized.body.finalized).toBeTrue();
    expect(finalized.body.context.delivery.state).toBe("blocked");
  });

  test("retry and human response complete a terminal context whose packaging was interrupted", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const handler = createOrchestratorFetch(asStore(store), {});

    // Blocked at claim; the Orchestrator stopped before packaging.
    const neverRan = assignedRun();
    store.addRun(blockForReservation(neverRan));
    // Blocked by a lost renewal; the snapshot was never finalized.
    const executed = await runningRunWithSnapshot(store);
    store.addRun(blockForReservation(executed));

    const missing = await request(
      handler,
      "GET",
      `/api/runs/${neverRan.id}/context`,
    );
    expect(missing.body.reason).toBe("missing");
    const divergent = await request(
      handler,
      "GET",
      `/api/runs/${executed.id}/context`,
    );
    expect(divergent.body.reason).toBe("divergent");

    const retried = await request(
      handler,
      "POST",
      `/api/runs/${neverRan.id}/requeue`,
      {},
    );
    expect(retried.status).toBe(200);
    expect(retried.body.previousRunId).toBe(neverRan.id);
    expect(retried.body.lineageKind).toBe("retry");
    const responded = await request(
      handler,
      "POST",
      `/api/runs/${executed.id}/respond`,
      { response: "continue with the reservation renewed" },
    );
    expect(responded.status).toBe(201);
    expect(responded.body.previousRunId).toBe(executed.id);
    expect(responded.body.lineageKind).toBe("human-response");

    const packaged = await request(
      handler,
      "GET",
      `/api/runs/${neverRan.id}/context`,
    );
    expect(packaged.body.available).toBeTrue();
    const finalized = await request(
      handler,
      "GET",
      `/api/runs/${executed.id}/context`,
    );
    expect(finalized.body.available).toBeTrue();
    expect(finalized.body.finalized).toBeTrue();
    expect(finalized.body.executionChecksum).toBe(divergent.body.checksum);
    const successor = await request(
      handler,
      "GET",
      `/api/runs/${responded.body.id}/context`,
    );
    expect(successor.body.available).toBeFalse();
    expect(successor.body.reason).toBe("missing");
    const events = store.snapshot(executed.id).events ?? [];
    expect(
      events.filter((event) => event.type === "context.finalized"),
    ).toHaveLength(1);
    expect(
      events.some((event) => event.type === "context.packaging_failed"),
    ).toBeFalse();
  });

  test("keeps refusing an unfinalized context that is corrupt, divergent or lost", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const damages: Array<{ reason: string; damage: (id: string) => void }> = [
      {
        reason: "corrupt",
        damage: (id) => store.corruptContextArtifact(id),
      },
      {
        reason: "divergent",
        damage: (id) =>
          void store.mutateContext(
            id,
            (context) => {
              context.run.prompt = "another prompt";
            },
            { updateEvents: true },
          ),
      },
      {
        reason: "missing",
        damage: (id) => store.removeContextArtifact(id),
      },
    ];
    for (const { reason, damage } of damages) {
      const run = await runningRunWithSnapshot(store);
      store.addRun(blockForReservation(run));
      damage(run.id);
      const before = store.snapshot(run.id);
      for (const [pathname, body] of [
        [`/api/runs/${run.id}/requeue`, {}],
        [`/api/runs/${run.id}/respond`, { response: "continue" }],
      ] as const) {
        const refused = await request(handler, "POST", pathname, body);
        expect(refused.status).toBe(409);
        expect(refused.body.reason).toBe(reason);
      }
      const after = store.snapshot(run.id);
      expect(after.artifacts).toEqual(before.artifacts);
      expect(
        after.events?.filter((event) => event.type === "context.finalized"),
      ).toHaveLength(0);
    }
  });

  test("never recreates the context of a Run that executed without a persisted package", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const store = new LineageStore();
    const handler = createOrchestratorFetch(asStore(store), {});
    const executed = makeRun(crypto.randomUUID(), {
      result: { ...EXECUTED_BASE, reason: "capacity" },
    });
    store.addRun(executed);
    const before = store.snapshot(executed.id);
    for (const [pathname, body] of [
      [`/api/runs/${executed.id}/requeue`, {}],
      [`/api/runs/${executed.id}/respond`, { response: "continue" }],
    ] as const) {
      const refused = await request(handler, "POST", pathname, body);
      expect(refused.status).toBe(409);
      expect(refused.body.reason).toBe("missing");
    }
    expect(store.snapshot(executed.id)).toEqual(before);
  });
});

async function startGitHubFixture(options: { fail?: boolean } = {}) {
  const requests: Array<{
    method: string;
    path: string;
    auth: string | null;
    body: unknown;
  }> = [];
  let fail = options.fail ?? false;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(incoming) {
      const url = new URL(incoming.url);
      const body =
        incoming.method === "POST"
          ? await incoming.json().catch(() => null)
          : null;
      requests.push({
        method: incoming.method,
        path: url.pathname,
        auth: incoming.headers.get("authorization"),
        body,
      });
      if (fail) return new Response("boom", { status: 500 });
      if (incoming.method === "POST" && url.pathname.endsWith("/comments"))
        return Response.json({ id: 777 });
      return Response.json({ message: "not found" }, { status: 404 });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    setFail(value: boolean) {
      fail = value;
    },
    stop() {
      server.stop(true);
    },
  };
}

describe("orchestrator blocked GitHub comment", () => {
  test("publishes a sanitized comment with reason and inspection link on the linked issue", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 7,
          issueId: "I_7",
          issueAuthor: "alice",
          error: null,
          result: { reason: "capacity" },
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
        FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
      });

      const blocked = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        {
          runnerId: "runner-1",
          status: "blocked",
          error: `capacity exhausted with ${token}`,
        },
      );
      expect(blocked.status).toBe(200);
      expect(blocked.body.status).toBe("blocked");
      expect(blocked.body.error).toContain("capacity exhausted");
      expect(JSON.stringify(blocked.body)).not.toContain(token);

      expect(fixture.requests).toHaveLength(1);
      const commentRequest = fixture.requests[0]!;
      expect(commentRequest.method).toBe("POST");
      expect(commentRequest.path).toBe("/repos/acme/app/issues/7/comments");
      expect(commentRequest.auth).toBe(`Bearer ${token}`);
      const commentBody = String(
        (commentRequest.body as { body?: unknown }).body,
      );
      expect(commentBody).toContain("capacity exhausted");
      expect(commentBody).toContain("[redacted]");
      expect(commentBody).not.toContain(token);
      expect(commentBody).toContain(
        `http://127.0.0.1:4310/api/runs/${runId}`,
      );
      expect(parseBlockedComment(commentBody)).toEqual({
        runId,
        task: "explore",
      });

      const publication = await store.getBlockedCommentPublication(runId);
      expect(publication).toMatchObject({
        runId,
        projectId: "fixture",
        repository: "acme/app",
        issueNumber: 7,
        status: "published",
        commentId: "777",
      });
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      expect(
        detail.body.events.some(
          (event: FakeEvent) => event.type === "blocked.comment_published",
        ),
      ).toBe(true);
      expect(JSON.stringify(detail.body)).not.toContain(token);

      const repeated = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        {
          runnerId: "runner-1",
          status: "blocked",
          error: "again",
        },
      );
      expect(repeated.status).toBe(404);
      expect(fixture.requests).toHaveLength(1);
    } finally {
      fixture.stop();
    }
  });

  test("records a sanitized failure event when the blocked comment cannot be published", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture({ fail: true });
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 8,
          issueId: "I_8",
          issueAuthor: "bob",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
      });

      const blocked = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        {
          runnerId: "runner-1",
          status: "blocked",
          error: `blocked with ${token}`,
        },
      );
      expect(blocked.status).toBe(200);
      const publication = await store.getBlockedCommentPublication(runId);
      expect(publication).toMatchObject({
        runId,
        status: "failed",
        commentId: null,
      });
      expect(publication?.error ?? "").not.toContain(token);
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      const failed = detail.body.events.find(
        (event: FakeEvent) => event.type === "blocked.comment_failed",
      );
      expect(failed).toBeDefined();
      expect(JSON.stringify(detail.body)).not.toContain(token);
    } finally {
      fixture.stop();
    }
  });

  test("keeps the blocked transition successful when publication bookkeeping fails", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 9,
          issueId: "I_9",
          issueAuthor: "alice",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      store.failBlockedSaveStatus = "published";
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
      });
      const blocked = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        { runnerId: "runner-1", status: "blocked", error: "blocked by capacity" },
      );
      expect(blocked.status).toBe(200);
      expect(blocked.body.status).toBe("blocked");
      expect(fixture.requests).toHaveLength(1);
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      const published = detail.body.events.filter(
        (event: FakeEvent) => event.type === "blocked.comment_published",
      );
      expect(published).toHaveLength(1);
      expect(published[0].idempotencyKey).toBe(
        `blocked-comment:${runId}:published:777`,
      );
    } finally {
      fixture.stop();
    }
  });

  test("repairs a missing blocked comment audit event on retry without duplicating the comment", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 10,
          issueId: "I_10",
          issueAuthor: "alice",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      store.failEventTypeOnce = "blocked.comment_published";
      const env = {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
        FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
      };
      const handler = createOrchestratorFetch(asStore(store), env);
      const blocked = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        { runnerId: "runner-1", status: "blocked", error: "blocked once" },
      );
      expect(blocked.status).toBe(200);
      expect(fixture.requests).toHaveLength(1);
      const adapter = createGitHubHttpAdapter({
        baseUrl: fixture.url,
        token,
      });
      const run = await store.getRun(runId);
      expect(run).not.toBeNull();
      await publishBlockedComment(asStore(store), adapter, run!, env);
      await publishBlockedComment(asStore(store), adapter, run!, env);
      expect(fixture.requests).toHaveLength(1);
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      const published = detail.body.events.filter(
        (event: FakeEvent) => event.type === "blocked.comment_published",
      );
      expect(published).toHaveLength(1);
      expect(published[0].idempotencyKey).toBe(
        `blocked-comment:${runId}:published:777`,
      );
    } finally {
      fixture.stop();
    }
  });

  test("records blocked comment failure audit idempotently across retries", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture({ fail: true });
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 11,
          issueId: "I_11",
          issueAuthor: "alice",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      const env = { FACTORY_GITHUB_API_URL: fixture.url, FACTORY_GITHUB_TOKEN: token };
      const handler = createOrchestratorFetch(asStore(store), env);
      const blocked = await request(
        handler,
        "POST",
        `/api/runs/${runId}/status`,
        { runnerId: "runner-1", status: "blocked", error: "blocked fail" },
      );
      expect(blocked.status).toBe(200);
      const adapter = createGitHubHttpAdapter({ baseUrl: fixture.url, token });
      const run = await store.getRun(runId);
      await publishBlockedComment(asStore(store), adapter, run!, env);
      expect(fixture.requests).toHaveLength(2);
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      const failed = detail.body.events.filter(
        (event: FakeEvent) => event.type === "blocked.comment_failed",
      );
      expect(failed).toHaveLength(1);
      expect(failed[0].idempotencyKey).toMatch(
        /^blocked-comment:.*:failed:/,
      );
    } finally {
      fixture.stop();
    }
  });
});

describe("orchestrator shared-resource blocked comments", () => {
  test("reconciliation blocking a linked Run publishes the blocked comment", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 12,
          issueId: "I_12",
          issueAuthor: "alice",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      store.pendingReconcileBlocked = [runId];
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
        FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
      });
      const listed = await request(handler, "GET", "/api/reservations?state=all");
      expect(listed.status).toBe(200);
      expect(fixture.requests).toHaveLength(1);
      const commentRequest = fixture.requests[0]!;
      expect(commentRequest.path).toBe("/repos/acme/app/issues/12/comments");
      const body = String((commentRequest.body as { body?: unknown }).body);
      expect(body).toContain("reservation-expired");
      expect(body).toContain(`http://127.0.0.1:4310/api/runs/${runId}`);
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      expect(detail.body.run.status).toBe("blocked");
      expect(
        detail.body.events.some(
          (event: FakeEvent) => event.type === "blocked.comment_published",
        ),
      ).toBe(true);
    } finally {
      fixture.stop();
    }
  });

  test("a progress renewal losing authority publishes the blocked comment", async () => {
    const { createOrchestratorFetch } = await import("./index");
    const token = "fixture-secret-token";
    const fixture = await startGitHubFixture();
    try {
      const store = new LineageStore();
      const runId = crypto.randomUUID();
      store.addRun(
        makeRun(runId, {
          status: "running",
          assignedRunner: "runner-1",
          issueRepository: "acme/app",
          issueNumber: 13,
          issueId: "I_13",
          issueAuthor: "alice",
          error: null,
          result: null,
          finishedAt: null,
          startedAt: "2026-12-17T00:00:02.000Z",
        }),
      );
      store.failNextRenewalLost = true;
      const handler = createOrchestratorFetch(asStore(store), {
        FACTORY_GITHUB_API_URL: fixture.url,
        FACTORY_GITHUB_TOKEN: token,
      });
      const progress = await request(
        handler,
        "POST",
        `/api/runs/${runId}/progress`,
        {
          runnerId: "runner-1",
          progress: { kind: "harness-output", seq: 1 },
        },
      );
      expect(progress.status).toBe(409);
      expect(fixture.requests).toHaveLength(1);
      const commentRequest = fixture.requests[0]!;
      expect(commentRequest.path).toBe("/repos/acme/app/issues/13/comments");
      const detail = await request(handler, "GET", `/api/runs/${runId}`);
      expect(
        detail.body.events.some(
          (event: FakeEvent) => event.type === "blocked.comment_published",
        ),
      ).toBe(true);
    } finally {
      fixture.stop();
    }
  });
});
