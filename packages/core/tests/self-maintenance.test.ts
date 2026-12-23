import { describe, expect, test } from "bun:test";
import {
  SELF_MAINTENANCE_DEFAULT_REPOSITORIES,
  SELF_MAINTENANCE_GATE_REASONS,
  SELF_MAINTENANCE_POLICY_VERSION,
  TASK_KINDS,
  eligibleModels,
  evaluateSelfMaintenanceGate,
  identifySelfMaintenanceChange,
  resolveSelfMaintenancePolicy,
  selfMaintenanceDecisionId,
  validateSelfMaintenancePolicy,
  type SelfMaintenanceDecisionFact,
} from "../index";

const consumerProject = {
  id: "exemplo",
  name: "Exemplo",
  repoPath: "/Users/dev/projects/exemplo",
  gitRemote: "git@github.com:acme/exemplo.git",
  policy: { autonomy: 2, allowedModels: ["provider/model#low"] },
};

const factoryProject = {
  id: "software-factory",
  name: "IntraCode",
  repoPath: "/Users/dev/projects/software-factory",
  gitRemote: "git@github.com:Intra-Coder/IntraCode.git",
  policy: { autonomy: 3, allowedModels: ["provider/model#low"] },
};

const runId = "11111111-1111-4111-8111-111111111111";
const commit = "b".repeat(40);
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);

function approvedReview(overrides: Record<string, unknown> = {}) {
  return {
    status: "approved",
    verdict: "approved",
    evaluatedCommit: commit,
    baseRef,
    baseCommit,
    proofCurrent: true,
    ...overrides,
  };
}

function decision(
  overrides: Partial<SelfMaintenanceDecisionFact> = {},
): SelfMaintenanceDecisionFact {
  return {
    decisionId: selfMaintenanceDecisionId({
      runId,
      evaluatedCommit: commit,
    }),
    kind: "approve-decision",
    decision: "accepted",
    actor: { id: "alice", surface: "api" },
    reason: "approved for IntraCode release",
    evaluatedCommit: commit,
    operationId: "operation-approve-1",
    createdAt: "2026-12-18T12:00:05.000Z",
    ...overrides,
  };
}

