import {
  CLASSIFICATION_DIMENSIONS,
  type ClassificationDimension,
  type PendingCacheBudgetSummary,
  type PendingResourceSummary,
  type ResourceKindSummary,
  type RunnerDependencyStatus,
  type RunnerPowerStatus,
  type TicketClassification,
} from "./types";
import type {
  DeliveryFlowMetricValues,
  DeliveryFlowMetricsResult,
} from "./delivery-metrics";
import type {
  CostPerAcceptedDeliveryMetricValues,
  CostPerAcceptedDeliveryMetricsResult,
} from "./cost-per-accepted-delivery";
import { FAILURE_CATEGORIES, type FailureCategory } from "./failures";
import type {
  ReliabilityMetricValues,
  ReliabilityMetricsResult,
} from "./reliability-metrics";

export const CLASSIFICATION_DIMENSION_LABELS: Record<
  ClassificationDimension,
  string
> = {
  complexity: "Complexidade",
  scope: "Escopo",
  risk: "Risco",
  ambiguity: "Ambiguidade",
  specialization: "Especialização",
  context: "Contexto",
  tools: "Ferramentas",
  resources: "Recursos",
  verifiability: "Verificabilidade",
  reversibility: "Reversibilidade",
};

export function formatClassificationLines(
  classification: TicketClassification | null | undefined,
): string[] {
  if (!classification) return [];
  const recommendation = classification.recommendation;
  const tiers = recommendation?.modelTier ?? classification.recommendedModelTier;
  const effort = recommendation?.effort ?? classification.recommendedEffort;
  const sourceLabel =
    recommendation?.source === "decision-model"
      ? "modelo de decisão ativo"
      : "determinística";
  const lines = [
    `Classificação: ${sourceLabel} · tier ${tiers} · esforço ${effort}`,
  ];
  for (const dimension of CLASSIFICATION_DIMENSIONS) {
    const assessment = classification.dimensions?.[dimension];
    const level = assessment?.level ?? "—";
    const reasons =
      assessment?.reasons?.length
        ? assessment.reasons.join("; ")
        : "sem motivos";
    lines.push(
      `  ${CLASSIFICATION_DIMENSION_LABELS[dimension]}: ${level} — ${reasons}`,
    );
  }
  const recommendationReasons = recommendation?.reasons?.length
    ? recommendation.reasons.join("; ")
    : "sem recomendação";
  lines.push(`  Recomendação: ${recommendationReasons}`);
  return lines;
}

/**
 * Shared formatting contract of the CLI.
 */
export function formatBytes(bytes: number | undefined | null): string {
  const value = Number(bytes ?? 0);
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${value} B`;
}

export function formatAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds)}s`;
}

export function formatPendingCounts(
  summary: Pick<
    PendingResourceSummary,
    | "totalCount"
    | "ownedCount"
    | "unknownCount"
    | "approximateBytes"
    | "oldestAgeSeconds"
  >,
): string {
  return `${summary.totalCount} (${summary.ownedCount} próprios, ${summary.unknownCount} desconhecidos) · ${formatBytes(summary.approximateBytes)} · mais antigo ${formatAge(summary.oldestAgeSeconds)}`;
}

export function formatKindSummaryLine(kind: ResourceKindSummary): string {
  return `${kind.kind}: ${kind.count} (${kind.ownedCount} próprios, ${kind.unknownCount} desconhecidos) · ${formatBytes(kind.approximateBytes)} · mais antigo ${formatAge(kind.oldestAgeSeconds)}`;
}

export function formatCacheBudgetLine(
  budget: Pick<
    PendingCacheBudgetSummary,
    "totalBytes" | "budgetBytes" | "excessBytes" | "excessCount" | "overBudget"
  >,
): string {
  return `Cache: ${formatBytes(budget.totalBytes)} de ${formatBytes(budget.budgetBytes)} de orçamento${
    budget.overBudget
      ? ` · excedente ${formatBytes(budget.excessBytes)} (${budget.excessCount})`
      : " · dentro do orçamento"
  }`;
}

export function formatPendingSummaryLines(summary: PendingResourceSummary): string[] {
  const lines = [
    `Pendências: ${formatPendingCounts(summary)}`,
    ...(summary.byKind ?? [])
      .filter(
        (kind): kind is ResourceKindSummary =>
          typeof kind === "object" && kind !== null && !Array.isArray(kind),
      )
      .map((kind) => `  ${formatKindSummaryLine(kind)}`),
  ];
  if (summary.cacheBudget) {
    lines.push(`  ${formatCacheBudgetLine(summary.cacheBudget)}`);
  }
  return lines;
}

