import {
  type AttemptUsageAggregation,
  type AttemptUsageSummary,
  type AttemptUsageTokens,
  failureClassificationFromResult,
  formatCacheBudgetLine,
  formatClassificationLines,
  formatCostPerAcceptedDeliveryMetricLine,
  formatDeliveryFlowMetricLine,
  formatFailureClassification,
  formatFailureMetrics,
  formatFallbackAudit,
  formatMaintenanceBlockedRunLines,
  formatMaintenanceLimitLines,
  formatRatchetConfigLine,
  formatRatchetDebtItemLine,
  formatRatchetSelectionLine,
  formatReliabilityMetricLine,
  formatRetroProposalLines,
  formatRunnerSignals,
  formatSelectionDecisionLines,
  type RetroTriggerConfig,
  type RunFailureClassification,
  type SelectionEstimate,
  type UsageEstimate,
} from "@software-factory/core";
import {
  formatLineageSummary,
  formatPublicationSummary,
  formatQueueLine,
  formatQueueRegimeLine,
  formatReviewStatusLine,
  formatReworkStatusLine,
  formatRunFencingSummary,
} from "./format-status";
import type {
  AttemptUsageRecordView,
  DecompositionView,
  MissionDetailView,
  OperationExecutionView,
  ProofReadinessView,
  ProofView,
  RatchetOverviewView,
  ReconciliationStateView,
  RunnerView,
  RunSelection,
  RunView,
  SliceView,
  StatusSummary,
  WorkGraphView,
} from "./views";

export function displayField(value: unknown): string {
  return value === undefined || value === null ? "—" : String(value);
}

export function formatBytesCli(value: number): string {
  const v = Number.isFinite(value) ? Math.max(0, value) : 0;
  return v >= 1_048_576
    ? `${(v / 1_048_576).toFixed(1)} MiB`
    : v >= 1_024
      ? `${(v / 1_024).toFixed(1)} KiB`
      : `${v} B`;
}

export function formatRetroTriggerCli(
  trigger: RetroTriggerConfig | null | undefined,
): string {
  if (!trigger) return "não configurado";
  if (trigger.kind === "sample") return `amostra(${trigger.sampleSize})`;
  return `período(${trigger.since}..${trigger.until})`;
}

export function printOperationExecution(result: OperationExecutionView): void {
  console.log(
    `Operação: ${result.operation.id}  ${result.operation.kind}  decisão=${result.operation.decision}  escolha=${result.operation.effectiveChoice}`,
  );
  if (result.choice) console.log(`Escolha:  ${result.choice}`);
  if (result.decisionId) console.log(`Decisão:  ${result.decisionId}`);
  if (result.operationId) console.log(`Operação: ${result.operationId}`);
  if (result.cancelled !== undefined)
    console.log(`Cancelada: ${result.cancelled}`);
  if (result.triggerId)
    console.log(`Trigger:  ${result.triggerId}  run:${result.runId ?? "—"}`);
  else if (result.runId) console.log(`run:      ${result.runId}`);
  if (result.run) printRun(result.run);
}

function selectionLine(selection: RunSelection | null | undefined): string | null {
  if (!selection) return null;
  if (selection.selectedRunnerId) {
    return `selection:  ${selection.selectedRunnerId} (${selection.selectedProfile ?? "?"}) · fit ${selection.selectedFitRank ?? "—"} · headroom ${selection.selectedHeadroom ?? "—"}`;
  }
  const reasons = selection.reasons?.length
    ? selection.reasons.join("; ")
    : "no eligible runner";
  return `selection:  none (${reasons})`;
}

function formatEstimateNumber(value: number): string {
  return Number.isInteger(value)
    ? String(value)
    : value.toFixed(3).replace(/0+$/, "").replace(/\.$/, "");
}

