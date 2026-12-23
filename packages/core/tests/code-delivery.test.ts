import { describe, expect, test } from "bun:test";
import {
  CODE_DELIVERY_ARTIFACT_KIND,
  CODE_DELIVERY_VERSION,
  codeDeliveryDiffChecksum,
  createCodeDeliveryContract,
  parseCodeDeliveryArtifact,
  summarizeCodeDelivery,
  validateCodeDelivery,
  type CodeDeliveryCheck,
  type CodeDeliveryEvidence,
} from "../index";

const baseSha = "a".repeat(40);
const commitSha = "b".repeat(40);
const otherCommitSha = "c".repeat(40);
const diff = "diff --git a/a.txt b/a.txt\n+hello\n";
const diffChecksum =
  "493a197a474f7fd122b7bfdd5659fde79319f5e33e93c0255c44c38c89435bba";
const outputChecksum =
  "883882f8983dd417ea030e1078b0e1503ed54cb8c86901685ff13159ff56b97c";
const reportChecksum =
  "c0859dc18ea5362b301848a42221a47f42ef15a0af85c498d8da1945e37f503a";
const summaryChecksum =
  "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

const checks: CodeDeliveryCheck[] = [
  {
    name: "unit",
    command: "bun test",
    source: "runner",
    status: "passed",
    exitCode: 0,
    timedOut: false,
    outputChecksum,
    durationMs: 12,
  },
];
const evidence: CodeDeliveryEvidence[] = [
  { kind: "diff", checksum: diffChecksum, bytes: diff.length },
  { kind: "report", checksum: reportChecksum, bytes: 11 },
  { kind: "run-summary", checksum: summaryChecksum, bytes: 2 },
];

function validContractInput() {
  return {
    runId: "11111111-1111-4111-8111-111111111111",
    task: "implement" as const,
    baseSha,
    commitSha,
    diff,
    checks,
    evidence,
  };
}

function validContract() {
  return createCodeDeliveryContract(validContractInput());
}