export function formatDurationMs(
  value: number | null | undefined,
): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const rounded = Math.max(0, Math.round(value));
  if (rounded >= 3_600_000) {
    const hours = Math.floor(rounded / 3_600_000);
    const minutes = Math.floor((rounded % 3_600_000) / 60_000);
    return `${hours}h ${minutes}m`;
  }
  if (rounded >= 60_000) {
    const minutes = Math.floor(rounded / 60_000);
    const seconds = Math.floor((rounded % 60_000) / 1000);
    return `${minutes}m ${seconds}s`;
  }
  if (rounded >= 1000) {
    const seconds = Number((rounded / 1000).toFixed(1));
    return `${seconds}s`;
  }
  return `${rounded}ms`;
}

export function formatMetricRatio(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  const percent = Number((value * 100).toFixed(1));
  return `${percent}%`;
}

export function formatMetricNumber(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "—";
  return String(Number(value.toFixed(2)));
}

function flowMetricSummaryParts(metrics: DeliveryFlowMetricValues): string[] {
  return [
    `entregas aceitas=${metrics.acceptedDeliveries}`,
    `tempo até integração=${formatDurationMs(metrics.timeToIntegrationMs)}`,
    `aprovação 1ª revisão=${formatMetricRatio(metrics.firstReviewApprovalRate)}`,
    `runs por entrega=${formatMetricNumber(metrics.runsPerAcceptedDelivery)}`,
    `tempo em revisão e integração=${formatDurationMs(metrics.timeInReviewAndIntegrationMs)}`,
  ];
}

export function formatDeliveryFlowMetricLine(
  result: Pick<DeliveryFlowMetricsResult, "summary" | "definition">,
): string {
  return `Métricas de entrega e fluxo (${result.definition.id} v${result.definition.version}): ${flowMetricSummaryParts(result.summary).join(" · ")}`;
}

export function formatDeliveryFlowMetricsLines(
  result: DeliveryFlowMetricsResult,
): string[] {
  const scope = result.scope.id
    ? `${result.scope.kind}:${result.scope.id}`
    : result.scope.kind;
  const summary = result.summary;
  const lines = [
    `Métricas de entrega e fluxo — ${result.definition.id} v${result.definition.version} · hash ${result.definition.hash.slice(0, 12)} · escopo ${scope}`,
    `Entregas aceitas: ${summary.acceptedDeliveries} · Runs: ${summary.runs} · tentativas: ${summary.attempts}`,
    `Tempo até integração: ${formatDurationMs(summary.timeToIntegrationMs)} (${summary.timeToIntegrationSamples} amostras)`,
    `Aprovação na primeira revisão: ${formatMetricRatio(summary.firstReviewApprovalRate)} (${summary.firstReviewApproved}/${summary.firstReviewReviewed})`,
    `Runs por entrega aceita: ${formatMetricNumber(summary.runsPerAcceptedDelivery)}`,
    `Tempo em revisão e integração: ${formatDurationMs(summary.timeInReviewAndIntegrationMs)} (${summary.timeInReviewAndIntegrationSamples} amostras)`,
  ];
  for (const project of result.byProject) {
    lines.push(
      `  projeto ${project.projectId}: ${flowMetricSummaryParts(project).join(" · ")}`,
    );
  }
  for (const mission of result.byMission) {
    lines.push(
      `  missão ${mission.missionId} (${mission.projectId}): ${flowMetricSummaryParts(mission).join(" · ")}`,
    );
  }
  for (const run of result.byRun) {
    lines.push(
      `  run ${run.runId} [${run.status ?? "—"}${run.accepted ? " · aceita" : ""}]: ${flowMetricSummaryParts(run).join(" · ")}`,
    );
  }
  return lines;
}

const FAILURE_CATEGORY_LABELS: Record<FailureCategory, string> = {
  environment: "ambiente",
  quota: "cota",
  harness: "harness",
  authorization: "autorização",
  functional: "funcional",
};

function reliabilityMetricSummaryParts(
  metrics: Pick<
    ReliabilityMetricValues,
    | "functionalRegressions"
    | "infrastructureIncidents"
    | "otherFailures"
  >,
): string[] {
  return [
    `regressões funcionais=${metrics.functionalRegressions}`,
    `incidentes de infraestrutura=${metrics.infrastructureIncidents}`,
    `outras falhas=${metrics.otherFailures}`,
  ];
}

