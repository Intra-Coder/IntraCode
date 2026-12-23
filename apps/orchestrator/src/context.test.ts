import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RUN_CONTEXT_MAX_BYTES,
  RUN_CONTEXT_KIND,
  RunContextError,
  runContextChecksum,
  serializeRunContext,
  type RunContextInput,
  type RunContextV1,
} from "@software-factory/core";
import {
  StoreError,
  type FactoryStore,
  type RunContextArtifactRecord,
  type RunContextLifecycle,
  type RunRecord,
} from "@software-factory/store";
import {
  ContextPackagingError,
  authorizeContextDelivery,
  configuredMaxBytes,
  ensureRunContext,
  inspectRunContext,
  packageTerminalContext,
  safeContextReason,
} from "./context";

const runId = "11111111-1111-4111-8111-111111111111";
const baseCommit = "a".repeat(40);

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: runId,
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-1",
    prompt: "read",
    status: "running",
    priority: 50,
    requirements: {
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 1,
      sharedResources: [],
    },
    modelTier: "economy",
    progressSeq: 0,
    assignedRunner: "runner-1",
    result: { baseCommit, baseRef: "refs/remotes/origin/dev" },
    error: null,
    selection: null,
    fencingToken: 0,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    createdAt: "2026-12-17T00:00:00.000Z",
    startedAt: "2026-12-17T00:00:01.000Z",
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

function makeFacts(
  run: RunRecord,
  overrides: Partial<RunContextInput> = {},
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
      id: run.projectId,
      name: "Fixture",
      baseBranch: "dev",
      policy: {
        autonomy: 0,
        allowedModels: ["provider/model-a#low"],
        maxAttempts: 2,
      },
    },
    base: { ref: "refs/remotes/origin/dev", commit: baseCommit },
    requirements: {
      diskMb: run.requirements.diskMb,
      memoryMb: run.requirements.memoryMb,
      cpuCores: run.requirements.cpuCores,
      sharedResources: run.requirements.sharedResources ?? [],
    },
    attempts: [
      {
        attempt: 1,
        model: "provider/model-a",
        effort: "low",
        outcome: "selected",
        fallbackReason: null,
      },
    ],
    artifacts: [],
    delivery: { state: "pending", proof: null },
    cleanup: { state: "pending", worktreeRemoved: null },
    previousRun: null,
    ...overrides,
  };
}

class MemoryStore {
  run: RunRecord;
  facts: RunContextInput;
  artifact: RunContextArtifactRecord | null = null;
  events: Array<{ type: string; data: Record<string, unknown> }> = [];
  delegate?: MemoryStore;

  constructor(
    run: RunRecord,
    facts: RunContextInput,
    delegate?: MemoryStore,
  ) {
    this.run = run;
    this.facts = facts;
    this.delegate = delegate;
  }

  async getRun(id: string): Promise<RunRecord | null> {
    if (id === this.run.id) return structuredClone(this.run);
    return this.delegate ? this.delegate.getRun(id) : null;
  }

  async getRunContextFacts(id: string): Promise<RunContextInput> {
    if (id === this.run.id) return structuredClone(this.facts);
    if (this.delegate) return this.delegate.getRunContextFacts(id);
    throw new StoreError("run-not-found", "run not found");
  }

  async getRunContextArtifact(
    id?: string,
  ): Promise<RunContextArtifactRecord | null> {
    if (id !== undefined && id !== this.run.id) {
      return this.delegate ? this.delegate.getRunContextArtifact(id) : null;
    }
    return this.artifact ? structuredClone(this.artifact) : null;
  }

