import { ciOperation } from "../ci";
import { request } from "../client";
import { actorIdFlag, type CommandCall, stringFlag } from "../flags";
import { printOperationExecution } from "../print";
import { runControlOperation } from "../run-control";
import { specOperation } from "../spec-operations";
import type { OperationExecutionView } from "../views";

export async function handleOperationCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  const control =
    command === "run"
      ? runControlOperation({
          action,
          runId: explicitId ?? stringFlag(flags, "id"),
          flags,
          actorId: actorIdFlag(flags),
        })
      : command === "spec"
        ? specOperation({
            action,
            specId: explicitId ?? stringFlag(flags, "id"),
            flags,
            actorId: actorIdFlag(flags),
          })
        : command === "ci"
          ? ciOperation({
              action,
              id: explicitId,
              flags,
              actorId: actorIdFlag(flags),
            })
          : null;

  if (control) {
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      control,
    );
    if (flags.has("json")) console.log(JSON.stringify(result, null, 2));
    else printOperationExecution(result);
    return 0;
  }

  return null;
}