describe("code delivery contract", () => {
  test("binds commit SHA, base SHA, diff, deterministic checks and evidence checksums to the exact version", () => {
    expect(CODE_DELIVERY_ARTIFACT_KIND).toBe("code-delivery");
    expect(CODE_DELIVERY_VERSION).toBe(1);
    const contract = validContract();
    expect(contract).toMatchObject({
      version: 1,
      task: "implement",
      baseSha,
      commitSha,
      diff,
      diffChecksum,
      checks,
      evidence,
    });
    expect(codeDeliveryDiffChecksum(diff)).toBe(diffChecksum);
    expect(contract.bindingChecksum).toMatch(/^[a-f0-9]{64}$/);

    const validated = validateCodeDelivery(contract);
    expect(validated.ok).toBe(true);
    if (!validated.ok) return;
    expect(validated.contract).toEqual(contract);
    expect(validated.summary).toEqual({
      version: 1,
      runId: contract.runId,
      task: "implement",
      baseSha,
      commitSha,
      diffChecksum,
      checks,
      evidence,
      bindingChecksum: contract.bindingChecksum,
    });
    expect(JSON.stringify(validated.summary)).not.toContain("diff --git");

    const otherCommit = createCodeDeliveryContract({
      ...validContractInput(),
      commitSha: otherCommitSha,
    });
    expect(otherCommit.bindingChecksum).not.toBe(contract.bindingChecksum);
    const otherBase = createCodeDeliveryContract({
      ...validContractInput(),
      baseSha: "d".repeat(40),
    });
    expect(otherBase.bindingChecksum).not.toBe(contract.bindingChecksum);
    const changedEvidence = createCodeDeliveryContract({
      ...validContractInput(),
      evidence: [
        evidence[0]!,
        { kind: "report", checksum: "e".repeat(64), bytes: 11 },
        evidence[2]!,
      ],
    });
    expect(changedEvidence.bindingChecksum).not.toBe(contract.bindingChecksum);
  });

  test("parses a persisted artifact and rejects malformed content", () => {
    const contract = validContract();
    const parsed = parseCodeDeliveryArtifact(JSON.stringify(contract));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.contract).toEqual(contract);
    expect(parseCodeDeliveryArtifact("not json").ok).toBe(false);
    expect(
      parseCodeDeliveryArtifact(JSON.stringify({ ...contract, version: 2 })).ok,
    ).toBe(false);
    expect(parseCodeDeliveryArtifact("null").ok).toBe(false);
  });

  test("rejects tampered commit, base, diff, checks and evidence checksums", () => {
    const contract = validContract();
    const tamperedDiff = validateCodeDelivery({ ...contract, diff: "other" });
    expect(tamperedDiff.ok).toBe(false);
    if (!tamperedDiff.ok) {
      expect(tamperedDiff.reasons).toContain("diff-corrupt");
    }
    const tamperedCommit = validateCodeDelivery({
      ...contract,
      commitSha: otherCommitSha,
    });
    expect(tamperedCommit.ok).toBe(false);
    if (!tamperedCommit.ok) {
      expect(tamperedCommit.reasons).toContain("binding-mismatch");
    }
    const tamperedBase = validateCodeDelivery({
      ...contract,
      baseSha: "d".repeat(40),
    });
    expect(tamperedBase.ok).toBe(false);
    if (!tamperedBase.ok) {
      expect(tamperedBase.reasons).toContain("binding-mismatch");
    }
    const tamperedCheck = validateCodeDelivery({
      ...contract,
      checks: [{ ...checks[0]!, status: "failed", exitCode: 1 }],
    });
    expect(tamperedCheck.ok).toBe(false);
    if (!tamperedCheck.ok) {
      expect(tamperedCheck.reasons).toContain("checks-failed");
      expect(tamperedCheck.reasons).toContain("binding-mismatch");
    }
    const tamperedEvidence = validateCodeDelivery({
      ...contract,
      evidence: [{ kind: "diff", checksum: "e".repeat(64), bytes: 1 }],
    });
    expect(tamperedEvidence.ok).toBe(false);
    if (!tamperedEvidence.ok) {
      expect(tamperedEvidence.reasons).toContain("evidence-corrupt");
    }
  });

  test("rejects failed, missing or inconsistent deterministic checks", () => {
    expect(() =>
      createCodeDeliveryContract({ ...validContractInput(), checks: [] }),
    ).toThrow("checks");
    const failed = {
      ...validContractInput(),
      checks: [
        {
          ...checks[0]!,
          status: "failed" as const,
          exitCode: 1,
        },
      ],
    };
    expect(() => createCodeDeliveryContract(failed)).toThrow("checks");
    const contract = validContract();
    const inconsistent = validateCodeDelivery({
      ...contract,
      checks: [{ ...checks[0]!, status: "failed", exitCode: 0 }],
    });
    expect(inconsistent.ok).toBe(false);
    if (!inconsistent.ok) expect(inconsistent.reasons).toContain("invalid");
  });

  test("does not accept a textual Harness declaration as verification proof", () => {
    const contract = validContract();
    const textual = {
      ...contract,
      checks: [
        {
          name: "tests",
          command: "all tests passed",
          source: "harness",
          status: "passed",
          text: "all tests passed",
        },
      ],
    };
    const validated = validateCodeDelivery(textual);
    expect(validated.ok).toBe(false);
    if (!validated.ok) {
      expect(validated.reasons).toContain("harness-declaration");
    }
    const missingSource = {
      ...contract,
      checks: [{ ...checks[0]!, source: undefined }],
    };
    const parsed = parseCodeDeliveryArtifact(JSON.stringify(missingSource));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.reasons).toContain("harness-declaration");
    expect(() =>
      createCodeDeliveryContract({
        ...validContractInput(),
        checks: [
          {
            ...checks[0]!,
            source: "harness" as never,
          },
        ],
      }),
    ).toThrow();
  });

  test("requires a write Task, distinct commit and base SHAs and non-empty evidence", () => {
    expect(() =>
      createCodeDeliveryContract({
        ...validContractInput(),
        task: "explore" as never,
      }),
    ).toThrow();
    expect(() =>
      createCodeDeliveryContract({
        ...validContractInput(),
        commitSha: baseSha,
      }),
    ).toThrow();
    expect(() =>
      createCodeDeliveryContract({ ...validContractInput(), evidence: [] }),
    ).toThrow("evidence");
    const contract = validContract();
    const mismatch = validateCodeDelivery({
      ...contract,
      evidence: [
        ...evidence,
        { kind: "diff", checksum: "f".repeat(64), bytes: 1 },
      ],
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.reasons).toContain("evidence-corrupt");

    const summary = summarizeCodeDelivery(contract);
    expect(summary.commitSha).toBe(commitSha);
    expect(summary.baseSha).toBe(baseSha);
  });

  test("requires diff, report and run-summary evidence entries per ADR 0012", () => {
    for (const missing of ["diff", "report", "run-summary"] as const) {
      const incomplete = evidence.filter((entry) => entry.kind !== missing);
      expect(() =>
        createCodeDeliveryContract({
          ...validContractInput(),
          evidence: incomplete,
        }),
      ).toThrow("evidence");
      const contract = validContract();
      const tampered = validateCodeDelivery({ ...contract, evidence: incomplete });
      expect(tampered.ok).toBe(false);
      if (!tampered.ok) expect(tampered.reasons).toContain("evidence-corrupt");
    }
  });
});