  async getRunContextLifecycle(id?: string): Promise<RunContextLifecycle> {
    if (id !== undefined && id !== this.run.id) {
      if (this.delegate) return this.delegate.getRunContextLifecycle(id);
      return {
        packagedChecksum: null,
        finalizedChecksum: null,
        previousChecksum: null,
        finalized: false,
      };
    }
    let packagedChecksum: string | null = null;
    let finalizedChecksum: string | null = null;
    let previousChecksum: string | null = null;
    for (const event of this.events) {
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

  async persistRunContext(
    id: string,
    input: {
      content: string;
      checksum: string;
      version: number;
      maxBytes?: number;
      packagedStatus?: string;
    },
  ): Promise<{ record: RunContextArtifactRecord; created: boolean }> {
    if (id !== this.run.id)
      throw new StoreError("run-not-found", "run not found");
    if (this.artifact)
      throw new StoreError("context-conflict", "already persisted");
    const record: RunContextArtifactRecord = {
      id: crypto.randomUUID(),
      runId: id,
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
      createdAt: "2026-12-17T00:00:02.000Z",
      content: input.content,
    };
    this.artifact = record;
    this.events.push({
      type: "context.packaged",
      data: {
        version: input.version,
        checksum: input.checksum,
        artifactId: record.id,
        bytes: new TextEncoder().encode(input.content).length,
      },
    });
    return { record, created: true };
  }

  async finalizeRunContext(
    id: string,
    input: {
      content: string;
      checksum: string;
      version: number;
      previousChecksum: string;
      maxBytes?: number;
    },
  ): Promise<{ record: RunContextArtifactRecord; updated: boolean }> {
    if (!this.artifact)
      throw new StoreError("context-missing", "run context missing");
    if (this.artifact.checksum !== input.previousChecksum)
      throw new StoreError("context-conflict", "changed");
    if (this.events.some((event) => event.type === "context.finalized"))
      throw new StoreError("context-already-finalized", "already finalized");
    const inheritedMaxBytes = this.artifact.metadata?.maxBytes;
    this.artifact = {
      ...this.artifact,
      content: input.content,
      checksum: input.checksum,
      metadata: {
        version: input.version,
        checksum: input.checksum,
        finalized: true,
        ...(input.maxBytes !== undefined
          ? { maxBytes: input.maxBytes }
          : typeof inheritedMaxBytes === "number"
            ? { maxBytes: inheritedMaxBytes }
            : {}),
      },
    };
    this.events.push({
      type: "context.finalized",
      data: {
        version: input.version,
        checksum: input.checksum,
        previousChecksum: input.previousChecksum,
        artifactId: this.artifact.id,
        bytes: new TextEncoder().encode(input.content).length,
      },
    });
    return { record: structuredClone(this.artifact), updated: true };
  }

  async addEvent(
    _runId: string,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    this.events.push({ type, data });
  }
}

function asStore(store: MemoryStore): FactoryStore {
  return store as unknown as FactoryStore;
}

function tamperArtifact(
  store: MemoryStore,
  mutate: (context: RunContextV1) => void,
  options: { updateEvents?: boolean } = {},
) {
  const context = JSON.parse(store.artifact!.content!) as RunContextV1;
  mutate(context);
  const content = serializeRunContext(context);
  const checksum = runContextChecksum(content);
  store.artifact = {
    ...store.artifact!,
    content,
    checksum,
  };
  if (options.updateEvents) {
    for (const event of store.events) {
      if (
        event.type === "context.packaged" ||
        event.type === "context.finalized"
      ) {
        event.data.checksum = checksum;
      }
    }
  }
}

describe("orchestrator run context delivery authorization", () => {
  test("only the assigned runner may obtain the context when a runner identifies itself", () => {
    const run = makeRun({ assignedRunner: "runner-1" });
    expect(authorizeContextDelivery(run, "runner-1")).toBeNull();
    expect(authorizeContextDelivery(run, "runner-2")).toBe("forbidden");
    expect(authorizeContextDelivery(run, "")).toBe("forbidden");

    const unassigned = makeRun({ assignedRunner: null });
    expect(authorizeContextDelivery(unassigned, "runner-1")).toBe("forbidden");

    // Operators inspect context without a runner identity.
    expect(authorizeContextDelivery(run, null)).toBeNull();
    expect(authorizeContextDelivery(unassigned, null)).toBeNull();
  });
});

describe("orchestrator run context size configuration", () => {
  test("parses FACTORY_RUN_CONTEXT_MAX_BYTES and fails closed on invalid values", () => {
    expect(configuredMaxBytes(undefined)).toBe(DEFAULT_RUN_CONTEXT_MAX_BYTES);
    expect(configuredMaxBytes("")).toBe(DEFAULT_RUN_CONTEXT_MAX_BYTES);
    expect(configuredMaxBytes("2048")).toBe(2048);
    for (const invalid of ["0", "-5", "abc", "1.5"]) {
      expect(() => configuredMaxBytes(invalid)).toThrow(RunContextError);
    }
  });

  test("packaging fails closed without persisting when the limit is invalid", async () => {
    const run = makeRun();
    const store = new MemoryStore(run, makeFacts(run));
    let error: unknown;
    try {
      await ensureRunContext(asStore(store), run.id, {
        env: { FACTORY_RUN_CONTEXT_MAX_BYTES: "abc" },
      });
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(ContextPackagingError);
    expect((error as ContextPackagingError).reason).toBe("invalid");
    expect(store.artifact).toBeNull();
    expect(
      store.events.some((event) => event.type === "context.packaged"),
    ).toBeFalse();
  });

  test("ensureRunContext applies env size limit through configuredMaxBytes", async () => {
    const run = makeRun();
    const attempts = Array.from({ length: 20 }, (_, index) => ({
      attempt: index + 1,
      model: `provider/model-${index}-${"x".repeat(70)}`,
      effort: "low",
      outcome: index === 0 ? ("selected" as const) : ("failed" as const),
      fallbackReason: index === 0 ? null : "timeout",
    }));
    const store = new MemoryStore(
      run,
      makeFacts(run, { attempts, recovery: { references: [] } }),
    );
    const envelope = await ensureRunContext(asStore(store), run.id, {
      env: { FACTORY_RUN_CONTEXT_MAX_BYTES: "1800" },
    });
    expect(envelope.available).toBeTrue();
    expect(new TextEncoder().encode(envelope.content!).length).toBeLessThanOrEqual(
      1800,
    );
    expect(envelope.context?.truncated.fields).toContain("attempts");
    expect(store.artifact?.metadata.version).toBe(1);
    expect(store.artifact?.metadata.maxBytes).toBe(1800);
    const packaged = store.events.find(
      (event) => event.type === "context.packaged",
    );
    expect((packaged?.data.bytes as number) <= 1800).toBeTrue();
    const reinvestigated = await inspectRunContext(asStore(store), run);
    expect(reinvestigated.available).toBeTrue();
    expect(reinvestigated.checksum).toBe(envelope.checksum);
  });
});

describe("orchestrator run context finalization", () => {
  test("finalizes terminal context once from final persisted state with audit event", async () => {
    const run = makeRun();
    const initialFacts = makeFacts(run, {
      delivery: { state: "pending", proof: null },
      cleanup: { state: "pending", worktreeRemoved: null },
    });
    const store = new MemoryStore(run, initialFacts);
    const initial = await ensureRunContext(asStore(store), run.id);
    expect(initial.available).toBeTrue();
    const initialChecksum = initial.checksum!;

    const finalRun = makeRun({
      status: "succeeded",
      finishedAt: "2026-12-17T00:01:00.000Z",
      result: {
        baseCommit,
        baseRef: "refs/remotes/origin/dev",
        delivery: {
          state: "persisted",
          proof: {
            artifactPersisted: true,
            changesPresent: false,
            commitPersisted: false,
            bundlePersisted: false,
          },
        },
        cleanup: { allowed: true, reasons: [], worktreeRemoved: true },
      },
    });
    store.run = finalRun;
    store.facts = makeFacts(finalRun, {
      attempts: [
        {
          attempt: 1,
          model: "provider/model-a",
          effort: "low",
          outcome: "failed",
          fallbackReason: "timeout",
        },
        {
          attempt: 2,
          model: "provider/model-b",
          effort: "low",
          outcome: "succeeded",
          fallbackReason: null,
        },
      ],
      artifacts: [
        {
          kind: "report",
          path: "deliverable.md",
          checksum: "b".repeat(64),
        },
        {
          kind: "run-summary",
          path: "run-summary.json",
          checksum: "c".repeat(64),
        },
      ],
      delivery: {
        state: "persisted",
        proof: {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      },
      cleanup: { state: "cleaned", worktreeRemoved: true },
    });

    await packageTerminalContext(asStore(store), run.id);
    const finalizedEvents = store.events.filter(
      (event) => event.type === "context.finalized",
    );
    expect(finalizedEvents).toHaveLength(1);
    expect(finalizedEvents[0]!.data.previousChecksum).toBe(initialChecksum);
    expect(finalizedEvents[0]!.data.version).toBe(1);
    expect("content" in finalizedEvents[0]!.data).toBeFalse();
    expect(JSON.stringify(finalizedEvents[0]!.data)).not.toContain("read");

    const envelope = await inspectRunContext(asStore(store), finalRun);
    expect(envelope.available).toBeTrue();
    expect(envelope.finalized).toBeTrue();
    expect(envelope.executionChecksum).toBe(initialChecksum);
    expect(envelope.checksum).toBe(
      finalizedEvents[0]!.data.checksum as string,
    );
    expect(envelope.checksum).not.toBe(initialChecksum);
    expect(envelope.context?.attempts).toEqual([
      {
        attempt: 1,
        model: "provider/model-a",
        effort: "low",
        outcome: "failed",
        fallbackReason: "timeout",
      },
      {
        attempt: 2,
        model: "provider/model-b",
        effort: "low",
        outcome: "succeeded",
        fallbackReason: null,
      },
    ]);
    expect(envelope.context?.artifacts.map((artifact) => artifact.kind)).toEqual(
      ["report", "run-summary"],
    );
    expect(envelope.context?.delivery.state).toBe("persisted");
    expect(envelope.context?.delivery.proof?.artifactPersisted).toBeTrue();
    expect(envelope.context?.cleanup.state).toBe("cleaned");
    expect(envelope.context?.cleanup.worktreeRemoved).toBeTrue();
    expect(envelope.context?.recovery.references).toHaveLength(2);
    expect(envelope.context?.base).toEqual({
      ref: "refs/remotes/origin/dev",
      commit: baseCommit,
    });

    await packageTerminalContext(asStore(store), run.id);
    expect(
      store.events.filter((event) => event.type === "context.finalized"),
    ).toHaveLength(1);
    expect(store.artifact?.checksum).toBe(envelope.checksum);
  });

  test("packages terminal context directly for a never-started blocked run", async () => {
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
      error: "no capacity",
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(store), run.id);
    expect(store.events.filter((e) => e.type === "context.packaged")).toHaveLength(
      1,
    );
    expect(store.events.filter((e) => e.type === "context.finalized")).toHaveLength(
      0,
    );
    const envelope = await inspectRunContext(asStore(store), run);
    expect(envelope.available).toBeTrue();
    expect(envelope.context?.base.commit).toBeNull();
    expect(envelope.context?.delivery.state).toBe("blocked");
  });
});

describe("orchestrator run context packaging failures", () => {
  test("never recreates a missing packaged artifact and records missing failure", async () => {
    const run = makeRun();
    const store = new MemoryStore(run, makeFacts(run));
    await ensureRunContext(asStore(store), run.id);
    store.run = makeRun({ status: "failed", result: { baseCommit } });
    store.artifact = null;
    await packageTerminalContext(asStore(store), run.id);
    expect(store.artifact).toBeNull();
    expect(store.events.filter((e) => e.type === "context.packaged")).toHaveLength(
      1,
    );
    expect(store.events.filter((e) => e.type === "context.finalized")).toHaveLength(
      0,
    );
    const failed = store.events.filter(
      (e) => e.type === "context.packaging_failed",
    );
    expect(failed.at(-1)?.data.reason).toBe("missing");
    const envelope = await inspectRunContext(asStore(store), store.run);
    expect(envelope.available).toBeFalse();
    expect(envelope.reason).toBe("missing");
  });

  test("never replaces a corrupt packaged artifact and records corrupt failure", async () => {
    const run = makeRun();
    const store = new MemoryStore(run, makeFacts(run));
    await ensureRunContext(asStore(store), run.id);
    store.run = makeRun({ status: "failed", result: { baseCommit } });
    store.artifact = {
      ...store.artifact!,
      content: store.artifact!.content! + " ",
    };
    const corruptContent = store.artifact.content;
    await packageTerminalContext(asStore(store), run.id);
    expect(store.artifact?.content).toBe(corruptContent);
    expect(store.events.filter((e) => e.type === "context.finalized")).toHaveLength(
      0,
    );
    const failed = store.events.filter(
      (e) => e.type === "context.packaging_failed",
    );
    expect(failed.at(-1)?.data.reason).toBe("corrupt");
  });
});

describe("orchestrator run context validation", () => {
  test("rejects non-identity tampering with recomputed checksum and event checksum", async () => {
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(store), run.id);
    expect((await inspectRunContext(asStore(store), run)).available).toBeTrue();

    tamperArtifact(
      store,
      (context) => {
        context.base.commit = "f".repeat(40);
      },
      { updateEvents: true },
    );
    const baseDivergence = await inspectRunContext(asStore(store), run);
    expect(baseDivergence.available).toBeFalse();
    expect(baseDivergence.reason).toBe("divergent");

    // Rebuild a fresh terminal context to test terminal-state rebuild checks.
    store.artifact = null;
    store.events = [];
    await packageTerminalContext(asStore(store), run.id);
    tamperArtifact(
      store,
      (context) => {
        context.cleanup.state = "cleaned";
        context.cleanup.worktreeRemoved = true;
        context.requirements.sharedResources = ["port:5432"];
      },
      { updateEvents: true },
    );
    const terminalDivergence = await inspectRunContext(asStore(store), run);
    expect(terminalDivergence.available).toBeFalse();
    expect(terminalDivergence.reason).toBe("divergent");
  });

  test("rejects tampering of finalized context with recomputed checksum", async () => {
    const run = makeRun();
    const store = new MemoryStore(run, makeFacts(run));
    await ensureRunContext(asStore(store), run.id);
    const finalRun = makeRun({
      status: "succeeded",
      result: {
        baseCommit,
        baseRef: "refs/remotes/origin/dev",
        delivery: {
          state: "persisted",
          proof: {
            artifactPersisted: true,
            changesPresent: false,
            commitPersisted: false,
            bundlePersisted: false,
          },
        },
        cleanup: { allowed: true, reasons: [], worktreeRemoved: true },
      },
    });
    store.run = finalRun;
    store.facts = makeFacts(finalRun, {
      artifacts: [
        { kind: "report", path: "deliverable.md", checksum: "b".repeat(64) },
      ],
      delivery: {
        state: "persisted",
        proof: {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      },
      cleanup: { state: "cleaned", worktreeRemoved: true },
    });
    await packageTerminalContext(asStore(store), finalRun.id);
    expect((await inspectRunContext(asStore(store), finalRun)).available).toBeTrue();

    tamperArtifact(
      store,
      (context) => {
        context.delivery.state = "failed";
        context.cleanup.worktreeRemoved = false;
      },
      { updateEvents: true },
    );
    const tampered = await inspectRunContext(asStore(store), finalRun);
    expect(tampered.available).toBeFalse();
    expect(tampered.reason).toBe("divergent");
  });

  test("rejects non-canonical serialized content even with matching checksums", async () => {
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(store), run.id);
    const parsed = JSON.parse(store.artifact!.content!);
    const nonCanonical = JSON.stringify(parsed, null, 2);
    const checksum = runContextChecksum(nonCanonical);
    store.artifact = { ...store.artifact!, content: nonCanonical, checksum };
    store.events.find((event) => event.type === "context.packaged")!.data.checksum =
      checksum;
    const envelope = await inspectRunContext(asStore(store), run);
    expect(envelope.available).toBeFalse();
    expect(envelope.reason).toBe("invalid");
  });

  test("packages successor context with verifiable previous context summary", async () => {
    const previousRunId = "22222222-2222-4222-8222-222222222222";
    const previousRun = makeRun({
      id: previousRunId,
      status: "blocked",
      result: { reason: "capacity" },
      finishedAt: "2026-12-17T00:00:30.000Z",
    });
    const previousStore = new MemoryStore(
      previousRun,
      makeFacts(previousRun, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        artifacts: [
          {
            kind: "report",
            path: "deliverable.md",
            checksum: "b".repeat(64),
          },
        ],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(previousStore), previousRunId);
    const previousEnvelope = await inspectRunContext(
      asStore(previousStore),
      previousRun,
    );

    const run = makeRun({
      prompt: "read\n\nHuman response:\nContinue.",
      status: "running",
      previousRunId,
      lineageKind: "human-response",
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        previousRun: {
          runId: previousRunId,
          lineageKind: "human-response",
          status: "blocked",
          contextVersion: 1,
          contextChecksum: previousEnvelope.checksum!,
          baseCommit: null,
          deliveryState: "blocked",
          cleanupState: "unknown",
          artifactChecksums: [
            { kind: "report", checksum: "b".repeat(64) },
          ],
        },
      }),
      previousStore,
    );

    const envelope = await ensureRunContext(asStore(store), run.id);
    expect(envelope.available).toBeTrue();
    expect(envelope.context?.previousRun).toEqual({
      runId: previousRunId,
      lineageKind: "human-response",
      status: "blocked",
      contextVersion: 1,
      contextChecksum: previousEnvelope.checksum!,
      baseCommit: null,
      deliveryState: "blocked",
      cleanupState: "unknown",
      artifactChecksums: [{ kind: "report", checksum: "b".repeat(64) }],
    });
    const serialized = store.artifact!.content!;
    expect(serialized).not.toContain("transcript");
    expect(serialized).not.toContain("session");
    expect(serialized).not.toContain("messages");
  });

  test("refuses successor packaging when previous context is invalid", async () => {
    const previousRunId = "22222222-2222-4222-8222-222222222222";
    const modes = ["missing", "corrupt", "unsupported-version", "tampered"] as const;
    for (const mode of modes) {
      const previousRun = makeRun({
        id: previousRunId,
        status: "blocked",
        result: { reason: "capacity" },
        finishedAt: "2026-12-17T00:00:30.000Z",
      });
      const previousStore = new MemoryStore(
        previousRun,
        makeFacts(previousRun, {
          base: { ref: "refs/remotes/origin/dev", commit: null },
          attempts: [],
          delivery: { state: "blocked", proof: null },
          cleanup: { state: "unknown", worktreeRemoved: null },
        }),
      );
      await packageTerminalContext(asStore(previousStore), previousRunId);
      const previousEnvelope = await inspectRunContext(
        asStore(previousStore),
        previousRun,
      );
      if (mode === "missing") {
        previousStore.artifact = null;
      } else if (mode === "corrupt") {
        previousStore.artifact = {
          ...previousStore.artifact!,
          content: previousStore.artifact!.content! + " ",
        };
      } else if (mode === "unsupported-version") {
        const parsed = JSON.parse(previousStore.artifact!.content!);
        parsed.version = 2;
        const content = JSON.stringify(parsed);
        const checksum = runContextChecksum(content);
        previousStore.artifact = {
          ...previousStore.artifact!,
          content,
          checksum,
        };
        for (const event of previousStore.events) {
          if (event.type === "context.packaged") event.data.checksum = checksum;
        }
      } else {
        tamperArtifact(
          previousStore,
          (context) => {
            context.base.commit = "f".repeat(40);
          },
          { updateEvents: true },
        );
      }

      const run = makeRun({
        status: "running",
        previousRunId,
        lineageKind: "retry",
      });
      const store = new MemoryStore(
        run,
        makeFacts(run, {
          previousRun: {
            runId: previousRunId,
            lineageKind: "retry",
            status: "blocked",
            contextVersion: 1,
            contextChecksum: previousEnvelope.checksum!,
            baseCommit: null,
            deliveryState: "blocked",
            cleanupState: "unknown",
            artifactChecksums: [],
          },
        }),
        previousStore,
      );
      let error: unknown;
      try {
        await ensureRunContext(asStore(store), run.id);
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(ContextPackagingError);
      expect((error as ContextPackagingError).reason).toBe(
        "previous-context-unavailable",
      );
      expect(store.artifact).toBeNull();
      expect(
        store.events.some((event) => event.type === "context.packaged"),
      ).toBeFalse();
    }
  });

  test("rejects successor availability when previous context later diverges", async () => {
    const previousRunId = "22222222-2222-4222-8222-222222222222";
    const previousRun = makeRun({
      id: previousRunId,
      status: "blocked",
      result: { reason: "capacity" },
      finishedAt: "2026-12-17T00:00:30.000Z",
    });
    const previousStore = new MemoryStore(
      previousRun,
      makeFacts(previousRun, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(previousStore), previousRunId);
    const previousEnvelope = await inspectRunContext(
      asStore(previousStore),
      previousRun,
    );
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
      previousRunId,
      lineageKind: "retry",
      finishedAt: "2026-12-17T00:00:40.000Z",
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
        previousRun: {
          runId: previousRunId,
          lineageKind: "retry",
          status: "blocked",
          contextVersion: 1,
          contextChecksum: previousEnvelope.checksum!,
          baseCommit: null,
          deliveryState: "blocked",
          cleanupState: "unknown",
          artifactChecksums: [],
        },
      }),
      previousStore,
    );
    await packageTerminalContext(asStore(store), run.id);
    expect((await inspectRunContext(asStore(store), run)).available).toBeTrue();

    tamperArtifact(
      previousStore,
      (context) => {
        context.base.commit = "f".repeat(40);
      },
      { updateEvents: true },
    );
    const tamperedChecksum = previousStore.artifact!.checksum!;
    store.facts.previousRun = {
      ...store.facts.previousRun!,
      contextChecksum: tamperedChecksum,
    };
    tamperArtifact(
      store,
      (context) => {
        context.previousRun!.contextChecksum = tamperedChecksum;
      },
      { updateEvents: true },
    );
    expect(
      (await inspectRunContext(asStore(previousStore), previousRun)).reason,
    ).toBe("divergent");
    const envelope = await inspectRunContext(asStore(store), run);
    expect(envelope.available).toBeFalse();
    expect(envelope.reason).toBe("divergent");
  });

  test("rejects tampered previousRun summary with recomputed checksum", async () => {
    const previousRunId = "22222222-2222-4222-8222-222222222222";
    const previousRun = makeRun({
      id: previousRunId,
      status: "blocked",
      result: { reason: "capacity" },
      finishedAt: "2026-12-17T00:00:30.000Z",
    });
    const previousStore = new MemoryStore(
      previousRun,
      makeFacts(previousRun, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(previousStore), previousRunId);
    const previousEnvelope = await inspectRunContext(
      asStore(previousStore),
      previousRun,
    );
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
      previousRunId,
      lineageKind: "retry",
    });
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
        previousRun: {
          runId: previousRunId,
          lineageKind: "retry",
          status: "blocked",
          contextVersion: 1,
          contextChecksum: previousEnvelope.checksum!,
          baseCommit: null,
          deliveryState: "blocked",
          cleanupState: "unknown",
          artifactChecksums: [],
        },
      }),
      previousStore,
    );
    await packageTerminalContext(asStore(store), run.id);
    expect((await inspectRunContext(asStore(store), run)).available).toBeTrue();
    tamperArtifact(
      store,
      (context) => {
        context.previousRun!.status = "failed";
      },
      { updateEvents: true },
    );
    const envelope = await inspectRunContext(asStore(store), run);
    expect(envelope.available).toBeFalse();
    expect(envelope.reason).toBe("divergent");
  });
});

