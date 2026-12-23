import { describe, expect, test } from "bun:test";
import {
  cleanBaseAttestationPending,
  codeRestorationChecksum,
  evaluateCodeRestoration,
  evaluateTaskAuthorization,
  issueCleanBaseProof,
  rehydrateCleanBaseProof,
  resolveWriteOrigin,
  type CleanBaseProof,
  type WriteOriginRun,
} from "../index";

const base = "a".repeat(40);
const other = "b".repeat(40);
const baseRef = "refs/remotes/origin/dev";

function issue(
  attestation: Record<string, unknown> = {},
  overrides: { observed?: string | null; runId?: string; token?: number } = {},
) {
  return issueCleanBaseProof({
    runId: overrides.runId ?? "run",
    runnerId: "runner",
    fencingToken: overrides.token ?? 1,
    attestation: {
      baseRef,
      baseCommit: base,
      tree: "c".repeat(40),
      clean: true,
      ...attestation,
    },
    expectedBaseRef: baseRef,
    observedBaseCommit:
      overrides.observed === undefined ? base : overrides.observed,
    now: new Date("2026-12-20T00:00:00.000Z"),
  });
}

function proofFor(runId = "run", token = 1): CleanBaseProof {
  const issued = issue({}, { runId, token });
  if (!issued.ok) throw new Error(issued.reason);
  return issued.proof;
}

function run(overrides: Partial<WriteOriginRun> = {}): WriteOriginRun {
  return {
    id: "run",
    task: "implement",
    status: "assigned",
    fencingToken: 1,
    attempts: [],
    result: null,
    ...overrides,
  };
}

function restoration(verified: boolean) {
  const files = [{ path: "a.txt", checksum: "d".repeat(64), bytes: 1 }];
  const checksum = codeRestorationChecksum(files);
  return evaluateCodeRestoration({
    expectedBaseCommit: base,
    reference: { baseCommit: base, checksum, files },
    observation: {
      present: verified,
      baseCommit: base,
      files,
      checksum,
    },
  });
}

function authorizeWrite(
  subject: WriteOriginRun,
  ancestors: WriteOriginRun[] = [],
  allowPendingCleanBase = false,
) {
  return evaluateTaskAuthorization({
    task: subject.task,
    policy: { autonomy: 2 },
    base: "dev",
    origin: resolveWriteOrigin(subject, ancestors),
    allowPendingCleanBase,
  });
}

describe("clean base proof", () => {
  test("is issued only for a clean start on the observed project base", () => {
    expect(issue()).toMatchObject({
      ok: true,
      proof: { baseCommit: base, observedBy: "orchestrator" },
    });
    expect(issue({}, { observed: null })).toMatchObject({
      ok: true,
      proof: { observedBy: "runner" },
    });
    expect(issue({ clean: false })).toEqual({ ok: false, reason: "dirty" });
    expect(issue({ baseCommit: other })).toEqual({
      ok: false,
      reason: "base-mismatch",
    });
    expect(issue({ baseRef: "refs/remotes/origin/main" })).toEqual({
      ok: false,
      reason: "base-mismatch",
    });
    expect(issue({ baseCommit: "short" })).toEqual({
      ok: false,
      reason: "corrupt",
    });
  });

  test("does not survive tampering", () => {
    const proof = proofFor();
    expect(rehydrateCleanBaseProof(JSON.parse(JSON.stringify(proof)))).toEqual(
      proof,
    );
    expect(rehydrateCleanBaseProof({ ...proof, baseCommit: other })).toBeNull();
    expect(rehydrateCleanBaseProof({ ...proof, runId: "x" })).toBeNull();
    expect(rehydrateCleanBaseProof(null)).toBeNull();
  });
});

