import {
  type BudgetScope,
  buildMaintenanceLimitState,
  isBudgetScope,
  isQuotaWindow,
  parseUsageSpec,
  type QuotaWindow,
  RATCHET_DEBT_ITEM_STATUSES,
  type RatchetDebtItemStatus,
  TASK_KINDS,
  validateBudgetInput,
  validateQuotaInput,
  validateRatchetConfigInput,
  validateRatchetDebtItemInput,
} from "@software-factory/core";
import { type RunRecord, StoreError } from "@software-factory/store";
import { listRunBudgets } from "../budgets";
import { json } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { runRatchetClockTick } from "../ratchet";
import { loadMaintenanceOverview, loadRatchetOverview } from "../run-views";
import {
  aggregateUsageRecords,
  buildUsageEstimates,
  summarizeUsageRecords,
} from "../usage";

export async function handleLimitRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { evaluationKnownSecrets, store } = ctx;
  const { request, url, path } = call;

  if (path === "/api/budgets" && request.method === "POST") {
    const body = (await request.json()) as unknown;
    const validation = validateBudgetInput(body, evaluationKnownSecrets);
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    if (typeof store.upsertBudget !== "function") {
      return json({ error: "budgets unavailable" }, 409);
    }
    try {
      const budget = await store.upsertBudget(validation.value);
      return json(budget, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "budget-invalid")
          return json({ error: error.message }, 400);
        if (error.code === "budget-scope-not-found")
          return json({ error: "budget scope not found" }, 404);
        if (error.code === "budget-below-reserved")
          return json({ error: error.message }, 409);
      }
      throw error;
    }
  }
  if (path === "/api/budgets" && request.method === "GET") {
    const scopeParam = url.searchParams.get("scope")?.trim();
    const scopeIdParam =
      url.searchParams.get("scopeId")?.trim() ??
      url.searchParams.get("id")?.trim();
    const runIdParam = url.searchParams.get("runId")?.trim();
    const projectIdParam = url.searchParams.get("projectId")?.trim();
    const missionIdParam = url.searchParams.get("missionId")?.trim();
    if (scopeParam && !isBudgetScope(scopeParam)) {
      return json({ error: "invalid budget scope" }, 400);
    }
    if (typeof store.listBudgets !== "function") return json([]);
    if (runIdParam) {
      let run: RunRecord | null = null;
      try {
        run = await store.getRun(runIdParam);
      } catch {
        run = null;
      }
      if (!run) return json({ error: "run not found" }, 404);
      return json(await listRunBudgets(store, run));
    }
    if (missionIdParam && !scopeParam) {
      const mission =
        typeof store.getMission === "function"
          ? await store.getMission(missionIdParam)
          : null;
      if (!mission) return json({ error: "mission not found" }, 404);
      return json(
        await store.listBudgets({
          scope: "mission",
          scopeId: missionIdParam,
        }),
      );
    }
    return json(
      await store.listBudgets({
        projectId: projectIdParam || undefined,
        scope: scopeParam as BudgetScope | undefined,
        scopeId: scopeIdParam,
      }),
    );
  }
  const budgetDetailMatch = path.match(/^\/api\/budgets\/([^/]+)\/([^/]+)$/);
  if (budgetDetailMatch && request.method === "GET") {
    const scope = decodeURIComponent(budgetDetailMatch[1]!);
    const scopeId = decodeURIComponent(budgetDetailMatch[2]!);
    if (!isBudgetScope(scope)) {
      return json({ error: "invalid budget scope" }, 400);
    }
    if (typeof store.getBudget !== "function") {
      return json({ error: "budget not found" }, 404);
    }
    const budget = await store.getBudget(scope, scopeId);
    if (!budget) return json({ error: "budget not found" }, 404);
    const reservations =
      typeof store.listBudgetReservations === "function"
        ? await store.listBudgetReservations({
            scope,
            scopeId,
            latest: true,
          })
        : [];
    return json({ ...budget, reservations });
  }

  if (
    (path === "/api/maintenance" || path === "/api/maintenance/limits") &&
    request.method === "POST"
  ) {
    const body = await request.json().catch(() => null);
    if (typeof store.upsertMaintenanceLimits !== "function") {
      return json({ error: "maintenance limits unavailable" }, 409);
    }
    try {
      const state = await store.upsertMaintenanceLimits(body);
      return json(state, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "maintenance-invalid")
          return json({ error: error.message }, 400);
        if (
          error.code === "maintenance-project-not-found" ||
          error.code === "project-not-found" ||
          error.code === "budget-scope-not-found"
        )
          return json({ error: error.message }, 404);
        if (error.code === "budget-below-reserved")
          return json({ error: error.message }, 409);
      }
      throw error;
    }
  }
  if (
    (path === "/api/maintenance" || path === "/api/maintenance/limits") &&
    request.method === "GET"
  ) {
    const projectIdParam =
      url.searchParams.get("projectId")?.trim() || undefined;
    if (
      projectIdParam &&
      typeof store.getProject === "function" &&
      !(await store.getProject(projectIdParam))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const [overview, ratchet] = await Promise.all([
      loadMaintenanceOverview(
        ctx,
        projectIdParam ? { projectId: projectIdParam } : {},
      ),
      loadRatchetOverview(
        ctx,
        projectIdParam ? { projectId: projectIdParam } : {},
      ),
    ]);
    return json({ ...overview, ratchet });
  }
  const maintenanceLimitMatch = path.match(
    /^\/api\/maintenance\/limits\/([^/]+)$/,
  );
  if (maintenanceLimitMatch && request.method === "GET") {
    const projectId = decodeURIComponent(maintenanceLimitMatch[1]!);
    if (
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const [overview, ratchet] = await Promise.all([
      loadMaintenanceOverview(ctx, { projectId }),
      loadRatchetOverview(ctx, { projectId }),
    ]);
    const limit =
      overview.limits.find((entry) => entry.projectId === projectId) ??
      buildMaintenanceLimitState({ projectId });
    return json({
      ...limit,
      blockedRuns: overview.blockedRuns.filter(
        (run) => run.projectId === projectId,
      ),
      ratchet,
    });
  }

  if (path === "/api/maintenance/ratchet/config" && request.method === "POST") {
    const body = await request.json().catch(() => null);
    const validation = validateRatchetConfigInput(body, evaluationKnownSecrets);
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    if (typeof store.upsertRatchetConfig !== "function") {
      return json({ error: "ratchet configuration unavailable" }, 409);
    }
    try {
      const config = await store.upsertRatchetConfig(validation.value, {
        knownSecrets: evaluationKnownSecrets,
      });
      return json(config, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "ratchet-invalid")
          return json({ error: error.message }, 400);
        if (
          error.code === "ratchet-project-not-found" ||
          error.code === "project-not-found"
        )
          return json({ error: error.message }, 404);
      }
      throw error;
    }
  }
  const ratchetConfigMatch = path.match(
    /^\/api\/maintenance\/ratchet\/config\/([^/]+)$/,
  );
  if (ratchetConfigMatch && request.method === "GET") {
    const projectId = decodeURIComponent(ratchetConfigMatch[1]!);
    if (
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const config =
      typeof store.getRatchetConfig === "function"
        ? await store.getRatchetConfig(projectId)
        : null;
    if (!config) return json({ error: "ratchet config not found" }, 404);
    return json(config);
  }
  if (
    path === "/api/maintenance/ratchet/debt-items" &&
    request.method === "POST"
  ) {
    const body = await request.json().catch(() => null);
    const validation = validateRatchetDebtItemInput(
      body,
      evaluationKnownSecrets,
    );
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    if (typeof store.addRatchetDebtItem !== "function") {
      return json({ error: "ratchet debt items unavailable" }, 409);
    }
    try {
      const item = await store.addRatchetDebtItem(validation.value, {
        knownSecrets: evaluationKnownSecrets,
      });
      return json(item, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "ratchet-invalid")
          return json({ error: error.message }, 400);
        if (
          error.code === "ratchet-project-not-found" ||
          error.code === "project-not-found"
        )
          return json({ error: error.message }, 404);
        if (error.code === "ratchet-item-exists")
          return json({ error: error.message }, 409);
      }
      throw error;
    }
  }
  if (
    path === "/api/maintenance/ratchet/debt-items" &&
    request.method === "GET"
  ) {
    const projectId = url.searchParams.get("projectId")?.trim() || undefined;
    if (
      projectId &&
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const statusParam = url.searchParams.get("status")?.trim();
    if (
      statusParam &&
      !(RATCHET_DEBT_ITEM_STATUSES as readonly string[]).includes(statusParam)
    ) {
      return json(
        {
          error: `invalid status; expected one of ${RATCHET_DEBT_ITEM_STATUSES.join(", ")}`,
        },
        400,
      );
    }
    return json(
      typeof store.listRatchetDebtItems === "function"
        ? await store.listRatchetDebtItems({
            ...(projectId ? { projectId } : {}),
            ...(statusParam
              ? { status: statusParam as RatchetDebtItemStatus }
              : {}),
          })
        : [],
    );
  }
  if (
    path === "/api/maintenance/ratchet/trigger" &&
    request.method === "POST"
  ) {
    const body = (await request.json().catch(() => null)) as {
      projectId?: unknown;
      source?: unknown;
      now?: unknown;
    } | null;
    if (!body || typeof body.projectId !== "string" || !body.projectId.trim()) {
      return json({ error: "projectId is required" }, 400);
    }
    const source = body.source === undefined ? "policy" : body.source;
    if (source !== "policy" && source !== "clock") {
      return json({ error: "source must be policy or clock" }, 400);
    }
    if (body.now !== undefined) {
      if (
        typeof body.now !== "string" ||
        !Number.isFinite(Date.parse(body.now))
      ) {
        return json({ error: "now must be a valid timestamp" }, 400);
      }
    }
    const projectId = body.projectId.trim();
    if (
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    if (typeof store.triggerRatchet !== "function") {
      return json({ error: "ratchet trigger unavailable" }, 409);
    }
    try {
      const result = await store.triggerRatchet({
        projectId,
        source,
        ...(typeof body.now === "string" ? { now: body.now } : {}),
        knownSecrets: evaluationKnownSecrets,
      });
      return json(result, result.status === "selected" ? 201 : 200);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "ratchet-invalid")
          return json({ error: error.message }, 400);
        if (
          error.code === "ratchet-project-not-found" ||
          error.code === "project-not-found"
        )
          return json({ error: error.message }, 404);
      }
      throw error;
    }
  }
  if (path === "/api/maintenance/ratchet/tick" && request.method === "POST") {
    let body: {
      projectId?: unknown;
      now?: unknown;
    } = {};
    const rawBody = await request.text().catch(() => "");
    if (rawBody.trim()) {
      try {
        const parsed = JSON.parse(rawBody) as unknown;
        if (
          typeof parsed !== "object" ||
          parsed === null ||
          Array.isArray(parsed)
        ) {
          return json({ error: "invalid request body" }, 400);
        }
        body = parsed as { projectId?: unknown; now?: unknown };
      } catch {
        return json({ error: "invalid JSON body" }, 400);
      }
    }
    if (
      body.projectId !== undefined &&
      (typeof body.projectId !== "string" || !body.projectId.trim())
    ) {
      return json({ error: "projectId must be a non-empty string" }, 400);
    }
    if (
      body.now !== undefined &&
      (typeof body.now !== "string" || !Number.isFinite(Date.parse(body.now)))
    ) {
      return json({ error: "now must be a valid timestamp" }, 400);
    }
    const projectId =
      typeof body.projectId === "string" ? body.projectId.trim() : undefined;
    if (
      projectId &&
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    try {
      const result = await runRatchetClockTick(store, {
        ...(projectId ? { projectId } : {}),
        ...(typeof body.now === "string" ? { now: body.now } : {}),
        knownSecrets: evaluationKnownSecrets,
      });
      return json(result);
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === "now must be a valid timestamp"
      ) {
        return json({ error: error.message }, 400);
      }
      throw error;
    }
  }
  if (path === "/api/maintenance/ratchet" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId")?.trim() || undefined;
    if (
      projectId &&
      typeof store.getProject === "function" &&
      !(await store.getProject(projectId))
    ) {
      return json({ error: "project not found" }, 404);
    }
    const rawLimit = Number(url.searchParams.get("limit") ?? 200);
    return json(
      await loadRatchetOverview(ctx, {
        ...(projectId ? { projectId } : {}),
        limit: Number.isFinite(rawLimit) ? rawLimit : 200,
      }),
    );
  }

  if (path === "/api/usage" && request.method === "GET") {
    const runId = url.searchParams.get("runId")?.trim() || undefined;
    const projectId = url.searchParams.get("projectId")?.trim() || undefined;
    const missionId = url.searchParams.get("missionId")?.trim() || undefined;
    const task = url.searchParams.get("task")?.trim() || undefined;
    const spec = url.searchParams.get("spec")?.trim() || undefined;
    const rawLimit = Number(url.searchParams.get("limit") ?? 1000);
    if (runId) {
      const run =
        typeof store.getRun === "function" ? await store.getRun(runId) : null;
      if (!run) return json({ error: "run not found" }, 404);
    }
    if (projectId) {
      const project =
        typeof store.getProject === "function"
          ? await store.getProject(projectId)
          : null;
      if (!project) return json({ error: "project not found" }, 404);
    }
    if (missionId) {
      const mission =
        typeof store.getMission === "function"
          ? await store.getMission(missionId)
          : null;
      if (!mission) return json({ error: "mission not found" }, 404);
    }
    const records =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({
            runId,
            projectId,
            missionId,
            task,
            spec,
            limit: Number.isFinite(rawLimit) ? rawLimit : 1000,
            latest: true,
          })
        : [];
    return json({
      runId: runId ?? null,
      projectId: projectId ?? null,
      missionId: missionId ?? null,
      task: task ?? null,
      spec: spec ?? null,
      records,
      summary: summarizeUsageRecords(records),
      aggregates: aggregateUsageRecords(records),
    });
  }

  if (path === "/api/estimates" && request.method === "GET") {
    const projectId =
      url.searchParams.get("projectId")?.trim() ||
      url.searchParams.get("project")?.trim();
    if (!projectId) {
      return json({ error: "projectId is required" }, 400);
    }
    const project =
      typeof store.getProject === "function"
        ? await store.getProject(projectId)
        : null;
    if (!project) return json({ error: "project not found" }, 404);
    const task = url.searchParams.get("task")?.trim() || null;
    if (task && !(TASK_KINDS as readonly string[]).includes(task)) {
      return json(
        { error: `task must be one of: ${TASK_KINDS.join(", ")}` },
        400,
      );
    }
    const specParam = url.searchParams.get("spec")?.trim() || null;
    if (specParam && !parseUsageSpec(specParam)) {
      return json(
        { error: "spec must have the form provider/model#effort" },
        400,
      );
    }
    const records =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({
            projectId,
            limit: 10000,
            latest: true,
          })
        : [];
    return json({
      projectId,
      task,
      spec: specParam,
      estimates: buildUsageEstimates({
        projectId,
        policy: project.policy ?? {},
        task,
        spec: specParam,
        records,
      }),
    });
  }

  if (path === "/api/quotas" && request.method === "POST") {
    const body = (await request.json()) as unknown;
    const validation = validateQuotaInput(body, evaluationKnownSecrets);
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    if (typeof store.upsertQuota !== "function") {
      return json({ error: "quotas unavailable" }, 409);
    }
    try {
      const quota = await store.upsertQuota(validation.value);
      return json(quota, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "quota-invalid")
          return json({ error: error.message }, 400);
        if (error.code === "quota-below-used")
          return json({ error: error.message }, 409);
      }
      throw error;
    }
  }
  if (path === "/api/quotas" && request.method === "GET") {
    const providerParam = url.searchParams.get("provider")?.trim();
    const accountParam = url.searchParams.get("account")?.trim();
    const modelParam = url.searchParams.get("model")?.trim();
    const windowParam = url.searchParams.get("window")?.trim();
    if (windowParam && !isQuotaWindow(windowParam)) {
      return json({ error: "invalid quota window" }, 400);
    }
    if (typeof store.listQuotas !== "function") return json([]);
    return json(
      await store.listQuotas({
        provider: providerParam || undefined,
        account: accountParam || undefined,
        model: modelParam || undefined,
        window: windowParam as QuotaWindow | undefined,
      }),
    );
  }
  const quotaDetailMatch = path.match(
    /^\/api\/quotas\/([^/]+)\/([^/]+)\/([^/]+)\/([^/]+)$/,
  );
  if (quotaDetailMatch && request.method === "GET") {
    const provider = decodeURIComponent(quotaDetailMatch[1]!);
    const account = decodeURIComponent(quotaDetailMatch[2]!);
    const model = decodeURIComponent(quotaDetailMatch[3]!);
    const window = decodeURIComponent(quotaDetailMatch[4]!);
    if (!isQuotaWindow(window)) {
      return json({ error: "invalid quota window" }, 400);
    }
    if (typeof store.getQuota !== "function") {
      return json({ error: "quota not found" }, 404);
    }
    const quota = await store.getQuota(provider, account, model, window);
    if (!quota) return json({ error: "quota not found" }, 404);
    const reservations =
      typeof store.listQuotaReservations === "function"
        ? await store.listQuotaReservations({
            provider,
            account,
            model,
            window,
            latest: true,
          })
        : [];
    return json({ ...quota, reservations });
  }

  return null;
}
