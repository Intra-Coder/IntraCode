import { describe, expect, test } from "bun:test";
import {
  DecisionModelAdapterError,
  buildDecisionModelDefinition,
  createFixtureDecisionModelAdapter,
  evaluateDecisionModel,
  sanitizeDecisionModelInput,
  type DecisionModelAdapter,
} from "@software-factory/core";
import {
  createDecisionModelAdapterFromConfig,
  createDecisionModelAdapterFromEnv,
  createGeminiDecisionsAdapter,
  createJevDecisionModelAdapter,
  createOpenAIDecisionsAdapter,
  resolveDecisionModelAdapter,
} from "../index";

const definition = buildDecisionModelDefinition(
  {
    id: "effort-selection",
    title: "Escolha de esforço",
    description: "Define o esforço recomendado para um Run.",
    question: "Qual esforço é adequado para este ticket?",
    alternatives: [
      { id: "low", label: "Baixo", description: "Tarefa simples." },
      { id: "medium", label: "Médio" },
      { id: "high", label: "Alto" },
    ],
    thresholds: [
      {
        id: "min-confidence",
        metric: "confidence",
        operator: ">=",
        value: 0.6,
        description: "Confiança mínima.",
      },
    ],
  },
  2,
);

const model = { id: "jev-decisions", version: "2026-12-18.1" };

const identity = {
  definitionId: definition.id,
  definitionVersion: definition.version,
  definitionHash: definition.hash,
  model,
};

function identifiedOutput(
  selection: {
    recommendedAlternative: string;
    confidence: number;
    justification: string;
  },
) {
  return { ...identity, ...selection };
}

const rawInput = {
  ticket: {
    ref: "TICKET-61",
    title: "Adapters de Modelo de decisão",
    body: "Implementar adapters Jev, OpenAI Decisions e Gemini Decisions.",
    labels: ["0.3", "agent"],
    conversation: "conversa completa que não pode sair",
    token: "ghp_shouldNeverAppearInInput1234567890",
  },
  run: {
    id: "11111111-2222-4333-8444-555555555555",
    task: "implement",
    status: "queued",
    priority: 50,
    modelTier: "standard",
    requirements: { diskMb: 2048, memoryMb: 1024, cpuCores: 2 },
    baseRef: "refs/remotes/origin/dev",
    baseCommit: "a".repeat(40),
    prompt: "prompt completo do harness",
    transcript: "transcrição privada",
  },
  project: {
    id: "fixture",
    name: "Fixture",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["provider/model#standard"],
      maxAttempts: 2,
      apiKey: "sk-secret-value-should-never-leak-123",
    },
  },
  conversation: "conversa completa",
  credentials: { password: "super-secret-password" },
};

const apiKey = "stub-secret-key-never-leak";

type CapturedRequest = {
  method: string;
  path: string;
  headers: Headers;
  bodyText: string;
  body: any;
};

async function startStub(
  respond: (
    request: Request,
    bodyText: string,
  ) => Response | Promise<Response>,
) {
  const requests: CapturedRequest[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url);
      const bodyText = await request.text();
      let body: unknown = null;
      try {
        body = JSON.parse(bodyText);
      } catch {
        body = null;
      }
      requests.push({
        method: request.method,
        path: url.pathname,
        headers: request.headers,
        bodyText,
        body,
      });
      return respond(request, bodyText);
    },
  });
  return {
    server,
    requests,
    baseUrl: `http://127.0.0.1:${server.port}`,
    url: `http://127.0.0.1:${server.port}/v1/decisions`,
    stop: () => server.stop(true),
  };
}

const sanitizedInput = sanitizeDecisionModelInput(rawInput, {
  knownSecrets: [apiKey],
});

function expectNoSecrets(captured: CapturedRequest) {
  expect(captured.bodyText).not.toContain(apiKey);
  expect(captured.bodyText).not.toContain("ghp_");
  expect(captured.bodyText).not.toContain("sk-secret");
  expect(captured.bodyText).not.toContain("super-secret");
  expect(captured.bodyText).not.toContain("conversa completa");
  expect(captured.bodyText).not.toContain("prompt completo");
  expect(captured.bodyText).not.toContain("transcrição privada");
}

function expectSanitizedBody(captured: CapturedRequest) {
  expectNoSecrets(captured);
  expect(captured.body).toMatchObject({
    model,
    definition: {
      id: definition.id,
      version: definition.version,
      hash: definition.hash,
      question: definition.question,
    },
    input: sanitizedInput,
  });
}

