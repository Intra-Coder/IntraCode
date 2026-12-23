import { expect, test } from "bun:test";
import { specOperation } from "./spec-operations";

const build = (
  action: string,
  flags: Record<string, string | boolean>,
  specId?: string,
) =>
  specOperation({
    action,
    specId,
    flags: new Map(Object.entries({ project: "shop", ...flags })),
    actorId: "ana",
  });

test("a first message needs no Spec, an approval names its version", () => {
  expect(build("discuss", { message: "frete", runner: "r1" })).toEqual({
    kind: "discuss-spec",
    projectId: "shop",
    actor: { id: "ana", surface: "cli" },
    input: { message: "frete", runnerId: "r1" },
  });
  expect(
    build("dispatch", { version: "2", confirm: true }, "spec-1"),
  ).toMatchObject({
    kind: "dispatch-spec",
    input: { specId: "spec-1", version: 2 },
    confirmation: { confirmed: true, by: "ana" },
  });
});

test("incomplete commands are refused before the request", () => {
  expect(() => build("publish", {}, "spec-1")).toThrow("--version");
  expect(() => build("dispatch", { version: "1" })).toThrow("SPEC_ID");
  expect(() => build("discuss", {})).toThrow("--message");
  expect(build("list", {})).toBeNull();
});
