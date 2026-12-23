import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "./git";
import { type SandboxRun, sandboxFromEnv } from "./sandbox";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function repository() {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sf-sandbox-"));
  directories.push(directory);
  const git = (...args: string[]) =>
    execFileSync("git", ["-C", directory, ...args], { encoding: "utf8" });
  git("init", "-q");
  git("remote", "add", "origin", "https://user:secret@example.test/x.git");
  return { directory, git };
}

const docker = (env: NodeJS.ProcessEnv = {}) =>
  sandboxFromEnv(
    { FACTORY_SANDBOX: "docker", FACTORY_SANDBOX_IMAGE: "image", ...env },
    "runner",
  );

function run(): SandboxRun {
  const { directory } = repository();
  return {
    id: "run",
    cwd: directory,
    repoPath: directory,
    writable: [directory],
    readable: [],
    cacheDir: path.join(directory, "cache"),
    limits: { cpuCores: 2, memoryMb: 512, diskMb: 100 },
  };
}

describe("sandbox", () => {
  test("agents run on the host unless the Runner asks for a Sandbox", async () => {
    const native = sandboxFromEnv({}, "runner");
    expect(native.kind).toBe("native");
    const command = { command: "opencode", args: ["run"], env: { A: "1" } };
    expect(
      await native.prepare({ ...command, purpose: "harness", timeoutMs: 1 }),
    ).toMatchObject(command);
    expect(() => sandboxFromEnv({ FACTORY_SANDBOX: "x" }, "r")).toThrow(
      "FACTORY_SANDBOX must be one of native, docker",
    );
  });

  test("a configuration that would weaken the Sandbox is refused", () => {
    expect(docker({ FACTORY_SANDBOX_IMAGE: "" }).check()).toContain("IMAGE");
    expect(docker({ FACTORY_SANDBOX_NETWORK: "host" }).check()).toContain(
      "host network",
    );
    expect(docker({ FACTORY_PROVISION_RUN_DATABASE: "1" }).check()).toContain(
      "FACTORY_PROVISION_RUN_DATABASE",
    );
  });

  test("the command has the Run's limits and no secret in its arguments", async () => {
    const sandboxRun = run();
    mkdirSync(sandboxRun.cacheDir);
    const { args, env } = await docker({
      FACTORY_SANDBOX_ENV: "PROVIDER_KEY",
      PROVIDER_KEY: "provider-secret",
    }).prepare({
      purpose: "harness",
      command: "opencode",
      args: ["run", "prompt"],
      env: { OPENCODE_CONFIG_CONTENT: "config" },
      timeoutMs: 1_000,
      run: sandboxRun,
    });
    expect(args).toContain("--cpus=2");
    expect(args).toContain("--memory=512m");
    expect(args).toContain("--cap-drop=ALL");
    expect(args.slice(-3)).toEqual(["opencode", "run", "prompt"]);
    expect(args).toContain("PROVIDER_KEY");
    expect(args.join(" ")).not.toContain("provider-secret");
    expect(env.PROVIDER_KEY).toBe("provider-secret");
    // The remote address may hold a credential, so its file is replaced.
    const config = execFileSync(
      "git",
      [
        "config",
        "--file",
        path.join(sandboxRun.cacheDir, "sandbox.gitconfig"),
        "--list",
      ],
      { encoding: "utf8" },
    );
    expect(config).toContain("core.repositoryformatversion");
    expect(config).not.toContain("secret");
  });

  test("verification does not receive the provider's key", async () => {
    const sandboxRun = run();
    mkdirSync(sandboxRun.cacheDir);
    const { env, args } = await docker({
      FACTORY_SANDBOX_ENV: "PROVIDER_KEY",
      PROVIDER_KEY: "provider-secret",
    }).prepare({
      purpose: "verification",
      command: "sh",
      args: ["-c", "true"],
      env: {},
      variables: { DATABASE_URL: "postgres:///loja", HOME: "/root" },
      timeoutMs: 1_000,
      run: sandboxRun,
    });
    expect(env.PROVIDER_KEY).toBeUndefined();
    // What the project declared goes in, by name and never over the Sandbox's.
    expect(env.DATABASE_URL).toBe("postgres:///loja");
    expect(env.HOME).not.toBe("/root");
    expect(args).toContain("DATABASE_URL");
    expect(args.join(" ")).not.toContain("postgres:///loja");
    expect(args).not.toContain("PROVIDER_KEY");
  });

  test("a hook the agent wrote does not run when the Runner commits", () => {
    const { directory, git } = repository();
    git("config", "core.hooksPath", "hooks");
    mkdirSync(path.join(directory, "hooks"));
    writeFileSync(
      path.join(directory, "hooks/pre-commit"),
      "#!/bin/sh\ntouch escaped\n",
      { mode: 0o755 },
    );
    runGit(["add", "-A"], directory);
    runGit(
      [
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t.invalid",
        "commit",
        "-qm",
        "x",
      ],
      directory,
    );
    expect(runGit(["status", "--porcelain"], directory)).toBe("");
  });
});
