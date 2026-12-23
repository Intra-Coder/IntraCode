import { isPlainObject, OPERATION_KINDS } from "@software-factory/core";
import { sanitizeJsonValue } from "../blocked";
import { executeEnvironmentPublicationOperation } from "../environment-publication";
import { pollGitHubProjects } from "../github-intake";
import { json } from "../http";
import { executeIntegrationSpecial } from "../integration-execution";
import {
  executeCreateTriggerOperation,
  executeImplementationPauseOperation,
  executeNaturalLanguageCommandOperation,
  executeOperation,
  getOperationRecord,
  listOperationRecords,
} from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";

export async function handleOperationRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, env, evaluationKnownSecrets, githubAdapter, githubIntake } =
    ctx;
  const { request, url, path } = call;

  const graphMatch = path.match(/^\/api\/projects\/([^/]+)\/work-graph$/);
  if (graphMatch && request.method === "GET") {
    const projectId = decodeURIComponent(graphMatch[1]!);
    if (!(await store.getProject(projectId)))
      return json({ error: "project not found" }, 404);
    return json(await store.getWorkGraph(projectId));
  }

  if (path === "/api/specs" && request.method === "GET")
    return json(
      await store.listSpecs({
        projectId: url.searchParams.get("projectId") ?? undefined,
      }),
    );
  const specMatch = path.match(/^\/api\/specs\/([^/]+)$/);
  if (specMatch && request.method === "GET") {
    const spec = await store.getSpec(specMatch[1]);
    if (!spec) return json({ error: "spec not found" }, 404);
    const turn = spec.turns.find(
      ({ version }) => version === spec.currentVersion,
    );
    return json({
      ...spec,
      slices: turn?.runId ? await store.listSlices({ runId: turn.runId }) : [],
    });
  }

  if (path === "/api/triggers" && request.method === "GET") {
    return json(
      await store.listTriggers({
        projectId: url.searchParams.get("projectId") ?? undefined,
      }),
    );
  }
  if (path === "/api/triggers" && request.method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const result = await executeCreateTriggerOperation({
      store,
      env,
      body: isPlainObject(body) ? body : {},
      defaultSurface: "api",
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  const operationKindMatch = path.match(
    /^\/api\/operations\/(pause-implementations|resume-implementations|authorize-integration|authorize-publication|promote-dev-to-main|decide-retro-proposal)$/,
  );
  if (operationKindMatch && request.method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const normalized = isPlainObject(body) ? body : {};
    const kind = operationKindMatch[1]!;
    if (kind === "decide-retro-proposal") {
      const result = await executeOperation({
        store,
        env,
        body: { ...normalized, kind },
        defaultSurface: "api",
        executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
        knownSecrets: evaluationKnownSecrets,
      });
      return json(result.body, result.status);
    }
    if (kind === "authorize-publication") {
      const result = await executeEnvironmentPublicationOperation({
        store,
        env,
        body: { ...normalized, kind },
        defaultSurface: "api",
        knownSecrets: evaluationKnownSecrets,
      });
      return json(result.body, result.status);
    }
    if (kind === "authorize-integration" || kind === "promote-dev-to-main") {
      const result = await executeIntegrationSpecial(ctx, {
        kind,
        body: { ...normalized, kind },
        defaultSurface: "api",
      });
      if (result) return json(result.body, result.status);
    }
    const result = await executeImplementationPauseOperation({
      store,
      env,
      body: normalized,
      defaultSurface: "api",
      forcedKind: kind as "pause-implementations" | "resume-implementations",
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  if (path === "/api/commands" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const result = await executeNaturalLanguageCommandOperation({
      store,
      env,
      body: isPlainObject(body) ? body : {},
      defaultSurface: "api",
      executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }
  if (path === "/api/operations" && request.method === "GET") {
    const rawKind = url.searchParams.get("kind");
    if (rawKind && !(OPERATION_KINDS as readonly string[]).includes(rawKind))
      return json(
        {
          error: `invalid operation kind; expected one of ${OPERATION_KINDS.join(", ")}`,
        },
        400,
      );
    const rawLimit = Number(url.searchParams.get("limit") ?? 100);
    return json(
      await listOperationRecords(store, {
        projectId: url.searchParams.get("projectId") ?? undefined,
        kind: rawKind
          ? (rawKind as (typeof OPERATION_KINDS)[number])
          : undefined,
        limit: Number.isFinite(rawLimit) ? rawLimit : 100,
      }),
    );
  }
  if (path === "/api/operations" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as Record<
      string,
      unknown
    >;
    const result = await executeOperation({
      store,
      env,
      body: isPlainObject(body) ? body : {},
      defaultSurface: "api",
      executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
      knownSecrets: evaluationKnownSecrets,
      github: githubAdapter,
    });
    return json(result.body, result.status);
  }
  const operationMatch = path.match(/^\/api\/operations\/([^/]+)$/);
  if (operationMatch && request.method === "GET") {
    const operation = await getOperationRecord(store, operationMatch[1]);
    return operation
      ? json(operation)
      : json({ error: "operation not found" }, 404);
  }

  if (path === "/api/slices" && request.method === "GET") {
    const rawIssue = url.searchParams.get("issueNumber");
    const issueNumber = rawIssue === null ? undefined : Number(rawIssue);
    if (
      issueNumber !== undefined &&
      (!Number.isSafeInteger(issueNumber) || issueNumber < 1)
    )
      return json({ error: "invalid issueNumber" }, 400);
    const rawLimit = Number(url.searchParams.get("limit") ?? 200);
    return json(
      await store.listSlices({
        projectId: url.searchParams.get("projectId") ?? undefined,
        runId: url.searchParams.get("runId") ?? undefined,
        repository: url.searchParams.get("repository") ?? undefined,
        issueNumber,
        limit: Number.isFinite(rawLimit) ? rawLimit : 200,
      }),
    );
  }

  const sliceMatch = path.match(/^\/api\/slices\/([^/]+)$/);
  if (sliceMatch && request.method === "GET") {
    const slice = await store.getSlice(sliceMatch[1]);
    return slice ? json(slice) : json({ error: "slice not found" }, 404);
  }

  if (path === "/api/github/poll" && request.method === "POST") {
    const body = (await request.json()) as { projectId?: string };
    if (body.projectId && !(await store.getProject(body.projectId))) {
      return json({ error: "project not found" }, 404);
    }
    try {
      const pollResult = await pollGitHubProjects(
        store,
        githubAdapter,
        githubIntake,
        body.projectId,
      );
      return json(sanitizeJsonValue(pollResult, evaluationKnownSecrets));
    } catch (error) {
      console.error(
        "[github] poll failed:",
        error instanceof Error ? error.message : "unknown error",
      );
      return json({ error: "GitHub poll failed" }, 502);
    }
  }

  return null;
}
