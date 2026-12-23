import { createHash } from "node:crypto";
import {
  isPlainObject,
  RETRO_PROPOSAL_STATUSES,
  validateRetroTriggerConfig,
} from "@software-factory/core";
import { json } from "../http";
import { executeIntegrationSpecial } from "../integration-execution";
import { executeOperation } from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import {
  loadRetentionView,
  parseRetentionReport,
  runRetentionCleanup,
} from "../retention";
import { createRetroProposalFlow, validateRetroRequestedBy } from "../retro";

export async function handleRetentionRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, env, evaluationKnownSecrets } = ctx;
  const { request, url, path } = call;

  if (path === "/api/retention" && request.method === "GET") {
    return json(
      await loadRetentionView(store, {
        projectId: url.searchParams.get("projectId") ?? undefined,
        env,
      }),
    );
  }

  if (path === "/api/retention/cleanup" && request.method === "POST") {
    const body = (await request.json().catch(() => ({}))) as {
      projectId?: unknown;
    };
    if (
      body.projectId !== undefined &&
      (typeof body.projectId !== "string" || !body.projectId.trim())
    )
      return json({ error: "invalid projectId" }, 400);
    return json(
      await runRetentionCleanup(store, {
        projectId:
          typeof body.projectId === "string"
            ? body.projectId.trim()
            : undefined,
        env,
      }),
    );
  }

  if (path === "/api/retention/report" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const parsed = parseRetentionReport(body, env);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    if (typeof store.getRunner === "function") {
      const runner = await store.getRunner(parsed.report.runnerId);
      if (!runner) return json({ error: "runner not found" }, 400);
    }
    for (const item of parsed.report.items) {
      if (item.projectId && typeof store.getProject === "function") {
        const project = await store.getProject(item.projectId);
        if (!project)
          return json(
            { error: `project not found for item ${item.itemId}` },
            400,
          );
      }
      if (item.runId && typeof store.getRun === "function") {
        const run = await store.getRun(item.runId);
        if (!run)
          return json({ error: `run not found for item ${item.itemId}` }, 400);
        if (item.projectId && item.projectId !== run.projectId)
          return json(
            { error: `run ownership mismatch for item ${item.itemId}` },
            400,
          );
        item.projectId = item.projectId ?? run.projectId;
      }
    }
    if (typeof store.recordRetentionLocalReport !== "function")
      return json({ error: "retention report unavailable" }, 409);
    return json(await store.recordRetentionLocalReport(parsed.report));
  }

  const retroConfigMatch = path.match(
    /^\/api\/projects\/([^/]+)\/retro-config$/,
  );
  if (retroConfigMatch) {
    const projectId = decodeURIComponent(retroConfigMatch[1]!);
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(projectId)
        : null;
    if (!project) return json({ error: "project not found" }, 404);
    if (request.method === "GET") {
      return json({
        projectId,
        configured: Boolean(project.retroConfig),
        trigger: project.retroConfig ?? null,
      });
    }
    if (request.method === "POST" || request.method === "PUT") {
      const body = await request.json().catch(() => null);
      if (!isPlainObject(body)) {
        return json({ error: "retro config must be an object" }, 400);
      }
      const wrapped = Object.prototype.hasOwnProperty.call(body, "trigger");
      if (wrapped && Object.keys(body).some((key) => key !== "trigger")) {
        return json(
          { error: "retro config only accepts the trigger field" },
          400,
        );
      }
      const rawTrigger = wrapped ? body.trigger : body;
      const validation = validateRetroTriggerConfig(
        rawTrigger,
        evaluationKnownSecrets,
      );
      if (!validation.ok) {
        return json(
          {
            error: validation.errors.join("; "),
            errors: validation.errors,
          },
          400,
        );
      }
      if (typeof store.setProjectRetroConfig !== "function") {
        return json({ error: "retro config unavailable" }, 409);
      }
      const updated = await store.setProjectRetroConfig(
        projectId,
        validation.value,
      );
      if (!updated) return json({ error: "project not found" }, 404);
      if (typeof store.addEvent === "function") {
        const eventHash = createHash("sha256")
          .update(JSON.stringify(validation.value))
          .digest("hex");
        await store.addEvent(
          null,
          "retro.configured",
          {
            projectId,
            trigger: validation.value,
          },
          `retro:configured:${projectId}:${eventHash}`,
        );
      }
      return json(
        {
          projectId,
          configured: true,
          trigger: validation.value,
        },
        201,
      );
    }
    if (request.method === "DELETE") {
      if (typeof store.clearProjectRetroConfig !== "function") {
        return json({ error: "retro config unavailable" }, 409);
      }
      const cleared = await store.clearProjectRetroConfig(projectId);
      if (!cleared) return json({ error: "project not found" }, 404);
      if (typeof store.addEvent === "function") {
        const previousTrigger = project.retroConfig ?? null;
        const clearedHash = createHash("sha256")
          .update(JSON.stringify(previousTrigger))
          .digest("hex");
        await store.addEvent(
          null,
          "retro.config-cleared",
          { projectId, previousTrigger },
          `retro:config-cleared:${projectId}:${clearedHash}`,
        );
      }
      return json({ projectId, configured: false, trigger: null });
    }
  }

  const projectRetroMatch = path.match(/^\/api\/projects\/([^/]+)\/retro$/);
  if (projectRetroMatch && request.method === "POST") {
    const projectId = decodeURIComponent(projectRetroMatch[1]!);
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(projectId)
        : null;
    if (!project) return json({ error: "project not found" }, 404);
    const body = await request.json().catch(() => null);
    if (body !== null && !isPlainObject(body)) {
      return json({ error: "retro request must be an object" }, 400);
    }
    const payload = isPlainObject(body) ? body : {};
    const extraKeys = Object.keys(payload).filter(
      (key) => key !== "trigger" && key !== "requestedBy",
    );
    if (extraKeys.length > 0) {
      return json(
        { error: `${extraKeys.join(", ")} is not an allowed retro field` },
        400,
      );
    }
    const requestedBy = validateRetroRequestedBy(
      payload.requestedBy,
      evaluationKnownSecrets,
    );
    if (!requestedBy.ok) {
      return json({ error: requestedBy.error }, 400);
    }
    let trigger;
    if (Object.prototype.hasOwnProperty.call(payload, "trigger")) {
      const validation = validateRetroTriggerConfig(
        payload.trigger,
        evaluationKnownSecrets,
      );
      if (!validation.ok) {
        return json(
          {
            error: validation.errors.join("; "),
            errors: validation.errors,
          },
          400,
        );
      }
      trigger = validation.value;
    } else if (project.retroConfig) {
      trigger = project.retroConfig;
    } else {
      return json({ error: "retro trigger configuration is required" }, 400);
    }
    const result = await createRetroProposalFlow(store, {
      projectId,
      trigger,
      requestedBy: requestedBy.value,
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  if (path === "/api/retro-proposals" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) {
      return json({ error: "retro request must be an object" }, 400);
    }
    const payload = body;
    const extraKeys = Object.keys(payload).filter(
      (key) =>
        key !== "projectId" && key !== "trigger" && key !== "requestedBy",
    );
    if (extraKeys.length > 0) {
      return json(
        { error: `${extraKeys.join(", ")} is not an allowed retro field` },
        400,
      );
    }
    const projectId =
      typeof payload.projectId === "string" ? payload.projectId.trim() : "";
    if (!projectId) {
      return json({ error: "projectId is required" }, 400);
    }
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(projectId)
        : null;
    if (!project) return json({ error: "project not found" }, 404);
    const requestedBy = validateRetroRequestedBy(
      payload.requestedBy,
      evaluationKnownSecrets,
    );
    if (!requestedBy.ok) {
      return json({ error: requestedBy.error }, 400);
    }
    let trigger;
    if (Object.prototype.hasOwnProperty.call(payload, "trigger")) {
      const validation = validateRetroTriggerConfig(
        payload.trigger,
        evaluationKnownSecrets,
      );
      if (!validation.ok) {
        return json(
          {
            error: validation.errors.join("; "),
            errors: validation.errors,
          },
          400,
        );
      }
      trigger = validation.value;
    } else if (project.retroConfig) {
      trigger = project.retroConfig;
    } else {
      return json({ error: "retro trigger configuration is required" }, 400);
    }
    const result = await createRetroProposalFlow(store, {
      projectId,
      trigger,
      requestedBy: requestedBy.value,
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  if (path === "/api/retro-proposals" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId")?.trim() || undefined;
    const status = url.searchParams.get("status")?.trim() || undefined;
    if (
      status &&
      !(RETRO_PROPOSAL_STATUSES as readonly string[]).includes(status)
    ) {
      return json(
        {
          error: `invalid retro proposal status; expected one of ${RETRO_PROPOSAL_STATUSES.join(", ")}`,
        },
        400,
      );
    }
    if (
      projectId &&
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const rawLimit = url.searchParams.get("limit");
    let limit = 100;
    if (rawLimit !== null && rawLimit !== "") {
      const parsed = Number(rawLimit);
      if (!Number.isSafeInteger(parsed) || parsed < 1) {
        return json({ error: "limit must be a positive integer" }, 400);
      }
      limit = Math.min(parsed, 500);
    }
    if (typeof store.listRetroProposals !== "function") {
      return json({ error: "retro proposals unavailable" }, 501);
    }
    return json(
      await store.listRetroProposals({
        ...(projectId ? { projectId } : {}),
        ...(status ? { status } : {}),
        limit,
      }),
    );
  }

  const projectRetroProposalsMatch = path.match(
    /^\/api\/projects\/([^/]+)\/retro-proposals$/,
  );
  if (projectRetroProposalsMatch && request.method === "GET") {
    const projectId = decodeURIComponent(projectRetroProposalsMatch[1]!);
    if (
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const status = url.searchParams.get("status")?.trim() || undefined;
    if (
      status &&
      !(RETRO_PROPOSAL_STATUSES as readonly string[]).includes(status)
    ) {
      return json({ error: "invalid retro proposal status" }, 400);
    }
    if (typeof store.listRetroProposals !== "function") {
      return json({ error: "retro proposals unavailable" }, 501);
    }
    return json(
      await store.listRetroProposals({
        projectId,
        ...(status ? { status } : {}),
        limit: 100,
      }),
    );
  }

  const retroProposalDecisionMatch = path.match(
    /^\/api\/retro-proposals\/([^/]+)\/decision$/,
  );
  if (retroProposalDecisionMatch && request.method === "POST") {
    const proposalId = decodeURIComponent(retroProposalDecisionMatch[1]!);
    const body = await request.json().catch(() => null);
    if (!isPlainObject(body)) {
      return json({ error: "retro decision request must be an object" }, 400);
    }
    const nestedInput = isPlainObject(body.input) ? body.input : {};
    const envelope: Record<string, unknown> = {
      ...body,
      kind: "decide-retro-proposal",
      input: {
        ...nestedInput,
        ...(body.decision !== undefined ? { decision: body.decision } : {}),
        ...(body.reason !== undefined ? { reason: body.reason } : {}),
        proposalId,
      },
    };
    delete envelope.decision;
    delete envelope.reason;
    const result = await executeOperation({
      store,
      env,
      body: envelope,
      defaultSurface: "api",
      executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  const retroProposalMatch = path.match(/^\/api\/retro-proposals\/([^/]+)$/);
  if (retroProposalMatch && request.method === "GET") {
    const proposalId = decodeURIComponent(retroProposalMatch[1]!);
    if (typeof store.getRetroProposal !== "function") {
      return json({ error: "retro proposals unavailable" }, 501);
    }
    const proposal = await store.getRetroProposal(proposalId);
    if (!proposal) return json({ error: "retro proposal not found" }, 404);
    return json(proposal);
  }

  return null;
}
