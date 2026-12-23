import { request } from "../client";
import {
  type ChoiceView,
  type DispatcherCommandView,
  type DispatcherTurnView,
  type DispatcherView,
  formatChoice,
  formatCommand,
  formatConversation,
  formatTurn,
} from "../dispatcher";
import { actorIdFlag, type CommandCall, stringFlag } from "../flags";
import { printOperationExecution } from "../print";
import type { OperationExecutionView } from "../views";

export async function handleDispatcherCommands({
  command,
  action,
  explicitId,
  flags,
}: CommandCall): Promise<number | null> {
  const project = stringFlag(flags, "project");
  const actor = { id: actorIdFlag(flags), surface: "cli" };
  const show = <T>(data: T, text: (data: T) => string) => {
    console.log(flags.has("json") ? JSON.stringify(data, null, 2) : text(data));
    return 0;
  };

  if (command === "dispatch") {
    if (action === "list")
      return show(
        await request<DispatcherView>(
          "GET",
          `/api/dispatcher?limit=${encodeURIComponent(stringFlag(flags, "limit") ?? "30")}`,
        ),
        formatConversation,
      );
    if (action === "ask") {
      const message = stringFlag(flags, "message");
      if (!project || !message)
        throw new Error("dispatch ask requires --project and --message");
      return show(
        await request<DispatcherTurnView>("POST", "/api/dispatcher/messages", {
          projectId: project,
          message,
          actor,
        }),
        formatTurn,
      );
    }
    if (action !== "authorize" && action !== "discard") return null;
    if (!explicitId) throw new Error(`dispatch ${action} requires COMMAND_ID`);
    return show(
      await request<DispatcherCommandView>(
        "POST",
        `/api/dispatcher/commands/${encodeURIComponent(explicitId)}`,
        { decision: action, actor },
      ),
      formatCommand,
    );
  }

  if (command !== "choices") return null;
  if (action === "list")
    return show(
      await request<{ choices: ChoiceView[] }>(
        "GET",
        `/api/choices${project ? `?projectId=${encodeURIComponent(project)}` : ""}`,
      ),
      ({ choices }) =>
        choices.map(formatChoice).join("\n") || "Nenhuma escolha.",
    );
  if (action !== "keep" && action !== "change") return null;
  const reason = stringFlag(flags, "reason");
  const answer = stringFlag(flags, "answer");
  if (!explicitId || !project || !reason)
    throw new Error(
      `choices ${action} requires CHOICE_ID, --project and --reason`,
    );
  if (action === "change" && !answer)
    throw new Error("choices change requires --answer");
  const result = await request<OperationExecutionView>(
    "POST",
    "/api/operations",
    {
      kind: "review-choice",
      projectId: project,
      actor,
      input: { choiceId: explicitId, decision: action, answer, reason },
    },
  );
  if (flags.has("json")) console.log(JSON.stringify(result, null, 2));
  else {
    printOperationExecution(result);
    if (result.resultRunId) console.log(`Novo Run: ${result.resultRunId}`);
  }
  return 0;
}
