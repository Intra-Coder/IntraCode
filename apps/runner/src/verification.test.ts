import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runGit } from "./git";
import { processAlive } from "./runtime";
import { createGitRepo, tempRoot } from "./test-fixtures";
import { runDeterministicChecks } from "./verification";

const roots: string[] = [];
function root() {
  const created = tempRoot("sf-verification-");
  roots.push(created);
  return created;
}
afterEach(() => {
  for (const created of roots.splice(0))
    rmSync(created, { recursive: true, force: true });
});

const readPid = (file: string) => Number(readFileSync(file, "utf8").trim());

describe("deterministic verification", () => {
  test("keeps the event loop free and confirms progress while a command runs", async () => {
    let ticks = 0;
    let timers = 0;
    const timer = setInterval(() => (timers += 1), 20);
    const [check] = await runDeterministicChecks({
      worktreePath: root(),
      commands: [{ name: "slow", command: "sleep 0.5" }],
      onProgress: () => (ticks += 1),
      progressIntervalMs: 50,
    });
    clearInterval(timer);
    expect(check!.status).toBe("passed");
    expect(timers).toBeGreaterThan(5);
    expect(ticks).toBeGreaterThan(3);
    const settled = ticks;
    await Bun.sleep(150);
    expect(ticks).toBe(settled);
  });

  test("a stuck command is terminated with its descendants and stops confirming progress", async () => {
    const cwd = root();
    let ticks = 0;
    // The descendant ignores SIGTERM, so only the group SIGKILL ends it.
    writeFileSync(
      path.join(cwd, "stubborn.sh"),
      'trap "" TERM\necho $$ > child.pid\nwhile :; do sleep 0.1; done\n',
    );
    const [check] = await runDeterministicChecks({
      worktreePath: cwd,
      commands: [{ name: "stuck", command: "sh stubborn.sh & wait" }],
      timeoutMs: 300,
      onProgress: () => (ticks += 1),
      progressIntervalMs: 50,
    });
    expect(check).toMatchObject({ status: "failed", timedOut: true });
    await Bun.sleep(50);
    expect(processAlive(readPid(path.join(cwd, "child.pid")))).toBeFalse();
    const settled = ticks;
    await Bun.sleep(150);
    expect(ticks).toBe(settled);
  }, 10_000);

  test("a finished command leaves no background process behind", async () => {
    const cwd = root();
    const [check] = await runDeterministicChecks({
      worktreePath: cwd,
      commands: [
        {
          name: "daemon",
          command: "sleep 30 >/dev/null 2>&1 & echo $! > daemon.pid",
        },
      ],
    });
    expect(check!.status).toBe("passed");
    await Bun.sleep(50);
    expect(processAlive(readPid(path.join(cwd, "daemon.pid")))).toBeFalse();
  });

  test("an abort interrupts the remaining commands", async () => {
    const cwd = root();
    const abort = new AbortController();
    setTimeout(() => abort.abort(), 100);
    await expect(
      runDeterministicChecks({
        worktreePath: cwd,
        commands: [
          { name: "slow", command: "sleep 30" },
          { name: "next", command: "touch next-ran" },
        ],
        abortSignal: abort.signal,
      }),
    ).rejects.toThrow("interrupted");
    expect(existsSync(path.join(cwd, "next-ran"))).toBeFalse();
  });

  test("database credentials never reach verification commands", async () => {
    const injected = {
      FACTORY_DATABASE_URL: "postgres:///factory?host=/tmp",
      PGPASSWORD: "fixture-password",
      SF_CUSTOM_ENDPOINT: "https://user:pass@example.invalid/db",
    };
    const previous = Object.fromEntries(
      Object.keys(injected).map((key) => [key, process.env[key]]),
    );
    Object.assign(process.env, injected);
    try {
      const checks = await runDeterministicChecks({
        worktreePath: root(),
        commands: Object.keys(injected).map((key) => ({
          name: key,
          command: `test -z "$${key}"`,
        })),
      });
      expect(checks.map((check) => check.status)).toEqual([
        "passed",
        "passed",
        "passed",
      ]);
    } finally {
      for (const [key, value] of Object.entries(previous))
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
    }
  });

  test("git output larger than one mebibyte is read whole", () => {
    const repo = path.join(root(), "repo");
    createGitRepo(repo, { "tracked.txt": "base\n" });
    writeFileSync(path.join(repo, "tracked.txt"), "x".repeat(3 * 1024 * 1024));
    expect(runGit(["diff"], repo).length).toBeGreaterThan(3 * 1024 * 1024);
  });
});
