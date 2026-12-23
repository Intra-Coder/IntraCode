import { describe, expect, test } from "bun:test";
import { validateMissionInput } from "../index";

describe("mission input", () => {
  test("normalizes identity, project and scope", () => {
    expect(
      validateMissionInput({
        id: " mission-alpha ",
        projectId: " fixture ",
        name: " Mission Alpha ",
        scope: {
          ticketRef: "Intra-Coder/IntraCode#76",
          objective: "Ship run grouping",
        },
      }),
    ).toEqual({
      ok: true,
      value: {
        id: "mission-alpha",
        projectId: "fixture",
        name: "Mission Alpha",
        scope: {
          ticketRef: "Intra-Coder/IntraCode#76",
          objective: "Ship run grouping",
        },
      },
    });
  });

  test("omitting optional identity and scope is accepted as a draft", () => {
    expect(
      validateMissionInput({ projectId: "fixture", name: "Mission" }),
    ).toEqual({
      ok: true,
      value: { id: null, projectId: "fixture", name: "Mission", scope: {} },
    });
  });

  test("rejects missing scope data, invalid identity and non-object scope", () => {
    for (const [input, expected] of [
      ["not-an-object", "object"],
      [{ projectId: "fixture" }, "name"],
      [{ name: "Mission" }, "projectId"],
      [{ projectId: " ", name: " " }, "required"],
      [{ id: "bad id", projectId: "fixture", name: "Mission" }, "id"],
      [{ projectId: "fixture", name: "Mission", scope: [] }, "scope"],
      [{ projectId: "fixture", name: "Mission", scope: "text" }, "scope"],
    ] as const) {
      const result = validateMissionInput(input);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.errors.join("; ")).toContain(expected);
      }
    }
  });

  test("rejects oversized scope and values resembling secrets without echoing them", () => {
    const oversized = validateMissionInput({
      projectId: "fixture",
      name: "Mission",
      scope: { payload: "x".repeat(20 * 1024) },
    });
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) {
      expect(oversized.errors.join("; ")).toContain("scope");
    }

    const secret = "sk-1234567890abcdef1234567890abcdef";
    const secretScope = validateMissionInput({
      projectId: "fixture",
      name: "Mission",
      scope: { authorization: `Bearer ${secret}` },
    });
    expect(secretScope.ok).toBe(false);
    if (!secretScope.ok) {
      expect(secretScope.errors.join("; ")).toContain("secrets");
      expect(JSON.stringify(secretScope.errors)).not.toContain(secret);
    }

    const known = "known-mission-token-value";
    const knownSecret = validateMissionInput(
      { projectId: "fixture", name: `Mission ${known}` },
      [known],
    );
    expect(knownSecret.ok).toBe(false);
    if (!knownSecret.ok) {
      expect(knownSecret.errors.join("; ")).toContain("secrets");
      expect(JSON.stringify(knownSecret.errors)).not.toContain(known);
    }
  });
});
