import { readFileSync } from "node:fs";
import {
  type AttemptUsageSummary,
  type CapacityReservation,
  type DecisionObservationRecord,
  failureClassificationFromResult,
  type FallbackClassification,
  formatBudgetLine,
  formatRatchetSelectionLine,
  formatSelectionDecisionLines,
  type RunContextEnvelope,
  type RunContextSummary,
  type RunFailureClassification,
  type RunHolder,
  type RunnerOffer,
  type RunReassignment,
  type SelectionDecision,
  TASK_KINDS,
  type TaskKind,
  type TicketClassification,
} from "@software-factory/core";
import { request, waitForRun } from "../client";
import {
  actorIdFlag,
  type CommandCall,
  jsonObjectFlag,
  numberFlag,
  stringFlag,
} from "../flags";
import {
  formatAcceptanceState,
  formatDecisionObservationLines,
  formatEnvironmentPublicationLine,
  formatIntegrationRecordLine,
  formatLineageSummary,
  formatProofReadiness,
  formatProofStatusLine,
  formatPublicationSummary,
  formatReviewStatusLine,
  formatReworkLineageLines,
  formatReworkStatusLine,
  formatSelfMaintenanceStatus,
  formatValidationStatusLine,
  formatVisualCaptureContractLines,
  formatVisualEvidenceLines,
  formatVisualReviewLines,
  type StatusEnvironmentPublicationView,
  type StatusIntegrationRecordView,
  type StatusLineageView,
  type StatusPublicationView,
  type StatusReviewView,
  type StatusReworkView,
  type StatusSelfMaintenanceView,
  type StatusValidationView,
  type StatusVisualCaptureContractView,
  type StatusVisualCaptureCoverageView,
  type StatusVisualEvidenceView,
  type StatusVisualReviewView,
} from "../format-status";
import {
  displayField,
  formatAttemptUsageLine,
  formatSelectionEstimateHistoryLines,
  formatSelectionEstimateSummary,
  formatUsageSummary,
  formatUsageUsd,
  printDecomposition,
  printOperationExecution,
  printRun,
  printRunLine,
  printSlice,
} from "../print";
import type {
  AttemptUsageRecordView,
  BudgetReservationView,
  BudgetView,
  DecompositionView,
  MissionView,
  OperationExecutionView,
  ProofReadinessView,
  ProofView,
  QuotaReservationView,
  RatchetSelectionView,
  RunReconciliationView,
  RunSelection,
  RunView,
  SliceView,
  UsageEnvelopeView,
} from "../views";

