import {
  DECISION_IDENTIFIER_PATTERN,
  DecisionModelAdapterError,
  normalizeDecisionModelCost,
  prepareDecisionModelRequest,
  type DecisionModelCost,
  type DecisionModelDefinition,
  type DecisionModelReference,
  type DecisionModelRequest,
} from "@software-factory/core";
import {
  DECISION_MODEL_DEFAULT_TIMEOUT_MS,
  DECISION_MODEL_MAX_TIMEOUT_MS,
} from "./config";

export interface DecisionModelHttpAdapterOptions {
  model: DecisionModelReference;
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  knownSecrets?: readonly (string | null | undefined)[];
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
}

export interface ResolvedDecisionModelHttpOptions {
  model: DecisionModelReference;
  apiKey: string;
  baseUrl: string;
  timeoutMs: number;
  fetchImpl: typeof fetch;
  knownSecrets: readonly (string | null | undefined)[];
  cost: DecisionModelCost | null;
  costPerCallUsd?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function resolveHttpAdapterOptions(
  options: DecisionModelHttpAdapterOptions,
  defaultBaseUrl: string,
): ResolvedDecisionModelHttpOptions {
  if (!isRecord(options)) {
    throw new Error("decision model adapter options are required");
  }
  const model = options.model;
  if (
    !isRecord(model) ||
    typeof model.id !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(model.id) ||
    typeof model.version !== "string" ||
    !DECISION_IDENTIFIER_PATTERN.test(model.version)
  ) {
    throw new Error(
      "decision model adapter requires a valid model identifier and version",
    );
  }
  if (typeof options.apiKey !== "string" || !options.apiKey.trim()) {
    throw new Error("decision model adapter requires an API credential");
  }
  const timeoutMs = options.timeoutMs ?? DECISION_MODEL_DEFAULT_TIMEOUT_MS;
  if (
    typeof timeoutMs !== "number" ||
    !Number.isInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > DECISION_MODEL_MAX_TIMEOUT_MS
  ) {
    throw new Error(
      `decision model adapter timeoutMs must be an integer between 1 and ${DECISION_MODEL_MAX_TIMEOUT_MS}`,
    );
  }
  const rawBaseUrl = options.baseUrl ?? defaultBaseUrl;
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(rawBaseUrl);
  } catch {
    throw new Error("decision model adapter baseUrl must be a valid URL");
  }
  if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
    throw new Error("decision model adapter baseUrl must use http or https");
  }
  if (parsedUrl.username || parsedUrl.password) {
    throw new Error(
      "decision model adapter baseUrl must not contain credentials",
    );
  }
  if (
    options.costPerCallUsd !== undefined &&
    (typeof options.costPerCallUsd !== "number" ||
      !Number.isFinite(options.costPerCallUsd) ||
      options.costPerCallUsd < 0)
  ) {
    throw new Error(
      "decision model adapter costPerCallUsd must be a non-negative finite number",
    );
  }
  const cost =
    options.cost === undefined || options.cost === null
      ? null
      : normalizeDecisionModelCost(options.cost);
  if (options.cost !== undefined && options.cost !== null && !cost) {
    throw new Error("decision model adapter cost is invalid");
  }
  return {
    model: { id: model.id, version: model.version },
    apiKey: options.apiKey,
    baseUrl: rawBaseUrl.replace(/\/+$/, ""),
    timeoutMs,
    fetchImpl: options.fetch ?? fetch,
    knownSecrets: [options.apiKey, ...(options.knownSecrets ?? [])],
    cost,
    ...(options.costPerCallUsd !== undefined
      ? { costPerCallUsd: options.costPerCallUsd }
      : {}),
  };
}

export function prepareAdapterRequest(
  request: DecisionModelRequest,
  options: ResolvedDecisionModelHttpOptions,
): DecisionModelRequest {
  const prepared = prepareDecisionModelRequest(
    request?.input,
    request?.definition,
    { knownSecrets: options.knownSecrets },
  );
  const serialized = JSON.stringify({
    model: options.model,
    definition: prepared.definition,
    input: prepared.input,
  });
  for (const secret of options.knownSecrets) {
    if (typeof secret === "string" && secret.length > 0 && serialized.includes(secret)) {
      throw new DecisionModelAdapterError({
        reason: "api-error",
        message: "decision model request blocked: sensitive content detected",
        retryable: false,
      });
    }
  }
  return prepared;
}

