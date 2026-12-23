import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkSkills, skillRulesFrom } from "./skills";

test("changing a skill needs another version", () => {
  const root = mkdtempSync(join(tmpdir(), "sf-skill-check-"));
  const git = (...args: string[]) =>
    execFileSync("git", [
      ...["-C", root, "-c", "user.name=t", "-c", "user.email=t@t.invalid"],
      ...args,
    ]);
  const directory = join(root, ".opencode/skills/frete");
  mkdirSync(directory, { recursive: true });
  const write = (version: string, body: string) =>
    writeFileSync(
      join(directory, "SKILL.md"),
      `---\nname: frete\ndescription: Use ao mudar o cálculo do frete.\nmetadata:\n  version: "${version}"\n---\n\n${body}\n`,
    );
  const errors = (base?: string) => checkSkills(root, base)[0]!.errors;
  try {
    git("init", "-q");
    write("1.0.0", "Confira.");
    git("add", "-A");
    git("commit", "-qm", "base");
    expect(errors("HEAD")).toEqual([]);
    write("1.0.0", "Confira duas vezes.");
    expect(errors()).toEqual([]);
    expect(errors("HEAD")).toEqual([
      "the content changed but the version is still 1.0.0",
    ]);
    write("1.1.0", "Confira duas vezes.");
    expect(errors("HEAD")).toEqual([]);
    // A new file changes the skill too.
    write("1.0.0", "Confira.");
    writeFileSync(join(directory, "regras.md"), "10%");
    expect(errors("HEAD")).toHaveLength(1);
    expect(() => checkSkills(root, "nope")).toThrow();
  } finally {
    rmSync(root, { recursive: true });
  }
});

test("--skills names the tasks after a colon", () => {
  expect(skillRulesFrom("adr, frete:implement+rework")).toEqual([
    { id: "adr", tasks: [] },
    { id: "frete", tasks: ["implement", "rework"] },
  ]);
});