export async function handleRunCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (command === "runs" || (command === "run" && action === "list")) {
    const missionId = stringFlag(flags, "mission");
    if (flags.has("mission") && !missionId) {
      throw new Error("--mission requires MISSION_ID");
    }
    const runs = await request<RunView[]>(
      "GET",
      missionId
        ? `/api/runs?missionId=${encodeURIComponent(missionId)}`
        : "/api/runs",
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(runs, null, 2));
    } else if (!runs.length) {
      console.log("Nenhum run ainda.");
    } else {
      for (const run of runs) printRunLine(run);
    }
    return 0;
  }

  if (command === "run" && action === "create") {
    const project = stringFlag(flags, "project");
    const task = stringFlag(flags, "task") as TaskKind | undefined;
    const ticketRef = stringFlag(flags, "ticket");
    const prompt = stringFlag(flags, "prompt");
    const promptFile = stringFlag(flags, "prompt-file");
    if (!project || !task || !ticketRef) {
      throw new Error("run create requires --project, --task and --ticket");
    }
    if (!TASK_KINDS.includes(task)) {
      throw new Error(`--task must be one of: ${TASK_KINDS.join(", ")}`);
    }
    const effectivePrompt = promptFile
      ? readFileSync(promptFile, "utf8")
      : prompt;
    if (!effectivePrompt?.trim()) {
      throw new Error("run create requires --prompt or --prompt-file");
    }
    let sharedResources: string[] | undefined;
    if (flags.has("resources") || flags.has("shared-resource")) {
      const raw =
        stringFlag(flags, "resources") ??
        stringFlag(flags, "shared-resource");
      if (raw === undefined)
        throw new Error("--resources requires KEY[,KEY]");
      sharedResources = raw.split(",");
    }
    const requirements = {
      ...(task === "explore" || task === "decompose"
        ? {
            diskMb: numberFlag(flags, "disk-mb", 1024),
            memoryMb: numberFlag(flags, "memory-mb", 512),
            cpuCores: numberFlag(flags, "cpu-cores", 1),
          }
        : {
            diskMb: numberFlag(flags, "disk-mb", 4096),
            memoryMb: numberFlag(flags, "memory-mb", 2048),
            cpuCores: numberFlag(flags, "cpu-cores", 2),
          }),
      ...(sharedResources !== undefined ? { sharedResources } : {}),
    };
    const sliceId = stringFlag(flags, "slice");
    const missionId = stringFlag(flags, "mission");
    if (flags.has("mission") && !missionId) {
      throw new Error("--mission requires MISSION_ID");
    }
    const author = stringFlag(flags, "author") ?? actorIdFlag(flags);
    const run = await request<RunView>("POST", "/api/runs", {
      projectId: project,
      task,
      ticketRef,
      prompt: effectivePrompt,
      priority: numberFlag(flags, "priority", 50),
      requirements,
      modelTier: stringFlag(flags, "model-tier"),
      author,
      actor: { id: author, surface: "cli" },
      ...(sliceId ? { sliceId } : {}),
      ...(missionId ? { missionId } : {}),
    });
    printRun(run);
    return 0;
  }

  if (command === "run" && action === "usage") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run usage requires RUN_ID");
    const envelope = await request<UsageEnvelopeView>(
      "GET",
      `/api/runs/${runId}/usage`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.log(`run:        ${runId}`);
      console.log(formatUsageSummary(envelope.summary));
      console.log(`Tentativas (${envelope.records.length}):`);
      if (!envelope.records.length) console.log("- nenhuma");
      for (const record of envelope.records) {
        console.log(formatAttemptUsageLine(record));
      }
    }
    return 0;
  }

  if (command === "run" && action === "selection") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run selection requires RUN_ID");
    const response = await request<{
      runId: string;
      selection?: RunSelection | null;
      decision?: SelectionDecision | null;
      explanation?: string[];
    }>("GET", `/api/runs/${runId}/selection`);
    if (flags.has("json")) {
      console.log(JSON.stringify(response, null, 2));
    } else {
      const lines =
        response.explanation && response.explanation.length > 0
          ? response.explanation
          : formatSelectionDecisionLines(response.decision ?? null);
      console.log(lines.join("\n"));
    }
    return 0;
  }

  if (command === "run" && action === "show") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run show requires RUN_ID");
    const detail = await request<{
      run: RunView;
      failure?: RunFailureClassification | null;
      fallback?: FallbackClassification | null;
      classification?: TicketClassification | null;
      selectionDecision?: SelectionDecision | null;
      artifacts: Array<Record<string, unknown>>;
      events: Array<Record<string, unknown>>;
      offers?: RunnerOffer[];
      capacityReservations?: CapacityReservation[];
      holder?: RunHolder;
      reassignments?: RunReassignment[];
      context?: RunContextSummary;
      reconciliation?: RunReconciliationView | null;
      slice?: SliceView | null;
      mission?: MissionView | null;
      decomposition?: DecompositionView | null;
      publication?: StatusPublicationView | null;
      review?: StatusReviewView | null;
      rework?: StatusReworkView | null;
      lineage?: StatusLineageView | null;
      validation?: StatusValidationView | null;
      proofs?: ProofView[];
      acceptance?: ProofReadinessView;
      integration?: ProofReadinessView;
      decisionObservation?: DecisionObservationRecord | null;
      budgets?: BudgetView[];
      budgetReservations?: BudgetReservationView[];
      usage?: AttemptUsageRecordView[];
      usageSummary?: AttemptUsageSummary;
      quotaReservations?: QuotaReservationView[];
      ratchet?: RatchetSelectionView | null;
      integrationRecord?: StatusIntegrationRecordView | null;
      environmentPublicationRecord?: StatusEnvironmentPublicationView | null;
      selfMaintenance?: StatusSelfMaintenanceView;
      visualEvidence?: StatusVisualEvidenceView[];
      visualReview?: StatusVisualReviewView | null;
      visualCaptureContract?: StatusVisualCaptureContractView | null;
      visualCaptureCoverage?: StatusVisualCaptureCoverageView | null;
    }>("GET", `/api/runs/${runId}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(detail, null, 2));
    } else {
      printRun({
        ...detail.run,
        mission: detail.mission ?? detail.run.mission ?? null,
        classification:
          detail.run.classification ?? detail.classification ?? null,
        selection: detail.run.selection
          ? {
              ...detail.run.selection,
              decision:
                detail.run.selection.decision ??
                detail.selectionDecision ??
                null,
            }
          : detail.selectionDecision
            ? { selectedRunnerId: detail.run.assignedRunner, decision: detail.selectionDecision }
            : detail.run.selection,
        failure:
          detail.failure ??
          detail.run.failure ??
          failureClassificationFromResult(detail.run.result),
      });
      if (detail.ratchet) {
        console.log(`ratchet:    ${formatRatchetSelectionLine(detail.ratchet)}`);
      }
      if (detail.decisionObservation) {
        console.log(
          formatDecisionObservationLines(detail.decisionObservation).join("\n"),
        );
      }
      if (detail.acceptance)
      if (detail.acceptance) {
        console.log(formatAcceptanceState(detail.acceptance));
        console.log(
          formatProofReadiness("acceptance", detail.acceptance),
        );
      }
      if (detail.integration)
        console.log(
          formatProofReadiness("integration", detail.integration),
        );
      if (detail.integrationRecord) {
        console.log("\nIntegração:");
        console.log(
          `- ${formatIntegrationRecordLine(detail.integrationRecord)}`,
        );
      }
      if (detail.environmentPublicationRecord) {
        console.log("\nPublicação:");
        console.log(
          `- ${formatEnvironmentPublicationLine(detail.environmentPublicationRecord)}`,
        );
      }
      if (detail.selfMaintenance) {
        console.log(formatSelfMaintenanceStatus(detail.selfMaintenance));
      }
      if (detail.validation) {
        console.log("\nValidação:");
        console.log(`- ${formatValidationStatusLine(detail.validation)}`);
      }
      if (detail.review) {
        console.log("\nRevisão:");
        console.log(`- ${formatReviewStatusLine(detail.review)}`);
        for (const finding of detail.review.findings ?? []) {
          console.log(
            `  achado ${finding.severity ?? "—"} ${finding.file ?? "—"}:${finding.line ?? "—"} — ${finding.description ?? "—"} (evidência: ${finding.evidence ?? "—"})`,
          );
        }
      }
      if (detail.rework) {
        console.log("\nRework:");
        console.log(`- ${formatReworkStatusLine(detail.rework)}`);
        for (const finding of detail.rework.findings ?? []) {
          console.log(
            `  achado ${displayField(finding.severity)} ${displayField(finding.file)}:${displayField(finding.line)} — ${displayField(finding.description)} (evidência: ${displayField(finding.evidence)})`,
          );
        }
      }
      const lineageLines = formatReworkLineageLines(detail.lineage);
      if (lineageLines.length) {
        console.log("");
        for (const line of lineageLines) console.log(line);
      }
      if (detail.proofs) {
        console.log(`\nProvas (${detail.proofs.length}):`);
        if (detail.proofs.length === 0) console.log("- nenhuma");
        for (const proof of detail.proofs)
          console.log(`- ${formatProofStatusLine(proof)}`);
      }
      if (detail.context) {
        console.log(
          `context:    ${detail.context.available ? "available" : (detail.context.reason ?? "unavailable")}` +
            (detail.context.version !== undefined
              ? ` v${detail.context.version}`
              : "") +
            (detail.context.checksum ? ` ${detail.context.checksum}` : "") +
            (detail.context.finalized ? " finalized" : ""),
        );
      }
      if (detail.budgets?.length) {
        console.log(`\nOrçamentos (${detail.budgets.length}):`);
        for (const budget of detail.budgets) {
          console.log(`- ${formatBudgetLine(budget)}`);
        }
      }
      if (detail.budgetReservations?.length) {
        console.log(
          `\nConsumo de orçamento (${detail.budgetReservations.length}):`,
        );
        for (const reservation of detail.budgetReservations) {
          const reconciled =
            reservation.actualCostUsd !== null &&
            reservation.actualCostUsd !== undefined
              ? ` · real ${formatUsageUsd(reservation.actualCostUsd)} · conciliado ${formatUsageUsd(reservation.settledUsd ?? reservation.actualCostUsd)}${reservation.reconciliationStatus ? ` (${reservation.reconciliationStatus})` : ""}`
              : "";
          const estimate = formatSelectionEstimateSummary(
            reservation.estimate,
          );
          console.log(
            `- tentativa ${reservation.attempt} · ${reservation.spec} · $${reservation.amountUsd}${estimate ? ` · ${estimate}` : ""}${reconciled} · criado=${reservation.createdAt}`,
          );
          for (const line of formatSelectionEstimateHistoryLines(
            reservation.estimate,
          )) {
            console.log(line);
          }
        }
      }
      if (detail.usage?.length) {
        console.log(
          `\nUso e custo (${detail.usage.length} tentativa(s)):`,
        );
        for (const record of detail.usage) {
          console.log(formatAttemptUsageLine(record));
        }
        if (detail.usageSummary) {
          console.log(formatUsageSummary(detail.usageSummary));
        }
      }
      if (detail.quotaReservations?.length) {
        console.log(
          `\nConsumo de cotas (${detail.quotaReservations.length}):`,
        );
        for (const reservation of detail.quotaReservations) {
          console.log(
            `- tentativa ${reservation.attempt} · ${reservation.spec} · ${reservation.units} unidade(s) · criado=${reservation.createdAt}`,
          );
        }
      }
      if (detail.holder) {
        console.log(
          `\nDetentor: runner=${detail.holder.runnerId ?? "—"} · token=${detail.holder.fencingToken} · ativo=${detail.holder.active ? "sim" : "não"} · oferta=${detail.holder.offerId ?? "—"} (${detail.holder.offerState ?? "—"}) · reserva=${detail.holder.capacityReservationId ?? "—"} (${detail.holder.capacityReservationState ?? "—"}) · expira=${detail.holder.expiresAt ?? "—"}`,
        );
      }
      const reassignments = detail.reassignments ?? detail.run.reassignments ?? [];
      if (reassignments.length) {
        console.log(`\nReatribuições (${reassignments.length}):`);
        for (const entry of reassignments) {
          console.log(
            `- ${entry.at}  ${entry.fromRunnerId ?? "—"} → ${entry.toRunnerId}  token=${entry.fromFencingToken}→${entry.toFencingToken}  motivo=${entry.reason}  contexto=${entry.contextChecksum.slice(0, 12)}${entry.trigger ? `  trigger=${entry.trigger}` : ""}`,
          );
        }
      }
      if (detail.reconciliation) {
        const reconciliation = detail.reconciliation;
        console.log(
          `\nReconciliação: estado=${reconciliation.state} · runner=${reconciliation.runnerId ?? "—"} · presente=${reconciliation.runnerPresent ? "sim" : "não"} · motivos=${reconciliation.reasons.join(",") || "—"} · manifestos=${reconciliation.manifestReports.length}`,
        );
        for (const report of reconciliation.manifestReports) {
          console.log(
            `- runner=${report.runnerId} fase=${report.phase} synced=${report.synced ? "sim" : "não"} runtime=${report.runtimeAvailable ? "sim" : "não"} worktree=${report.worktreePresent ? "sim" : "não"} resultado=${report.outcomeStatus ?? "—"}`,
          );
        }
      }
      console.log(
        `\nReservas de capacidade (${detail.capacityReservations?.length ?? 0}):`,
      );
      for (const reservation of detail.capacityReservations ?? []) {
        console.log(
          `- ${reservation.id}  ${reservation.state}  token=${reservation.fencingToken}  runner=${reservation.runnerId}  disk=${reservation.diskMb}MiB  mem=${reservation.memoryMb}MiB  cpu=${reservation.cpuCores}  v${reservation.version}  expires=${reservation.expiresAt}${reservation.expiredAt ? `  expired=${reservation.expiredAt}` : ""}${reservation.releasedAt ? `  released=${reservation.releasedAt}` : ""}`,
        );
      }
      console.log(`\nOfertas (${detail.offers?.length ?? 0}):`);
      for (const offer of detail.offers ?? []) {
        console.log(
          `- ${offer.id}  ${offer.state}  token=${offer.fencingToken}  runner=${offer.runnerId}  offered=${offer.offeredAt}  expires=${offer.expiresAt}${offer.confirmedAt ? `  confirmed=${offer.confirmedAt}` : ""}${offer.expiredAt ? `  expired=${offer.expiredAt}` : ""}${offer.releasedAt ? `  released=${offer.releasedAt}` : ""}`,
        );
      }
      console.log(`\nArtefatos (${detail.artifacts.length}):`);
      for (const artifact of detail.artifacts) {
        console.log(
          `- ${artifact.kind}: ${artifact.path} (${String(artifact.checksum ?? "").slice(0, 12)})`,
        );
      }
      console.log("");
      const captureContractLines = formatVisualCaptureContractLines(
        detail.run.visualCaptureContract ?? detail.visualCaptureContract,
        detail.run.visualCaptureCoverage ?? detail.visualCaptureCoverage,
      );
      if (captureContractLines.length) {
        for (const line of captureContractLines) console.log(line);
        console.log("");
      }
      for (const line of formatVisualEvidenceLines(
        detail.visualEvidence ?? [],
      ))
        console.log(line);
      if (detail.run.visualReview ?? detail.visualReview) {
        console.log("");
        for (const line of formatVisualReviewLines(
          detail.run.visualReview ?? detail.visualReview,
        ))
          console.log(line);
      }
      if (detail.publication) {
        console.log(
          `publicação: ${formatPublicationSummary(detail.publication)}`,
        );
      }
      if (detail.slice) {
        console.log("\nRecorte de origem:");
        printSlice(detail.slice);
      }
      if (detail.decomposition) {
        console.log("\nDecomposição:");
        printDecomposition(detail.decomposition);
      }
      console.log(`\nEventos (${detail.events.length}):`);
      for (const event of detail.events.slice(0, 20)) {
        console.log(
          `- ${event.createdAt}  ${event.type}  ${JSON.stringify(event.data)}`,
        );
      }
    }
    return 0;
  }

  if (command === "run" && action === "lineage") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run lineage requires RUN_ID");
    const lineage = await request<StatusLineageView>(
      "GET",
      `/api/runs/${runId}/lineage`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(lineage, null, 2));
    } else {
      console.log(formatLineageSummary(lineage));
      for (const line of formatReworkLineageLines(lineage)) {
        console.log(line);
      }
    }
    return 0;
  }

  if (command === "run" && action === "context") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run context requires RUN_ID");
    const envelope = await request<RunContextEnvelope>(
      "GET",
      `/api/runs/${runId}/context`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.log(`run:        ${envelope.runId}`);
      console.log(`available:  ${envelope.available}`);
      if (envelope.version !== undefined)
        console.log(`version:    ${envelope.version}`);
      if (envelope.checksum)
        console.log(`checksum:   ${envelope.checksum}`);
      if (envelope.finalized !== undefined)
        console.log(`finalized:  ${envelope.finalized}`);
      if (envelope.executionChecksum)
        console.log(`execution:  ${envelope.executionChecksum}`);
      if (envelope.reason) console.log(`reason:     ${envelope.reason}`);
      if (envelope.available && envelope.context !== undefined) {
        console.log(
          `\nContexto:\n${JSON.stringify(envelope.context, null, 2)}`,
        );
      }
    }
    return envelope.available ? 0 : 2;
  }

  if (command === "run" && action === "wait") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run wait requires RUN_ID");
    return waitForRun(runId, numberFlag(flags, "timeout-seconds", 900));
  }

  if (command === "run" && action === "retry") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run retry requires RUN_ID");
    const missionId = stringFlag(flags, "mission");
    if (flags.has("mission") && !missionId) {
      throw new Error("--mission requires MISSION_ID");
    }
    const clearMission = flags.has("clear-mission");
    if (clearMission && missionId) {
      throw new Error("--clear-mission cannot be combined with --mission");
    }
    const reason = stringFlag(flags, "reason");
    const author = actorIdFlag(flags);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind: "retry-blocked-run",
        input: {
          runId,
          ...(clearMission
            ? { missionId: null }
            : missionId
              ? { missionId }
              : {}),
          ...(reason !== undefined ? { reason } : {}),
        },
        actor: { id: author, surface: "cli" },
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.run) {
      printRun(result.run);
    } else {
      printOperationExecution(result);
    }
    return 0;
  }

  if (command === "run" && action === "respond") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run respond requires RUN_ID");
    const reason = stringFlag(flags, "reason")?.trim();
    if (!reason) {
      throw new Error("run respond requires --reason");
    }
    const content = jsonObjectFlag(flags, "content", "content-file");
    if (!content) {
      throw new Error(
        "run respond requires structured --content JSON or --content-file",
      );
    }
    const author = actorIdFlag(flags);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind: "respond-to-blocked",
        input: { runId, reason, content, author },
        actor: { id: author, surface: "cli" },
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (result.run) {
      printRun(result.run);
    } else {
      printOperationExecution(result);
    }
    return 0;
  }

  return null;
}
