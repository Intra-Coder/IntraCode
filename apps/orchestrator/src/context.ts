import {
  DEFAULT_RUN_CONTEXT_MAX_BYTES,
  RunContextError,
  isGitCommitSha,
  isPlainObject,
  isTerminalRunStatus,
  buildRunContext,
  deriveRunContextCleanup,
  deriveRunContextDelivery,
  matchesRunContext,
  matchesRunContextExecutionSnapshot,
  runContextChecksum,
  serializeRunContext,
  verifyRunContext,
  type RunContextAvailabilityReason,
  type RunContextEnvelope,
  type RunContextInput,
  type RunContextSummary,
  type RunContextV1,
  type RunStatus,
} from "@software-factory/core";
import {
  StoreError,
  type FactoryStore,
  type RunContextArtifactRecord,
  type RunRecord,
} from "@software-factory/store";

export type {
  RunContextAvailabilityReason,
  RunContextEnvelope,
  RunContextSummary,
} from "@software-factory/core";

export type ContextPackagingFailureReason =
  | RunContextAvailabilityReason
  | RunContextError["reason"]
  | "previous-context-unavailable"
  | "context-conflict"
  | "packaging-failed";

export class ContextPackagingError extends Error {
  readonly reason: ContextPackagingFailureReason;

  constructor(reason: ContextPackagingFailureReason) {
    super(`run context ${reason}`);
    this.name = "ContextPackagingError";
    this.reason = reason;
  }
}

export interface ContextOptions {
  maxBytes?: number;
  env?: Record<string, string | undefined>;
}

export function configuredMaxBytes(
  raw: string | undefined = process.env.FACTORY_RUN_CONTEXT_MAX_BYTES,
): number {
  if (raw === undefined || raw === "") return DEFAULT_RUN_CONTEXT_MAX_BYTES;
  const parsed = Number(raw);
  if (Number.isSafeInteger(parsed) && parsed > 0) return parsed;
  throw new RunContextError(
    "invalid",
    "FACTORY_RUN_CONTEXT_MAX_BYTES must be a positive integer",
  );
}

function storedMaxBytes(
  artifact: RunContextArtifactRecord | null,
): number | undefined {
  if (!artifact) return undefined;
  const raw = artifact.metadata?.maxBytes;
  return typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0
    ? raw
    : undefined;
}

function resolveMaxBytes(
  options: ContextOptions,
  persistedMaxBytes?: number,
): number {
  if (options.maxBytes !== undefined) {
    if (!Number.isSafeInteger(options.maxBytes) || options.maxBytes <= 0) {
      throw new RunContextError(
        "invalid",
        "maxBytes must be a positive integer",
      );
    }
    return options.maxBytes;
  }
  let environmentValue: number | undefined;
  if (options.env !== undefined) {
    if (
      Object.prototype.hasOwnProperty.call(
        options.env,
        "FACTORY_RUN_CONTEXT_MAX_BYTES",
      )
    ) {
      environmentValue = configuredMaxBytes(
        options.env.FACTORY_RUN_CONTEXT_MAX_BYTES,
      );
    }
  } else {
    environmentValue = configuredMaxBytes(
      process.env.FACTORY_RUN_CONTEXT_MAX_BYTES,
    );
  }
  if (persistedMaxBytes !== undefined) return persistedMaxBytes;
  return environmentValue ?? DEFAULT_RUN_CONTEXT_MAX_BYTES;
}

export function summarizeRunContext(
  envelope: RunContextEnvelope,
): RunContextSummary {
  return {
    available: envelope.available,
    ...(envelope.version !== undefined ? { version: envelope.version } : {}),
    ...(envelope.checksum !== undefined
      ? { checksum: envelope.checksum }
      : {}),
    ...(envelope.reason !== undefined ? { reason: envelope.reason } : {}),
    ...(envelope.finalized !== undefined
      ? { finalized: envelope.finalized }
      : {}),
    ...(envelope.executionChecksum !== undefined
      ? { executionChecksum: envelope.executionChecksum }
      : {}),
  };
}

