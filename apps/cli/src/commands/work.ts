import { readFileSync } from "node:fs";
import { TASK_KINDS, type TaskKind } from "@software-factory/core";
import { request } from "../client";
import {
  actorIdFlag,
  type CommandCall,
  jsonObjectFlag,
  numberFlag,
  optionalNumberFlag,
  stringFlag,
} from "../flags";
import {
  formatQueueRegimeLine,
  type StatusQueueRegimeView,
} from "../format-status";
import {
  formatWorkGraph,
  printDecomposition,
  printOperationExecution,
  printRun,
  printSlice,
  triggerIssueLabel,
} from "../print";
import { formatSpec, formatSpecLine, type SpecView } from "../spec-operations";
import type {
  CommandExecutionView,
  DecompositionView,
  OperationExecutionView,
  OperationView,
  SliceView,
  TriggerCreateView,
  TriggerView,
  WorkGraphView,
} from "../views";

export async function handleWorkCommands({ command, action, explicitId, positionals, flags }: CommandCall): Promise<number | null> {
  const implementationPauseKind =
    command === "implementations" && (action === "pause" || action === "resume")
      ? action === "pause"
        ? "pause-implementations"
        : "resume-implementations"
      : command === "pause-implementations" ||
          (command === "implementation" && action === "pause")
        ? "pause-implementations"
        : command === "resume-implementations" ||
            (command === "implementation" && action === "resume")
          ? "resume-implementations"
          : null;

  if (command === "graph") {
    const projectId = stringFlag(flags, "project");
    if (!projectId) throw new Error("graph requires --project");
    if (action === "block" || action === "complete") {
      const ref = explicitId;
      if (!ref) throw new Error(`graph ${action} requires REF`);
      const reason = stringFlag(flags, "reason")?.trim();
      if (!reason) throw new Error(`graph ${action} requires --reason`);
      const blocker = stringFlag(flags, "by");
      if (action === "block" && !blocker)
        throw new Error("graph block requires --by REF");
      const result = await request<OperationExecutionView>(
        "POST",
        "/api/operations",
        {
          projectId,
          actor: { id: actorIdFlag(flags), surface: "cli" },
          ...(action === "block"
            ? {
                kind: "set-work-dependency",
                input: {
                  blocked: ref,
                  blocker,
                  present: !flags.has("remove"),
                  reason,
                },
              }
            : {
                kind: "set-work-completion",
                input: { ref, done: !flags.has("undo"), reason },
              }),
        },
      );
      if (flags.has("json")) console.log(JSON.stringify(result, null, 2));
      else printOperationExecution(result);
      return 0;
    }
    const graph = await request<WorkGraphView>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/work-graph`,
    );
    if (flags.has("json")) console.log(JSON.stringify(graph, null, 2));
    else for (const line of formatWorkGraph(graph)) console.log(line);
    return 0;
  }

  if (command === "spec" && (action === "list" || action === "show")) {
    const project = stringFlag(flags, "project");
    if (action === "show" && !explicitId)
      throw new Error("spec show requires SPEC_ID");
    const found = await request<SpecView | SpecView[]>(
      "GET",
      action === "show"
        ? `/api/specs/${encodeURIComponent(explicitId!)}`
        : `/api/specs${project ? `?projectId=${encodeURIComponent(project)}` : ""}`,
    );
    if (flags.has("json")) console.log(JSON.stringify(found, null, 2));
    else if (Array.isArray(found))
      console.log(
        found.map(formatSpecLine).join("\n") || "Nenhuma Spec ainda.",
      );
    else console.log(formatSpec(found));
    return 0;
  }

  if (command === "slices" || (command === "slice" && action === "list")) {
    const params = new URLSearchParams();
    const project = stringFlag(flags, "project");
    const runId = stringFlag(flags, "run");
    if (project) params.set("projectId", project);
    if (runId) params.set("runId", runId);
    const query = params.toString();
    const slices = await request<SliceView[]>(
      "GET",
      `/api/slices${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(slices, null, 2));
    } else if (!slices.length) {
      console.log("Nenhum recorte ainda.");
    } else {
      for (const slice of slices) printSlice(slice);
    }
    return 0;
  }

  if (command === "decomposition") {
    if (action === "publish") {
      const runId = explicitId ?? stringFlag(flags, "id");
      if (!runId) throw new Error("decomposition publish requires RUN_ID");
      const view = await request<DecompositionView>(
        "POST",
        `/api/runs/${runId}/decomposition/publish`,
        {},
      );
      if (flags.has("json")) console.log(JSON.stringify(view, null, 2));
      else printDecomposition(view);
      return 0;
    }
    const runId = action === "show" ? explicitId : action;
    if (!runId) throw new Error("decomposition requires RUN_ID");
    const view = await request<DecompositionView>(
      "GET",
      `/api/runs/${runId}/decomposition`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      printDecomposition(view);
    }
    return 0;
  }

  if (command === "trigger" && action === "create") {
    const project = stringFlag(flags, "project");
    const task = stringFlag(flags, "task") as TaskKind | undefined;
    const ticketRef = stringFlag(flags, "ticket");
    if (!project || !task || !ticketRef) {
      throw new Error(
        "trigger create requires --project, --task and --ticket",
      );
    }
    if (!TASK_KINDS.includes(task)) {
      throw new Error(`--task must be one of: ${TASK_KINDS.join(", ")}`);
    }
    const prompt = stringFlag(flags, "prompt");
    const promptFile = stringFlag(flags, "prompt-file");
    const effectivePrompt = promptFile
      ? readFileSync(promptFile, "utf8")
      : prompt;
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
    const author = stringFlag(flags, "author") ?? "human";
    const sliceId = stringFlag(flags, "slice");
    const result = await request<TriggerCreateView>(
      "POST",
      "/api/triggers",
      {
        projectId: project,
        task,
        ticketRef,
        ...(effectivePrompt !== undefined ? { prompt: effectivePrompt } : {}),
        priority: numberFlag(flags, "priority", 50),
        requirements,
        ...(stringFlag(flags, "model-tier") !== undefined
          ? { modelTier: stringFlag(flags, "model-tier") }
          : {}),
        ...(stringFlag(flags, "runner")
          ? { runnerId: stringFlag(flags, "runner") }
          : {}),
        ...(stringFlag(flags, "model")
          ? { model: stringFlag(flags, "model") }
          : {}),
        ...(sliceId ? { sliceId } : {}),
        author,
        actor: { id: author, surface: "cli" },
        ...(stringFlag(flags, "identity") !== undefined
          ? { identity: stringFlag(flags, "identity") }
          : {}),
        ...(stringFlag(flags, "reason") !== undefined
          ? { reason: stringFlag(flags, "reason") }
          : {}),
        ...(stringFlag(flags, "origin") !== undefined
          ? { originKind: stringFlag(flags, "origin") }
          : {}),
        ...(stringFlag(flags, "source-run") !== undefined
          ? { sourceRunId: stringFlag(flags, "source-run") }
          : {}),
        ...(stringFlag(flags, "source-trigger") !== undefined
          ? { sourceTriggerId: stringFlag(flags, "source-trigger") }
          : {}),
        ...(stringFlag(flags, "decision-id") !== undefined
          ? { decisionId: stringFlag(flags, "decision-id") }
          : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Operação: ${result.operation.id}  ${result.operation.kind}  decisão=${result.decision}  escolha=${result.operation.effectiveChoice}`,
      );
      console.log(
        `Trigger:  ${result.triggerId ?? "—"}  run:${result.runId ?? "—"}  status:${result.status}`,
      );
      if (result.run) printRun(result.run);
    }
    return 0;
  }

  if (implementationPauseKind) {
    const project = stringFlag(flags, "project");
    const reason = stringFlag(flags, "reason");
    if (!project || !reason?.trim()) {
      throw new Error(
        `implementations ${implementationPauseKind === "pause-implementations" ? "pause" : "resume"} requires --project and --reason`,
      );
    }
    const author = stringFlag(flags, "author") ?? "human";
    const confirmedBy = stringFlag(flags, "confirmed-by");
    const confirmation = confirmedBy
      ? { confirmed: true, by: confirmedBy }
      : flags.has("confirm")
        ? { confirmed: true, by: author }
        : undefined;
    const branch = stringFlag(flags, "branch");
    const result = await request<{
      status: string;
      decision: string;
      projectId: string;
      regime: string;
      queueRegime?: StatusQueueRegimeView;
      operation: OperationView;
    }>("POST", "/api/operations", {
      kind: implementationPauseKind,
      projectId: project,
      actor: { id: author, surface: "cli" },
      author,
      input: { reason },
      ...(branch !== undefined ? { branch } : {}),
      ...(confirmation !== undefined ? { confirmation } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Operação: ${result.operation.id}  ${result.operation.kind}  decisão=${result.decision}  escolha=${result.operation.effectiveChoice}`,
      );
      console.log(
        `Projeto:  ${result.projectId}  regime=${result.regime}${result.queueRegime ? `  pausa de Implement ${result.queueRegime.implementationPaused ? "ativa" : "inativa"}` : ""}`,
      );
      if (result.queueRegime)
        console.log(`  ${formatQueueRegimeLine(result.queueRegime)}`);
    }
    return 0;
  }

  if (command === "command") {
    const naturalLanguage =
      stringFlag(flags, "text") ??
      stringFlag(flags, "command") ??
      positionals.slice(1).join(" ").trim();
    if (!naturalLanguage.trim()) {
      throw new Error('command requires natural language text');
    }
    const project = stringFlag(flags, "project");
    if (!project) throw new Error("command requires --project");
    const author = actorIdFlag(flags);
    const confirmedBy = stringFlag(flags, "confirmed-by");
    const confirmation = confirmedBy
      ? { confirmed: true, by: confirmedBy }
      : flags.has("confirm")
        ? { confirmed: true, by: author }
        : undefined;
    const recommendation = jsonObjectFlag(flags, "recommendation");
    const branch = stringFlag(flags, "branch");
    const result = await request<CommandExecutionView>("POST", "/api/commands", {
      projectId: project,
      command: naturalLanguage,
      actor: { id: author, surface: "cli" },
      ...(branch !== undefined ? { branch } : {}),
      ...(confirmation !== undefined ? { confirmation } : {}),
      ...(recommendation ? { recommendation } : {}),
    });
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(`Comando:  ${result.command}`);
      if (result.proposal) {
        console.log(
          `Proposta: ${result.proposal.kind}  ${JSON.stringify(result.proposal.input)}`,
        );
      }
      printOperationExecution(result);
    }
    return 0;
  }

  if (command === "operations") {
    const params = new URLSearchParams();
    const project = stringFlag(flags, "project");
    if (project) params.set("projectId", project);
    const kind = stringFlag(flags, "kind");
    if (kind) params.set("kind", kind);
    const limit = optionalNumberFlag(flags, "limit");
    if (limit !== undefined) params.set("limit", String(limit));
    const query = params.toString();
    const operations = await request<OperationView[]>(
      "GET",
      `/api/operations${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(operations, null, 2));
    } else if (!operations.length) {
      console.log("Nenhuma operação registrada.");
    } else {
      for (const operation of operations) {
        console.log(
          `${operation.id}  ${operation.createdAt ?? "—"}  ${operation.kind}  ${operation.decision}  ${operation.effectiveChoice}  actor:${operation.actor?.id ?? "—"}  trigger:${operation.triggerId ?? "—"}  run:${operation.runId ?? "—"}`,
        );
      }
    }
    return 0;
  }

  if (command === "triggers" || (command === "trigger" && action === "list")) {
    const [triggers, events] = await Promise.all([
      request<TriggerView[]>("GET", "/api/triggers"),
      request<Array<{ type: string; data: Record<string, unknown>; createdAt: string }>>(
        "GET",
        "/api/events?types=trigger.accepted,trigger.deduplicated,trigger.ignored,trigger.rejected&limit=20",
      ),
    ]);
    if (flags.has("json")) {
      console.log(JSON.stringify(triggers, null, 2));
    } else {
      if (!triggers.length) {
        console.log("Nenhum trigger ainda.");
      } else {
        for (const trigger of triggers) {
          const origin =
            trigger.origin?.kind !== undefined
              ? `  origem:${trigger.origin.kind}/${trigger.origin.source ?? "—"}`
              : "";
          const lineage =
            trigger.lineage?.parentRunId || trigger.lineage?.parentTriggerId
              ? `  linhagem:${trigger.lineage.parentRunId ?? trigger.lineage.parentTriggerId ?? "—"}`
              : "";
          console.log(
            `${trigger.id}  ${trigger.status.padEnd(9)}  ${triggerIssueLabel(trigger)}  ${trigger.author}  ${trigger.eventType}:${trigger.labelOrCommand}  ${trigger.task}  run:${trigger.runId ?? "—"}${origin}${lineage}`,
          );
        }
      }
      if (events.length) {
        console.log("\nEventos recentes de trigger:");
        for (const event of events) {
          const data = event.data;
          const issue =
            data.issueNumber !== null && data.issueNumber !== undefined
              ? `${String(data.repository ?? "")}#${String(data.issueNumber)}`
              : "sem Issue";
          console.log(
            `- ${event.createdAt}  ${event.type}  ${issue}  ${String(data.eventType ?? "")}:${String(data.labelOrCommand ?? "")}  ${data.reason ? `motivo:${String(data.reason)}  ` : ""}run:${String(data.runId ?? "—")}`,
          );
        }
      }
    }
    return 0;
  }

  if (command === "github" && action === "poll") {
    const projectId = stringFlag(flags, "project");
    const result = await request<{
      accepted: number;
      deduplicated: number;
      ignored: number;
      outcomes: Array<Record<string, unknown>>;
    }>("POST", "/api/github/poll", projectId ? { projectId } : {});
    if (flags.has("json")) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      console.log(
        `Triggers: aceitos ${result.accepted} · deduplicados ${result.deduplicated} · ignorados ${result.ignored}`,
      );
      for (const outcome of result.outcomes) {
        console.log(
          `- ${outcome.repository}#${outcome.issueNumber} ${outcome.eventType}:${outcome.labelOrCommand} => ${outcome.outcome}${outcome.reason ? ` (${outcome.reason})` : ""}${outcome.runId ? ` run:${outcome.runId}` : ""}`,
        );
      }
    }
    return 0;
  }

  if (
    command === "decision" &&
    (action === "approve" || action === "reject")
  ) {
    const decisionId = explicitId ?? stringFlag(flags, "id");
    if (!decisionId) throw new Error(`decision ${action} requires DECISION_ID`);
    const reason = stringFlag(flags, "reason")?.trim();
    if (!reason) throw new Error(`decision ${action} requires --reason`);
    const recommendation = jsonObjectFlag(flags, "recommendation");
    const author = actorIdFlag(flags);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind:
          action === "approve" ? "approve-decision" : "reject-decision",
        input: { decisionId, reason },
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

  if (command === "operation" && action === "cancel") {
    const operationId = explicitId ?? stringFlag(flags, "id");
    if (!operationId)
      throw new Error("operation cancel requires OPERATION_ID");
    const reason = stringFlag(flags, "reason")?.trim();
    if (!reason) throw new Error("operation cancel requires --reason");
    const recommendation = jsonObjectFlag(flags, "recommendation");
    const author = actorIdFlag(flags);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind: "cancel-operation",
        input: { operationId, reason },
        actor: { id: author, surface: "cli" },
        ...(flags.has("confirm")
          ? { confirmation: { confirmed: true, by: author } }
          : {}),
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

  return null;
}