describe("orchestrator active snapshot integrity", () => {
  test("rejects tampering of non-terminal execution snapshot fields", async () => {
    const mutations: Array<{
      name: string;
      mutate: (context: RunContextV1) => void;
    }> = [
      {
        name: "attempts",
        mutate: (context) => {
          context.attempts = [
            {
              attempt: 9,
              model: "provider/evil",
              effort: "high",
              outcome: "selected",
              fallbackReason: null,
            },
          ];
        },
      },
      {
        name: "artifacts",
        mutate: (context) => {
          context.artifacts = [
            {
              kind: "report",
              path: "forged.md",
              checksum: "f".repeat(64),
            },
          ];
          context.recovery.references = [
            {
              kind: "artifact",
              artifactKind: "report",
              checksum: "f".repeat(64),
              path: "forged.md",
            },
          ];
        },
      },
      {
        name: "delivery",
        mutate: (context) => {
          context.delivery.state = "persisted";
          context.delivery.proof = {
            artifactPersisted: true,
            changesPresent: false,
            commitPersisted: false,
            bundlePersisted: false,
          };
        },
      },
      {
        name: "cleanup",
        mutate: (context) => {
          context.cleanup.state = "cleaned";
          context.cleanup.worktreeRemoved = true;
        },
      },
      {
        name: "recovery references",
        mutate: (context) => {
          context.recovery.references = [
            {
              kind: "recovery-area",
              artifactKind: null,
              checksum: null,
              path: "/tmp/forged",
            },
          ];
        },
      },
      {
        name: "truncated marker",
        mutate: (context) => {
          context.truncated.fields = ["attempts"];
        },
      },
    ];
    for (const entry of mutations) {
      const run = makeRun();
      const store = new MemoryStore(run, makeFacts(run));
      await ensureRunContext(asStore(store), run.id);
      expect((await inspectRunContext(asStore(store), run)).available).toBeTrue();
      tamperArtifact(store, entry.mutate, { updateEvents: true });
      const envelope = await inspectRunContext(asStore(store), run);
      expect(envelope.available).toBeFalse();
      expect(envelope.reason).toBe("divergent");
    }
  });

  test("rejects forged truncation markers that hide terminal facts", async () => {
    const run = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
      error: "no capacity",
    });
    const attempts = Array.from({ length: 20 }, (_, index) => ({
      attempt: index + 1,
      model: `provider/model-${index}-${"x".repeat(70)}`,
      effort: "low",
      outcome: index === 19 ? ("failed" as const) : ("failed" as const),
      fallbackReason: "timeout",
    }));
    const store = new MemoryStore(
      run,
      makeFacts(run, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts,
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    const options = { env: { FACTORY_RUN_CONTEXT_MAX_BYTES: "1800" } };
    const envelope = await packageTerminalContext(
      asStore(store),
      run.id,
      options,
    );
    expect(envelope?.available).toBeTrue();
    expect(envelope?.context?.truncated.fields).toContain("attempts");
    tamperArtifact(
      store,
      (context) => {
        context.attempts = [];
        context.truncated.fields = ["attempts"];
      },
      { updateEvents: true },
    );
    const tampered = await inspectRunContext(asStore(store), run, options);
    expect(tampered.available).toBeFalse();
    expect(tampered.available === false && tampered.reason).toBe("divergent");
  });
});

