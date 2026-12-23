import {
  PILOT_VERSION,
  isPlainObject,
  rehydrateCodeRestorationProof,
  summarizeCodeRestorationProof,
  type CodeRestorationProof,
  type TaskAuthorization,
} from "@software-factory/core";

export interface WriteRefusedEvent {
  type: "write.refused";
  data: Record<string, unknown>;
  idempotencyKey: string;
}

export interface AuthorizationRefusedEvent {
  type: "authorization.refused";
  data: Record<string, unknown>;
  idempotencyKey: string;
}

export function restorationProofFromRunResult(
  result: unknown,
): CodeRestorationProof | null {
  if (!isPlainObject(result) || !("restoration" in result)) return null;
  return rehydrateCodeRestorationProof(result.restoration);
}

/**
 * Builds a safe audit event for any refused Task authorization. Only fixed
 * check metadata and reasons are recorded; prompts, paths and proofs stay out.
 */
export function authorizationRefusedEvent(
  runId: string,
  authorization: TaskAuthorization,
): AuthorizationRefusedEvent | null {
  if (authorization.authorized) return null;
  const { policy, branch, changeNature, restoration } = authorization.checks;
  return {
    type: "authorization.refused",
    idempotencyKey: `authorization-refused:${runId}:${
      authorization.reasons.join("|") || "authorization"
    }`,
    data: {
      task: authorization.task,
      changeNature: authorization.changeNature,
      reasons: [...authorization.reasons],
      checks: {
        policy: { ok: policy.ok, reason: policy.reason },
        branch: { ok: branch.ok, reason: branch.reason },
        changeNature: { ok: changeNature.ok, reason: changeNature.reason },
        restoration: {
          ok: restoration.ok,
          reason: restoration.reason,
          required: restoration.required,
        },
      },
    },
  };
}

/**
 * Builds a safe audit event for a refused write Task. Checks remain separate
 * and only the summarized restoration proof is included, never prompts,
 * file contents or secrets.
 */
export function writeRefusedEvent(
  runId: string,
  authorization: TaskAuthorization,
): WriteRefusedEvent | null {
  if (authorization.authorized || authorization.changeNature !== "write")
    return null;
  const { policy, branch, changeNature, restoration, resources } =
    authorization.checks;
  const proof = restoration.proof;
  return {
    type: "write.refused",
    idempotencyKey: `write-refused:${runId}:${authorization.reasons.join("|") || "write"}`,
    data: {
      task: authorization.task,
      changeNature: authorization.changeNature,
      pilotVersion: PILOT_VERSION,
      reasons: [...authorization.reasons],
      checks: {
        policy: { ok: policy.ok, reason: policy.reason },
        branch: { ok: branch.ok, reason: branch.reason },
        changeNature: { ok: changeNature.ok, reason: changeNature.reason },
        restoration: {
          ok: restoration.ok,
          reason: restoration.reason,
          required: restoration.required,
          proof: proof ? summarizeCodeRestorationProof(proof) : null,
        },
        resources: {
          ok: resources.ok,
          reason: resources.reason,
          required: resources.required,
          requiredKeys: [...resources.requiredKeys],
          missing: [...resources.missing],
        },
      },
    },
  };
}