describe("write origin", () => {
  test("a new write Run waits for its proof and is admitted with it", () => {
    for (const task of ["implement", "ratchet"] as const) {
      const fresh = run({ task });
      expect(authorizeWrite(fresh, [], true).authorized).toBeTrue();
      expect(authorizeWrite(fresh).reasons).toEqual([
        "clean base proof missing",
      ]);
      const proven = run({ task, result: { cleanBase: proofFor() } });
      expect(authorizeWrite(proven).authorized).toBeTrue();
    }
  });

  test("a proof of another Run, holder or content never authorizes", () => {
    const foreign = run({ result: { cleanBase: proofFor("another") } });
    expect(authorizeWrite(foreign, [], true).reasons).toEqual([
      "clean base proof corrupt",
    ]);
    const tampered = run({
      result: { cleanBase: { ...proofFor(), baseCommit: other } },
    });
    expect(authorizeWrite(tampered, [], true).authorized).toBeFalse();
    const transferred = run({
      fencingToken: 2,
      result: { cleanBase: proofFor() },
      reassignments: [{ reason: "runner-saturation" }],
    });
    expect(authorizeWrite(transferred).reasons).toEqual([
      "clean base proof stale",
    ]);
    expect(
      cleanBaseAttestationPending(resolveWriteOrigin(transferred, [])),
    ).toBeTrue();
  });

  test("a recorded restoration keeps ruling, even beside a clean base", () => {
    const rejected = run({
      result: { restoration: restoration(false), cleanBase: proofFor() },
    });
    expect(authorizeWrite(rejected, [], true).reasons).toEqual([
      "code restoration proof missing",
    ]);
    const verified = run({ result: { restoration: restoration(true) } });
    expect(authorizeWrite(verified).authorized).toBeTrue();
  });

  test("earlier work in the lineage requires its verified restoration", () => {
    const ancestor = (overrides: Partial<WriteOriginRun>) =>
      run({ id: "old", status: "blocked", baseCommit: base, ...overrides });
    // Refused before any model was granted: nothing was ever written.
    expect(authorizeWrite(run(), [ancestor({})], true).authorized).toBeTrue();
    // A Harness ran and nothing came back.
    expect(
      authorizeWrite(run(), [ancestor({ attempts: ["m#low"] })], true).reasons,
    ).toEqual(["code restoration proof missing"]);
    expect(
      authorizeWrite(
        run(),
        [ancestor({ result: { restoration: restoration(false) } })],
        true,
      ).authorized,
    ).toBeFalse();
    expect(
      authorizeWrite(run(), [
        ancestor({
          attempts: ["m#low"],
          result: { restoration: restoration(true) },
        }),
      ]).authorized,
    ).toBeTrue();
    // The proof describes another base than the one that Run used.
    expect(
      authorizeWrite(run(), [
        ancestor({
          baseCommit: other,
          result: { restoration: restoration(true) },
        }),
      ]).authorized,
    ).toBeFalse();
  });

  test("an orphan reassignment may hide work and stays refused", () => {
    expect(
      authorizeWrite(
        run({ reassignments: [{ reason: "runner-absent" }] }),
        [],
        true,
      ).reasons,
    ).toEqual(["code restoration proof missing"]);
  });

  test("Rework accepts only the clean base of the delivery it corrects", () => {
    const source = run({
      id: "source",
      status: "succeeded",
      attempts: ["m#low"],
    });
    const rework = run({
      task: "rework",
      result: { cleanBase: proofFor("source") },
    });
    expect(authorizeWrite(rework, [source]).authorized).toBeTrue();
    expect(authorizeWrite(rework, []).authorized).toBeFalse();
    // What a real delivery records: there was no copy to restore.
    const empty = { reference: null, observation: null, status: "rejected" };
    const delivered = (state: string, restoration: object = empty) =>
      authorizeWrite(rework, [
        { ...source, result: { restoration, delivery: { state } } },
      ]).authorized;
    expect(delivered("persisted")).toBeTrue();
    expect(delivered("unpersisted")).toBeFalse();
    expect(delivered("persisted", restoration(false))).toBeFalse();
    expect(
      authorizeWrite(run({ task: "rework" }), [source], true).reasons,
    ).toEqual(["code restoration proof missing"]);
  });
});
