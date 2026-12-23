import {
  DecisionModelAdapterError,
  buildDecisionObservationCleanup,
  buildDecisionObservationEffectiveChoice,
  buildDecisionObservationInput,
  buildDecisionObservationOutcome,
  buildDecisionObservationPolicy,
  decisionDefinitionFromRecord,
  decisionModelInputChecksum,
  evaluateDecisionModel,
  evaluateDecisionObservationAgreement,
  isPlainObject,
  isTerminalRunStatus,
  normalizeDecisionModelCost,
  parseDecisionActivationConfig,
  parseDecisionObservationConfig,
  redactSensitiveText,
  resolveDecisionActivationSelection,
  summarizeDecisionObservationMetrics,
  type DecisionActivationConfig,
  type DecisionModelAdapter,
  type DecisionModelAlternative,
  type DecisionModelCost,
  type DecisionModelDefinition,
  type DecisionModelFailure,
  type DecisionModelInput,
  type DecisionModelRecommendation,
  type DecisionModelReference,
  type DecisionModelRequest,
  type DecisionModelThreshold,
  type DecisionObservationEffectiveChoice,
  type DecisionObservationMetrics,
  type DecisionObservationPolicy,
  type DecisionObservationRecord,
  type DecisionObservationRunFactsInput,
  type DecisionObservationStatus,
  type ModelEffort,
  type ModelTier,
  type RunRequirements,
  type RunStatus,
  type TaskKind,
  type TicketClassification,
} from "@software-factory/core";
import {
  parseDecisionModelCostPerCallUsd,
  resolveDecisionModelAdapter,
  type DecisionModelAdapterFactoryOptions,
} from "@software-factory/decisions";
import type {
  DecisionDefinitionRecord,
  DecisionObservationListOptions,
  FactoryStore,
  RunRecord,
} from "@software-factory/store";

