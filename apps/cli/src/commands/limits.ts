import {
  BUDGET_SCOPES,
  type CostReport,
  formatBudgetLine,
  formatMaintenanceBlockedRunLines,
  formatMaintenanceLimitLine,
  formatMaintenanceLimitLines,
  formatQuotaLine,
  type MaintenanceBlockedRunView,
  type MaintenanceLimitState,
  type PriceEntry,
  QUOTA_WINDOWS,
} from "@software-factory/core";
import { request } from "../client";
import {
  formatCosts,
  formatPrice,
  isInForce,
  parseOpenCodeModels,
  priceFromFlags,
} from "../costs";
import {
  actorIdFlag,
  type CommandCall,
  optionalNumberFlag,
  stringFlag,
} from "../flags";
import {
  formatAttemptUsageLine,
  formatSelectionEstimateHistoryLines,
  formatSelectionEstimateSummary,
  formatUsageAggregates,
  formatUsageEstimateLines,
  formatUsageSummary,
  formatUsageUsd,
  printRatchetOverviewCompact,
} from "../print";
import type {
  BudgetView,
  EstimatesEnvelopeView,
  MaintenanceOverviewView,
  QuotaView,
  RatchetOverviewView,
  UsageEnvelopeView,
} from "../views";

export async function handleLimitCommands({ command, action, explicitId, positionals, flags }: CommandCall): Promise<number | null> {
  if (command === "budget" && action === "set") {
    const scope = stringFlag(flags, "scope");
    const scopeId = stringFlag(flags, "id");
    if (!scope || !scopeId) {
      throw new Error("budget set requires --scope and --id");
    }
    if (!(BUDGET_SCOPES as readonly string[]).includes(scope)) {
      throw new Error(
        `--scope must be one of: ${BUDGET_SCOPES.join(", ")}`,
      );
    }
    const limitUsd = optionalNumberFlag(flags, "limit-usd");
    if (limitUsd === undefined) {
      throw new Error("budget set requires --limit-usd");
    }
    const budget = await request<BudgetView>("POST", "/api/budgets", {
      scope,
      scopeId,
      limitUsd,
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(budget, null, 2));
    } else {
      console.log(formatBudgetLine(budget));
    }
    return 0;
  }

  if (command === "budgets" || (command === "budget" && action === "list")) {
    const params = new URLSearchParams();
    for (const [flag, key] of [
      ["scope", "scope"],
      ["id", "scopeId"],
      ["run", "runId"],
      ["project", "projectId"],
      ["mission", "missionId"],
    ] as const) {
      const value = stringFlag(flags, flag);
      if (value !== undefined) params.set(key, value);
    }
    const query = params.toString();
    const budgets = await request<BudgetView[]>(
      "GET",
      `/api/budgets${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(budgets, null, 2));
    } else if (!budgets.length) {
      console.log("Nenhum orçamento configurado.");
    } else {
      for (const budget of budgets) console.log(formatBudgetLine(budget));
    }
    return 0;
  }

  if (command === "budget" && action === "show") {
    const scope = explicitId ?? stringFlag(flags, "scope");
    const scopeId = positionals[3] ?? stringFlag(flags, "id");
    if (!scope || !scopeId) {
      throw new Error("budget show requires SCOPE and ID");
    }
    const budget = await request<BudgetView>(
      "GET",
      `/api/budgets/${encodeURIComponent(scope)}/${encodeURIComponent(scopeId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(budget, null, 2));
    } else {
      console.log(formatBudgetLine(budget));
      const reservations = budget.reservations ?? [];
      console.log(`\nConsumo (${reservations.length}):`);
      if (!reservations.length) console.log("- nenhuma reserva");
      for (const reservation of reservations) {
        const reconciled =
          reservation.actualCostUsd !== null &&
          reservation.actualCostUsd !== undefined
            ? ` · real ${formatUsageUsd(reservation.actualCostUsd)} · conciliado ${formatUsageUsd(reservation.settledUsd ?? reservation.actualCostUsd)}${reservation.reconciliationStatus ? ` (${reservation.reconciliationStatus})` : ""}${reservation.cappedUsd ? ` · excedente limitado ${formatUsageUsd(reservation.cappedUsd)}` : ""}`
            : "";
        const estimate = formatSelectionEstimateSummary(reservation.estimate);
        console.log(
          `- tentativa ${reservation.attempt} · run=${reservation.runId} · ${reservation.spec} · $${reservation.amountUsd}${estimate ? ` · ${estimate}` : ""}${reconciled} · criado=${reservation.createdAt}`,
        );
        for (const line of formatSelectionEstimateHistoryLines(
          reservation.estimate,
        )) {
          console.log(line);
        }
      }
    }
    return 0;
  }

  if (command === "maintenance" && action === "set") {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("maintenance set requires --project");
    const budgetUsd = optionalNumberFlag(flags, "budget-usd");
    const maxConcurrentRuns = optionalNumberFlag(flags, "max-concurrent");
    if (budgetUsd === undefined && maxConcurrentRuns === undefined) {
      throw new Error(
        "maintenance set requires --budget-usd or --max-concurrent",
      );
    }
    const state = await request<MaintenanceLimitState>(
      "POST",
      "/api/maintenance/limits",
      {
        projectId,
        ...(budgetUsd !== undefined ? { budgetUsd } : {}),
        ...(maxConcurrentRuns !== undefined ? { maxConcurrentRuns } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      console.log(formatMaintenanceLimitLine(state));
    }
    return 0;
  }

  if (command === "maintenance" && action === "show") {
    const projectId = explicitId ?? stringFlag(flags, "project");
    if (!projectId) throw new Error("maintenance show requires PROJECT_ID");
    const state = await request<
      MaintenanceLimitState & {
        blockedRuns?: MaintenanceBlockedRunView[];
        ratchet?: RatchetOverviewView;
      }
    >("GET", `/api/maintenance/limits/${encodeURIComponent(projectId)}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      console.log(formatMaintenanceLimitLine(state));
      const blocked = state.blockedRuns ?? [];
      console.log(`\nBloqueados por limite de manutenção (${blocked.length}):`);
      if (!blocked.length) console.log("- nenhum");
      for (const line of formatMaintenanceBlockedRunLines(blocked)) {
        console.log(`- ${line}`);
      }
      printRatchetOverviewCompact(state.ratchet);
    }
    return 0;
  }

  if (
    command === "maintenance" &&
    (!action || action === "list" || action === "status" || action === "limits")
  ) {
    const projectId = stringFlag(flags, "project");
    const query = projectId
      ? `?projectId=${encodeURIComponent(projectId)}`
      : "";
    const overview = await request<MaintenanceOverviewView>(
      "GET",
      `/api/maintenance${query}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(overview, null, 2));
    } else {
      const lines = formatMaintenanceLimitLines(overview.limits ?? []);
      if (!lines.length) {
        console.log("Nenhum limite de manutenção configurado.");
      } else {
        for (const line of lines) console.log(line);
      }
      const blocked = overview.blockedRuns ?? [];
      console.log(`\nBloqueados por limite de manutenção (${blocked.length}):`);
      if (!blocked.length) {
        console.log("- nenhum");
      } else {
        for (const line of formatMaintenanceBlockedRunLines(blocked)) {
          console.log(`- ${line}`);
        }
      }
      printRatchetOverviewCompact(overview.ratchet);
    }
    return 0;
  }

  if (command === "usage") {
    const params = new URLSearchParams();
    for (const [flag, key] of [
      ["run", "runId"],
      ["project", "projectId"],
      ["mission", "missionId"],
      ["task", "task"],
      ["spec", "spec"],
    ] as const) {
      const value = stringFlag(flags, flag);
      if (value !== undefined) params.set(key, value);
    }
    const query = params.toString();
    const envelope = await request<UsageEnvelopeView>(
      "GET",
      `/api/usage${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      const scope = [
        envelope.runId ? `run=${envelope.runId}` : null,
        envelope.projectId ? `projeto=${envelope.projectId}` : null,
        envelope.missionId ? `missão=${envelope.missionId}` : null,
        envelope.task ? `task=${envelope.task}` : null,
        envelope.spec ? `spec=${envelope.spec}` : null,
      ]
        .filter(Boolean)
        .join(" · ");
      if (scope) console.log(`Escopo: ${scope}`);
      console.log(formatUsageSummary(envelope.summary));
      console.log(`Tentativas (${envelope.records.length}):`);
      if (!envelope.records.length) console.log("- nenhuma");
      for (const record of envelope.records) {
        console.log(formatAttemptUsageLine(record));
      }
      if (envelope.aggregates) {
        console.log("");
        for (const line of formatUsageAggregates(envelope.aggregates)) {
          console.log(line);
        }
      }
    }
    return 0;
  }

  if (command === "estimates" || (command === "estimate" && action === "list")) {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("estimates requires --project PROJECT_ID");
    const params = new URLSearchParams({ projectId });
    const task = stringFlag(flags, "task");
    if (task) params.set("task", task);
    const spec = stringFlag(flags, "spec");
    if (spec) params.set("spec", spec);
    const envelope = await request<EstimatesEnvelopeView>(
      "GET",
      `/api/estimates?${params.toString()}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.log(
        `Estimativas — projeto ${envelope.projectId}${envelope.task ? ` · task=${envelope.task}` : ""}:`,
      );
      if (!envelope.estimates.length) console.log("- nenhuma");
      for (const estimate of envelope.estimates) {
        for (const line of formatUsageEstimateLines(estimate)) {
          console.log(line);
        }
      }
    }
    return 0;
  }

  if (command === "quota" && action === "set") {
    const provider = stringFlag(flags, "provider");
    const window = stringFlag(flags, "window");
    if (!provider) throw new Error("quota set requires --provider");
    if (!window || !(QUOTA_WINDOWS as readonly string[]).includes(window)) {
      throw new Error(
        `quota set requires --window one of: ${QUOTA_WINDOWS.join(", ")}`,
      );
    }
    const limitUnits = optionalNumberFlag(flags, "limit-units");
    if (limitUnits === undefined) {
      throw new Error("quota set requires --limit-units");
    }
    const account = stringFlag(flags, "account");
    const model = stringFlag(flags, "model");
    const quota = await request<QuotaView>("POST", "/api/quotas", {
      provider,
      window,
      limitUnits,
      ...(account !== undefined ? { account } : {}),
      ...(model !== undefined ? { model } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(quota, null, 2));
    } else {
      console.log(formatQuotaLine(quota));
    }
    return 0;
  }

  if (command === "quotas" || (command === "quota" && action === "list")) {
    const params = new URLSearchParams();
    for (const key of ["provider", "account", "model", "window"] as const) {
      const value = stringFlag(flags, key);
      if (value !== undefined) params.set(key, value);
    }
    const query = params.toString();
    const quotas = await request<QuotaView[]>(
      "GET",
      `/api/quotas${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(quotas, null, 2));
    } else if (!quotas.length) {
      console.log("Nenhuma cota configurada.");
    } else {
      for (const quota of quotas) console.log(formatQuotaLine(quota));
    }
    return 0;
  }

  if (command === "quota" && action === "show") {
    const provider = positionals[2] ?? stringFlag(flags, "provider");
    const account = positionals[3] ?? stringFlag(flags, "account");
    const model = positionals[4] ?? stringFlag(flags, "model");
    const window = positionals[5] ?? stringFlag(flags, "window");
    if (!provider || !account || !model || !window) {
      throw new Error("quota show requires PROVIDER ACCOUNT MODEL WINDOW");
    }
    const quota = await request<QuotaView>(
      "GET",
      `/api/quotas/${encodeURIComponent(provider)}/${encodeURIComponent(account)}/${encodeURIComponent(model)}/${encodeURIComponent(window)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(quota, null, 2));
    } else {
      console.log(formatQuotaLine(quota));
      const reservations = quota.reservations ?? [];
      console.log(`\nConsumo (${reservations.length}):`);
      if (!reservations.length) console.log("- nenhuma reserva");
      for (const reservation of reservations) {
        console.log(
          `- tentativa ${reservation.attempt} · run=${reservation.runId} · ${reservation.spec} · ${reservation.units} unidade(s) · criado=${reservation.createdAt}`,
        );
      }
    }
    return 0;
  }

  if (command === "costs") {
    const params = new URLSearchParams();
    for (const [flag, name] of [
      ["by", "by"],
      ["project", "projectId"],
      ["mission", "missionId"],
      ["task", "task"],
      ["runner", "runnerId"],
      ["model", "model"],
      ["from", "from"],
      ["to", "to"],
    ] as const) {
      const value = stringFlag(flags, flag);
      if (value) params.set(name, value);
    }
    const report = await request<CostReport>("GET", `/api/costs?${params}`);
    console.log(
      flags.has("json") ? JSON.stringify(report, null, 2) : formatCosts(report),
    );
    return 0;
  }

  if (command === "prices") {
    const prices = await request<PriceEntry[]>("GET", "/api/prices");
    console.log(
      flags.has("json")
        ? JSON.stringify(prices, null, 2)
        : prices.map(formatPrice).join("\n") || "Nenhum preço cadastrado.",
    );
    return 0;
  }

  if (command === "price" && (action === "set" || action === "import")) {
    const actor = { id: actorIdFlag(flags), surface: "cli" };
    const entries =
      action === "set"
        ? [priceFromFlags(flags)]
        : parseOpenCodeModels(await Bun.stdin.text(), {
            provider: stringFlag(flags, "provider"),
            effectiveFrom:
              stringFlag(flags, "from") ?? new Date().toISOString().slice(0, 10),
          });
    const known = await request<PriceEntry[]>("GET", "/api/prices");
    // Importing again only adds the prices that changed.
    const changed = entries.filter((entry) => !isInForce(known, entry));
    const added: PriceEntry[] = [];
    for (const entry of changed)
      added.push(
        await request<PriceEntry>("POST", "/api/prices", { ...entry, actor }),
      );
    console.log(
      flags.has("json")
        ? JSON.stringify(added, null, 2)
        : [
            ...added.map(formatPrice),
            `${added.length} preço(s) adicionado(s), ${entries.length - changed.length} sem mudança.`,
          ].join("\n"),
    );
    return 0;
  }

  return null;
}