function estimateLine(selection: RunSelection | null | undefined): string | null {
  const estimate = selection?.estimate;
  if (!estimate) return null;
  const { requested, estimated, factors, sampleCount, source, history } =
    estimate;
  const dimensions = [
    `disk ${formatEstimateNumber(estimated.diskMb)} MiB (requested ${formatEstimateNumber(requested.diskMb)}, x${formatEstimateNumber(factors.diskMb)})`,
    `memory ${formatEstimateNumber(estimated.memoryMb)} MiB (requested ${formatEstimateNumber(requested.memoryMb)}, x${formatEstimateNumber(factors.memoryMb)})`,
    `cpu ${formatEstimateNumber(estimated.cpuCores)} (requested ${formatEstimateNumber(requested.cpuCores)}, x${formatEstimateNumber(factors.cpuCores)})`,
  ].join(" · ");
  const origin =
    source === "history"
      ? `${sampleCount} run(s): ${history.map((entry) => entry.runId).join(", ")}`
      : "declared request (no observed history)";
  return `estimate:   ${dimensions} · ${origin}`;
}

export function formatUsageUsd(value: number | null | undefined): string {
  if (value === null || value === undefined) return "$—";
  if (!Number.isFinite(value)) return "$—";
  const rounded = Math.round((value + Number.EPSILON) * 1_000_000) / 1_000_000;
  return `$${Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(6).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function formatUsageDuration(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return `${Number.isInteger(value) ? value : Number(value.toFixed(3))}ms`;
}

function formatTokenUsage(tokens: AttemptUsageTokens): string {
  return `total=${tokens.total} (in=${tokens.input} out=${tokens.output} reasoning=${tokens.reasoning} cacheRead=${tokens.cacheRead} cacheWrite=${tokens.cacheWrite})`;
}

export function formatUsageSummary(summary: AttemptUsageSummary): string {
  return `Uso: ${summary.attempts} tentativa(s) · sucesso=${summary.succeeded} falha=${summary.failed} bloqueado=${summary.blocked} cancelado=${summary.cancelled} · custo ${formatUsageUsd(summary.costUsd)} · duração ${formatUsageDuration(summary.durationMs)} · tokens ${formatTokenUsage(summary.tokens)}`;
}

export function formatAttemptUsageLine(record: AttemptUsageRecordView): string {
  const failure = record.failureCause ? ` (${record.failureCause})` : "";
  return `- tentativa ${record.attempt} · ${record.spec} · resultado=${record.outcome}${failure} · custo ${formatUsageUsd(record.costUsd)} · duração ${formatUsageDuration(record.durationMs)} · tokens ${formatTokenUsage(record.tokens)} · run=${record.runId} · projeto=${record.projectId}${record.missionId ? ` · missão=${record.missionId}` : ""}`;
}

export function formatUsageAggregates(aggregates: AttemptUsageAggregation): string[] {
  const lines: string[] = [];
  lines.push(`Agregados por Run (${aggregates.byRun.length}):`);
  if (!aggregates.byRun.length) lines.push("- nenhum");
  for (const group of aggregates.byRun) {
    lines.push(
      `- run=${group.runId} · projeto=${group.projectId}${group.missionId ? ` · missão=${group.missionId}` : ""} · task=${group.task} · ${formatUsageSummary(group)}`,
    );
  }
  lines.push(`Agregados por projeto (${aggregates.byProject.length}):`);
  if (!aggregates.byProject.length) lines.push("- nenhum");
  for (const group of aggregates.byProject) {
    lines.push(
      `- projeto=${group.projectId} · runs=${group.runCount} · ${formatUsageSummary(group)}`,
    );
  }
  lines.push(`Agregados por Missão (${aggregates.byMission.length}):`);
  if (!aggregates.byMission.length) lines.push("- nenhuma");
  for (const group of aggregates.byMission) {
    lines.push(
      `- missão=${group.missionId} · projeto=${group.projectId} · ${formatUsageSummary(group)}`,
    );
  }
  return lines;
}

export function formatSelectionEstimateSummary(
  estimate: SelectionEstimate | null | undefined,
): string | null {
  if (!estimate) return null;
  const cost =
    estimate.costUsd === null
      ? "custo —"
      : `custo ${formatUsageUsd(estimate.costUsd)}`;
  const duration =
    estimate.durationMs === null
      ? "duração —"
      : `duração ${formatUsageDuration(estimate.durationMs)}`;
  const origin =
    estimate.source === "observed"
      ? `origem=${estimate.source} (${estimate.sampleCount} amostra(s))`
      : `origem=${estimate.source}`;
  return `estimativa ${cost} · ${duration} · ${origin}`;
}

export function formatSelectionEstimateHistoryLines(
  estimate: SelectionEstimate | null | undefined,
): string[] {
  if (!estimate) return [];
  return estimate.history.map((entry) => {
    const parts = [
      entry.runId !== null ? `run=${entry.runId}` : null,
      entry.attempt !== null ? `tentativa=${entry.attempt}` : null,
      entry.missionId !== null ? `missão=${entry.missionId}` : null,
      `custo=${formatUsageUsd(entry.costUsd)}`,
      entry.durationMs !== null
        ? `duração=${formatUsageDuration(entry.durationMs)}`
        : null,
      entry.outcome !== null ? `resultado=${entry.outcome}` : null,
      entry.failureCause !== null ? `causa=${entry.failureCause}` : null,
      entry.observedAt !== null ? `horário=${entry.observedAt}` : null,
    ].filter((part): part is string => part !== null);
    return `    histórico: ${parts.join(" · ")}`;
  });
}

export function formatUsageEstimateLines(estimate: UsageEstimate): string[] {
  const cost =
    estimate.costUsd === null
      ? "custo —"
      : `custo ${formatUsageUsd(estimate.costUsd)}`;
  const duration =
    estimate.durationMs === null
      ? "duração —"
      : `duração ${formatUsageDuration(estimate.durationMs)}`;
  const tokens = estimate.tokens
    ? `tokens ${formatTokenUsage(estimate.tokens)}`
    : "tokens —";
  const lines = [
    `- ${estimate.spec} (task=${estimate.task}): ${cost} · ${duration} · ${tokens} · origem=${estimate.source} (${estimate.sampleCount} amostra(s))`,
  ];
  for (const entry of estimate.history) {
    lines.push(
      `  histórico: run=${entry.runId} tentativa=${entry.attempt} resultado=${entry.outcome} custo=${formatUsageUsd(entry.costUsd)} duração=${formatUsageDuration(entry.durationMs)} tokens=${formatTokenUsage(entry.tokens)}${entry.failureCause ? ` causa=${entry.failureCause}` : ""}`,
    );
  }
  return lines;
}

function failureTag(
  failure: RunFailureClassification | null | undefined,
): string {
  if (!failure) return "";
  const fallbackCause = failure.fallbackTaxonomy?.cause;
  return `  [${failure.category}/${failure.cause}${
    fallbackCause ? `→${fallbackCause}` : ""
  }]`;
}

function issueLabel(run: {
  issueRepository?: string | null;
  issueNumber?: number | null;
  issueId?: string | null;
}): string {
  if (run.issueNumber === null || run.issueNumber === undefined) return "";
  return `${run.issueRepository ?? ""}#${run.issueNumber}`;
}

