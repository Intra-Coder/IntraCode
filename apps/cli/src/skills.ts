import {
  checkSkill,
  SKILLS_DIRECTORY,
  type SkillRule,
  type TaskKind,
} from "@software-factory/core";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

export interface SkillReport {
  id: string;
  version: string | null;
  errors: string[];
}

const filesIn = (directory: string): string[] =>
  readdirSync(directory, { recursive: true, encoding: "utf8" })
    .filter((file) => statSync(join(directory, file)).isFile())
    .map((file) => relative(".", file))
    .sort();

/**
 * Applies the gate that a Run applies to every skill of a checkout. With
 * `base`, a skill whose content changed also needs another version.
 */
export function checkSkills(root: string, base?: string): SkillReport[] {
  const directory = join(root, SKILLS_DIRECTORY);
  if (!existsSync(directory)) return [];
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", root, ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  // An unknown commit would otherwise look like a commit without skills.
  if (base) git("rev-parse", "--verify", `${base}^{commit}`);
  return readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name: id }) => {
      const path = `${SKILLS_DIRECTORY}/${id}`;
      const files = filesIn(join(root, path));
      if (!files.includes("SKILL.md"))
        return { id, version: null, errors: ["SKILL.md is missing"] };
      const text = readFileSync(join(root, path, "SKILL.md"), "utf8");
      const checked = checkSkill({ id, text, files });
      if (!checked.ok) return { id, version: null, errors: checked.errors };
      const { version } = checked;
      const errors: string[] = [];
      const before =
        base && git("ls-tree", "--name-only", base, "--", `${path}/SKILL.md`)
          ? /^\s+version:\s*["']?([\d.]+)/m.exec(
              git("show", `${base}:${path}/SKILL.md`),
            )?.[1]
          : undefined;
      if (base && before === version) {
        const changed =
          git("diff", "--name-only", base, "--", path) +
          git("ls-files", "--others", "--exclude-standard", "--", path);
        if (changed)
          errors.push(
            `the content changed but the version is still ${version}`,
          );
      }
      return { id, version, errors };
    })
    .sort((left, right) => (left.id < right.id ? -1 : 1));
}

/** `--skills adr,review:automated-review+rework` as the project's policy. */
export const skillRulesFrom = (value: string): SkillRule[] =>
  value.split(",").map((entry) => {
    const [id = "", tasks] = entry.trim().split(":");
    return { id, tasks: (tasks ? tasks.split("+") : []) as TaskKind[] };
  });

export interface SkillUsageView {
  projectId: string;
  id: string;
  version: string;
  checksum: string;
  runs: number;
  succeeded: number;
  accepted: number;
}

export const formatSkillUsage = (entry: SkillUsageView): string =>
  `${entry.projectId} ${entry.id}@${entry.version}+${entry.checksum.slice(0, 12)} Runs: ${entry.runs}, com sucesso: ${entry.succeeded}, aceitos: ${entry.accepted}`;
