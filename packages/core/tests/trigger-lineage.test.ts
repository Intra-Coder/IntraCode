import { describe, expect, test } from "bun:test";
import {
  TRIGGER_LINEAGE_VERSION,
  TRIGGER_RECURSION_REASON,
  buildRunLineage,
  buildTriggerLineage,
  buildTriggerOrigin,
  evaluateTriggerRecursion,
  type TriggerFacts,
  type TriggerLineage,
} from "../index";

const secret = "pilot-secret-54";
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
const factoryRunId = "11111111-1111-4111-8111-111111111111";
const consumerRunId = "22222222-2222-4222-8222-222222222222";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const commit = "b".repeat(40);

function rootTriggerFacts(
  id: string,
  task: string,
): TriggerFacts {
  const origin = buildTriggerOrigin({
    kind: "manual",
    source: "manual-create",
    actorId: "alice",
    surface: "api",
    task,
  });
  return {
    id,
    task,
    origin,
    lineage: {
      version: TRIGGER_LINEAGE_VERSION,
      lineageKind: "trigger",
      rootTriggerId: id,
      rootRunId: null,
      parentTriggerId: null,
      parentRunId: null,
      sourceRunId: null,
      sourceTriggerId: null,
      depth: 0,
      selfMaintenance: false,
      selfMaintenanceRunIds: [],
      steps: [
        {
          kind: "trigger",
          id,
          task,
          originKind: "manual",
          selfMaintenance: false,
        },
      ],
    },
  };
}

describe("trigger origin and lineage", () => {
  test("records sanitized origin and lineage for human-decision and automation derivations", () => {
    const sourceTrigger = rootTriggerFacts("trigger-root", "implement");
    const sourceRun = {
      id: consumerRunId,
      projectId: "exemplo",
      task: "implement",
      project: consumerProject,
      baseRef,
      baseCommit,
      evaluatedCommit: commit,
      triggerId: sourceTrigger.id,
    };

    const origin = buildTriggerOrigin({
      kind: "human-decision",
      source: "decision-accepted",
      actorId: `alice ${secret}`,
      surface: "cli",
      operationId: "operation-1",
      decisionId: "decision-1",
      sourceRunId: consumerRunId,
      sourceTriggerId: sourceTrigger.id,
      repository: `https://github.com/Intra-Coder/IntraCode.git?token=${secret}`,
      task: "implement",
      knownSecrets: [secret],
    });
    expect(origin).toMatchObject({
      version: 1,
      kind: "human-decision",
      source: "decision-accepted",
      operationId: "operation-1",
      decisionId: "decision-1",
      sourceRunId: consumerRunId,
      sourceTriggerId: sourceTrigger.id,
      task: "implement",
      selfMaintenance: false,
    });
    expect(JSON.stringify(origin)).not.toContain(secret);
    expect(origin.actorId).toContain("[redacted]");

    const lineage = buildTriggerLineage({
      triggerId: "trigger-decision",
      task: "implement",
      origin,
      sourceRun,
      sourceTrigger,
      project: consumerProject,
      knownSecrets: [secret],
    });
    expect(lineage).toMatchObject({
      version: TRIGGER_LINEAGE_VERSION,
      rootTriggerId: sourceTrigger.id,
      rootRunId: consumerRunId,
      parentTriggerId: sourceTrigger.id,
      parentRunId: consumerRunId,
      sourceRunId: consumerRunId,
      sourceTriggerId: sourceTrigger.id,
      depth: 2,
      selfMaintenance: false,
      selfMaintenanceRunIds: [],
    });
    expect(lineage.steps.map((step) => `${step.kind}:${step.id}`)).toEqual([
      `trigger:${sourceTrigger.id}`,
      `run:${consumerRunId}`,
      "trigger:trigger-decision",
    ]);
    expect(JSON.stringify(lineage)).not.toContain(secret);

    const automationOrigin = buildTriggerOrigin({
      kind: "automation",
      source: "ratchet-clock",
      actorId: "orchestrator",
      surface: "system",
      task: "ratchet",
    });
    expect(automationOrigin.kind).toBe("automation");
    expect(automationOrigin.source).toBe("ratchet-clock");
  });

  test("marks IntraCode runs and their lineage as self-maintenance", () => {
    const sourceTrigger = rootTriggerFacts("trigger-factory", "implement");
    const sourceRun = {
      id: factoryRunId,
      projectId: "software-factory",
      task: "implement",
      project: factoryProject,
      baseRef,
      baseCommit,
      evaluatedCommit: commit,
      triggerId: sourceTrigger.id,
    };
    const triggerOrigin = buildTriggerOrigin({
      kind: "automation",
      source: "follow-up",
      actorId: "orchestrator",
      surface: "system",
      task: "implement",
      selfMaintenance: true,
    });
    const triggerLineage = buildTriggerLineage({
      triggerId: "trigger-derived",
      task: "implement",
      origin: triggerOrigin,
      sourceRun,
      sourceTrigger,
      project: factoryProject,
    });
    expect(triggerLineage.selfMaintenance).toBe(true);
    expect(triggerLineage.selfMaintenanceRunIds).toEqual([factoryRunId]);
    expect(
      triggerLineage.steps.find((step) => step.kind === "run"),
    ).toMatchObject({ id: factoryRunId, selfMaintenance: true });

    const runOrigin = buildTriggerOrigin({
      kind: "automation",
      source: "automated-review-schedule",
      actorId: "orchestrator",
      surface: "system",
      sourceRunId: factoryRunId,
      task: "automated-review",
    });
    const runLineage = buildRunLineage({
      runId: "33333333-3333-4333-8333-333333333333",
      task: "automated-review",
      origin: runOrigin,
      lineageKind: "automated-review",
      project: factoryProject,
      sourceRun,
      sourceTrigger,
    });
    expect(runLineage.selfMaintenance).toBe(true);
    expect(runLineage.selfMaintenanceRunIds).toContain(factoryRunId);
    expect(runLineage.parentRunId).toBe(factoryRunId);
    expect(runLineage.sourceRunId).toBe(factoryRunId);
    expect(runLineage.steps.at(-1)).toMatchObject({
      kind: "run",
      id: "33333333-3333-4333-8333-333333333333",
      selfMaintenance: true,
    });
  });
});

