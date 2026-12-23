import {
  buildOperationAudit,
  evaluateOperationPolicy,
  isPlainObject,
  type OperationKind,
  type OperationSurface,
} from "@software-factory/core";
import type { GitHubClientAdapter } from "@software-factory/github";
import {
  type FactoryStore,
  type RecordOperationInput,
  StoreError,
} from "@software-factory/store";
import { parseDispatch } from "./dispatch";
import { CHOICE_EFFECTS } from "./choice-operations";
import { CI_EFFECTS } from "./ci-operations";
import { QA_EFFECTS } from "./qa-operations";
import { VARIABLE_EFFECTS } from "./project-variables";
import { VAULT_EFFECTS } from "./vault-operations";
import {
  type ControlEffect,
  type SpecContext,
  SPEC_EFFECTS,
} from "./spec-operations";
import {
  authoritativeBranch,
  branchHintMismatch,
  buildBlockedPreconditionAudit,
  findProject,
  type OperationExecutionResult,
  operationFailureResult,
  parseOperationEnvelope,
  persistBlockedOperation,
  policyFor,
  recordOperationFallback,
} from "./operation-shared";

/**
 * Operations whose whole effect is one store transaction. The policy, the
 * audit and the HTTP outcome are the same for all of them; an effect only
 * changes state, or throws a StoreError that refuses the operation.
 */
const EFFECTS = {
  ...SPEC_EFFECTS,
  ...CI_EFFECTS,
  ...VAULT_EFFECTS,
  ...VARIABLE_EFFECTS,
  ...QA_EFFECTS,
  ...CHOICE_EFFECTS,
  "set-work-dependency": async (store, projectId, input) => {
    const present = input.present !== false;
    const edge = await store.setWorkDependency({
      projectId,
      blocked: input.blocked,
      blocker: input.blocker,
      present,
    });
    return {
      choice: present ? "dependency-added" : "dependency-removed",
      result: { ...edge, present },
    };
  },
  "set-work-completion": async (store, projectId, input) => {
    const done = input.done !== false;
    const ref = await store.setWorkCompletion({
      projectId,
      ref: input.ref,
      done,
      reason: String(input.reason),
    });
    return {
      choice: done ? "work-completed" : "work-reopened",
      result: { ref, done },
    };
  },
  "cancel-run": async (store, projectId, input) => {
    const { run, previousStatus } = await store.cancelRun({
      runId: input.runId,
      projectId,
      reason: String(input.reason),
    });
    return {
      choice: "run-cancelled",
      runId: run.id,
      result: { runId: run.id, previousStatus },
    };
  },
  "redirect-run": async (store, projectId, input, { policy }) => {
    const target = parseDispatch(input, policy);
    if (!target.ok) throw new StoreError("operation-rejected", target.error);
    const runId = String(input.runId);
    const dispatch = await store.redirectRun({
      runId,
      projectId,
      ...target.dispatch,
    });
    return { choice: "run-redirected", runId, result: { runId, dispatch } };
  },
  "request-rework": async (store, projectId, input, { actorId }) => {
    const line = input.line ?? null;
    if (line !== null && !(Number.isInteger(line) && Number(line) > 0))
      throw new StoreError(
        "operation-rejected",
        "line must be a positive integer",
      );
    const runId = String(input.runId);
    const rework = await store.requestRework({
      runId,
      projectId,
      findings: [
        {
          severity: "high",
          file: typeof input.file === "string" ? input.file : ".",
          line: line as number | null,
          description: String(input.feedback),
          evidence: `Feedback de ${actorId}: ${String(input.reason)}`,
        },
      ],
    });
    return {
      choice: "rework-requested",
      runId,
      result: {
        runId,
        reworkRunId: rework.reworkRunId,
        attempt: rework.attempt,
      },
    };
  },
} satisfies Partial<
  Record<
    OperationKind,
    (
      store: FactoryStore,
      projectId: string,
      input: Record<string, unknown>,
      context: SpecContext,
    ) => Promise<ControlEffect>
  >
