import type { RunDispatch } from "@software-factory/store";

/**
 * Reads the Runner and the model a person fixed. The model must be one the
 * project already allows: a choice narrows the policy, never widens it. Null
 * gives a choice back to IntraCode.
 */
export function parseDispatch(
  input: Record<string, unknown>,
  policy: Record<string, unknown>,
):
  | {
      ok: true;
      dispatch: { [Key in keyof RunDispatch]?: RunDispatch[Key] | null };
    }
  | { ok: false; error: string } {
  const { runnerId, model } = input;
  for (const [name, value] of Object.entries({ runnerId, model }))
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== "string" || !value.trim())
    )
      return { ok: false, error: `${name} must be a non-empty string` };
  if (
    typeof model === "string" &&
    !(
      Array.isArray(policy.allowedModels) &&
      policy.allowedModels.includes(model)
    )
  )
    return { ok: false, error: `model is not allowed by the project: ${model}` };
  return {
    ok: true,
    dispatch: {
      ...(runnerId !== undefined ? { runnerId: runnerId as string | null } : {}),
      ...(model !== undefined ? { model: model as string | null } : {}),
    },
  };
}
