import { isPlainObject } from "./context";
import { containsSensitiveText } from "./redaction";
import {
  normalizeVisualEvidenceDevice,
  visualEvidenceDeviceMatches,
  type VisualEvidenceBinding,
  type VisualEvidenceDevice,
  type VisualEvidenceMetadata,
  type VisualEvidenceRefusalReason,
} from "./visual-evidence";

export const VISUAL_CAPTURE_CONTRACT_KIND = "visual-capture-contract";
export const VISUAL_CAPTURE_CONTRACT_VERSION = 1;

export const VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS = [
  "missing-field",
  "invalid-field",
  "empty-scenarios",
  "duplicate-scenario",
  "unsupported-version",
  "secret-detected",
] as const;

export type VisualCaptureContractRefusalReason =
  (typeof VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS)[number];

export interface VisualCaptureScenario {
  scenario: string;
  device: VisualEvidenceDevice;
  steps: string[];
  expectedResult: string;
}

export interface VisualCaptureContract {
  version: 1;
  kind: "visual-capture-contract";
  scenarios: VisualCaptureScenario[];
}

export type VisualCaptureContractValidation =
  | { ok: true; contract: VisualCaptureContract }
  | {
      ok: false;
      reasons: VisualCaptureContractRefusalReason[];
      errors: string[];
      error: string;
    };

export interface VisualCaptureScenarioMatchResult {
  ok: boolean;
  reasons: VisualEvidenceRefusalReason[];
  error?: string;
}

export interface VisualCaptureCoverage {
  ok: boolean;
  reasons: VisualEvidenceRefusalReason[];
  covered: VisualCaptureScenario[];
  missing: VisualCaptureScenario[];
  error?: string;
}

export interface ValidateVisualCaptureContractOptions {
  knownSecrets?: readonly (string | null | undefined)[];
}

const COMMIT_RE = /^[a-f0-9]{40}$/;

function orderedReasons(
  reasons: Set<VisualCaptureContractRefusalReason>,
): VisualCaptureContractRefusalReason[] {
  return VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function errorMessage(
  reasons: readonly VisualCaptureContractRefusalReason[],
): string {
  return `invalid capture contract: ${reasons.join(", ")}`;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

function normalizeDevice(
  raw: unknown,
  reasons: Set<VisualCaptureContractRefusalReason>,
): VisualEvidenceDevice | null {
  const normalized = normalizeVisualEvidenceDevice(raw);
  for (const reason of normalized.reasons) reasons.add(reason);
  return normalized.device;
}

function normalizeSteps(
  raw: unknown,
  reasons: Set<VisualCaptureContractRefusalReason>,
): string[] | null {
  if (raw === undefined || raw === null) {
    reasons.add("missing-field");
    return null;
  }
  if (!Array.isArray(raw)) {
    reasons.add("invalid-field");
    return null;
  }
  if (raw.length === 0) {
    reasons.add("missing-field");
    return null;
  }
  const steps: string[] = [];
  let invalid = false;
  let missing = false;
  for (const entry of raw) {
    if (typeof entry !== "string") {
      invalid = true;
      continue;
    }
    const value = entry.trim();
    if (!value) {
      missing = true;
      continue;
    }
    steps.push(value);
  }
  if (invalid) reasons.add("invalid-field");
  if (missing) reasons.add("missing-field");
  return invalid || missing ? null : steps;
}

function normalizeExpectedResult(
  raw: unknown,
  reasons: Set<VisualCaptureContractRefusalReason>,
): string | null {
  if (raw === undefined || raw === null) {
    reasons.add("missing-field");
    return null;
  }
  const value = nonEmptyString(raw);
  if (!value) {
    reasons.add(
      typeof raw === "string" ? "missing-field" : "invalid-field",
    );
    return null;
  }
  return value;
}

function normalizeScenario(
  raw: unknown,
  reasons: Set<VisualCaptureContractRefusalReason>,
): VisualCaptureScenario | null {
  if (!isPlainObject(raw)) {
    reasons.add("invalid-field");
    return null;
  }
  if (raw.scenario === undefined || raw.scenario === null) {
    reasons.add("missing-field");
    return null;
  }
  const scenario = nonEmptyString(raw.scenario);
  if (!scenario) {
    reasons.add(
      typeof raw.scenario === "string" ? "missing-field" : "invalid-field",
    );
  }
  const device = normalizeDevice(raw.device, reasons);
  const steps = normalizeSteps(raw.steps, reasons);
  const expectedResult = normalizeExpectedResult(raw.expectedResult, reasons);
  if (!scenario || !device || !steps || !expectedResult) return null;
  return { scenario, device, steps, expectedResult };
}

function scenarioKey(scenario: VisualCaptureScenario): string {
  return JSON.stringify([
    scenario.scenario,
    scenario.device.name,
    scenario.device.viewportWidth,
    scenario.device.viewportHeight,
    scenario.device.pixelRatio ?? null,
  ]);
}

export function validateVisualCaptureContract(
  raw: unknown,
  options: ValidateVisualCaptureContractOptions = {},
): VisualCaptureContractValidation {
  const reasons = new Set<VisualCaptureContractRefusalReason>();
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing-field"],
      errors: ["contract must be an object"],
      error: errorMessage(["missing-field"]),
    };
  }

  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    serialized = "";
  }
  if (serialized && containsSensitiveText(serialized, options.knownSecrets))
    reasons.add("secret-detected");

  if (raw.version === undefined || raw.version === null) {
    reasons.add("missing-field");
  } else if (raw.version !== VISUAL_CAPTURE_CONTRACT_VERSION) {
    reasons.add("unsupported-version");
  }
  if (raw.kind !== undefined && raw.kind !== VISUAL_CAPTURE_CONTRACT_KIND)
    reasons.add("invalid-field");

  let scenarios: VisualCaptureScenario[] | null = null;
  if (raw.scenarios === undefined || raw.scenarios === null) {
    reasons.add("missing-field");
  } else if (!Array.isArray(raw.scenarios)) {
    reasons.add("invalid-field");
  } else if (raw.scenarios.length === 0) {
    reasons.add("empty-scenarios");
  } else {
    const normalized: VisualCaptureScenario[] = [];
    const seen = new Set<string>();
    let failed = false;
    for (const entry of raw.scenarios) {
      const scenario = normalizeScenario(entry, reasons);
      if (!scenario) {
        failed = true;
        continue;
      }
      const key = scenarioKey(scenario);
      if (seen.has(key)) {
        reasons.add("duplicate-scenario");
        failed = true;
        continue;
      }
      seen.add(key);
      normalized.push(scenario);
    }
    if (!failed) scenarios = normalized;
  }

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      errors: ordered.map((reason) => `contract ${reason}`),
      error: errorMessage(ordered),
    };
  }
  return {
    ok: true,
    contract: {
      version: VISUAL_CAPTURE_CONTRACT_VERSION,
      kind: VISUAL_CAPTURE_CONTRACT_KIND,
      scenarios: scenarios!,
    },
  };
}

