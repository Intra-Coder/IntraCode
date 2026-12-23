import { chmodSync, lstatSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import {
  SUPPORTED_RUN_CONTEXT_VERSIONS,
  isPlainObject,
  runContextChecksum,
  validateRunContext,
  verifyRunContext,
  type RunContextEnvelope,
  type RunContextV1,
  type RunContextValidationReason,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import {
  contextPathFor,
  isInside,
  isSafeContextPath,
  writeManifest,
  type RunManifest,
  type RunManifestContext,
  type RunManifestContextFacts,
} from "./runtime";

export { contextPathFor };

export type RunContextFailureReason =
  | "missing"
  | "corrupt"
  | "invalid"
  | "forbidden-content"
  | "unsupported-version"
  | "too-large"
  | "divergent"
  | "symlink"
  | "unsafe-path"
  | "unauthorized"
  | "unavailable"
  | "write-failed";

export class RunContextFailure extends Error {
  readonly reason: RunContextFailureReason;

  constructor(reason: RunContextFailureReason) {
    super(`run context ${reason}`);
    this.name = "RunContextFailure";
    this.reason = reason;
  }
}

export type OrchestratorRunContextEnvelope = RunContextEnvelope;

export interface ExpectedContextFacts {
  runId: string;
  projectId: string;
  baseCommit: string | null;
  baseRef?: string | null;
  task?: string;
  ticketRef?: string;
  prompt?: string;
}

export interface VerifiedRunContext {
  content: string;
  checksum: string;
  version: number;
  context: RunContextV1;
  finalized?: boolean;
  executionChecksum?: string;
}

export type RunContextVerification =
  | ({ ok: true } & VerifiedRunContext)
  | { ok: false; reason: RunContextFailureReason };

const fail = (reason: RunContextFailureReason): RunContextVerification => ({
  ok: false,
  reason,
});

const VALIDATION_FAILURE: Record<
  RunContextValidationReason,
  RunContextFailureReason
> = {
  "unsupported-version": "unsupported-version",
  "forbidden-content": "forbidden-content",
  "checksum-mismatch": "corrupt",
  invalid: "invalid",
  "missing-field": "invalid",
};

const SAFE_REASONS: Record<string, RunContextFailureReason> = {
  ...VALIDATION_FAILURE,
  missing: "missing",
  corrupt: "corrupt",
  "too-large": "too-large",
  divergent: "divergent",
  symlink: "symlink",
  "unsafe-path": "unsafe-path",
  unauthorized: "unauthorized",
  unavailable: "unavailable",
  "write-failed": "write-failed",
};

function validationFailure(
  reason: RunContextValidationReason,
): RunContextFailureReason {
  return VALIDATION_FAILURE[reason];
}

function ensureRunRoot(runRoot: string): string {
  const resolved = path.resolve(runRoot);
  let real: string;
  try {
    real = realpathSync(resolved);
  } catch {
    throw new RunContextFailure("unsafe-path");
  }
  if (real !== resolved) throw new RunContextFailure("unsafe-path");
  const stat = lstatSync(resolved);
  if (stat.isSymbolicLink() || !stat.isDirectory())
    throw new RunContextFailure("unsafe-path");
  return resolved;
}

export function writeContextCopy(
  runRoot: string,
  content: string,
  expected: { version?: number; checksum?: string } = {},
): RunManifestContext {
  const root = ensureRunRoot(runRoot);
  const target = contextPathFor(root);
  if (!isSafeContextPath(root, path.join(root, "worktree"), target))
    throw new RunContextFailure("unsafe-path");

  const validation = validateRunContext(content);
  if (!validation.ok)
    throw new RunContextFailure(validationFailure(validation.reason));
  const context = validation.value;

  if (expected.version !== undefined) {
    if (!SUPPORTED_RUN_CONTEXT_VERSIONS.includes(expected.version))
      throw new RunContextFailure("unsupported-version");
    if (context.version !== expected.version)
      throw new RunContextFailure("divergent");
  }
  const checksum = runContextChecksum(content);
  if (expected.checksum !== undefined && expected.checksum !== checksum)
    throw new RunContextFailure("corrupt");

  let existing: ReturnType<typeof lstatSync> | null = null;
  try {
    existing = lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT")
      throw new RunContextFailure("write-failed");
  }
  if (existing) {
    if (existing.isSymbolicLink()) throw new RunContextFailure("symlink");
    if (!existing.isFile()) throw new RunContextFailure("unsafe-path");
  }

  const tmp = path.join(root, `.context.json.${crypto.randomUUID()}.tmp`);
  try {
    writeFileSync(tmp, content, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
  } catch {
    try {
      unlinkSync(tmp);
    } catch {
      // Temporary file may not exist.
    }
    throw new RunContextFailure("write-failed");
  }

  try {
    const written = lstatSync(target);
    if (
      written.isSymbolicLink() ||
      !written.isFile() ||
      (written.mode & 0o777) !== 0o600 ||
      realpathSync(target) !== target
    )
      throw new RunContextFailure("unsafe-path");
  } catch (error) {
    if (error instanceof RunContextFailure) throw error;
    throw new RunContextFailure("write-failed");
  }

  return {
    version: context.version,
    checksum,
    path: target,
    source: "orchestrator",
  };
}

function verifyContextFacts(
  context: RunContextV1,
  expected: ExpectedContextFacts,
): RunContextVerification | null {
  if (context.run.id !== expected.runId) return fail("divergent");
  if (context.project.id !== expected.projectId) return fail("divergent");
  if (context.base.commit !== expected.baseCommit) return fail("divergent");
  if (expected.baseRef !== undefined && context.base.ref !== expected.baseRef)
    return fail("divergent");
  if (expected.task !== undefined && context.run.task !== expected.task)
    return fail("divergent");
  if (
    expected.ticketRef !== undefined &&
    context.run.ticketRef !== expected.ticketRef
  )
    return fail("divergent");
  if (expected.prompt !== undefined && context.run.prompt !== expected.prompt)
    return fail("divergent");
  return null;
}

export function readVerifiedContextCopy(
  runRoot: string,
  expected: { version?: number; checksum?: string } = {},
  facts?: ExpectedContextFacts,
): RunContextVerification {
  let root: string;
  try {
    root = ensureRunRoot(runRoot);
  } catch (error) {
    if (error instanceof RunContextFailure) return fail(error.reason);
    return fail("unsafe-path");
  }
  const target = contextPathFor(root);
  if (!isSafeContextPath(root, path.join(root, "worktree"), target))
    return fail("unsafe-path");

  let stat: ReturnType<typeof lstatSync>;
  try {
    stat = lstatSync(target);
  } catch (error) {
    return fail(
      (error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid",
    );
  }
  if (stat.isSymbolicLink()) return fail("symlink");
  if (!stat.isFile()) return fail("invalid");

  let real: string;
  try {
    real = realpathSync(target);
  } catch {
    return fail("invalid");
  }
  if (real !== target || !isInside(root, real)) return fail("unsafe-path");

  let content: string;
  try {
    content = readFileSync(target, "utf8");
  } catch {
    return fail("corrupt");
  }
  const checksum = runContextChecksum(content);
  if (expected.checksum !== undefined && checksum !== expected.checksum)
    return fail("corrupt");

  const verification = verifyRunContext(content, checksum);
  if (!verification.ok)
    return fail(validationFailure(verification.reason));
  const context = verification.value;

  if (expected.version !== undefined) {
    if (!SUPPORTED_RUN_CONTEXT_VERSIONS.includes(expected.version))
      return fail("unsupported-version");
    if (context.version !== expected.version) return fail("divergent");
  }
  if (facts) {
    const factsFailure = verifyContextFacts(context, facts);
    if (factsFailure) return factsFailure;
  }

  return { ok: true, content, checksum, version: context.version, context };
}

function safeReason(value: unknown, fallback: RunContextFailureReason) {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(SAFE_REASONS, value)
    ? SAFE_REASONS[value]!
    : fallback;
}

export function verifyOrchestratorContext(
  raw: unknown,
  expected: ExpectedContextFacts,
): RunContextVerification {
  if (!isPlainObject(raw)) return fail("invalid");
  const envelope = raw as unknown as OrchestratorRunContextEnvelope;
  if (envelope.runId !== expected.runId) return fail("divergent");
  if (envelope.available !== true) {
    if (envelope.available === undefined) return fail("invalid");
    return fail(safeReason(envelope.reason, "invalid"));
  }
  if (
    typeof envelope.version !== "number" ||
    !Number.isInteger(envelope.version)
  )
    return fail("invalid");
  if (!SUPPORTED_RUN_CONTEXT_VERSIONS.includes(envelope.version))
    return fail("unsupported-version");
  if (
    typeof envelope.content !== "string" ||
    typeof envelope.checksum !== "string"
  )
    return fail("corrupt");

  const verification = verifyRunContext(envelope.content, envelope.checksum);
  if (!verification.ok)
    return fail(validationFailure(verification.reason));
  const context = verification.value;
  if (context.version !== envelope.version) return fail("divergent");
  const checksum = runContextChecksum(envelope.content);
  if (checksum !== envelope.checksum.toLowerCase()) return fail("corrupt");
  const factsFailure = verifyContextFacts(context, expected);
  if (factsFailure) return factsFailure;

  let finalized = false;
  if (envelope.finalized !== undefined) {
    if (typeof envelope.finalized !== "boolean") return fail("invalid");
    finalized = envelope.finalized;
  }
  let executionChecksum: string | undefined;
  if (envelope.executionChecksum !== undefined) {
    if (
      typeof envelope.executionChecksum !== "string" ||
      !/^[a-f0-9]{64}$/.test(envelope.executionChecksum)
    )
      return fail("invalid");
    executionChecksum = envelope.executionChecksum;
  }
  if (finalized && !executionChecksum) return fail("invalid");

  return {
    ok: true,
    content: envelope.content,
    checksum,
    version: context.version,
    context,
    ...(finalized ? { finalized: true } : {}),
    ...(executionChecksum ? { executionChecksum } : {}),
  };
}

export async function fetchOrchestratorContext(
  client: RunnerClient,
  runId: string,
  runnerId: string | undefined,
): Promise<
  | { ok: true; value: unknown }
  | { ok: false; reason: RunContextFailureReason }
> {
  if (typeof runnerId !== "string" || !runnerId)
    return { ok: false, reason: "unauthorized" };
  try {
    const value = await client.get<unknown>(
      `/api/runs/${runId}/context?runnerId=${encodeURIComponent(runnerId)}`,
    );
    return { ok: true, value };
  } catch (error) {
    if (error instanceof RunnerClientError && error.status === 403)
      return { ok: false, reason: "unauthorized" };
    return { ok: false, reason: "unavailable" };
  }
}

function manifestContextFacts(
  expected: ExpectedContextFacts,
): RunManifestContextFacts | null {
  if (
    typeof expected.baseRef !== "string" ||
    typeof expected.task !== "string" ||
    typeof expected.ticketRef !== "string" ||
    typeof expected.prompt !== "string"
  )
    return null;
  return {
    baseRef: expected.baseRef,
    task: expected.task,
    ticketRef: expected.ticketRef,
    prompt: expected.prompt,
  };
}

function matchesExpectedFacts(
  actual: RunManifestContextFacts,
  expected: ExpectedContextFacts,
): boolean {
  if (
    expected.baseRef !== undefined &&
    actual.baseRef !== expected.baseRef
  )
    return false;
  if (expected.task !== undefined && actual.task !== expected.task)
    return false;
  if (
    expected.ticketRef !== undefined &&
    actual.ticketRef !== expected.ticketRef
  )
    return false;
  if (expected.prompt !== undefined && actual.prompt !== expected.prompt)
    return false;
  return true;
}

export async function persistAuthorizedContextCopy(
  manifest: RunManifest,
  client: RunnerClient,
  expected: ExpectedContextFacts,
): Promise<VerifiedRunContext> {
  if (
    manifest.runId !== expected.runId ||
    manifest.projectId !== expected.projectId ||
    manifest.baseCommit !== expected.baseCommit
  )
    throw new RunContextFailure("divergent");
  if (
    manifest.contextFacts &&
    !matchesExpectedFacts(manifest.contextFacts, expected)
  )
    throw new RunContextFailure("divergent");
  if (!manifest.runnerId) throw new RunContextFailure("unauthorized");

  const fetched = await fetchOrchestratorContext(
    client,
    manifest.runId,
    manifest.runnerId,
  );
  if (!fetched.ok) throw new RunContextFailure(fetched.reason);
  const verified = verifyOrchestratorContext(fetched.value, expected);
  if (!verified.ok) throw new RunContextFailure(verified.reason);

  try {
    const ref = writeContextCopy(manifest.runRoot, verified.content, {
      version: verified.version,
      checksum: verified.checksum,
    });
    const local = readVerifiedContextCopy(
      manifest.runRoot,
      { version: ref.version, checksum: ref.checksum },
      expected,
    );
    if (!local.ok) throw new RunContextFailure(local.reason);
    manifest.context = ref;
    const facts = manifestContextFacts(expected);
    if (facts) manifest.contextFacts = facts;
    writeManifest(manifest);
  } catch (error) {
    if (error instanceof RunContextFailure) throw error;
    throw new RunContextFailure("write-failed");
  }
  return verified;
}

export async function verifyManifestContext(
  manifest: RunManifest,
  client: RunnerClient,
  options: { allowFinalized?: boolean } = {},
): Promise<RunContextVerification> {
  const ref = manifest.context;
  if (!ref) return fail("missing");
  if (!manifest.runnerId) return fail("unauthorized");
  if (typeof ref !== "object" || Array.isArray(ref))
    return fail("invalid");
  if (
    !isSafeContextPath(manifest.runRoot, manifest.worktreePath, ref.path) ||
    ref.source !== "orchestrator"
  )
    return fail("unsafe-path");
  if (!SUPPORTED_RUN_CONTEXT_VERSIONS.includes(ref.version))
    return fail("unsupported-version");
  if (!/^[a-f0-9]{64}$/.test(ref.checksum)) return fail("corrupt");

  const storedFacts = manifest.contextFacts;
  if (!storedFacts) return fail("missing");
  if (
    !isPlainObject(storedFacts) ||
    typeof storedFacts.baseRef !== "string" ||
    !storedFacts.baseRef ||
    typeof storedFacts.task !== "string" ||
    !storedFacts.task ||
    typeof storedFacts.ticketRef !== "string" ||
    !storedFacts.ticketRef ||
    typeof storedFacts.prompt !== "string"
  )
    return fail("invalid");
  const facts: ExpectedContextFacts = {
    runId: manifest.runId,
    projectId: manifest.projectId,
    baseCommit: manifest.baseCommit,
    baseRef: storedFacts.baseRef,
    task: storedFacts.task,
    ticketRef: storedFacts.ticketRef,
    prompt: storedFacts.prompt,
  };
  const local = readVerifiedContextCopy(
    manifest.runRoot,
    { version: ref.version, checksum: ref.checksum },
    facts,
  );
  if (!local.ok) return local;

  const fetched = await fetchOrchestratorContext(
    client,
    manifest.runId,
    manifest.runnerId,
  );
  if (!fetched.ok) return fetched;
  const authoritative = verifyOrchestratorContext(fetched.value, facts);
  if (!authoritative.ok) return authoritative;
  if (authoritative.finalized) {
    if (!options.allowFinalized) return fail("divergent");
    if (
      authoritative.executionChecksum !== local.checksum ||
      authoritative.executionChecksum !== ref.checksum ||
      authoritative.version !== local.version
    )
      return fail("divergent");
    return authoritative;
  }
  if (
    authoritative.checksum !== local.checksum ||
    authoritative.content !== local.content
  )
    return fail("divergent");
  return authoritative;
}
