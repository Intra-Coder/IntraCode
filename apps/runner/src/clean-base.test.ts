import { afterEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { issueCleanBaseProof } from "@software-factory/core";
import { assertCleanBaseWorktree, attestCleanBase } from "./clean-base";
import { RunnerClientError, type RunnerClient } from "./client";
import { worktreeFixture } from "./test-fixtures";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...args],
    { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
  ).trim();

/** A bare remote, its author clone and the project clone the Runner uses. */
function fixture() {
  const root = mkdtempSync(path.join(tmpdir(), "sf-clean-base-"));
  roots.push(root);
  const remote = path.join(root, "remote.git");
  const author = path.join(root, "author");
  const project = path.join(root, "project");
  git(root, "init", "-q", "--bare", "-b", "dev", remote);
  git(root, "clone", "-q", remote, author);
  git(author, "checkout", "-q", "-B", "dev");
  const advance = (name: string) => {
    writeFileSync(path.join(author, name), `${name}\n`);
    git(author, "add", "-A");
    git(author, "commit", "-q", "-m", name);
    git(author, "push", "-q", "origin", "dev");
    return git(author, "rev-parse", "HEAD");
  };
  advance("first");
  git(root, "clone", "-q", remote, project);
  return { root, remote, project, advance };
}

/** Stands in for the Orchestrator with the real proof rules. */
function orchestrator(observed: () => string) {
  const calls: Record<string, unknown>[] = [];
  const client = {
    async post(_path: string, body: Record<string, unknown>) {
      calls.push(body);
      const issued = issueCleanBaseProof({
        runId: "run",
        runnerId: "runner",
        fencingToken: 1,
        attestation: body.attestation,
        expectedBaseRef: "refs/remotes/origin/dev",
        observedBaseCommit: observed(),
        now: new Date(),
      });
      if (!issued.ok)
        throw new RunnerClientError(`clean base proof ${issued.reason}`, 422);
      return { proof: issued.proof };
    },
  } as unknown as RunnerClient;
  return { client, calls };
}

const attest = (
  input: { remote: string; project: string; root: string },
  client: RunnerClient,
) =>
  attestCleanBase({
    client,
    url: "/api/runs/run",
    identity: { runnerId: "runner", fencingToken: 1 },
    repoPath: input.project,
    gitRemote: input.remote,
    baseBranch: "dev",
    runRoot: path.join(input.root, "runs", "run"),
    onProgress: () => undefined,
    progressIntervalMs: 1000,
  });

describe("clean base attestation", () => {
  test("proves the current remote base without touching the project checkout", async () => {
    const repo = fixture();
    const before = git(repo.project, "rev-parse", "HEAD");
    const latest = repo.advance("second");
    const outcome = await attest(repo, orchestrator(() => latest).client);
    expect(outcome).toMatchObject({ ok: true, proof: { baseCommit: latest } });
    expect(git(repo.project, "rev-parse", "HEAD")).toBe(before);
    expect(git(repo.project, "status", "--porcelain")).toBe("");
  });

  test("tries again when the base advances meanwhile and gives up after three", async () => {
    const repo = fixture();
    let latest = git(repo.project, "rev-parse", "HEAD");
    let advanced = false;
    const moving = orchestrator(() => {
      if (!advanced) latest = repo.advance("during");
      advanced = true;
      return latest;
    });
    expect(await attest(repo, moving.client)).toMatchObject({ ok: true });
    expect(moving.calls).toHaveLength(2);

    const never = orchestrator(() => "f".repeat(40));
    expect(await attest(repo, never.client)).toMatchObject({ ok: false });
    expect(never.calls).toHaveLength(3);
  });

  test("refuses an existing runtime and an unreachable remote", async () => {
    const repo = fixture();
    const head = git(repo.project, "rev-parse", "HEAD");
    const unreachable = orchestrator(() => head);
    expect(
      await attest(
        { ...repo, remote: path.join(repo.root, "absent.git") },
        unreachable.client,
      ),
    ).toEqual({ ok: false, reason: "base fetch failed" });
    expect(unreachable.calls).toHaveLength(0);

    mkdirSync(path.join(repo.root, "runs", "run"), { recursive: true });
    const dirty = await attest(repo, orchestrator(() => head).client);
    expect(dirty.ok).toBeFalse();
    if (!dirty.ok) expect(dirty.reason).toContain("dirty");
  });

  test("the worktree must be exactly the proven base", async () => {
    const repo = fixture();
    const head = git(repo.project, "rev-parse", "HEAD");
    const outcome = await attest(repo, orchestrator(() => head).client);
    if (!outcome.ok) throw new Error(outcome.reason);
    const worktree = path.join(repo.root, "worktree");
    worktreeFixture(repo.project, outcome.proof.baseCommit, worktree);
    assertCleanBaseWorktree(worktree, outcome.proof);
    writeFileSync(path.join(worktree, "stray"), "x");
    expect(() => assertCleanBaseWorktree(worktree, outcome.proof)).toThrow(
      "worktree differs",
    );
    rmSync(path.join(worktree, "stray"));
    expect(() =>
      assertCleanBaseWorktree(worktree, {
        ...outcome.proof,
        tree: "e".repeat(40),
      }),
    ).toThrow("worktree differs");
  });
});
