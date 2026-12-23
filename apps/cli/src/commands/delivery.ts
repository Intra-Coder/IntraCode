import { request } from "../client";
import { type CommandCall, jsonObjectFlag, stringFlag } from "../flags";
import {
  formatAcceptanceState,
  formatEnvironmentPublicationLine,
  formatIntegrationRecordLine,
  formatProofReadiness,
  formatProofStatusLine,
  formatPublicationSummary,
  formatReviewStatusLine,
  formatReworkLineageLines,
  formatReworkStatusLine,
  formatSelfMaintenanceStatus,
  formatValidationStatusLine,
  formatVisualEvidenceLines,
  formatVisualReviewLines,
  type StatusEnvironmentPublicationView,
  type StatusLineageView,
  type StatusReviewView,
  type StatusReworkView,
  type StatusSelfMaintenanceView,
  type StatusValidationView,
  type StatusVisualEvidenceView,
  type StatusVisualReviewView,
} from "../format-status";
import type { ProofEnvelopeView } from "../views";

export async function handleDeliveryCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (command === "run" && action === "visual-review") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run visual-review requires RUN_ID");
    const visualReview = await request<StatusVisualReviewView>(
      "GET",
      `/api/runs/${runId}/visual-review`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(visualReview, null, 2));
    } else {
      for (const line of formatVisualReviewLines(visualReview)) console.log(line);
    }
    return 0;
  }

  if (command === "run" && action === "visual-evidence") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run visual-evidence requires RUN_ID");
    const list = await request<StatusVisualEvidenceView[]>(
      "GET",
      `/api/runs/${runId}/visual-evidence`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(list, null, 2));
    } else {
      for (const line of formatVisualEvidenceLines(list)) console.log(line);
    }
    return 0;
  }

  if (command === "run" && action === "review") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run review requires RUN_ID");
    let review: StatusReviewView;
    try {
      review = await request<StatusReviewView>(
        "GET",
        `/api/runs/${runId}/review`,
      );
    } catch (error) {
      throw new Error(
        `run review unavailable: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (flags.has("json")) {
      console.log(JSON.stringify(review, null, 2));
    } else {
      console.log(formatReviewStatusLine(review));
      for (const finding of review.findings ?? []) {
        console.log(
          `- ${finding.severity ?? "—"} ${finding.file ?? "—"}:${finding.line ?? "—"} — ${finding.description ?? "—"} (evidência: ${finding.evidence ?? "—"})`,
        );
      }
      const linkedVisual = (review as Record<string, unknown>).visualReview as
        | StatusVisualReviewView
        | null
        | undefined;
      if (linkedVisual) {
        console.log("");
        for (const line of formatVisualReviewLines(linkedVisual))
          console.log(line);
      }
    }
    return 0;
  }

  if (command === "run" && action === "validation") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run validation requires RUN_ID");
    const validation = await request<StatusValidationView>(
      "GET",
      `/api/runs/${runId}/validation`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(validation, null, 2));
    } else {
      console.log(formatValidationStatusLine(validation));
    }
    return 0;
  }

  if (command === "run" && action === "rework") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run rework requires RUN_ID");
    const rework = await request<
      StatusReworkView & { lineage?: StatusLineageView | null }
    >("GET", `/api/runs/${runId}/rework`);
    if (flags.has("json")) {
      console.log(JSON.stringify(rework, null, 2));
    } else {
      console.log(formatReworkStatusLine(rework));
      if (rework.publication)
        console.log(`publicação: ${formatPublicationSummary(rework.publication)}`);
      for (const line of formatReworkLineageLines(rework.lineage)) {
        console.log(line);
      }
    }
    return 0;
  }

  if (command === "run" && action === "proofs") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run proofs requires RUN_ID");
    const envelope = await request<ProofEnvelopeView>(
      "GET",
      `/api/runs/${runId}/proofs`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(envelope, null, 2));
    } else {
      console.log(`run:        ${envelope.runId}`);
      console.log(
        `base:       ${envelope.base ? `${envelope.base.ref}@${envelope.base.commit}` : "—"}`,
      );
      console.log(formatAcceptanceState(envelope.acceptance));
      console.log(formatProofReadiness("acceptance", envelope.acceptance));
      console.log(formatProofReadiness("integration", envelope.integration));
      if (envelope.integrationRecord)
        console.log(formatIntegrationRecordLine(envelope.integrationRecord));
      if (envelope.environmentPublicationRecord)
        console.log(
          formatEnvironmentPublicationLine(
            envelope.environmentPublicationRecord,
          ),
        );
      console.log(formatValidationStatusLine(envelope.validation));
      console.log(`Provas (${envelope.proofs.length}):`);
      if (envelope.proofs.length === 0) console.log("- nenhuma");
      for (const proof of envelope.proofs)
        console.log(`- ${formatProofStatusLine(proof)}`);
    }
    return 0;
  }

  if (command === "run" && action === "publish") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run publish requires RUN_ID");
    const environment = stringFlag(flags, "environment")?.trim();
    if (!environment) {
      throw new Error("run publish requires --environment");
    }
    const author = stringFlag(flags, "author") ?? "human";
    const reason = stringFlag(flags, "reason");
    const recommendation = jsonObjectFlag(flags, "recommendation");
    const confirmation = flags.has("confirm")
      ? { confirmed: true, by: author }
      : undefined;
    const result = await request<
      ProofEnvelopeView & {
        accepted: boolean;
        published?: boolean;
        environment?: string;
        publicationId?: string;
        evaluatedCommit?: string;
        state?: string | null;
        stateLabel?: string | null;
        deduplicated?: boolean;
        operationKind?: string;
        environmentPublicationRecord?: StatusEnvironmentPublicationView | null;
      }
    >("POST", `/api/runs/${runId}/environment-publication`, {
      actor: { id: author, surface: "cli" },
      environment,
      ...(reason ? { reason } : {}),
      ...(confirmation ? { confirmation } : {}),
      ...(recommendation ? { recommendation } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      const stateLabel =
        result.stateLabel ??
        result.acceptance?.stateLabel ??
        "Entrega publicada";
      const state =
        result.state ?? result.acceptance?.state ?? "delivery-published";
      const record = result.environmentPublicationRecord;
      const parts = [
        `Publicação autorizada: run ${runId} · ${stateLabel} (${state})`,
        `ambiente ${record?.environment ?? result.environment ?? environment}`,
      ];
      const commit = record?.evaluatedCommit ?? result.evaluatedCommit;
      if (typeof commit === "string" && commit)
        parts.push(`commit ${commit.slice(0, 12)}`);
      if (result.deduplicated) parts.push("deduplicada");
      console.log(parts.join(" · "));
    }
    return result.accepted ? 0 : 2;
  }

  for (const [actionName, mode] of [
    ["accept", "acceptance"],
    ["integrate", "integration"],
    ["promote", "promotion"],
  ] as const) {
    if (command !== "run" || action !== actionName) continue;
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error(`run ${actionName} requires RUN_ID`);
    const author = stringFlag(flags, "author") ?? "human";
    const reason = stringFlag(flags, "reason");
    const branch = stringFlag(flags, "branch");
    const confirmation = flags.has("confirm")
      ? { confirmed: true, by: author }
      : undefined;
    const requestBody =
      mode === "acceptance"
        ? {}
        : {
            actor: { id: author, surface: "cli" },
            ...(branch ? { branch } : {}),
            ...(reason
              ? { reason }
              : mode === "promotion"
                ? { reason: "promoção dev→main solicitada" }
                : {}),
            ...(confirmation ? { confirmation } : {}),
          };
    const result = await request<
      ProofEnvelopeView & {
        accepted: boolean;
        state?: string | null;
        stateLabel?: string | null;
        integrated?: boolean;
        integratedCommit?: string;
        branch?: string;
        deduplicated?: boolean;
        operationKind?: string;
      }
    >(
      "POST",
      `/api/runs/${runId}/${mode === "integration" ? "integration" : mode}`,
      requestBody,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else if (mode === "acceptance") {
      const stateLabel =
        result.stateLabel ?? result.acceptance?.stateLabel ?? "Entrega aceita";
      const state =
        result.state ?? result.acceptance?.state ?? "delivery-accepted";
      console.log(
        `Aceite concedido: run ${runId} · ${stateLabel} (${state}) · provas atuais`,
      );
      const acceptanceDecision =
        (result as {
          acceptance?: Parameters<typeof formatAcceptanceState>[0];
        }).acceptance ?? result;
      console.log(
        formatAcceptanceState(
          acceptanceDecision as Parameters<typeof formatAcceptanceState>[0],
        ),
      );
    } else {
      const stateLabel =
        result.stateLabel ?? result.acceptance?.stateLabel ?? "Entrega integrada";
      const state =
        result.state ?? result.acceptance?.state ?? "delivery-integrated";
      const record = result.integrationRecord;
      const parts = [
        `Integração autorizada: run ${runId} · ${stateLabel} (${state})`,
      ];
      const integratedBranch = record?.branch ?? result.branch;
      if (integratedBranch) parts.push(`branch ${integratedBranch}`);
      const integratedCommit =
        record?.integratedCommit ?? result.integratedCommit;
      if (integratedCommit)
        parts.push(`commit ${String(integratedCommit).slice(0, 12)}`);
      if (result.deduplicated) parts.push("deduplicada");
      console.log(parts.join(" · "));
    }
    return result.accepted ? 0 : 2;
  }

  if (command === "run" && action === "self-maintenance") {
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId) throw new Error("run self-maintenance requires RUN_ID");
    const state = await request<StatusSelfMaintenanceView>(
      "GET",
      `/api/runs/${runId}/self-maintenance`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      console.log(formatSelfMaintenanceStatus(state));
    }
    return 0;
  }

  for (const [actionName, decision] of [
    ["self-maintenance-approve", "approve"],
    ["self-maintenance-reject", "reject"],
  ] as const) {
    if (command !== "run" || action !== actionName) continue;
    const runId = explicitId ?? stringFlag(flags, "id");
    if (!runId)
      throw new Error(`run ${actionName} requires RUN_ID`);
    const author = stringFlag(flags, "author");
    if (!author?.trim())
      throw new Error(`run ${actionName} requires --author`);
    const reason = stringFlag(flags, "reason");
    if (!reason?.trim())
      throw new Error(`run ${actionName} requires --reason`);
    const evaluatedCommit = stringFlag(flags, "commit");
    const result = await request<{
      status: string;
      decision: string;
      choice: string;
      decisionId: string;
      evaluatedCommit: string;
      operation: Record<string, unknown>;
      selfMaintenance?: StatusSelfMaintenanceView;
    }>("POST", `/api/runs/${runId}/self-maintenance/approval`, {
      decision,
      actor: { id: author.trim(), surface: "cli" },
      reason,
      ...(evaluatedCommit ? { evaluatedCommit } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Decisão de automanutenção registrada: ${result.choice} · decisão ${result.decisionId} · operação ${String(result.operation?.id ?? "—").slice(0, 8)}${result.selfMaintenance ? ` · ${formatSelfMaintenanceStatus(result.selfMaintenance)}` : ""}`,
      );
    }
    return 0;
  }

  return null;
}
