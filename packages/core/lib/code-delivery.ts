import { createHash } from "node:crypto";
import { taskChangeNature } from "./authorization";
import { isPlainObject } from "./context";
import type { TaskKind } from "./types";

export const CODE_DELIVERY_ARTIFACT_KIND = "code-delivery";
export const CODE_DELIVERY_VERSION = 1;

export interface VerificationCommand {
  name: string;
  command: string;
}

/**
 * Resolves the deterministic checks mandated by the project policy for a
 * commit range. Without an explicit policy the default `diff-check` command
 * is mandatory so an arbitrary trivial check can never stand in for it.
 */
export function verificationCommandsFromPolicy(
  policy: Record<string, unknown>,
  baseCommit: string,
  commitSha: string,
): VerificationCommand[] {
  const raw = policy.verificationCommands;
  if (raw === undefined) {
    return [
      {
        name: "diff-check",
        command: `git diff --check ${baseCommit}..${commitSha}`,
      },
    ];
  }
  if (!Array.isArray(raw) || raw.length === 0)
    throw new Error("verificationCommands must be a non-empty array");
  const commands: VerificationCommand[] = [];
  const names = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    let name: string;
    let command: string;
    if (typeof entry === "string") {
      name = `check-${index + 1}`;
      command = entry;
    } else if (
      entry &&
      typeof entry === "object" &&
      !Array.isArray(entry) &&
      typeof (entry as Record<string, unknown>).name === "string" &&
      typeof (entry as Record<string, unknown>).command === "string"
    ) {
      name = ((entry as Record<string, unknown>).name as string).trim();
      command = ((entry as Record<string, unknown>).command as string).trim();
    } else {
      throw new Error(`verificationCommands[${index}] is invalid`);
    }
    if (!name || !command)
      throw new Error(`verificationCommands[${index}] is invalid`);
    if (names.has(name))
      throw new Error(`duplicate verification command ${name}`);
    names.add(name);
    commands.push({ name, command });
  }
  return commands;
}

export const CODE_DELIVERY_REFUSAL_REASONS = [
  "missing",
  "invalid",
  "not-write-task",
  "diff-corrupt",
  "checks-missing",
  "checks-failed",
  "harness-declaration",
  "evidence-corrupt",
  "binding-mismatch",
] as const;

export type CodeDeliveryRefusalReason =
  (typeof CODE_DELIVERY_REFUSAL_REASONS)[number];

export interface CodeDeliveryCheck {
  name: string;
  command: string;
  source: "runner";
  status: "passed" | "failed";
  exitCode: number | null;
  timedOut: boolean;
  outputChecksum: string;
  durationMs: number;
}

export interface CodeDeliveryEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}

export interface CodeDeliveryContract {
  version: 1;
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diff: string;
  diffChecksum: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
  bindingChecksum: string;
}

export interface CodeDeliveryInput {
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diff: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
}

export interface CodeDeliverySummary {
  version: 1;
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diffChecksum: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
  bindingChecksum: string;
}

export type CodeDeliveryValidation =
  | {
      ok: true;
      contract: CodeDeliveryContract;
      summary: CodeDeliverySummary;
    }
  | { ok: false; reasons: CodeDeliveryRefusalReason[]; error: string };

const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

export function codeDeliveryDiffChecksum(diff: string): string {
  return sha256(diff);
}

function canonicalBinding(contract: Omit<CodeDeliveryContract, "bindingChecksum">) {
  return JSON.stringify({
    version: contract.version,
    runId: contract.runId,
    task: contract.task,
    baseSha: contract.baseSha,
    commitSha: contract.commitSha,
    diffChecksum: contract.diffChecksum,
    checks: contract.checks.map((check) => ({
      name: check.name,
      command: check.command,
      source: check.source,
      status: check.status,
      exitCode: check.exitCode,
      timedOut: check.timedOut,
      outputChecksum: check.outputChecksum,
      durationMs: check.durationMs,
    })),
    evidence: contract.evidence.map((entry) => ({
      kind: entry.kind,
      checksum: entry.checksum,
      bytes: entry.bytes,
    })),
  });
}

export function codeDeliveryBindingChecksum(
  contract: Omit<CodeDeliveryContract, "bindingChecksum">,
): string {
  return sha256(canonicalBinding(contract));
}