describe("Jev decision model adapter", () => {
  test("sends only the sanitized input and propagates definition and model identity", async () => {
    const stub = await startStub(() =>
      Response.json({
        decision: identifiedOutput({
          recommendedAlternative: "medium",
          confidence: 0.82,
          justification: "Escopo médio com verificação determinística.",
        }),
      }),
    );
    try {
      const adapter = createJevDecisionModelAdapter({
        model,
        apiKey,
        baseUrl: stub.baseUrl,
        timeoutMs: 2000,
      });
      expect(adapter.model).toEqual(model);
      const result = await evaluateDecisionModel(adapter, {
        definition,
        input: rawInput,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.recommendation).toEqual({
        definitionId: definition.id,
        definitionVersion: definition.version,
        definitionHash: definition.hash,
        model,
        recommendedAlternative: "medium",
        alternativeLabel: "Médio",
        confidence: 0.82,
        justification: "Escopo médio com verificação determinística.",
        advisoryOnly: true,
        authorizesEffect: false,
      });
      expect(stub.requests).toHaveLength(1);
      const captured = stub.requests[0]!;
      expect(captured.method).toBe("POST");
      expect(captured.path).toBe("/v1/decisions");
      expect(captured.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
      expect(captured.headers.get("content-type")).toContain("application/json");
      expectSanitizedBody(captured);
    } finally {
      stub.stop();
    }
  });

  test("blocks a request before sending if a configured credential appears in the payload", async () => {
    const stub = await startStub(() =>
      Response.json({ decision: validCandidate }),
    );
    try {
      const leakingDefinition = buildDecisionModelDefinition(
        {
          id: "effort-selection",
          question: "Qual esforço é adequado para este ticket?",
          alternatives: [
            { id: "low", label: "Baixo" },
            { id: "medium", label: "Médio" },
            { id: "high", label: "Alto" },
          ],
          description: `Definição com chave ${apiKey}`,
        },
        1,
      );
      const adapter = createJevDecisionModelAdapter({
        model,
        apiKey,
        baseUrl: stub.baseUrl,
        timeoutMs: 2000,
      });
      const result = await evaluateDecisionModel(adapter, {
        definition: leakingDefinition,
        input: rawInput,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.failure.reason).toBe("api-error");
        expect(JSON.stringify(result)).not.toContain(apiKey);
      }
      expect(stub.requests).toHaveLength(0);
    } finally {
      stub.stop();
    }
  });
});

describe("OpenAI Decisions adapter", () => {
  test("uses the Responses API contract with sanitized input and structured output", async () => {
    const stub = await startStub(() =>
      Response.json({
        id: "resp_1",
        model: model.id,
        output: [
          {
            type: "message",
            content: [
              {
                type: "output_text",
                text: JSON.stringify(
                  identifiedOutput({
                    recommendedAlternative: "high",
                    confidence: 0.77,
                    justification: "Alto esforço recomendado pelo stub.",
                  }),
                ),
              },
            ],
          },
        ],
      }),
    );
    try {
      const adapter = createOpenAIDecisionsAdapter({
        model,
        apiKey,
        baseUrl: `${stub.baseUrl}/v1`,
        timeoutMs: 2000,
      });
      const result = await evaluateDecisionModel(adapter, {
        definition,
        input: rawInput,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.recommendation).toMatchObject({
        definitionId: definition.id,
        definitionVersion: definition.version,
        definitionHash: definition.hash,
        model,
        recommendedAlternative: "high",
        alternativeLabel: "Alto",
        confidence: 0.77,
        justification: "Alto esforço recomendado pelo stub.",
        advisoryOnly: true,
        authorizesEffect: false,
      });
      expect(stub.requests).toHaveLength(1);
      const captured = stub.requests[0]!;
      expect(captured.method).toBe("POST");
      expect(captured.path).toBe("/v1/responses");
      expect(captured.headers.get("authorization")).toBe(`Bearer ${apiKey}`);
      expectNoSecrets(captured);
      expect(captured.body).toMatchObject({
        model: model.id,
        metadata: {
          decision_model_id: model.id,
          decision_model_version: model.version,
          definition_id: definition.id,
          definition_version: String(definition.version),
          definition_hash: definition.hash,
        },
      });
      expect(Array.isArray(captured.body.input)).toBe(true);
      const userPayload = JSON.parse(
        captured.body.input.find((entry: any) => entry.role === "user").content,
      );
      expect(userPayload).toMatchObject({
        model,
        definition: {
          id: definition.id,
          version: definition.version,
          hash: definition.hash,
        },
        input: sanitizedInput,
      });
    } finally {
      stub.stop();
    }
  });
});

describe("Gemini Decisions adapter", () => {
  test("uses generateContent with sanitized input and JSON response parsing", async () => {
    const stub = await startStub(() =>
      Response.json({
        candidates: [
          {
            content: {
              role: "model",
              parts: [
                {
                  text: JSON.stringify(
                    identifiedOutput({
                      recommendedAlternative: "low",
                      confidence: 0.91,
                      justification: "Baixo esforço recomendado pelo stub.",
                    }),
                  ),
                },
              ],
            },
          },
        ],
      }),
    );
    try {
      const adapter = createGeminiDecisionsAdapter({
        model,
        apiKey,
        baseUrl: `${stub.baseUrl}/v1beta`,
        timeoutMs: 2000,
      });
      const result = await evaluateDecisionModel(adapter, {
        definition,
        input: rawInput,
      });
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result.recommendation).toMatchObject({
        definitionId: definition.id,
        definitionVersion: definition.version,
        definitionHash: definition.hash,
        model,
        recommendedAlternative: "low",
        alternativeLabel: "Baixo",
        confidence: 0.91,
        justification: "Baixo esforço recomendado pelo stub.",
        advisoryOnly: true,
        authorizesEffect: false,
      });
      expect(stub.requests).toHaveLength(1);
      const captured = stub.requests[0]!;
      expect(captured.method).toBe("POST");
      expect(captured.path).toBe(
        `/v1beta/models/${model.id}:generateContent`,
      );
      expect(captured.headers.get("x-goog-api-key")).toBe(apiKey);
      expect(captured.headers.get("authorization")).toBeNull();
      expectNoSecrets(captured);
      expect(captured.body).toMatchObject({
        generationConfig: { responseMimeType: "application/json" },
      });
      const partText = captured.body.contents[0].parts[0].text;
      const payload = JSON.parse(partText);
      expect(payload).toMatchObject({
        model,
        definition: {
          id: definition.id,
          version: definition.version,
          hash: definition.hash,
        },
        input: sanitizedInput,
      });
    } finally {
      stub.stop();
    }
  });
});

const validSelection = {
  recommendedAlternative: "medium",
  confidence: 0.82,
  justification: "Resposta válida do stub.",
};

const validCandidate = identifiedOutput(validSelection);

type ProviderCase = {
  provider: "jev" | "openai-decisions" | "gemini-decisions";
  create: (baseUrl: string, timeoutMs?: number) => DecisionModelAdapter;
  path: string;
  baseUrlFor: (stub: { baseUrl: string }) => string;
  authenticate: (headers: Headers) => void;
  wrap: (candidate: Record<string, unknown>) => unknown;
};

const providerCases: ProviderCase[] = [
  {
    provider: "jev",
    create: (baseUrl, timeoutMs = 2000) =>
      createJevDecisionModelAdapter({ model, apiKey, baseUrl, timeoutMs }),
    path: "/v1/decisions",
    baseUrlFor: (stub) => stub.baseUrl,
    authenticate: (headers) => {
      expect(headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    },
    wrap: (candidate) => ({ decision: candidate }),
  },
  {
    provider: "openai-decisions",
    create: (baseUrl, timeoutMs = 2000) =>
      createOpenAIDecisionsAdapter({ model, apiKey, baseUrl, timeoutMs }),
    path: "/v1/responses",
    baseUrlFor: (stub) => `${stub.baseUrl}/v1`,
    authenticate: (headers) => {
      expect(headers.get("authorization")).toBe(`Bearer ${apiKey}`);
    },
    wrap: (candidate) => ({
      output: [
        {
          type: "message",
          content: [
            { type: "output_text", text: JSON.stringify(candidate) },
          ],
        },
      ],
    }),
  },
  {
    provider: "gemini-decisions",
    create: (baseUrl, timeoutMs = 2000) =>
      createGeminiDecisionsAdapter({ model, apiKey, baseUrl, timeoutMs }),
    path: `/v1beta/models/${model.id}:generateContent`,
    baseUrlFor: (stub) => `${stub.baseUrl}/v1beta`,
    authenticate: (headers) => {
      expect(headers.get("x-goog-api-key")).toBe(apiKey);
    },
    wrap: (candidate) => ({
      candidates: [{ content: { parts: [{ text: JSON.stringify(candidate) }] } }],
    }),
  },
];

for (const providerCase of providerCases) {
  describe(`${providerCase.provider} contract failures`, () => {
    test("classifies invalid structured answers and malformed JSON as invalid-response", async () => {
      let malformed = false;
      const stub = await startStub(() =>
        malformed
          ? new Response("{not-json", {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : Response.json(
              providerCase.wrap({
                ...validCandidate,
                recommendedAlternative: "premium",
              }),
            ),
      );
      try {
        const adapter = providerCase.create(providerCase.baseUrlFor(stub));
        const structured = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(structured.ok).toBe(false);
        if (!structured.ok) {
          expect(structured.failure.reason).toBe("invalid-response");
          expect(structured.reasons).toContain("unknown-alternative");
          expect(structured.failure.outputReasons).toContain(
            "unknown-alternative",
          );
          expect(JSON.stringify(structured)).not.toContain(apiKey);
        }
        expect(stub.requests[0]?.path).toBe(providerCase.path);
        providerCase.authenticate(stub.requests[0]!.headers);

        malformed = true;
        const invalidJson = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(invalidJson.ok).toBe(false);
        if (!invalidJson.ok) {
          expect(invalidJson.failure.reason).toBe("invalid-response");
          expect(invalidJson.failure.retryable).toBe(false);
          expect(JSON.stringify(invalidJson)).not.toContain(apiKey);
        }
      } finally {
        stub.stop();
      }
    });

    test("respects timeout and classifies it explicitly", async () => {
      const stub = await startStub(async () => {
        await Bun.sleep(250);
        return Response.json(providerCase.wrap(validCandidate));
      });
      try {
        const adapter = providerCase.create(
          providerCase.baseUrlFor(stub),
          40,
        );
        const result = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reasons).toContain("timeout");
          expect(result.failure).toMatchObject({
            reason: "timeout",
            retryable: true,
            status: null,
          });
          expect(JSON.stringify(result)).not.toContain(apiKey);
        }
      } finally {
        stub.stop();
      }
    });

    test("classifies unavailable network and 503 responses", async () => {
      const gone = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        fetch: () => Response.json({}),
      });
      const closedPort = gone.port;
      gone.stop(true);
      const unavailableAdapter = providerCase.create(
        `http://127.0.0.1:${closedPort}`,
        1000,
      );
      const networkFailure = await evaluateDecisionModel(unavailableAdapter, {
        definition,
        input: rawInput,
      });
      expect(networkFailure.ok).toBe(false);
      if (!networkFailure.ok) {
        expect(networkFailure.reasons).toContain("unavailable");
        expect(networkFailure.failure).toMatchObject({
          reason: "unavailable",
          retryable: true,
          status: null,
        });
      }

      const stub = await startStub(() =>
        new Response("service unavailable", { status: 503 }),
      );
      try {
        const adapter = providerCase.create(providerCase.baseUrlFor(stub));
        const result = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.failure).toMatchObject({
            reason: "unavailable",
            retryable: true,
            status: 503,
          });
        }
      } finally {
        stub.stop();
      }
    });

    test("classifies API errors without echoing credentials or response bodies", async () => {
      const stub = await startStub(() =>
        Response.json(
          { error: `invalid credential ${apiKey} token=ghp_shouldNeverLeak1234567890` },
          { status: 401 },
        ),
      );
      try {
        const adapter = providerCase.create(providerCase.baseUrlFor(stub));
        const result = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reasons).toContain("api-error");
          expect(result.failure).toMatchObject({
            reason: "api-error",
            retryable: false,
            status: 401,
          });
          expect(JSON.stringify(result)).not.toContain(apiKey);
          expect(JSON.stringify(result)).not.toContain("ghp_");
          expect(JSON.stringify(result)).not.toContain("invalid credential");
        }
      } finally {
        stub.stop();
      }
    });

    test("validates definition version, hash and model identity in provider responses", async () => {
      let responseCandidate: Record<string, unknown> = { ...validCandidate };
      const stub = await startStub(() =>
        Response.json(providerCase.wrap(responseCandidate)),
      );
      try {
        const adapter = providerCase.create(providerCase.baseUrlFor(stub));
        responseCandidate = {
          ...validCandidate,
          definitionVersion: definition.version + 1,
        };
        const wrongVersion = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(wrongVersion.ok).toBe(false);
        if (!wrongVersion.ok) {
          expect(wrongVersion.failure.reason).toBe("invalid-response");
          expect(wrongVersion.reasons).toContain("version-mismatch");
        }

        responseCandidate = {
          ...validCandidate,
          definitionHash: "0".repeat(64),
        };
        const wrongHash = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(wrongHash.ok).toBe(false);
        if (!wrongHash.ok) {
          expect(wrongHash.failure.reason).toBe("invalid-response");
          expect(wrongHash.reasons).toContain("hash-mismatch");
        }

        responseCandidate = {
          ...validCandidate,
          model: { id: "other-model", version: "9.9.9" },
        };
        const wrongModel = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(wrongModel.ok).toBe(false);
        if (!wrongModel.ok) {
          expect(wrongModel.failure.reason).toBe("invalid-response");
          expect(wrongModel.reasons).toContain("invalid-model");
        }
      } finally {
        stub.stop();
      }
    });

    test("rejects responses that omit definition or model identity fields", async () => {
      let responseCandidate: Record<string, unknown> = { ...validCandidate };
      const stub = await startStub(() =>
        Response.json(providerCase.wrap(responseCandidate)),
      );
      try {
        const adapter = providerCase.create(providerCase.baseUrlFor(stub));
        for (const field of [
          "definitionId",
          "definitionVersion",
          "definitionHash",
          "model",
        ] as const) {
          responseCandidate = { ...validCandidate };
          delete responseCandidate[field];
          const result = await evaluateDecisionModel(adapter, {
            definition,
            input: rawInput,
          });
          expect(result.ok).toBe(false);
          if (!result.ok) {
            expect(result.failure.reason).toBe("invalid-response");
            expect(result.failure.outputReasons).toContain("missing-field");
          }
        }
      } finally {
        stub.stop();
      }
    });
  });
}

