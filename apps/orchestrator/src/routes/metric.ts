import {
  COST_DIMENSIONS,
  type CostDimension,
  type CostReportFilter,
  isMetricDefinitionId,
  isPlainObject,
  parseMetricDefinitionRegistration,
  summarizeCi,
  validatePriceEntry,
} from "@software-factory/core";
import { StoreError } from "@software-factory/store";
import { githubSamples } from "../ci-operations";
import { json, parseOptionalPositiveInteger } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";

export async function handleMetricRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store } = ctx;
  const { request, url, path } = call;

  if (path === "/api/prices" && request.method === "GET")
    return json(await store.listPrices());
  if (path === "/api/prices" && request.method === "POST") {
    const body = (await request.json().catch(() => null)) as unknown;
    const price = validatePriceEntry(body);
    if (!price.ok) return json({ error: price.error }, 400);
    const { actor } = body as { actor?: { id?: unknown } };
    try {
      return json(
        await store.addPrice({
          price: price.value,
          createdBy: String(actor?.id ?? "local-operator"),
        }),
        201,
      );
    } catch (error) {
      if (error instanceof StoreError && error.code === "price-exists")
        return json({ error: error.message }, 409);
      throw error;
    }
  }
  if (path === "/api/skills" && request.method === "GET")
    return json(
      await store.listSkillUsage({
        projectId: url.searchParams.get("projectId"),
      }),
    );
  if (path === "/api/ci/experiments" && request.method === "GET")
    return json(
      await store.listCiExperiments({
        projectId: url.searchParams.get("projectId"),
      }),
    );
  if (path === "/api/ci/report" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId");
    const workflow = url.searchParams.get("workflow");
    if (!projectId || !workflow)
      return json({ error: "projectId and workflow are required" }, 400);
    try {
      return json(
        summarizeCi(
          await githubSamples({
            store,
            github: ctx.githubAdapter,
            projectId,
            workflow,
            branch: url.searchParams.get("branch") ?? undefined,
          }),
        ),
      );
    } catch (error) {
      return json(
        { error: error instanceof Error ? error.message : "unavailable" },
        error instanceof StoreError ? 409 : 502,
      );
    }
  }
  if (path === "/api/costs" && request.method === "GET") {
    const by = url.searchParams.get("by") ?? "project";
    if (!(COST_DIMENSIONS as readonly string[]).includes(by))
      return json(
        { error: `by must be one of ${COST_DIMENSIONS.join(", ")}` },
        400,
      );
    const filter: CostReportFilter = {};
    for (const name of [
      "projectId",
      "missionId",
      "task",
      "runnerId",
      "model",
      "from",
      "to",
    ] as const) {
      const value = url.searchParams.get(name)?.trim();
      if (value) filter[name] = value;
    }
    for (const name of ["from", "to"] as const)
      if (filter[name] && Number.isNaN(Date.parse(filter[name])))
        return json({ error: `${name} must be a date` }, 400);
    return json(await store.getCostReport({ filter, by: by as CostDimension }));
  }

  if (
    path === "/api/metrics/cost-per-accepted-delivery" &&
    request.method === "GET"
  ) {
    if (typeof store.getCostPerAcceptedDeliveryMetrics !== "function") {
      return json({ error: "cost metrics unavailable" }, 501);
    }
    const rawDefinitionVersion = url.searchParams.get("definitionVersion");
    const parsedVersion = parseOptionalPositiveInteger(rawDefinitionVersion);
    if (!parsedVersion.ok) {
      return json({ error: `definitionVersion ${parsedVersion.error}` }, 400);
    }
    const filters = {
      runId: url.searchParams.get("runId")?.trim() || undefined,
      projectId: url.searchParams.get("projectId")?.trim() || undefined,
      missionId: url.searchParams.get("missionId")?.trim() || undefined,
    };
    const scopeFilters = [
      filters.runId,
      filters.projectId,
      filters.missionId,
    ].filter((value): value is string => Boolean(value));
    if (scopeFilters.length > 1) {
      return json(
        {
          error: "only one of runId, projectId or missionId is allowed",
        },
        400,
      );
    }
    if (filters.runId && !(await store.getRun(filters.runId))) {
      return json({ error: "run not found" }, 404);
    }
    if (
      filters.projectId &&
      !(typeof store.getProject === "function"
        ? await store.getProject(filters.projectId)
        : null)
    ) {
      return json({ error: "project not found" }, 404);
    }
    if (
      filters.missionId &&
      !(typeof store.getMission === "function"
        ? await store.getMission(filters.missionId)
        : null)
    ) {
      return json({ error: "mission not found" }, 404);
    }
    try {
      return json(
        await store.getCostPerAcceptedDeliveryMetrics({
          ...filters,
          definitionVersion: parsedVersion.value,
        }),
      );
    } catch (error) {
      if (
        error instanceof StoreError &&
        error.code === "metric-definition-not-found"
      ) {
        return json({ error: error.message }, 404);
      }
      throw error;
    }
  }

  if (path === "/api/metrics" && request.method === "GET") {
    const rawDefinitionId =
      url.searchParams.get("definitionId")?.trim() || "delivery-flow";
    if (!isMetricDefinitionId(rawDefinitionId)) {
      return json({ error: "unknown definitionId" }, 400);
    }
    if (
      rawDefinitionId === "reliability"
        ? typeof store.getReliabilityMetrics !== "function"
        : typeof store.getDeliveryFlowMetrics !== "function"
    ) {
      return json({ error: "metrics unavailable" }, 501);
    }
    const rawDefinitionVersion = url.searchParams.get("definitionVersion");
    const parsedVersion = parseOptionalPositiveInteger(rawDefinitionVersion);
    if (!parsedVersion.ok) {
      return json({ error: `definitionVersion ${parsedVersion.error}` }, 400);
    }
    const filters = {
      runId: url.searchParams.get("runId")?.trim() || undefined,
      projectId: url.searchParams.get("projectId")?.trim() || undefined,
      missionId: url.searchParams.get("missionId")?.trim() || undefined,
    };
    const scopeFilters = [
      filters.runId,
      filters.projectId,
      filters.missionId,
    ].filter((value): value is string => Boolean(value));
    if (scopeFilters.length > 1) {
      return json(
        {
          error: "only one of runId, projectId or missionId is allowed",
        },
        400,
      );
    }
    if (filters.runId && !(await store.getRun(filters.runId))) {
      return json({ error: "run not found" }, 404);
    }
    if (
      filters.projectId &&
      !(typeof store.getProject === "function"
        ? await store.getProject(filters.projectId)
        : null)
    ) {
      return json({ error: "project not found" }, 404);
    }
    if (
      filters.missionId &&
      !(typeof store.getMission === "function"
        ? await store.getMission(filters.missionId)
        : null)
    ) {
      return json({ error: "mission not found" }, 404);
    }
    try {
      return json(
        rawDefinitionId === "reliability"
          ? await store.getReliabilityMetrics({
              ...filters,
              definitionVersion: parsedVersion.value,
            })
          : await store.getDeliveryFlowMetrics({
              ...filters,
              definitionVersion: parsedVersion.value,
            }),
      );
    } catch (error) {
      if (
        error instanceof StoreError &&
        error.code === "metric-definition-not-found"
      ) {
        return json({ error: error.message }, 404);
      }
      throw error;
    }
  }

  if (path === "/api/metrics/snapshots" && request.method === "POST") {
    if (typeof store.recordMetricSnapshot !== "function") {
      return json({ error: "metrics unavailable" }, 501);
    }
    const rawBody = await request.json().catch(() => null);
    if (!isPlainObject(rawBody)) {
      return json({ error: "snapshot request must be an object" }, 400);
    }
    const allowedKeys = new Set([
      "runId",
      "projectId",
      "missionId",
      "definitionId",
      "definitionVersion",
    ]);
    for (const key of Object.keys(rawBody)) {
      if (!allowedKeys.has(key)) {
        return json({ error: `unexpected key at $.${key}` }, 400);
      }
    }
    const optionalString = (
      key: "runId" | "projectId" | "missionId",
    ): string | undefined | null => {
      const value = rawBody[key];
      if (value === undefined || value === null) return undefined;
      if (typeof value !== "string" || !value.trim()) return null;
      return value.trim();
    };
    const runId = optionalString("runId");
    const projectId = optionalString("projectId");
    const missionId = optionalString("missionId");
    if (runId === null || projectId === null || missionId === null) {
      return json(
        { error: "scope identifiers must be non-empty strings" },
        400,
      );
    }
    const scopeValues = [runId, projectId, missionId].filter(
      (value): value is string => Boolean(value),
    );
    if (scopeValues.length > 1) {
      return json(
        { error: "only one of runId, projectId or missionId is allowed" },
        400,
      );
    }
    let definitionId: "delivery-flow" | "reliability" | undefined;
    if (rawBody.definitionId !== undefined && rawBody.definitionId !== null) {
      if (!isMetricDefinitionId(rawBody.definitionId)) {
        return json({ error: "unknown definitionId" }, 400);
      }
      definitionId = rawBody.definitionId;
    }
    let definitionVersion: number | undefined;
    if (
      rawBody.definitionVersion !== undefined &&
      rawBody.definitionVersion !== null
    ) {
      if (
        typeof rawBody.definitionVersion !== "number" ||
        !Number.isSafeInteger(rawBody.definitionVersion) ||
        rawBody.definitionVersion < 1
      ) {
        return json(
          { error: "definitionVersion must be a positive integer" },
          400,
        );
      }
      definitionVersion = rawBody.definitionVersion;
    }
    if (runId && !(await store.getRun(runId))) {
      return json({ error: "run not found" }, 404);
    }
    if (
      projectId &&
      !(typeof store.getProject === "function"
        ? await store.getProject(projectId)
        : null)
    ) {
      return json({ error: "project not found" }, 404);
    }
    if (
      missionId &&
      !(typeof store.getMission === "function"
        ? await store.getMission(missionId)
        : null)
    ) {
      return json({ error: "mission not found" }, 404);
    }
    try {
      const snapshot = await store.recordMetricSnapshot({
        runId,
        projectId,
        missionId,
        definitionId,
        definitionVersion,
      });
      return json(snapshot, 201);
    } catch (error) {
      if (
        error instanceof StoreError &&
        error.code === "metric-definition-not-found"
      ) {
        return json({ error: error.message }, 404);
      }
      throw error;
    }
  }

  if (path === "/api/metrics/snapshots" && request.method === "GET") {
    if (typeof store.listMetricSnapshots !== "function") {
      return json({ error: "metrics unavailable" }, 501);
    }
    const rawDefinitionId = url.searchParams.get("definitionId")?.trim();
    if (rawDefinitionId && !isMetricDefinitionId(rawDefinitionId)) {
      return json({ error: "unknown definitionId" }, 400);
    }
    const rawDefinitionVersion = url.searchParams.get("definitionVersion");
    const parsedVersion = parseOptionalPositiveInteger(rawDefinitionVersion);
    if (!parsedVersion.ok) {
      return json({ error: `definitionVersion ${parsedVersion.error}` }, 400);
    }
    const scopeKind = url.searchParams.get("scopeKind") ?? undefined;
    if (
      scopeKind !== undefined &&
      !["global", "run", "project", "mission"].includes(scopeKind)
    ) {
      return json({ error: "invalid scopeKind" }, 400);
    }
    const rawLimit = Number(url.searchParams.get("limit") ?? 200);
    return json(
      await store.listMetricSnapshots({
        definitionId: rawDefinitionId || undefined,
        scopeKind: scopeKind as
          "global" | "run" | "project" | "mission" | undefined,
        scopeId: url.searchParams.get("scopeId")?.trim() || undefined,
        runId: url.searchParams.get("runId")?.trim() || undefined,
        projectId: url.searchParams.get("projectId")?.trim() || undefined,
        missionId: url.searchParams.get("missionId")?.trim() || undefined,
        definitionVersion: parsedVersion.value,
        limit: Number.isFinite(rawLimit) ? rawLimit : 200,
      }),
    );
  }

  const metricSnapshotMatch = path.match(
    /^\/api\/metrics\/snapshots\/([^/]+)$/,
  );
  if (metricSnapshotMatch && request.method === "GET") {
    if (typeof store.getMetricSnapshot !== "function") {
      return json({ error: "metrics unavailable" }, 501);
    }
    const snapshot = await store.getMetricSnapshot(
      decodeURIComponent(metricSnapshotMatch[1]!),
    );
    return snapshot
      ? json(snapshot)
      : json({ error: "metric snapshot not found" }, 404);
  }

  if (path === "/api/metric-definitions" && request.method === "POST") {
    if (typeof store.createMetricDefinition !== "function") {
      return json({ error: "metrics unavailable" }, 501);
    }
    const parsed = parseMetricDefinitionRegistration(await request.json());
    if (!parsed.ok) {
      return json(
        {
          error: `invalid metric definition: ${parsed.errors.join("; ")}`,
          reasons: parsed.reasons,
          errors: parsed.errors,
        },
        400,
      );
    }
    try {
      const result = await store.createMetricDefinition({
        content: parsed.content,
        requestedVersion: parsed.requestedVersion,
      });
      if (result.created && typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "metric-definition.recorded",
          {
            definitionId: result.definition.id,
            version: result.definition.version,
            hash: result.definition.hash,
          },
          `metric-definition:${result.definition.id}:${result.definition.version}:recorded`,
        );
      }
      return json(result.definition, result.created ? 201 : 200);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "metric-definition-conflict") {
          return json(
            { error: error.message, reasons: ["version-conflict"] },
            409,
          );
        }
        if (error.code === "metric-definition-invalid") {
          return json(
            { error: error.message, reasons: ["invalid-version"] },
            400,
          );
        }
      }
      throw error;
    }
  }

  if (path === "/api/metric-definitions" && request.method === "GET") {
    if (typeof store.listMetricDefinitions !== "function") {
      return json({ error: "metrics unavailable" }, 501);
    }
    const rawDefinitionId = url.searchParams.get("definitionId")?.trim();
    if (rawDefinitionId && !isMetricDefinitionId(rawDefinitionId)) {
      return json({ error: "unknown definitionId" }, 400);
    }
    const latest = url.searchParams.get("latest") === "true";
    const rawLimit = Number(url.searchParams.get("limit") ?? 500);
    return json(
      await store.listMetricDefinitions({
        definitionId: rawDefinitionId || undefined,
        latest,
        limit: Number.isFinite(rawLimit) ? rawLimit : 500,
      }),
    );
  }

  return null;
}
