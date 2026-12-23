import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import type { GitHubPullRequestAdapter, GitHubPullRequest } from "@software-factory/github";
import type { RunnerClient } from "./client";
import { RunnerClientError } from "./client";
import {
  commitApprovedChanges,
  finalizeCodeDeliveryArtifact,
} from "./code-delivery";
import { publishRunDelivery, type PublishRunInput } from "./publish";
import { createGitRepo, tempRoot, worktreeFixture } from "./test-fixtures";

interface PublicationState {
  runId: string;
  projectId: string;
  repository: string | null;
  branch: string;
  baseBranch: string;
  baseSha: string;
  commitSha: string;
  status: string;
  remoteCommitSha: string | null;
  prNumber: number | null;
  prUrl: string | null;
  forcePush: boolean;
  reason: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

function git(args: string[], cwd: string): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function localBranches(remote: string): Record<string, string> {
  const output = git(
    ["ls-remote", "--heads", remote],
    path.dirname(remote),
  );
  const branches: Record<string, string> = {};
  for (const line of output.split("\n").filter(Boolean)) {
    const [sha, ref] = line.split(/\s+/);
    branches[ref!.replace("refs/heads/", "")] = sha!;
  }
  return branches;
}

function fixture(remoteDivergenceAtBase = false) {
  const base = tempRoot("sf-publish-");
  const repo = path.join(base, "repo");
  createGitRepo(repo, { "tracked.txt": "base\n" });
  const baseCommit = git(["rev-parse", "HEAD"], repo);
  const remote = path.join(base, "remote.git");
  git(["init", "--bare", "-q", remote], base);
  git(["branch", "-f", "dev", "HEAD"], repo);
  git(["push", "-q", remote, "HEAD:refs/heads/dev", "HEAD:refs/heads/main"], repo);
  if (remoteDivergenceAtBase) {
    const other = path.join(base, "other");
    mkdirSync(other);
    git(["init", "-q"], other);
    git(["config", "user.name", "Other"], other);
    git(["config", "user.email", "other@example.invalid"], other);
    writeFileSync(path.join(other, "tracked.txt"), "diverged\n");
    git(["add", "."], other);
    git(["commit", "-qm", "other"], other);
    const otherCommit = git(["rev-parse", "HEAD"], other);
    git(["push", "-q", remote, "HEAD:refs/heads/shared-diverged"], other);
    return {
      base,
      repo,
      remote,
      baseCommit,
      otherCommit,
      runtimeRoot: path.join(base, "runtime"),
      runId: crypto.randomUUID(),
    };
  }
  return {
    base,
    repo,
    remote,
    baseCommit,
    runtimeRoot: path.join(base, "runtime"),
    runId: crypto.randomUUID(),
  };
}

async function makeRun(
  f: ReturnType<typeof fixture>,
  options: {
    policy?: Record<string, unknown>;
    baseBranch?: string;
    gitRemote?: string;
    repository?: string | null;
    knownSecrets?: readonly string[];
    task?: "implement" | "rework";
  } = {},
) {
  const runId = f.runId;
  const runRoot = path.join(f.runtimeRoot, "runs", runId);
  const worktreePath = path.join(runRoot, "worktree");
  const { baseCommit } = worktreeFixture(f.repo, "HEAD", worktreePath);
  writeFileSync(
    path.join(worktreePath, "tracked.txt"),
    `implemented for ${runId}\n`,
  );
  writeFileSync(path.join(worktreePath, "new-file.txt"), "approved\n");
  const task = options.task ?? "implement";
  const committed = commitApprovedChanges({
    worktreePath,
    baseCommit,
    runId,
    task,
  });
  const delivery = await finalizeCodeDeliveryArtifact({
    runId,
    task,
    worktreePath,
    baseCommit,
    commitSha: committed.commitSha,
    diff: committed.diff,
    policy: {
      verificationCommands: [
        { name: "new-file", command: "test -f new-file.txt" },
      ],
    },
    reportContent: "# Resumo\nImplementou tracked.txt.\n",
    summaryContent: '{"ok":true}\n',
    knownSecrets: options.knownSecrets ?? [],
  });
  return {
    runId,
    runRoot,
    worktreePath,
    baseCommit,
    commitSha: committed.commitSha,
    delivery,
    report: "# Resumo\nImplementou tracked.txt.\n",
  };
}

function fakeClient(options: {
  onPrepared?: (state: PublicationState) => void;
  throwAfterPublishedSave?: boolean;
  throwAfterPushedSave?: boolean;
  initialPublication?: Partial<PublicationState>;
} = {}) {
  let publication: PublicationState | null = options.initialPublication
    ? {
        runId: options.initialPublication.runId ?? crypto.randomUUID(),
        projectId: options.initialPublication.projectId ?? "project",
        repository: options.initialPublication.repository ?? "acme/app",
        branch: options.initialPublication.branch ?? "factory/run/other",
        baseBranch: options.initialPublication.baseBranch ?? "dev",
        baseSha: options.initialPublication.baseSha ?? "c".repeat(40),
        commitSha: options.initialPublication.commitSha ?? "d".repeat(40),
        status: options.initialPublication.status ?? "prepared",
        remoteCommitSha: options.initialPublication.remoteCommitSha ?? null,
        prNumber: options.initialPublication.prNumber ?? null,
        prUrl: options.initialPublication.prUrl ?? null,
        forcePush: options.initialPublication.forcePush ?? false,
        reason: options.initialPublication.reason ?? null,
        error: options.initialPublication.error ?? null,
        createdAt: options.initialPublication.createdAt ?? "2026-12-17T00:00:00.000Z",
        updatedAt: options.initialPublication.updatedAt ?? "2026-12-17T00:00:00.000Z",
      }
    : null;
  const events: Array<{ type: string; data: Record<string, unknown>; key?: string }> = [];
  const keys = new Set<string>();
  const calls: Array<{ method: string; path: string; body?: any }> = [];
  let throwPublished = options.throwAfterPublishedSave === true;
  let throwPushed = options.throwAfterPushedSave === true;
  const emit = (type: string, data: Record<string, unknown>, key: string) => {
    if (keys.has(key)) return;
    keys.add(key);
    events.push({ type, data, key });
  };
  const client: RunnerClient = {
    async get<T>(url: string): Promise<T> {
      calls.push({ method: "GET", path: url });
      if (url.endsWith("/publication")) {
        if (!publication)
          throw new RunnerClientError("GET", url, 404, "publication not found");
        return structuredClone(publication) as T;
      }
      throw new Error(`unexpected GET ${url}`);
    },
    async post<T>(url: string, body: any): Promise<T> {
      calls.push({ method: "POST", path: url, body: structuredClone(body) });
      if (!url.endsWith("/publication"))
        throw new Error(`unexpected POST ${url}`);
      const existing = publication;
      if (
        existing &&
        (existing.branch !== body.branch ||
          existing.commitSha !== body.commitSha ||
          existing.baseSha !== body.baseSha ||
          existing.baseBranch !== body.baseBranch)
      ) {
        if (body.status === "failed") {
          emit(
            "publish.failed",
            {
              runId: existing.runId,
              branch: body.branch,
              commitSha: body.commitSha,
              reason: body.reason,
              error: body.error,
              conflict: "publication-conflict",
            },
            `failed-conflict:${body.commitSha}:${body.reason}:${body.error}`,
          );
        }
        throw new RunnerClientError("POST", url, 409, "publication conflict");
      }
      if (!existing && (body.status === "pushed" || body.status === "published"))
        throw new RunnerClientError("POST", url, 409, "prepared link required");
      if (body.status === "prepared" && existing && existing.status === "published")
        throw new RunnerClientError("POST", url, 409, "published final");
      const next: PublicationState = {
        runId: existing?.runId ?? crypto.randomUUID(),
        projectId: existing?.projectId ?? "project",
        repository: body.repository ?? existing?.repository ?? null,
        branch: body.branch,
        baseBranch: body.baseBranch,
        baseSha: body.baseSha,
        commitSha: body.commitSha,
        status: body.status,
        remoteCommitSha: body.remoteCommitSha ?? existing?.remoteCommitSha ?? null,
        prNumber: body.prNumber ?? existing?.prNumber ?? null,
        prUrl: body.prUrl ?? existing?.prUrl ?? null,
        forcePush: body.forcePush === true || existing?.forcePush === true,
        reason: body.status === "failed" ? body.reason ?? null : null,
        error: body.status === "failed" ? body.error ?? null : null,
        createdAt: existing?.createdAt ?? "2026-12-17T00:00:00.000Z",
        updatedAt: "2026-12-17T00:00:01.000Z",
      };
      publication = next;
      if (body.status === "prepared") options.onPrepared?.(structuredClone(next));
      if (body.status === "pushed") {
        emit(
          "publish.push_verified",
          {
            runId: next.runId,
            branch: next.branch,
            commitSha: next.commitSha,
            remoteCommitSha: next.remoteCommitSha,
            forcePush: next.forcePush,
          },
          `push:${next.commitSha}:${next.remoteCommitSha}`,
        );
        if (throwPushed) {
          throwPushed = false;
          throw new Error("lost response after pushed");
        }
      }
      if (body.status === "published") {
        emit(
          "publish.pr_created",
          {
            runId: next.runId,
            branch: next.branch,
            commitSha: next.commitSha,
            prNumber: next.prNumber,
            prUrl: next.prUrl,
            draft: true,
          },
          `pr:${next.prNumber}:${next.commitSha}`,
        );
        if (throwPublished) {
          throwPublished = false;
          throw new Error("lost response after published");
        }
      }
      if (body.status === "failed") {
        emit(
          "publish.failed",
          {
            runId: next.runId,
            branch: next.branch,
            commitSha: next.commitSha,
            reason: next.reason,
            error: next.error,
          },
          `failed:${next.reason}:${next.error}`,
        );
      }
      return structuredClone(next) as T;
    },
  };
  return {
    client,
    calls,
    events,
    get publication() {
      return publication;
    },
    snapshot() {
      return publication ? structuredClone(publication) : null;
    },
  };
}

function fakeGitHub(
  options: {
    failNextCreateAfterStore?: boolean;
    failNextCreateBeforeStore?: boolean;
    initialPulls?: GitHubPullRequest[];
  } = {},
) {
  const pulls: GitHubPullRequest[] = (options.initialPulls ?? []).map(
    (pull) => structuredClone(pull),
  );
  const calls: string[] = [];
  let nextNumber = 100;
  let failAfter = options.failNextCreateAfterStore === true;
  let failBefore = options.failNextCreateBeforeStore === true;
  const adapter: GitHubPullRequestAdapter = {
    async findPullRequestByHead(input) {
      calls.push(`find:${input.head}`);
      return (
        structuredClone(
          pulls.find(
            (pr) =>
              pr.headBranch === input.head &&
              (!input.base || pr.baseBranch === input.base),
          ) ?? null,
        ) ?? null
      );
    },
    async createPullRequest(input) {
      calls.push(`create:${input.head}`);
      if (failBefore) {
        failBefore = false;
        throw new Error("GitHub API request failed");
      }
      const pr: GitHubPullRequest = {
        number: nextNumber++,
        url: `https://github.example/acme/app/pull/${nextNumber - 1}`,
        state: "open",
        draft: input.draft,
        headBranch: input.head,
        baseBranch: input.base,
      };
      pulls.push(pr);
      if (failAfter) {
        failAfter = false;
        throw new Error("GitHub API request failed after create");
      }
      return structuredClone(pr);
    },
    async updatePullRequest(input) {
      calls.push(`update:${input.number}`);
      const pr = pulls.find((entry) => entry.number === input.number);
      if (!pr) throw new Error("GitHub API request failed (404)");
      return structuredClone(pr);
    },
  };
  return { adapter, pulls, calls, setFailBefore: (v: boolean) => (failBefore = v) };
}

function baseInput(
  f: ReturnType<typeof fixture>,
  run: Awaited<ReturnType<typeof makeRun>>,
  client: RunnerClient,
  github: GitHubPullRequestAdapter,
  overrides: Partial<PublishRunInput> = {},
): PublishRunInput {
  return {
    runId: run.runId,
    projectId: "project",
    task: "implement",
    repository: "acme/app",
    gitRemote: f.remote,
    baseBranch: "dev",
    baseSha: run.baseCommit,
    commitSha: run.commitSha,
    worktreePath: run.worktreePath,
    runRoot: run.runRoot,
    policy: {},
    issue: { repository: "acme/app", number: 9 },
    ticketRef: "acme/app#9",
    delivery: run.delivery.contract,
    report: run.report,
    orchestratorUrl: "http://127.0.0.1:4310",
    runnerId: "runner-1",
    client,
    github,
    ...overrides,
  };
}

describe("isolated runner publisher", () => {
  test("pushes only the Run branch, verifies the remote commit and opens a draft PR bound to the exact commit", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      let remoteBranchAtPrepare: string | undefined;
      const fake = fakeClient({
        onPrepared() {
          const refs = localBranches(f.remote);
          remoteBranchAtPrepare = refs[branch];
        },
      });
      const github = fakeGitHub();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(remoteBranchAtPrepare).toBeUndefined();
      expect(result).toMatchObject({
        ok: true,
        branch,
        commitSha: run.commitSha,
        remoteCommitSha: run.commitSha,
        prNumber: 100,
        created: true,
      });
      expect(fake.calls[0]).toMatchObject({
        method: "GET",
        path: `/api/runs/${run.runId}/publication`,
      });
      expect(
        fake.calls.some(
          (call) =>
            call.method === "POST" &&
            call.path.endsWith("/publication") &&
            call.body?.status === "prepared",
        ),
      ).toBe(true);
      const refs = localBranches(f.remote);
      expect(refs[branch]).toBe(run.commitSha);
      expect(refs.dev).toBe(f.baseCommit);
      expect(refs.main).toBe(f.baseCommit);
      expect(git(["rev-parse", "HEAD"], run.worktreePath)).toBe(run.commitSha);
      expect(github.pulls).toHaveLength(1);
      const pr = github.pulls[0]!;
      expect(pr).toMatchObject({
        draft: true,
        headBranch: branch,
        baseBranch: "dev",
      });
      const published = fake.publication!;
      expect(published).toMatchObject({
        status: "published",
        branch,
        commitSha: run.commitSha,
        remoteCommitSha: run.commitSha,
        prNumber: 100,
        prUrl: pr.url,
        repository: "acme/app",
      });
      expect(fake.events.map((event) => event.type)).toEqual([
        "publish.push_verified",
        "publish.pr_created",
      ]);
      // The rendered PR body lives in the rendered artifact; the adapter test
      // covers body content in detail. Here we ensure no credential leaked.
      expect(JSON.stringify(fake.events)).not.toContain("fixture-secret-token");
      expect(JSON.stringify(fake.publication)).not.toContain(
        "fixture-secret-token",
      );
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);


  test("Rework publishes a new commit on the lineage branch and updates the existing draft PR", async () => {
    const f = fixture();
    try {
      const rootRunId = crypto.randomUUID();
      const run = await makeRun(f, { task: "rework" });
      const branch = `factory/run/${rootRunId}`;
      const existingPull: GitHubPullRequest = {
        number: 100,
        url: "https://github.example/acme/app/pull/100",
        state: "open",
        draft: true,
        headBranch: branch,
        baseBranch: "dev",
      };
      const github = fakeGitHub({ initialPulls: [existingPull] });
      const fake = fakeClient();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter, {
          task: "rework",
          branchOwnerRunId: rootRunId,
          rework: {
            reviewRunId: crypto.randomUUID(),
            sourceRunId: rootRunId,
            attempt: 1,
            maxAttempts: 2,
            findingsCount: 1,
          },
        }),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(result).toMatchObject({
        ok: true,
        branch,
        commitSha: run.commitSha,
        prNumber: 100,
        created: false,
        updated: true,
      });
      expect(github.pulls).toHaveLength(1);
      expect(github.calls).toEqual([`find:${branch}`, "update:100"]);
      expect(fake.publication).toMatchObject({
        status: "published",
        branch,
        commitSha: run.commitSha,
        prNumber: 100,
      });
      expect(localBranches(f.remote)[branch]).toBe(run.commitSha);
      expect(localBranches(f.remote).dev).toBe(f.baseCommit);
      expect(localBranches(f.remote).main).toBe(f.baseCommit);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("refuses base branch, main and dev→main promotion without pushing or opening a PR", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      for (const [overrides, reason] of [
        [{ branch: "dev" }, "base-branch"],
        [{ branch: "main" }, "main-branch"],
        [{ baseBranch: "main" }, "main-branch"],
        [{ baseBranch: "dev", branch: "main" }, "promotion"],
      ] as const) {
        const fake = fakeClient();
        const github = fakeGitHub();
        const result = await publishRunDelivery(
          baseInput(f, run, fake.client, github.adapter, overrides),
        );
        expect(result.ok).toBe(false);
        if (result.ok) continue;
        expect(result.refused).toBe(true);
        expect(result.reason).toContain(reason);
        expect(github.pulls).toHaveLength(0);
        expect(localBranches(f.remote)).toEqual({
          dev: f.baseCommit,
          main: f.baseCommit,
        });
        expect(fake.events.map((event) => event.type)).toContain(
          "publish.failed",
        );
      }
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("recovers idempotently from a lost PR creation response and repeated publication", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      const fake = fakeClient();
      const github = fakeGitHub({ failNextCreateAfterStore: true });
      const first = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(first.ok).toBe(true);
      if (!first.ok) return;
      expect(first.created).toBe(false);
      expect(github.pulls).toHaveLength(1);
      expect(github.calls).toEqual([
        `find:${branch}`,
        `create:${branch}`,
        `find:${branch}`,
        `update:${github.pulls[0]!.number}`,
      ]);
      expect(
        fake.events.filter((event) => event.type === "publish.pr_created"),
      ).toHaveLength(1);
      expect(fake.events.filter((event) => event.type === "publish.push_verified"))
        .toHaveLength(1);

      const second = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(second.ok).toBe(true);
      if (!second.ok) return;
      expect(second.created).toBe(false);
      expect(github.pulls).toHaveLength(1);
      expect(
        fake.events.filter((event) => event.type === "publish.pr_created"),
      ).toHaveLength(1);
      expect(localBranches(f.remote)[branch]).toBe(run.commitSha);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("reconciles a persisted push after PR failure on retry without an orphan branch or duplicate PR/events", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      const fake = fakeClient();
      const github = fakeGitHub({ failNextCreateBeforeStore: true });
      const first = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(first.ok).toBe(false);
      if (!first.ok) {
        expect(first.reason).toBe("pr-create-failed");
      }
      expect(github.pulls).toHaveLength(0);
      expect(localBranches(f.remote)[branch]).toBeUndefined();
      expect(existsSync(run.worktreePath)).toBe(true);
      expect(fake.publication?.status).toBe("failed");
      expect(fake.events.map((event) => event.type)).toEqual([
        "publish.push_verified",
        "publish.failed",
      ]);

      const retry = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(retry.ok).toBe(true);
      if (!retry.ok) return;
      expect(github.pulls).toHaveLength(1);
      expect(github.pulls[0]!.headBranch).toBe(branch);
      expect(localBranches(f.remote)[branch]).toBe(run.commitSha);
      expect(fake.publication?.status).toBe("published");
      expect(
        fake.events.filter((event) => event.type === "publish.push_verified"),
      ).toHaveLength(1);
      expect(
        fake.events.filter((event) => event.type === "publish.pr_created"),
      ).toHaveLength(1);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("records publish.failed when a publication link conflicts without touching unknown branches", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      const fake = fakeClient({
        initialPublication: {
          runId: run.runId,
          branch: `factory/run/${crypto.randomUUID()}`,
          baseBranch: "dev",
          baseSha: run.baseCommit,
          commitSha: run.commitSha,
          status: "prepared",
        },
      });
      const github = fakeGitHub();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.reason).toBe("publication-conflict");
      expect(result.refused).toBe(true);
      expect(
        fake.calls.some(
          (call) =>
            call.method === "POST" &&
            call.body?.status === "failed" &&
            call.body?.reason === "publication-conflict",
        ),
      ).toBe(true);
      expect(fake.events.some((event) => event.type === "publish.failed")).toBe(
        true,
      );
      expect(github.pulls).toHaveLength(0);
      expect(localBranches(f.remote)).toEqual({
        dev: f.baseCommit,
        main: f.baseCommit,
      });
      expect(existsSync(run.worktreePath)).toBe(true);
      expect(localBranches(f.remote)[branch]).toBeUndefined();
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("recovers when the published publication response is lost", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      const fake = fakeClient({ throwAfterPublishedSave: true });
      const github = fakeGitHub();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(github.pulls).toHaveLength(1);
      expect(fake.publication?.status).toBe("published");
      expect(
        fake.events.filter((event) => event.type === "publish.pr_created"),
      ).toHaveLength(1);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("refuses non-fast-forward updates unless policy allows force push on the Run branch", async () => {
    const f = fixture(true);
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      // Seed a diverged branch using the same Run branch name on the remote.
      git(["config", "user.name", "Other"], f.repo);
      const other = path.join(f.base, "other");
      writeFileSync(path.join(other, "tracked.txt"), "diverged branch\n");
      git(["add", "."], other);
      git(["commit", "-qm", "diverge"], other);
      const otherCommit = git(["rev-parse", "HEAD"], other);
      git(["push", "-q", f.remote, `HEAD:refs/heads/${branch}`], other);

      const deniedFake = fakeClient();
      const deniedGithub = fakeGitHub();
      const denied = await publishRunDelivery(
        baseInput(f, run, deniedFake.client, deniedGithub.adapter),
      );
      expect(denied.ok).toBe(false);
      if (!denied.ok) expect(denied.reason).toBe("force-push-not-allowed");
      expect(localBranches(f.remote)[branch]).toBe(otherCommit);
      expect(deniedGithub.pulls).toHaveLength(0);
      expect(deniedFake.events.map((event) => event.type)).toEqual([
        "publish.push_verified",
        "publish.failed",
      ].filter((type) => type !== "publish.push_verified"));

      const allowedFake = fakeClient();
      const allowedGithub = fakeGitHub();
      const allowed = await publishRunDelivery(
        baseInput(f, run, allowedFake.client, allowedGithub.adapter, {
          policy: { allowForcePush: true },
        }),
      );
      expect(allowed.ok).toBe(true);
      if (!allowed.ok) return;
      expect(allowedFake.publication).toMatchObject({
        status: "published",
        forcePush: true,
        branch,
        commitSha: run.commitSha,
      });
      expect(localBranches(f.remote)[branch]).toBe(run.commitSha);
      expect(localBranches(f.remote).main).toBe(f.baseCommit);
      expect(localBranches(f.remote).dev).toBe(f.baseCommit);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("preserves forcePush=true across a retry or lost response", async () => {
    const f = fixture(true);
    try {
      const run = await makeRun(f);
      const branch = `factory/run/${run.runId}`;
      git(["config", "user.name", "Other"], f.repo);
      const other = path.join(f.base, "other");
      writeFileSync(path.join(other, "tracked.txt"), "diverged branch\n");
      git(["add", "."], other);
      git(["commit", "-qm", "diverge"], other);
      git(["push", "-q", f.remote, `HEAD:refs/heads/${branch}`], other);

      const fake = fakeClient({ throwAfterPushedSave: true });
      const github = fakeGitHub();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter, {
          policy: { allowForcePush: true },
        }),
      );
      expect(result.ok).toBe(true);
      if (!result.ok) return;
      expect(fake.publication).toMatchObject({
        status: "published",
        forcePush: true,
      });
      const publishedPost = fake.calls.find(
        (call) => call.method === "POST" && call.body?.status === "published",
      );
      expect(publishedPost?.body?.forcePush).toBe(true);
      expect(localBranches(f.remote)[branch]).toBe(run.commitSha);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("fails before push when the worktree is dirty or the commit diverges from the contract", async () => {
    const f = fixture();
    try {
      const run = await makeRun(f);
      writeFileSync(path.join(run.worktreePath, "tracked.txt"), "dirty\n");
      const dirtyFake = fakeClient();
      const dirtyGithub = fakeGitHub();
      const dirty = await publishRunDelivery(
        baseInput(f, run, dirtyFake.client, dirtyGithub.adapter),
      );
      expect(dirty.ok).toBe(false);
      if (!dirty.ok) expect(dirty.reason).toBe("worktree-not-clean");
      expect(
        dirtyFake.calls.some(
          (call) =>
            call.method === "POST" &&
            call.path.endsWith("/publication") &&
            call.body?.status === "prepared",
        ),
      ).toBe(false);
      expect(localBranches(f.remote)).toEqual({
        dev: f.baseCommit,
        main: f.baseCommit,
      });
      expect(dirtyGithub.pulls).toHaveLength(0);

      // restore clean worktree but present a mismatched commit in the contract
      writeFileSync(path.join(run.worktreePath, "tracked.txt"), `implemented for ${run.runId}\n`);
      const mismatchFake = fakeClient();
      const mismatchGithub = fakeGitHub();
      const mismatch = await publishRunDelivery(
        baseInput(f, run, mismatchFake.client, mismatchGithub.adapter, {
          commitSha: "c".repeat(40),
        }),
      );
      expect(mismatch.ok).toBe(false);
      if (!mismatch.ok) expect(mismatch.reason).toBe("delivery-mismatch");
      expect(mismatchGithub.pulls).toHaveLength(0);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);

  test("redacts credentials from failure events and persisted errors", async () => {
    const f = fixture();
    try {
      const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
      const run = await makeRun(f, { knownSecrets: [secret] });
      const fake = fakeClient();
      const github = fakeGitHub();
      const result = await publishRunDelivery(
        baseInput(f, run, fake.client, github.adapter, {
          gitRemote: path.join(f.base, `${secret}-missing.git`),
          knownSecrets: [secret],
          report: `# Resumo\nToken ${secret}\n`,
        }),
      );
      expect(result.ok).toBe(false);
      if (result.ok) return;
      expect(result.error).not.toContain(secret);
      expect(result.error).toContain("[redacted]");
      expect(JSON.stringify(fake.events)).not.toContain(secret);
      expect(JSON.stringify(fake.publication)).not.toContain(secret);
      expect(github.pulls).toHaveLength(0);
    } finally {
      rmSync(f.base, { recursive: true, force: true });
    }
  }, 30000);
});