function acceptanceSummaryLabel(
  acceptance?: ProofReadinessView,
): string {
  if (!acceptance?.state) return "";
  const label = acceptance.stateLabel ?? acceptance.state;
  return `  aceite:${label} (${acceptance.state})`;
}

function proofSummaryLabel(proofs?: ProofView[]): string {
  if (!proofs?.length) return "";
  const summary = proofs
    .map(
      (proof) =>
        `${proof.kind}=${proof.validity === "stale" ? `stale(${proof.staleReason ?? "stale"})` : "current"}`,
    )
    .join(",");
  return `  proofs:${summary}`;
}

export function triggerIssueLabel(trigger: {
  repository: string | null;
  issueNumber: number | null;
  issueId: string | null;
}): string {
  if (trigger.issueNumber === null || trigger.issueNumber === undefined)
    return "sem Issue";
  return `${trigger.repository ?? ""}#${trigger.issueNumber} (${trigger.issueId ?? "—"})`;
}

export function printRun(run: RunView): void {
  const failure = run.failure ?? failureClassificationFromResult(run.result);
  console.log(
    [
      `run:        ${run.id}`,
      `status:     ${run.status}`,
      `task:       ${run.task}`,
      `ticket:     ${run.ticketRef}`,
      `project:    ${run.projectId}`,
      run.issueNumber !== null && run.issueNumber !== undefined
        ? `issue:      ${issueLabel(run)} (id ${run.issueId ?? "—"}, autor ${run.issueAuthor ?? "—"})`
        : null,
      run.triggerId ? `trigger:    ${run.triggerId}` : null,
      run.sliceId
        ? `slice:      ${run.slice ? `${run.slice.key} — ${run.slice.title} (${run.slice.id})` : run.sliceId}`
        : null,
      run.missionId
        ? `mission:    ${run.mission ? `${run.missionId} — ${run.mission.name}` : run.missionId}`
        : null,
      `model tier: ${run.modelTier}`,
      ...formatClassificationLines(run.classification),
      run.requirements.sharedResources?.length
        ? `resources:  ${run.requirements.sharedResources.join(", ")}`
        : null,
      `runner:     ${run.assignedRunner ?? "—"}`,
      `fencing:    token ${run.fencingToken ?? "—"}`,
      selectionLine(run.selection),
      estimateLine(run.selection),
      ...(run.selection?.decision
        ? formatSelectionDecisionLines(run.selection.decision)
        : []),
      run.previousRunId ? `previous:   ${run.previousRunId}` : null,
      run.lineageKind ? `lineage:    ${run.lineageKind}` : null,
      run.publication
        ? `publication: ${formatPublicationSummary(run.publication)}`
        : null,
      run.review ? formatReviewStatusLine(run.review) : null,
      run.rework ? formatReworkStatusLine(run.rework) : null,
      run.lineage ? `linhagem:   ${formatLineageSummary(run.lineage)}` : null,
      `created:    ${run.createdAt}`,
      run.startedAt ? `started:    ${run.startedAt}` : null,
      run.finishedAt ? `finished:   ${run.finishedAt}` : null,
      failure ? `failure:    ${formatFailureClassification(failure)}` : null,
      failure?.fallbackTaxonomy
        ? `fallback:   ${formatFallbackAudit(failure.fallbackTaxonomy)}`
        : null,
      failure?.evidence.length
        ? `evidence:   ${failure.evidence
            .map((entry) => `${entry.type}=${entry.value}`)
            .join(", ")}`
        : null,
      run.error ? `error:      ${run.error}` : null,
      run.result ? `result:\n${JSON.stringify(run.result, null, 2)}` : null,
    ]
      .filter(Boolean)
      .join("\n"),
  );
}

