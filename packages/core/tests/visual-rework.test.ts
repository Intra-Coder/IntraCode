import { describe, expect, test } from "bun:test";
import {
  mergeVisualFindingsIntoReviewDecision,
  visualFindingsToReviewFindings,
  type ReviewFinding,
  type VisualReviewFinding,
} from "../index";

const device = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};

const visualFinding: VisualReviewFinding = {
  severity: "high",
  referenceId: "reference-2",
  referenceVersion: 2,
  referenceChecksum: "e".repeat(64),
  device,
  scenario: "checkout com carrinho válido",
  deviation: "botão de pagamento ausente",
  evidence: `captura 640×480 sha256 ${"c".repeat(64)}`,
};

describe("visual findings become delimited rework findings", () => {
  test("maps reference, version, device, scenario, deviation and evidence into review findings", () => {
    const mapped = visualFindingsToReviewFindings([visualFinding]);
    expect(mapped).toEqual([
      {
        severity: "high",
        file: "visual:checkout com carrinho válido",
        line: null,
        description:
          "botão de pagamento ausente (referência reference-2 v2, dispositivo desktop-chrome 1440×900, cenário checkout com carrinho válido)",
        evidence: `captura 640×480 sha256 ${"c".repeat(64)}`,
      },
    ]);
  });

  test("merges visual findings into an approved or findings review without duplicates", () => {
    const mapped = visualFindingsToReviewFindings([visualFinding])[0]!;
    const existing: ReviewFinding = {
      severity: "high",
      file: "src/app.ts",
      line: 10,
      description: "code issue",
      evidence: "check output",
    };
    const approved = mergeVisualFindingsIntoReviewDecision({
      verdict: "approved",
      findings: [],
      visualFindings: [visualFinding],
    });
    expect(approved.verdict).toBe("findings");
    expect(approved.findings).toEqual([mapped]);

    const findings = mergeVisualFindingsIntoReviewDecision({
      verdict: "findings",
      findings: [existing, mapped],
      visualFindings: [visualFinding],
    });
    expect(findings.verdict).toBe("findings");
    expect(findings.findings).toEqual([existing, mapped]);

    const untouched = mergeVisualFindingsIntoReviewDecision({
      verdict: "approved",
      findings: [],
      visualFindings: [],
    });
    expect(untouched).toEqual({ verdict: "approved", findings: [] });
  });
});