function verificationAvailabilityReason(
  reason: string,
): RunContextAvailabilityReason {
  if (reason === "checksum-mismatch") return "corrupt";
  if (reason === "missing-field") return "invalid";
  if (reason === "forbidden-content") return "forbidden-content";
  if (reason === "unsupported-version") return "unsupported-version";
  return "invalid";
}

function envelopeForUnavailableVerification(
  runId: string,
  artifactContent: string,
  artifactChecksum: string,
  reason: string,
): RunContextEnvelope {
  const mapped = verificationAvailabilityReason(reason);
  let declaredVersion: number | undefined;
  if (reason === "unsupported-version") {
    try {
      const parsed = JSON.parse(artifactContent) as { version?: unknown };
      if (typeof parsed.version === "number" && Number.isInteger(parsed.version))
        declaredVersion = parsed.version;
    } catch {
      // Invalid JSON is already reported by verification.
    }
  }
  return {
    runId,
    available: false,
    ...(declaredVersion !== undefined ? { version: declaredVersion } : {}),
    ...(reason === "unsupported-version"
      ? { checksum: artifactChecksum }
      : {}),
    reason: mapped,
  };
}

function divergentEnvelope(
  runId: string,
  checksum?: string,
): RunContextEnvelope {
  return {
    runId,
    available: false,
    ...(checksum !== undefined ? { checksum } : {}),
    reason: "divergent",
  };
}

