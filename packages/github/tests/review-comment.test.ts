import { describe, expect, test } from "bun:test";
import { parseReviewComment, renderReviewComment } from "../index";

const reviewRunId = "11111111-2222-4333-8444-555555555555";
const sourceRunId = "66666666-7777-4888-8999-aaaaaaaaaaaa";
const evaluatedCommit = "b".repeat(40);
const baseCommit = "a".repeat(40);
const baseRef = "refs/remotes/origin/dev";

describe("review verdict GitHub comment", () => {
  test("binds verdict, reviewer identity, checks, findings and evidence to the exact commit", () => {
    const body = renderReviewComment({
      reviewRunId,
      sourceRunId,
      status: "approved",
      verdict: "approved",
      baseRef,
      baseCommit,
      evaluatedCommit,
      diffChecksum: "d".repeat(64),
      reviewer: {
        runId: reviewRunId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "review/model#low",
      },
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: "e".repeat(64),
          durationMs: 4,
        },
      ],
      findings: [],
      evidence: [
        { kind: "diff", checksum: "d".repeat(64), bytes: 12 },
        { kind: "report", checksum: "f".repeat(64), bytes: 20 },
      ],
      orchestratorUrl: "http://127.0.0.1:4310/",
      rework: { attempt: 1, maxAttempts: 2 },
      knownSecrets: ["super-secret-token"],
    });
    expect(
      body.startsWith(
        `<!-- software-factory:review run=${reviewRunId} source=${sourceRunId} commit=${evaluatedCommit} -->`,
      ),
    ).toBe(true);
    expect(body).toContain("approved");
    expect(body).toContain(evaluatedCommit);
    expect(body).toContain(baseCommit);
    expect(body).toContain(baseRef);
    expect(body).toContain("review-runner");
    expect(body).toContain("review/model#low");
    expect(body).toContain("implemented-file");
    expect(body).toContain("Rework: tentativa 1/2");
    expect(body).toContain("diff");
    expect(body).toContain("f".repeat(64));
    expect(body).toContain(
      `http://127.0.0.1:4310/api/runs/${reviewRunId}`,
    );
    expect(body).not.toContain("super-secret-token");
    expect(parseReviewComment(body)).toEqual({
      reviewRunId,
      sourceRunId,
      evaluatedCommit,
    });
    expect(parseReviewComment("regular human comment")).toBeNull();
  });

  test("publishes structured findings without leaking private reasoning", () => {
    const body = renderReviewComment({
      reviewRunId,
      sourceRunId,
      status: "findings",
      verdict: "findings",
      baseRef,
      baseCommit,
      evaluatedCommit,
      diffChecksum: "d".repeat(64),
      reviewer: {
        runId: reviewRunId,
        runnerId: "review-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "review/model#low",
      },
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: "e".repeat(64),
          durationMs: 4,
        },
      ],
      findings: [
        {
          severity: "high",
          file: "src/app.ts",
          line: 10,
          description: "faltou validação",
          evidence: "teste determinístico falhou",
        },
      ],
      evidence: [{ kind: "diff", checksum: "d".repeat(64), bytes: 12 }],
      orchestratorUrl: "http://127.0.0.1:4310",
    });
    expect(body).toContain("findings");
    expect(body).toContain("high");
    expect(body).toContain("src/app.ts:10");
    expect(body).toContain("faltou validação");
    expect(body).toContain("teste determinístico falhou");
    expect(body).not.toContain("chain-of-thought");
  });
});
