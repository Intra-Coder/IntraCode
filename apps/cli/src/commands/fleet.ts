import os from "node:os";
import path from "node:path";
import {
  CAPACITY_RESERVATION_STATES,
  type CapacityReservation,
  type CapacityReservationStateFilter,
  DEFAULT_CAPACITY_POLICY,
  OFFER_STATE_FILTERS,
  type OfferStateFilter,
  RESERVATION_STATES,
  type ReservationStateFilter,
  type RunnerOffer,
  type SharedResourceReservation,
  TASK_KINDS,
} from "@software-factory/core";
import { request } from "../client";
import { type CommandCall, numberFlag, stringFlag } from "../flags";
import {
  formatRetentionItem,
  formatRetentionPolicy,
  formatRetentionSummary,
  type StatusRetentionItemView,
  type StatusRetentionSummaryView,
} from "../format-status";
import { formatBytesCli, printReconciliation, printRunner } from "../print";
import type { ReconciliationStateView, RunnerView } from "../views";

export async function handleFleetCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (command === "reconciliation") {
    const state = await request<ReconciliationStateView>(
      "GET",
      "/api/reconciliation",
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(state, null, 2));
    } else {
      printReconciliation(state);
    }
    return 0;
  }

  if (command === "retention") {
    const projectFilter = stringFlag(flags, "project") ?? (action && action !== "cleanup" ? stringFlag(flags, "id") : undefined) ?? (action === "cleanup" ? explicitId : undefined);
    if (action === "cleanup") {
      const result = await request<Record<string, any>>(
        "POST",
        "/api/retention/cleanup",
        projectFilter ? { projectId: projectFilter } : {},
      );
      if (flags.has("json")) {
        console.log(JSON.stringify(result, null, 2));
      } else {
        console.log(
          `Retenção: limpeza executada · avaliados ${result.evaluated ?? 0} · expirados ${result.expired ?? 0} · liberados ${formatBytesCli(result.freedBytes ?? 0)}`,
        );
        const cleaned = Array.isArray(result.cleaned) ? result.cleaned : [];
        console.log(`Limpos (${cleaned.length}):`);
        for (const record of cleaned) {
          const item = {
            id: record.itemId ?? record.id ?? "",
            kind: record.itemKind ?? record.kind ?? "artifact",
            projectId: record.projectId ?? null,
            runId: record.runId ?? null,
            runnerId: record.runnerId ?? null,
            status: "cleaned",
            freedBytes: record.freedBytes ?? 0,
            reason: record.reason,
          } as StatusRetentionItemView;
          console.log(`- ${formatRetentionItem(item)}`);
        }
        for (const [label, key] of [
          ["Adiados", "deferred"],
          ["Protegidos", "protected"],
        ] as const) {
          const entries = Array.isArray(result[key]) ? result[key] : [];
          if (entries.length === 0) continue;
          console.log(`${label} (${entries.length}):`);
          for (const entry of entries) {
            console.log(
              `- ${entry.kind} ${String(entry.id).slice(0, 8)} run=${String(entry.runId ?? "—").slice(0, 8)} motivo=${entry.reason ?? ""}`,
            );
          }
        }
      }
      return 0;
    }
    const params = new URLSearchParams();
    if (projectFilter) params.set("projectId", projectFilter);
    const query = params.toString();
    const view = await request<{
      generatedAt: string;
      projects: Array<{
        projectId: string;
        name: string;
        policy: { ttlSeconds: Record<string, number> };
        items: StatusRetentionItemView[];
        summary: StatusRetentionSummaryView;
      }>;
      items: StatusRetentionItemView[];
      cleanups: Array<Record<string, any>>;
      summary: StatusRetentionSummaryView;
    }>("GET", `/api/retention${query ? `?${query}` : ""}`);
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      console.log(formatRetentionSummary(view.summary));
      for (const project of view.projects ?? []) {
        console.log(`\nProjeto ${project.projectId} (${project.name})`);
        console.log(formatRetentionPolicy(project.policy));
        console.log(formatRetentionSummary(project.summary));
        for (const item of project.items ?? [])
          console.log(`- ${formatRetentionItem(item)}`);
      }
      const ungrouped = (view.items ?? []).filter((item) => !item.projectId);
      if (ungrouped.length) {
        console.log("\nItens sem projeto (preservados):");
        for (const item of ungrouped)
          console.log(`- ${formatRetentionItem(item)}`);
      }
      const cleanups = view.cleanups ?? [];
      console.log(`\nLimpezas por retenção (${cleanups.length}):`);
      if (cleanups.length === 0) console.log("- nenhuma");
      for (const record of cleanups) {
        const item = {
          id: record.itemId ?? "",
          kind: record.itemKind ?? "artifact",
          projectId: record.projectId ?? null,
          runId: record.runId ?? null,
          runnerId: record.runnerId ?? null,
          status: "cleaned",
          freedBytes: record.freedBytes ?? 0,
          reason: record.reason,
        } as StatusRetentionItemView;
        console.log(`- ${record.cleanedAt ?? "—"} · ${formatRetentionItem(item)}`);
      }
    }
    return 0;
  }

  if (command === "runners" || (command === "runner" && action === "list")) {
    const runners = await request<RunnerView[]>("GET", "/api/runners");
    if (flags.has("json")) {
      console.log(JSON.stringify(runners, null, 2));
    } else {
      for (const runner of runners) printRunner(runner);
    }
    return 0;
  }

  if (command === "runner" && action === "verify-recovery") {
    const runnerId = explicitId ?? stringFlag(flags, "id");
    if (!runnerId) throw new Error("runner verify-recovery requires RUNNER_ID");
    const runner = await request<RunnerView>(
      "POST",
      `/api/runners/${encodeURIComponent(runnerId)}/recovery/verify`,
      {
        ...(stringFlag(flags, "verified-by") !== undefined
          ? { verifiedBy: stringFlag(flags, "verified-by") }
          : {}),
        ...(stringFlag(flags, "note") !== undefined
          ? { note: stringFlag(flags, "note") }
          : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(runner, null, 2));
    } else {
      printRunner(runner);
    }
    return 0;
  }

  if (command === "runner" && action === "reset-stage") {
    const runnerId = explicitId ?? stringFlag(flags, "id");
    if (!runnerId) throw new Error("runner reset-stage requires RUNNER_ID");
    const runner = await request<RunnerView>(
      "POST",
      `/api/runners/${encodeURIComponent(runnerId)}/recovery/reset`,
      {
        ...(stringFlag(flags, "reset-by") !== undefined
          ? { resetBy: stringFlag(flags, "reset-by") }
          : {}),
        ...(stringFlag(flags, "note") !== undefined
          ? { note: stringFlag(flags, "note") }
          : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(runner, null, 2));
    } else {
      printRunner(runner);
    }
    return 0;
  }

  if (command === "runner" && action === "register") {
    const id = stringFlag(flags, "id");
    const name = stringFlag(flags, "name");
    const kind = stringFlag(flags, "kind");
    const profile = stringFlag(flags, "profile");
    if (!id || !name || !kind || !profile) {
      throw new Error(
        "runner register requires --id, --name, --kind and --profile",
      );
    }
    const tasks = (
      stringFlag(flags, "tasks") ?? TASK_KINDS.join(",")
    )
      .split(",")
      .map((task) => task.trim())
      .filter(Boolean);
    const unmeasured = (stringFlag(flags, "unmeasured") ?? "")
      .split(",")
      .map((signal) => signal.trim())
      .filter(Boolean);
    const runner = await request<RunnerView>("POST", "/api/runners", {
      id,
      name,
      kind,
      profile,
      host: stringFlag(flags, "host") ?? os.hostname(),
      workspaceRoot:
        stringFlag(flags, "workspace-root") ??
        path.join(os.homedir(), ".software-factory", "runtime"),
      capabilities: { tasks },
      measurementLimits: unmeasured,
      margins: {
        minFreeDiskMb: numberFlag(
          flags,
          "min-free-disk-mb",
          DEFAULT_CAPACITY_POLICY.minFreeDiskMb,
        ),
        minFreeMemoryMb: numberFlag(
          flags,
          "min-free-memory-mb",
          DEFAULT_CAPACITY_POLICY.minFreeMemoryMb,
        ),
        maxLoadPerCpu: numberFlag(
          flags,
          "max-load-per-cpu",
          DEFAULT_CAPACITY_POLICY.maxLoadPerCpu,
        ),
        maxConcurrentRuns: numberFlag(
          flags,
          "max-concurrent-runs",
          DEFAULT_CAPACITY_POLICY.maxConcurrentRuns,
        ),
        diskReserveMb: numberFlag(
          flags,
          "disk-reserve-mb",
          DEFAULT_CAPACITY_POLICY.diskReserveMb,
        ),
        memoryReserveMb: numberFlag(
          flags,
          "memory-reserve-mb",
          DEFAULT_CAPACITY_POLICY.memoryReserveMb,
        ),
      },
    });
    console.log(JSON.stringify(runner, null, 2));
    return 0;
  }

  if (command === "reservations" || command === "resources") {
    const state = stringFlag(flags, "state") ?? "all";
    if (!(RESERVATION_STATES as readonly string[]).includes(state))
      throw new Error(
        `--state must be one of: ${RESERVATION_STATES.join(", ")}`,
      );
    const params = new URLSearchParams({
      state: state as ReservationStateFilter,
    });
    const runId = stringFlag(flags, "run");
    if (runId) params.set("runId", runId);
    const list = await request<SharedResourceReservation[]>(
      "GET",
      `/api/reservations?${params.toString()}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(list, null, 2));
    } else if (!list.length) {
      console.log("Nenhuma reserva encontrada.");
    } else {
      for (const reservation of list) {
        console.log(
          `${reservation.resourceKey}  ${reservation.state.padEnd(8)}  v${reservation.version}  run=${reservation.runId}  runner=${reservation.runnerId}  acquired=${reservation.acquiredAt}  expires=${reservation.expiresAt}${reservation.releasedAt ? `  released=${reservation.releasedAt}` : ""}`,
        );
      }
    }
    return 0;
  }

  if (command === "capacity-reservations" || command === "capacity") {
    const state = stringFlag(flags, "state") ?? "all";
    if (!(CAPACITY_RESERVATION_STATES as readonly string[]).includes(state))
      throw new Error(
        `--state must be one of: ${CAPACITY_RESERVATION_STATES.join(", ")}`,
      );
    const params = new URLSearchParams({
      state: state as CapacityReservationStateFilter,
    });
    const runId = stringFlag(flags, "run");
    if (runId) params.set("runId", runId);
    const runnerId = stringFlag(flags, "runner");
    if (runnerId) params.set("runnerId", runnerId);
    const list = await request<CapacityReservation[]>(
      "GET",
      `/api/capacity-reservations?${params.toString()}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(list, null, 2));
    } else if (!list.length) {
      console.log("Nenhuma reserva de capacidade encontrada.");
    } else {
      for (const reservation of list) {
        console.log(
          `${reservation.id}  ${reservation.state.padEnd(8)}  token=${reservation.fencingToken}  run=${reservation.runId}  runner=${reservation.runnerId}  task=${reservation.task}  disk=${reservation.diskMb}MiB  mem=${reservation.memoryMb}MiB  cpu=${reservation.cpuCores}  v${reservation.version}  acquired=${reservation.acquiredAt}  expires=${reservation.expiresAt}${reservation.expiredAt ? `  expired=${reservation.expiredAt}` : ""}${reservation.releasedAt ? `  released=${reservation.releasedAt}` : ""}`,
        );
      }
    }
    return 0;
  }

  if (command === "offers") {
    const state = stringFlag(flags, "state") ?? "all";
    if (!(OFFER_STATE_FILTERS as readonly string[]).includes(state))
      throw new Error(
        `--state must be one of: ${OFFER_STATE_FILTERS.join(", ")}`,
      );
    const params = new URLSearchParams({ state: state as OfferStateFilter });
    const runId = stringFlag(flags, "run");
    if (runId) params.set("runId", runId);
    const runnerId = stringFlag(flags, "runner");
    if (runnerId) params.set("runnerId", runnerId);
    const list = await request<RunnerOffer[]>(
      "GET",
      `/api/offers?${params.toString()}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(list, null, 2));
    } else if (!list.length) {
      console.log("Nenhuma oferta encontrada.");
    } else {
      for (const offer of list) {
        console.log(
          `${offer.id}  ${offer.state.padEnd(9)}  token=${offer.fencingToken}  run=${offer.runId}  runner=${offer.runnerId}  task=${offer.task}  offered=${offer.offeredAt}  expires=${offer.expiresAt}${offer.confirmedAt ? `  confirmed=${offer.confirmedAt}` : ""}${offer.expiredAt ? `  expired=${offer.expiredAt}` : ""}${offer.releasedAt ? `  released=${offer.releasedAt}` : ""}`,
        );
      }
    }
    return 0;
  }

  return null;
}
