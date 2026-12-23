import {
  isPlainObject,
  type QaAssignment,
  type QaReport,
} from "@software-factory/core";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { HarnessServer } from "./harness";
import { extractReviewOutputObject } from "./review";
import { runProcessGroup } from "./runtime";
import type { SandboxAdapter, SandboxRun } from "./sandbox";

const AUDIT_TIMEOUT_MS = 15 * 60_000;
const AUDIT_FILE = "auditoria.json";

/** The files of a Run's QA live in its cache until the Orchestrator has them. */
export function prepareQaDirectory(cacheDir: string): string {
  const directory = path.join(cacheDir, "qa");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  return directory;
}

/** What the browser of a QA Run receives besides the project's policy. */
export function qaBrowserSettings(
  assignment: QaAssignment,
  directory: string,
): Record<string, unknown> {
  return {
    ...(assignment.address
      ? { serve: null, origins: [assignment.address] }
      : {}),
    // A tester never writes in the project.
    testDirectory: null,
    ...(assignment.intention
      ? {
          journey: {
            intention: assignment.intention,
            directory: path.join(directory, "jornada"),
          },
        }
      : {}),
  };
}

/** Runs the part without an agent, in the Sandbox where the project's code runs. */
export async function runQaAudit(input: {
  assignment: QaAssignment;
  directory: string;
  policy: Record<string, unknown>;
  server: HarnessServer;
  sandbox: SandboxAdapter;
  run: SandboxRun;
  env: Record<string, string | undefined>;
  abortSignal: AbortSignal;
  onProgress(): void;
}): Promise<QaReport["audit"]> {
  const { assignment, directory, server } = input;
  const file = path.join(directory, AUDIT_FILE);
  const settings = JSON.parse(server.environment.FACTORY_BROWSE!) as Record<
    string,
    unknown
  >;
  const qa = isPlainObject(input.policy.qa) ? input.policy.qa : {};
  // The part without an agent signs in nowhere and follows no journey.
  const { journey: _journey, secrets: _secrets, ...shared } = settings;
  const [command, ...args] = server.command;
  const prepared = await input.sandbox.prepare({
    purpose: "audit",
    run: input.run,
    timeoutMs: AUDIT_TIMEOUT_MS,
    command: command!,
    args,
    env: {
      ...input.env,
      ...server.environment,
      FACTORY_BROWSE: JSON.stringify({
        ...shared,
        audit: { ...assignment.audit, commands: qa.commands ?? {}, file },
      }),
    },
  });
  const ticker = setInterval(input.onProgress, 5_000);
  try {
    const ended = await runProcessGroup({
      command: prepared.command,
      args: prepared.args,
      env: prepared.env,
      cwd: input.run.cwd,
      stdoutPath: path.join(directory, "auditoria.out"),
      stderrPath: path.join(directory, "auditoria.err"),
      timeoutMs: AUDIT_TIMEOUT_MS,
      abortSignal: input.abortSignal,
    });
    if (ended.code !== 0 || !existsSync(file)) {
      console.error(
        `[runner] qa checks of ${input.run.id} did not finish: ${readFileSync(path.join(directory, "auditoria.err"), "utf8").slice(-500)}`,
      );
      return null;
    }
    return JSON.parse(readFileSync(file, "utf8")) as QaReport["audit"];
  } finally {
    clearInterval(ticker);
    await prepared.release();
  }
}

const read = (file: string): unknown =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null;

function proposalIn(text: string): unknown {
  try {
    return extractReviewOutputObject(text);
  } catch {
    // The Orchestrator asks another execution.
    return null;
  }
}

/** Collects what the last attempt left, exactly as the browser wrote it. */
export function collectQaReport(input: {
  assignment: QaAssignment;
  directory: string;
  audit: QaReport["audit"];
  text: string;
}): { report: QaReport; files: { name: string; data: string }[] } {
  const journeys = path.join(input.directory, "jornada");
  const last = existsSync(journeys)
    ? readdirSync(journeys)
        .sort((left, right) => Number(left) - Number(right))
        .at(-1)
    : undefined;
  const own = last === undefined ? null : path.join(journeys, last);
  const written = (name: string) => (own ? read(path.join(own, name)) : null);
  return {
    report: {
      audit: input.audit,
      trail: written("trilha.json") as QaReport["trail"],
      replay: written("repeticao.json") as QaReport["replay"],
      proposal: input.assignment.intention ? null : proposalIn(input.text),
    },
    files: own
      ? readdirSync(own).map((name) => ({
          name,
          data: readFileSync(path.join(own, name)).toString("base64"),
        }))
      : [],
  };
}
