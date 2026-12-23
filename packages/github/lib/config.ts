import {
  REPOSITORY_NAME_PATTERN,
  TASK_KINDS,
  type TaskKind,
} from "@software-factory/core";
import type {
  DecompositionPublishMode,
  GitHubProjectConfig,
} from "./contracts";

export type GitHubConfigValidation =
  | { ok: true; config: GitHubProjectConfig }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringList(value: unknown): string[] | null {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !item.trim()) return null;
    items.push(item.trim());
  }
  return [...new Set(items)];
}

export function validateGitHubProjectConfig(
  raw: unknown,
): GitHubConfigValidation {
  if (!isRecord(raw))
    return { ok: false, error: "github config must be an object" };
  if (typeof raw.repository !== "string")
    return { ok: false, error: "github.repository is required" };
  const repository = raw.repository.trim();
  if (!REPOSITORY_NAME_PATTERN.test(repository))
    return { ok: false, error: "github.repository must be owner/repo" };

  const allowedLabels = stringList(raw.allowedLabels);
  if (allowedLabels === null)
    return { ok: false, error: "github.allowedLabels must be strings" };
  const allowedCommands = stringList(raw.allowedCommands);
  if (allowedCommands === null)
    return { ok: false, error: "github.allowedCommands must be strings" };
  const authorizedAuthors = stringList(raw.authorizedAuthors);
  if (authorizedAuthors === null)
    return { ok: false, error: "github.authorizedAuthors must be strings" };

  const rawMapping = raw.taskMapping ?? {};
  if (!isRecord(rawMapping))
    return { ok: false, error: "github.taskMapping must be an object" };
  const taskMapping: Record<string, TaskKind> = {};
  for (const [rawToken, task] of Object.entries(rawMapping)) {
    const token = rawToken.trim();
    if (!token)
      return {
        ok: false,
        error: "github.taskMapping keys must be non-empty",
      };
    if (Object.prototype.hasOwnProperty.call(taskMapping, token))
      return {
        ok: false,
        error: `github.taskMapping.${token} is duplicated`,
      };
    if (typeof task !== "string" || !TASK_KINDS.includes(task as TaskKind))
      return {
        ok: false,
        error: `github.taskMapping.${token} must be a valid Task`,
      };
    taskMapping[token] = task as TaskKind;
  }
  for (const token of [...allowedLabels, ...allowedCommands]) {
    if (!taskMapping[token])
      return {
        ok: false,
        error: `github.taskMapping.${token} is required`,
      };
  }

  const rawPublishDecomposition = raw.publishDecomposition ?? "none";
  if (
    rawPublishDecomposition !== "none" &&
    rawPublishDecomposition !== "comment" &&
    rawPublishDecomposition !== "sub-issues"
  )
    return {
      ok: false,
      error:
        "github.publishDecomposition must be none, comment or sub-issues",
    };

  return {
    ok: true,
    config: {
      repository,
      allowedLabels,
      allowedCommands,
      authorizedAuthors,
      taskMapping,
      publishDecomposition:
        rawPublishDecomposition as DecompositionPublishMode,
    },
  };
}

export function parseGitHubProjectConfig(
  raw: unknown,
): GitHubProjectConfig | null {
  const result = validateGitHubProjectConfig(raw);
  return result.ok ? result.config : null;
}
