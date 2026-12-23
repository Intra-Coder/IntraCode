import { describe, expect, test } from "bun:test";
import {
  DEFAULT_RUN_CONTEXT_MAX_BYTES,
  RUN_CONTEXT_VERSION,
  SUPPORTED_RUN_CONTEXT_VERSIONS,
  RunContextError,
  buildRunContext,
  isActiveRunStatus,
  isRunLineageKind,
  isTerminalRunStatus,
  matchesRunContext,
  matchesRunContextExecutionSnapshot,
  runContextChecksum,
  serializeRunContext,
  validateRunContext,
  verifyRunContext,
  type RunContextInput,
} from "../index";

const runId = "11111111-1111-4111-8111-111111111111";
const previousRunId = "22222222-2222-4222-8222-222222222222";

function sampleInput(): RunContextInput {
  return {
    run: {
      id: runId,
      task: "explore",
      ticketRef: "TICKET-1",
      prompt: "Investigue o fluxo de entrega.",
      createdAt: "2026-12-17T12:00:00.000Z",
    },
    project: {
      id: "fixture",
      name: "Fixture",
      baseBranch: "dev",
      policy: {
        autonomy: 0,
        allowedModels: ["opencode-go/model-b#low", "opencode-go/model-a#low"],
        maxAttempts: 2,
        budget: 99,
      },
    },
    base: {
      ref: "refs/remotes/origin/dev",
      commit: "a".repeat(40),
    },
    requirements: {
      diskMb: 1024,
      memoryMb: 512,
      cpuCores: 1,
      sharedResources: ["port:5432", "db", "port:5432"],
    },
    attempts: [
      {
        attempt: 2,
        model: "opencode-go/model-b",
        effort: "low",
        outcome: "failed",
        fallbackReason: "timeout",
      },
      {
        attempt: 1,
        model: "opencode-go/model-a",
        effort: "low",
        outcome: "failed",
        fallbackReason: "quota",
      },
    ],
    artifacts: [
      {
        kind: "run-summary",
        path: "run-summary.json",
        checksum: "c".repeat(64),
      },
      {
        kind: "report",
        path: "deliverable.md",
        checksum: "b".repeat(64),
      },
      {
        kind: "run-context",
        path: "run-context.json",
        checksum: "d".repeat(64),
      },
    ],
    delivery: {
      state: "persisted",
      proof: {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: false,
        bundlePersisted: false,
      },
    },
    cleanup: {
      state: "cleaned",
      worktreeRemoved: true,
      reasons: ["safe", "safe"],
    },
    previousRun: {
      runId: previousRunId,
      lineageKind: "retry",
      status: "blocked",
      contextVersion: 1,
      contextChecksum: "e".repeat(64),
      baseCommit: null,
      deliveryState: "blocked",
      cleanupState: "unknown",
      artifactChecksums: [
        { kind: "report", checksum: "f".repeat(64) },
        { kind: "report", checksum: "f".repeat(64) },
      ],
    },
  };
}

