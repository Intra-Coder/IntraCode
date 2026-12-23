import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRunContext,
  deriveRunContextCleanup,
  deriveRunContextDelivery,
  runContextChecksum,
  serializeRunContext,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";
import { readVerifiedContextCopy, writeContextCopy } from "./context";
import { finish, stage } from "./delivery";
import { reconcileManifests } from "./resume";
import {
  contextPathFor,
  readManifest,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { buildContext } from "./test-helpers";
import { worktreeFixture } from "./test-fixtures";

function fixture() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "sf-resume-")));
  const repo = join(base, "repo");
  mkdirSync(repo);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "IntraCode");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(repo, "tracked"), "base");
  writeFileSync(join(repo, ".gitignore"), "ignored\n");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const runtimeRoot = join(base, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = join(runtimeRoot, "runs", runId);
  const worktreePath = join(runRoot, "worktree");
  mkdirSync(join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(repo, "HEAD", worktreePath);
  const built = buildContext(runId, "test", baseCommit);
  // Terminal context the Orchestrator finalized after blocking the Run.
  const blockedRun = {
    status: "blocked" as const,
    result: { reason: "reservation-expired", baseCommit },
  };
  const finalContext = buildRunContext({
    run: {
      id: runId,
      task: "explore",
      ticketRef: "TICKET-1",
      prompt: "read",
      createdAt: "2026-12-17T00:00:00.000Z",
    },
    project: {
      id: "test",
      name: "Fixture",
      baseBranch: "dev",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
    },
    base: { ref: "refs/remotes/origin/dev", commit: baseCommit },
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    delivery: deriveRunContextDelivery(blockedRun, []),
    cleanup: deriveRunContextCleanup(blockedRun),
  });
  const finalContent = serializeRunContext(finalContext);
  return {
    base,
    repo,
    git,
    runtimeRoot,
    runId,
    runRoot,
    worktreePath,
    baseCommit,
    built,
    different: buildContext(runId, "test", baseCommit, "other"),
    finalized: {
      context: finalContext,
      content: finalContent,
      checksum: runContextChecksum(finalContent),
    },
  };
}

type Scenario =
  | "valid"
  | "legacy-manifest"
  | "missing-copy"
  | "corrupt-copy"
  | "unknown-version"
  | "orchestrator-corrupt"
  | "orchestrator-divergent"
  | "orchestrator-unavailable"
  | "orchestrator-finalized";

function prepareManifest(
  f: ReturnType<typeof fixture>,
  phase: "running" | "delivered",
  scenario: Scenario,
): RunManifest {
  let contextRef: RunManifest["context"] | undefined;
  if (scenario !== "legacy-manifest") {
    const ref = writeContextCopy(f.runRoot, f.built.content, {
      version: 1,
      checksum: f.built.checksum,
    });
    contextRef =
      scenario === "unknown-version" ? { ...ref, version: 2 } : ref;
  }
  const manifest = writeManifest({
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId: f.runId,
    runRoot: f.runRoot,
    worktreePath: f.worktreePath,
    repoPath: f.repo,
    baseCommit: f.baseCommit,
    projectId: "test",
    phase: "running",
    process: null,
    artifacts: [],
    deliveryProof: null,
    contextFacts: {
      baseRef: "refs/remotes/origin/dev",
      task: "explore",
      ticketRef: "TICKET-1",
      prompt: "read",
    },
    ...(contextRef !== undefined ? { context: contextRef } : {}),
    createdAt: "",
    updatedAt: "",
  });
  if (scenario === "missing-copy") {
    unlinkSync(contextPathFor(f.runRoot));
  }
  if (scenario === "corrupt-copy") {
    writeFileSync(
      contextPathFor(f.runRoot),
      f.built.content + "tampered",
      { mode: 0o600 },
    );
  }
  if (phase === "delivered") stage(manifest, "verified", { ok: true });
  return manifest;
}

function fakeClient(
  f: ReturnType<typeof fixture>,
  scenario: Scenario,
  initialStatus: string,
) {
  let status = initialStatus;
  const data = new Map<string, unknown>();
  const writes: Array<Record<string, unknown>> = [];
  const artifactPosts: Array<Record<string, unknown>> = [];
  const client: RunnerClient = {
    async get<T>(url: string): Promise<T> {
      if (url === `/api/runs/${f.runId}/context?runnerId=test`) {
        if (scenario === "orchestrator-unavailable")
          throw new RunnerClientError("GET", url, 500, "database unavailable");
        if (scenario === "orchestrator-corrupt")
          return { runId: f.runId, available: false, reason: "corrupt" } as T;
        if (scenario === "orchestrator-divergent")
          return {
            runId: f.runId,
            available: true,
            version: 1,
            checksum: f.different.checksum,
            content: f.different.content,
            context: f.different.context,
          } as T;
        if (scenario === "orchestrator-finalized")
          return {
            runId: f.runId,
            available: true,
            version: 1,
            checksum: f.finalized.checksum,
            content: f.finalized.content,
            context: f.finalized.context,
            finalized: true,
            executionChecksum: f.built.checksum,
          } as T;
        return {
          runId: f.runId,
          available: true,
          version: 1,
          checksum: f.built.checksum,
          content: f.built.content,
          context: f.built.context,
        } as T;
      }
      if (data.has(url)) return data.get(url) as T;
      return {
        run: {
          assignedRunner: "test",
          status,
          result: { baseCommit: f.baseCommit },
        },
      } as T;
    },
    async post<T>(url: string, body: any): Promise<T> {
      if (url.endsWith("/artifacts")) {
        artifactPosts.push(body);
        data.set(`${url}/${body.kind}`, {
          content: body.content,
          checksum: body.checksum,
        });
      }
      if (url.endsWith("/status")) {
        writes.push(body);
        status = body.status;
      }
      return undefined as T;
    },
  };
  return { client, writes, artifactPosts, status: () => status };
}

const reasons: Partial<Record<Scenario, string>> = {
  "legacy-manifest": "missing",
  "missing-copy": "missing",
  "corrupt-copy": "corrupt",
  "unknown-version": "unsupported-version",
  "orchestrator-corrupt": "corrupt",
  "orchestrator-divergent": "divergent",
};

test("crash recovery fails an interrupted active run preserving runtime and verified context", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "running", "valid");
    const fake = fakeClient(f, "valid", "running");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(result).toEqual({ complete: true, pending: 1 });
    const manifest = readManifest(f.runRoot)!;
    expect(manifest.synced).toBeTrue();
    expect(manifest.phase).toBe("failed");
    expect(manifest.outcome?.status).toBe("failed");
    expect(manifest.outcome?.error).toBe(
      "no verified delivery; inspect preserved runtime",
    );
    expect(fake.status()).toBe("failed");
    expect(fake.writes).toHaveLength(1);
    expect(fake.artifactPosts).toHaveLength(0);
    expect(existsSync(f.worktreePath)).toBeTrue();
    expect(existsSync(join(f.worktreePath, "tracked"))).toBeTrue();
    const copy = readVerifiedContextCopy(
      f.runRoot,
      { version: 1, checksum: f.built.checksum },
      { runId: f.runId, projectId: "test", baseCommit: f.baseCommit },
    );
    expect(copy.ok).toBeTrue();
    const again = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(again.complete).toBeTrue();
    expect(fake.writes).toHaveLength(1);
    expect(fake.artifactPosts).toHaveLength(0);
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

for (const scenario of [
  "legacy-manifest",
  "missing-copy",
  "corrupt-copy",
  "unknown-version",
  "orchestrator-corrupt",
  "orchestrator-divergent",
] as const) {
  test(`crash recovery fails safe without resuming when context is invalid: ${scenario}`, async () => {
    const f = fixture();
    try {
      prepareManifest(f, "running", scenario);
      const fake = fakeClient(f, scenario, "running");
      const result = await reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
      });
      expect(result.complete).toBeTrue();
      const manifest = readManifest(f.runRoot)!;
      expect(manifest.synced).toBeTrue();
      expect(manifest.phase).toBe("failed");
      expect(manifest.outcome?.status).toBe("failed");
      const reason = reasons[scenario]!;
      expect(manifest.outcome?.error).toContain(`context ${reason}`);
      expect(manifest.outcome?.result.contextReason).toBe(reason);
      expect(fake.status()).toBe("failed");
      expect(fake.writes).toHaveLength(1);
      expect(fake.artifactPosts).toHaveLength(0);
      expect(existsSync(f.worktreePath)).toBeTrue();
      expect(existsSync(join(f.worktreePath, "tracked"))).toBeTrue();
      if (scenario === "corrupt-copy") {
        expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
          f.built.content + "tampered",
        );
      } else if (scenario === "missing-copy" || scenario === "legacy-manifest") {
        expect(existsSync(contextPathFor(f.runRoot))).toBeFalse();
      } else {
        expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
          f.built.content,
        );
      }
      await reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
      });
      expect(fake.writes).toHaveLength(1);
      expect(fake.artifactPosts).toHaveLength(0);
    } finally {
      rmSync(f.base, { recursive: true });
    }
  }, 20000);
}

