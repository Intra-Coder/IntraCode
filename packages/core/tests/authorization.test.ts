import { describe, expect, test } from "bun:test";
import {
  authorize,
  codeRestorationChecksum,
  evaluateCodeRestoration,
  evaluateTaskAuthorization,
  taskChangeNature,
  type CodeRestorationFile,
  type CodeRestorationProof,
  type SharedResourceReservation,
} from "../index";

const baseCommit = "a".repeat(40);
const alphaChecksum =
  "8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8";
const betaChecksum =
  "f44e64e75f3948e9f73f8dfa94721c4ce8cbb4f265c4790c702b2d41cfbf2753";
const files: CodeRestorationFile[] = [
  { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
  { path: "b.txt", checksum: betaChecksum, bytes: 4 },
];
const checksum = codeRestorationChecksum(files);

function verifiedProof(): CodeRestorationProof {
  return evaluateCodeRestoration({
    expectedBaseCommit: baseCommit,
    reference: { baseCommit, checksum, files },
    observation: { present: true, baseCommit, files, checksum },
  });
}

function rejectedProof(
  observation: Parameters<typeof evaluateCodeRestoration>[0]["observation"],
  reference: Parameters<typeof evaluateCodeRestoration>[0]["reference"] = {
    baseCommit,
    checksum,
    files,
  },
): CodeRestorationProof {
  return evaluateCodeRestoration({
    expectedBaseCommit: baseCommit,
    reference,
    observation,
  });
}

const writePolicy = { autonomy: 4, allowedModels: ["provider/model#low"] };
const readPolicy = { autonomy: 0, allowedModels: ["provider/model#low"] };
const now = "2026-12-17T12:00:00.000Z";

function reservation(
  overrides: Partial<SharedResourceReservation> = {},
): SharedResourceReservation {
  return {
    id: "reservation-1",
    resourceKey: "project:fixture/migration:1",
    scope: "project",
    runId: "run-1",
    runnerId: "runner-1",
    state: "active",
    acquiredAt: "2026-12-17T11:59:30.000Z",
    expiresAt: "2026-12-17T12:01:00.000Z",
    version: 1,
    releasedAt: null,
    fencingToken: 1,
    ...overrides,
  };
}

describe("task authorization gate", () => {
  test("read Tasks pass all five separate checks without requiring restoration or reservations", () => {
    const result = evaluateTaskAuthorization({
      task: "explore",
      policy: readPolicy,
      base: "dev",
    });
    expect(result.authorized).toBe(true);
    expect(result.changeNature).toBe("read");
    expect(result.reasons).toEqual([]);
    expect(result.checks.policy).toEqual({ ok: true, reason: null });
    expect(result.checks.branch).toEqual({ ok: true, reason: null });
    expect(result.checks.changeNature).toEqual({ ok: true, reason: null });
    expect(result.checks.restoration).toMatchObject({
      ok: true,
      reason: null,
      required: false,
      proof: null,
    });
    expect(result.checks.resources).toEqual({
      ok: true,
      reason: null,
      required: false,
      requiredKeys: [],
      missing: [],
    });
  });

  test("policy/autonomy, branch, change nature and resources are separate checks", () => {
    const policyDenied = evaluateTaskAuthorization({
      task: "automated-review",
      policy: readPolicy,
      base: "dev",
    });
    expect(policyDenied.authorized).toBe(false);
    expect(policyDenied.checks.policy).toEqual({
      ok: false,
      reason: "insufficient autonomy",
    });
    expect(policyDenied.checks.branch.ok).toBe(true);
    expect(policyDenied.checks.changeNature.ok).toBe(true);
    expect(policyDenied.checks.restoration.ok).toBe(true);
    expect(policyDenied.checks.resources.ok).toBe(true);
    expect(policyDenied.reasons).toEqual(["insufficient autonomy"]);

    const branchDenied = evaluateTaskAuthorization({
      task: "explore",
      policy: readPolicy,
      base: "main",
    });
    expect(branchDenied.authorized).toBe(false);
    expect(branchDenied.checks.policy.ok).toBe(true);
    expect(branchDenied.checks.branch).toEqual({
      ok: false,
      reason: "local pilot only permits dev",
    });
    expect(branchDenied.checks.changeNature.ok).toBe(true);
    expect(branchDenied.checks.restoration.ok).toBe(true);
    expect(branchDenied.checks.resources.ok).toBe(true);
    expect(branchDenied.reasons).toEqual(["local pilot only permits dev"]);

    const natureDenied = evaluateTaskAuthorization({
      task: "implement",
      policy: {
        ...writePolicy,
        allowedChangeNatures: ["read"],
      },
      base: "dev",
      restoration: verifiedProof(),
    });
    expect(natureDenied.authorized).toBe(false);
    expect(natureDenied.checks.policy.ok).toBe(true);
    expect(natureDenied.checks.branch.ok).toBe(true);
    expect(natureDenied.checks.changeNature).toEqual({
      ok: false,
      reason: "change nature not allowed",
    });
    expect(natureDenied.checks.restoration.ok).toBe(true);
    expect(natureDenied.checks.resources.ok).toBe(true);
    expect(natureDenied.reasons).toEqual(["change nature not allowed"]);
  });

  test("write Tasks are authorized when autonomy, branch, nature, verified restoration and reservations allow", () => {
    const proof = verifiedProof();
    const key = "project:fixture/migration:1";
    for (const task of ["implement", "rework"] as const) {
      const result = evaluateTaskAuthorization({
        task,
        policy: writePolicy,
        base: "dev",
        restoration: proof,
        runId: "run-1",
        sharedResources: [key],
        reservations: [reservation()],
        now,
      });
      expect(result.authorized).toBe(true);
      expect(result.changeNature).toBe("write");
      expect(result.checks.policy).toEqual({ ok: true, reason: null });
      expect(result.checks.branch).toEqual({ ok: true, reason: null });
      expect(result.checks.changeNature).toEqual({ ok: true, reason: null });
      expect(result.checks.restoration).toMatchObject({
        ok: true,
        reason: null,
        required: true,
        proof,
      });
      expect(result.checks.resources).toEqual({
        ok: true,
        reason: null,
        required: true,
        requiredKeys: [key],
        missing: [],
      });
      expect(result.reasons).toEqual([]);
    }
    expect(taskChangeNature("implement")).toBe("write");
    expect(taskChangeNature("rework")).toBe("write");
    expect(taskChangeNature("ratchet")).toBe("write");
    expect(taskChangeNature("explore")).toBe("read");
  });

  test("write Tasks without a verified restoration proof are blocked by the restoration check", () => {
    const missing = evaluateTaskAuthorization({
      task: "implement",
      policy: writePolicy,
      base: "dev",
    });
    expect(missing.authorized).toBe(false);
    expect(missing.checks.restoration.ok).toBe(false);
    expect(missing.checks.restoration.required).toBe(true);
    expect(missing.checks.restoration.reason).toContain("missing");
    expect(missing.checks.changeNature.ok).toBe(true);
    expect(missing.reasons).toContain("code restoration proof missing");

    const cases = [
      {
        reason: "corrupt",
        proof: rejectedProof({
          present: true,
          baseCommit,
          files: [files[0]!, { path: "b.txt", checksum: betaChecksum, bytes: 4 }],
          checksum: "f".repeat(64),
        }),
      },
      {
        reason: "incomplete",
        proof: rejectedProof({
          present: true,
          baseCommit,
          files: [files[0]!],
          checksum: codeRestorationChecksum([files[0]!]),
        }),
      },
      {
        reason: "base-mismatch",
        proof: rejectedProof({
          present: true,
          baseCommit: "b".repeat(40),
          files,
          checksum,
        }),
      },
      {
        reason: "divergent",
        proof: rejectedProof({
          present: true,
          baseCommit,
          files: [
            ...files,
            { path: "extra.txt", checksum: alphaChecksum, bytes: 5 },
          ],
          checksum: codeRestorationChecksum([
            ...files,
            { path: "extra.txt", checksum: alphaChecksum, bytes: 5 },
          ]),
        }),
      },
    ];
    for (const entry of cases) {
      expect(entry.proof.verified).toBe(false);
      expect(entry.proof.reasons).toContain(entry.reason as never);
      const denied = evaluateTaskAuthorization({
        task: "implement",
        policy: writePolicy,
        base: "dev",
        restoration: entry.proof,
      });
      expect(denied.authorized).toBe(false);
      expect(denied.checks.restoration.ok).toBe(false);
      expect(denied.checks.restoration.reason).toContain(entry.reason);
      expect(denied.checks.changeNature.ok).toBe(true);
    }
  });

  test("write Tasks without active matching shared resource reservations are blocked by the resources check", () => {
    const key = "project:fixture/migration:1";
    const proof = verifiedProof();
    const deniedCases = [
      {
        label: "missing",
        reservations: [] as SharedResourceReservation[],
      },
      {
        label: "wrong run",
        reservations: [reservation({ runId: "run-2" })],
      },
      {
        label: "expired",
        reservations: [
          reservation({ expiresAt: "2026-12-17T11:59:00.000Z" }),
        ],
      },
      {
        label: "released",
        reservations: [
          reservation({
            state: "released",
            releasedAt: "2026-12-17T11:59:45.000Z",
          }),
        ],
      },
      {
        label: "other key",
        reservations: [reservation({ resourceKey: "project:fixture/other:1" })],
      },
    ];
    for (const entry of deniedCases) {
      const denied = evaluateTaskAuthorization({
        task: "implement",
        policy: writePolicy,
        base: "dev",
        restoration: proof,
        runId: "run-1",
        sharedResources: [key],
        reservations: entry.reservations,
        now,
      });
      expect(denied.authorized).toBe(false);
      expect(denied.checks.restoration.ok).toBe(true);
      expect(denied.checks.resources.ok).toBe(false);
      expect(denied.checks.resources.required).toBe(true);
      expect(denied.checks.resources.missing).toEqual([key]);
      expect(denied.checks.resources.reason).toContain(
        "shared resource reservation missing",
      );
      expect(denied.checks.resources.reason).toContain(key);
    }
  });

  test("authorize keeps the legacy string contract while delegating to the gate", () => {
    const proof = verifiedProof();
    expect(authorize("explore", readPolicy, "dev")).toBeNull();
    expect(authorize("automated-review", readPolicy, "dev")).toBe(
      "insufficient autonomy",
    );
    expect(authorize("explore", readPolicy, "main")).toBe(
      "local pilot only permits dev",
    );
    expect(authorize("implement", writePolicy, "dev", proof)).toBeNull();
    const noProof = authorize("implement", writePolicy, "dev");
    expect(noProof).toContain("missing");
  });
});