function formatBytes(bytes: number | undefined): string {
  const value = Number(bytes ?? 0);
  if (value >= 1024 * 1024) return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
  if (value >= 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${value} B`;
}

function formatAge(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "—";
  if (seconds >= 3600) return `${Math.floor(seconds / 3600)}h`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds)}s`;
}

function runnerLimitations(runner: RunnerView): string[] {
  return [
    ...new Set([
      ...(runner.measurementLimits ?? []),
      ...(runner.metrics?.unmeasuredSignals ?? []),
    ]),
  ];
}

export function printRunLine(run: RunView): void {
  const issue = issueLabel(run);
  const failure =
    run.failure ?? failureClassificationFromResult(run.result);
  console.log(
    `${run.id}  ${run.status.padEnd(9)}  ${run.task.padEnd(22)}  ${run.ticketRef}${issue ? `  issue:${issue}` : ""}${run.sliceId ? `  slice:${run.sliceId.slice(0, 8)}` : ""}${run.missionId ? `  mission:${run.missionId}` : ""}  ${formatRunFencingSummary(run)}${run.publication ? `  pub:${formatPublicationSummary(run.publication)}` : ""}${failureTag(failure)}${run.review ? `  review:${run.review.verdict ?? run.review.status ?? "scheduled"}` : ""}${run.rework ? `  rework:${run.rework.status ?? "—"}` : ""}${run.lineage && (run.lineage.steps?.length ?? 0) > 0 ? `  linhagem:${formatLineageSummary(run.lineage)}` : ""}${acceptanceSummaryLabel(run.acceptance)}${proofSummaryLabel(run.proofs)}`,
  );
}

export function printMission(mission: MissionDetailView): void {
  console.log(`mission:    ${mission.id}`);
  console.log(`name:       ${mission.name}`);
  console.log(`project:    ${mission.projectId}`);
  console.log(`scope:      ${JSON.stringify(mission.scope)}`);
  console.log(`created:    ${mission.createdAt}`);
  console.log(`\nRuns (${mission.runs.length}):`);
  if (!mission.runs.length) {
    console.log("- nenhum");
  } else {
    for (const run of mission.runs) printRunLine(run);
  }
  if (mission.usage?.length) {
    console.log(`\nUso e custo da Missão (${mission.usage.length} tentativa(s)):`);
    for (const record of mission.usage) {
      console.log(formatAttemptUsageLine(record));
    }
  }
  if (mission.usageSummary) console.log(formatUsageSummary(mission.usageSummary));
}

export function printRunner(runner: RunnerView): void {
  const metrics = runner.metrics ?? {};
  const freeDisk = Number(metrics.freeDiskMb ?? 0) / 1024;
  const availableMemory = Number(metrics.availableMemoryMb ?? 0) / 1024;
  const cpu = Number(metrics.cpuCount ?? 1);
  const load = Number(metrics.load1 ?? 0) / cpu;
  const stage =
    runner.stage ??
    (typeof metrics.stage === "string" && metrics.stage ? metrics.stage : "—");
  const effective =
    runner.effectiveMaxConcurrentRuns ??
    runner.margins?.maxConcurrentRuns ??
    "—";
  const health = runner.health?.status ?? "unknown";
  const limits = runnerLimitations(runner);
  console.log(
    `Runner ${runner.name} [${runner.id}] · perfil ${runner.profile} (${runner.kind}) · saúde ${health} · estágio ${stage} · concorrência efetiva ${effective} · disco ${freeDisk.toFixed(1)} GiB · memória ${availableMemory.toFixed(1)} GiB · load/CPU ${load.toFixed(2)} · visto ${runner.lastSeen ?? "—"}${runner.reconciliationRequired ? " · reconciliação pendente" : ""}`,
  );
  console.log(
    `  Limitações: ${limits.length ? limits.join(", ") : "nenhuma"}`,
  );
  const pendingResources = metrics.pendingResources;
  if (pendingResources && typeof pendingResources === "object") {
    console.log(
      `  Pendências: ${pendingResources.totalCount} (${pendingResources.ownedCount} próprios, ${pendingResources.unknownCount} desconhecidos) · ${formatBytes(pendingResources.approximateBytes)} · mais antigo ${formatAge(pendingResources.oldestAgeSeconds)}`,
    );
    for (const kind of pendingResources.byKind ?? []) {
      if (!kind || typeof kind !== "object") continue;
      console.log(
        `    ${kind.kind}: ${kind.count} (${kind.ownedCount} próprios, ${kind.unknownCount} desconhecidos) · ${formatBytes(kind.approximateBytes)} · mais antigo ${formatAge(kind.oldestAgeSeconds)}`,
      );
    }
    if (pendingResources.cacheBudget) {
      console.log(
        `  ${formatCacheBudgetLine(pendingResources.cacheBudget)}`,
      );
    }
  } else {
    console.log(`  Pendências: ${Number(metrics.pending ?? 0)}`);
  }
  const capacityReservations = runner.capacityReservations ?? [];
  const outstandingCapacity =
    runner.pendingCapacityReservations ?? capacityReservations.length;
  console.log(
    `  Reservas de capacidade: ${outstandingCapacity} em aberto (pendentes/ativas)`,
  );
  for (const reservation of capacityReservations) {
    console.log(
      `    run=${reservation.runId} ${reservation.state} · token=${reservation.fencingToken} · disco ${reservation.diskMb} MiB · memória ${reservation.memoryMb} MiB · cpu ${reservation.cpuCores} · v${reservation.version} · expira ${reservation.expiresAt}`,
    );
  }
  if (runner.stageReasons?.length) {
    console.log(`  Motivo do estágio: ${runner.stageReasons.join("; ")}`);
  }
  const manifests = runner.manifestReports ?? [];
  if (manifests.length || runner.manifestReportedAt) {
    const phases = manifests.reduce<Record<string, number>>((counts, report) => {
      counts[report.phase] = (counts[report.phase] ?? 0) + 1;
      return counts;
    }, {});
    console.log(
      `  Manifestos reportados: ${manifests.length}${runner.manifestReportedAt ? ` em ${runner.manifestReportedAt}` : ""}${manifests.length ? ` · ${Object.entries(phases).map(([phase, count]) => `${phase}=${count}`).join(" ")}` : ""}`,
    );
  }
  console.log(`  Sinais: ${formatRunnerSignals(metrics)}`);
}

export function printReconciliation(state: ReconciliationStateView): void {
  console.log(`Reconciliação — ${state.generatedAt}`);
  if (state.lastCycle) {
    const cycle = state.lastCycle;
    console.log(
      `Último ciclo: trigger=${String(cycle.trigger ?? "—")} em ${String(cycle.at ?? "—")} · alterado=${cycle.changed === true ? "sim" : "não"} · bloqueados=${Array.isArray(cycle.blockedRuns) ? cycle.blockedRuns.length : 0}`,
    );
  } else {
    console.log("Último ciclo: nenhum");
  }
  console.log(
    `Runners: ${state.runners.length} · presentes=${state.runners.filter((runner) => runner.present).length} · ausentes=${state.runners.filter((runner) => !runner.present).length} · Runs ativos=${state.activeRuns.length} · órfãos=${state.orphanedRuns.length}`,
  );
  for (const runner of state.runners) {
    console.log(
      `  Runner ${runner.id} [${runner.profile}] · estado=${runner.state} · saúde=${runner.health.status} · reconciliação pendente=${runner.reconciliationRequired ? "sim" : "não"} · manifestos=${runner.manifestCount}${runner.manifestReportedAt ? ` (${runner.manifestReportedAt})` : ""}`,
    );
    for (const report of runner.manifests) {
      console.log(
        `    run=${report.runId} fase=${report.phase} synced=${report.synced ? "sim" : "não"} runtime=${report.runtimeAvailable ? "sim" : "não"} worktree=${report.worktreePresent ? "sim" : "não"} resultado=${report.outcomeStatus ?? "—"}`,
      );
    }
  }
  for (const run of state.activeRuns) {
    console.log(
      `  Run ativo ${run.runId} · status=${run.status} · runner=${run.runnerId ?? "—"} · estado=${run.state} · holder ativo=${run.holder.active ? "sim" : "não"} · motivos=${run.reasons.join(",") || "—"}${run.manifest ? ` · manifesto=${run.manifest.phase}` : ""}`,
    );
  }
  for (const orphan of state.orphanedRuns) {
    console.log(
      `  Órfão ${orphan.runId} · runner=${orphan.runnerId ?? "—"} · motivos=${orphan.reasons.join(",")}`,
    );
  }
  console.log(
    `Pendências: ofertas=${JSON.stringify(state.pending.offers)} · reservas=${JSON.stringify(state.pending.capacityReservations)} · compartilhadas=${JSON.stringify(state.pending.sharedResources)} · manifestos=${state.pending.manifests.total} ${JSON.stringify(state.pending.manifests.byPhase)}`,
  );

}

export function formatWorkGraph(graph: WorkGraphView): string[] {
  if (graph.nodes.length === 0) return ["Nenhum recorte ou dependência."];
  const lines = graph.nodes.map((node) => {
    const state = node.done
      ? "concluído"
      : node.inProgress
        ? "em andamento"
        : node.eligible
          ? "elegível"
          : "bloqueado";
    const name = [node.title, ...node.aliases].filter(Boolean).join(" · ");
    return [
      `${state.padEnd(12)}  ${node.ref}${name ? `  ${name}` : ""}`,
      ...(node.blockedBy.length ? [`espera:${node.blockedBy.join(",")}`] : []),
      ...(node.unblocks ? [`libera:${node.unblocks}`] : []),
    ].join("  ");
  });
  if (graph.criticalPath.length > 1)
    lines.push(`Caminho crítico: ${graph.criticalPath.join(" → ")}`);
  return lines;
}

export function printSlice(slice: SliceView): void {
  const issue =
    slice.issueNumber !== null
      ? `${slice.repository ?? ""}#${slice.issueNumber}`
      : "—";
  console.log(
    `${slice.id}  ${slice.key}  ${slice.title}  issue:${issue}  run:${slice.runId}  deps:[${slice.dependencies.join(",") || "—"}]  github:${slice.githubIssueNumber ?? "—"}  implement:${slice.implementRunIds.join(",") || "—"}`,
  );
  for (const criterion of slice.readinessCriteria)
    console.log(`  critério: ${criterion}`);
}

export function printDecomposition(view: DecompositionView): void {
  console.log(`run:        ${view.runId}`);
  if (view.issue)
    console.log(
      `issue:      ${view.issue.repository ?? ""}#${view.issue.number} (id ${view.issue.id ?? "—"}, autor ${view.issue.author ?? "—"})`,
    );
  console.log(
    `artefato:   ${view.artifact.kind} ${view.artifact.path} (${view.artifact.checksum})`,
  );
  console.log(
    `publicação: ${
      view.publication
        ? `${view.publication.mode}:${view.publication.status}${view.publication.externalId ? ` (${view.publication.externalId})` : ""}${view.publication.error ? ` erro:${view.publication.error}` : ""}`
        : "—"
    }`,
  );
  console.log(`Recortes (${view.slices.length}):`);
  for (const slice of view.slices) printSlice(slice);
}

export function printRatchetOverview(ratchet: RatchetOverviewView | null | undefined): void {
  if (!ratchet) return;
  const configs = ratchet.configs ?? [];
  const items = ratchet.debtItems ?? [];
  const selections = ratchet.selections ?? [];
  console.log(`\nRatchet — ${ratchet.generatedAt}`);
  console.log(`Configurações (${configs.length}):`);
  if (!configs.length) console.log("- nenhuma");
  for (const config of configs) {
    console.log(`- ${formatRatchetConfigLine(config)}`);
  }
  if (items.length) {
    console.log(`Itens de dívida (${items.length}):`);
    for (const item of items) {
      console.log(`- ${formatRatchetDebtItemLine(item)}`);
    }
  }
  console.log(`Seleções Ratchet (${selections.length}):`);
  if (!selections.length) console.log("- nenhuma");
  for (const selection of selections) {
    console.log(`- ${formatRatchetSelectionLine(selection)}`);
  }
}

export function printRatchetOverviewCompact(ratchet: RatchetOverviewView | null | undefined): void {
  if (!ratchet) return;
  for (const line of (ratchet.configs ?? []).map((config) =>
    formatRatchetConfigLine(config),
  )) {
    console.log(line);
  }
  const selections = ratchet.selections ?? [];
  if (selections.length) {
    console.log(`Seleções Ratchet (${selections.length}):`);
    for (const selection of selections) {
      console.log(`  ${formatRatchetSelectionLine(selection)}`);
    }
  }
}

export function printStatus(status: StatusSummary): void {
  console.log(`IntraCode — ${status.generatedAt}`);
  console.log(
    `Projetos: ${status.projects.length} · Runners: ${status.runners.length} · Runs: ${JSON.stringify(status.runsByStatus)}`,
  );
  if (status.failureMetrics) {
    console.log(formatFailureMetrics(status.failureMetrics));
  }
  if (status.flowMetrics) {
    console.log(formatDeliveryFlowMetricLine(status.flowMetrics));
  }
  if (status.maintenance) {
    for (const line of formatMaintenanceLimitLines(
      status.maintenance.limits ?? [],
    )) {
      console.log(line);
    }
    const blocked = status.maintenance.blockedRuns ?? [];
    if (blocked.length) {
      console.log(
        `Bloqueados por limite de manutenção (${blocked.length}):`,
      );
      for (const line of formatMaintenanceBlockedRunLines(blocked)) {
        console.log(`  ${line}`);
      }
    }
    printRatchetOverviewCompact(status.maintenance.ratchet);
  }
  if (status.reliabilityMetrics) {
    console.log(formatReliabilityMetricLine(status.reliabilityMetrics));
  }
  if (status.costMetrics) {
    console.log(formatCostPerAcceptedDeliveryMetricLine(status.costMetrics));
  }
  if (status.retroProposals?.length) {
    console.log(
      `Propostas Retro pendentes (${status.retroProposals.length}):`,
    );
    for (const line of formatRetroProposalLines(status.retroProposals)) {
      console.log(`  ${line}`);
    }
  }
  if (status.reconciliation) {
    const reconciliation = status.reconciliation;
    console.log(
      `Reconciliação: último=${reconciliation.lastCycle ? `${String(reconciliation.lastCycle.trigger ?? "—")}@${String(reconciliation.lastCycle.at ?? "—")}` : "nenhum"} · ausentes=${reconciliation.runners.filter((runner) => !runner.present).length} · órfãos=${reconciliation.orphanedRuns.length} · manifestos=${reconciliation.pending.manifests.total}`,
    );
  }
  if (status.queueRegimes?.length) {
    console.log("\nRegime das filas:");
    for (const regime of status.queueRegimes)
      console.log(`  ${formatQueueRegimeLine(regime)}`);
  }
  if (status.queues?.length) {
    console.log("Filas persistidas:");
    for (const queue of status.queues)
      console.log(`  ${formatQueueLine(queue)}`);
  }
  for (const runner of status.runners) printRunner(runner);
  if (status.recentRuns.length) {
    console.log("\nRuns recentes:");
    for (const run of status.recentRuns) {
      const issue = issueLabel(run);
      const failure =
        run.failure ?? failureClassificationFromResult(run.result);
      console.log(
        `${run.id}  ${run.status.padEnd(9)}  ${run.task.padEnd(22)}  ${run.ticketRef}${issue ? `  issue:${issue}` : ""}${run.sliceId ? `  slice:${run.sliceId.slice(0, 8)}` : ""}${run.missionId ? `  mission:${run.missionId}` : ""}  ${formatRunFencingSummary(run)}${run.publication ? `  pub:${formatPublicationSummary(run.publication)}` : ""}${failureTag(failure)}${run.review ? `  review:${run.review.verdict ?? run.review.status ?? "scheduled"}` : ""}${run.rework ? `  rework:${run.rework.status ?? "—"}` : ""}${run.lineage && (run.lineage.steps?.length ?? 0) > 0 ? `  linhagem:${formatLineageSummary(run.lineage)}` : ""}${acceptanceSummaryLabel(run.acceptance)}${proofSummaryLabel(run.proofs)}`,
      );
    }
  }
  if (status.recentTriggers?.length) {
    console.log("\nTriggers recentes:");
    for (const trigger of status.recentTriggers) {
      console.log(
        `${trigger.id}  ${trigger.status.padEnd(9)}  ${triggerIssueLabel(trigger)}  ${trigger.eventType}:${trigger.labelOrCommand}  run:${trigger.runId ?? "—"}`,
      );
    }
  }
}