export interface DecisionObservationRuntimeOptions {
  decisionModelAdapter?: DecisionModelAdapter | null;
  decisionModelAdapterError?: string | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface PrepareActiveDecisionInput {
  project: {
    id: string;
    name: string;
    baseBranch: string;
    policy: Record<string, unknown>;
    decisionActivation: DecisionActivationConfig;
  };
  run: {
    id: string;
    ticketRef: string;
    prompt: string;
    task: TaskKind;
    status: RunStatus;
    priority: number;
    modelTier: ModelTier;
    requirements: RunRequirements;
    labels?: string[] | null;
    baseRef?: string | null;
    baseCommit?: string | null;
  };
  classification: TicketClassification;
  explicitModelTier?: boolean;
}

export interface ActiveDecisionOutcome {
  mode: "active";
  activation: DecisionActivationConfig;
  definition: DecisionModelDefinition | null;
  input: DecisionModelInput | null;
  inputChecksum: string | null;
  policy: DecisionObservationPolicy | null;
  alternatives: DecisionModelAlternative[];
  status: "recommended" | "fallback";
  model: DecisionModelReference | null;
  recommendation: DecisionModelRecommendation | null;
  failure: DecisionModelFailure | null;
  latencyMs: number;
  cost: DecisionModelCost | null;
  applied: boolean;
  classification: TicketClassification;
  modelTier: ModelTier;
  effort: ModelEffort;
  effectiveChoice: DecisionObservationEffectiveChoice;
}

export interface DecisionObservationRuntime {
  readonly knownSecrets: readonly string[];
  prepareActive(
    input: PrepareActiveDecisionInput,
  ): Promise<ActiveDecisionOutcome | null>;
  recordActiveRun(
    run: RunRecord,
    outcome: ActiveDecisionOutcome,
  ): Promise<void>;
  start(run: RunRecord): Promise<DecisionObservationRecord | null>;
  startForRunId(runId: string): Promise<DecisionObservationRecord | null>;
  refresh(
    run: RunRecord,
    options?: { cleanupEvent?: unknown },
  ): Promise<DecisionObservationRecord | null>;
  refreshForRunId(
    runId: string,
    options?: { cleanupEvent?: unknown },
  ): Promise<DecisionObservationRecord | null>;
  list(
    options?: DecisionObservationListOptions,
  ): Promise<DecisionObservationRecord[]>;
  metrics(options?: {
    projectId?: string;
    definitionId?: string;
    modelId?: string;
  }): Promise<DecisionObservationMetrics>;
}

const SECRET_ENV_KEYS = [
  "FACTORY_GITHUB_TOKEN",
  "FACTORY_DECISION_MODEL_API_KEY",
  "FACTORY_JEV_API_KEY",
  "FACTORY_JEV_DECISION_MODEL_API_KEY",
  "FACTORY_OPENAI_API_KEY",
  "FACTORY_OPENAI_DECISIONS_API_KEY",
  "FACTORY_GEMINI_API_KEY",
  "FACTORY_GEMINI_DECISIONS_API_KEY",
  "FACTORY_GEMINI_DECISION_MODEL_API_KEY",
] as const;

export function collectDecisionObservationSecrets(
  env: Record<string, string | undefined>,
  extra: readonly (string | null | undefined)[] = [],
): string[] {
  const values = [
    ...SECRET_ENV_KEYS.map((key) => env[key]),
    ...extra,
  ].filter(
    (value): value is string =>
      typeof value === "string" && value.trim().length > 0,
  );
  return [...new Set(values)];
}

export function createEnvFixtureSelect(
  env: Record<string, string | undefined>,
) {
  const configuredAlternative =
    env.FACTORY_DECISION_MODEL_FIXTURE_ALTERNATIVE?.trim() || null;
  const rawConfidence = Number(
    env.FACTORY_DECISION_MODEL_FIXTURE_CONFIDENCE ?? "0.8",
  );
  const confidence =
    Number.isFinite(rawConfidence) &&
    rawConfidence >= 0 &&
    rawConfidence <= 1
      ? rawConfidence
      : 0.8;
  const rawDelayMs = Number(
    env.FACTORY_DECISION_MODEL_FIXTURE_DELAY_MS ?? "0",
  );
  const delayMs =
    Number.isFinite(rawDelayMs) && rawDelayMs > 0
      ? Math.min(Math.floor(rawDelayMs), 10_000)
      : 0;
  const justification =
    env.FACTORY_DECISION_MODEL_FIXTURE_JUSTIFICATION?.trim() ||
    "Recomendação de fixture em Modo de observação.";
  return async (request: DecisionModelRequest) => {
    const delay = async () => {
      if (delayMs > 0) await Bun.sleep(delayMs);
    };
    // Fixture failure triggers are keyed from the sanitized ticket ref; the
    // adapter fills definition/model identity after select returns.
    const ticketRef = String(request.input?.ticket?.ref ?? "").toLowerCase();
    if (ticketRef.includes("fail-timeout")) {
      await delay();
      throw new DecisionModelAdapterError({
        reason: "timeout",
        message: "fixture decision model timed out",
        retryable: true,
      });
    }
    if (ticketRef.includes("fail-unavailable")) {
      await delay();
      throw new DecisionModelAdapterError({
        reason: "unavailable",
        message: "fixture decision model unavailable",
        retryable: true,
      });
    }
    if (ticketRef.includes("fail-api-error")) {
      await delay();
      throw new DecisionModelAdapterError({
        reason: "api-error",
        message: "fixture decision model api error",
        status: 500,
        retryable: true,
      });
    }
    if (ticketRef.includes("fail-invalid")) {
      await delay();
      return {
        recommendedAlternative: "not-a-valid-alternative",
        confidence,
        justification,
      };
    }
    if (delayMs > 0) await delay();
    const alternative =
      configuredAlternative ??
      request.definition.alternatives[0]?.id ??
      "unknown";
    return {
      recommendedAlternative: alternative,
      confidence,
      justification,
    };
  };
}

function adapterDeclaredCost(
  adapter: DecisionModelAdapter | null,
  fallback: DecisionModelCost | null,
): DecisionModelCost | null {
  if (!adapter) return null;
  const cost = normalizeDecisionModelCost(adapter.cost);
  if (cost) return cost;
  if (
    typeof adapter.costPerCallUsd === "number" &&
    Number.isFinite(adapter.costPerCallUsd) &&
    adapter.costPerCallUsd >= 0
  ) {
    return { amount: adapter.costPerCallUsd, currency: "USD" };
  }
  return fallback;
}

function resolveAdapter(
  env: Record<string, string | undefined>,
  options: DecisionObservationRuntimeOptions,
  knownSecrets: readonly string[],
): {
  adapter: DecisionModelAdapter | null;
  error: string | null;
  cost: DecisionModelCost | null;
} {
  const parsedCost = parseDecisionModelCostPerCallUsd(
    env.FACTORY_DECISION_MODEL_COST_PER_CALL_USD,
  );
  const envCost =
    parsedCost.ok && parsedCost.value !== null
      ? { amount: parsedCost.value, currency: "USD" }
      : null;
  if (options.decisionModelAdapter !== undefined) {
    const adapter = options.decisionModelAdapter;
    return {
      adapter,
      error: options.decisionModelAdapterError ?? null,
      cost: adapterDeclaredCost(adapter, envCost),
    };
  }
  const costRaw =
    env.FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT !== undefined
      ? {
          amount: Number(env.FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT),
          currency:
            env.FACTORY_DECISION_MODEL_FIXTURE_COST_CURRENCY ?? "USD",
        }
      : null;
  const fixtureCost = normalizeDecisionModelCost(costRaw);
  const factoryOptions: DecisionModelAdapterFactoryOptions = {
    knownSecrets,
    ...(parsedCost.ok && parsedCost.value !== null
      ? { costPerCallUsd: parsedCost.value }
      : {}),
    fixture: {
      select: createEnvFixtureSelect(env),
      ...(fixtureCost ? { cost: fixtureCost } : {}),
    },
  };
  const resolution = resolveDecisionModelAdapter(env, factoryOptions);
  if (!resolution.ok) {
    return {
      adapter: null,
      error: "decision model adapter configuration unavailable",
      cost: null,
    };
  }
  return {
    adapter: resolution.adapter,
    error: null,
    cost: adapterDeclaredCost(resolution.adapter, envCost),
  };
}

function recordToDefinition(
  record: DecisionDefinitionRecord,
): DecisionModelDefinition {
  return decisionDefinitionFromRecord(record);
}

function runBaseFacts(run: RunRecord): {
  baseRef: string | null;
  baseCommit: string | null;
} {
  const result = isPlainObject(run.result) ? run.result : {};
  const baseRef =
    run.baseSnapshot?.ref ??
    (typeof result.baseRef === "string" && result.baseRef.length > 0
      ? result.baseRef
      : null);
  const baseCommit =
    run.baseSnapshot?.commit ??
    (typeof result.baseCommit === "string" &&
    /^[a-f0-9]{40}$/.test(result.baseCommit)
      ? result.baseCommit
      : null);
  return { baseRef, baseCommit };
}

function sanitizeFailure(
  failure: DecisionModelFailure,
  knownSecrets: readonly string[],
): DecisionModelFailure {
  const message =
    redactSensitiveText(failure.message, knownSecrets).trim().slice(0, 500) ||
    `decision model failed (${failure.reason})`;
  return {
    reason: failure.reason,
    retryable: failure.retryable,
    status: failure.status,
    message,
    outputReasons: [...new Set(failure.outputReasons)].slice(0, 16),
  };
}

function resolvePositiveTimeoutMs(
  rawValue: string | undefined,
  fallback: number,
): number {
  if (rawValue === undefined || !rawValue.trim()) return fallback;
  const raw = Number(rawValue);
  if (!Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.min(Math.max(Math.floor(raw), 1), 600_000);
}

function resolveActivationTimeoutMs(
  env: Record<string, string | undefined>,
): number {
  return resolvePositiveTimeoutMs(
    env.FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS,
    5000,
  );
}

function resolveObservationTimeoutMs(
  env: Record<string, string | undefined>,
): number {
  return resolvePositiveTimeoutMs(
    env.FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS,
    30_000,
  );
}

async function withDecisionTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(
        new DecisionModelAdapterError({
          reason: "timeout",
          message: `decision model request timed out after ${timeoutMs}ms`,
          retryable: true,
        }),
      );
    }, timeoutMs);
  });
  timeout.catch(() => undefined);
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function latestCleanupEventData(
  events: ReadonlyArray<Record<string, unknown>>,
): unknown {
  if (events.length === 0) return undefined;
  const dated = events.filter(
    (event) =>
      typeof event.createdAt === "string" && event.createdAt.length > 0,
  );
  if (dated.length === events.length) {
    return [...dated].sort((left, right) => {
      const byTime = String(right.createdAt).localeCompare(
        String(left.createdAt),
      );
      if (byTime !== 0) return byTime;
      return String(right.id ?? "").localeCompare(String(left.id ?? ""));
    })[0]?.data;
  }
  // store.listEvents returns newest-first; without timestamps keep that order.
  return events[0]?.data;
}

