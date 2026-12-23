import { createSecretRedactor } from "@software-factory/vault";
import { type ChildProcess, spawn } from "node:child_process";
import { createServer } from "node:net";
import type { ProjectVariables } from "./settings";

const START_TIMEOUT_MS = 60_000;
const MAXIMUM_OUTPUT = 2_000;
const { env } = process;

const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

let application: ChildProcess | null = null;

/** Starts the project's application and waits until it answers. */
export async function startApplication(
  { command, url }: { command: string; url: string },
  worktree: string,
  { environment, hidden }: ProjectVariables,
): Promise<string> {
  const port = String(await freePort());
  const fill = (value: string) => value.replaceAll("{port}", port);
  let output = "";
  // Its own group, so that ending it also ends what the command started.
  const child = spawn("sh", ["-c", fill(command)], {
    cwd: worktree,
    detached: true,
    env: {
      ...environment,
      PATH: env.PATH,
      HOME: env.HOME,
      LANG: env.LANG,
      TMPDIR: env.TMPDIR,
      XDG_CACHE_HOME: env.XDG_CACHE_HOME,
      PORT: port,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  application = child;
  for (const stream of [child.stdout, child.stderr])
    stream.on("data", (chunk) => {
      // Longer than what is shown, so that a value at the cut stays whole.
      output = `${output}${chunk}`.slice(-10 * MAXIMUM_OUTPUT);
    });
  const said = () =>
    createSecretRedactor(hidden)(output).slice(-MAXIMUM_OUTPUT);
  const deadline = Date.now() + START_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (child.exitCode !== null)
      throw new Error(
        `the application ended with ${child.exitCode}: ${said()}`,
      );
    try {
      await fetch(fill(url), { signal: AbortSignal.timeout(2_000) });
      return fill(url);
    } catch {
      await Bun.sleep(100);
    }
  }
  throw new Error(`the application did not answer at ${fill(url)}: ${said()}`);
}

export function stopApplication() {
  if (!application?.pid) return;
  try {
    process.kill(-application.pid, "SIGKILL");
  } catch {
    // It already ended.
  }
}
process.on("exit", stopApplication);
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
  process.on(signal, () => process.exit(1));