describe("run context schema", () => {
  test("declares version 1 and a valid default size limit", () => {
    expect(RUN_CONTEXT_VERSION).toBe(1);
    expect(SUPPORTED_RUN_CONTEXT_VERSIONS).toEqual([1]);
    expect(DEFAULT_RUN_CONTEXT_MAX_BYTES).toBeGreaterThan(1024);
  });

  test("builds a delimited versioned context with all required facts", () => {
    const context = buildRunContext(sampleInput());
    expect(context.version).toBe(1);
    expect(context.kind).toBe("run-context");
    expect(context.run.id).toBe(runId);
    expect(context.run.task).toBe("explore");
    expect(context.run.ticketRef).toBe("TICKET-1");
    expect(context.run.prompt).toBe("Investigue o fluxo de entrega.");
    expect(context.project.id).toBe("fixture");
    expect(context.project.baseBranch).toBe("dev");
    expect(context.project.policySummary).toEqual({
      autonomy: 0,
      allowedModels: ["opencode-go/model-a#low", "opencode-go/model-b#low"],
      maxAttempts: 2,
    });
    expect(context.base).toEqual({
      ref: "refs/remotes/origin/dev",
      commit: "a".repeat(40),
    });
    expect(context.requirements.sharedResources).toEqual(["db", "port:5432"]);
    expect(context.attempts.map((attempt) => attempt.attempt)).toEqual([1, 2]);
    expect(context.artifacts).toEqual([
      {
        kind: "report",
        path: "deliverable.md",
        checksum: "b".repeat(64),
      },
      {
        kind: "run-summary",
        path: "run-summary.json",
        checksum: "c".repeat(64),
      },
    ]);
    expect(context.delivery.state).toBe("persisted");
    expect(context.delivery.requiredArtifacts).toEqual([
      "report",
      "run-summary",
    ]);
    expect(context.cleanup.state).toBe("cleaned");
    expect(context.cleanup.worktreeRemoved).toBe(true);
    expect(context.cleanup.reasons).toEqual(["safe"]);
    expect(context.recovery.references).toEqual([
      {
        kind: "artifact",
        artifactKind: "report",
        checksum: "b".repeat(64),
        path: "deliverable.md",
      },
      {
        kind: "artifact",
        artifactKind: "run-summary",
        checksum: "c".repeat(64),
        path: "run-summary.json",
      },
    ]);
    expect(context.previousRun?.runId).toBe(previousRunId);
    expect(context.previousRun?.lineageKind).toBe("retry");
    expect(context.previousRun?.artifactChecksums).toEqual([
      { kind: "report", checksum: "f".repeat(64) },
    ]);
    expect(context.truncated).toEqual({ fields: [] });
    expect(validateRunContext(context).ok).toBe(true);
  });

  test("serializes deterministically regardless of input array and key order", () => {
    const first = sampleInput();
    const second = sampleInput();
    second.project.policy = {
      maxAttempts: 2,
      allowedModels: ["opencode-go/model-a#low", "opencode-go/model-b#low"],
      autonomy: 0,
    };
    second.requirements.sharedResources = ["db", "port:5432"];
    second.attempts = [...(second.attempts ?? [])].reverse();
    second.artifacts = [...(second.artifacts ?? [])].reverse();
    second.cleanup = { ...second.cleanup, reasons: ["safe"] };
    second.previousRun = {
      ...second.previousRun!,
      artifactChecksums: [{ kind: "report", checksum: "f".repeat(64) }],
    };
    second.recovery = { references: [] };
    const serializedFirst = serializeRunContext(buildRunContext(first));
    const serializedSecond = serializeRunContext(buildRunContext(second));
    expect(serializedSecond).toBe(serializedFirst);
    expect(runContextChecksum(serializedSecond)).toBe(
      runContextChecksum(serializedFirst),
    );
    expect(runContextChecksum(serializedFirst)).toMatch(/^[a-f0-9]{64}$/);
  });

  test("changes checksum when a semantic fact changes", () => {
    const base = buildRunContext(sampleInput());
    const changed = buildRunContext({
      ...sampleInput(),
      run: { ...sampleInput().run, prompt: "Outro pedido." },
    });
    expect(runContextChecksum(serializeRunContext(changed))).not.toBe(
      runContextChecksum(serializeRunContext(base)),
    );
  });

  test("validates unknown versions explicitly", () => {
    const context = buildRunContext(sampleInput());
    const future = { ...context, version: 99 };
    const result = validateRunContext(future);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("unsupported-version");
  });

  test("sorts canonical arrays by Unicode code point", () => {
    const input = sampleInput();
    input.requirements.sharedResources = ["\u{10000}", "\uFFFF"];
    input.project.policy = {
      ...input.project.policy,
      allowedModels: ["\u{10000}", "\uFFFF"],
    };
    const context = buildRunContext(input);
    expect(context.requirements.sharedResources).toEqual(["\uFFFF", "\u{10000}"]);
    expect(context.project.policySummary.allowedModels).toEqual([
      "\uFFFF",
      "\u{10000}",
    ]);
  });
});

