export const AUTONOMY_LEVELS = [0, 1, 2, 3, 4] as const;

export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];

export const CHANGE_NATURES = [
  "read",
  "write",
  "integration",
  "publication",
  "control",
] as const;

export type ChangeNature = (typeof CHANGE_NATURES)[number];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidLevel(value: unknown): value is AutonomyLevel {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= 4
  );
}

export function normalizeBranchName(branch: string): string {
  let value = branch.trim();
  if (value.startsWith("refs/remotes/")) {
    const rest = value.slice("refs/remotes/".length);
    const slash = rest.indexOf("/");
    value = slash >= 0 ? rest.slice(slash + 1) : rest;
  } else if (value.startsWith("refs/heads/")) {
    value = value.slice("refs/heads/".length);
  }
  return value;
}

export function validateAutonomyPolicy(
  policy: Record<string, unknown>,
): string[] {
  const errors: string[] = [];
  if (!isValidLevel(policy.autonomy)) {
    errors.push("autonomy must be an integer between 0 and 4");
  }
  if (policy.autonomyByBranch !== undefined) {
    if (!isRecord(policy.autonomyByBranch)) {
      errors.push(
        "autonomyByBranch must be an object mapping branches to levels 0-4",
      );
    } else {
      for (const [branch, level] of Object.entries(policy.autonomyByBranch)) {
        if (!branch.trim()) {
          errors.push("autonomyByBranch branch keys must be non-empty");
        }
        if (!isValidLevel(level)) {
          errors.push(
            `autonomyByBranch.${branch} must be an integer between 0 and 4`,
          );
        }
      }
    }
  }
  if (policy.autonomyByChangeNature !== undefined) {
    if (!isRecord(policy.autonomyByChangeNature)) {
      errors.push(
        "autonomyByChangeNature must be an object mapping change natures to levels 0-4",
      );
    } else {
      for (const [nature, level] of Object.entries(
        policy.autonomyByChangeNature,
      )) {
        if (!(CHANGE_NATURES as readonly string[]).includes(nature)) {
          errors.push(
            `autonomyByChangeNature.${nature} must be one of ${CHANGE_NATURES.join(", ")}`,
          );
        }
        if (!isValidLevel(level)) {
          errors.push(
            `autonomyByChangeNature.${nature} must be an integer between 0 and 4`,
          );
        }
      }
    }
  }
  if (policy.allowedBranches !== undefined) {
    if (
      !Array.isArray(policy.allowedBranches) ||
      policy.allowedBranches.length === 0 ||
      !policy.allowedBranches.every(
        (branch) => typeof branch === "string" && branch.trim().length > 0,
      )
    ) {
      errors.push("allowedBranches must be a non-empty string array");
    }
  }
  if (policy.allowedEnvironments !== undefined) {
    if (
      !Array.isArray(policy.allowedEnvironments) ||
      policy.allowedEnvironments.length === 0 ||
      !policy.allowedEnvironments.every(
        (environment) =>
          typeof environment === "string" && environment.trim().length > 0,
      )
    ) {
      errors.push("allowedEnvironments must be a non-empty string array");
    }
  }
  if (policy.allowedChangeNatures !== undefined) {
    if (
      !Array.isArray(policy.allowedChangeNatures) ||
      policy.allowedChangeNatures.length === 0 ||
      !policy.allowedChangeNatures.every(
        (nature): nature is string => typeof nature === "string",
      ) ||
      !policy.allowedChangeNatures.every((nature) =>
        (CHANGE_NATURES as readonly string[]).includes(nature),
      )
    ) {
      errors.push(
        `allowedChangeNatures must be a non-empty array of ${CHANGE_NATURES.join(", ")}`,
      );
    }
  }
  return errors;
}

export interface AutonomyResolution {
  baseline: number;
  branch: string;
  changeNature: ChangeNature;
  branchOverride: number | null;
  natureOverride: number | null;
  level: number;
  valid: boolean;
  reasons: string[];
}

/**
 * Resolves the autonomy ceiling for a project policy in one branch and change
 * nature context. The project baseline is the ceiling; branch and nature
 * overrides can only tighten it. Missing or invalid overrides never grant more
 * authority than the project baseline.
 */
export function resolveAutonomyLevel(
  policy: Record<string, unknown>,
  context: { branch: string; changeNature: ChangeNature },
): AutonomyResolution {
  const reasons: string[] = [];
  const baseline = isValidLevel(policy.autonomy) ? policy.autonomy : 0;
  if (!isValidLevel(policy.autonomy)) {
    reasons.push("autonomy must be an integer between 0 and 4");
  }
  const branch = normalizeBranchName(context.branch);
  let branchOverride: number | null = null;
  if (policy.autonomyByBranch !== undefined) {
    if (!isRecord(policy.autonomyByBranch)) {
      reasons.push("autonomyByBranch must be an object");
    } else {
      for (const [rawKey, rawLevel] of Object.entries(
        policy.autonomyByBranch,
      )) {
        if (normalizeBranchName(rawKey) !== branch) continue;
        if (isValidLevel(rawLevel)) {
          branchOverride =
            branchOverride === null
              ? rawLevel
              : Math.min(branchOverride, rawLevel);
        } else {
          reasons.push(`autonomyByBranch.${rawKey} is invalid`);
        }
      }
    }
  }
  let natureOverride: number | null = null;
  if (policy.autonomyByChangeNature !== undefined) {
    if (!isRecord(policy.autonomyByChangeNature)) {
      reasons.push("autonomyByChangeNature must be an object");
    } else {
      const rawLevel = policy.autonomyByChangeNature[context.changeNature];
      if (rawLevel !== undefined) {
        if (isValidLevel(rawLevel)) natureOverride = rawLevel;
        else
          reasons.push(
            `autonomyByChangeNature.${context.changeNature} is invalid`,
          );
      }
    }
  }
  const level = Math.min(
    baseline,
    branchOverride ?? 4,
    natureOverride ?? 4,
  );
  return {
    baseline,
    branch,
    changeNature: context.changeNature,
    branchOverride,
    natureOverride,
    level,
    valid: reasons.length === 0,
    reasons,
  };
}
