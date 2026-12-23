import { isPlainObject } from "./context";

/** Something visible on a page, the way a person would describe it. */
export interface QaTarget {
  role?: string;
  name?: string;
  label?: string;
  text?: string;
  /** Text of the row, item or region that holds it, when names repeat. */
  within?: string;
}

/** What a person wants to achieve, and how much effort is acceptable. */
export interface QaIntention {
  id: string;
  /** In the words of the domain, never in the words of the screen's code. */
  goal: string;
  /** Positions, from 1, of the Spec's criteria that this proves. */
  criteria: number[];
  start: string;
  /** The expected path: one entry for each interaction. */
  path: string[];
  /** Interactions beyond the expected path that are still acceptable. */
  maxDeviations: number;
  /** What the page must show at the end. The system checks it. */
  result: QaTarget[];
  phone: boolean;
}

/** A contract that a machine can check without judging anything. */
export type QaCheck = { id: string; criteria: number[] } & (
  | {
      kind: "http";
      method: string;
      path: string;
      body: unknown;
      status: number;
      /** JSON Schema subset: type, required, properties, items, enum. */
      schema: Record<string, unknown> | null;
    }
  | {
      kind: "command";
      /** Name of a command of `policy.qa.commands`. */
      command: string;
      exitCode: number;
      contains: string | null;
    }
);

export interface QaPlan {
  intentions: QaIntention[];
  checks: QaCheck[];
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"];
const MAX_ENTRIES = 40;

class Invalid extends Error {}

function textOf(value: unknown, field: string, limit = 500): string {
  if (typeof value !== "string" || !value.trim() || value.length > limit)
    throw new Invalid(`${field} must be a short text`);
  return value.trim();
}

function pathOf(value: unknown, field: string): string {
  const text = textOf(value, field);
  // A journey starts in the application under test, never somewhere else.
  if (!text.startsWith("/") || text.startsWith("//"))
    throw new Invalid(`${field} must be a path such as /cart`);
  return text;
}

function integerOf(
  value: unknown,
  field: string,
  [min, max]: [number, number],
): number {
  if (!Number.isInteger(value) || Number(value) < min || Number(value) > max)
    throw new Invalid(`${field} must be an integer from ${min} to ${max}`);
  return Number(value);
}

function listOf(value: unknown, field: string): unknown[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > MAX_ENTRIES)
    throw new Invalid(`${field} must be a list`);
  return value;
}

function targetOf(value: unknown, field: string): QaTarget {
  if (!isPlainObject(value)) throw new Invalid(`${field} must be an object`);
  const target: QaTarget = {};
  for (const [key, entry] of Object.entries(value)) {
    if (!["role", "name", "label", "text", "within"].includes(key))
      throw new Invalid(`${field} has an unknown field: ${key}`);
    target[key as keyof QaTarget] = textOf(entry, `${field}.${key}`);
  }
  if (!target.role && !target.label && !target.text)
    throw new Invalid(`${field} needs role, label or text`);
  return target;
}

/** Reads the QA part of a Spec, refusing what the QA could not execute. */
export function validateQaPlan(
  raw: unknown,
  criteriaCount: number,
): { ok: true; plan: QaPlan } | { ok: false; error: string } {
  const ids = new Set<string>();
  const common = (entry: unknown, field: string) => {
    if (!isPlainObject(entry)) throw new Invalid(`${field} must be an object`);
    const id = textOf(entry.id, `${field}.id`, 60);
    if (!SLUG.test(id)) throw new Invalid(`${field}.id must be like-this`);
    if (ids.has(id)) throw new Invalid(`${field}.id repeats ${id}`);
    ids.add(id);
    return {
      source: entry,
      id,
      criteria: listOf(entry.criteria, `${field}.criteria`).map((position) =>
        integerOf(position, `${field}.criteria`, [1, criteriaCount]),
      ),
    };
  };
  try {
    if (!isPlainObject(raw)) throw new Invalid("qa must be an object");
    const intentions = listOf(raw.intentions, "qa.intentions").map(
      (entry, index): QaIntention => {
        const field = `qa.intentions[${index}]`;
        const { source, id, criteria } = common(entry, field);
        const path = listOf(source.path, `${field}.path`).map((step) =>
          textOf(step, `${field}.path`),
        );
        const result = listOf(source.result, `${field}.result`).map((target) =>
          targetOf(target, `${field}.result`),
        );
        if (path.length === 0) throw new Invalid(`${field}.path is required`);
        if (result.length === 0)
          throw new Invalid(`${field}.result is required`);
        return {
          id,
          goal: textOf(source.goal, `${field}.goal`),
          criteria,
          start: pathOf(source.start, `${field}.start`),
          path,
          maxDeviations: integerOf(
            source.maxDeviations ?? 1,
            `${field}.maxDeviations`,
            [0, 20],
          ),
          result,
          phone: source.phone === true,
        };
      },
    );
    const checks = listOf(raw.checks, "qa.checks").map((entry, index) => {
      const field = `qa.checks[${index}]`;
      const { source, id, criteria } = common(entry, field);
      if (source.kind === "command")
        return {
          id,
          criteria,
          kind: "command",
          command: textOf(source.command, `${field}.command`),
          exitCode: integerOf(
            source.exitCode ?? 0,
            `${field}.exitCode`,
            [0, 255],
          ),
          contains:
            source.contains === undefined || source.contains === null
              ? null
              : textOf(source.contains, `${field}.contains`),
        } satisfies QaCheck;
      if (source.kind !== "http")
        throw new Invalid(`${field}.kind must be http or command`);
      const method = String(source.method ?? "GET").toUpperCase();
      if (!METHODS.includes(method))
        throw new Invalid(`${field}.method must be ${METHODS.join(", ")}`);
      if (source.schema != null && !isPlainObject(source.schema))
        throw new Invalid(`${field}.schema must be an object`);
      return {
        id,
        criteria,
        kind: "http",
        method,
        path: pathOf(source.path, `${field}.path`),
        body: source.body ?? null,
        status: integerOf(source.status ?? 200, `${field}.status`, [100, 599]),
        schema: (source.schema as Record<string, unknown> | undefined) ?? null,
      } satisfies QaCheck;
    });
    return { ok: true, plan: { intentions, checks } };
  } catch (error) {
    if (error instanceof Invalid) return { ok: false, error: error.message };
    throw error;
  }
}

/** Positions, from 1, of the criteria that no intention or check proves. */
export function uncoveredCriteria(
  criteriaCount: number,
  plan: QaPlan,
): number[] {
  const covered = new Set(
    [...plan.intentions, ...plan.checks].flatMap(({ criteria }) => criteria),
  );
  return Array.from({ length: criteriaCount }, (_, index) => index + 1).filter(
    (position) => !covered.has(position),
  );
}