async function inspectRunContextInternal(
  store: FactoryStore,
  run: RunRecord,
  options: ContextOptions & { allowTerminalSnapshot?: boolean } = {},
  visited: Set<string> = new Set(),
): Promise<RunContextEnvelope> {
  if (visited.has(run.id)) return divergentEnvelope(run.id);
  visited.add(run.id);
  const artifact = await store.getRunContextArtifact(run.id);
  if (!artifact) {
    return { runId: run.id, available: false, reason: "missing" };
  }
  if (
    typeof artifact.content !== "string" ||
    !artifact.content ||
    typeof artifact.checksum !== "string"
  ) {
    return { runId: run.id, available: false, reason: "corrupt" };
  }
  const verification = verifyRunContext(artifact.content, artifact.checksum);
  if (!verification.ok) {
    return envelopeForUnavailableVerification(
      run.id,
      artifact.content,
      artifact.checksum,
      verification.reason,
    );
  }
  const context = verification.value;
  const actualChecksum = runContextChecksum(artifact.content);
  const lifecycle = await store.getRunContextLifecycle(run.id);
  if (lifecycle.malformed === true)
    return divergentEnvelope(run.id, actualChecksum);
  const packagedChecksum = lifecycle.packagedChecksum?.toLowerCase() ?? null;
  const finalizedChecksum = lifecycle.finalizedChecksum?.toLowerCase() ?? null;
  const finalizedEventSeen =
    lifecycle.finalizedEvent === true || lifecycle.finalized === true;
  if (packagedChecksum === null)
    return divergentEnvelope(run.id, actualChecksum);
  const finalized = finalizedChecksum !== null;
  if (finalized || finalizedEventSeen) {
    if (finalizedChecksum === null || !finalized)
      return divergentEnvelope(run.id, actualChecksum);
    const previousChecksum = lifecycle.previousChecksum?.toLowerCase() ?? null;
    if (previousChecksum === null || previousChecksum !== packagedChecksum)
      return divergentEnvelope(run.id, actualChecksum);
    if (actualChecksum !== finalizedChecksum)
      return divergentEnvelope(run.id, actualChecksum);
  } else {
    if (
      lifecycle.previousChecksum !== null &&
      lifecycle.previousChecksum !== undefined
    )
      return divergentEnvelope(run.id, actualChecksum);
    if (actualChecksum !== packagedChecksum)
      return divergentEnvelope(run.id, actualChecksum);
  }

  const terminal = isTerminalRunStatus(run.status);
  if (finalized && !terminal)
    return divergentEnvelope(run.id, actualChecksum);
  if (
    lifecycle.packagedArtifactId !== undefined &&
    lifecycle.packagedArtifactId !== null &&
    lifecycle.packagedArtifactId !== artifact.id
  )
    return divergentEnvelope(run.id, actualChecksum);
  if (
    lifecycle.packagedVersion !== undefined &&
    lifecycle.packagedVersion !== null &&
    lifecycle.packagedVersion !== context.version
  )
    return divergentEnvelope(run.id, actualChecksum);
  if (
    lifecycle.packagedBytes !== undefined &&
    lifecycle.packagedBytes !== null &&
    !finalized &&
    lifecycle.packagedBytes !==
      new TextEncoder().encode(artifact.content).length
  )
    return divergentEnvelope(run.id, actualChecksum);
  if (
    finalized &&
    ((lifecycle.finalizedArtifactId !== undefined &&
      lifecycle.finalizedArtifactId !== null &&
      lifecycle.finalizedArtifactId !== artifact.id) ||
      (lifecycle.finalizedVersion !== undefined &&
        lifecycle.finalizedVersion !== null &&
        lifecycle.finalizedVersion !== context.version) ||
      (lifecycle.finalizedBytes !== undefined &&
        lifecycle.finalizedBytes !== null &&
        lifecycle.finalizedBytes !==
          new TextEncoder().encode(artifact.content).length))
  )
    return divergentEnvelope(run.id, actualChecksum);

  if (run.previousRunId) {
    const previousRun = await store.getRun(run.previousRunId);
    if (!previousRun) return divergentEnvelope(run.id, actualChecksum);
    const previous = await inspectRunContextInternal(
      store,
      previousRun,
      { env: options.env },
      visited,
    );
    if (!previous.available)
      return divergentEnvelope(run.id, actualChecksum);
  }

  let maxBytes: number;
  try {
    maxBytes = resolveMaxBytes(options, storedMaxBytes(artifact));
  } catch {
    return {
      runId: run.id,
      available: false,
      checksum: actualChecksum,
      reason: "invalid",
    };
  }

  const buildExpected = async (
    facts: RunContextInput,
  ): Promise<RunContextV1> =>
    buildRunContext(facts, { maxBytes });

  let matches = false;
  try {
    if (finalized || (terminal && !options.allowTerminalSnapshot)) {
      const facts = await store.getRunContextFacts(run.id);
      const expected = await buildExpected(facts);
      matches = matchesRunContext(context, expected);
    } else if (options.allowTerminalSnapshot) {
      const packagingStore = store as FactoryStore & {
        getRunContextPackagingFacts?: (id: string) => Promise<RunContextInput>;
      };
      if (typeof packagingStore.getRunContextPackagingFacts === "function") {
        try {
          const facts = await store.getRunContextPackagingFacts(run.id);
          const expected = await buildExpected(facts);
          matches = matchesRunContext(context, expected);
        } catch (error) {
          if (error instanceof StoreError) {
            if (error.code === "previous-context-unavailable")
              return divergentEnvelope(run.id, actualChecksum);
            if (error.code === "context-missing")
              return divergentEnvelope(run.id, actualChecksum);
            throw error;
          }
          throw error;
        }
      } else {
        const facts = await store.getRunContextFacts(run.id);
        const expectedFinal = await buildExpected(facts);
        matches = matchesRunContextExecutionSnapshot(context, expectedFinal);
      }
    } else {
      const packagingStore = store as FactoryStore & {
        getRunContextPackagingFacts?: (id: string) => Promise<RunContextInput>;
      };
      if (typeof packagingStore.getRunContextPackagingFacts === "function") {
        const facts = await store.getRunContextPackagingFacts(run.id);
        const expected = await buildExpected(facts);
        matches = matchesRunContext(context, expected);
      } else {
        const facts = await store.getRunContextFacts(run.id);
        const expected = await buildExpected(facts);
        matches = matchesRunContext(context, expected);
      }
    }
  } catch (error) {
    if (error instanceof StoreError) {
      if (error.code === "previous-context-unavailable")
        return divergentEnvelope(run.id, actualChecksum);
      throw error;
    }
    if (error instanceof RunContextError) {
      return {
        runId: run.id,
        available: false,
        reason: verificationAvailabilityReason(error.reason),
      };
    }
    throw error;
  }

  if (!matches) return divergentEnvelope(run.id, actualChecksum);

  const executionChecksum =
    lifecycle.packagedChecksum ?? lifecycle.previousChecksum ?? undefined;
  return {
    runId: run.id,
    available: true,
    version: context.version,
    checksum: actualChecksum,
    content: artifact.content,
    context,
    finalized,
    ...(executionChecksum !== undefined ? { executionChecksum } : {}),
  };
}

