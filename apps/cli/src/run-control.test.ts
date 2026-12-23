import { expect, test } from "bun:test";
import { runControlOperation } from "./run-control";

const build = (action: string, flags: Record<string, string | true>) =>
  runControlOperation({
    action,
    runId: "r1",
    flags: new Map(Object.entries(flags)),
    actorId: "ana",
  });

test("each control command becomes one structured operation", () => {
  expect(build("cancel", { reason: "errado", confirm: true })).toEqual({
    kind: "cancel-run",
    actor: { id: "ana", surface: "cli" },
    input: { runId: "r1", reason: "errado" },
    confirmation: { confirmed: true, by: "ana" },
  });
  expect(
    build("redirect", { reason: "carga", runner: "nuc-2", model: "a/b#low" }),
  ).toMatchObject({
    kind: "redirect-run",
    input: { runnerId: "nuc-2", model: "a/b#low" },
  });
  expect(
    build("request-rework", {
      reason: "revisão",
      feedback: "falta frete",
      file: "a.ts",
      line: "3",
    }),
  ).toMatchObject({ input: { feedback: "falta frete", file: "a.ts", line: 3 } });
});

test("other run commands are left alone and missing input is named", () => {
  expect(build("show", {})).toBeNull();
  expect(() => build("cancel", {})).toThrow("--reason");
  expect(() => build("request-rework", { reason: "x" })).toThrow("--feedback");
});
