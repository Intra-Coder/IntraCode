import { containsSensitiveText } from "./redaction";
import type { ValidationResult } from "./types";

export const MAX_MISSION_ID_LENGTH = 128;
export const MAX_MISSION_NAME_LENGTH = 200;
export const MAX_MISSION_SCOPE_BYTES = 16 * 1024;
export const MISSION_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;

export interface MissionDraft {
  id: string | null;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
}

export type MissionInputValidation = ValidationResult<MissionDraft>;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function validateMissionInput(
  input: unknown,
  knownSecrets: readonly (string | null | undefined)[] = [],
): MissionInputValidation {
  if (!isPlainRecord(input)) {
    return { ok: false, errors: ["mission input must be an object"] };
  }
  const errors: string[] = [];
  let id: string | null = null;
  if (input.id !== undefined && input.id !== null) {
    if (typeof input.id !== "string" || !input.id.trim()) {
      errors.push("id must be a non-empty string");
    } else {
      const trimmed = input.id.trim();
      if (
        trimmed.length > MAX_MISSION_ID_LENGTH ||
        !MISSION_ID_PATTERN.test(trimmed)
      ) {
        errors.push(
          `id must match ${MISSION_ID_PATTERN.source} and be at most ${MAX_MISSION_ID_LENGTH} characters`,
        );
      } else {
        id = trimmed;
      }
    }
  }
  const projectId =
    typeof input.projectId === "string" ? input.projectId.trim() : "";
  if (!projectId) errors.push("projectId is required");
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    errors.push("name is required");
  } else if (name.length > MAX_MISSION_NAME_LENGTH) {
    errors.push(
      `name must be at most ${MAX_MISSION_NAME_LENGTH} characters`,
    );
  }
  let scope: Record<string, unknown> = {};
  let scopeSerialized = "{}";
  if (input.scope !== undefined && input.scope !== null) {
    if (!isPlainRecord(input.scope)) {
      errors.push("scope must be an object");
    } else {
      try {
        const serialized = JSON.stringify(input.scope);
        if (typeof serialized !== "string") {
          errors.push("scope must be JSON serializable");
        } else if (
          new TextEncoder().encode(serialized).length >
          MAX_MISSION_SCOPE_BYTES
        ) {
          errors.push(
            `scope must be at most ${MAX_MISSION_SCOPE_BYTES} bytes`,
          );
        } else {
          scope = input.scope;
          scopeSerialized = serialized;
        }
      } catch {
        errors.push("scope must be JSON serializable");
      }
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  const candidate = { id, projectId, name, scope };
  const serializedCandidate = JSON.stringify({
    id,
    projectId,
    name,
    scope: JSON.parse(scopeSerialized),
  });
  if (containsSensitiveText(serializedCandidate, knownSecrets)) {
    return {
      ok: false,
      errors: ["mission input must not contain secrets"],
    };
  }
  return { ok: true, value: candidate };
}