describe("run context forbidden content", () => {
  test("rejects secret values without echoing them", () => {
    const secrets = [
      "Authorization: Bearer abcdefghijklmnop1234",
      "API_KEY=supersecretvalue123456",
      "-----BEGIN OPENSSH PRIVATE KEY-----",
      "sk-live-abcdefghijklmnopqrstuvwx",
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    ];
    for (const secret of secrets) {
      let error: unknown;
      try {
        buildRunContext({
          ...sampleInput(),
          run: { ...sampleInput().run, prompt: secret },
        });
      } catch (caught) {
        error = caught;
      }
      expect(error).toBeInstanceOf(RunContextError);
      expect((error as RunContextError).reason).toBe("forbidden-content");
      expect(
        `${(error as Error).message} ${(error as RunContextError).details.join(" ")}`,
      ).not.toContain(secret);
    }
  });

  test("construction only reads allowlisted fields", () => {
    const input = sampleInput();
    const injected = input as RunContextInput & Record<string, unknown>;
    injected.transcript = "full transcript with secret material";
    injected.env = { API_KEY: "sk-live-abcdefghijklmnopqrstuvwx" };
    injected.run = {
      ...input.run,
      reasoning: "private chain of thought",
      sessionId: "sess-123",
    } as typeof input.run;
    input.project.policy = {
      ...(input.project.policy ?? {}),
      apiKey: "sk-live-abcdefghijklmnopqrstuvwx",
      budget: 99,
    };
    const context = buildRunContext(input);
    const serialized = serializeRunContext(context);
    expect(serialized).not.toContain("transcript");
    expect(serialized).not.toContain("reasoning");
    expect(serialized).not.toContain("sessionId");
    expect(serialized).not.toContain("sk-live");
    expect(serialized).not.toContain("budget");
    expect(serialized).not.toContain("API_KEY");
  });

  test("validation rejects forbidden keys and values fail-closed", () => {
    const context = buildRunContext(sampleInput());
    const withKey = {
      ...context,
      run: { ...context.run, reasoning: "private" },
    };
    const keyResult = validateRunContext(withKey);
    expect(keyResult.ok).toBe(false);
    if (!keyResult.ok) {
      expect(keyResult.reason).toBe("forbidden-content");
      expect(JSON.stringify(keyResult)).not.toContain("private");
    }
    const withSecret = {
      ...context,
      run: { ...context.run, prompt: "Bearer topsecretvalue12345" },
    };
    const valueResult = validateRunContext(withSecret);
    expect(valueResult.ok).toBe(false);
    if (!valueResult.ok) {
      expect(valueResult.reason).toBe("forbidden-content");
      expect(JSON.stringify(valueResult)).not.toContain(
        "topsecretvalue12345",
      );
    }
  });

  test("validation rejects missing, malformed and extra fields", () => {
    const context = buildRunContext(sampleInput());
    const missing = { ...context } as Record<string, unknown>;
    delete missing.recovery;
    const missingResult = validateRunContext(missing);
    expect(missingResult.ok).toBe(false);
    if (!missingResult.ok) expect(missingResult.reason).toBe("missing-field");

    const badCommit = {
      ...context,
      base: { ...context.base, commit: "not-a-commit" },
    };
    const commitResult = validateRunContext(badCommit);
    expect(commitResult.ok).toBe(false);
    if (!commitResult.ok) expect(commitResult.reason).toBe("invalid");

    const selfArtifact = {
      ...context,
      artifacts: [
        ...context.artifacts,
        {
          kind: "run-context",
          path: "run-context.json",
          checksum: "a".repeat(64),
        },
      ],
    };
    expect(validateRunContext(selfArtifact).ok).toBe(false);

    const extra = { ...context, unexpected: true };
    expect(validateRunContext(extra).ok).toBe(false);
  });
});

