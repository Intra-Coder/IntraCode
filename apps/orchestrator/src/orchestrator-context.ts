import { createHash } from "node:crypto";
import type {
  DecisionModelAdapter,
  DecisionModelReference,
  DecisionModelRequest,
  FixtureDecisionSelection,
} from "@software-factory/core";
import { createGitHubHttpAdapter } from "@software-factory/github";
import type { FactoryStore } from "@software-factory/store";
import {
  createDecisionObservationRuntime,
  type DecisionObservationRuntime,
} from "./decision-observations";
import type { FactorySettings } from "./factory-settings";
import { createGitHubIntake } from "./github-intake";
import { resolveHeartbeatTtlMs, resolveOfferTtlMs } from "./http";
import {
  defaultIntegrationExecutor,
  type IntegrationExecutor,
} from "./integration";
import { observeProjectBaseFromGit, type ProjectBaseObserver } from "./proofs";

export interface OrchestratorFetchOptions {
  observeBase?: ProjectBaseObserver;
  decisionModelAdapter?: DecisionModelAdapter | null;
  decisionModelAdapterError?: string | null;
  decisionObservationRuntime?: DecisionObservationRuntime;
  decisionModelAdapters?: DecisionModelAdapter[];
  fixtureDecisionSelect?: (
    request: DecisionModelRequest,
    model: DecisionModelReference,
  ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
  evaluationClock?: () => number;
  /** Deterministic wall clock for quota/selection paths in tests. */
  clock?: () => Date;
  knownSecrets?: readonly (string | null | undefined)[];
  executeIntegration?: IntegrationExecutor;
  /** The installed env files; without them, settings are only read. */
  factorySettings?: FactorySettings;
}

export function deterministicFixtureSelection(
  model: DecisionModelReference,
  request: DecisionModelRequest,
): FixtureDecisionSelection {
  const alternatives = request.definition.alternatives;
  const digest = createHash("sha256")
    .update(
      `${model.id}:${model.version}:${request.definition.id}:${request.definition.version}:${request.definition.hash}:${request.input.run.id}`,
      "utf8",
    )
    .digest();
  const index = digest[0]! % alternatives.length;
  return {
    recommendedAlternative: alternatives[index]!.id,
    confidence: 0.75,
    justification: "Seleção determinística do adapter fixture.",
  };
}

/** What every route and domain helper of one Orchestrator shares. */
export function createOrchestratorContext(
  store: FactoryStore,
  env: Record<string, string | undefined>,
  options: OrchestratorFetchOptions,
) {
  const heartbeatTtlMs = resolveHeartbeatTtlMs(env);
  const offerTtlMs = resolveOfferTtlMs(env);
  const currentDate = (): Date => options.clock?.() ?? new Date();
  const githubAdapter = createGitHubHttpAdapter({
    baseUrl: env.FACTORY_GITHUB_API_URL ?? "https://api.github.com",
    token: env.FACTORY_GITHUB_TOKEN,
  });
  const evaluationKnownSecrets = [
    env.FACTORY_GITHUB_TOKEN,
    env.FACTORY_DECISION_MODEL_API_KEY,
    env.FACTORY_JEV_API_KEY,
    env.FACTORY_JEV_DECISION_MODEL_API_KEY,
    env.FACTORY_OPENAI_API_KEY,
    env.FACTORY_OPENAI_DECISIONS_API_KEY,
    env.FACTORY_GEMINI_API_KEY,
    env.FACTORY_GEMINI_DECISION_MODEL_API_KEY,
    env.FACTORY_GEMINI_DECISIONS_API_KEY,
    ...(options.knownSecrets ?? []),
  ];
  const decisionObservationRuntime =
    options.decisionObservationRuntime ??
    createDecisionObservationRuntime(store, env, {
      decisionModelAdapter: options.decisionModelAdapter,
      decisionModelAdapterError: options.decisionModelAdapterError,
      knownSecrets: options.knownSecrets,
    });
  const githubIntake = createGitHubIntake(
    store,
    env,
    decisionObservationRuntime,
    evaluationKnownSecrets,
  );
  const observeBase = options.observeBase ?? observeProjectBaseFromGit;
  const executeIntegration =
    options.executeIntegration ?? defaultIntegrationExecutor;
  const baseCacheMsRaw = Number(env.FACTORY_BASE_CHECK_CACHE_MS ?? 1000);
  const baseCacheMs =
    Number.isFinite(baseCacheMsRaw) && baseCacheMsRaw >= 0
      ? Math.floor(baseCacheMsRaw)
      : 1000;
  const baseAttempts = new Map<string, number>();
  return {
    store,
    env,
    options,
    heartbeatTtlMs,
    offerTtlMs,
    currentDate,
    githubAdapter,
    evaluationKnownSecrets,
    decisionObservationRuntime,
    githubIntake,
    observeBase,
    executeIntegration,
    baseCacheMs,
    baseAttempts,
  };
}

export type OrchestratorContext = ReturnType<typeof createOrchestratorContext>;

/** One HTTP request, already restricted to the local JSON contract. */
export interface RouteCall {
  request: Request;
  url: URL;
  path: string;
}

/** Answers the requests of one domain and returns null for the others. */
export type RouteHandler = (
  ctx: OrchestratorContext,
  call: RouteCall,
) => Promise<Response | null>;