export function formatReliabilityMetricLine(
  result: Pick<ReliabilityMetricsResult, "summary" | "definition">,
): string {
  return `Métricas de regressões e incidentes de infraestrutura (${result.definition.id} v${result.definition.version}): ${reliabilityMetricSummaryParts(result.summary).join(" · ")}`;
}

export function formatReliabilityMetricsLines(
  result: ReliabilityMetricsResult,
): string[] {
  const scope = result.scope.id
    ? `${result.scope.kind}:${result.scope.id}`
    : result.scope.kind;
  const summary = result.summary;
  const categories = FAILURE_CATEGORIES.map(
    (category) =>
      `${FAILURE_CATEGORY_LABELS[category]}=${summary.byCategory?.[category] ?? 0}`,
  ).join(" · ");
  const lines = [
    `Métricas de regressões e incidentes de infraestrutura — ${result.definition.id} v${result.definition.version} · hash ${result.definition.hash.slice(0, 12)} · escopo ${scope}`,
    `Regressões funcionais: ${summary.functionalRegressions} · Incidentes de infraestrutura: ${summary.infrastructureIncidents} · outras falhas: ${summary.otherFailures} · falhas: ${summary.failures} · Runs: ${summary.runs}`,
    `Categorias: ${categories}`,
  ];
  for (const project of result.byProject ?? []) {
    lines.push(
      `  projeto ${project.projectId}: ${reliabilityMetricSummaryParts(project).join(" · ")}`,
    );
  }
  for (const mission of result.byMission ?? []) {
    lines.push(
      `  missão ${mission.missionId} (${mission.projectId}): ${reliabilityMetricSummaryParts(mission).join(" · ")}`,
    );
  }
  for (const run of result.byRun ?? []) {
    const label = run.failureCategory
      ? `${run.failureCategory}/${run.failureCause ?? "—"}`
      : "sem falha classificada";
    lines.push(
      `  run ${run.runId} [${run.status ?? "—"} · ${label}]: ${reliabilityMetricSummaryParts(run).join(" · ")}`,
    );
  }
  return lines;
}