describe("decision adapter cost reporting", () => {
  test("exposes configured cost and per-call cost for every HTTP adapter", () => {
    const cost = { amount: 0.015, currency: "usd" };
    for (const create of [
      (options: Record<string, unknown>) =>
        createJevDecisionModelAdapter({
          model,
          apiKey,
          baseUrl: "http://127.0.0.1:1",
          timeoutMs: 1000,
          ...options,
        } as any),
      (options: Record<string, unknown>) =>
        createOpenAIDecisionsAdapter({
          model,
          apiKey,
          baseUrl: "http://127.0.0.1:1",
          timeoutMs: 1000,
          ...options,
        } as any),
      (options: Record<string, unknown>) =>
        createGeminiDecisionsAdapter({
          model,
          apiKey,
          baseUrl: "http://127.0.0.1:1",
          timeoutMs: 1000,
          ...options,
        } as any),
    ]) {
      const adapter = create({ cost, costPerCallUsd: 0.02 });
      expect(adapter.cost).toEqual({ amount: 0.015, currency: "USD" });
      expect(adapter.costPerCallUsd).toBe(0.02);
    }
  });
});

describe("fixture adapter contract conformance", () => {
  test("covers valid, invalid, timeout and unavailable outcomes", async () => {
    let captured: any = null;
    const valid = createFixtureDecisionModelAdapter({
      model,
      select: (request) => {
        captured = request;
        return validCandidate;
      },
    });
    const ok = await evaluateDecisionModel(valid, {
      definition,
      input: rawInput,
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.recommendation).toMatchObject({
        ...validCandidate,
        advisoryOnly: true,
        authorizesEffect: false,
      });
    }
    expect(captured?.input).toEqual(sanitizedInput);
    expect(JSON.stringify(captured)).not.toContain(apiKey);
    expect(JSON.stringify(captured)).not.toContain("ghp_");
    expect(JSON.stringify(captured)).not.toContain("conversa completa");

    const invalid = createFixtureDecisionModelAdapter({
      model,
      select: () => ({ ...validCandidate, recommendedAlternative: "premium" }),
    });
    const invalidResult = await evaluateDecisionModel(invalid, {
      definition,
      input: rawInput,
    });
    expect(invalidResult.ok).toBe(false);
    if (!invalidResult.ok) {
      expect(invalidResult.failure.reason).toBe("invalid-response");
      expect(invalidResult.reasons).toContain("unknown-alternative");
    }

    const timeout = createFixtureDecisionModelAdapter({
      model,
      select: () => {
        throw new DecisionModelAdapterError({
          reason: "timeout",
          message: "fixture timeout",
        });
      },
    });
    const timeoutResult = await evaluateDecisionModel(timeout, {
      definition,
      input: rawInput,
    });
    expect(timeoutResult.ok).toBe(false);
    if (!timeoutResult.ok) {
      expect(timeoutResult.failure.reason).toBe("timeout");
      expect(timeoutResult.failure.retryable).toBe(true);
    }

    const unavailable = createFixtureDecisionModelAdapter({
      model,
      select: () => {
        throw new DecisionModelAdapterError({
          reason: "unavailable",
          message: "fixture unavailable",
        });
      },
    });
    const unavailableResult = await evaluateDecisionModel(unavailable, {
      definition,
      input: rawInput,
    });
    expect(unavailableResult.ok).toBe(false);
    if (!unavailableResult.ok) {
      expect(unavailableResult.failure.reason).toBe("unavailable");
      expect(unavailableResult.failure.retryable).toBe(true);
    }
  });
});