export async function inspectRunContext(
  store: FactoryStore,
  run: RunRecord,
  options: ContextOptions = {},
): Promise<RunContextEnvelope> {
  return inspectRunContextInternal(store, run, options);
}

export function authorizeContextDelivery(
  run: RunRecord,
  runnerId: string | null,
): "forbidden" | null {
  if (runnerId === null) return null;
  return run.assignedRunner === runnerId ? null : "forbidden";
}

export function safeContextReason(error: unknown): string {
  if (error instanceof ContextPackagingError) return error.reason;
  if (error instanceof RunContextError) return error.reason;
  if (error instanceof StoreError) {
    switch (error.code) {
      case "previous-context-unavailable":
        return "previous-context-unavailable";
      case "context-conflict":
      case "context-already-finalized":
        return "context-conflict";
      case "context-missing":
        return "missing";
      case "context-rejected":
        return "invalid";
      default:
        return "packaging-failed";
    }
  }
  return "packaging-failed";
}

function requireAvailable(envelope: RunContextEnvelope): RunContextEnvelope {
  if (envelope.available) return envelope;
  throw new ContextPackagingError(envelope.reason ?? "invalid");
}

export async function ensureRunContext(
  store: FactoryStore,
  runId: string,
  options: ContextOptions = {},
): Promise<RunContextEnvelope> {
  const run = await store.getRun(runId);
  if (!run) throw new ContextPackagingError("invalid");
  const [existing, lifecycle] = await Promise.all([
    store.getRunContextArtifact(runId),
    store.getRunContextLifecycle(runId),
  ]);
  if (
    existing ||
    lifecycle.packagedChecksum !== null ||
    lifecycle.packagedEvent === true ||
    lifecycle.malformed === true ||
    lifecycle.finalized === true
  ) {
    return requireAvailable(await inspectRunContext(store, run, options));
  }
  if (run.previousRunId) {
    const previousRun = await store.getRun(run.previousRunId);
    if (!previousRun)
      throw new ContextPackagingError("previous-context-unavailable");
    const previous = await inspectRunContext(store, previousRun, {
      env: options.env,
    });
    if (!previous.available)
      throw new ContextPackagingError("previous-context-unavailable");
  }
  let maxBytes: number;
  try {
    maxBytes = resolveMaxBytes(options);
  } catch {
    throw new ContextPackagingError("invalid");
  }
  const facts = await store.getRunContextFacts(runId);
  const context = buildRunContext(facts, { maxBytes });
  const content = serializeRunContext(context);
  const checksum = runContextChecksum(content);
  await store.persistRunContext(runId, {
    content,
    checksum,
    version: context.version,
    maxBytes,
    packagedStatus: run.status,
  });
  return requireAvailable(
    await inspectRunContext(store, run, { ...options, maxBytes }),
  );
}