describe("self-maintenance policy", () => {
  test("identifies the IntraCode project by repository identity or policy, independent of Task", () => {
    for (const task of TASK_KINDS) {
      const identified = identifySelfMaintenanceChange({
        project: factoryProject,
        task,
        runId,
        baseRef,
        baseCommit,
        evaluatedCommit: commit,
      });
      expect(identified.selfMaintenance).toBe(true);
      expect(identified.origin.matchedBy).toBe("factory-repository");
      expect(identified.origin.task).toBe(task);
      expect(identified.origin.projectId).toBe("software-factory");
      expect(identified.origin.policyVersion).toBe(
        SELF_MAINTENANCE_POLICY_VERSION,
      );
    }

    const policyMarked = identifySelfMaintenanceChange({
      project: {
        id: "fixture-factory",
        name: "Fixture IntraCode",
        repoPath: "/tmp/fixture-factory",
        gitRemote: "/tmp/fixture-factory.git",
        policy: { selfMaintenance: { enabled: true } },
      },
      task: "explore",
      runId,
      evaluatedCommit: commit,
    });
    expect(policyMarked.selfMaintenance).toBe(true);
    expect(policyMarked.origin.matchedBy).toBe("policy-enabled");

    const customRepository = identifySelfMaintenanceChange({
      project: {
        id: "internal-tooling",
        name: "Internal Tooling",
        repoPath: "/tmp/internal-tooling",
        gitRemote: "/tmp/internal-tooling.git",
        policy: {
          selfMaintenance: { repositories: ["acme/internal-tooling"] },
        },
      },
      task: "ratchet",
      runId,
      evaluatedCommit: commit,
    });
    expect(customRepository.selfMaintenance).toBe(true);
    expect(customRepository.origin.matchedBy).toBe("policy-repository");

    const consumer = identifySelfMaintenanceChange({
      project: consumerProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
    });
    expect(consumer.selfMaintenance).toBe(false);
    expect(consumer.origin.matchedBy).toBeNull();
    expect(consumer.origin.repository).toContain("exemplo");
  });

  test("recognizes itself by its name and by the former one", () => {
    const changes = (gitRemote: string) =>
      identifySelfMaintenanceChange({
        project: { id: "p", name: "p", repoPath: "/srv/p", gitRemote, policy: {} },
      }).selfMaintenance;
    expect(changes("https://github.com/Intra-Coder/IntraCode.git")).toBe(true);
    expect(changes("git@github.com:acme/software-factory.git")).toBe(true);
    expect(changes("https://github.com/acme/exemplo.git")).toBe(false);
  });

  test("validates the policy and preserves the mandatory human approval and non-recursion rules", () => {
    expect(SELF_MAINTENANCE_DEFAULT_REPOSITORIES).toContain(
      "Intra-Coder/IntraCode",
    );
    expect(validateSelfMaintenancePolicy({})).toEqual([]);
    expect(
      validateSelfMaintenancePolicy({ selfMaintenance: true }),
    ).toEqual([]);
    expect(
      validateSelfMaintenancePolicy({
        selfMaintenance: {
          enabled: true,
          repositories: ["Intra-Coder/IntraCode"],
          requireHumanApproval: true,
          prohibitRecursiveTriggers: true,
          version: 1,
        },
      }),
    ).toEqual([]);

    expect(
      validateSelfMaintenancePolicy({ selfMaintenance: "yes" }).join("; "),
    ).toContain("selfMaintenance");
    expect(
      validateSelfMaintenancePolicy({
        selfMaintenance: { repositories: "Intra-Coder/IntraCode" },
      }).join("; "),
    ).toContain("repositories");
    expect(
      validateSelfMaintenancePolicy({
        selfMaintenance: { requireHumanApproval: false },
      }).join("; "),
    ).toContain("requireHumanApproval");
    expect(
      validateSelfMaintenancePolicy({
        selfMaintenance: { prohibitRecursiveTriggers: false },
      }).join("; "),
    ).toContain("prohibitRecursiveTriggers");
    expect(
      validateSelfMaintenancePolicy({ selfMaintenance: { version: 2 } }).join(
        "; ",
      ),
    ).toContain("version");

    const resolved = resolveSelfMaintenancePolicy({
      selfMaintenance: {
        repositories: ["acme/internal-tooling"],
        requireHumanApproval: true,
      },
    });
    expect(resolved.version).toBe(SELF_MAINTENANCE_POLICY_VERSION);
    expect(resolved.requireHumanApproval).toBe(true);
    expect(resolved.prohibitRecursiveTriggers).toBe(true);
    expect(resolved.repositories).toEqual(
      expect.arrayContaining([
        "Intra-Coder/IntraCode",
        "acme/internal-tooling",
      ]),
    );

    // The self-maintenance section is a valid project policy key and must not
    // disable model selection for IntraCode changes.
    const chain = eligibleModels(
      "economy",
      [
        "opencode-go/deepseek-v4.1-flash-fast",
        "opencode-go/deepseek-v4.1-flash",
      ],
      {
        autonomy: 4,
        allowedModels: [
          "opencode-go/deepseek-v4.1-flash-fast#low",
          "opencode-go/deepseek-v4.1-flash#low",
        ],
        selfMaintenance: { enabled: true },
      },
    );
    expect(chain.map((candidate) => candidate.model)).toEqual([
      "deepseek-v4.1-flash-fast",
      "deepseek-v4.1-flash",
    ]);
  });
});