test("crash recovery retries an interrupted active run while the orchestrator is unavailable", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "running", "valid");
    const offline = fakeClient(f, "orchestrator-unavailable", "running");
    await expect(
      reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: offline.client,
      }),
    ).rejects.toThrow("run context unavailable");
    expect(offline.writes).toHaveLength(0);
    const pending = readManifest(f.runRoot)!;
    expect(pending.phase).toBe("running");
    expect(pending.outcome).toBeUndefined();
    expect(pending.synced).toBeFalsy();

    const online = fakeClient(f, "valid", "running");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: online.client,
    });
    expect(result.complete).toBeTrue();
    const manifest = readManifest(f.runRoot)!;
    expect(manifest.outcome?.status).toBe("failed");
    expect(manifest.outcome?.error).toBe(
      "no verified delivery; inspect preserved runtime",
    );
    expect(manifest.outcome?.result.contextReason).toBeUndefined();
    expect(online.writes).toHaveLength(1);
    expect(existsSync(f.worktreePath)).toBeTrue();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("crash recovery accepts a context the orchestrator finalized after closing the run", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "running", "valid");
    const fake = fakeClient(f, "orchestrator-finalized", "blocked");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(result.complete).toBeTrue();
    const manifest = readManifest(f.runRoot)!;
    expect(manifest.synced).toBeTrue();
    expect(manifest.outcome?.status).toBe("blocked");
    expect(manifest.outcome?.result.contextReason).toBeUndefined();
    expect(fake.writes).toHaveLength(0);
    expect(existsSync(f.worktreePath)).toBeTrue();
    expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
      f.built.content,
    );
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("delivered reconciliation validates context, syncs delivery, removes worktree and is idempotent", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "delivered", "valid");
    const fake = fakeClient(f, "valid", "running");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(result).toEqual({ complete: true, pending: 1 });
    const manifest = readManifest(f.runRoot)!;
    expect(manifest.synced).toBeTrue();
    expect(manifest.phase).toBe("cleaned");
    expect(manifest.outcome?.status).toBe("succeeded");
    expect(fake.status()).toBe("succeeded");
    expect(fake.writes).toHaveLength(1);
    expect(fake.artifactPosts).toHaveLength(2);
    expect(existsSync(f.worktreePath)).toBeFalse();
    expect(existsSync(contextPathFor(f.runRoot))).toBeTrue();
    const copy = readVerifiedContextCopy(
      f.runRoot,
      { version: 1, checksum: f.built.checksum },
      { runId: f.runId, projectId: "test", baseCommit: f.baseCommit },
    );
    expect(copy.ok).toBeTrue();
    const again = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(again).toEqual({ complete: true, pending: 0 });
    expect(fake.writes).toHaveLength(1);
    expect(fake.artifactPosts).toHaveLength(2);
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("a transiently unavailable orchestrator context does not rewrite a reached success", async () => {
  const f = fixture();
  try {
    const manifest = prepareManifest(f, "delivered", "valid");
    // Success already reached locally; the final POST /status was lost.
    manifest.phase = "cleaned";
    manifest.outcome = {
      status: "succeeded",
      result: { baseCommit: f.baseCommit, delivery: { state: "persisted" } },
    };
    writeManifest(manifest);
    const offline = fakeClient(f, "orchestrator-unavailable", "running");
    await expect(
      reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: offline.client,
      }),
    ).rejects.toThrow("run context unavailable");
    expect(offline.writes).toHaveLength(0);
    const pending = readManifest(f.runRoot)!;
    expect(pending.synced).toBeFalsy();
    expect(pending.outcome?.status).toBe("succeeded");
    expect(pending.phase).toBe("cleaned");

    const online = fakeClient(f, "valid", "running");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: online.client,
    });
    expect(result.complete).toBeTrue();
    expect(online.writes).toHaveLength(1);
    expect(online.writes[0].status).toBe("succeeded");
    expect(readManifest(f.runRoot)!.synced).toBeTrue();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("a transiently unavailable orchestrator context keeps a staged delivery for retry", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "delivered", "valid");
    const offline = fakeClient(f, "orchestrator-unavailable", "running");
    await expect(
      reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: offline.client,
      }),
    ).rejects.toThrow("run context unavailable");
    expect(offline.writes).toHaveLength(0);
    expect(offline.artifactPosts).toHaveLength(0);
    const pending = readManifest(f.runRoot)!;
    expect(pending.phase).toBe("delivered");
    expect(pending.outcome).toBeUndefined();
    expect(existsSync(f.worktreePath)).toBeTrue();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("unsynced outcome-bearing legacy manifest never reconciles to succeeded", async () => {
  const f = fixture();
  try {
    const manifest = writeManifest({
      version: 1,
      runnerId: "test",
      owner: "factory",
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      repoPath: f.repo,
      baseCommit: f.baseCommit,
      projectId: "test",
      phase: "cleaned",
      process: null,
      artifacts: [],
      deliveryProof: null,
      outcome: { status: "succeeded", result: { stale: true } },
      synced: false,
      createdAt: "",
      updatedAt: "",
    });
    const fake = fakeClient(f, "valid", "running");
    const result = await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(result.complete).toBeTrue();
    expect(fake.status()).toBe("failed");
    expect(fake.writes).toHaveLength(1);
    expect(fake.writes[0].status).toBe("failed");
    expect(fake.artifactPosts).toHaveLength(0);
    const after = readManifest(f.runRoot)!;
    expect(after.synced).toBeTrue();
    expect(after.phase).toBe("failed");
    expect(after.outcome?.status).toBe("failed");
    expect(after.outcome?.error).toContain("context missing");
    expect(after.outcome?.result.contextReason).toBe("missing");
    expect(after.outcome?.result.worktreePreserved).toBeTrue();
    expect(after.outcome?.result.stale).toBeUndefined();
    expect(existsSync(f.worktreePath)).toBeTrue();
    expect(existsSync(join(f.worktreePath, "tracked"))).toBeTrue();
    expect(manifest.synced).toBeFalse();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("unsynced outcome-bearing manifest with tampered local context fails safe", async () => {
  const f = fixture();
  try {
    const ref = writeContextCopy(f.runRoot, f.built.content, {
      version: 1,
      checksum: f.built.checksum,
    });
    writeFileSync(contextPathFor(f.runRoot), f.built.content + "tampered", {
      mode: 0o600,
    });
    writeManifest({
      version: 1,
      runnerId: "test",
      owner: "factory",
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      repoPath: f.repo,
      baseCommit: f.baseCommit,
      projectId: "test",
      phase: "cleaned",
      process: null,
      artifacts: [],
      deliveryProof: null,
      context: ref,
      contextFacts: {
        baseRef: "refs/remotes/origin/dev",
        task: "explore",
        ticketRef: "TICKET-1",
        prompt: "read",
      },
      outcome: { status: "succeeded", result: {} },
      synced: false,
      createdAt: "",
      updatedAt: "",
    });
    const fake = fakeClient(f, "valid", "running");
    await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(fake.status()).toBe("failed");
    expect(fake.writes).toHaveLength(1);
    expect(fake.artifactPosts).toHaveLength(0);
    const after = readManifest(f.runRoot)!;
    expect(after.synced).toBeTrue();
    expect(after.phase).toBe("failed");
    expect(after.outcome?.status).toBe("failed");
    expect(after.outcome?.error).toContain("context corrupt");
    expect(after.outcome?.result.contextReason).toBe("corrupt");
    expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
      f.built.content + "tampered",
    );
    expect(existsSync(f.worktreePath)).toBeTrue();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("unsynced outcome-bearing manifest with valid context syncs its recorded outcome", async () => {
  const f = fixture();
  try {
    const ref = writeContextCopy(f.runRoot, f.built.content, {
      version: 1,
      checksum: f.built.checksum,
    });
    writeManifest({
      version: 1,
      runnerId: "test",
      owner: "factory",
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      repoPath: f.repo,
      baseCommit: f.baseCommit,
      projectId: "test",
      phase: "cleaned",
      process: null,
      artifacts: [],
      deliveryProof: null,
      context: ref,
      contextFacts: {
        baseRef: "refs/remotes/origin/dev",
        task: "explore",
        ticketRef: "TICKET-1",
        prompt: "read",
      },
      outcome: { status: "succeeded", result: { verified: true } },
      synced: false,
      createdAt: "",
      updatedAt: "",
    });
    const fake = fakeClient(f, "valid", "running");
    await reconcileManifests({
      root: f.runtimeRoot,
      runnerId: "test",
      client: fake.client,
    });
    expect(fake.status()).toBe("succeeded");
    expect(fake.writes).toHaveLength(1);
    const after = readManifest(f.runRoot)!;
    expect(after.synced).toBeTrue();
    expect(after.outcome?.status).toBe("succeeded");
    expect(after.outcome?.result.verified).toBeTrue();
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("old holder preserves local work and stops writing after reassignment", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "running", "valid");
    writeFileSync(join(f.worktreePath, "local.txt"), "unpersisted");
    let statusPosts = 0;
    let eventsPosts = 0;
    const client: RunnerClient = {
      async get<T>(): Promise<T> {
        return {
          run: {
            id: f.runId,
            assignedRunner: "runner-b",
            status: "running",
            fencingToken: 2,
          },
        } as T;
      },
      async post<T>(url: string): Promise<T> {
        if (url.endsWith("/status")) statusPosts += 1;
        if (url.endsWith("/events")) eventsPosts += 1;
        return undefined as T;
      },
    };
    await finish(readManifest(f.runRoot)!, f.runtimeRoot, client);
    const after = readManifest(f.runRoot)!;
    expect(after.synced).toBeTrue();
    expect(after.phase).toBe("failed");
    expect(after.outcome?.status).toBe("failed");
    expect(after.outcome?.error).toContain("reassigned");
    expect(statusPosts).toBe(0);
    expect(eventsPosts).toBe(0);
    expect(readFileSync(join(f.worktreePath, "local.txt"), "utf8")).toBe(
      "unpersisted",
    );
  } finally {
    rmSync(f.base, { recursive: true, force: true });
  }
});

test("already-terminal divergence keeps the authoritative outcome and records the local failure", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "delivered", "corrupt-copy");
    const manifest = readManifest(f.runRoot)!;
    writeManifest({
      ...manifest,
      phase: "cleaned",
      synced: false,
      outcome: { status: "succeeded", result: { verified: true } },
    });
    const fake = fakeClient(f, "valid", "succeeded");
    await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
    const after = readManifest(f.runRoot)!;
    expect(after.outcome?.status).toBe("succeeded");
    expect(after.phase).toBe("cleaned");
    expect(after.synced).toBeTrue();
    expect(after.contextFailure?.reason).toBe("corrupt");
    expect(fake.status()).toBe("succeeded");
    expect(fake.writes).toHaveLength(0);
    expect(fake.artifactPosts).toHaveLength(0);
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

test("already-terminal authority mismatch adopts the Orchestrator failure instead of keeping local success", async () => {
  const f = fixture();
  try {
    prepareManifest(f, "delivered", "valid");
    const manifest = readManifest(f.runRoot)!;
    writeManifest({
      ...manifest,
      phase: "cleaned",
      synced: false,
      outcome: { status: "succeeded", result: { local: true } },
    });
    const fake = fakeClient(f, "valid", "failed");
    await finish(readManifest(f.runRoot)!, f.runtimeRoot, fake.client);
    const after = readManifest(f.runRoot)!;
    expect(after.outcome?.status).toBe("failed");
    expect(after.phase).toBe("failed");
    expect(after.synced).toBeTrue();
    expect(after.contextFailure?.reason).toBe("orchestrator-failed");
    expect(fake.status()).toBe("failed");
    expect(fake.writes).toHaveLength(0);
  } finally {
    rmSync(f.base, { recursive: true });
  }
});

for (const scenario of [
  "legacy-manifest",
  "missing-copy",
  "corrupt-copy",
  "unknown-version",
  "orchestrator-divergent",
] as const) {
  test(`delivered reconciliation refuses false success/cleanup when context is invalid: ${scenario}`, async () => {
    const f = fixture();
    try {
      prepareManifest(f, "delivered", scenario);
      const fake = fakeClient(f, scenario, "running");
      const result = await reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
      });
      expect(result.complete).toBeTrue();
      const manifest = readManifest(f.runRoot)!;
      expect(manifest.synced).toBeTrue();
      expect(manifest.phase).toBe("failed");
      expect(manifest.outcome?.status).toBe("failed");
      const reason = reasons[scenario]!;
      expect(manifest.outcome?.error).toContain(`context ${reason}`);
      expect(manifest.outcome?.result.contextReason).toBe(reason);
      expect(fake.status()).toBe("failed");
      expect(fake.writes).toHaveLength(1);
      expect(fake.artifactPosts).toHaveLength(0);
      expect(existsSync(f.worktreePath)).toBeTrue();
      expect(existsSync(join(f.worktreePath, "tracked"))).toBeTrue();
      if (scenario === "corrupt-copy") {
        expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
          f.built.content + "tampered",
        );
      } else if (scenario === "legacy-manifest") {
        expect(existsSync(contextPathFor(f.runRoot))).toBeFalse();
      } else if (scenario !== "missing-copy") {
        expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
          f.built.content,
        );
      }
      await reconcileManifests({
        root: f.runtimeRoot,
        runnerId: "test",
        client: fake.client,
      });
      expect(fake.writes).toHaveLength(1);
      expect(fake.artifactPosts).toHaveLength(0);
    } finally {
      rmSync(f.base, { recursive: true });
    }
  }, 20000);
}