export async function finalizeRunContext(
  store: FactoryStore,
  runId: string,
  options: ContextOptions = {},
): Promise<RunContextEnvelope> {
  const run = await store.getRun(runId);
  if (!run) throw new ContextPackagingError("invalid");
  const [artifact, lifecycle] = await Promise.all([
    store.getRunContextArtifact(runId),
    store.getRunContextLifecycle(runId),
  ]);
  if (
    !artifact &&
    lifecycle.packagedChecksum === null &&
    lifecycle.packagedEvent !== true &&
    lifecycle.malformed !== true &&
    lifecycle.finalized !== true
  ) {
    return ensureRunContext(store, runId, options);
  }
  if (!artifact) throw new ContextPackagingError("missing");
  if (lifecycle.finalizedChecksum !== null) {
    return requireAvailable(await inspectRunContext(store, run, options));
  }
  const persistedMaxBytes = storedMaxBytes(artifact);
  let maxBytes: number;
  try {
    maxBytes = resolveMaxBytes(options, persistedMaxBytes);
  } catch {
    throw new ContextPackagingError("invalid");
  }
  const snapshot = await inspectRunContextInternal(store, run, {
    ...options,
    maxBytes,
    allowTerminalSnapshot: true,
  });
  if (!snapshot.available) {
    throw new ContextPackagingError(snapshot.reason ?? "invalid");
  }
  const facts = await store.getRunContextFacts(runId);
  const context = buildRunContext(facts, { maxBytes });
  const content = serializeRunContext(context);
  const checksum = runContextChecksum(content);
  await store.finalizeRunContext(runId, {
    content,
    checksum,
    version: context.version,
    previousChecksum: snapshot.checksum!,
    maxBytes,
  });
  return requireAvailable(
    await inspectRunContext(store, run, { ...options, maxBytes }),
  );
}

export interface TerminalRunTransition {
  status: RunStatus;
  result?: Record<string, unknown>;
  error?: string;
}

export interface PreparedTerminalRunContext {
  mode: "persist" | "finalize";
  content: string;
  checksum: string;
  version: number;
  previousChecksum?: string;
  maxBytes: number;
  envelope: RunContextEnvelope;
}

async function prospectiveTerminalFacts(
  store: FactoryStore,
  run: RunRecord,
  transition: TerminalRunTransition,
): Promise<RunContextInput> {
  const facts = await store.getRunContextFacts(run.id);
  const attempts = (facts.attempts ?? []).map((attempt) => ({ ...attempt }));
  if (attempts.length > 0) {
    const last = attempts[attempts.length - 1]!;
    if (last.outcome === null || last.outcome === "selected") {
      if (transition.status === "succeeded") {
        attempts[attempts.length - 1] = { ...last, outcome: "succeeded" };
      } else if (transition.status !== "running") {
        attempts[attempts.length - 1] = { ...last, outcome: null };
      }
    }
  }
  const result = transition.result ?? run.result;
  const projectionRun = { status: transition.status, result };
  return {
    ...facts,
    attempts,
    delivery: deriveRunContextDelivery(projectionRun, facts.artifacts ?? []),
    cleanup: deriveRunContextCleanup(projectionRun),
  };
}

export async function prepareTerminalRunContext(
  store: FactoryStore,
  runId: string,
  transition: TerminalRunTransition,
  options: ContextOptions = {},
): Promise<PreparedTerminalRunContext> {
  const run = await store.getRun(runId);
  if (!run) throw new ContextPackagingError("invalid");
  const [artifact, lifecycle] = await Promise.all([
    store.getRunContextArtifact(runId),
    store.getRunContextLifecycle(runId),
  ]);
  const persistedMaxBytes = storedMaxBytes(artifact);
  let maxBytes: number;
  try {
    maxBytes = resolveMaxBytes(options, persistedMaxBytes);
  } catch {
    throw new ContextPackagingError("invalid");
  }
  const hasPackaged =
    artifact !== null ||
    lifecycle.packagedChecksum !== null ||
    lifecycle.packagedEvent === true ||
    lifecycle.malformed === true ||
    lifecycle.finalized === true;
  let mode: "persist" | "finalize" = "persist";
  let previousChecksum: string | undefined;
  if (hasPackaged) {
    if (!artifact) throw new ContextPackagingError("missing");
    const snapshot = await inspectRunContextInternal(store, run, {
      ...options,
      maxBytes,
      allowTerminalSnapshot: true,
    });
    if (!snapshot.available) {
      throw new ContextPackagingError(snapshot.reason ?? "invalid");
    }
    mode = "finalize";
    previousChecksum = snapshot.checksum!;
  }
  const facts = await prospectiveTerminalFacts(store, run, transition);
  let context: RunContextV1;
  try {
    context = buildRunContext(facts, { maxBytes });
  } catch (error) {
    if (error instanceof RunContextError) {
      throw new ContextPackagingError(
        error.reason === "checksum-mismatch" ? "invalid" : error.reason,
      );
    }
    throw error;
  }
  const content = serializeRunContext(context);
  const checksum = runContextChecksum(content);
  return {
    mode,
    content,
    checksum,
    version: context.version,
    ...(previousChecksum !== undefined ? { previousChecksum } : {}),
    maxBytes,
    envelope: {
      runId,
      available: true,
      version: context.version,
      checksum,
      content,
      context,
      finalized: mode === "finalize",
      ...(previousChecksum !== undefined
        ? { executionChecksum: previousChecksum }
        : {}),
    },
  };
}

