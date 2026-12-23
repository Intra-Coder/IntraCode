import {
  formatRatchetConfigLine,
  formatRatchetDebtItemLine,
  formatRatchetSelectionLine,
  formatRetroProposalDetail,
  formatRetroProposalLines,
  RATCHET_DEBT_ITEM_STATUSES,
  type RatchetConfigView,
  type RatchetDebtItemStatus,
  type RatchetDebtItemView,
  type RetroProposalView,
  type RetroTriggerConfig,
} from "@software-factory/core";
import { request } from "../client";
import {
  actorIdFlag,
  type CommandCall,
  jsonObjectFlag,
  optionalNumberFlag,
  retroTriggerFromFlags,
  stringFlag,
} from "../flags";
import {
  formatRetroTriggerCli,
  printOperationExecution,
  printRatchetOverview,
  printRunLine,
} from "../print";
import type {
  OperationExecutionView,
  RatchetOverviewView,
  RatchetSelectionView,
  RunView,
} from "../views";

export async function handleMaintenanceCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (command === "ratchet" && action === "configure") {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("ratchet configure requires --project");
    const intervalSeconds = optionalNumberFlag(flags, "interval-seconds");
    const maxFiles = optionalNumberFlag(flags, "max-files");
    const maxChangedLines = optionalNumberFlag(flags, "max-changed-lines");
    const enable = flags.has("enable");
    const disable = flags.has("disable");
    if (enable && disable) {
      throw new Error("ratchet configure accepts only one of --enable or --disable");
    }
    if (
      intervalSeconds === undefined &&
      maxFiles === undefined &&
      maxChangedLines === undefined &&
      !enable &&
      !disable
    ) {
      throw new Error(
        "ratchet configure requires --enable/--disable or a limit flag",
      );
    }
    const config = await request<RatchetConfigView>(
      "POST",
      "/api/maintenance/ratchet/config",
      {
        projectId,
        ...(enable ? { enabled: true } : disable ? { enabled: false } : {}),
        ...(intervalSeconds !== undefined ? { intervalSeconds } : {}),
        ...(maxFiles !== undefined ? { maxFiles } : {}),
        ...(maxChangedLines !== undefined ? { maxChangedLines } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(config, null, 2));
    } else {
      console.log(formatRatchetConfigLine(config));
    }
    return 0;
  }

  if (
    command === "ratchet" &&
    action === "debt" &&
    explicitId === "add"
  ) {
    const projectId = stringFlag(flags, "project");
    const key = stringFlag(flags, "key");
    const title = stringFlag(flags, "title");
    const description = stringFlag(flags, "description");
    const area = stringFlag(flags, "area");
    const evidenceRaw = stringFlag(flags, "evidence");
    if (
      !projectId ||
      !key ||
      !title ||
      !description ||
      !area ||
      !evidenceRaw
    ) {
      throw new Error(
        "ratchet debt add requires --project, --key, --title, --description, --area and --evidence",
      );
    }
    const evidence = evidenceRaw
      .split(",")
      .map((entry) => entry.trim())
      .filter(Boolean);
    const pathsRaw = stringFlag(flags, "paths");
    const paths = pathsRaw
      ? pathsRaw
          .split(",")
          .map((entry) => entry.trim())
          .filter(Boolean)
      : undefined;
    const priority = optionalNumberFlag(flags, "priority");
    const maxFiles = optionalNumberFlag(flags, "max-files");
    const maxChangedLines = optionalNumberFlag(flags, "max-changed-lines");
    const item = await request<RatchetDebtItemView>(
      "POST",
      "/api/maintenance/ratchet/debt-items",
      {
        projectId,
        key,
        title,
        description,
        area,
        evidence,
        ...(paths !== undefined ? { paths } : {}),
        ...(priority !== undefined ? { priority } : {}),
        ...(maxFiles !== undefined ? { maxFiles } : {}),
        ...(maxChangedLines !== undefined ? { maxChangedLines } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(item, null, 2));
    } else {
      console.log(formatRatchetDebtItemLine(item));
    }
    return 0;
  }

  if (
    command === "ratchet" &&
    (action === "debt-items" ||
      (action === "debt" &&
        (!explicitId || explicitId === "list" || explicitId === "items")))
  ) {
    const projectId = stringFlag(flags, "project");
    const status = stringFlag(flags, "status");
    if (
      status &&
      !(RATCHET_DEBT_ITEM_STATUSES as readonly string[]).includes(status)
    ) {
      throw new Error(
        `--status must be one of: ${RATCHET_DEBT_ITEM_STATUSES.join(", ")}`,
      );
    }
    const params = new URLSearchParams();
    if (projectId) params.set("projectId", projectId);
    if (status) params.set("status", status as RatchetDebtItemStatus);
    const query = params.toString();
    const items = await request<RatchetDebtItemView[]>(
      "GET",
      `/api/maintenance/ratchet/debt-items${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(items, null, 2));
    } else if (!items.length) {
      console.log("Nenhum item de dívida Ratchet.");
    } else {
      for (const item of items) {
        console.log(formatRatchetDebtItemLine(item));
      }
    }
    return 0;
  }

  if (command === "ratchet" && action === "trigger") {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("ratchet trigger requires --project");
    const source = stringFlag(flags, "source") ?? "policy";
    if (source !== "policy" && source !== "clock") {
      throw new Error("--source must be policy or clock");
    }
    const now = stringFlag(flags, "now");
    if (now && !Number.isFinite(Date.parse(now))) {
      throw new Error("--now must be a valid timestamp");
    }
    const result = await request<{
      status: string;
      reason: string | null;
      selection: RatchetSelectionView | null;
      run: RunView | null;
      decision: unknown;
      artifact: unknown;
    }>("POST", "/api/maintenance/ratchet/trigger", {
      projectId,
      source,
      ...(now !== undefined ? { now } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Ratchet trigger: ${result.status}${result.reason ? ` (${result.reason})` : ""}`,
      );
      if (result.selection) {
        console.log(formatRatchetSelectionLine(result.selection));
      }
      if (result.run) printRunLine(result.run);
    }
    return 0;
  }

  if (command === "ratchet" && action === "tick") {
    const projectId = stringFlag(flags, "project");
    const now = stringFlag(flags, "now");
    if (now && !Number.isFinite(Date.parse(now))) {
      throw new Error("--now must be a valid timestamp");
    }
    const result = await request<{
      evaluatedAt: string;
      outcomes: Array<{
        projectId: string;
        status: string;
        reason: string | null;
        selection: RatchetSelectionView | null;
        run: RunView | null;
      }>;
    }>("POST", "/api/maintenance/ratchet/tick", {
      ...(projectId !== undefined ? { projectId } : {}),
      ...(now !== undefined ? { now } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Ratchet tick — ${result.evaluatedAt}`);
      if (!result.outcomes.length) console.log("- nenhum projeto configurado");
      for (const outcome of result.outcomes) {
        console.log(
          `- projeto=${outcome.projectId} · ${outcome.status}${outcome.reason ? ` (${outcome.reason})` : ""}${outcome.run ? ` · run=${outcome.run.id}` : ""}`,
        );
        if (outcome.selection) {
          console.log(`  ${formatRatchetSelectionLine(outcome.selection)}`);
        }
      }
    }
    return 0;
  }

  if (
    command === "ratchet" &&
    (!action || action === "list" || action === "overview" || action === "status")
  ) {
    const projectId = stringFlag(flags, "project");
    const params = new URLSearchParams();
    if (projectId) params.set("projectId", projectId);
    const limit = optionalNumberFlag(flags, "limit");
    if (limit !== undefined) params.set("limit", String(limit));
    const query = params.toString();
    const ratchet = await request<RatchetOverviewView>(
      "GET",
      `/api/maintenance/ratchet${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(ratchet, null, 2));
    } else {
      printRatchetOverview(ratchet);
    }
    return 0;
  }

  if (
    command === "retro" &&
    (action === "configure" || action === "config")
  ) {
    const projectId = explicitId ?? stringFlag(flags, "project");
    if (!projectId) throw new Error("retro configure requires PROJECT_ID");
    const trigger = retroTriggerFromFlags(flags, true)!;
    const result = await request<{
      projectId: string;
      configured: boolean;
      trigger: RetroTriggerConfig | null;
    }>("POST", `/api/projects/${encodeURIComponent(projectId)}/retro-config`, {
      trigger,
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Retro configuração ${result.projectId}: ${formatRetroTriggerCli(result.trigger)}`,
      );
    }
    return 0;
  }

  if (
    command === "retro" &&
    (action === "trigger" || action === "run")
  ) {
    const projectId = explicitId ?? stringFlag(flags, "project");
    if (!projectId) throw new Error("retro trigger requires PROJECT_ID");
    const trigger = retroTriggerFromFlags(flags, false);
    const requestedBy = stringFlag(flags, "requested-by");
    const proposal = await request<RetroProposalView>(
      "POST",
      `/api/projects/${encodeURIComponent(projectId)}/retro`,
      {
        ...(trigger ? { trigger } : {}),
        ...(requestedBy ? { requestedBy } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(proposal, null, 2));
    } else {
      console.log(formatRetroProposalDetail(proposal).join("\n"));
    }
    return 0;
  }

  if (
    (command === "retro" &&
      (!action || action === "proposals" || action === "list")) ||
    command === "retro-proposals"
  ) {
    const params = new URLSearchParams();
    const projectId = stringFlag(flags, "project");
    const status = stringFlag(flags, "status");
    const limit = stringFlag(flags, "limit");
    if (projectId) params.set("projectId", projectId);
    if (status) params.set("status", status);
    if (limit) params.set("limit", limit);
    const query = params.toString();
    const proposals = await request<RetroProposalView[]>(
      "GET",
      `/api/retro-proposals${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(proposals, null, 2));
    } else {
      const lines = formatRetroProposalLines(proposals);
      if (!lines.length) {
        console.log("Nenhuma proposta Retro.");
      } else {
        for (const line of lines) console.log(line);
      }
    }
    return 0;
  }

  if (
    command === "retro" &&
    (action === "accept" || action === "reject" || action === "archive")
  ) {
    const proposalId = explicitId ?? stringFlag(flags, "id");
    if (!proposalId) {
      throw new Error(`retro ${action} requires PROPOSAL_ID`);
    }
    const reason = stringFlag(flags, "reason")?.trim();
    if (!reason) {
      throw new Error(`retro ${action} requires --reason`);
    }
    const recommendation = jsonObjectFlag(flags, "recommendation");
    const author = actorIdFlag(flags);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind: "decide-retro-proposal",
        input: { proposalId, decision: action, reason },
        actor: { id: author, surface: "cli" },
        ...(recommendation ? { recommendation } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printOperationExecution(result);
    }
    return 0;
  }

  if (
    (command === "retro" && action === "show") ||
    (command === "retro-proposal" && action === "show")
  ) {
    const proposalId = explicitId ?? stringFlag(flags, "id");
    if (!proposalId) throw new Error("retro show requires PROPOSAL_ID");
    const proposal = await request<RetroProposalView>(
      "GET",
      `/api/retro-proposals/${encodeURIComponent(proposalId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(proposal, null, 2));
    } else {
      console.log(formatRetroProposalDetail(proposal).join("\n"));
    }
    return 0;
  }

  return null;
}
