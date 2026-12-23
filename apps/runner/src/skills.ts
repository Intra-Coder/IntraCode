import { createHash } from "node:crypto";
import {
  checkSkill,
  parseSkillPolicy,
  SKILLS_DIRECTORY,
  type SkillVersion,
  type TaskKind,
} from "@software-factory/core";
import { runGit } from "./git";

export type SkillLoad =
  | {
      ok: true;
      skills: SkillVersion[];
      /** Allowed skills that this Run's code changes, so it cannot use them. */
      changed: string[];
    }
  | { ok: false; error: string };

/** `mode blob path` of each file of a skill in a commit. */
function filesOf(commit: string, id: string, worktree: string): string[] {
  const directory = `${SKILLS_DIRECTORY}/${id}/`;
  return runGit(["ls-tree", "-rz", commit, "--", directory], worktree)
    .split("\0")
    .filter(Boolean)
    .map((line) => {
      const [, mode, type, object, path] =
        /^(\d+) (\w+) ([0-9a-f]+)\t(.+)$/s.exec(line)!;
      if (type !== "blob" || mode === "120000")
        throw new Error(`skill ${id} has a link: ${path}`);
      return `${mode} ${object} ${path!.slice(directory.length)}`;
    });
}

/**
 * The skills that a Run may load, read from the reviewed base and not from the
 * code under work: a delivery must not write the instructions of its reviewer.
 */
export function loadSkills(input: {
  policy: Record<string, unknown>;
  task: TaskKind;
  worktree: string;
  baseCommit: string;
}): SkillLoad {
  const { worktree, baseCommit } = input;
  const policy = parseSkillPolicy(input.policy);
  if (!policy.ok) return { ok: false, error: policy.errors.join("; ") };
  const skills: SkillVersion[] = [];
  const changed: string[] = [];
  for (const { id, tasks } of policy.skills) {
    if (tasks.length > 0 && !tasks.includes(input.task)) continue;
    let files: string[];
    try {
      files = filesOf(baseCommit, id, worktree);
    } catch (error) {
      return { ok: false, error: (error as Error).message };
    }
    const paths = files.map((line) => line.split(" ").slice(2).join(" "));
    if (!paths.includes("SKILL.md"))
      return {
        ok: false,
        error: `skill ${id} is allowed by the project but ${SKILLS_DIRECTORY}/${id}/SKILL.md is not in ${baseCommit.slice(0, 12)}`,
      };
    const checked = checkSkill({
      id,
      files: paths,
      text: runGit(
        ["show", `${baseCommit}:${SKILLS_DIRECTORY}/${id}/SKILL.md`],
        worktree,
      ),
    });
    if (!checked.ok)
      return { ok: false, error: `skill ${id}: ${checked.errors.join("; ")}` };
    let current: string;
    try {
      current = filesOf("HEAD", id, worktree).join("\n");
    } catch {
      current = "";
    }
    if (current !== files.join("\n")) changed.push(id);
    else
      skills.push({
        id,
        version: checked.version,
        checksum: createHash("sha256").update(files.join("\n")).digest("hex"),
      });
  }
  return { ok: true, skills, changed };
}
