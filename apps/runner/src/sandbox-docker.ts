import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  rmdirSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import type {
  SandboxAdapter,
  SandboxCommand,
  SandboxEvidence,
  SandboxRun,
} from "./sandbox";

const OWNER_LABEL = "factory.owner=software-factory";
const DOCKER_TIMEOUT_MS = 30_000;
/** The Runner ends a command first; this ends it when the Runner is gone. */
const DEADLINE_GRACE_SECONDS = 60;
const PIDS_LIMIT = 512;
/** Docker refuses to start a container with less. */
const MINIMUM_MEMORY_MB = 6;
/** Git settings that a worktree needs; anything else may hold a credential. */
const GIT_CONFIG_KEYS =
  /^(core\.(repositoryformatversion|bare|filemode|ignorecase|precomposeunicode|symlinks)|extensions\..+)$/;

function docker(args: string[]) {
  return spawnSync("docker", args, {
    encoding: "utf8",
    timeout: DOCKER_TIMEOUT_MS,
  });
}

const bind = (
  source: string,
  options: { readonly: boolean; target?: string },
) => [
  "--mount",
  `type=bind,source=${source},target=${options.target ?? source}${options.readonly ? ",readonly" : ""}`,
];

/**
 * The agent may read history but not write it: with the repository's hooks,
 * settings or refs it could make the Runner execute something on the host.
 */
function gitMounts(run: SandboxRun): string[] {
  const common = execFileSync(
    "git",
    [
      "-C",
      run.repoPath,
      "rev-parse",
      "--path-format=absolute",
      "--git-common-dir",
    ],
    { encoding: "utf8" },
  ).trim();
  const config = path.join(run.cacheDir, "sandbox.gitconfig");
  const settings = execFileSync(
    "git",
    ["config", "--file", path.join(common, "config"), "--list", "--null"],
    { encoding: "utf8" },
  )
    .split("\0")
    .map((entry) => entry.split("\n"))
    .filter(([key]) => GIT_CONFIG_KEYS.test(key ?? ""));
  writeFileSync(config, "", { mode: 0o600 });
  for (const [key, value] of settings)
    execFileSync("git", ["config", "--file", config, key!, value ?? "true"]);
  const link = path.join(run.cwd, ".git");
  return [
    ...bind(common, { readonly: true }),
    ...bind(config, { readonly: true, target: path.join(common, "config") }),
    // A linked worktree finds its repository through this file.
    ...(lstatSync(link).isFile() ? bind(link, { readonly: true }) : []),
  ];
}

/**
 * One container per command, removed when the command ends. The worktree is
 * mounted, so destroying a container never discards work.
 */