function isAbortError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "name" in error &&
    (error as { name?: unknown }).name === "AbortError"
  );
}

function timeoutError(timeoutMs: number): DecisionModelAdapterError {
  return new DecisionModelAdapterError({
    reason: "timeout",
    message: `decision model request timed out after ${timeoutMs}ms`,
    retryable: true,
  });
}

function statusError(status: number): DecisionModelAdapterError {
  if (status === 502 || status === 503 || status === 504) {
    return new DecisionModelAdapterError({
      reason: "unavailable",
      message: `decision model provider is unavailable (${status})`,
      status,
      retryable: true,
    });
  }
  return new DecisionModelAdapterError({
    reason: "api-error",
    message: `decision model API error (${status})`,
    status,
  });
}

export async function postDecisionModelJson(input: {
  url: string;
  headers: Record<string, string>;
  body: unknown;
  timeoutMs: number;
  fetchImpl: typeof fetch;
}): Promise<unknown> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let timedOut = false;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(timeoutError(input.timeoutMs));
    }, input.timeoutMs);
  });
  timeout.catch(() => undefined);

  try {
    const response = await Promise.race([
      input.fetchImpl(input.url, {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...input.headers,
        },
        body: JSON.stringify(input.body),
        signal: controller.signal,
      }),
      timeout,
    ]);
    if (!response.ok) {
      throw statusError(response.status);
    }
    const text = await Promise.race([response.text(), timeout]);
    try {
      return JSON.parse(text);
    } catch {
      throw new DecisionModelAdapterError({
        reason: "invalid-response",
        message: "decision model provider returned invalid JSON",
        retryable: false,
      });
    }
  } catch (error) {
    if (error instanceof DecisionModelAdapterError) throw error;
    if (timedOut || controller.signal.aborted || isAbortError(error)) {
      throw timeoutError(input.timeoutMs);
    }
    throw new DecisionModelAdapterError({
      reason: "unavailable",
      message: "decision model provider is unavailable",
      retryable: true,
    });
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function parseDecisionModelJsonText(
  text: unknown,
  providerLabel: string,
): unknown {
  if (typeof text !== "string" || !text.trim()) {
    throw new DecisionModelAdapterError({
      reason: "invalid-response",
      message: `${providerLabel} returned no decision payload`,
      retryable: false,
    });
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new DecisionModelAdapterError({
      reason: "invalid-response",
      message: `${providerLabel} returned invalid decision JSON`,
      retryable: false,
    });
  }
}

export function adapterCostMetadata(
  resolved: ResolvedDecisionModelHttpOptions,
): { cost?: DecisionModelCost; costPerCallUsd?: number } {
  return {
    ...(resolved.cost ? { cost: resolved.cost } : {}),
    ...(resolved.costPerCallUsd !== undefined
      ? { costPerCallUsd: resolved.costPerCallUsd }
      : {}),
  };
}

export function finalizeDecisionModelOutput(
  candidate: unknown,
  _definition: DecisionModelDefinition,
  _model: DecisionModelReference,
  providerLabel: string,
): unknown {
  if (!isRecord(candidate)) {
    throw new DecisionModelAdapterError({
      reason: "invalid-response",
      message: `${providerLabel} returned an invalid decision payload`,
      retryable: false,
    });
  }
  // Provider responses must carry definition and model identity themselves;
  // synthesizing missing fields would hide contract violations.
  for (const key of [
    "definitionId",
    "definitionVersion",
    "definitionHash",
    "model",
  ]) {
    if (
      !Object.prototype.hasOwnProperty.call(candidate, key) ||
      candidate[key] === undefined ||
      candidate[key] === null
    ) {
      throw new DecisionModelAdapterError({
        reason: "invalid-response",
        message: `${providerLabel} returned an incomplete decision payload`,
        retryable: false,
        outputReasons: ["missing-field"],
      });
    }
  }
  return { ...candidate };
}
