import type { FactoryStore } from "@software-factory/store";
import { createAccessGate, isAllowedHost, resolveAccessPolicy } from "./access";
import { json } from "./http";
import { servePanel } from "./panel-files";
import {
  createOrchestratorContext,
  type OrchestratorFetchOptions,
  type RouteHandler,
} from "./orchestrator-context";
import { handleActivationRoutes } from "./routes/activation";
import { handleDecisionModelRoutes } from "./routes/decision-model";
import { handleDeliveryRoutes } from "./routes/delivery";
import { handleEnvironmentRoutes } from "./routes/environment";
import { handleDispatcherRoutes } from "./routes/dispatcher";
import { handleEvidenceRoutes } from "./routes/evidence";
import { handleExecutionRoutes } from "./routes/execution";
import { handleLimitRoutes } from "./routes/limit";
import { handleMetricRoutes } from "./routes/metric";
import { handleOperationRoutes } from "./routes/operation";
import { handleOutcomeRoutes } from "./routes/outcome";
import { handlePanelRoutes } from "./routes/panel";
import { handleProjectRoutes } from "./routes/project";
import { handleQaRoutes } from "./routes/qa";
import { handleRetentionRoutes } from "./routes/retention";
import { handleRunRoutes } from "./routes/run";
import { handleRunnerRoutes } from "./routes/runner";
import { handleStatusRoutes } from "./routes/status";
import { handleVaultRoutes } from "./routes/vault";

const ROUTES: readonly RouteHandler[] = [
  handlePanelRoutes,
  handleStatusRoutes,
  handleMetricRoutes,
  handleRetentionRoutes,
  handleProjectRoutes,
  handleLimitRoutes,
  handleOperationRoutes,
  handleActivationRoutes,
  handleDecisionModelRoutes,
  handleRunnerRoutes,
  handleVaultRoutes,
  handleEnvironmentRoutes,
  handleQaRoutes,
  handleDispatcherRoutes,
  handleRunRoutes,
  handleExecutionRoutes,
  handleDeliveryRoutes,
  handleOutcomeRoutes,
  handleEvidenceRoutes,
];

export function createOrchestratorFetch(
  store: FactoryStore,
  env: Record<string, string | undefined> = process.env,
  options: OrchestratorFetchOptions = {},
): (request: Request) => Promise<Response> {
  const ctx = createOrchestratorContext(store, env, options);
  const policy = resolveAccessPolicy(env);
  const admit = createAccessGate(store, policy, ctx.currentDate);
  return async (received: Request): Promise<Response> => {
    const url = new URL(received.url);
    const path = url.pathname;
    const origin = received.headers.get("origin");
    if (
      !isAllowedHost(policy, url.hostname) ||
      (received.method === "POST" &&
        // Behind Tailscale Serve the page is https and this listener is http.
        ((origin !== null &&
          (!URL.canParse(origin) || new URL(origin).host !== url.host)) ||
          !received.headers
            .get("content-type")
            ?.startsWith("application/json")))
    )
      return json({ error: "local JSON clients only" }, 403);

    const page = await servePanel(received.method, path, env);
    if (page) return page;

    try {
      const admission = await admit(received, url);
      if (!admission.ok) return admission.response;
      const { request } = admission;
      for (const handle of ROUTES) {
        const response = await handle(ctx, { request, url, path });
        if (response) return response;
      }
      return json({ error: "not found" }, 404);
    } catch (error) {
      console.error(error);
      return json(
        { error: error instanceof Error ? error.message : String(error) },
        500,
      );
    }
  };
}