describe("orchestrator lifecycle history validation", () => {
  test("fails closed when lifecycle events are missing, malformed or break the previous checksum chain", async () => {
    const blockedRun = makeRun({
      status: "blocked",
      result: { reason: "capacity" },
    });
    const missingStore = new MemoryStore(
      blockedRun,
      makeFacts(blockedRun, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(missingStore), blockedRun.id);
    missingStore.events = missingStore.events.filter(
      (event) => event.type !== "context.packaged",
    );
    const missing = await inspectRunContext(asStore(missingStore), blockedRun);
    expect(missing.available).toBeFalse();
    expect(missing.available === false && missing.reason).toBe("divergent");

    const malformedStore = new MemoryStore(
      blockedRun,
      makeFacts(blockedRun, {
        base: { ref: "refs/remotes/origin/dev", commit: null },
        attempts: [],
        delivery: { state: "blocked", proof: null },
        cleanup: { state: "unknown", worktreeRemoved: null },
      }),
    );
    await packageTerminalContext(asStore(malformedStore), blockedRun.id);
    malformedStore.events.find(
      (event) => event.type === "context.packaged",
    )!.data.checksum = "not-a-checksum";
    const malformed = await inspectRunContext(
      asStore(malformedStore),
      blockedRun,
    );
    expect(malformed.available).toBeFalse();
    expect(malformed.available === false && malformed.reason).toBe("divergent");

    const run = makeRun();
    const chainStore = new MemoryStore(run, makeFacts(run));
    await ensureRunContext(asStore(chainStore), run.id);
    const finalRun = makeRun({
      status: "succeeded",
      result: {
        baseCommit,
        baseRef: "refs/remotes/origin/dev",
        delivery: {
          state: "persisted",
          proof: {
            artifactPersisted: true,
            changesPresent: false,
            commitPersisted: false,
            bundlePersisted: false,
          },
        },
        cleanup: { allowed: true, reasons: [], worktreeRemoved: true },
      },
    });
    chainStore.run = finalRun;
    chainStore.facts = makeFacts(finalRun, {
      delivery: {
        state: "persisted",
        proof: {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      },
      cleanup: { state: "cleaned", worktreeRemoved: true },
    });
    await packageTerminalContext(asStore(chainStore), finalRun.id);
    expect(
      (await inspectRunContext(asStore(chainStore), finalRun)).available,
    ).toBeTrue();
    chainStore.events.find(
      (event) => event.type === "context.finalized",
    )!.data.previousChecksum = "f".repeat(64);
    const brokenChain = await inspectRunContext(
      asStore(chainStore),
      finalRun,
    );
    expect(brokenChain.available).toBeFalse();
    expect(brokenChain.available === false && brokenChain.reason).toBe(
      "divergent",
    );
  });
});

describe("orchestrator typed packaging error reasons", () => {
  test("maps typed store and domain errors without message matching", () => {
    expect(
      safeContextReason(new StoreError("context-conflict", "different text")),
    ).toBe("context-conflict");
    expect(
      safeContextReason(
        new StoreError("previous-context-unavailable", "different text"),
      ),
    ).toBe("previous-context-unavailable");
    expect(
      safeContextReason(new RunContextError("too-large", "different text")),
    ).toBe("too-large");
    expect(safeContextReason(new Error("random"))).toBe("packaging-failed");
  });
});
