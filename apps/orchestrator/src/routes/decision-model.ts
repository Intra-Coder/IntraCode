import {
  buildHistoricalCaseFromRun,
  DECISION_IDENTIFIER_PATTERN,
  DecisionModelContractError,
  type DecisionModelReference,
  evaluateHistoricalCaseSet,
  type HistoricalCase,
  type HistoricalRunSource,
  isPlainObject,
  parseDecisionModelDefinitionRegistration,
  redactSensitiveText,
  validateDecisionModelOutput,
  validateHistoricalCaseSetContent,
} from "@software-factory/core";
import { parseDecisionModelCostPerCallUsd } from "@software-factory/decisions";
import { StoreError } from "@software-factory/store";
import {
  historicalDefinitionModel,
  resolveEvaluationAdapter,
} from "../evaluation-adapter";
import { json, parseOptionalPositiveInteger } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";

function resolveCostPerCallUsd(
  env: Record<string, string | undefined>,
): { ok: true; value: number | null } | { ok: false; error: string } {
  return parseDecisionModelCostPerCallUsd(
    env.FACTORY_DECISION_MODEL_COST_PER_CALL_USD,
  );
}

export async function handleDecisionModelRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { evaluationKnownSecrets, store, env, options } = ctx;
  const { request, url, path } = call;

  if (path === "/api/decision-definitions" && request.method === "POST") {
    const parsed = parseDecisionModelDefinitionRegistration(
      await request.json(),
      { knownSecrets: evaluationKnownSecrets },
    );
    if (!parsed.ok) {
      return json(
        {
          error: `invalid decision definition: ${parsed.errors.join("; ")}`,
          reasons: parsed.reasons,
          errors: parsed.errors,
        },
        400,
      );
    }
    try {
      const result = await store.createDecisionDefinition({
        content: parsed.content,
        requestedVersion: parsed.requestedVersion,
      });
      if (result.created && typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "decision-definition.recorded",
          {
            definitionId: result.definition.definitionId,
            version: result.definition.version,
            hash: result.definition.hash,
          },
          `decision-definition:${result.definition.definitionId}:${result.definition.version}:recorded`,
        );
      }
      return json(result.definition, result.created ? 201 : 200);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "decision-definition-conflict") {
          return json(
            { error: error.message, reasons: ["version-conflict"] },
            409,
          );
        }
        if (error.code === "decision-definition-invalid") {
          return json(
            { error: error.message, reasons: ["invalid-version"] },
            400,
          );
        }
      }
      throw error;
    }
  }

  if (path === "/api/decision-definitions" && request.method === "GET") {
    const definitionId =
      url.searchParams.get("id") ??
      url.searchParams.get("definitionId") ??
      undefined;
    const latest = url.searchParams.get("latest") === "true";
    const rawLimit = Number(url.searchParams.get("limit") ?? 500);
    return json(
      await store.listDecisionDefinitions({
        definitionId,
        latest,
        limit: Number.isFinite(rawLimit) ? rawLimit : 500,
      }),
    );
  }

  const decisionDefinitionValidateMatch = path.match(
    /^\/api\/decision-definitions\/([^/]+)\/versions\/([^/]+)\/validate$/,
  );
  if (decisionDefinitionValidateMatch && request.method === "POST") {
    const definitionIdValue = decodeURIComponent(
      decisionDefinitionValidateMatch[1]!,
    );
    const version = Number(decisionDefinitionValidateMatch[2]);
    if (!Number.isSafeInteger(version) || version < 1) {
      return json(
        {
          error: "version must be a positive integer",
          reasons: ["invalid-version"],
        },
        400,
      );
    }
    const definition = await store.getDecisionDefinition(
      definitionIdValue,
      version,
    );
    if (!definition) {
      return json({ error: "decision definition not found" }, 404);
    }
    const validation = validateDecisionModelOutput(
      await request.json(),
      {
        id: definition.definitionId,
        version: definition.version,
        hash: definition.hash,
        title: definition.title,
        description: definition.description,
        question: definition.question,
        alternatives: definition.alternatives,
        thresholds: definition.thresholds,
      },
      { knownSecrets: evaluationKnownSecrets },
    );
    if (!validation.ok) {
      return json(
        {
          ok: false,
          reasons: validation.reasons,
          errors: validation.errors,
        },
        422,
      );
    }
    const used =
      typeof store.markDecisionDefinitionUsed === "function"
        ? await store.markDecisionDefinitionUsed(
            definition.definitionId,
            definition.version,
          )
        : definition;
    if (typeof store.addEvent === "function") {
      await store.addEvent(null, "decision-recommendation.validated", {
        definitionId: definition.definitionId,
        version: definition.version,
        hash: definition.hash,
        model: validation.recommendation.model,
        recommendedAlternative:
          validation.recommendation.recommendedAlternative,
        confidence: validation.recommendation.confidence,
        advisoryOnly: true,
        authorizesEffect: false,
      });
    }
    return json({
      ok: true,
      recommendation: validation.recommendation,
      definition: {
        definitionId: definition.definitionId,
        version: definition.version,
        hash: definition.hash,
        usedAt: used?.usedAt ?? null,
      },
    });
  }

  const decisionDefinitionVersionMatch = path.match(
    /^\/api\/decision-definitions\/([^/]+)\/versions\/([^/]+)$/,
  );
  if (decisionDefinitionVersionMatch && request.method === "GET") {
    const definitionIdValue = decodeURIComponent(
      decisionDefinitionVersionMatch[1]!,
    );
    const version = Number(decisionDefinitionVersionMatch[2]);
    if (!Number.isSafeInteger(version) || version < 1) {
      return json(
        {
          error: "version must be a positive integer",
          reasons: ["invalid-version"],
        },
        400,
      );
    }
    const definition = await store.getDecisionDefinition(
      definitionIdValue,
      version,
    );
    return definition
      ? json(definition)
      : json({ error: "decision definition not found" }, 404);
  }

  const decisionDefinitionMatch = path.match(
    /^\/api\/decision-definitions\/([^/]+)$/,
  );
  if (decisionDefinitionMatch && request.method === "GET") {
    const definition = await store.getDecisionDefinition(
      decodeURIComponent(decisionDefinitionMatch[1]!),
    );
    return definition
      ? json(definition)
      : json({ error: "decision definition not found" }, 404);
  }

  if (path === "/api/historical-case-sets" && request.method === "POST") {
    const body = await request.json();
    if (!isPlainObject(body)) {
      return json(
        {
          error: "historical case set must be an object",
          reasons: ["invalid-case-set"],
        },
        400,
      );
    }
    const allowedKeys = new Set([
      "id",
      "title",
      "description",
      "runIds",
      "version",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return json(
          {
            error: redactSensitiveText(
              `unexpected key at $.${key}`,
              evaluationKnownSecrets,
            ),
            reasons: ["invalid-case-set"],
          },
          400,
        );
      }
    }
    let requestedVersion: number | null = null;
    if (body.version !== undefined && body.version !== null) {
      if (
        typeof body.version !== "number" ||
        !Number.isSafeInteger(body.version) ||
        body.version < 1
      ) {
        return json(
          {
            error: "version must be a positive integer",
            reasons: ["invalid-version"],
          },
          400,
        );
      }
      requestedVersion = body.version;
    }
    const rawRunIds = body.runIds;
    if (
      !Array.isArray(rawRunIds) ||
      rawRunIds.length === 0 ||
      rawRunIds.some((entry) => typeof entry !== "string" || !entry.trim())
    ) {
      return json(
        {
          error: "runIds must be a non-empty string array",
          reasons: ["invalid-case-set"],
        },
        400,
      );
    }
    const runIds = (rawRunIds as string[]).map((entry) => entry.trim());
    if (new Set(runIds).size !== runIds.length) {
      return json(
        {
          error: "runIds must not contain duplicates",
          reasons: ["duplicate-id"],
        },
        400,
      );
    }
    const cases: HistoricalCase[] = [];
    for (const runId of runIds) {
      const run = await store.getRun(runId);
      if (!run) {
        return json({ error: "run not found", reasons: ["invalid-case"] }, 400);
      }
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(run.projectId)
          : null;
      try {
        cases.push(
          buildHistoricalCaseFromRun(
            {
              run: run as unknown as HistoricalRunSource["run"],
              project,
              labels: [],
            },
            { knownSecrets: evaluationKnownSecrets },
          ),
        );
      } catch (error) {
        if (error instanceof DecisionModelContractError) {
          return json(
            {
              error: redactSensitiveText(error.message, evaluationKnownSecrets),
              reasons: [error.reason],
            },
            400,
          );
        }
        throw error;
      }
    }
    const validated = validateHistoricalCaseSetContent(
      {
        id: body.id,
        title: body.title,
        description: body.description,
        cases,
      },
      { knownSecrets: evaluationKnownSecrets },
    );
    if (!validated.ok) {
      return json(
        {
          error: `invalid historical case set: ${validated.errors.join("; ")}`,
          reasons: validated.reasons,
          errors: validated.errors,
        },
        400,
      );
    }
    try {
      const result = await store.createHistoricalCaseSet({
        content: validated.content,
        requestedVersion,
      });
      if (result.created && typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "historical-case-set.recorded",
          {
            setId: result.caseSet.setId,
            version: result.caseSet.version,
            hash: result.caseSet.hash,
            caseCount: result.caseSet.cases.length,
          },
          `historical-case-set:${result.caseSet.setId}:${result.caseSet.version}:recorded`,
        );
      }
      return json(result.caseSet, result.created ? 201 : 200);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "historical-case-set-conflict") {
          return json(
            { error: error.message, reasons: ["version-conflict"] },
            409,
          );
        }
        if (error.code === "historical-case-set-invalid") {
          return json(
            { error: error.message, reasons: ["invalid-version"] },
            400,
          );
        }
      }
      throw error;
    }
  }

  if (path === "/api/historical-case-sets" && request.method === "GET") {
    const setId =
      url.searchParams.get("id") ?? url.searchParams.get("setId") ?? undefined;
    const latest = url.searchParams.get("latest") === "true";
    const rawLimit = Number(url.searchParams.get("limit") ?? 500);
    return json(
      await store.listHistoricalCaseSets({
        setId,
        latest,
        limit: Number.isFinite(rawLimit) ? rawLimit : 500,
      }),
    );
  }

  const historicalCaseSetVersionMatch = path.match(
    /^\/api\/historical-case-sets\/([^/]+)\/versions\/([^/]+)$/,
  );
  if (historicalCaseSetVersionMatch && request.method === "GET") {
    const setId = decodeURIComponent(historicalCaseSetVersionMatch[1]!);
    const parsedVersion = parseOptionalPositiveInteger(
      historicalCaseSetVersionMatch[2]!,
    );
    if (!parsedVersion.ok || parsedVersion.value === undefined) {
      return json(
        {
          error: "version must be a positive integer",
          reasons: ["invalid-version"],
        },
        400,
      );
    }
    const caseSet = await store.getHistoricalCaseSet(
      setId,
      parsedVersion.value,
    );
    return caseSet
      ? json(caseSet)
      : json({ error: "historical case set not found" }, 404);
  }

  const historicalCaseSetMatch = path.match(
    /^\/api\/historical-case-sets\/([^/]+)$/,
  );
  if (historicalCaseSetMatch && request.method === "GET") {
    const caseSet = await store.getHistoricalCaseSet(
      decodeURIComponent(historicalCaseSetMatch[1]!),
    );
    return caseSet
      ? json(caseSet)
      : json({ error: "historical case set not found" }, 404);
  }

  if (path === "/api/decision-evaluations" && request.method === "POST") {
    const body = await request.json();
    if (!isPlainObject(body)) {
      return json(
        {
          error: "decision evaluation request must be an object",
          reasons: ["invalid-evaluation"],
        },
        400,
      );
    }
    const allowedKeys = new Set([
      "caseSetId",
      "caseSetVersion",
      "definitionId",
      "definitionVersion",
      "model",
    ]);
    for (const key of Object.keys(body)) {
      if (!allowedKeys.has(key)) {
        return json(
          {
            error: redactSensitiveText(
              `unexpected key at $.${key}`,
              evaluationKnownSecrets,
            ),
            reasons: ["invalid-evaluation"],
          },
          400,
        );
      }
    }
    const caseSetId =
      typeof body.caseSetId === "string" ? body.caseSetId.trim() : "";
    const definitionId =
      typeof body.definitionId === "string" ? body.definitionId.trim() : "";
    if (!caseSetId || !definitionId) {
      return json(
        {
          error: "caseSetId and definitionId are required",
          reasons: ["missing-field"],
        },
        400,
      );
    }
    const parseBodyVersion = (
      field: "caseSetVersion" | "definitionVersion",
    ):
      | { ok: true; value: number | undefined }
      | { ok: false; error: string } => {
      const raw = body[field];
      if (raw === undefined || raw === null) {
        return { ok: true, value: undefined };
      }
      if (typeof raw !== "number" || !Number.isSafeInteger(raw) || raw < 1) {
        return {
          ok: false,
          error: `${field} must be a positive integer`,
        };
      }
      return { ok: true, value: raw };
    };
    const caseSetVersion = parseBodyVersion("caseSetVersion");
    const definitionVersion = parseBodyVersion("definitionVersion");
    if (!caseSetVersion.ok || !definitionVersion.ok) {
      return json(
        {
          error: !caseSetVersion.ok
            ? caseSetVersion.error
            : !definitionVersion.ok
              ? definitionVersion.error
              : "invalid version",
          reasons: ["invalid-version"],
        },
        400,
      );
    }
    let requestedModel: DecisionModelReference | null = null;
    if (body.model !== undefined && body.model !== null) {
      if (!isPlainObject(body.model)) {
        return json(
          {
            error: "model must be an object with id and version",
            reasons: ["invalid-model"],
          },
          400,
        );
      }
      const modelKeys = Object.keys(body.model);
      if (
        modelKeys.some((key) => key !== "id" && key !== "version") ||
        typeof body.model.id !== "string" ||
        !DECISION_IDENTIFIER_PATTERN.test(body.model.id) ||
        typeof body.model.version !== "string" ||
        !DECISION_IDENTIFIER_PATTERN.test(body.model.version)
      ) {
        return json(
          {
            error: "model must be an object with valid id and version",
            reasons: ["invalid-model"],
          },
          400,
        );
      }
      requestedModel = {
        id: body.model.id,
        version: body.model.version,
      };
    }
    const caseSetRecord = await store.getHistoricalCaseSet(
      caseSetId,
      caseSetVersion.value,
    );
    if (!caseSetRecord) {
      return json({ error: "historical case set not found" }, 404);
    }
    const definitionRecord = await store.getDecisionDefinition(
      definitionId,
      definitionVersion.value,
    );
    if (!definitionRecord) {
      return json({ error: "decision definition not found" }, 404);
    }
    const resolvedAdapter = resolveEvaluationAdapter(ctx, requestedModel);
    if (!resolvedAdapter.ok) {
      return json(
        { error: resolvedAdapter.error, reasons: resolvedAdapter.reasons },
        resolvedAdapter.status,
      );
    }
    const costResolution = resolveCostPerCallUsd(env);
    if (!costResolution.ok) {
      return json(
        { error: costResolution.error, reasons: ["invalid-config"] },
        400,
      );
    }
    let evaluation;
    try {
      evaluation = await evaluateHistoricalCaseSet(resolvedAdapter.adapter, {
        definition: historicalDefinitionModel(definitionRecord),
        caseSet: {
          id: caseSetRecord.setId,
          version: caseSetRecord.version,
          hash: caseSetRecord.hash,
          title: caseSetRecord.title,
          description: caseSetRecord.description,
          cases: caseSetRecord.cases,
        },
        knownSecrets: evaluationKnownSecrets,
        costPerCallUsd: costResolution.value,
        now: options.evaluationClock,
      });
    } catch (error) {
      if (error instanceof DecisionModelContractError) {
        return json(
          {
            error: redactSensitiveText(error.message, evaluationKnownSecrets),
            reasons: [error.reason],
          },
          400,
        );
      }
      throw error;
    }
    const stored = await store.createDecisionEvaluation({
      definition: evaluation.definition,
      caseSet: evaluation.caseSet,
      model: evaluation.model,
      cases: evaluation.cases,
      summary: evaluation.summary,
    });
    if (typeof store.markDecisionDefinitionUsed === "function") {
      await store.markDecisionDefinitionUsed(
        definitionRecord.definitionId,
        definitionRecord.version,
      );
    }
    if (typeof store.addEvent === "function") {
      await store.addEvent(
        null,
        "decision-evaluation.recorded",
        {
          evaluationId: stored.id,
          definition: stored.definition,
          caseSet: stored.caseSet,
          model: stored.model,
          summary: stored.summary,
          advisoryOnly: true,
          authorizesEffect: false,
        },
        `decision-evaluation:${stored.id}:recorded`,
      );
    }
    return json(stored, 201);
  }

  if (
    path === "/api/decision-evaluations/compare" &&
    request.method === "GET"
  ) {
    const caseSetId = (
      url.searchParams.get("caseSetId") ??
      url.searchParams.get("setId") ??
      ""
    ).trim();
    if (!caseSetId) {
      return json({ error: "caseSetId is required" }, 400);
    }
    const parsedVersion = parseOptionalPositiveInteger(
      url.searchParams.get("caseSetVersion") ??
        url.searchParams.get("setVersion"),
    );
    if (!parsedVersion.ok) {
      return json({ error: parsedVersion.error }, 400);
    }
    if (typeof store.getHistoricalCaseSet === "function") {
      const caseSet = await store.getHistoricalCaseSet(
        caseSetId,
        parsedVersion.value,
      );
      if (!caseSet) {
        return json({ error: "historical case set not found" }, 404);
      }
    }
    const evaluations = await store.listDecisionEvaluations({
      caseSetId,
      caseSetVersion: parsedVersion.value,
      definitionId: url.searchParams.get("definitionId") ?? undefined,
      modelId: url.searchParams.get("modelId") ?? undefined,
    });
    const rows = evaluations
      .slice()
      .sort(
        (left, right) =>
          left.definition.id.localeCompare(right.definition.id) ||
          left.definition.version - right.definition.version ||
          left.model.id.localeCompare(right.model.id) ||
          left.model.version.localeCompare(right.model.version) ||
          left.createdAt.localeCompare(right.createdAt) ||
          left.id.localeCompare(right.id),
      )
      .map((record) => ({
        evaluationId: record.id,
        createdAt: record.createdAt,
        definition: record.definition,
        caseSet: record.caseSet,
        model: record.model,
        totalCases: record.summary.totalCases,
        recommendedCases: record.summary.recommendedCases,
        agreement: record.summary.agreement,
        cost: record.summary.cost,
        latency: record.summary.latency,
        failures: {
          total: record.summary.failedCases,
          byReason: record.summary.failuresByReason,
        },
        advisoryOnly: true as const,
        authorizesEffect: false as const,
      }));
    return json({
      caseSet: {
        id: caseSetId,
        version: parsedVersion.value ?? null,
      },
      evaluations: rows,
    });
  }

  if (path === "/api/decision-evaluations" && request.method === "GET") {
    const parsedCaseSetVersion = parseOptionalPositiveInteger(
      url.searchParams.get("caseSetVersion") ??
        url.searchParams.get("setVersion"),
    );
    const parsedDefinitionVersion = parseOptionalPositiveInteger(
      url.searchParams.get("definitionVersion"),
    );
    if (!parsedCaseSetVersion.ok) {
      return json({ error: parsedCaseSetVersion.error }, 400);
    }
    if (!parsedDefinitionVersion.ok) {
      return json({ error: parsedDefinitionVersion.error }, 400);
    }
    const rawLimit = Number(url.searchParams.get("limit") ?? 200);
    return json(
      await store.listDecisionEvaluations({
        caseSetId: url.searchParams.get("caseSetId") ?? undefined,
        caseSetVersion: parsedCaseSetVersion.value,
        definitionId: url.searchParams.get("definitionId") ?? undefined,
        definitionVersion: parsedDefinitionVersion.value,
        modelId: url.searchParams.get("modelId") ?? undefined,
        modelVersion: url.searchParams.get("modelVersion") ?? undefined,
        limit: Number.isFinite(rawLimit) ? rawLimit : 200,
      }),
    );
  }

  const decisionEvaluationMatch = path.match(
    /^\/api\/decision-evaluations\/([^/]+)$/,
  );
  if (decisionEvaluationMatch && request.method === "GET") {
    const evaluation = await store.getDecisionEvaluation(
      decodeURIComponent(decisionEvaluationMatch[1]!),
    );
    return evaluation
      ? json(evaluation)
      : json({ error: "decision evaluation not found" }, 404);
  }

  return null;
}
