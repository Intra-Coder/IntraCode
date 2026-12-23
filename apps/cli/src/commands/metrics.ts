import {
  type CostPerAcceptedDeliveryMetricsResult,
  type DeliveryFlowMetricsResult,
  type FallbackTaxonomy,
  formatCostPerAcceptedDeliveryMetricsLines,
  formatDeliveryFlowMetricsLines,
  formatFallbackTaxonomy,
  formatReliabilityMetricsLines,
  formatRetroProposalDetail,
  isMetricDefinitionId,
  type MetricDefinitionId,
  type ReliabilityMetricsResult,
  type RetroProposalView,
} from "@software-factory/core";
import { request } from "../client";
import { type CommandCall, optionalNumberFlag, stringFlag } from "../flags";
import {
  formatDecisionsCenter,
  formatQueueLine,
  formatQueueRegimeLine,
  type StatusDecisionsCenterView,
  type StatusQueueRegimeView,
  type StatusQueueView,
} from "../format-status";
import { printStatus } from "../print";
import type { StatusSummary } from "../views";

export async function handleMetricCommands({ command, action, flags }: CommandCall): Promise<number | null> {
  if (command === "status") {
    const status = await request<StatusSummary>("GET", "/api/status");
    if (flags.has("json")) {
      console.log(JSON.stringify(status, null, 2));
    } else {
      printStatus(status);
    }
    return 0;
  }

  if (
    command === "metrics" ||
    command === "flow-metrics" ||
    command === "delivery-metrics" ||
    command === "reliability-metrics" ||
    command === "failure-metrics"
  ) {
    const params = new URLSearchParams();
    const defaultDefinition: MetricDefinitionId | undefined =
      command === "reliability-metrics" || command === "failure-metrics"
        ? "reliability"
        : command === "flow-metrics" || command === "delivery-metrics"
          ? "delivery-flow"
          : undefined;
    const definition = stringFlag(flags, "definition") ?? defaultDefinition;
    if (definition !== undefined) {
      if (!isMetricDefinitionId(definition)) {
        throw new Error(
          "--definition must be delivery-flow or reliability",
        );
      }
      params.set("definitionId", definition);
    }
    const projectId = stringFlag(flags, "project");
    const missionId = stringFlag(flags, "mission");
    const runId = stringFlag(flags, "run");
    if (projectId) params.set("projectId", projectId);
    if (missionId) params.set("missionId", missionId);
    if (runId) params.set("runId", runId);
    const definitionVersion = optionalNumberFlag(flags, "definition-version");
    if (definitionVersion !== undefined) {
      if (!Number.isSafeInteger(definitionVersion) || definitionVersion < 1) {
        throw new Error("--definition-version must be a positive integer");
      }
      params.set("definitionVersion", String(definitionVersion));
    }
    const query = params.toString();
    const result = await request<
      DeliveryFlowMetricsResult | ReliabilityMetricsResult
    >("GET", `/api/metrics${query ? `?${query}` : ""}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.definition.id === "reliability") {
      console.log(
        formatReliabilityMetricsLines(
          result as ReliabilityMetricsResult,
        ).join("\n"),
      );
    } else {
      console.log(
        formatDeliveryFlowMetricsLines(
          result as DeliveryFlowMetricsResult,
        ).join("\n"),
      );
    }
    return 0;
  }

  if (
    command === "cost-metrics" ||
    command === "cost-per-accepted-delivery" ||
    command === "accepted-delivery-cost"
  ) {
    const params = new URLSearchParams();
    const projectId = stringFlag(flags, "project");
    const missionId = stringFlag(flags, "mission");
    const runId = stringFlag(flags, "run");
    if (projectId) params.set("projectId", projectId);
    if (missionId) params.set("missionId", missionId);
    if (runId) params.set("runId", runId);
    const definitionVersion = optionalNumberFlag(flags, "definition-version");
    if (definitionVersion !== undefined) {
      if (!Number.isSafeInteger(definitionVersion) || definitionVersion < 1) {
        throw new Error("--definition-version must be a positive integer");
      }
      params.set("definitionVersion", String(definitionVersion));
    }
    const query = params.toString();
    const result = await request<CostPerAcceptedDeliveryMetricsResult>(
      "GET",
      `/api/metrics/cost-per-accepted-delivery${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        formatCostPerAcceptedDeliveryMetricsLines(result).join("\n"),
      );
    }
    return 0;
  }

  if (
    command === "decisions" ||
    command === "decisions-center" ||
    (command === "decision" && action === "list")
  ) {
    const project = stringFlag(flags, "project");
    const query = project ? `?projectId=${encodeURIComponent(project)}` : "";
    const center = await request<StatusDecisionsCenterView>(
      "GET",
      `/api/decisions-center${query}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(center, null, 2));
    } else {
      console.log(formatDecisionsCenter(center).join("\n"));
    }
    return 0;
  }

  if (
    (command === "fallback" && action === "taxonomy") ||
    command === "taxonomy"
  ) {
    const taxonomy = await request<FallbackTaxonomy>(
      "GET",
      "/api/fallback-taxonomy",
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(taxonomy, null, 2));
    } else {
      console.log(formatFallbackTaxonomy(taxonomy));
    }
    return 0;
  }

  if (command === "queues" || (command === "queue" && action === "list")) {
    const project = stringFlag(flags, "project");
    const query = project ? `?projectId=${encodeURIComponent(project)}` : "";
    const data = await request<{
      queues: StatusQueueView[];
      regimes: StatusQueueRegimeView[];
    }>("GET", `/api/queues${query}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(data, null, 2));
    } else {
      if (data.regimes.length) {
        console.log("Regime das filas:");
        for (const regime of data.regimes)
          console.log(`  ${formatQueueRegimeLine(regime)}`);
      }
      if (data.queues.length) {
        console.log("Filas persistidas:");
        for (const queue of data.queues)
          console.log(`  ${formatQueueLine(queue)}`);
      }
      if (!data.regimes.length && !data.queues.length)
        console.log("Nenhuma fila persistida.");
    }
    return 0;
  }

  if (command === "decisions") {
    const projectId = stringFlag(flags, "project");
    const query = projectId
      ? `?projectId=${encodeURIComponent(projectId)}`
      : "";
    const view = await request<{
      generatedAt: string;
      projectId: string | null;
      counts: { pendingProposals: number; pendingDecisions: number };
      retroProposals: RetroProposalView[];
    }>("GET", `/api/decisions-center${query}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      console.log(`Central de decisões — ${view.generatedAt}`);
      console.log(
        `Pendências: ${view.counts?.pendingDecisions ?? 0} · propostas Retro: ${view.counts?.pendingProposals ?? 0}`,
      );
      const proposals = Array.isArray(view.retroProposals)
        ? view.retroProposals
        : [];
      if (!proposals.length) {
        console.log("Nenhuma proposta Retro pendente.");
      } else {
        for (const proposal of proposals) {
          console.log(formatRetroProposalDetail(proposal).join("\n"));
        }
      }
    }
    return 0;
  }

  return null;
}
