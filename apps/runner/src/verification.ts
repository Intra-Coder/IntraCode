import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  redactSensitiveText,
  type CodeDeliveryCheck,
  type VerificationCommand,
} from "@software-factory/core";
import { nativeSandbox, type SandboxAdapter, type SandboxRun } from "./sandbox";

const DEFAULT_TIMEOUT_MS = 60_000;
const DEFAULT_PROGRESS_INTERVAL_MS = 1_000;
const MAX_OUTPUT_BYTES = 10 * 1024 * 1024;
const KILL_GRACE_MS = 2_000;

const SENSITIVE_ENV_KEY =
  /(?:^|_)(?:TOKEN|SECRET|PASSWORD|PASSWD|CREDENTIAL|CREDENTIALS|API_KEY|PRIVATE_KEY|AUTH|DATABASE_URL|DSN|CONNECTION_STRING)(?:_|$)|^PG(?:PASSWORD|PASSFILE|SERVICE|SERVICEFILE)$/i;
const URL_CREDENTIALS = /:\/\/[^/\s:@]*:[^/\s@]+@/;

/**
 * Environment handed to verification commands. They execute code changed by the
 * agent, so no credential of the Runner may reach them.
 */
export function scrubbedVerificationEnv(
  source: NodeJS.ProcessEnv,
  knownSecrets: readonly (string | null | undefined)[],
): NodeJS.ProcessEnv {
  const secrets = knownSecrets.filter(
    (secret): secret is string =>
      typeof secret === "string" && secret.length > 0,
  );
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(source)) {
    if (value === undefined) continue;
    if (SENSITIVE_ENV_KEY.test(key) || URL_CREDENTIALS.test(value)) continue;
    if (secrets.some((secret) => value.includes(secret))) continue;
    env[key] = value;
  }
  return env;
}

interface CommandOutcome {
  exitCode: number | null;
  /** The command was stopped by its time limit. */
  timedOut: boolean;
  /** The command was stopped by the output limit or by an abort. */
  interrupted: boolean;
  outputChecksum: string;
  durationMs: number;
}

function signalGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (!pid) return;
  try {
    process.kill(-pid, signal);
  } catch {
    // The process group already exited.
  }
}

/** Runs one command in its own process group and leaves none behind. */
function runCommand(input: {
  command: string;
  args: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  abortSignal?: AbortSignal;
}): Promise<CommandOutcome> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = spawn(input.command, input.args, {
      cwd: input.cwd,
      env: input.env,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let bytes = 0;
    let timedOut = false;
    let interrupted = false;
    let settled = false;
    let killTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(limit);
      clearTimeout(killTimer);
      input.abortSignal?.removeEventListener("abort", interrupt);
      // Descendants started in background must not outlive the verification.
      signalGroup(child.pid, "SIGKILL");
      child.stdout.destroy();
      child.stderr.destroy();
      resolve({
        exitCode,
        timedOut,
        interrupted,
        outputChecksum: createHash("sha256")
          .update(Buffer.concat([...stdout, ...stderr]))
          .digest("hex"),
        durationMs: Date.now() - startedAt,
      });
    };
    const terminate = () => {
      if (killTimer) return;
      signalGroup(child.pid, "SIGTERM");
      killTimer = setTimeout(() => {
        signalGroup(child.pid, "SIGKILL");
        settle(null);
      }, KILL_GRACE_MS);
    };
    const interrupt = () => {
      interrupted = true;
      terminate();
    };
    const collect = (target: Buffer[]) => (chunk: Buffer) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_OUTPUT_BYTES) interrupt();
      else target.push(chunk);
    };
    const limit = setTimeout(() => {
      timedOut = true;
      terminate();
    }, input.timeoutMs);

    child.stdout.on("data", collect(stdout));
    child.stderr.on("data", collect(stderr));
    child.once("error", () => settle(null));
    child.once("close", (code) => settle(code));
    if (input.abortSignal?.aborted) interrupt();
    else input.abortSignal?.addEventListener("abort", interrupt, { once: true });
  });
}

/**
 * Runs the policy's verification commands without blocking the event loop, so
 * heartbeat and lease renewal go on. `onProgress` fires only while a command is
 * inside its own limit: a stuck command stops renewing when it is terminated.
 */
export async function runDeterministicChecks(input: {
  worktreePath: string;
  commands: VerificationCommand[];
  timeoutMs?: number;
  knownSecrets?: readonly (string | null | undefined)[];
  onProgress?: () => void;
  progressIntervalMs?: number;
  abortSignal?: AbortSignal;
  sandbox?: { adapter: SandboxAdapter; run: SandboxRun };
  /** The project's own variables, which no credential of the Runner enters. */
  variables?: Record<string, string>;
}): Promise<CodeDeliveryCheck[]> {
  const knownSecrets = input.knownSecrets ?? [];
  const env = scrubbedVerificationEnv(process.env, knownSecrets);
  const checks: CodeDeliveryCheck[] = [];
  for (const entry of input.commands) {
    if (input.abortSignal?.aborted)
      throw new Error("deterministic checks interrupted");
    input.onProgress?.();
    const ticker = input.onProgress
      ? setInterval(
          input.onProgress,
          input.progressIntervalMs ?? DEFAULT_PROGRESS_INTERVAL_MS,
        )
      : undefined;
    const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const prepared = await (input.sandbox?.adapter ?? nativeSandbox).prepare({
      purpose: "verification",
      command: "sh",
      args: ["-c", entry.command],
      env,
      variables: input.variables,
      timeoutMs,
      run: input.sandbox?.run,
    });
    let outcome: CommandOutcome;
    try {
      outcome = await runCommand({
        ...prepared,
        cwd: input.worktreePath,
        timeoutMs,
        abortSignal: input.abortSignal,
      });
    } finally {
      clearInterval(ticker);
      await prepared.release();
    }
    if (input.abortSignal?.aborted)
      throw new Error("deterministic checks interrupted");
    const passed =
      !outcome.timedOut && !outcome.interrupted && outcome.exitCode === 0;
    checks.push({
      name: redactSensitiveText(entry.name, knownSecrets),
      command: redactSensitiveText(entry.command, knownSecrets),
      source: "runner",
      status: passed ? "passed" : "failed",
      exitCode: outcome.exitCode,
      timedOut: outcome.timedOut,
      outputChecksum: outcome.outputChecksum,
      durationMs: outcome.durationMs,
    });
  }
  return checks;
}