function orderedReasons(
  reasons: Set<CodeDeliveryRefusalReason>,
): CodeDeliveryRefusalReason[] {
  return CODE_DELIVERY_REFUSAL_REASONS.filter((reason) => reasons.has(reason));
}

function errorMessage(reasons: CodeDeliveryRefusalReason[]): string {
  return `invalid code delivery contract: ${reasons.join(", ")}`;
}

function normalizeCheck(raw: unknown): CodeDeliveryCheck | null {
  if (!isPlainObject(raw)) return null;
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  const command = typeof raw.command === "string" ? raw.command.trim() : "";
  if (
    !name ||
    !command ||
    raw.source !== "runner" ||
    (raw.status !== "passed" && raw.status !== "failed") ||
    !(
      raw.exitCode === null ||
      (typeof raw.exitCode === "number" && Number.isInteger(raw.exitCode))
    ) ||
    typeof raw.timedOut !== "boolean" ||
    typeof raw.outputChecksum !== "string" ||
    !SHA256_RE.test(raw.outputChecksum) ||
    typeof raw.durationMs !== "number" ||
    !Number.isFinite(raw.durationMs) ||
    raw.durationMs < 0
  )
    return null;
  return {
    name,
    command,
    source: "runner",
    status: raw.status,
    exitCode: raw.exitCode as number | null,
    timedOut: raw.timedOut,
    outputChecksum: raw.outputChecksum,
    durationMs: raw.durationMs,
  };
}

function normalizeEvidence(raw: unknown): CodeDeliveryEvidence | null {
  if (!isPlainObject(raw)) return null;
  const kind = typeof raw.kind === "string" ? raw.kind.trim() : "";
  if (
    !kind ||
    typeof raw.checksum !== "string" ||
    !SHA256_RE.test(raw.checksum) ||
    typeof raw.bytes !== "number" ||
    !Number.isSafeInteger(raw.bytes) ||
    raw.bytes < 0
  )
    return null;
  return { kind, checksum: raw.checksum, bytes: raw.bytes };
}

