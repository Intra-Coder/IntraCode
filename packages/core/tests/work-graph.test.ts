import { describe, expect, test } from "bun:test";
import {
  analyzeWorkGraph,
  findDependencyCycle,
  findPathConflict,
  isWorkRef,
  normalizeWorkPath,
  type WorkEdge,
} from "../index";

const edge = (blocked: string, blocker: string): WorkEdge => ({
  blocked,
  blocker,
});
const nodes = (open: string, done = "") => [
  ...[...open].map((ref) => ({ ref, done: false })),
  ...[...done].map((ref) => ({ ref, done: true })),
];

describe("work graph", () => {
  //  a → b → d
  //  a → c      e
  const edges = [edge("b", "a"), edge("c", "a"), edge("d", "b")];

  test("only work without open blockers is eligible", () => {
    const { nodes: states, criticalPath } = analyzeWorkGraph({
      nodes: nodes("abcde"),
      edges,
    });
    const state = (ref: string) => states.find((node) => node.ref === ref)!;
    expect(states.filter((node) => node.eligible).map((n) => n.ref)).toEqual([
      "a",
      "e",
    ]);
    expect(state("a")).toMatchObject({ unblocks: 3, chainLength: 3 });
    expect(state("d")).toMatchObject({ blockedBy: ["b"], chainLength: 1 });
    expect(criticalPath).toEqual(["a", "b", "d"]);
  });

  test("finishing a node recomputes eligibility and the critical path", () => {
    const { nodes: states, criticalPath } = analyzeWorkGraph({
      nodes: nodes("bcde", "a"),
      edges,
    });
    expect(states.filter((node) => node.eligible).map((n) => n.ref)).toEqual([
      "b",
      "c",
      "e",
    ]);
    expect(criticalPath).toEqual(["b", "d"]);
  });

  test("an unknown blocker blocks", () => {
    const { nodes: states } = analyzeWorkGraph({
      nodes: nodes("a"),
      edges: [edge("a", "ghost")],
    });
    expect(states.find((node) => node.ref === "a")).toMatchObject({
      eligible: false,
      blockedBy: ["ghost"],
    });
  });

  test("nodes in a cycle are never eligible and do not hang the analysis", () => {
    const { nodes: states } = analyzeWorkGraph({
      nodes: nodes("abc"),
      edges: [edge("a", "b"), edge("b", "a"), edge("c", "a")],
    });
    expect(states.some((node) => node.eligible)).toBe(false);
  });

  test("a new edge reports the cycle it would close", () => {
    expect(findDependencyCycle(edges, edge("a", "d"))).toEqual([
      "a",
      "d",
      "b",
      "a",
    ]);
    expect(findDependencyCycle(edges, edge("a", "a"))).toEqual(["a", "a"]);
    expect(findDependencyCycle(edges, edge("d", "c"))).toBeNull();
  });

  test("a long chain does not exhaust the stack", () => {
    const refs = Array.from({ length: 20_000 }, (_, index) => `n${index}`);
    const chain = refs.slice(1).map((ref, index) => edge(ref, refs[index]!));
    expect(findDependencyCycle(chain, edge("n0", "n19999"))).toHaveLength(
      20_001,
    );
  });
});

describe("work refs and paths", () => {
  test("accepts the three kinds of reference", () => {
    const id = "0b0e8a3e-7d2b-4c56-9f0c-1c7c1f0a2b3c";
    for (const ref of [`run:${id}`, `slice:${id}`, "issue:owner/repo#12"])
      expect(isWorkRef(ref)).toBe(true);
    for (const ref of ["run:1", "issue:repo#1", "issue:o/r#0", "x", null])
      expect(isWorkRef(ref)).toBe(false);
  });

  test("paths conflict when one contains the other", () => {
    expect(findPathConflict(["packages/core"], ["packages/core/lib"])).toEqual({
      left: "packages/core",
      right: "packages/core/lib",
    });
    expect(findPathConflict(["packages/core"], ["packages/core-x"])).toBeNull();
    expect(findPathConflict([], ["a"])).toBeNull();
  });

  test("normalises repository paths and refuses escapes", () => {
    expect(normalizeWorkPath("./apps/cli/")).toBe("apps/cli");
    for (const path of ["../x", "/etc", "a/../b", "a/*", "", 1])
      expect(normalizeWorkPath(path)).toBeNull();
  });
});
