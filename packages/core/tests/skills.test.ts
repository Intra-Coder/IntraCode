import { expect, test } from "bun:test";
import { checkSkill, eligibleModels, parseSkillPolicy } from "../index";

const skill = (over: Record<string, string> = {}) => {
  const {
    name = "conferir-frete",
    description = "Use ao mudar o cálculo do frete.",
    version = '"1.0.0"',
    body = "Leia as [regras](regras.md) e o [guia](../../../docs/frete.md).",
  } = over;
  return checkSkill({
    id: "conferir-frete",
    text: `---\nname: ${name}\ndescription: ${description}\nmetadata:\n  version: ${version}\n---\n\n${body}\n`,
    files: ["SKILL.md", "regras.md"],
  });
};
const errors = (result: ReturnType<typeof checkSkill>) =>
  result.ok ? "" : result.errors.join("\n");

test("a skill in the format of OpenCode passes with its version", () => {
  expect(skill()).toEqual({
    ok: true,
    version: "1.0.0",
    description: "Use ao mudar o cálculo do frete.",
  });
});

test.each([
  [{ name: "frete" }, 'name must be "conferir-frete"'],
  [{ description: "frete" }, "say when to use"],
  // Without quotes, YAML reads a number and 1.10 becomes 1.1.
  [{ version: "1.10" }, "metadata.version"],
  [{ body: "" }, "no instructions"],
  [{ body: "Veja [isto](falta.md)." }, "links to falta.md"],
  [{ body: "palavra ".repeat(3_000) }, "keep it under 5000"],
  [{ body: `Use o token ghp_${"a1B2".repeat(9)}.` }, "looks like a credential"],
])("%o is refused", (over, message) => {
  expect(errors(skill(over))).toContain(message);
});

test("text without a header is refused", () => {
  expect(
    errors(checkSkill({ id: "a", text: "# Oi", files: ["SKILL.md"] })),
  ).toContain("YAML header");
});

test("a project names each skill and the tasks that may load it", () => {
  expect(parseSkillPolicy({})).toEqual({ ok: true, skills: [] });
  expect(
    parseSkillPolicy({ skills: [{ id: "a" }, { id: "b", tasks: ["retro"] }] }),
  ).toEqual({
    ok: true,
    skills: [
      { id: "a", tasks: [] },
      { id: "b", tasks: ["retro"] },
    ],
  });
  for (const skills of [
    {},
    [{ id: "../a" }],
    [{ id: "a", tasks: ["deploy"] }],
    [{ id: "a", url: "https://example.com" }],
    [{ id: "a" }, { id: "a" }],
  ]) {
    expect(parseSkillPolicy({ skills }).ok).toBe(false);
    // An invalid policy never selects a model.
    expect(
      eligibleModels("economy", ["openai/a"], {
        allowedModels: ["openai/a#low"],
        skills,
      }),
    ).toEqual([]);
  }
});
