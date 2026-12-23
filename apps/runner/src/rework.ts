import {
  isPlainObject,
  validateReworkRequest,
  type ReworkRequest,
} from "@software-factory/core";

export interface ReworkBinding extends ReworkRequest {
  reworkRunId: string;
}

export function parseReworkBinding(raw: unknown): ReworkBinding {
  const validated = validateReworkRequest(raw);
  if (!validated.ok) throw new Error(validated.error);
  if (!isPlainObject(raw)) throw new Error("invalid rework binding: missing");
  const reworkRunId =
    typeof raw.reworkRunId === "string" ? raw.reworkRunId.trim() : "";
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
      reworkRunId,
    )
  )
    throw new Error("invalid rework binding: reworkRunId");
  return { ...validated.request, reworkRunId };
}