describe("configuration-driven adapter selection", () => {
  test("swaps providers and fixture by configuration without changing the evaluator", async () => {
    const configModel = {
      id: "config-selected-model",
      version: "2026-12-18.2",
    };
    let responseCandidate = identifiedOutput({
      ...validSelection,
      model: configModel,
    } as any);
    const stub = await startStub((request) => {
      const pathname = new URL(request.url).pathname;
      if (pathname === "/v1/decisions") {
        return Response.json({ decision: responseCandidate });
      }
      if (pathname === "/v1/responses") {
        return Response.json(providerCases[1]!.wrap(responseCandidate));
      }
      if (pathname.endsWith(":generateContent")) {
        return Response.json(providerCases[2]!.wrap(responseCandidate));
      }
      return new Response("not found", { status: 404 });
    });
    try {
      const configs = [
        {
          provider: "jev" as const,
          model: configModel,
          apiKey,
          baseUrl: stub.baseUrl,
          timeoutMs: 2000,
        },
        {
          provider: "openai-decisions" as const,
          model: configModel,
          apiKey,
          baseUrl: `${stub.baseUrl}/v1`,
          timeoutMs: 2000,
        },
        {
          provider: "gemini-decisions" as const,
          model: configModel,
          apiKey,
          baseUrl: `${stub.baseUrl}/v1beta`,
          timeoutMs: 2000,
        },
      ];
      for (const config of configs) {
        const adapter = createDecisionModelAdapterFromConfig(config);
        expect(adapter.model).toEqual(configModel);
        const result = await evaluateDecisionModel(adapter, {
          definition,
          input: rawInput,
        });
        expect(result.ok).toBe(true);
        if (result.ok) {
          expect(result.recommendation).toMatchObject({
            definitionId: definition.id,
            definitionVersion: definition.version,
            definitionHash: definition.hash,
            model: configModel,
            recommendedAlternative: "medium",
            advisoryOnly: true,
            authorizesEffect: false,
          });
        }
      }

      const fixtureAdapter = createDecisionModelAdapterFromConfig(
        { provider: "fixture", model: configModel, timeoutMs: 2000 },
        {
          fixture: {
            select: () => validCandidate,
          },
        },
      );
      const fixtureResult = await evaluateDecisionModel(fixtureAdapter, {
        definition,
        input: rawInput,
      });
      expect(fixtureResult.ok).toBe(true);
      if (fixtureResult.ok) {
        expect(fixtureResult.recommendation.model).toEqual(configModel);
      }

      const env = {
        FACTORY_DECISION_MODEL_PROVIDER: "openai-decisions",
        FACTORY_DECISION_MODEL_ID: configModel.id,
        FACTORY_DECISION_MODEL_VERSION: configModel.version,
        FACTORY_DECISION_MODEL_API_KEY: apiKey,
        FACTORY_DECISION_MODEL_BASE_URL: `${stub.baseUrl}/v1`,
        FACTORY_DECISION_MODEL_TIMEOUT_MS: "2000",
        FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "0.015",
      };
      const resolved = resolveDecisionModelAdapter(env);
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.config?.provider).toBe("openai-decisions");
        expect(resolved.adapter?.model).toEqual(configModel);
        expect(resolved.adapter?.costPerCallUsd).toBe(0.015);
        const result = await evaluateDecisionModel(resolved.adapter!, {
          definition,
          input: rawInput,
        });
        expect(result.ok).toBe(true);
      }
      const fromEnv = createDecisionModelAdapterFromEnv(env);
      expect(fromEnv?.model).toEqual(configModel);
      expect(createDecisionModelAdapterFromEnv({})).toBeNull();
    } finally {
      stub.stop();
    }
  });
});