describe("run context compatibility and verification", () => {
  test("accepts known version strings and rejects future versions", () => {
    const content = serializeRunContext(buildRunContext(sampleInput()));
    expect(validateRunContext(content).ok).toBe(true);
    const future = JSON.parse(content);
    future.version = 2;
    const futureResult = validateRunContext(JSON.stringify(future));
    expect(futureResult.ok).toBe(false);
    if (!futureResult.ok) expect(futureResult.reason).toBe("unsupported-version");
    expect(validateRunContext("{").ok).toBe(false);
  });

  test("verify checks checksum before schema", () => {
    const content = serializeRunContext(buildRunContext(sampleInput()));
    const checksum = runContextChecksum(content);
    expect(verifyRunContext(content, checksum).ok).toBe(true);
    const tampered = content.replace("Investigue", "Altere");
    const tamperedResult = verifyRunContext(tampered, checksum);
    expect(tamperedResult.ok).toBe(false);
    if (!tamperedResult.ok) expect(tamperedResult.reason).toBe("checksum-mismatch");
  });

  test("rejects non-canonical serialization even with a matching checksum", () => {
    const content = serializeRunContext(buildRunContext(sampleInput()));
    const parsed = JSON.parse(content) as RunContextInput & {
      requirements: { sharedResources: string[] };
    };
    const reordered = JSON.stringify(
      {
        ...parsed,
        requirements: {
          ...parsed.requirements,
          sharedResources: [...parsed.requirements.sharedResources].reverse(),
        },
      },
      null,
      2,
    );
    const result = validateRunContext(reordered);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toBe("invalid");
    const verified = verifyRunContext(reordered, runContextChecksum(reordered));
    expect(verified.ok).toBe(false);
    if (!verified.ok) expect(verified.reason).toBe("invalid");
  });

  test("declares lineage kinds and rejects recursive previous context", () => {
    expect(isRunLineageKind("retry")).toBe(true);
    expect(isRunLineageKind("human-response")).toBe(true);
    expect(isRunLineageKind("other")).toBe(false);
    const input = sampleInput();
    const context = buildRunContext({
      ...input,
      previousRun: {
        ...input.previousRun!,
        contextVersion: null,
        contextChecksum: null,
        artifactChecksums: [],
      },
    });
    expect(context.previousRun?.contextVersion).toBeNull();
    expect(validateRunContext(context).ok).toBe(true);
    const recursive = {
      ...context,
      previousRun: {
        ...context.previousRun,
        content: "full previous context",
      },
    };
    expect(validateRunContext(recursive).ok).toBe(false);
  });
});

