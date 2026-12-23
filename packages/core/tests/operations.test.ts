import { describe, expect, test } from "bun:test";
import {
  AUTONOMY_LEVELS,
  CHANGE_NATURES,
  OPERATION_CATALOG,
  OPERATION_KINDS,
  buildOperationAudit,
  evaluateOperationPolicy,
  evaluateTaskAuthorization,
  minimumAutonomyForTask,
  resolveAutonomyLevel,
  validateAutonomyPolicy,
  validateOperationAudit,
  type OperationActor,
  type OperationAudit,
  sanitizeOperationValue,
} from "../index";

const actor: OperationActor = { id: "alice", surface: "api" };

function policy(overrides: Record<string, unknown> = {}) {
  return {
    autonomy: 2,
    allowedModels: ["provider/model#low"],
    ...overrides,
  };
}

describe("structured operation catalog", () => {
  test("declares every required operation with actor, input, policy, effect and result", () => {
    const required = [
      "create-trigger",
      "respond-to-blocked",
      "approve-decision",
      "reject-decision",
      "retry-blocked-run",
      "cancel-operation",
      "pause-implementations",
      "resume-implementations",
      "authorize-integration",
      "authorize-publication",
    ];
    expect(OPERATION_KINDS).toEqual(expect.arrayContaining(required));
    for (const kind of OPERATION_KINDS) {
      const definition = OPERATION_CATALOG[kind];
      expect(definition.kind).toBe(kind);
      expect(typeof definition.label).toBe("string");
      expect(definition.label.length).toBeGreaterThan(0);
      expect(definition.actor).toBe("human");
      expect(Array.isArray(definition.input.required)).toBe(true);
      expect(Array.isArray(definition.policies)).toBe(true);
      expect(definition.policies.length).toBeGreaterThan(0);
      expect(typeof definition.intendedEffect).toBe("string");
      expect(definition.intendedEffect.length).toBeGreaterThan(0);
      expect(Array.isArray(definition.resultFields)).toBe(true);
      expect(definition.resultFields.length).toBeGreaterThan(0);
      expect(definition.minimumAutonomy).toBeGreaterThanOrEqual(0);
      expect(definition.minimumAutonomy).toBeLessThanOrEqual(4);
    }
  });

  test("covers the autonomy table by task and operation level", () => {
    expect(AUTONOMY_LEVELS).toEqual([0, 1, 2, 3, 4]);
    expect(CHANGE_NATURES).toEqual(
      expect.arrayContaining(["read", "write", "integration", "publication"]),
    );
    expect(minimumAutonomyForTask("explore")).toBe(0);
    expect(minimumAutonomyForTask("implement")).toBe(1);
    expect(minimumAutonomyForTask("automated-review")).toBe(2);
    expect(OPERATION_CATALOG["authorize-integration"].minimumAutonomy).toBe(3);
    expect(OPERATION_CATALOG["authorize-publication"].minimumAutonomy).toBe(4);
    expect(OPERATION_CATALOG["authorize-integration"].requiresConfirmation).toBe(
      true,
    );
    expect(OPERATION_CATALOG["authorize-publication"].requiresConfirmation).toBe(
      true,
    );
  });

  test("declares the single retro proposal decision operation with explicit choice, reason and control autonomy", () => {
    const definition = OPERATION_CATALOG["decide-retro-proposal"];
    expect(definition).toBeDefined();
    expect(definition.kind).toBe("decide-retro-proposal");
    expect(definition.actor).toBe("human");
    expect(definition.input.required).toEqual(
      expect.arrayContaining(["proposalId", "decision", "reason"]),
    );
    expect(definition.input.choices?.decision).toEqual([
      "accept",
      "reject",
      "archive",
    ]);
    expect(definition.minimumAutonomy).toBe(2);
    expect(definition.changeNature).toBe("control");
    expect(definition.requiresConfirmation).toBe(false);
    expect(definition.irreversible).toBe(false);

    const input = {
      proposalId: "proposal-56",
      decision: "accept",
      reason: "human accepted the improvement",
    };
    const invalidDecision = evaluate({
      kind: "decide-retro-proposal",
      input: { ...input, decision: "approve" },
      policy: policy({ autonomy: 2 }),
    });
    expect(invalidDecision.decision).toBe("blocked");
    expect(invalidDecision.checks.input.ok).toBe(false);
    expect(invalidDecision.checks.input.reason).toContain("decision");

    const missingReason = evaluate({
      kind: "decide-retro-proposal",
      input: { proposalId: "proposal-56", decision: "reject", reason: " " },
      policy: policy({ autonomy: 2 }),
    });
    expect(missingReason.decision).toBe("blocked");
    expect(missingReason.checks.input.ok).toBe(false);

    const lowAutonomy = evaluate({
      kind: "decide-retro-proposal",
      input,
      policy: policy({ autonomy: 1 }),
      recommendation: {
        source: "model/decisions#v1",
        choice: "accept",
      },
    });
    expect(lowAutonomy.decision).toBe("blocked");
    expect(lowAutonomy.effectiveChoice).toBe("blocked");

    const accepted = evaluate({
      kind: "decide-retro-proposal",
      input,
      policy: policy({ autonomy: 2 }),
      recommendation: {
        source: "model/decisions#v1",
        choice: "reject",
      },
    });
    expect(accepted.decision).toBe("accepted");
    expect(accepted.effectiveChoice).toBe("decide-retro-proposal");
    expect(accepted.recommendation).toMatchObject({
      source: "model/decisions#v1",
      choice: "reject",
    });

    for (const decision of ["reject", "archive"] as const) {
      const resolved = evaluate({
        kind: "decide-retro-proposal",
        input: { ...input, decision },
        policy: policy({ autonomy: 2 }),
      });
      expect(resolved.decision).toBe("accepted");
    }
  });
});

