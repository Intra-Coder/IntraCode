type Flags = Map<string, string | boolean>;

/** `run ACTION` commands that change a Run, and the operation each one sends. */
const ACTIONS: Record<
  string,
  { kind: string; optional: Record<string, string> }
> = {
  cancel: { kind: "cancel-run", optional: {} },
  redirect: {
    kind: "redirect-run",
    optional: { runner: "runnerId", model: "model" },
  },
  "request-rework": {
    kind: "request-rework",
    optional: { feedback: "feedback", file: "file", line: "line" },
  },
};

/** Builds the body for `POST /api/operations`, or null for other actions. */
export function runControlOperation(input: {
  action: string | undefined;
  runId: string | undefined;
  flags: Flags;
  actorId: string;
}): Record<string, unknown> | null {
  const { action, runId, flags, actorId } = input;
  const definition = action === undefined ? undefined : ACTIONS[action];
  if (!definition) return null;
  const text = (name: string): string | undefined => {
    const value = flags.get(name);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  if (!runId) throw new Error(`run ${action} requires RUN_ID`);
  const reason = text("reason");
  if (!reason) throw new Error(`run ${action} requires --reason`);
  if (action === "request-rework" && !text("feedback"))
    throw new Error("run request-rework requires --feedback");
  const fields = Object.entries(definition.optional).flatMap(
    ([flag, field]) => {
      const value = text(flag);
      if (value === undefined) return [];
      return [[field, field === "line" ? Number(value) : value]];
    },
  );
  return {
    kind: definition.kind,
    actor: { id: actorId, surface: "cli" },
    input: { runId, reason, ...Object.fromEntries(fields) },
    ...(flags.has("confirm")
      ? { confirmation: { confirmed: true, by: actorId } }
      : {}),
  };
}
