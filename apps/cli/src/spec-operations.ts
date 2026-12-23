type Flags = Map<string, string | boolean>;

/** `spec ACTION` commands that change a Spec, and the inputs each one takes. */
const ACTIONS: Record<
  string,
  { kind: string; fields: Record<string, string>; required: string[] }
> = {
  discuss: {
    kind: "discuss-spec",
    fields: {
      message: "message",
      title: "title",
      runner: "runnerId",
      model: "model",
    },
    required: ["message"],
  },
  publish: {
    kind: "publish-spec",
    fields: { version: "version", reason: "reason" },
    required: ["version"],
  },
  dispatch: {
    kind: "dispatch-spec",
    fields: {
      version: "version",
      runner: "runnerId",
      model: "model",
      reason: "reason",
    },
    required: ["version"],
  },
};

/** Builds the body for `POST /api/operations`, or null for other actions. */
export function specOperation(input: {
  action: string | undefined;
  specId: string | undefined;
  flags: Flags;
  actorId: string;
}): Record<string, unknown> | null {
  const { action, specId, flags, actorId } = input;
  const definition = action === undefined ? undefined : ACTIONS[action];
  if (!definition) return null;
  const text = (name: string): string | undefined => {
    const value = flags.get(name);
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  };
  for (const name of definition.required)
    if (!text(name)) throw new Error(`spec ${action} requires --${name}`);
  const projectId = text("project");
  if (!projectId && !specId)
    throw new Error(`spec ${action} requires --project or SPEC_ID`);
  if (!specId && action !== "discuss")
    throw new Error(`spec ${action} requires SPEC_ID`);
  const fields = Object.entries(definition.fields).flatMap(([flag, field]) => {
    const value = text(flag);
    if (value === undefined) return [];
    return [[field, field === "version" ? Number(value) : value]];
  });
  return {
    kind: definition.kind,
    ...(projectId ? { projectId } : {}),
    actor: { id: actorId, surface: "cli" },
    input: { ...(specId ? { specId } : {}), ...Object.fromEntries(fields) },
    ...(flags.has("confirm")
      ? { confirmation: { confirmed: true, by: actorId } }
      : {}),
  };
}

export interface SpecView {
  id: string;
  projectId: string;
  title: string;
  approvedVersion: number | null;
  currentVersion: number | null;
  issue: { repository: string; number: number } | null;
  turns: {
    version: number;
    message: string;
    reply: string | null;
    runStatus: string | null;
    document: {
      goal: string;
      criteria: string[];
      questions: string[];
    } | null;
  }[];
  slices?: { key: string; title: string; dependencies: string[] }[];
}

export const formatSpecLine = (spec: SpecView): string =>
  `${spec.id} ${spec.projectId} ${spec.approvedVersion ? `aprovada v${spec.approvedVersion}` : `em conversa v${spec.currentVersion ?? 0}`} ${spec.title}`;

export function formatSpec(spec: SpecView): string {
  const turn = spec.turns.find(
    ({ version }) => version === spec.currentVersion,
  );
  const lines = [formatSpecLine(spec)];
  if (spec.issue)
    lines.push(`Issue: ${spec.issue.repository}#${spec.issue.number}`);
  if (turn?.document) {
    lines.push(`Objetivo: ${turn.document.goal}`);
    for (const entry of turn.document.criteria)
      lines.push(`Critério: ${entry}`);
    for (const entry of turn.document.questions)
      lines.push(`Pergunta aberta: ${entry}`);
  }
  for (const { key, title, dependencies } of spec.slices ?? [])
    lines.push(
      `Recorte ${key}: ${title}${dependencies.length ? ` (depende de ${dependencies.join(", ")})` : ""}`,
    );
  const last = spec.turns.at(-1);
  if (last) lines.push(`Arquiteto: ${last.reply ?? last.runStatus ?? "—"}`);
  return lines.join("\n");
}