describe("self-maintenance integration gate", () => {
  test("is not required for consumer projects", () => {
    const gate = evaluateSelfMaintenanceGate({
      project: consumerProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: null,
      decisions: [],
    });
    expect(gate.required).toBe(false);
    expect(gate.allowed).toBe(true);
    expect(gate.decisionId).toBeNull();
    expect(gate.reasons).toEqual([]);
    expect(gate.humanApproval.status).toBe("not-required");
    expect(gate.independentReview.required).toBe(false);
  });

  test("refuses integration without explicit human approval even with independent review approved", () => {
    const gate = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [],
    });
    expect(gate.required).toBe(true);
    expect(gate.allowed).toBe(false);
    expect(gate.reasons).toEqual(["human-approval-required"]);
    expect(gate.requiredAction).toBe("human-approval");
    expect(gate.decisionId).toBe(
      selfMaintenanceDecisionId({ runId, evaluatedCommit: commit }),
    );
    expect(gate.humanApproval).toMatchObject({
      required: true,
      ok: false,
      status: "pending",
    });
    expect(gate.independentReview).toMatchObject({
      required: true,
      ok: true,
      status: "approved",
      verdict: "approved",
    });
    expect(gate.origin.task).toBe("implement");
    expect(gate.origin.evaluatedCommit).toBe(commit);

    const recommendationOnly = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [
        decision({
          kind: "approve-decision",
          decision: "blocked",
          actor: { id: "model/decisions#v1", surface: "api" },
        }),
      ],
    });
    expect(recommendationOnly.allowed).toBe(false);
    expect(recommendationOnly.reasons).toEqual(["human-approval-required"]);
  });

  test("keeps independent review mandatory and does not replace it with human approval", () => {
    const missingReview = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: null,
      decisions: [decision()],
    });
    expect(missingReview.allowed).toBe(false);
    expect(missingReview.reasons).toEqual(["independent-review-required"]);
    expect(missingReview.humanApproval.ok).toBe(true);
    expect(missingReview.independentReview.ok).toBe(false);
    expect(SELF_MAINTENANCE_GATE_REASONS).toContain(
      "independent-review-required",
    );

    const findings = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview({ verdict: "findings" }),
      decisions: [decision()],
    });
    expect(findings.allowed).toBe(false);
    expect(findings.reasons).toEqual(["independent-review-required"]);
    expect(findings.requiredAction).toBe("rework");

    const staleProof = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview({ proofCurrent: false }),
      decisions: [decision()],
    });
    expect(staleProof.allowed).toBe(false);
    expect(staleProof.reasons).toEqual(["independent-review-required"]);

    const divergentReview = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview({
        evaluatedCommit: "f".repeat(40),
      }),
      decisions: [decision()],
    });
    expect(divergentReview.allowed).toBe(false);
    expect(divergentReview.reasons).toEqual(["independent-review-required"]);
  });

  test("authorizes with both independent review approved and explicit human approval for the exact commit", () => {
    const approved = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [decision()],
    });
    expect(approved.required).toBe(true);
    expect(approved.allowed).toBe(true);
    expect(approved.reasons).toEqual([]);
    expect(approved.requiredAction).toBeNull();
    expect(approved.humanApproval).toMatchObject({
      required: true,
      ok: true,
      status: "approved",
      decisionId: selfMaintenanceDecisionId({
        runId,
        evaluatedCommit: commit,
      }),
      operationId: "operation-approve-1",
      actorId: "alice",
      reason: "approved for IntraCode release",
      decidedAt: "2026-12-18T12:00:05.000Z",
    });

    const otherCommit = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: "c".repeat(40),
      baseRef,
      baseCommit,
      independentReview: approvedReview({ evaluatedCommit: "c".repeat(40) }),
      decisions: [decision()],
    });
    expect(otherCommit.allowed).toBe(false);
    expect(otherCommit.reasons).toEqual(["human-approval-required"]);

    const rejected = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [decision({ kind: "reject-decision", reason: "not safe" })],
    });
    expect(rejected.allowed).toBe(false);
    expect(rejected.reasons).toEqual(["human-approval-rejected"]);
    expect(rejected.requiredAction).toBe("human-approval");
    expect(rejected.humanApproval.status).toBe("rejected");
    expect(rejected.humanApproval.reason).toBe("not safe");

    const both = evaluateSelfMaintenanceGate({
      project: factoryProject,
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [
        decision({ kind: "reject-decision", createdAt: "2026-12-18T12:00:05.000Z" }),
        decision({
          operationId: "operation-approve-2",
          reason: "reconsidered",
          createdAt: "2026-12-18T12:00:06.000Z",
        }),
      ],
    });
    expect(both.allowed).toBe(true);
    expect(both.humanApproval.operationId).toBe("operation-approve-2");
    expect(both.humanApproval.reason).toBe("reconsidered");
  });

  test("sanitizes secrets in the origin and human decision audit facts", () => {
    const secret = "pilot-super-secret-token";
    const gate = evaluateSelfMaintenanceGate({
      project: {
        ...factoryProject,
        gitRemote: `https://user:${secret}@github.com/Intra-Coder/IntraCode.git`,
      },
      task: "implement",
      runId,
      evaluatedCommit: commit,
      baseRef,
      baseCommit,
      independentReview: approvedReview(),
      decisions: [decision({ reason: `approved with ${secret}` })],
      knownSecrets: [secret],
    });
    expect(gate.allowed).toBe(true);
    expect(JSON.stringify(gate)).not.toContain(secret);
    expect(gate.humanApproval.reason).toContain("[redacted]");
    expect(gate.origin.repository).not.toContain(secret);
  });
});