export function validateCodeDelivery(raw: unknown): CodeDeliveryValidation {
  const reasons = new Set<CodeDeliveryRefusalReason>();
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing"],
      error: "invalid code delivery contract: missing",
    };
  }
  if (raw.version !== CODE_DELIVERY_VERSION) reasons.add("invalid");
  if (typeof raw.runId !== "string" || raw.runId.trim().length === 0)
    reasons.add("invalid");
  const task =
    typeof raw.task === "string" ? (raw.task as TaskKind) : ("" as TaskKind);
  if (!raw.task || taskChangeNature(task) !== "write") {
    reasons.add("not-write-task");
  }
  if (typeof raw.baseSha !== "string" || !COMMIT_RE.test(raw.baseSha))
    reasons.add("invalid");
  if (typeof raw.commitSha !== "string" || !COMMIT_RE.test(raw.commitSha))
    reasons.add("invalid");
  if (
    typeof raw.baseSha === "string" &&
    typeof raw.commitSha === "string" &&
    raw.baseSha === raw.commitSha
  )
    reasons.add("invalid");
  if (typeof raw.diff !== "string") {
    reasons.add("invalid");
  } else if (
    raw.diff.length > 0 &&
    typeof raw.diffChecksum === "string" &&
    codeDeliveryDiffChecksum(raw.diff) !== raw.diffChecksum
  ) {
    reasons.add("diff-corrupt");
  } else if (raw.diff === "") {
    reasons.add("diff-corrupt");
  }
  if (
    typeof raw.diffChecksum !== "string" ||
    !SHA256_RE.test(raw.diffChecksum)
  )
    reasons.add("invalid");

  const checks: CodeDeliveryCheck[] = [];
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    reasons.add("checks-missing");
  } else {
    const names = new Set<string>();
    for (const entry of raw.checks) {
      if (!isPlainObject(entry)) {
        reasons.add("invalid");
        continue;
      }
      if (entry.source !== "runner") {
        reasons.add("harness-declaration");
        reasons.add("invalid");
        continue;
      }
      const check = normalizeCheck(entry);
      if (!check) {
        reasons.add("invalid");
        continue;
      }
      if (names.has(check.name)) {
        reasons.add("invalid");
        continue;
      }
      names.add(check.name);
      const passed = check.status === "passed";
      const deterministicPass = !check.timedOut && check.exitCode === 0;
      if (passed !== deterministicPass) {
        reasons.add("invalid");
      }
      if (!passed || !deterministicPass) {
        reasons.add("checks-failed");
      }
      checks.push(check);
    }
  }

  const evidence: CodeDeliveryEvidence[] = [];
  if (!Array.isArray(raw.evidence) || raw.evidence.length === 0) {
    reasons.add("evidence-corrupt");
  } else {
    const kinds = new Set<string>();
    for (const entry of raw.evidence) {
      const normalized = normalizeEvidence(entry);
      if (!normalized || kinds.has(normalized.kind)) {
        reasons.add("evidence-corrupt");
        continue;
      }
      kinds.add(normalized.kind);
      if (
        normalized.kind === "diff" &&
        typeof raw.diffChecksum === "string" &&
        normalized.checksum !== raw.diffChecksum
      ) {
        reasons.add("evidence-corrupt");
      }
      evidence.push(normalized);
    }
    for (const required of ["diff", "report", "run-summary"] as const) {
      if (!kinds.has(required)) reasons.add("evidence-corrupt");
    }
  }

  const baseContract = {
    version: CODE_DELIVERY_VERSION,
    runId: typeof raw.runId === "string" ? raw.runId : "",
    task,
    baseSha: typeof raw.baseSha === "string" ? raw.baseSha : "",
    commitSha: typeof raw.commitSha === "string" ? raw.commitSha : "",
    diff: typeof raw.diff === "string" ? raw.diff : "",
    diffChecksum: typeof raw.diffChecksum === "string" ? raw.diffChecksum : "",
    checks,
    evidence,
  } as const;
  const bindingChecksum = codeDeliveryBindingChecksum({
    ...baseContract,
    version: CODE_DELIVERY_VERSION,
  });
  if (
    typeof raw.bindingChecksum !== "string" ||
    !SHA256_RE.test(raw.bindingChecksum) ||
    raw.bindingChecksum !== bindingChecksum
  ) {
    reasons.add("binding-mismatch");
  }

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0) {
    return {
      ok: false,
      reasons: ordered,
      error: errorMessage(ordered),
    };
  }
  const contract: CodeDeliveryContract = {
    ...baseContract,
    bindingChecksum,
  };
  return {
    ok: true,
    contract,
    summary: summarizeCodeDelivery(contract),
  };
}

export function summarizeCodeDelivery(
  contract: CodeDeliveryContract,
): CodeDeliverySummary {
  return {
    version: contract.version,
    runId: contract.runId,
    task: contract.task,
    baseSha: contract.baseSha,
    commitSha: contract.commitSha,
    diffChecksum: contract.diffChecksum,
    checks: contract.checks.map((check) => ({ ...check })),
    evidence: contract.evidence.map((entry) => ({ ...entry })),
    bindingChecksum: contract.bindingChecksum,
  };
}

export function createCodeDeliveryContract(
  input: CodeDeliveryInput,
): CodeDeliveryContract {
  const diffChecksum = codeDeliveryDiffChecksum(input.diff);
  const baseContract = {
    version: CODE_DELIVERY_VERSION,
    runId: input.runId,
    task: input.task,
    baseSha: input.baseSha,
    commitSha: input.commitSha,
    diff: input.diff,
    diffChecksum,
    checks: input.checks,
    evidence: input.evidence,
  } as const;
  const bindingChecksum = codeDeliveryBindingChecksum({
    ...baseContract,
    version: CODE_DELIVERY_VERSION,
  });
  const validated = validateCodeDelivery({
    ...baseContract,
    version: CODE_DELIVERY_VERSION,
    bindingChecksum,
  });
  if (!validated.ok) throw new Error(validated.error);
  return validated.contract;
}

export function parseCodeDeliveryArtifact(
  content: string,
): CodeDeliveryValidation {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content) as unknown;
  } catch {
    return {
      ok: false,
      reasons: ["invalid"],
      error: "invalid code delivery contract: invalid",
    };
  }
  return validateCodeDelivery(parsed);
}