describe("autonomy model per project, branch and change nature", () => {
  test("validates autonomy levels 0-4 and per-branch/nature overrides", () => {
    expect(validateAutonomyPolicy(policy())).toEqual([]);
    expect(
      validateAutonomyPolicy(
        policy({
          autonomyByBranch: { dev: 2, main: 0 },
          autonomyByChangeNature: { read: 0, write: 2 },
        }),
      ),
    ).toEqual([]);
    expect(validateAutonomyPolicy(policy({ autonomy: 5 }))[0]).toContain(
      "autonomy",
    );
    expect(validateAutonomyPolicy(policy({ autonomy: -1 }))[0]).toContain(
      "autonomy",
    );
    expect(
      validateAutonomyPolicy(policy({ autonomyByBranch: { dev: 9 } }))[0],
    ).toContain("autonomyByBranch");
    expect(
      validateAutonomyPolicy(
        policy({ autonomyByChangeNature: { deploy: 2 } }),
      )[0],
    ).toContain("autonomyByChangeNature");
  });

  test("resolves the effective ceiling from project baseline, branch and nature", () => {
    expect(
      resolveAutonomyLevel(policy({ autonomy: 3 }), {
        branch: "dev",
        changeNature: "write",
      }).level,
    ).toBe(3);
    expect(
      resolveAutonomyLevel(
        policy({
          autonomy: 3,
          autonomyByBranch: { dev: 2, main: 0 },
          autonomyByChangeNature: { read: 0, write: 3, integration: 3 },
        }),
        { branch: "dev", changeNature: "write" },
      ).level,
    ).toBe(2);
    expect(
      resolveAutonomyLevel(
        policy({
          autonomy: 3,
          autonomyByBranch: { dev: 3, main: 0 },
          autonomyByChangeNature: { read: 0, write: 3 },
        }),
        { branch: "main", changeNature: "write" },
      ).level,
    ).toBe(0);
    expect(
      resolveAutonomyLevel(
        policy({
          autonomy: 3,
          autonomyByChangeNature: { read: 0, write: 3 },
        }),
        { branch: "refs/remotes/origin/dev", changeNature: "read" },
      ).level,
    ).toBe(0);
  });

  test("Task authorization honors branch and change-nature autonomy restrictions", () => {
    const branchDenied = evaluateTaskAuthorization({
      task: "implement",
      policy: policy({
        autonomy: 4,
        autonomyByBranch: { dev: 0 },
      }),
      base: "dev",
    });
    expect(branchDenied.authorized).toBe(false);
    expect(branchDenied.checks.policy).toEqual({
      ok: false,
      reason: "insufficient autonomy",
    });
    const natureDenied = evaluateTaskAuthorization({
      task: "implement",
      policy: policy({
        autonomy: 4,
        autonomyByChangeNature: { write: 0 },
      }),
      base: "dev",
      restoration: undefined,
    });
    expect(natureDenied.checks.policy.ok).toBe(false);
    const allowed = evaluateTaskAuthorization({
      task: "automated-review",
      policy: policy({
        autonomy: 2,
        autonomyByChangeNature: { read: 2 },
      }),
      base: "dev",
    });
    expect(allowed.checks.policy.ok).toBe(true);
  });
});

