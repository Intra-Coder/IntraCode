import { readFileSync } from "node:fs";
import { request } from "../client";
import { actorIdFlag, type CommandCall, stringFlag } from "../flags";
import { printOperationExecution } from "../print";
import {
  formatQaAssessment,
  formatQaLine,
  type QaDetailView,
  type QaListView,
} from "../qa";
import type { OperationExecutionView } from "../views";

const KINDS = {
  start: "start-qa",
  confirm: "confirm-qa",
  report: "report-qa",
  stop: "stop-qa",
} as const;

export async function handleQaCommands({
  command,
  action,
  explicitId,
  flags,
}: CommandCall): Promise<number | null> {
  if (command !== "qa") return null;
  const json = flags.has("json");
  const show = <T>(data: T, text: (data: T) => string) => {
    console.log(json ? JSON.stringify(data, null, 2) : text(data));
    return 0;
  };
  const project = stringFlag(flags, "project");
  if (action === "list")
    return show(
      await request<QaListView>(
        "GET",
        `/api/qa${project ? `?projectId=${encodeURIComponent(project)}` : ""}`,
      ),
      ({ assessments }) =>
        assessments.length > 0
          ? assessments.map(formatQaLine).join("\n")
          : "Nenhuma avaliação.",
    );
  if (action === "show") {
    if (!explicitId) throw new Error("qa show requires ASSESSMENT_ID");
    return show(
      await request<QaDetailView>(
        "GET",
        `/api/qa/${encodeURIComponent(explicitId)}`,
      ),
      formatQaAssessment,
    );
  }
  if (!action || !Object.hasOwn(KINDS, action)) return null;

  const reason = stringFlag(flags, "reason");
  if (!project || !reason)
    throw new Error(`qa ${action} requires --project and --reason`);
  if (action !== "start" && !explicitId)
    throw new Error(`qa ${action} requires ASSESSMENT_ID`);
  const planFile = stringFlag(flags, "plan-file");
  const optional = {
    runId: stringFlag(flags, "run"),
    pullRequest: stringFlag(flags, "pr"),
    specId: stringFlag(flags, "spec"),
    address: stringFlag(flags, "address"),
    plan: planFile ? JSON.parse(readFileSync(planFile, "utf8")) : undefined,
  };
  const actor = { id: actorIdFlag(flags), surface: "cli" };
  const result = await request<OperationExecutionView>(
    "POST",
    "/api/operations",
    {
      kind: KINDS[action as keyof typeof KINDS],
      projectId: project,
      actor,
      ...(flags.has("confirm")
        ? { confirmation: { confirmed: true, by: actor.id } }
        : {}),
      input: {
        reason,
        ...(action === "start" ? optional : { assessmentId: explicitId }),
      },
    },
  );
  if (json) console.log(JSON.stringify(result, null, 2));
  else {
    printOperationExecution(result);
    if (result.assessmentId) console.log(`Avaliação: ${result.assessmentId}`);
    if (result.issueNumber) console.log(`Issue:    ${result.issueNumber}`);
  }
  return 0;
}
