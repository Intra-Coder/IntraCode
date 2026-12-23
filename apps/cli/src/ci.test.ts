import { expect, test } from "bun:test";
import { ciOperation, measurePipeline } from "./ci";

test("a local pipeline is measured with its named checks and test count", () => {
  const [good] = measurePipeline(
    "printf 'ok           docs           7.5s\\nok           tests          2.0s\\n 12 pass\\n'",
    1,
  );
  expect(good).toMatchObject({
    conclusion: "success",
    runnerSeconds: 9.5,
    checks: { docs: 7.5, tests: 2 },
    tests: 12,
  });
  const [bad] = measurePipeline("exit 3", 1);
  expect(bad).toMatchObject({ conclusion: "failure", tests: null });
  expect(Object.keys(bad!.checks)).toEqual(["pipeline"]);
});

test("ci open and close name what is missing", () => {
  const build = (action: string, flags: [string, string][], id?: string) =>
    ciOperation({ action, id, flags: new Map(flags), actorId: "ana" });
  expect(() => build("open", [["project", "p"]])).toThrow("--pipeline");
  expect(() => build("close", [["project", "p"]])).toThrow("EXPERIMENT_ID");
  expect(build("list", [])).toBeNull();
  expect(
    build(
      "close",
      [
        ["project", "p"],
        ["commit", "abc"],
        ["ref", "x"],
      ],
      "e1",
    ),
  ).toEqual({
    kind: "close-ci-experiment",
    projectId: "p",
    actor: { id: "ana", surface: "cli" },
    input: { experimentId: "e1", commit: "abc", ref: "x" },
  });
});