describe("recursive self-maintenance trigger prohibition", () => {
  test("rejects a self-maintenance trigger derived from a IntraCode change run without losing audit provenance", () => {
    const sourceTrigger = rootTriggerFacts("trigger-factory", "implement");
    const sourceRun = {
      id: factoryRunId,
      projectId: "software-factory",
      task: "implement",
      project: factoryProject,
      baseRef,
      baseCommit,
      evaluatedCommit: commit,
      triggerId: sourceTrigger.id,
    };
    const origin = buildTriggerOrigin({
      kind: "automation",
      source: `follow-up ${secret}`,
      actorId: `orchestrator ${secret}`,
      surface: "system",
      sourceRunId: factoryRunId,
      sourceTriggerId: sourceTrigger.id,
      task: "implement",
      knownSecrets: [secret],
    });
    const evaluation = evaluateTriggerRecursion({
      project: factoryProject,
      task: "implement",
      triggerId: "trigger-recursive",
      origin,
      sourceRun,
      sourceTrigger,
      knownSecrets: [secret],
    });
    expect(evaluation.allowed).toBe(false);
    expect(evaluation.reason).toBe(TRIGGER_RECURSION_REASON);
    expect(evaluation.targetSelfMaintenance).toBe(true);
    expect(evaluation.sourceSelfMaintenance).toBe(true);
    expect(evaluation.origin).toMatchObject({
      kind: "automation",
      sourceRunId: factoryRunId,
      sourceTriggerId: sourceTrigger.id,
    });
    expect(evaluation.lineage.parentRunId).toBe(factoryRunId);
    expect(evaluation.lineage.selfMaintenanceRunIds).toContain(factoryRunId);
    expect(JSON.stringify(evaluation)).not.toContain(secret);
  });

  test("allows fresh manual self-maintenance work and consumer derivations", () => {
    const manualOrigin = buildTriggerOrigin({
      kind: "manual",
      source: "manual-create",
      actorId: "alice",
      surface: "api",
      task: "implement",
    });
    const fresh = evaluateTriggerRecursion({
      project: factoryProject,
      task: "implement",
      triggerId: "trigger-fresh",
      origin: manualOrigin,
    });
    expect(fresh.allowed).toBe(true);
    expect(fresh.reason).toBeNull();
    expect(fresh.targetSelfMaintenance).toBe(true);
    expect(fresh.sourceSelfMaintenance).toBe(false);
    expect(fresh.lineage.selfMaintenance).toBe(true);
    expect(fresh.origin.selfMaintenance).toBe(false);

    const consumerSourceRun = {
      id: consumerRunId,
      projectId: "exemplo",
      task: "implement",
      project: consumerProject,
      baseRef,
      baseCommit,
      evaluatedCommit: commit,
    };
    const automatedOrigin = buildTriggerOrigin({
      kind: "automation",
      source: "ratchet-clock",
      actorId: "orchestrator",
      surface: "system",
      sourceRunId: consumerRunId,
      task: "implement",
    });
    const consumer = evaluateTriggerRecursion({
      project: consumerProject,
      task: "implement",
      triggerId: "trigger-consumer",
      origin: automatedOrigin,
      sourceRun: consumerSourceRun,
    });
    expect(consumer.allowed).toBe(true);
    expect(consumer.reason).toBeNull();
    expect(consumer.lineage.selfMaintenance).toBe(false);
  });

  test("rejects recursive chains whose ancestry already contains a self-maintenance run", () => {
    const origin = buildTriggerOrigin({
      kind: "human-decision",
      source: "responded",
      actorId: "alice",
      surface: "api",
      sourceRunId: consumerRunId,
      task: "implement",
    });
    const sourceRun = {
      id: consumerRunId,
      projectId: "exemplo",
      task: "implement",
      project: consumerProject,
      lineage: {
        version: TRIGGER_LINEAGE_VERSION,
        lineageKind: "trigger",
        rootTriggerId: "trigger-factory",
        rootRunId: factoryRunId,
        parentTriggerId: "trigger-factory",
        parentRunId: factoryRunId,
        sourceRunId: factoryRunId,
        sourceTriggerId: "trigger-factory",
        depth: 2,
        selfMaintenance: true,
        selfMaintenanceRunIds: [factoryRunId],
        steps: [
          {
            kind: "trigger",
            id: "trigger-factory",
            task: "implement",
            originKind: "manual",
            selfMaintenance: true,
          },
          {
            kind: "run",
            id: factoryRunId,
            task: "implement",
            originKind: "manual",
            selfMaintenance: true,
          },
        ],
      } satisfies TriggerLineage,
    };
    const evaluation = evaluateTriggerRecursion({
      project: factoryProject,
      task: "implement",
      triggerId: "trigger-chain",
      origin,
      sourceRun,
    });
    expect(evaluation.allowed).toBe(false);
    expect(evaluation.reason).toBe(TRIGGER_RECURSION_REASON);
    expect(evaluation.lineage.selfMaintenanceRunIds).toContain(factoryRunId);
  });
});
