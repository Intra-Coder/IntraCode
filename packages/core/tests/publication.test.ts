import { describe, expect, test } from "bun:test";
import {
  evaluatePublicationPolicy,
  isRunOwnedBranch,
  runPublicationBranch,
} from "../index";

const runId = "11111111-2222-4333-8444-555555555555";
const baseSha = "a".repeat(40);
const commitSha = "b".repeat(40);
const baseInput = {
  runId,
  baseBranch: "dev",
  baseSha,
  commitSha,
  policy: {},
};

describe("publication branch and policy", () => {
  test("derives a deterministic Run-owned branch and validates its identity", () => {
    expect(runPublicationBranch(runId)).toBe(`factory/run/${runId}`);
    expect(runPublicationBranch(runId.toUpperCase())).toBe(
      `factory/run/${runId.toLowerCase()}`,
    );
    expect(() => runPublicationBranch("not-a-run")).toThrow("invalid run id");
    expect(isRunOwnedBranch(`factory/run/${runId}`, runId)).toBe(true);
    expect(isRunOwnedBranch(`factory/run/${runId}/extra`, runId)).toBe(false);
    expect(isRunOwnedBranch("dev", runId)).toBe(false);
    expect(isRunOwnedBranch("main", runId)).toBe(false);
  });

  test("allows publishing only to the Run's own branch, never base or main", () => {
    const allowed = evaluatePublicationPolicy(baseInput);
    expect(allowed).toMatchObject({
      allowed: true,
      branch: `factory/run/${runId}`,
      baseBranch: "dev",
      forcePushAllowed: false,
      reasons: [],
    });

    for (const branch of ["dev", "main", "refs/heads/main", "feature/shared"]) {
      const decision = evaluatePublicationPolicy({
        ...baseInput,
        branch,
        policy: { allowForcePush: true },
      });
      expect(decision.allowed).toBe(false);
      expect(decision.forcePushAllowed).toBe(false);
    }
    expect(
      evaluatePublicationPolicy({ ...baseInput, branch: "dev" }).reasons,
    ).toEqual(expect.arrayContaining(["base-branch", "shared-branch"]));
    expect(
      evaluatePublicationPolicy({ ...baseInput, branch: "main" }).reasons,
    ).toEqual(
      expect.arrayContaining(["main-branch", "promotion", "shared-branch"]),
    );
    expect(
      evaluatePublicationPolicy({
        ...baseInput,
        baseBranch: "main",
      }).reasons,
    ).toContain("main-branch");
    expect(
      evaluatePublicationPolicy({
        ...baseInput,
        baseBranch: "dev",
        branch: "main",
      }).reasons,
    ).toContain("promotion");
  });

  test("allows force push only as an explicit policy capability on the Run branch", () => {
    const allowed = evaluatePublicationPolicy({
      ...baseInput,
      policy: { allowForcePush: true },
    });
    expect(allowed.allowed).toBe(true);
    expect(allowed.forcePushAllowed).toBe(true);

    for (const value of [false, "true", 1, undefined]) {
      expect(
        evaluatePublicationPolicy({
          ...baseInput,
          policy: { allowForcePush: value },
        }).forcePushAllowed,
      ).toBe(false);
    }
    expect(
      evaluatePublicationPolicy({
        ...baseInput,
        branch: "shared",
        policy: { allowForcePush: true },
      }).forcePushAllowed,
    ).toBe(false);
  });


  test("allows a Rework Run to publish on the lineage branch owner's branch", () => {
    const reworkRunId = "22222222-2222-4333-8444-555555555555";
    const decision = evaluatePublicationPolicy({
      ...baseInput,
      runId: reworkRunId,
      branchOwnerRunId: runId,
      branch: `factory/run/${runId}`,
    });
    expect(decision.allowed).toBe(true);
    expect(decision.branch).toBe(`factory/run/${runId}`);
    expect(decision.forcePushAllowed).toBe(false);

    const wrongBranch = evaluatePublicationPolicy({
      ...baseInput,
      runId: reworkRunId,
      branchOwnerRunId: runId,
      branch: `factory/run/${reworkRunId}`,
    });
    expect(wrongBranch.allowed).toBe(false);
    expect(wrongBranch.reasons).toContain("shared-branch");

    const badOwner = evaluatePublicationPolicy({
      ...baseInput,
      runId: reworkRunId,
      branchOwnerRunId: "not-a-run",
      branch: `factory/run/${runId}`,
    });
    expect(badOwner.allowed).toBe(false);
    expect(badOwner.reasons).toContain("invalid-branch-owner");
  });

  test("rejects invalid branch names, SHAs and unchanged commits", () => {
    expect(
      evaluatePublicationPolicy({ ...baseInput, branch: "bad branch name" })
        .reasons,
    ).toContain("invalid-branch");
    expect(
      evaluatePublicationPolicy({ ...baseInput, branch: "a..b" }).reasons,
    ).toContain("invalid-branch");
    expect(
      evaluatePublicationPolicy({ ...baseInput, baseSha: "short" }).reasons,
    ).toContain("invalid-base-sha");
    expect(
      evaluatePublicationPolicy({ ...baseInput, commitSha: "z".repeat(40) })
        .reasons,
    ).toContain("invalid-commit-sha");
    expect(
      evaluatePublicationPolicy({
        ...baseInput,
        commitSha: baseSha,
      }).reasons,
    ).toContain("unchanged-commit");
  });
});
