import { isPlainObject } from "./context";
import { estimateTokens } from "./context-budget";
import { containsSensitiveText } from "./redaction";
import { TASK_KINDS, type TaskKind } from "./types";

/** Where OpenCode finds the skills of a project by itself. */
export const SKILLS_DIRECTORY = ".opencode/skills";

/** A skill that a project lets agents load. */
export interface SkillRule {
  id: string;
  /** Tasks that may load it; empty means all of them. */
  tasks: TaskKind[];
}

export type SkillPolicyResult =
  { ok: true; skills: SkillRule[] } | { ok: false; errors: string[] };

/** The exact skill that a Run could load. */
export interface SkillVersion {
  id: string;
  version: string;
  /** Covers every file of the skill, not only `SKILL.md`. */
  checksum: string;
}

export type SkillCheck =
  | { ok: true; version: string; description: string }
  | { ok: false; errors: string[] };

const SKILL_ID = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const VERSION = /^\d+\.\d+\.\d+$/;
const MAX_ID = 64;
const DESCRIPTION = { min: 20, max: 1_024 };
/** Loaded whole into the context, next to the ticket and the code. */
const MAX_TOKENS = 5_000;

const isSkillId = (value: unknown): value is string =>
  typeof value === "string" && value.length <= MAX_ID && SKILL_ID.test(value);

/** Reads `policy.skills`. Agents cannot load a skill that is not there. */
export function parseSkillPolicy(
  policy: Record<string, unknown>,
): SkillPolicyResult {
  const raw = policy.skills ?? [];
  if (!Array.isArray(raw))
    return { ok: false, errors: ["skills must be an array"] };
  const errors: string[] = [];
  const skills = raw.flatMap((entry, index): SkillRule[] => {
    const { id, tasks = [], ...unknown } = isPlainObject(entry) ? entry : {};
    if (!isSkillId(id)) errors.push(`skills[${index}].id is invalid`);
    else if (Object.keys(unknown).length > 0)
      errors.push(
        `skills[${index}] has unknown fields: ${Object.keys(unknown).join(", ")}`,
      );
    else if (
      !Array.isArray(tasks) ||
      !tasks.every((task) => TASK_KINDS.includes(task))
    )
      errors.push(`skills[${index}].tasks must list tasks`);
    else return [{ id, tasks }];
    return [];
  });
  if (new Set(skills.map(({ id }) => id)).size < skills.length)
    errors.push("skills lists the same id twice");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, skills };
}

/**
 * The quality gate of a skill in the format of OpenCode. `files` are the paths
 * of its directory, relative to it.
 */
export function checkSkill(input: {
  id: string;
  text: string;
  files: readonly string[];
}): SkillCheck {
  const { id, text } = input;
  const errors: string[] = [];
  if (!isSkillId(id)) errors.push("the directory is not a valid skill id");
  const parts = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/.exec(text);
  let header: unknown;
  try {
    header = parts && Bun.YAML.parse(parts[1]!);
  } catch {
    header = null;
  }
  if (!parts || !isPlainObject(header))
    return { ok: false, errors: [...errors, "SKILL.md needs a YAML header"] };
  const body = parts[2]!.trim();
  const { name, description, metadata } = header;
  const version = isPlainObject(metadata) ? metadata.version : undefined;
  if (name !== id) errors.push(`name must be "${id}", like the directory`);
  if (
    typeof description !== "string" ||
    description.trim().length < DESCRIPTION.min ||
    description.length > DESCRIPTION.max
  )
    errors.push(
      `description must say when to use the skill, in ${DESCRIPTION.min} to ${DESCRIPTION.max} characters`,
    );
  if (typeof version !== "string" || !VERSION.test(version))
    errors.push('metadata.version must be a string such as "1.0.0"');
  if (!body) errors.push("the skill has no instructions");
  const tokens = estimateTokens(text);
  if (tokens > MAX_TOKENS)
    errors.push(
      `SKILL.md has about ${tokens} tokens; keep it under ${MAX_TOKENS} and move details to other files`,
    );
  if (containsSensitiveText(text))
    errors.push("SKILL.md contains what looks like a credential");
  const files = new Set(input.files);
  for (const [, target] of body.matchAll(/\]\(([^)\s]+)\)/g)) {
    const path = target!.replace(/^\.\//, "").replace(/#.*$/, "");
    // `../` points at the repository, which the agent reads as any other file.
    if (path && !/^([a-z][a-z+.-]*:|\.\.\/)/i.test(path) && !files.has(path))
      errors.push(`SKILL.md links to ${path}, which is not in the skill`);
  }
  return errors.length > 0
    ? { ok: false, errors }
    : {
        ok: true,
        version: version as string,
        description: (description as string).trim(),
      };
}