>;

export type ControlOperationKind = keyof typeof EFFECTS;

export function isControlOperation(
  kind: OperationKind,
): kind is ControlOperationKind {
  return kind in EFFECTS;
}

export async function executeControlOperation(input: {
  store: FactoryStore;
  kind: ControlOperationKind;
  body: Record<string, unknown>;
  defaultSurface: OperationSurface;
  knownSecrets: readonly (string | null | undefined)[];
  github?: GitHubClientAdapter;
  createTrigger: SpecContext["createTrigger"];
  authenticated: boolean;
}): Promise<OperationExecutionResult> {
  const { store, kind, knownSecrets } = input;
  const parsed = parseOperationEnvelope(input.body, input.defaultSurface);
  // An operation on a Run or a Spec belongs to its project.
  const { runId, specId } = parsed.input;
  const projectId =
    parsed.projectIdHint ||
    (typeof runId === "string" && (await store.getRun(runId))?.projectId) ||
    (typeof specId === "string" && (await store.getSpec(specId))?.projectId);
  if (!projectId)
    return { status: 400, body: { error: "projectId is required" } };
  const project = await findProject(store, projectId);
  if (!project) return { status: 404, body: { error: "project not found" } };
  const envelope = {
    kind,
    projectId: project.id,
    policy: policyFor(project),
    branch: authoritativeBranch(project),
    input: parsed.input,
    knownSecrets,
  };
  const refuse = async (
    status: number,
    reason: string,
  ): Promise<OperationExecutionResult> => {
    const operation = await persistBlockedOperation(
      store,
      buildBlockedPreconditionAudit({
        ...envelope,
        actor: parsed.actorInput,
        confirmation: parsed.confirmation,
        recommendation: parsed.recommendation,
        reason,
      }),
    );
    return {
      status,
      body: {
        error: reason,
        decision: "blocked",
        reasons: [reason],
        operation,
      },
    };
  };
  if (branchHintMismatch(parsed.branchHint, envelope.branch))
    return refuse(
      400,
      `branch does not match the project base branch: ${envelope.branch}`,
    );

  type PolicyInput = Parameters<typeof evaluateOperationPolicy>[0];
  const evaluation = evaluateOperationPolicy({
    ...envelope,
    actor: parsed.actorInput as PolicyInput["actor"],
    confirmation: parsed.confirmation as PolicyInput["confirmation"],
    recommendation: isPlainObject(parsed.recommendation)
      ? parsed.recommendation
      : null,
  });
  if (evaluation.decision !== "accepted")
    return operationFailureResult(
      evaluation,
      await persistBlockedOperation(
        store,
        buildOperationAudit(evaluation, {
          id: crypto.randomUUID(),
          knownSecrets,
        }),
      ),
    );

  let effect: ControlEffect;
  try {
    effect = await EFFECTS[kind](store, project.id, evaluation.input, {
      policy: envelope.policy,
      actorId: evaluation.actor?.id ?? "human",
      surface: evaluation.actor?.surface ?? input.defaultSurface,
      authenticated: input.authenticated,
      github: input.github,
      createTrigger: input.createTrigger,
    });
  } catch (error) {
    if (!(error instanceof StoreError)) throw error;
    return refuse(409, error.message);
  }
  const result = {
    status: "accepted",
    ...effect.result,
    reason: evaluation.input.reason ?? null,
  };
  const operation = await recordOperationFallback(store, {
    ...(buildOperationAudit(evaluation, {
      id: crypto.randomUUID(),
      effectiveChoice: effect.choice,
      result,
      knownSecrets,
    }) as RecordOperationInput),
    ...(effect.runId ? { runId: effect.runId } : {}),
  });
  return {
    status: 201,
    body: {
      decision: operation.decision,
      reasons: evaluation.reasons,
      choice: effect.choice,
      ...result,
      operation,
    },
  };
}
