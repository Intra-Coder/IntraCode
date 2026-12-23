import {
  DECISION_ACTIVATION_MODE,
  evaluateDecisionActivationRequest,
  parseDecisionActivationRequest,
  redactSensitiveText,
} from "@software-factory/core";
import { json } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";

export async function handleActivationRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, evaluationKnownSecrets, decisionObservationRuntime } = ctx;
  const { request, url, path } = call;

  const projectActivationMatch = path.match(
    /^\/api\/projects\/([^/]+)\/decision-activation$/,
  );
  if (projectActivationMatch) {
    const projectId = decodeURIComponent(projectActivationMatch[1]!);
    const project = await store.getProject(projectId);
    if (!project) {
      if (request.method === "POST" && typeof store.addEvent === "function") {
        await store.addEvent(null, "decision-activation.refused", {
          projectId,
          mode: DECISION_ACTIVATION_MODE,
          reasons: ["project-not-found"],
          errors: ["project not found"],
        });
      }
      return json(
        {
          error: "project not found",
          ...(request.method === "POST"
            ? {
                reasons: ["project-not-found"],
                errors: ["project not found"],
              }
            : {}),
        },
        404,
      );
    }
    const activationView = async (
      config: typeof project.decisionActivation,
    ) => {
      if (!config) {
        return { projectId, enabled: false, config: null };
      }
      const definition =
        typeof store.getDecisionDefinition === "function"
          ? await store.getDecisionDefinition(
              config.definitionId,
              config.definitionVersion,
            )
          : null;
      const evaluation =
        typeof store.getDecisionEvaluation === "function"
          ? await store.getDecisionEvaluation(config.evaluationId)
          : null;
      return {
        projectId,
        enabled: true,
        config,
        definition: definition
          ? {
              definitionId: definition.definitionId,
              version: definition.version,
              hash: definition.hash,
            }
          : null,
        evaluation: evaluation
          ? {
              id: evaluation.id,
              definition: evaluation.definition,
              caseSet: evaluation.caseSet,
              model: evaluation.model,
              summary: evaluation.summary,
              createdAt: evaluation.createdAt,
            }
          : null,
      };
    };
    if (request.method === "GET") {
      return json(await activationView(project.decisionActivation ?? null));
    }
    if (request.method === "DELETE") {
      const previous = project.decisionActivation ?? null;
      const updated =
        typeof store.clearProjectDecisionActivation === "function"
          ? await store.clearProjectDecisionActivation(projectId)
          : null;
      if (!updated) {
        return json({ error: "project decision activation unavailable" }, 409);
      }
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "decision-activation.disabled",
          {
            projectId,
            mode: DECISION_ACTIVATION_MODE,
            ...(previous
              ? {
                  definitionId: previous.definitionId,
                  definitionVersion: previous.definitionVersion,
                  evaluationId: previous.evaluationId,
                  model: previous.model,
                }
              : {}),
          },
          `decision-activation:${projectId}:disabled:${previous?.evaluationId ?? "none"}`,
        );
      }
      return json({ projectId, enabled: false, config: null });
    }
    if (request.method === "POST") {
      const auditRefusal = async (
        data: Record<string, unknown>,
      ): Promise<void> => {
        if (typeof store.addEvent !== "function") return;
        const safeData: Record<string, unknown> = {
          projectId,
          mode: DECISION_ACTIVATION_MODE,
        };
        for (const [key, value] of Object.entries(data)) {
          if (typeof value === "string") {
            safeData[key] = redactSensitiveText(
              value,
              evaluationKnownSecrets,
            ).slice(0, 500);
          } else if (
            Array.isArray(value) &&
            value.every((entry) => typeof entry === "string")
          ) {
            safeData[key] = value.map((entry) =>
              redactSensitiveText(entry, evaluationKnownSecrets).slice(0, 500),
            );
          } else if (value !== undefined) {
            safeData[key] = value;
          }
        }
        await store.addEvent(null, "decision-activation.refused", safeData);
      };
      let rawBody: unknown;
      try {
        rawBody = await request.json();
      } catch {
        rawBody = undefined;
      }
      const parsed = parseDecisionActivationRequest(rawBody, {
        knownSecrets: evaluationKnownSecrets,
      });
      if (!parsed.ok) {
        await auditRefusal({
          reasons: parsed.reasons,
          errors: parsed.errors,
        });
        return json(
          {
            error: redactSensitiveText(
              `invalid decision activation request: ${parsed.errors.join("; ")}`,
              evaluationKnownSecrets,
            ),
            reasons: parsed.reasons,
            errors: parsed.errors,
          },
          400,
        );
      }
      const evaluation =
        typeof store.getDecisionEvaluation === "function"
          ? await store.getDecisionEvaluation(parsed.request.evaluationId)
          : null;
      const definition =
        typeof store.getDecisionDefinition === "function"
          ? await store.getDecisionDefinition(
              parsed.request.definitionId,
              parsed.request.definitionVersion,
            )
          : null;
      const plan = evaluateDecisionActivationRequest({
        request: parsed.request,
        evaluation,
        definition,
        now: new Date(),
      });
      if (!plan.ok) {
        await auditRefusal({
          definitionId: parsed.request.definitionId,
          definitionVersion: parsed.request.definitionVersion,
          evaluationId: parsed.request.evaluationId,
          decidedBy: parsed.request.decidedBy,
          ...(parsed.request.model ? { model: parsed.request.model } : {}),
          reasons: plan.reasons,
          errors: plan.errors,
        });
        const status = plan.reasons.some(
          (reason) =>
            reason === "evaluation-not-found" ||
            reason === "definition-not-found",
        )
          ? 404
          : 409;
        return json(
          {
            error: redactSensitiveText(
              plan.errors.join("; "),
              evaluationKnownSecrets,
            ),
            reasons: plan.reasons,
            errors: plan.errors,
          },
          status,
        );
      }
      const updated =
        typeof store.setProjectDecisionActivation === "function"
          ? await store.setProjectDecisionActivation(projectId, plan.activation)
          : null;
      if (!updated) {
        return json({ error: "project decision activation unavailable" }, 409);
      }
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "decision-activation.activated",
          {
            projectId,
            mode: DECISION_ACTIVATION_MODE,
            definitionId: plan.activation.definitionId,
            definitionVersion: plan.activation.definitionVersion,
            definitionHash: plan.activation.definitionHash,
            evaluationId: plan.activation.evaluationId,
            model: plan.activation.model,
            decidedBy: plan.activation.decidedBy,
            reason: plan.activation.reason,
            activatedAt: plan.activation.activatedAt,
            advisoryOnly: true,
            authorizesEffect: false,
          },
          `decision-activation:${projectId}:activated:${plan.activation.definitionId}:${plan.activation.definitionVersion}:${plan.activation.evaluationId}:${plan.activation.model.id}@${plan.activation.model.version}:${plan.activation.activatedAt}`,
        );
      }
      return json(await activationView(plan.activation), 200);
    }
  }

  if (path === "/api/decision-observations" && request.method === "GET") {
    const filters = {
      projectId: url.searchParams.get("projectId") ?? undefined,
      runId: url.searchParams.get("runId") ?? undefined,
      definitionId:
        url.searchParams.get("definitionId") ??
        url.searchParams.get("id") ??
        undefined,
      modelId: url.searchParams.get("modelId") ?? undefined,
      status: url.searchParams.get("status") ?? undefined,
      limit: Number(url.searchParams.get("limit") ?? 500),
    };
    if (
      filters.status &&
      !["pending", "recommended", "fallback"].includes(filters.status)
    ) {
      return json(
        {
          error:
            "invalid observation status; expected pending, recommended or fallback",
        },
        400,
      );
    }
    if (!Number.isFinite(filters.limit)) filters.limit = 500;
    return json(await decisionObservationRuntime.list(filters));
  }

  if (
    path === "/api/decision-observations/metrics" &&
    request.method === "GET"
  ) {
    const filters = {
      projectId: url.searchParams.get("projectId") ?? undefined,
      definitionId:
        url.searchParams.get("definitionId") ??
        url.searchParams.get("id") ??
        undefined,
      modelId: url.searchParams.get("modelId") ?? undefined,
    };
    const metrics = await decisionObservationRuntime.metrics(filters);
    return json({
      generatedAt: new Date().toISOString(),
      filters: Object.fromEntries(
        Object.entries(filters).filter(([, value]) => value !== undefined),
      ),
      ...metrics,
    });
  }

  const runObservationMatch = path.match(
    /^\/api\/runs\/([^/]+)\/decision-observation$/,
  );
  if (runObservationMatch && request.method === "GET") {
    const run = await store.getRun(runObservationMatch[1]!);
    if (!run) return json({ error: "run not found" }, 404);
    const refreshed = await decisionObservationRuntime.refreshForRunId(run.id);
    const record =
      refreshed ??
      (typeof store.getDecisionObservation === "function"
        ? await store.getDecisionObservation(run.id)
        : null);
    return record
      ? json(record)
      : json({ error: "decision observation not found" }, 404);
  }

  return null;
}
