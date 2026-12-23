import { findJsonObject, tryParse } from "./final-answer";
import { type SpecDocument, validateSpecDocument } from "./spec";
import { normalizeWorkPath } from "./work-graph";

export interface DecompositionSlice {
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  readinessCriteria: string[];
  /** Repository paths the slice expects to change; none means unknown. */
  paths?: string[];
}

export interface DecompositionPlan {
  slices: DecompositionSlice[];
  /** Present when the plan answers a planning conversation. */
  spec?: SpecDocument;
  reply?: string;
}

export interface DecompositionIssueRef {
  repository: string;
  number: number;
  id?: string;
}

export interface DecompositionArtifact {
  version: 1;
  issue?: DecompositionIssueRef;
  slices: DecompositionSlice[];
  spec?: SpecDocument;
  reply?: string;
}

export type DecompositionValidation =
  | { ok: true; plan: DecompositionPlan }
  | { ok: false; error: string };

export type DecompositionArtifactValidation =
  | { ok: true; artifact: DecompositionArtifact }
  | { ok: false; error: string };

const SLICE_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function stringList(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const items: string[] = [];
  for (const item of value) {
    const normalized = nonEmptyString(item);
    if (!normalized) return null;
    items.push(normalized);
  }
  return items;
}

export function validateDecompositionPlan(
  raw: unknown,
): DecompositionValidation {
  if (!isRecord(raw))
    return { ok: false, error: "decomposition must be an object" };
  if (!Array.isArray(raw.slices) || raw.slices.length === 0)
    return { ok: false, error: "decomposition.slices must be a non-empty array" };

  const slices: DecompositionSlice[] = [];
  const keys = new Set<string>();
  for (const [index, entry] of raw.slices.entries()) {
    if (!isRecord(entry))
      return {
        ok: false,
        error: `decomposition.slices[${index}] must be an object`,
      };
    const key = nonEmptyString(entry.key ?? entry.id);
    if (!key || !SLICE_KEY.test(key))
      return {
        ok: false,
        error: `decomposition.slices[${index}].key is invalid`,
      };
    if (keys.has(key))
      return { ok: false, error: `duplicate slice key ${key}` };
    keys.add(key);
    const title = nonEmptyString(entry.title);
    if (!title)
      return { ok: false, error: `slice ${key} requires a title` };
    const description = nonEmptyString(entry.description);
    if (!description)
      return { ok: false, error: `slice ${key} requires a description` };

    const rawDependencies = entry.dependencies ?? [];
    const dependencies = stringList(rawDependencies);
    if (dependencies === null)
      return {
        ok: false,
        error: `slice ${key} dependencies must be a string list`,
      };
    const uniqueDependencies = [...new Set(dependencies)];

    const rawCriteria =
      entry.readinessCriteria ??
      entry.readiness_criteria ??
      entry.criteria ??
      entry.acceptanceCriteria;
    const readinessCriteria = stringList(rawCriteria);
    if (readinessCriteria === null || readinessCriteria.length === 0)
      return {
        ok: false,
        error: `slice ${key} requires readiness criteria`,
      };

    const rawPaths = entry.paths ?? [];
    const paths = Array.isArray(rawPaths)
      ? rawPaths.map(normalizeWorkPath)
      : [null];
    if (paths.includes(null))
      return {
        ok: false,
        error: `slice ${key} paths must be a list of repository paths`,
      };

    slices.push({
      key,
      title,
      description,
      dependencies: uniqueDependencies,
      readinessCriteria,
      ...(paths.length > 0 ? { paths: [...new Set(paths as string[])] } : {}),
    });
  }

  for (const slice of slices) {
    for (const dependency of slice.dependencies) {
      if (!keys.has(dependency))
        return {
          ok: false,
          error: `slice ${slice.key} depends on unknown slice ${dependency}`,
        };
    }
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const byKey = new Map(slices.map((slice) => [slice.key, slice]));
  const visit = (key: string): string | null => {
    if (visiting.has(key))
      return `dependency cycle involving slice ${key}`;
    if (visited.has(key)) return null;
    visiting.add(key);
    for (const dependency of byKey.get(key)?.dependencies ?? []) {
      const failure = visit(dependency);
      if (failure) return failure;
    }
    visiting.delete(key);
    visited.add(key);
    return null;
  };
  for (const slice of slices) {
    const failure = visit(slice.key);
    if (failure) return { ok: false, error: failure };
  }

  let spec: SpecDocument | undefined;
  if (raw.spec !== undefined) {
    const validated = validateSpecDocument(raw.spec);
    if (!validated.ok) return validated;
    spec = validated.document;
  }
  const reply = nonEmptyString(raw.reply)?.slice(0, 8_000);
  return {
    ok: true,
    plan: { slices, ...(spec ? { spec } : {}), ...(reply ? { reply } : {}) },
  };
}

export function extractDecompositionPlan(
  text: string,
): DecompositionValidation {
  const plan = findJsonObject(text, "slices");
  return plan
    ? validateDecompositionPlan(plan)
    : {
        ok: false,
        error: "decomposition output must contain a JSON object with slices",
      };
}

function parseIssueRef(
  raw: unknown,
): { ok: true; issue: DecompositionIssueRef } | { ok: false; error: string } {
  if (!isRecord(raw))
    return { ok: false, error: "decomposition.issue must be an object" };
  const repository = nonEmptyString(raw.repository);
  if (!repository)
    return { ok: false, error: "decomposition.issue.repository is required" };
  if (
    typeof raw.number !== "number" ||
    !Number.isSafeInteger(raw.number) ||
    raw.number < 1
  )
    return { ok: false, error: "decomposition.issue.number is invalid" };
  if (raw.id !== undefined && typeof raw.id !== "string")
    return { ok: false, error: "decomposition.issue.id must be a string" };
  return {
    ok: true,
    issue: {
      repository,
      number: raw.number,
      ...(typeof raw.id === "string" && raw.id ? { id: raw.id } : {}),
    },
  };
}

export function parseDecompositionArtifact(
  content: string,
): DecompositionArtifactValidation {
  const parsed = tryParse(content);
  if (!isRecord(parsed))
    return { ok: false, error: "decomposition artifact must be JSON" };
  if (parsed.version !== 1)
    return { ok: false, error: "decomposition artifact version must be 1" };
  const plan = validateDecompositionPlan(parsed);
  if (!plan.ok) return plan;
  let issue: DecompositionIssueRef | undefined;
  if (parsed.issue !== undefined) {
    const parsedIssue = parseIssueRef(parsed.issue);
    if (!parsedIssue.ok) return parsedIssue;
    issue = parsedIssue.issue;
  }
  return {
    ok: true,
    artifact: {
      version: 1,
      ...(issue ? { issue } : {}),
      ...plan.plan,
    },
  };
}

export function createDecompositionArtifact(input: {
  issue?: DecompositionIssueRef;
  plan: DecompositionPlan;
}): DecompositionArtifact {
  const validated = validateDecompositionPlan(input.plan);
  if (!validated.ok)
    throw new Error(`invalid decomposition plan: ${validated.error}`);
  return {
    version: 1,
    ...(input.issue ? { issue: { ...input.issue } } : {}),
    ...validated.plan,
  };
}
