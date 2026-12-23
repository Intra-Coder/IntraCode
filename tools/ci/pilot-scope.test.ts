import { expect, test } from "bun:test";
import { needsPilot } from "./pilot-scope";

test.each([
  [["docs/guides/a.md", "docs/urls.txt", "README.md"], false],
  [["docs/guides/a.md", "apps/runner/src/index.ts"], true],
  [["AGENTS.md"], true],
  [[".opencode/skills/plop-package/SKILL.md"], true],
  [["docs/example.ts"], true],
  [["packages/README.md"], true],
  [[], true],
])("%j needs the pilot: %p", (files, needed) => {
  expect(needsPilot(files)).toBe(needed);
});
