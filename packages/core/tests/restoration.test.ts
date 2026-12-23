import { describe, expect, test } from "bun:test";
import {
  CODE_RESTORATION_REFUSAL_REASONS,
  codeRestorationChecksum,
  evaluateCodeRestoration,
  rehydrateCodeRestorationProof,
  summarizeCodeRestorationProof,
  type CodeRestorationObservation,
  type CodeRestorationReference,
} from "../index";

const baseCommit = "a".repeat(40);
const otherBaseCommit = "b".repeat(40);
const alphaChecksum =
  "8ed3f6ad685b959ead7022518e1af76cd816f8e8ec7ccdda1ed4018e8f2223f8";
const betaChecksum =
  "f44e64e75f3948e9f73f8dfa94721c4ce8cbb4f265c4790c702b2d41cfbf2753";
const gammaChecksum =
  "be9d587defa1f0c09ef49eb17e206983a5f8f8289e4281860bd0ee5a19592c67";
const aggregateChecksum =
  "9037b7f6884e59f3449ed41edf8cbd05c71086c08d65eb6960b7a7566b442a78";

function reference(
  overrides: Partial<CodeRestorationReference> = {},
): CodeRestorationReference {
  return {
    baseCommit,
    checksum: aggregateChecksum,
    files: [
      { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
      { path: "b.txt", checksum: betaChecksum, bytes: 4 },
    ],
    ...overrides,
  };
}

function observation(
  overrides: Partial<CodeRestorationObservation> = {},
): CodeRestorationObservation {
  return {
    present: true,
    baseCommit,
    files: [
      { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
      { path: "b.txt", checksum: betaChecksum, bytes: 4 },
    ],
    checksum: aggregateChecksum,
    ...overrides,
  };
}

describe("code restoration proof", () => {
  test("a restoration that reproduces the base commit and recorded checksums is verified", () => {
    const proof = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation(),
    });
    expect(proof.status).toBe("verified");
    expect(proof.verified).toBe(true);
    expect(proof.reasons).toEqual([]);
    expect(proof.expectedBaseCommit).toBe(baseCommit);
    expect(proof.reference?.checksum).toBe(aggregateChecksum);
    expect(proof.observation?.baseCommit).toBe(baseCommit);
    expect(summarizeCodeRestorationProof(proof)).toEqual({
      status: "verified",
      verified: true,
      reasons: [],
      expectedBaseCommit: baseCommit,
      baseCommit,
      referenceChecksum: aggregateChecksum,
      observedChecksum: aggregateChecksum,
      fileCount: 2,
    });
  });

  test("the checksum helper matches the canonical aggregate checksum", () => {
    expect(
      codeRestorationChecksum(reference().files),
    ).toBe(aggregateChecksum);
  });

  test("missing recovery reference or restoration produces no verified proof", () => {
    const noReference = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: null,
      observation: null,
    });
    expect(noReference.verified).toBe(false);
    expect(noReference.status).toBe("rejected");
    expect(noReference.reasons).toContain("missing");

    const absentObservation = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({ present: false, files: null, checksum: null }),
    });
    expect(absentObservation.verified).toBe(false);
    expect(absentObservation.reasons).toContain("missing");
  });

  test("corrupt restoration fails on file content or observed checksum mismatch", () => {
    const tamperedFile = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({
        files: [
          { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
          { path: "b.txt", checksum: gammaChecksum, bytes: 5 },
        ],
      }),
    });
    expect(tamperedFile.verified).toBe(false);
    expect(tamperedFile.reasons).toContain("corrupt");

    const wrongChecksum = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({ checksum: gammaChecksum }),
    });
    expect(wrongChecksum.verified).toBe(false);
    expect(wrongChecksum.reasons).toContain("corrupt");
  });

  test("incomplete restoration fails when a recorded file is absent", () => {
    const proof = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({
        files: [{ path: "a.txt", checksum: alphaChecksum, bytes: 5 }],
        checksum: codeRestorationChecksum([
          { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
        ]),
      }),
    });
    expect(proof.verified).toBe(false);
    expect(proof.reasons).toContain("incomplete");
  });

  test("divergent restoration fails on extra files or inconsistent recorded checksum", () => {
    const extraObserved = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({
        files: [
          { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
          { path: "b.txt", checksum: betaChecksum, bytes: 4 },
          { path: "extra.txt", checksum: gammaChecksum, bytes: 5 },
        ],
        checksum: codeRestorationChecksum([
          { path: "a.txt", checksum: alphaChecksum, bytes: 5 },
          { path: "b.txt", checksum: betaChecksum, bytes: 4 },
          { path: "extra.txt", checksum: gammaChecksum, bytes: 5 },
        ]),
      }),
    });
    expect(extraObserved.verified).toBe(false);
    expect(extraObserved.reasons).toContain("divergent");

    const divergentReference = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference({ checksum: gammaChecksum }),
      observation: observation({ checksum: gammaChecksum }),
    });
    expect(divergentReference.verified).toBe(false);
    expect(divergentReference.reasons).toContain("divergent");
  });

  test("restoration of a different base commit is refused", () => {
    const differentObservation = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({ baseCommit: otherBaseCommit }),
    });
    expect(differentObservation.verified).toBe(false);
    expect(differentObservation.reasons).toContain("base-mismatch");

    const differentReference = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference({ baseCommit: otherBaseCommit }),
      observation: observation(),
    });
    expect(differentReference.verified).toBe(false);
    expect(differentReference.reasons).toContain("base-mismatch");
  });

  test("exposes the verified states and refusal reasons as stable vocabulary", () => {
    expect(CODE_RESTORATION_REFUSAL_REASONS).toEqual([
      "missing",
      "corrupt",
      "divergent",
      "incomplete",
      "base-mismatch",
    ]);
  });

  test("malformed rehydrated references never verify even with empty-file checksums", () => {
    const emptyChecksum = codeRestorationChecksum([]);
    const base = {
      status: "verified",
      verified: true,
      reasons: [],
      expectedBaseCommit: baseCommit,
    };
    const observation = {
      present: true,
      baseCommit,
      files: [],
      checksum: emptyChecksum,
    };
    const reference = {
      baseCommit,
      checksum: emptyChecksum,
      files: [],
    };
    const cases = [
      {
        ...base,
        reference: { baseCommit, checksum: emptyChecksum },
        observation,
      },
      {
        ...base,
        reference: {
          baseCommit,
          checksum: emptyChecksum,
          files: "not-an-array",
        },
        observation,
      },
      {
        ...base,
        reference: { ...reference, files: null },
        observation,
      },
      {
        ...base,
        reference: { ...reference, bundleChecksum: 42 },
        observation,
      },
      {
        ...base,
        reference,
        observation: { ...observation, files: "not-an-array" },
      },
      {
        ...base,
        reference,
        observation: { ...observation, bundleChecksum: 42 },
      },
    ];
    for (const value of cases) {
      const rehydrated = rehydrateCodeRestorationProof(value);
      expect(rehydrated).not.toBeNull();
      expect(rehydrated!.verified).toBe(false);
      expect(rehydrated!.status).toBe("rejected");
      expect(rehydrated!.reasons.length).toBeGreaterThan(0);
    }
  });

  test("bundle checksum mismatch, absence and presence divergences are refused", () => {
    const bundleChecksum = "c".repeat(64);
    const otherBundleChecksum = "d".repeat(64);
    const withBundle = codeRestorationChecksum(reference().files, bundleChecksum);
    const refWithBundle = reference({
      checksum: withBundle,
      bundleChecksum,
    });
    const obsWithBundle = observation({
      checksum: withBundle,
      bundleChecksum,
    });
    expect(
      evaluateCodeRestoration({
        expectedBaseCommit: baseCommit,
        reference: refWithBundle,
        observation: obsWithBundle,
      }).verified,
    ).toBe(true);

    const mismatched = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: refWithBundle,
      observation: observation({
        checksum: codeRestorationChecksum(
          reference().files,
          otherBundleChecksum,
        ),
        bundleChecksum: otherBundleChecksum,
      }),
    });
    expect(mismatched.verified).toBe(false);
    expect(mismatched.reasons).toContain("corrupt");

    const missingBundle = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: refWithBundle,
      observation: observation({
        checksum: aggregateChecksum,
      }),
    });
    expect(missingBundle.verified).toBe(false);
    expect(missingBundle.reasons).toContain("incomplete");

    const unexpectedBundle = evaluateCodeRestoration({
      expectedBaseCommit: baseCommit,
      reference: reference(),
      observation: observation({
        checksum: withBundle,
        bundleChecksum,
      }),
    });
    expect(unexpectedBundle.verified).toBe(false);
    expect(unexpectedBundle.reasons).toContain("divergent");
  });
});