describe("run context size limit and truncation", () => {
  function largeAttempts(count: number) {
    return Array.from({ length: count }, (_, index) => ({
      attempt: index + 1,
      model: `opencode-go/model-${index}-${"x".repeat(80)}`,
      effort: "low",
      outcome: (index === count - 1 ? "selected" : "failed") as
        | "selected"
        | "failed",
      fallbackReason: index === count - 1 ? null : "timeout",
    }));
  }

  test("truncates only summarizable fields with explicit markers", () => {
    const input: RunContextInput = {
      ...sampleInput(),
      attempts: largeAttempts(25),
    };
    const full = buildRunContext(input);
    const limit = 2200;
    const truncated = buildRunContext(input, { maxBytes: limit });
    expect(truncated.truncated.fields).toContain("recovery.references");
    expect(truncated.truncated.fields).toContain("attempts");
    expect(truncated.truncated.fields).toEqual(
      [...truncated.truncated.fields].sort(),
    );
    expect(
      new TextEncoder().encode(serializeRunContext(truncated)).length,
    ).toBeLessThanOrEqual(limit);
    expect(truncated.attempts.length).toBeLessThan(full.attempts.length);
    expect(truncated.recovery.references).toEqual([]);
    expect(truncated.run).toEqual(full.run);
    expect(truncated.project).toEqual(full.project);
    expect(truncated.base).toEqual(full.base);
    expect(truncated.requirements).toEqual(full.requirements);
    expect(truncated.artifacts).toEqual(full.artifacts);
    expect(truncated.delivery).toEqual(full.delivery);
    expect(truncated.cleanup).toEqual(full.cleanup);
    expect(truncated.previousRun?.runId).toBe(full.previousRun?.runId);
    expect(truncated.previousRun?.contextChecksum).toBe(
      full.previousRun?.contextChecksum,
    );
    expect(truncated.previousRun?.artifactChecksums).toEqual([]);
    const serialized = serializeRunContext(truncated);
    expect(verifyRunContext(serialized, runContextChecksum(serialized)).ok).toBe(
      true,
    );
  });

  test("never truncates proof fields and fails when they exceed the limit", () => {
    const hugeArtifact = {
      kind: "report",
      path: "p".repeat(4000),
      checksum: "a".repeat(64),
    };
    let error: unknown;
    try {
      buildRunContext(
        { ...sampleInput(), artifacts: [hugeArtifact] },
        { maxBytes: 1000 },
      );
    } catch (caught) {
      error = caught;
    }
    expect(error).toBeInstanceOf(RunContextError);
    expect((error as RunContextError).reason).toBe("too-large");
    expect((error as Error).message).not.toContain("pppp");
  });

  test("matches only the deterministic reconstruction and rejects forged truncation", () => {
    const input: RunContextInput = {
      ...sampleInput(),
      attempts: largeAttempts(25),
    };
    const expected = buildRunContext(input);
    expect(matchesRunContext(expected, expected)).toBeTrue();
    const truncated = buildRunContext(input, { maxBytes: 2200 });
    expect(truncated.truncated.fields.length).toBeGreaterThan(0);
    expect(matchesRunContext(truncated, expected)).toBeFalse();
    expect(matchesRunContext(truncated, truncated)).toBeTrue();
    const forged = {
      ...expected,
      truncated: { fields: ["attempts" as const] },
    };
    expect(matchesRunContext(forged, expected)).toBeFalse();
  });

  test("execution snapshot matching allows only legitimate execution progress", () => {
    const initial = buildRunContext({
      ...sampleInput(),
      attempts: [],
      artifacts: [],
      delivery: { state: "pending", proof: null },
      cleanup: { state: "pending", worktreeRemoved: null },
    });
    const final = buildRunContext({
      ...sampleInput(),
      attempts: [
        {
          attempt: 1,
          model: "opencode-go/model-a",
          effort: "low",
          outcome: "succeeded",
          fallbackReason: null,
        },
      ],
      delivery: {
        state: "persisted",
        proof: {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      },
      cleanup: { state: "cleaned", worktreeRemoved: true },
    });
    expect(matchesRunContextExecutionSnapshot(initial, final)).toBeTrue();
    expect(
      matchesRunContextExecutionSnapshot(
        {
          ...initial,
          cleanup: { ...initial.cleanup, state: "cleaned", worktreeRemoved: true },
        },
        final,
      ),
    ).toBeFalse();
    expect(
      matchesRunContextExecutionSnapshot(
        {
          ...initial,
          artifacts: [
            { kind: "probe", path: "forged.txt", checksum: "a".repeat(64) },
          ],
        },
        final,
      ),
    ).toBeFalse();
  });

  test("run status helpers classify active and terminal states", () => {
    expect(isActiveRunStatus("queued")).toBeTrue();
    expect(isActiveRunStatus("running")).toBeTrue();
    expect(isTerminalRunStatus("blocked")).toBeTrue();
    expect(isTerminalRunStatus("succeeded")).toBeTrue();
    expect(isTerminalRunStatus("running")).toBeFalse();
  });
});