export function createVisualCaptureContract(
  raw: unknown,
  options: ValidateVisualCaptureContractOptions = {},
): VisualCaptureContract {
  const validation = validateVisualCaptureContract(raw, options);
  if (!validation.ok) throw new Error(validation.error);
  return validation.contract;
}

function sameSteps(left: readonly string[], right: readonly string[]): boolean {
  return (
    left.length === right.length &&
    left.every((step, index) => step === right[index])
  );
}

function sameDevice(
  expected: VisualEvidenceDevice,
  actual: VisualEvidenceDevice,
): boolean {
  return visualEvidenceDeviceMatches(expected, actual);
}

export function scenarioMatchesEvidence(
  scenario: VisualCaptureScenario,
  evidence: Pick<
    VisualEvidenceMetadata,
    "scenario" | "device" | "steps" | "expectedResult"
  >,
): boolean {
  return (
    scenario.scenario === evidence.scenario &&
    sameDevice(scenario.device, evidence.device) &&
    sameSteps(scenario.steps, evidence.steps) &&
    scenario.expectedResult === evidence.expectedResult
  );
}

export function validateVisualEvidenceAgainstContract(
  evidence: Pick<
    VisualEvidenceMetadata,
    "scenario" | "device" | "steps" | "expectedResult"
  >,
  contract: VisualCaptureContract,
): VisualCaptureScenarioMatchResult {
  const matched = contract.scenarios.some((scenario) =>
    scenarioMatchesEvidence(scenario, evidence),
  );
  if (matched) return { ok: true, reasons: [] };
  const reasons: VisualEvidenceRefusalReason[] = ["contract-mismatch"];
  return {
    ok: false,
    reasons,
    error: "invalid visual evidence: contract-mismatch",
  };
}

function evidenceMatchesBinding(
  evidence: Pick<
    VisualEvidenceMetadata,
    "runId" | "baseRef" | "baseCommit" | "evaluatedCommit"
  >,
  expected: VisualEvidenceBinding | undefined,
): boolean {
  if (!expected) return true;
  if (expected.runId !== undefined && evidence.runId !== expected.runId)
    return false;
  if (expected.baseRef !== undefined && evidence.baseRef !== expected.baseRef)
    return false;
  if (
    expected.baseCommit !== undefined &&
    evidence.baseCommit !== expected.baseCommit
  )
    return false;
  if (
    expected.evaluatedCommit !== undefined &&
    evidence.evaluatedCommit !== expected.evaluatedCommit
  )
    return false;
  if (
    typeof evidence.evaluatedCommit !== "string" ||
    !COMMIT_RE.test(evidence.evaluatedCommit)
  )
    return false;
  return true;
}

export function evaluateVisualCaptureCoverage(
  contract: VisualCaptureContract,
  evidence: readonly Pick<
    VisualEvidenceMetadata,
    | "runId"
    | "baseRef"
    | "baseCommit"
    | "evaluatedCommit"
    | "scenario"
    | "device"
    | "steps"
    | "expectedResult"
  >[],
  options: { expected?: VisualEvidenceBinding } = {},
): VisualCaptureCoverage {
  const covered: VisualCaptureScenario[] = [];
  const missing: VisualCaptureScenario[] = [];
  for (const scenario of contract.scenarios) {
    const matched = evidence.some(
      (entry) =>
        scenarioMatchesEvidence(scenario, entry) &&
        evidenceMatchesBinding(entry, options.expected),
    );
    if (matched) covered.push(scenario);
    else missing.push(scenario);
  }
  if (missing.length === 0)
    return { ok: true, reasons: [], covered, missing };
  return {
    ok: false,
    reasons: ["missing-capture"],
    covered,
    missing,
    error: "invalid visual evidence: missing-capture",
  };
}
