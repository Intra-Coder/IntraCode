import { isPlainObject } from "./context";
import type { QaCheck, QaIntention } from "./qa-plan";
import { QA_SIGNALS, type QaFinding, type QaTrail } from "./qa-verdict";

/** A path that a fixed defect left behind, repeated in later assessments. */
export interface QaRegression {
  id: string;
  intention: QaIntention;
  /** Steps as the browser recorded them; only the browser reads them. */
  steps: unknown[];
}

/** What one Run of the QA has to do. */
export interface QaAssignment {
  assessmentId: string;
  /** The commit under test, or null for the base of the project. */
  commit: string | null;
  /** Branches of IntraCode where the commit may be found. */
  branches: string[];
  /** An environment that is already served, or null for the worktree's own. */
  address: string | null;
  /** The part without an agent. Only the first Run has it. */
  audit: {
    starts: string[];
    checks: QaCheck[];
    regressions: QaRegression[];
  } | null;
  /** Null when the agent has to propose the intentions first. */
  intention: QaIntention | null;
}

/** What one Run of the QA observed. Its verdict is not here on purpose. */
export interface QaReport {
  audit: { findings: QaFinding[]; pages: string[]; passed: string[] } | null;
  trail: QaTrail | null;
  /** Steps that reached the result and can be repeated without an agent. */
  replay: unknown[] | null;
  /** The intentions that the agent proposed, still unchecked. */
  proposal: unknown;
}

export const QA_FILE_TYPES = {
  png: "image/png",
  webm: "video/webm",
  json: "application/json",
  yaml: "text/yaml",
  ts: "text/plain",
} as const;

const texts = (value: unknown, limit = 200): string[] | null =>
  Array.isArray(value) &&
  value.length <= limit &&
  value.every((entry) => typeof entry === "string")
    ? value
    : null;

function trailOf(raw: unknown): QaTrail | null {
  if (
    !isPlainObject(raw) ||
    !["reached", "gave-up", "unfinished"].includes(String(raw.outcome)) ||
    !Array.isArray(raw.steps) ||
    raw.steps.length > 200 ||
    !(raw.shortest === null || Number.isInteger(raw.shortest))
  )
    return null;
  const valid = raw.steps.every(
    (step) =>
      isPlainObject(step) &&
      typeof step.action === "string" &&
      typeof step.target === "string" &&
      typeof step.address === "string" &&
      Number.isFinite(step.at) &&
      (step.picture === null || typeof step.picture === "string") &&
      Array.isArray(step.signals) &&
      step.signals.every(
        (signal: unknown) =>
          isPlainObject(signal) &&
          Object.hasOwn(
            QA_SIGNALS,
            String((signal as Record<string, unknown>).kind),
          ) &&
          typeof signal.detail === "string",
      ),
  );
  const { missed } = raw;
  const missedValid =
    missed === null ||
    (isPlainObject(missed) &&
      typeof missed.lookedFor === "string" &&
      typeof missed.reason === "string" &&
      [true, false, null].includes(missed.existsSomewhere as boolean | null) &&
      typeof missed.appearsOnReload === "boolean");
  const { partial } = raw;
  const partialValid =
    partial == null ||
    (isPlainObject(partial) &&
      typeof partial.expected === "string" &&
      typeof partial.shown === "string");
  return valid && missedValid && partialValid
    ? (raw as unknown as QaTrail)
    : null;
}

/** Reads what a Runner sent, refusing what no verdict could rest on. */
export function parseQaReport(
  raw: unknown,
): { ok: true; report: QaReport } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "report is required" };
  let audit: QaReport["audit"] = null;
  if (raw.audit != null) {
    const source = isPlainObject(raw.audit) ? raw.audit : {};
    const pages = texts(source.pages);
    const passed = texts(source.passed);
    const { findings } = source;
    if (
      !pages ||
      !passed ||
      !Array.isArray(findings) ||
      findings.length > 1_000 ||
      !findings.every(
        (finding) =>
          isPlainObject(finding) &&
          ["id", "kind", "address", "detail"].every(
            (field) => typeof finding[field] === "string",
          ) &&
          typeof finding.blocking === "boolean" &&
          typeof finding.repeated === "boolean",
      )
    )
      return { ok: false, error: "audit is invalid" };
    audit = { findings: findings as unknown as QaFinding[], pages, passed };
  }
  const trail = raw.trail == null ? null : trailOf(raw.trail);
  if (raw.trail != null && !trail)
    return { ok: false, error: "trail is invalid" };
  if (raw.replay != null && !Array.isArray(raw.replay))
    return { ok: false, error: "replay is invalid" };
  return {
    ok: true,
    report: {
      audit,
      trail,
      replay: (raw.replay as unknown[] | null | undefined) ?? null,
      proposal: raw.proposal ?? null,
    },
  };
}