function evaluate(
  input: Omit<
    Parameters<typeof evaluateOperationPolicy>[0],
    "actor" | "projectId" | "policy" | "branch"
  > & {
    actor?: Parameters<typeof evaluateOperationPolicy>[0]["actor"];
    projectId?: string;
    policy?: Record<string, unknown>;
    branch?: string;
  },
) {
  return evaluateOperationPolicy({
    actor,
    projectId: "fixture",
    policy: policy(),
    branch: "dev",
    ...input,
  });
}

describe("operation policy decisions", () => {
  test("returns accepted for an operation whose task, branch and nature fit", () => {
    const result = evaluate({
      kind: "create-trigger",
      task: "explore",
      input: { task: "explore", ticketRef: "TICKET-1" },
      policy: policy({ autonomy: 0 }),
    });
    expect(result.decision).toBe("accepted");
    expect(result.effectiveChoice).toBe("create-trigger");
    expect(result.requiredAutonomy).toBe(0);
    expect(result.definition.intendedEffect).toContain("Trigger");
    expect(result.policies.map((entry) => entry.name)).toEqual(
      expect.arrayContaining(["autonomy", "branch", "changeNature", "input"]),
    );
    expect(result.checks.autonomy.ok).toBe(true);
    expect(result.checks.actor.ok).toBe(true);
    expect(result.checks.input.ok).toBe(true);
    expect(result.result.status).toBe("accepted");
    expect(result.cleanup.status).toBe("not-required");
  });

  test("blocks tasks and operations below the required autonomy level 0-4", () => {
    const blockedImplement = evaluate({
      kind: "create-trigger",
      task: "implement",
      input: { task: "implement", ticketRef: "TICKET-2" },
      policy: policy({ autonomy: 0 }),
    });
    expect(blockedImplement.decision).toBe("blocked");
    expect(blockedImplement.effectiveChoice).toBe("blocked");
    expect(blockedImplement.requiredAutonomy).toBe(1);
    expect(blockedImplement.checks.autonomy.ok).toBe(false);
    expect(blockedImplement.reasons.join("; ")).toContain(
      "insufficient autonomy",
    );

    const blockedReview = evaluate({
      kind: "create-trigger",
      task: "automated-review",
      input: { task: "automated-review", ticketRef: "TICKET-3" },
      policy: policy({ autonomy: 1 }),
    });
    expect(blockedReview.decision).toBe("blocked");
    expect(blockedReview.requiredAutonomy).toBe(2);

    const acceptedImplement = evaluate({
      kind: "create-trigger",
      task: "implement",
      input: { task: "implement", ticketRef: "TICKET-2" },
      policy: policy({ autonomy: 1 }),
    });
    expect(acceptedImplement.decision).toBe("accepted");
  });

  test("distinguishes blocked, requires-confirmation and accepted for privileged operations", () => {
    const integrationLevel2 = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1" },
      policy: policy({ autonomy: 2 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(integrationLevel2.decision).toBe("blocked");
    expect(integrationLevel2.requiredAutonomy).toBe(3);

    const integrationUnconfirmed = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1" },
      policy: policy({ autonomy: 3 }),
    });
    expect(integrationUnconfirmed.decision).toBe("requires-confirmation");
    expect(integrationUnconfirmed.checks.confirmation.required).toBe(true);
    expect(integrationUnconfirmed.checks.confirmation.confirmed).toBe(false);

    const integrationConfirmed = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1" },
      policy: policy({ autonomy: 3 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(integrationConfirmed.decision).toBe("accepted");
    expect(integrationConfirmed.effectiveChoice).toBe(
      "authorize-integration",
    );

    const publicationLevel3 = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "staging" },
      policy: policy({ autonomy: 3 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(publicationLevel3.decision).toBe("blocked");
    expect(publicationLevel3.requiredAutonomy).toBe(4);

    const publicationUnconfirmed = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "staging" },
      policy: policy({ autonomy: 4 }),
    });
    expect(publicationUnconfirmed.decision).toBe("requires-confirmation");

    const publicationConfirmed = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "staging" },
      policy: policy({ autonomy: 4 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(publicationConfirmed.decision).toBe("accepted");

    const pauseUnconfirmed = evaluate({
      kind: "pause-implementations",
      input: { reason: "drain review queue" },
      policy: policy({ autonomy: 2 }),
    });
    expect(pauseUnconfirmed.decision).toBe("requires-confirmation");
    const pauseConfirmed = evaluate({
      kind: "pause-implementations",
      input: { reason: "drain review queue" },
      policy: policy({ autonomy: 2 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(pauseConfirmed.decision).toBe("accepted");
  });

  test("always refuses dev to main promotion and disallowed branch or change nature", () => {
    const promotion = evaluate({
      kind: "promote-dev-to-main",
      input: { reason: "release" },
      policy: policy({ autonomy: 4 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(promotion.decision).toBe("blocked");
    expect(promotion.reasons.join("; ")).toContain("never automated");

    const mainBranch = evaluate({
      kind: "create-trigger",
      task: "explore",
      input: { task: "explore", ticketRef: "T-9" },
      policy: policy({ autonomy: 4 }),
      branch: "main",
    });
    expect(mainBranch.decision).toBe("blocked");
    expect(mainBranch.checks.branch.ok).toBe(false);
    expect(mainBranch.reasons.join("; ")).toContain(
      "local pilot only permits dev",
    );

    const natureDenied = evaluate({
      kind: "create-trigger",
      task: "implement",
      input: { task: "implement", ticketRef: "T-10" },
      policy: policy({
        autonomy: 4,
        allowedChangeNatures: ["read"],
      }),
    });
    expect(natureDenied.decision).toBe("blocked");
    expect(natureDenied.checks.changeNature.ok).toBe(false);
    expect(natureDenied.reasons).toContain("change nature not allowed");

    const branchOverrideDenied = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1" },
      policy: policy({
        autonomy: 4,
        autonomyByBranch: { dev: 2 },
      }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(branchOverrideDenied.decision).toBe("blocked");
    expect(branchOverrideDenied.requiredAutonomy).toBe(3);
  });

  test("requires structured confirmation with a non-empty sanitized by", () => {
    const base = {
      kind: "pause-implementations" as const,
      input: { reason: "drain review queue" },
      policy: policy({ autonomy: 2 }),
    };
    const booleanConfirmation = evaluate({
      ...base,
      confirmation: true as unknown as { confirmed: true; by: string },
    });
    expect(booleanConfirmation.decision).toBe("requires-confirmation");
    expect(booleanConfirmation.checks.confirmation.ok).toBe(false);
    expect(booleanConfirmation.checks.confirmation.confirmed).toBe(false);
    expect(booleanConfirmation.checks.confirmation.details.confirmedBy).toBeNull();

    const missingBy = evaluate({
      ...base,
      confirmation: { confirmed: true },
    });
    expect(missingBy.decision).toBe("requires-confirmation");
    expect(missingBy.checks.confirmation.reason).toContain("by");

    const blankBy = evaluate({
      ...base,
      confirmation: { confirmed: true, by: "   " },
    });
    expect(blankBy.decision).toBe("requires-confirmation");

    const secretBy = evaluate({
      ...base,
      confirmation: { confirmed: true, by: "token-123" },
      knownSecrets: ["token-123"],
    });
    expect(secretBy.decision).toBe("accepted");
    expect(secretBy.checks.confirmation.details.confirmedBy).toBe(
      "[redacted]",
    );
    const audit = buildOperationAudit(secretBy, {
      knownSecrets: ["token-123"],
    });
    expect(
      audit.policies.find((entry) => entry.name === "confirmation")?.details
        .confirmedBy,
    ).toBe("[redacted]");
    expect(JSON.stringify(audit)).not.toContain("token-123");
  });

  test("keeps the persisted run task authoritative over caller input task", () => {
    const mismatch = evaluate({
      kind: "respond-to-blocked",
      input: {
        runId: "run-1",
        reason: "continue",
        content: { summary: "continue" },
        task: "explore",
      },
      task: "automated-review",
      policy: policy({ autonomy: 2 }),
    });
    expect(mismatch.decision).toBe("blocked");
    expect(mismatch.task).toBe("automated-review");
    expect(mismatch.requiredAutonomy).toBe(2);
    expect(mismatch.checks.input.ok).toBe(false);
    expect(mismatch.reasons.join("; ")).toContain(
      "task does not match persisted run task",
    );
    expect(mismatch.changeNature).toBe("read");

    const persistedWins = evaluate({
      kind: "retry-blocked-run",
      input: { runId: "run-1" },
      task: "automated-review",
      policy: policy({ autonomy: 1 }),
    });
    expect(persistedWins.decision).toBe("blocked");
    expect(persistedWins.requiredAutonomy).toBe(2);
    expect(persistedWins.task).toBe("automated-review");

    const mismatchedRead = evaluate({
      kind: "retry-blocked-run",
      input: { runId: "run-1", task: "explore" },
      task: "implement",
      policy: policy({
        autonomy: 2,
        allowedChangeNatures: ["read"],
      }),
    });
    expect(mismatchedRead.decision).toBe("blocked");
    expect(
      mismatchedRead.reasons.join("; "),
    ).toContain("task does not match persisted run task");
    expect(
      mismatchedRead.checks.changeNature.details.changeNature,
    ).toBe("write");
  });

  test("validates actor and input and reports missing required fields", () => {
    const missingInput = evaluate({
      kind: "create-trigger",
      input: { task: "explore" },
      policy: policy({ autonomy: 0 }),
    });
    expect(missingInput.decision).toBe("blocked");
    expect(missingInput.checks.input.ok).toBe(false);
    expect(missingInput.checks.input.reason).toContain("ticketRef");

    const invalidTask = evaluate({
      kind: "create-trigger",
      input: { task: "unknown-task", ticketRef: "T-1" },
    });
    expect(invalidTask.decision).toBe("blocked");
    expect(invalidTask.checks.input.reason).toContain("task");

    const missingActor = evaluate({
      kind: "create-trigger",
      input: { task: "explore", ticketRef: "T-1" },
      actor: { id: "" },
    });
    expect(missingActor.decision).toBe("blocked");
    expect(missingActor.checks.actor.ok).toBe(false);
  });

  test("requires reason and structured content for a human response and rejects free text", () => {
    const missingReason = evaluate({
      kind: "respond-to-blocked",
      input: { runId: "run-1", content: { summary: "continue" } },
      task: "implement",
      policy: policy({ autonomy: 2 }),
    });
    expect(missingReason.decision).toBe("blocked");
    expect(missingReason.checks.input.ok).toBe(false);
    expect(missingReason.reasons.join("; ")).toContain("reason");

    const freeTextContent = evaluate({
      kind: "respond-to-blocked",
      input: { runId: "run-1", reason: "continue", content: "free text" },
      task: "implement",
      policy: policy({ autonomy: 2 }),
    });
    expect(freeTextContent.decision).toBe("blocked");
    expect(freeTextContent.checks.input.ok).toBe(false);
    expect(freeTextContent.reasons.join("; ")).toContain("content");

    const emptyContent = evaluate({
      kind: "respond-to-blocked",
      input: { runId: "run-1", reason: "continue", content: {} },
      task: "implement",
      policy: policy({ autonomy: 2 }),
    });
    expect(emptyContent.decision).toBe("blocked");

    const structured = evaluate({
      kind: "respond-to-blocked",
      input: {
        runId: "run-1",
        reason: "continue",
        content: { summary: "continue", checks: ["read report"] },
      },
      task: "implement",
      policy: policy({ autonomy: 2 }),
    });
    expect(structured.decision).toBe("accepted");
    expect(structured.effectiveChoice).toBe("respond-to-blocked");
  });

  test("requires reason for approve, reject and cancel with effective choice separate from recommendation", () => {
    for (const kind of [
      "approve-decision",
      "reject-decision",
      "cancel-operation",
    ] as const) {
      const input =
        kind === "cancel-operation"
          ? { operationId: "operation-1" }
          : { decisionId: "operation:operation-1" };
      const missingReason = evaluate({
        kind,
        input,
        policy: policy({ autonomy: 2 }),
        confirmation: { confirmed: true, by: "alice" },
      });
      expect(missingReason.decision).toBe("blocked");
      expect(missingReason.checks.input.ok).toBe(false);
      expect(missingReason.reasons.join("; ")).toContain("reason");
    }

    const recommendation = {
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "model disagrees",
    };
    const approved = evaluate({
      kind: "approve-decision",
      input: { decisionId: "operation:operation-1", reason: "operator accepts" },
      policy: policy({ autonomy: 2 }),
      recommendation,
    });
    expect(approved.decision).toBe("accepted");
    expect(approved.recommendation).toEqual(recommendation);
    expect(approved.effectiveChoice).toBe("approve-decision");
    expect(approved.effectiveChoice).not.toBe(approved.recommendation?.choice);
  });

  test("records a recommendation without letting it authorize an effect", () => {
    const recommendation = {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: "looks safe",
    };
    const blocked = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "production" },
      policy: policy({ autonomy: 1 }),
      confirmation: { confirmed: true, by: "alice" },
      recommendation,
    });
    expect(blocked.decision).toBe("blocked");
    expect(blocked.recommendation).toEqual(recommendation);
    expect(blocked.effectiveChoice).toBe("blocked");
    expect(blocked.recommendation?.choice).not.toBe(blocked.effectiveChoice);
    expect(blocked.alternatives.find((entry) => entry.selected)?.option).toBe(
      blocked.decision,
    );
  });

  test("requires level 4 and an authorized environment for publication", () => {
    const blockedAtLevel3 = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "staging" },
      policy: policy({ autonomy: 3 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(blockedAtLevel3.decision).toBe("blocked");
    expect(blockedAtLevel3.requiredAutonomy).toBe(4);
    expect(blockedAtLevel3.reasons.join("; ")).toContain(
      "insufficient autonomy: requires level 4",
    );
    expect(blockedAtLevel3.checks.autonomy).toMatchObject({
      ok: false,
      required: 4,
      effective: 3,
    });

    const defaultStaging = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "staging" },
      policy: policy({ autonomy: 4 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(defaultStaging.decision).toBe("accepted");
    expect(defaultStaging.checks.environment).toMatchObject({
      ok: true,
      reason: null,
      details: { environment: "staging", allowedEnvironments: ["staging"] },
    });
    expect(
      defaultStaging.policies.find((entry) => entry.name === "environment"),
    ).toMatchObject({ ok: true });

    const unauthorized = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "production" },
      policy: policy({ autonomy: 4 }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(unauthorized.decision).toBe("blocked");
    expect(unauthorized.reasons.join("; ")).toContain(
      "environment not authorized: production",
    );
    expect(unauthorized.checks.environment).toMatchObject({
      ok: false,
      reason: "environment not authorized: production",
      details: { environment: "production", allowedEnvironments: ["staging"] },
    });
    expect(unauthorized.effectiveChoice).toBe("blocked");
    const audit = buildOperationAudit(unauthorized);
    expect(validateOperationAudit(audit)).toEqual({ ok: true, errors: [] });
    expect(
      audit.policies.find((entry) => entry.name === "environment"),
    ).toMatchObject({ ok: false });

    const explicitProduction = evaluate({
      kind: "authorize-publication",
      input: { runId: "run-1", environment: "production" },
      policy: policy({
        autonomy: 4,
        allowedEnvironments: ["staging", "production"],
      }),
      confirmation: { confirmed: true, by: "alice" },
    });
    expect(explicitProduction.decision).toBe("accepted");
    expect(explicitProduction.checks.environment).toMatchObject({
      ok: true,
      details: {
        environment: "production",
        allowedEnvironments: ["staging", "production"],
      },
    });

    expect(
      validateAutonomyPolicy(
        policy({ autonomy: 4, allowedEnvironments: ["staging"] }),
      ),
    ).toEqual([]);
    expect(
      validateAutonomyPolicy(
        policy({ autonomy: 4, allowedEnvironments: [] }),
      )[0],
    ).toContain("allowedEnvironments");
    expect(
      validateAutonomyPolicy(
        policy({ autonomy: 4, allowedEnvironments: [42] }),
      )[0],
    ).toContain("allowedEnvironments");
  });

  test("blocks authorized integration when current validation evidence is missing or stale", () => {
    const blocked = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1", reason: "merge validated candidate" },
      policy: policy({ autonomy: 3 }),
      confirmation: { confirmed: true, by: "alice" },
      evidence: {
        ok: false,
        reason: "stale-proof",
        details: {
          reasons: ["stale-proof"],
          requiredAction: "new-execution",
        },
      },
    });
    expect(blocked.decision).toBe("blocked");
    expect(blocked.effectiveChoice).toBe("blocked");
    expect(blocked.reasons).toContain("stale-proof");
    expect(blocked.checks.evidence?.ok).toBe(false);
    expect(blocked.checks.evidence?.reason).toBe("stale-proof");
    expect(blocked.policies.find((entry) => entry.name === "evidence")).toMatchObject({
      ok: false,
      reason: "stale-proof",
      details: { reasons: ["stale-proof"] },
    });
    expect(
      blocked.alternatives.find((entry) => entry.selected)?.option,
    ).toBe("blocked");
    const audit = buildOperationAudit(blocked);
    expect(validateOperationAudit(audit)).toEqual({ ok: true, errors: [] });
    expect(audit.policies.some((entry) => entry.name === "evidence")).toBe(true);

    const accepted = evaluate({
      kind: "authorize-integration",
      input: { runId: "run-1", reason: "merge validated candidate" },
      policy: policy({ autonomy: 3 }),
      confirmation: { confirmed: true, by: "alice" },
      evidence: { ok: true, reason: null, details: { validationRunId: "v-1" } },
    });
    expect(accepted.decision).toBe("accepted");
    expect(accepted.checks.evidence?.ok).toBe(true);
    expect(accepted.policies.find((entry) => entry.name === "evidence")?.ok).toBe(
      true,
    );
  });

  test("applies the level 0-4 table and confirmation requirement to every catalog operation", () => {
    const inputs: Record<string, Record<string, unknown>> = {
      "create-trigger": { task: "explore", ticketRef: "T-1" },
      "respond-to-blocked": {
        runId: "run-1",
        reason: "operator answer",
        content: { summary: "structured content" },
      },
      "approve-decision": { decisionId: "decision-1", reason: "approved" },
      "reject-decision": { decisionId: "decision-1", reason: "rejected" },
      "retry-blocked-run": { runId: "run-1" },
      "cancel-operation": { operationId: "operation-1", reason: "cancelled" },
      "pause-implementations": { reason: "drain review queue" },
      "resume-implementations": { reason: "queue drained" },
      "authorize-integration": { runId: "run-1", reason: "validated" },
      "authorize-publication": {
        runId: "run-1",
        environment: "staging",
        reason: "accepted",
      },
      "promote-dev-to-main": { reason: "manual release" },
      "decide-retro-proposal": {
        proposalId: "proposal-1",
        decision: "accept",
        reason: "accepted by human",
      },
      "set-work-dependency": {
        blocked: "issue:acme/shop#2",
        blocker: "issue:acme/shop#1",
        reason: "needs its API",
      },
      "set-work-completion": {
        ref: "issue:acme/shop#1",
        reason: "merged by hand",
      },
      "cancel-run": { runId: "run-1", reason: "wrong ticket" },
      "redirect-run": { runId: "run-1", runnerId: "r2", reason: "load" },
      "request-rework": {
        runId: "run-1",
        feedback: "shipping is missing",
        reason: "review of the pull request",
      },
      "discuss-spec": { message: "show the shipping cost" },
      "publish-spec": { specId: "spec-1", version: 2 },
      "dispatch-spec": { specId: "spec-1", version: 2 },
      "open-ci-experiment": {
        pipeline: "ci.yml",
        metric: "wallSeconds",
        hypothesis: "split the tests",
      },
      "close-ci-experiment": {
        experimentId: "e-1",
        commit: "a".repeat(40),
      },
      "grant-secret": {
        secretId: "secret-1",
        actions: "mailpit.search",
        task: "explore",
        reason: "read the test mailbox",
      },
      "revoke-secret-grant": { grantId: "grant-1", reason: "done" },
      "retire-secret": { secretId: "secret-1", reason: "account closed" },
      "set-variable": { name: "MODE", value: "demo", reason: "run tests" },
      "remove-variable": { name: "MODE", reason: "not read anymore" },
      "start-qa": { runId: "run-1", reason: "before integrating" },
      "confirm-qa": { assessmentId: "qa-1", reason: "that is the product" },
      "report-qa": { assessmentId: "qa-1", reason: "fix it" },
      "stop-qa": { assessmentId: "qa-1", reason: "not needed" },
      "review-choice": {
        choiceId: "choice-1",
        decision: "keep",
        reason: "it is fine",
      },
    };
    for (const kind of OPERATION_KINDS) {
      const definition = OPERATION_CATALOG[kind];
      const input = inputs[kind]!;
      if (definition.minimumAutonomy > 0) {
        const below = evaluate({
          kind,
          input,
          policy: policy({ autonomy: definition.minimumAutonomy - 1 }),
          confirmation: { confirmed: true, by: "alice" },
        });
        expect(below.decision).toBe("blocked");
        expect(below.requiredAutonomy).toBe(definition.minimumAutonomy);
      }
      if (definition.alwaysBlockedReason) {
        const always = evaluate({
          kind,
          input,
          policy: policy({ autonomy: 4 }),
          confirmation: { confirmed: true, by: "alice" },
        });
        expect(always.decision).toBe("blocked");
        expect(always.reasons.join("; ")).toContain("never automated");
        continue;
      }
      if (definition.requiresConfirmation) {
        const unconfirmed = evaluate({
          kind,
          input,
          policy: policy({ autonomy: definition.minimumAutonomy }),
        });
        expect(unconfirmed.decision).toBe("requires-confirmation");
      }
      const accepted = evaluate({
        kind,
        input,
        policy: policy({ autonomy: definition.minimumAutonomy }),
        confirmation: { confirmed: true, by: "alice" },
      });
      expect(accepted.decision).toBe("accepted");
      expect(accepted.effectiveChoice).toBe(kind);
    }
  });
});

describe("operation audit", () => {
  test("builds the required audit fields without secrets or private reasoning", () => {
    const secret = "pilot-secret-value";
    const token = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
    const evaluation = evaluate({
      kind: "create-trigger",
      input: {
        task: "explore",
        ticketRef: "TICKET-89",
        prompt: `inspect ${token} using ${secret}`,
        reasoning: "private chain of thought",
      },
      actor: { id: `alice ${secret}`, surface: "api" },
      policy: policy({ autonomy: 0 }),
      recommendation: {
        source: "model/decisions#v1",
        choice: "blocked",
        rationale: `because ${secret}`,
        reasoning: "hidden rationale",
      },
      knownSecrets: [secret],
    });
    expect(evaluation.decision).toBe("accepted");
    const audit = buildOperationAudit(evaluation, {
      id: "operation-1",
      createdAt: "2026-12-18T12:00:00.000Z",
      effectiveChoice: "create-trigger",
      result: {
        status: "accepted",
        triggerId: "trigger-1",
        runId: "run-1",
      },
      knownSecrets: [secret],
    });
    expect(audit.id).toBe("operation-1");
    expect(audit.projectId).toBe("fixture");
    expect(audit.kind).toBe("create-trigger");
    expect(audit.actor).toEqual({
      id: "alice [redacted]",
      surface: "api",
    });
    expect(audit.input).toMatchObject({
      task: "explore",
      ticketRef: "TICKET-89",
    });
    expect(Array.isArray(audit.policies)).toBe(true);
    expect(audit.policies.length).toBeGreaterThan(0);
    expect(Array.isArray(audit.alternatives)).toBe(true);
    expect(audit.recommendation).toMatchObject({
      source: "model/decisions#v1",
      choice: "blocked",
    });
    expect(audit.effectiveChoice).toBe("create-trigger");
    expect(audit.result).toMatchObject({
      status: "accepted",
      triggerId: "trigger-1",
      runId: "run-1",
    });
    expect(audit.cleanup).toEqual({
      required: false,
      status: "not-required",
      actions: [],
    });
    expect(audit.createdAt).toBe("2026-12-18T12:00:00.000Z");

    const serialized = JSON.stringify(audit);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain(token);
    expect(serialized).not.toContain("private chain of thought");
    expect(serialized).not.toContain("hidden rationale");
    expect(serialized).not.toContain('"reasoning"');
    expect(serialized).toContain("[redacted]");
    expect(validateOperationAudit(audit, { knownSecrets: [secret] })).toEqual({
      ok: true,
      errors: [],
    });
  });

  test("validateOperationAudit rejects missing fields, secrets and private reasoning", () => {
    const evaluation = evaluate({
      kind: "create-trigger",
      input: { task: "explore", ticketRef: "TICKET-1" },
      policy: policy({ autonomy: 0 }),
    });
    const audit = buildOperationAudit(evaluation, {
      id: "operation-2",
      createdAt: "2026-12-18T12:00:00.000Z",
    });
    expect(validateOperationAudit(audit).ok).toBe(true);

    const withSecret: OperationAudit = {
      ...audit,
      input: { ...audit.input, note: "token ghp_0123456789abcdefghijklmnopqrstuvwxyz" },
    };
    const secretValidation = validateOperationAudit(withSecret);
    expect(secretValidation.ok).toBe(false);
    expect(secretValidation.errors.join("; ")).toContain("secret");

    const withReasoning = {
      ...audit,
      input: { ...audit.input, reasoning: "private" },
    } as OperationAudit;
    const reasoningValidation = validateOperationAudit(withReasoning);
    expect(reasoningValidation.ok).toBe(false);
    expect(reasoningValidation.errors.join("; ")).toContain("reasoning");

    const missing = { ...audit, cleanup: undefined } as unknown as OperationAudit;
    const missingValidation = validateOperationAudit(missing);
    expect(missingValidation.ok).toBe(false);
    expect(missingValidation.errors.join("; ")).toContain("cleanup");
  });

  test("blocks an operation with a dynamic prohibition reason and sanitized details", () => {
    const secret = "pilot-secret-54";
    const evaluation = evaluate({
      kind: "create-trigger",
      input: { task: "implement", ticketRef: "TICKET-54" },
      policy: policy({ autonomy: 4 }),
      prohibition: {
        reason: "recursive-self-maintenance-trigger",
        details: {
          sourceRunId: "run-1",
          note: `blocked ${secret}`,
        },
      },
      knownSecrets: [secret],
    });
    expect(evaluation.decision).toBe("blocked");
    expect(evaluation.reasons).toEqual(["recursive-self-maintenance-trigger"]);
    expect(evaluation.checks.prohibition).toMatchObject({
      name: "prohibition",
      ok: false,
      reason: "recursive-self-maintenance-trigger",
    });
    expect(evaluation.checks.prohibition.details).toMatchObject({
      sourceRunId: "run-1",
    });
    expect(JSON.stringify(evaluation)).not.toContain(secret);
    expect(evaluation.result).toMatchObject({
      status: "blocked",
      reason: "recursive-self-maintenance-trigger",
    });
  });
});

test("sanitizing keeps dates readable", () => {
  const createdAt = new Date(0);
  expect(sanitizeOperationValue({ rows: [{ createdAt }] })).toEqual({
    rows: [{ createdAt }],
  });
});