export function createDecisionObservationRuntime(
  store: FactoryStore,
  env: Record<string, string | undefined> = process.env,
  options: DecisionObservationRuntimeOptions = {},
): DecisionObservationRuntime {
  const knownSecrets = collectDecisionObservationSecrets(
    env,
    options.knownSecrets,
  );
  const resolvedAdapter = resolveAdapter(env, options, knownSecrets);
  const adapter = resolvedAdapter.adapter;
  const adapterError = resolvedAdapter.error;
  const adapterCost = resolvedAdapter.cost;
  const activationTimeoutMs = resolveActivationTimeoutMs(env);
  const observationTimeoutMs = resolveObservationTimeoutMs(env);

  const safeEvent = async (
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> => {
    if (typeof store.addEvent !== "function") return;
    try {
      await store.addEvent(runId, type, data, idempotencyKey);
    } catch {
      // Observation audit must never interrupt the deterministic Run.
    }
  };

  const refresh = async (
    run: RunRecord,
    refreshOptions: { cleanupEvent?: unknown } = {},
  ): Promise<DecisionObservationRecord | null> => {
    try {
      if (!isTerminalRunStatus(run.status)) {
        return typeof store.getDecisionObservation === "function"
          ? store.getDecisionObservation(run.id)
          : null;
      }
      if (typeof store.getDecisionObservation !== "function") return null;
      const record = await store.getDecisionObservation(run.id);
      if (!record) return null;
      let cleanupEvent = refreshOptions.cleanupEvent;
      if (!cleanupEvent && typeof store.getEvents === "function") {
        try {
          const events = await store.getEvents(run.id);
          const cleanupEvents = events.filter(
            (event) =>
              typeof event.type === "string" &&
              event.type.startsWith("cleanup."),
          );
          cleanupEvent = latestCleanupEventData(cleanupEvents);
        } catch {
          cleanupEvent = undefined;
        }
      }
      const effectiveChoice = buildDecisionObservationEffectiveChoice(
        {
          run: {
            modelTier: run.modelTier,
            classification: run.classification ?? null,
            selection: run.selection ?? null,
          },
        },
        { knownSecrets },
      );
      const outcome = buildDecisionObservationOutcome(
        {
          status: run.status,
          result: run.result,
          error: run.error,
          finishedAt: run.finishedAt,
          effectiveModelTier: run.modelTier,
          effectiveEffort: effectiveChoice.effort,
        },
        { knownSecrets },
      );
      const cleanup = buildDecisionObservationCleanup(
        { status: run.status, result: run.result, cleanupEvent },
        { knownSecrets },
      );
      const agreement =
        record.status === "pending"
          ? null
          : evaluateDecisionObservationAgreement({
              alternatives: record.alternatives,
              recommendation: record.recommendation,
              outcome,
              effectiveChoice,
            });
      const unchanged =
        JSON.stringify(record.outcome) === JSON.stringify(outcome) &&
        JSON.stringify(record.cleanup) === JSON.stringify(cleanup) &&
        JSON.stringify(record.effectiveChoice) ===
          JSON.stringify(effectiveChoice) &&
        JSON.stringify(record.agreement) === JSON.stringify(agreement);
      if (unchanged) return record;
      if (typeof store.recordDecisionObservationOutcome !== "function")
        return record;
      const updated = await store.recordDecisionObservationOutcome(run.id, {
        effectiveChoice,
        outcome,
        cleanup,
        agreement,
      });
      if (!updated) return record;
      await safeEvent(
        run.id,
        "decision-observation.outcome",
        {
          observationId: updated.id,
          runId: updated.runId,
          projectId: updated.projectId,
          mode: updated.mode,
          ...(updated.mode === "active"
            ? { influencesSelection: updated.policy.influencesSelection }
            : {}),
          status: updated.status,
          outcome,
          cleanup,
          agreement,
          effectiveChoice,
        },
        `decision-observation:${run.id}:outcome:${run.status}:${cleanup.state}:${agreement?.basis ?? "pending"}:${String(agreement?.agreed ?? "null")}:${agreement?.actualAlternative ?? "none"}`,
      );
      return updated;
    } catch {
      return null;
    }
  };

  const executeEvaluation = async (
    record: DecisionObservationRecord,
    definition: DecisionModelDefinition,
  ): Promise<void> => {
    const startedAt = performance.now();
    let failure: DecisionModelFailure | null = null;
    let recommendation: DecisionObservationRecord["recommendation"] = null;
    let status: "recommended" | "fallback" = "fallback";
    let model: DecisionModelReference | null = adapter?.model ?? record.model;
    let cost: DecisionModelCost | null = adapterCost;
    try {
      if (!adapter) {
        failure = {
          reason: "unavailable",
          retryable: true,
          status: null,
          message:
            adapterError ?? "decision model adapter is not configured",
          outputReasons: [],
        };
      } else {
        const evaluation = await withDecisionTimeout(
          evaluateDecisionModel(
            adapter,
            { definition, input: record.input },
            { knownSecrets },
          ),
          observationTimeoutMs,
        );
        if (evaluation.ok) {
          status = "recommended";
          recommendation = evaluation.recommendation;
          model = evaluation.recommendation.model;
        } else {
          failure = sanitizeFailure(evaluation.failure, knownSecrets);
        }
      }
    } catch (error) {
      if (error instanceof DecisionModelAdapterError) {
        failure = sanitizeFailure(
          {
            reason: error.reason,
            retryable: error.retryable,
            status: error.status,
            message: error.message,
            outputReasons: [],
          },
          knownSecrets,
        );
      } else {
        failure = {
          reason: "unavailable",
          retryable: false,
          status: null,
          message: "decision observation evaluation failed",
          outputReasons: [],
        };
      }
    }
    const latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
    try {
      if (typeof store.recordDecisionObservationEvaluation !== "function") {
        return;
      }
      const updated = await store.recordDecisionObservationEvaluation(
        record.runId,
        {
          status,
          model,
          recommendation,
          failure,
          latencyMs,
          cost: failure ? null : cost,
        },
      );
      if (!updated) return;
      if (status === "recommended" && recommendation) {
        await safeEvent(
          record.runId,
          "decision-observation.recommended",
          {
            observationId: updated.id,
            runId: updated.runId,
            projectId: updated.projectId,
            mode: "observation",
            definitionId: updated.definitionId,
            definitionVersion: updated.definitionVersion,
            definitionHash: updated.definitionHash,
            model: updated.model,
            recommendedAlternative: recommendation.recommendedAlternative,
            alternativeLabel: recommendation.alternativeLabel,
            confidence: recommendation.confidence,
            advisoryOnly: true,
            authorizesEffect: false,
            latencyMs,
            cost: updated.cost,
          },
          `decision-observation:${record.runId}:evaluated:recommended`,
        );
      } else if (failure) {
        await safeEvent(
          record.runId,
          "decision-observation.fallback",
          {
            observationId: updated.id,
            runId: updated.runId,
            projectId: updated.projectId,
            mode: "observation",
            definitionId: updated.definitionId,
            definitionVersion: updated.definitionVersion,
            definitionHash: updated.definitionHash,
            model: updated.model,
            failure,
            latencyMs,
            cost: null,
          },
          `decision-observation:${record.runId}:evaluated:fallback`,
        );
      }
      if (typeof store.getRun === "function") {
        const run = await store.getRun(record.runId);
        if (run && isTerminalRunStatus(run.status)) {
          await refresh(run);
        } else if (run) {
          // If the Run already has a stored outcome (race with terminal
          // transition), settle agreement from the latest record.
          const latest = await store.getDecisionObservation(record.runId);
          if (latest?.outcome && latest.status !== "pending") {
            const agreement = evaluateDecisionObservationAgreement({
              alternatives: latest.alternatives,
              recommendation: latest.recommendation,
              outcome: latest.outcome,
              effectiveChoice: latest.effectiveChoice,
            });
            if (
              JSON.stringify(latest.agreement) !== JSON.stringify(agreement) &&
              typeof store.recordDecisionObservationAgreement === "function"
            ) {
              await store.recordDecisionObservationAgreement(
                record.runId,
                agreement,
              );
            }
          }
        }
      }
    } catch {
      // Observation persistence failure must not interrupt the deterministic Run.
    }
  };

  const prepareActive = async (
    prepareInput: PrepareActiveDecisionInput,
  ): Promise<ActiveDecisionOutcome | null> => {
    try {
      const parsedActivation = parseDecisionActivationConfig(
        prepareInput.project.decisionActivation,
        { knownSecrets },
      );
      if (!parsedActivation.ok) return null;
      const activation = parsedActivation.config;
      const definitionRecord =
        typeof store.getDecisionDefinition === "function"
          ? await store.getDecisionDefinition(
              activation.definitionId,
              activation.definitionVersion,
            )
          : null;
      const definition = definitionRecord
        ? recordToDefinition(definitionRecord)
        : null;
      const policyDefinition = definition ?? {
        id: activation.definitionId,
        version: activation.definitionVersion,
        hash: activation.definitionHash,
      };
      let input: DecisionModelInput | null = null;
      let inputChecksum: string | null = null;
      let policy: DecisionObservationPolicy | null = null;
      try {
        input = buildDecisionObservationInput(
          {
            run: {
              id: prepareInput.run.id,
              ticketRef: prepareInput.run.ticketRef,
              prompt: prepareInput.run.prompt,
              task: prepareInput.run.task,
              status: prepareInput.run.status,
              priority: prepareInput.run.priority,
              modelTier: prepareInput.run.modelTier,
              requirements: prepareInput.run.requirements,
              labels: prepareInput.run.labels ?? [],
              baseRef:
                prepareInput.run.baseRef ??
                `refs/remotes/origin/${prepareInput.project.baseBranch}`,
              baseCommit: prepareInput.run.baseCommit ?? null,
            },
            project: {
              id: prepareInput.project.id,
              name: prepareInput.project.name,
              baseBranch: prepareInput.project.baseBranch,
              policy: prepareInput.project.policy,
            },
          },
          { knownSecrets },
        );
        inputChecksum = decisionModelInputChecksum(input);
        policy = buildDecisionObservationPolicy({
          definition: policyDefinition,
          project: input.project,
          activation,
        });
      } catch {
        input = null;
        inputChecksum = null;
        policy = null;
      }
      const deterministicClassification = prepareInput.classification;
      let classification = deterministicClassification;
      let modelTier = prepareInput.run.modelTier;
      let effort: ModelEffort = deterministicClassification.recommendation.effort;
      let status: "recommended" | "fallback" = "fallback";
      let applied = false;
      let recommendation: DecisionModelRecommendation | null = null;
      let failure: DecisionModelFailure | null = null;
      let model: DecisionModelReference | null = adapter?.model ?? null;
      let latencyMs = 0;
      let cost: DecisionModelCost | null = null;

      const fallback = (
        rawFailure: Omit<DecisionModelFailure, "outputReasons" | "status" | "retryable"> & {
          retryable?: boolean;
          status?: number | null;
          outputReasons?: DecisionModelFailure["outputReasons"];
        },
        fallbackModel: DecisionModelReference | null,
        measuredLatency: number = latencyMs,
      ): void => {
        status = "fallback";
        applied = false;
        failure = sanitizeFailure(
          {
            reason: rawFailure.reason,
            retryable: rawFailure.retryable ?? false,
            status: rawFailure.status ?? null,
            message: rawFailure.message,
            outputReasons: rawFailure.outputReasons ?? [],
          },
          knownSecrets,
        );
        model = fallbackModel;
        latencyMs = measuredLatency;
        cost = null;
        classification = deterministicClassification;
        modelTier = prepareInput.run.modelTier;
        effort = deterministicClassification.recommendation.effort;
      };
      const activationMismatch = (
        message: string,
        fallbackModel: DecisionModelReference | null = adapter?.model ??
          activation.model,
      ): void =>
        fallback(
          { reason: "activation-mismatch", message },
          fallbackModel,
        );

      if (!definition) {
        activationMismatch(
          "activated decision definition version is unavailable",
        );
      } else if (definition.hash !== activation.definitionHash) {
        activationMismatch(
          "activated decision definition hash does not match the stored version",
        );
      } else if (typeof store.getDecisionEvaluation !== "function") {
        activationMismatch("decision evaluation store is unavailable");
      } else {
        const evaluation = await store.getDecisionEvaluation(
          activation.evaluationId,
        );
        if (!evaluation) {
          activationMismatch("activated decision evaluation is unavailable");
        } else if (
          evaluation.definition.id !== activation.definitionId ||
          evaluation.definition.version !== activation.definitionVersion ||
          evaluation.definition.hash !== activation.definitionHash ||
          evaluation.model.id !== activation.model.id ||
          evaluation.model.version !== activation.model.version
        ) {
          activationMismatch(
            "activated decision evaluation does not match the active definition/model version",
          );
        } else if (!adapter) {
          fallback(
            {
              reason: "unavailable",
              retryable: true,
              status: null,
              message:
                adapterError ?? "decision model adapter is not configured",
              outputReasons: [],
            },
            null,
          );
        } else if (
          adapter.model.id !== activation.model.id ||
          adapter.model.version !== activation.model.version
        ) {
          activationMismatch(
            "configured decision model does not match the activated model version",
            adapter.model,
          );
        } else if (!input) {
          activationMismatch("decision activation input is unavailable");
        } else {
          const evaluationInput = input;
          const activeDefinition = definition;
          const startedAt = performance.now();
          try {
            const evaluationOutcome = await withDecisionTimeout(
              evaluateDecisionModel(
                adapter,
                { definition: activeDefinition, input: evaluationInput },
                { knownSecrets },
              ),
              activationTimeoutMs,
            );
            latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
            if (evaluationOutcome.ok) {
              recommendation = evaluationOutcome.recommendation;
              model = evaluationOutcome.recommendation.model;
              const resolution = resolveDecisionActivationSelection({
                classification: deterministicClassification,
                recommendation,
                definition: activeDefinition,
                activation,
                policy: prepareInput.project.policy,
                explicitModelTier: prepareInput.explicitModelTier === true,
              });
              if (resolution.applied) {
                status = "recommended";
                applied = true;
                failure = null;
                classification = resolution.classification;
                modelTier = resolution.modelTier;
                effort = resolution.effort;
                cost = adapterCost;
              } else {
                const reason = resolution.failure ?? {
                  reason: "outside-policy" as const,
                  message: "recommendation is outside project policy",
                };
                fallback(
                  {
                    reason: reason.reason,
                    message: reason.message,
                  },
                  adapter.model,
                  latencyMs,
                );
              }
            } else {
              fallback(
                evaluationOutcome.failure,
                adapter.model,
                latencyMs,
              );
            }
          } catch (error) {
            latencyMs = Math.max(0, Math.round(performance.now() - startedAt));
            if (error instanceof DecisionModelAdapterError) {
              fallback(
                {
                  reason: error.reason,
                  retryable: error.retryable,
                  status: error.status,
                  message: error.message,
                },
                adapter.model,
                latencyMs,
              );
            } else {
              fallback(
                {
                  reason: "unavailable",
                  retryable: true,
                  message: "decision activation evaluation failed",
                },
                adapter.model,
                latencyMs,
              );
            }
          }
        }
      }
      const effectiveChoice = buildDecisionObservationEffectiveChoice(
        {
          run: {
            modelTier,
            classification,
            selection: null,
          },
        },
        { knownSecrets },
      );
      return {
        mode: "active",
        activation,
        definition,
        input,
        inputChecksum,
        policy,
        alternatives: definition?.alternatives ?? [],
        status,
        model,
        recommendation,
        failure,
        latencyMs,
        cost,
        applied,
        classification,
        modelTier,
        effort,
        effectiveChoice,
      };
    } catch {
      return null;
    }
  };

  const recordActiveRun = async (
    run: RunRecord,
    outcome: ActiveDecisionOutcome,
  ): Promise<void> => {
    try {
      if (
        outcome.input &&
        outcome.inputChecksum &&
        outcome.policy &&
        typeof store.createDecisionObservation === "function"
      ) {
        try {
          const created = await store.createDecisionObservation({
            runId: run.id,
            projectId: run.projectId,
            definitionId: outcome.activation.definitionId,
            definitionVersion: outcome.activation.definitionVersion,
            definitionHash: outcome.activation.definitionHash,
            model: outcome.model ?? outcome.activation.model,
            input: outcome.input,
            inputChecksum: outcome.inputChecksum,
            policy: outcome.policy,
            alternatives: outcome.alternatives,
            effectiveChoice: outcome.effectiveChoice,
          });
          if (created.created) {
            await safeEvent(
              run.id,
              "decision-observation.recorded",
              {
                observationId: created.record.id,
                runId: run.id,
                projectId: run.projectId,
                mode: outcome.policy.mode,
                definitionId: outcome.activation.definitionId,
                definitionVersion: outcome.activation.definitionVersion,
                definitionHash: outcome.activation.definitionHash,
                model: outcome.model ?? outcome.activation.model,
                inputChecksum: outcome.inputChecksum,
                status: "pending",
                influencesSelection: outcome.policy.influencesSelection,
                activation: outcome.policy.activation,
              },
              `decision-observation:${run.id}:recorded`,
            );
            let record = created.record;
            if (
              typeof store.recordDecisionObservationEvaluation === "function"
            ) {
              const updated = await store.recordDecisionObservationEvaluation(
                run.id,
                {
                  status: outcome.status,
                  model: outcome.model,
                  recommendation: outcome.recommendation,
                  failure: outcome.failure,
                  latencyMs: outcome.latencyMs,
                  cost: outcome.cost,
                },
              );
              if (updated) record = updated;
            }
            const baseEvent = {
              observationId: record.id,
              runId: run.id,
              projectId: run.projectId,
              mode: "active",
              influencesSelection: outcome.policy.influencesSelection,
              definitionId: outcome.activation.definitionId,
              definitionVersion: outcome.activation.definitionVersion,
              definitionHash: outcome.activation.definitionHash,
              model: outcome.model ?? outcome.activation.model,
              activation: outcome.policy.activation,
              advisoryOnly: true,
              authorizesEffect: false,
              latencyMs: outcome.latencyMs,
            };
            if (outcome.status === "recommended" && outcome.recommendation) {
              await safeEvent(
                run.id,
                "decision-observation.recommended",
                {
                  ...baseEvent,
                  recommendedAlternative:
                    outcome.recommendation.recommendedAlternative,
                  alternativeLabel: outcome.recommendation.alternativeLabel,
                  confidence: outcome.recommendation.confidence,
                  applied: outcome.applied,
                  effectiveChoice: {
                    modelTier: outcome.modelTier,
                    effort: outcome.effort,
                    source: "decision-model",
                  },
                  cost: outcome.cost,
                },
                `decision-observation:${run.id}:evaluated:recommended`,
              );
            } else if (outcome.failure) {
              await safeEvent(
                run.id,
                "decision-observation.fallback",
                {
                  ...baseEvent,
                  failure: outcome.failure,
                  ...(outcome.recommendation
                    ? {
                        recommendedAlternative:
                          outcome.recommendation.recommendedAlternative,
                        alternativeLabel:
                          outcome.recommendation.alternativeLabel,
                        confidence: outcome.recommendation.confidence,
                      }
                    : {}),
                  applied: false,
                  effectiveChoice: {
                    modelTier: outcome.modelTier,
                    effort: outcome.effort,
                    source: outcome.effectiveChoice.source,
                  },
                  cost: null,
                },
                `decision-observation:${run.id}:evaluated:fallback`,
              );
            }
            if (typeof store.markDecisionDefinitionUsed === "function") {
              try {
                await store.markDecisionDefinitionUsed(
                  outcome.activation.definitionId,
                  outcome.activation.definitionVersion,
                );
              } catch {
                // Best effort used_at bookkeeping.
              }
            }
          }
        } catch {
          // Observation persistence must never interrupt the Run.
        }
      }
      if (outcome.applied) {
        await safeEvent(
          run.id,
          "decision-activation.applied",
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "active",
            definitionId: outcome.activation.definitionId,
            definitionVersion: outcome.activation.definitionVersion,
            definitionHash: outcome.activation.definitionHash,
            evaluationId: outcome.activation.evaluationId,
            model: outcome.activation.model,
            recommendedAlternative:
              outcome.recommendation?.recommendedAlternative ?? null,
            effectiveChoice: {
              modelTier: outcome.modelTier,
              effort: outcome.effort,
              source: "decision-model",
            },
            advisoryOnly: true,
            authorizesEffect: false,
          },
          `decision-activation:${run.id}:applied`,
        );
      } else if (outcome.failure) {
        await safeEvent(
          run.id,
          "decision-activation.fallback",
          {
            runId: run.id,
            projectId: run.projectId,
            mode: "active",
            definitionId: outcome.activation.definitionId,
            definitionVersion: outcome.activation.definitionVersion,
            definitionHash: outcome.activation.definitionHash,
            evaluationId: outcome.activation.evaluationId,
            model: outcome.model ?? outcome.activation.model,
            failure: outcome.failure,
            ...(outcome.recommendation
              ? {
                  recommendedAlternative:
                    outcome.recommendation.recommendedAlternative,
                }
              : {}),
            effectiveChoice: {
              modelTier: outcome.modelTier,
              effort: outcome.effort,
              source: "deterministic",
            },
            advisoryOnly: true,
            authorizesEffect: false,
          },
          `decision-activation:${run.id}:fallback`,
        );
      }
    } catch {
      // Active decision history must never interrupt the deterministic Run.
    }
  };

  const start = async (run: RunRecord): Promise<DecisionObservationRecord | null> => {
    try {
      if (typeof store.getProject !== "function") return null;
      const project = await store.getProject(run.projectId);
      if (!project) return null;
      if (project.decisionActivation) return null;
      const policy = run.projectSnapshot
        ? run.projectSnapshot.policy
        : project.policy;
      const parsedConfig = parseDecisionObservationConfig(
        project.decisionObservation,
        { knownSecrets },
      );
      if (!parsedConfig.ok) return null;
      const config = parsedConfig.config;
      if (typeof store.getDecisionDefinition !== "function") return null;
      const definitionRecord = await store.getDecisionDefinition(
        config.definitionId,
        config.definitionVersion,
      );
      if (!definitionRecord) return null;
      const definition = recordToDefinition(definitionRecord);
      const base = runBaseFacts(run);
      const input = buildDecisionObservationInput(
        {
          run: {
            id: run.id,
            ticketRef: run.ticketRef,
            prompt: run.prompt,
            task: run.task,
            status: run.status,
            priority: run.priority,
            modelTier: run.modelTier,
            requirements: run.requirements,
            labels: [],
            baseRef: base.baseRef,
            baseCommit: base.baseCommit,
          },
          project: {
            id: project.id,
            name: run.projectSnapshot?.name || project.name,
            baseBranch:
              run.projectSnapshot?.baseBranch || project.baseBranch,
            policy,
          },
        },
        { knownSecrets },
      );
      const policySnapshot = buildDecisionObservationPolicy({
        definition,
        project: input.project,
      });
      const effectiveChoice = buildDecisionObservationEffectiveChoice(
        {
          run: {
            modelTier: run.modelTier,
            classification: run.classification ?? null,
            selection: run.selection ?? null,
          },
        },
        { knownSecrets },
      );
      if (typeof store.createDecisionObservation !== "function") return null;
      const { record, created } = await store.createDecisionObservation({
        runId: run.id,
        projectId: run.projectId,
        definitionId: definition.id,
        definitionVersion: definition.version,
        definitionHash: definition.hash,
        model: adapter?.model ?? null,
        input,
        inputChecksum: decisionModelInputChecksum(input),
        policy: policySnapshot,
        alternatives: definition.alternatives,
        effectiveChoice,
      });
      if (created) {
        await safeEvent(
          run.id,
          "decision-observation.recorded",
          {
            observationId: record.id,
            runId: record.runId,
            projectId: record.projectId,
            mode: "observation",
            definitionId: record.definitionId,
            definitionVersion: record.definitionVersion,
            definitionHash: record.definitionHash,
            model: record.model,
            inputChecksum: record.inputChecksum,
            status: record.status,
          },
          `decision-observation:${run.id}:recorded`,
        );
        if (typeof store.markDecisionDefinitionUsed === "function") {
          try {
            await store.markDecisionDefinitionUsed(
              definition.id,
              definition.version,
            );
          } catch {
            // Best effort used_at bookkeeping.
          }
        }
        void executeEvaluation(record, definition).catch(() => undefined);
      }
      return record;
    } catch {
      return null;
    }
  };

  const startForRunId = async (
    runId: string,
  ): Promise<DecisionObservationRecord | null> => {
    try {
      if (typeof store.getRun !== "function") return null;
      const run = await store.getRun(runId);
      if (!run) return null;
      return start(run);
    } catch {
      return null;
    }
  };

  const refreshForRunId = async (
    runId: string,
    refreshOptions: { cleanupEvent?: unknown } = {},
  ): Promise<DecisionObservationRecord | null> => {
    try {
      if (typeof store.getRun !== "function") return null;
      const run = await store.getRun(runId);
      if (!run) return null;
      return refresh(run, refreshOptions);
    } catch {
      return null;
    }
  };

  const list = async (
    listOptions: DecisionObservationListOptions = {},
  ): Promise<DecisionObservationRecord[]> => {
    if (typeof store.listDecisionObservations !== "function") return [];
    const initial = await store.listDecisionObservations(listOptions);
    let refreshed = false;
    const updated = [...initial];
    for (let index = 0; index < updated.length; index += 1) {
      const record = updated[index]!;
      if (record.outcome) continue;
      if (typeof store.getRun !== "function") continue;
      const run = await store.getRun(record.runId);
      if (!run || !isTerminalRunStatus(run.status)) continue;
      const next = await refresh(run);
      if (next) {
        updated[index] = next;
        refreshed = true;
      }
    }
    if (refreshed && typeof store.listDecisionObservations === "function") {
      const latest = await store.listDecisionObservations(listOptions);
      if (latest.length >= updated.length) return latest;
    }
    return updated;
  };

  const metrics = async (filterOptions: {
    projectId?: string;
    definitionId?: string;
    modelId?: string;
  } = {}): Promise<DecisionObservationMetrics> => {
    const records = await list({ ...filterOptions, limit: 5000 });
    return summarizeDecisionObservationMetrics(records);
  };

  return {
    knownSecrets,
    prepareActive,
    recordActiveRun,
    start,
    startForRunId,
    refresh,
    refreshForRunId,
    list,
    metrics,
  };
}