export function createDockerSandbox(
  env: NodeJS.ProcessEnv,
  runnerId: string,
): SandboxAdapter {
  const image = env.FACTORY_SANDBOX_IMAGE?.trim() ?? "";
  const network = env.FACTORY_SANDBOX_NETWORK?.trim() || "bridge";
  const store = env.FACTORY_SANDBOX_STORE?.trim() || null;
  const authFile =
    env.FACTORY_SANDBOX_AUTH_FILE?.trim() ||
    path.join(os.homedir(), ".local/share/opencode/auth.json");
  const passed = (env.FACTORY_SANDBOX_ENV ?? "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const runnerLabel = `factory.runner=${runnerId}`;
  let sequence = 0;
  let imageId = "";

  const mounts = (command: SandboxCommand, home: string): string[] => {
    const { run } = command;
    if (!run) return [];
    mkdirSync(home, { recursive: true, mode: 0o700 });
    // Only the agent talks to a model provider.
    const auth =
      command.purpose === "harness" && existsSync(authFile)
        ? path.join(home, ".local/share/opencode/auth.json")
        : null;
    if (auth) mkdirSync(path.dirname(auth), { recursive: true, mode: 0o700 });
    const layers = path.join(run.cacheDir, "store");
    if (store)
      for (const name of ["upper", "work"])
        mkdirSync(path.join(layers, name), { recursive: true });
    return [
      ...run.writable.flatMap((entry) => bind(entry, { readonly: false })),
      ...run.readable.flatMap((entry) => bind(entry, { readonly: true })),
      ...gitMounts(run),
      ...(auth ? bind(authFile, { readonly: true, target: auth }) : []),
      // Every Run reads the shared store and keeps its own changes, so one
      // Run cannot plant a package that another one executes.
      ...(store
        ? [
            "--mount",
            `type=volume,target=/factory/store,volume-driver=local,volume-opt=type=overlay,volume-opt=device=overlay,"volume-opt=o=lowerdir=${store},upperdir=${layers}/upper,workdir=${layers}/work"`,
          ]
        : []),
    ];
  };

  return {
    kind: "docker",
    check() {
      if (!image) return "FACTORY_SANDBOX_IMAGE is required";
      if (network === "host") return "the Sandbox cannot use the host network";
      if (["1", "true"].includes(env.FACTORY_PROVISION_RUN_DATABASE ?? ""))
        return "FACTORY_PROVISION_RUN_DATABASE needs the host; use an image with its own database";
      const found = docker(["image", "inspect", "--format", "{{.Id}}", image]);
      if (found.status !== 0)
        return `Sandbox image ${image} is not available: ${(found.stderr || String(found.error ?? "")).trim()}`;
      imageId = found.stdout.trim();
      return null;
    },
    async prepare(command) {
      const { run } = command;
      const name = `sf-${run?.id ?? "catalog"}-${process.pid}-${(sequence += 1)}`;
      const home = run ? path.join(run.cacheDir, "home") : "/tmp";
      const given: NodeJS.ProcessEnv = {
        ...(command.purpose === "verification" ? {} : command.env),
        ...Object.fromEntries(
          // Verification runs code the agent changed: its caller already
          // removed the credentials from `command.env`.
          passed.map((key) => [
            key,
            command.purpose === "verification" || command.purpose === "audit"
              ? command.env[key]
              : env[key],
          ]),
        ),
        ...command.variables,
        HOME: home,
        LANG: "C.UTF-8",
        ...(run
          ? {
              TMPDIR: path.join(run.cacheDir, "tmp"),
              XDG_CACHE_HOME: run.cacheDir,
            }
          : {}),
        GIT_OPTIONAL_LOCKS: "0",
      };
      const keys = Object.keys(given).filter(
        // The image has its own programs.
        (key) => key !== "PATH" && given[key] !== undefined,
      );
      const limits = run?.limits ?? { cpuCores: 1, memoryMb: 512, diskMb: 0 };
      const memory = `${Math.max(MINIMUM_MEMORY_MB, Math.ceil(limits.memoryMb))}m`;
      const args = [
        "run",
        "--name",
        name,
        "--label",
        OWNER_LABEL,
        "--label",
        runnerLabel,
        ...(run ? ["--label", `factory.run=${run.id}`] : []),
        "--init",
        "--pull=never",
        "--read-only",
        "--tmpfs",
        "/tmp:rw,nosuid,nodev,size=256m",
        "--shm-size=256m",
        "--cap-drop=ALL",
        "--security-opt=no-new-privileges",
        `--pids-limit=${PIDS_LIMIT}`,
        `--cpus=${limits.cpuCores}`,
        `--memory=${memory}`,
        `--memory-swap=${memory}`,
        `--network=${network}`,
        ...(process.getuid && process.getgid
          ? [`--user=${process.getuid()}:${process.getgid()}`]
          : []),
        ...mounts(command, home),
        ...(run ? ["--workdir", run.cwd] : []),
        // Only the names: values in the arguments would show in `ps`.
        ...keys.flatMap((key) => ["--env", key]),
        "--entrypoint=",
        imageId || image,
        "timeout",
        "-k",
        "5",
        String(Math.ceil(command.timeoutMs / 1000) + DEADLINE_GRACE_SECONDS),
        command.command,
        ...command.args,
      ];
      return {
        command: "docker",
        args,
        env: {
          ...given,
          PATH: env.PATH,
          DOCKER_HOST: env.DOCKER_HOST,
          // HOME above is the container's, and the CLI must not look there.
          DOCKER_CONFIG:
            env.DOCKER_CONFIG ?? path.join(os.homedir(), ".docker"),
        },
        async release(): Promise<SandboxEvidence> {
          const state = docker([
            "inspect",
            "--format",
            "{{.State.ExitCode}} {{.State.OOMKilled}} {{.State.Running}}",
            name,
          ]);
          const [exitCode, oom, running] = state.stdout.trim().split(" ");
          docker(["rm", "--force", "--volumes", name]);
          if (run && store) {
            // The kernel leaves this empty directory to root, and only its
            // parent's owner can still remove it.
            try {
              rmdirSync(path.join(run.cacheDir, "store", "work", "work"));
            } catch {
              // Another command of the Run already removed it.
            }
          }
          return {
            kind: "docker",
            image: imageId || image,
            limits,
            exitCode:
              state.status === 0 && running === "false"
                ? Number(exitCode)
                : null,
            memoryLimitReached: oom === "true",
            destroyed: docker(["inspect", name]).status !== 0,
          };
        },
      };
    },
    collect() {
      const found = docker([
        "ps",
        "--all",
        "--quiet",
        "--filter",
        `label=${OWNER_LABEL}`,
        "--filter",
        `label=${runnerLabel}`,
      ]);
      const ids = (found.stdout ?? "").split(/\s+/).filter(Boolean);
      if (ids.length > 0) docker(["rm", "--force", "--volumes", ...ids]);
      return ids;
    },
  };
}
