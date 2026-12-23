import { createDockerSandbox } from "./sandbox-docker";

export type SandboxPurpose = "catalog" | "harness" | "verification" | "audit";

/** One command of a Run, before the Sandbox decides where it executes. */
export interface SandboxCommand {
  /**
   * `catalog` reads what the Harness offers and belongs to no Run. `audit`
   * runs the application for the QA, without any credential.
   */
  purpose: SandboxPurpose;
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** What the project declared for its own processes; over `env`. */
  variables?: Record<string, string>;
  timeoutMs: number;
  run?: SandboxRun;
}

export interface SandboxRun {
  id: string;
  cwd: string;
  /** The project's repository; its Git data is readable, never writable. */
  repoPath: string;
  /** Absolute paths that keep the same name inside the Sandbox. */
  writable: string[];
  readable: string[];
  /** Regenerable directory that also holds HOME. */
  cacheDir: string;
  limits: { cpuCores: number; memoryMb: number; diskMb: number };
}

/** What to spawn on this host, and how to end it for good. */
export interface PreparedCommand {
  command: string;
  args: string[];
  env: NodeJS.ProcessEnv;
  /** Destroys everything the command left running. Must always be called. */
  release(): Promise<SandboxEvidence | null>;
}

/** Facts of a finished Sandbox, for the Run's events. */
export interface SandboxEvidence {
  kind: string;
  image: string;
  limits: SandboxRun["limits"];
  exitCode: number | null;
  memoryLimitReached: boolean;
  destroyed: boolean;
}

/**
 * Where the commands of a Run execute. The Runner keeps the authority, the
 * credentials, Git and the delivery on the host; only the agent and the
 * project's verification commands go through here.
 */
export interface SandboxAdapter {
  readonly kind: string;
  /** Why commands cannot run, or null when they can. */
  check(): string | null;
  prepare(command: SandboxCommand): Promise<PreparedCommand>;
  /** Destroys what an earlier process of this Runner left behind. */
  collect(): string[];
}

/** The agent runs as the Runner's own user, as on the workstations. */
export const nativeSandbox: SandboxAdapter = {
  kind: "native",
  check: () => null,
  prepare: async ({ command, args, env, variables }) => ({
    command,
    args,
    env: { ...env, ...variables },
    release: async () => null,
  }),
  collect: () => [],
};

/** A new provider is one more entry here; the Runner does not change. */
const ADAPTERS: Record<
  string,
  (env: NodeJS.ProcessEnv, runnerId: string) => SandboxAdapter
> = {
  native: () => nativeSandbox,
  docker: createDockerSandbox,
};

export function sandboxFromEnv(
  env: NodeJS.ProcessEnv,
  runnerId: string,
): SandboxAdapter {
  const kind = env.FACTORY_SANDBOX?.trim() || "native";
  const create = ADAPTERS[kind];
  if (!create)
    throw new Error(
      `FACTORY_SANDBOX must be one of ${Object.keys(ADAPTERS).join(", ")}`,
    );
  return create(env, runnerId);
}