export async function recordContextPackagingFailure(
  store: FactoryStore,
  runId: string,
  error: unknown,
): Promise<void> {
  try {
    await store.addEvent(runId, "context.packaging_failed", {
      reason: safeContextReason(error),
    });
  } catch {
    console.error("[orchestrator] context packaging failed");
  }
}

export async function packageTerminalContext(
  store: FactoryStore,
  runId: string,
  options: ContextOptions = {},
): Promise<RunContextEnvelope | null> {
  try {
    return await finalizeRunContext(store, runId, options);
  } catch (error) {
    await recordContextPackagingFailure(store, runId, error);
    return null;
  }
}

/**
 * Completes the terminal context of a Run whose packaging was interrupted
 * after the terminal transition (for example a Run the reservations blocked
 * while the Orchestrator restarted or the database failed). Only two pending
 * states qualify, and both go through the normal terminal path, so a context
 * that was persisted is never recreated:
 * - a Run that never executed (no base commit) and has nothing persisted (no
 *   artifact, no lifecycle event): package its terminal context;
 * - execution snapshot packaged while active and never finalized: finalize it
 *   after verifying the snapshot against the packaging-time facts.
 * Returns the fresh envelope, or null when nothing was pending.
 */
export async function completePendingTerminalContext(
  store: FactoryStore,
  run: RunRecord,
  envelope: RunContextEnvelope,
  options: ContextOptions = {},
): Promise<RunContextEnvelope | null> {
  if (envelope.available || !isTerminalRunStatus(run.status)) return null;
  const result = isPlainObject(run.result) ? run.result : {};
  const executed =
    isGitCommitSha(run.baseSnapshot?.commit) ||
    isGitCommitSha(result.baseCommit);
  const [artifact, lifecycle] = await Promise.all([
    store.getRunContextArtifact(run.id),
    store.getRunContextLifecycle(run.id),
  ]);
  if (
    lifecycle.malformed === true ||
    lifecycle.finalized === true ||
    lifecycle.finalizedEvent === true ||
    lifecycle.finalizedChecksum !== null
  )
    return null;
  const packagedHistory =
    lifecycle.packagedChecksum !== null || lifecycle.packagedEvent === true;
  const neverPackaged =
    envelope.reason === "missing" &&
    artifact === null &&
    !packagedHistory &&
    !executed;
  const packagedStatus = artifact?.metadata?.packagedStatus;
  const unfinalizedSnapshot =
    envelope.reason === "divergent" &&
    artifact !== null &&
    lifecycle.packagedChecksum !== null &&
    typeof packagedStatus === "string" &&
    !isTerminalRunStatus(packagedStatus as RunStatus);
  if (!neverPackaged && !unfinalizedSnapshot) return null;
  await packageTerminalContext(store, run.id, options);
  return inspectRunContext(store, run, options);
}

/**
 * Inspects a blocked Run's context before retry or human response. When the
 * terminal packaging was interrupted after the block (restart, transient
 * failure), it completes that packaging first instead of refusing forever.
 */
export async function inspectBlockedRunContext(
  store: FactoryStore,
  run: RunRecord,
  options: ContextOptions = {},
): Promise<RunContextEnvelope> {
  const envelope = await inspectRunContext(store, run, options);
  return (
    (await completePendingTerminalContext(store, run, envelope, options)) ??
    envelope
  );
}