function formatCostUsd(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value)) return "$—";
  const rounded = Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
  return `$${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function costMetricSummaryParts(
  metrics: CostPerAcceptedDeliveryMetricValues,
): string[] {
  return [
    `total=${formatCostUsd(metrics.totalCostUsd)}`,
    `entregas aceitas=${metrics.acceptedDeliveries}`,
    `custo por entrega aceita=${formatCostUsd(metrics.costPerAcceptedDeliveryUsd)}`,
    `runs sem entrega aceita=${metrics.runsWithoutAcceptedDelivery}`,
    `runs=${metrics.runs}`,
    `tentativas=${metrics.attempts}`,
  ];
}

export function formatCostPerAcceptedDeliveryMetricLine(
  result: Pick<
    CostPerAcceptedDeliveryMetricsResult,
    "summary" | "definition"
  >,
): string {
  return `Custo por entrega aceita (${result.definition.id} v${result.definition.version}): total=${formatCostUsd(result.summary.totalCostUsd)} · entregas aceitas=${result.summary.acceptedDeliveries} · custo por entrega aceita=${formatCostUsd(result.summary.costPerAcceptedDeliveryUsd)} · runs sem entrega aceita=${result.summary.runsWithoutAcceptedDelivery}`;
}

export function formatCostPerAcceptedDeliveryMetricsLines(
  result: CostPerAcceptedDeliveryMetricsResult,
): string[] {
  const scope = result.scope.id
    ? `${result.scope.kind}:${result.scope.id}`
    : result.scope.kind;
  const summary = result.summary;
  const lines = [
    `Custo por entrega aceita — ${result.definition.id} v${result.definition.version} · hash ${result.definition.hash.slice(0, 12)} · escopo ${scope}`,
    `Total registrado: ${formatCostUsd(summary.totalCostUsd)} · Runs: ${summary.runs} · entregas aceitas: ${summary.acceptedDeliveries} · runs sem entrega aceita: ${summary.runsWithoutAcceptedDelivery} · tentativas: ${summary.attempts}`,
    `Custo por entrega aceita: ${formatCostUsd(summary.costPerAcceptedDeliveryUsd)}`,
  ];
  for (const project of result.byProject) {
    lines.push(
      `  projeto ${project.projectId}: ${costMetricSummaryParts(project).join(" · ")}`,
    );
  }
  for (const mission of result.byMission) {
    lines.push(
      `  missão ${mission.missionId} (${mission.projectId}): ${costMetricSummaryParts(mission).join(" · ")}`,
    );
  }
  for (const run of result.byRun) {
    lines.push(
      `  run ${run.runId} [${run.status ?? "—"}${run.accepted ? " · aceita" : ""}]: ${costMetricSummaryParts(run).join(" · ")}`,
    );
  }
  return lines;
}

export interface RunnerSignalDisplayInput {
  cpuUsagePercent?: unknown;
  memoryPressure?: unknown;
  swapUsedMb?: unknown;
  swapTotalMb?: unknown;
  diskTrendMbPerHour?: unknown;
  networkRxBytes?: unknown;
  networkTxBytes?: unknown;
  power?: unknown;
  temperatureCelsius?: unknown;
  dependencies?: unknown;
  activeProcesses?: unknown;
  [key: string]: unknown;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function formatSignalNumber(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

/**
 * Compact rendering of the expanded Runner signals used by the CLI.
 * Missing or malformed values are omitted instead of shown as
 * fabricated capacity.
 */
export function formatRunnerSignals(metrics: RunnerSignalDisplayInput): string {
  const parts: string[] = [];
  const cpuUsage = finiteNumber(metrics.cpuUsagePercent);
  if (cpuUsage !== null)
    parts.push(`CPU ${formatSignalNumber(cpuUsage)}%`);
  if (typeof metrics.memoryPressure === "string" && metrics.memoryPressure)
    parts.push(`pressão de memória ${metrics.memoryPressure}`);
  const swapUsed = finiteNumber(metrics.swapUsedMb);
  if (swapUsed !== null) {
    const swapTotal = finiteNumber(metrics.swapTotalMb);
    parts.push(
      swapTotal !== null && swapTotal >= 0
        ? `swap ${formatSignalNumber(swapUsed)}/${formatSignalNumber(swapTotal)} MiB`
        : `swap ${formatSignalNumber(swapUsed)} MiB`,
    );
  }
  const diskTrend = finiteNumber(metrics.diskTrendMbPerHour);
  if (diskTrend !== null)
    parts.push(`tendência de disco ${formatSignalNumber(diskTrend)} MiB/h`);
  const rx = finiteNumber(metrics.networkRxBytes);
  const tx = finiteNumber(metrics.networkTxBytes);
  if (rx !== null && tx !== null)
    parts.push(`rede rx ${formatBytes(rx)} / tx ${formatBytes(tx)}`);
  if (
    typeof metrics.power === "object" &&
    metrics.power !== null &&
    !Array.isArray(metrics.power)
  ) {
    const power = metrics.power as Partial<RunnerPowerStatus>;
    if (typeof power.source === "string" && power.source) {
      const battery = finiteNumber(power.batteryPercent);
      const charging =
        power.charging === true
          ? " (carregando)"
          : power.charging === false
            ? " (descarregando)"
            : "";
      parts.push(
        `energia ${power.source}${battery !== null ? ` ${formatSignalNumber(battery)}%` : ""}${charging}`,
      );
    }
  }
  const temperature = finiteNumber(metrics.temperatureCelsius);
  if (temperature !== null)
    parts.push(`temperatura ${formatSignalNumber(temperature)} °C`);
  if (Array.isArray(metrics.dependencies)) {
    const dependencies = metrics.dependencies.filter(
      (entry): entry is RunnerDependencyStatus =>
        typeof entry === "object" &&
        entry !== null &&
        !Array.isArray(entry) &&
        typeof (entry as RunnerDependencyStatus).name === "string" &&
        typeof (entry as RunnerDependencyStatus).status === "string",
    );
    if (dependencies.length > 0)
      parts.push(
        `dependências ${dependencies
          .map((entry) =>
            entry.detail
              ? `${entry.name}=${entry.status} (${entry.detail})`
              : `${entry.name}=${entry.status}`,
          )
          .join(", ")}`,
      );
  }
  const activeProcesses = finiteNumber(metrics.activeProcesses);
  if (
    activeProcesses !== null &&
    Number.isInteger(activeProcesses) &&
    activeProcesses >= 0
  )
    parts.push(`processos ativos ${activeProcesses}`);
  return parts.length ? parts.join(" · ") : "nenhum sinal ampliado reportado";
}
