import { test, expect } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildRunContext,
  runContextChecksum,
  serializeRunContext,
  type RunContextV1,
} from "@software-factory/core";
import {
  RunContextFailure,
  persistAuthorizedContextCopy,
  readVerifiedContextCopy,
  verifyManifestContext,
  verifyOrchestratorContext,
  writeContextCopy,
  type OrchestratorRunContextEnvelope,
  type RunContextFailureReason,
} from "./context";
import { RunnerClientError, type RunnerClient } from "./client";
import {
  contextPathFor,
  readManifest,
  removeOwnedWorktree,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { worktreeFixture } from "./test-fixtures";

function gitFixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-context-")));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "IntraCode");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "tracked"), "base");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const runId = crypto.randomUUID();
  const runtimeRoot = join(root, "runtime");
  const runRoot = join(runtimeRoot, "runs", runId);
  const worktreePath = join(runRoot, "worktree");
  mkdirSync(join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
  return { root, git, runId, runtimeRoot, runRoot, worktreePath, baseCommit };
}

function buildFixtureContext(input: {
  runId: string;
  projectId: string;
  baseCommit: string | null;
  baseRef?: string | null;
  task?: "explore" | "implement";
  ticketRef?: string;
  prompt?: string;
}) {
  const context = buildRunContext({
    run: {
      id: input.runId,
      task: input.task ?? "explore",
      ticketRef: input.ticketRef ?? "TICKET-1",
      prompt: input.prompt ?? "read",
      createdAt: "2026-12-17T00:00:00.000Z",
    },
    project: {
      id: input.projectId,
      name: "Fixture",
      baseBranch: "dev",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
    },
    base: {
      ref: input.baseRef ?? "refs/remotes/origin/dev",
      commit: input.baseCommit,
    },
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  const content = serializeRunContext(context);
  return { context, content, checksum: runContextChecksum(content) };
}

function envelopeFor(
  runId: string,
  built: { context: RunContextV1; content: string; checksum: string },
): OrchestratorRunContextEnvelope {
  return {
    runId,
    available: true,
    version: built.context.version,
    checksum: built.checksum,
    content: built.content,
    context: built.context,
  };
}

function clientReturning(
  handler: (url: string) => unknown | Promise<unknown>,
): RunnerClient {
  return {
    async get<T>(url: string) {
      return (await handler(url)) as T;
    },
    async post<T>(): Promise<T> {
      throw new Error("unexpected post");
    },
  };
}

function manifestFixture(input: {
  root: string;
  runId: string;
  runRoot: string;
  worktreePath: string;
  baseCommit: string;
  context?: RunManifest["context"];
}): RunManifest {
  return writeManifest({
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId: input.runId,
    runRoot: input.runRoot,
    worktreePath: input.worktreePath,
    repoPath: input.root,
    baseCommit: input.baseCommit,
    projectId: "fixture",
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
    ...(input.context !== undefined ? { context: input.context } : {}),
    createdAt: "",
    updatedAt: "",
  });
}

function renameFile(from: string, to: string) {
  renameSync(from, to);
}

function expectFailure(fn: () => unknown): RunContextFailure {
  try {
    fn();
  } catch (error) {
    expect(error).toBeInstanceOf(RunContextFailure);
    return error as RunContextFailure;
  }
  throw new Error("expected RunContextFailure");
}

test("manifest validation accepts legacy manifests and rejects malformed context references", () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const base = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const ownership = join(f.runRoot, "ownership.json");
    const raw = (patch: Record<string, unknown>) =>
      writeFileSync(
        ownership,
        `${JSON.stringify({ ...base, ...patch }, null, 2)}\n`,
      );

    const invalidContexts: unknown[] = [
      { ...ref, path: join(f.root, "outside.json") },
      { ...ref, path: join(f.worktreePath, "context.json") },
      { ...ref, path: contextPathFor(f.runRoot) + "/nested" },
      { ...ref, source: "runner" },
      { ...ref, checksum: "not-a-checksum" },
      { ...ref, version: 0 },
      { ...ref, version: "1" },
      { ...ref, extra: true },
      "context.json",
      [],
    ];
    for (const context of invalidContexts) {
      raw({ context });
      expect(readManifest(f.runRoot)).toBeNull();
    }

    raw({ context: undefined });
    const legacy = readManifest(f.runRoot);
    expect(legacy).not.toBeNull();
    expect(legacy?.context).toBeUndefined();

    raw({ context: null });
    expect(readManifest(f.runRoot)?.context).toBeNull();

    raw({ context: ref });
    expect(readManifest(f.runRoot)?.context).toEqual(ref);

    const unknownVersion = {
      ...base,
      context: { ...ref, version: 2 },
    };
    expect(() => writeManifest(unknownVersion)).not.toThrow();
    raw({ context: { ...ref, path: join(f.root, "outside.json") } });
    expect(readManifest(f.runRoot)).toBeNull();
    expect(() =>
      writeManifest({
        ...base,
        context: { ...ref, path: join(f.root, "outside.json") },
      }),
    ).toThrow("unsafe manifest context");
    for (const facts of [
      { ...base.contextFacts, baseRef: "" },
      { ...base.contextFacts, task: "" },
      { ...base.contextFacts, ticketRef: 1 },
      { ...base.contextFacts, prompt: null },
      { ...base.contextFacts, extra: true },
      "facts",
    ]) {
      raw({ context: ref, contextFacts: facts });
      expect(readManifest(f.runRoot)).toBeNull();
    }
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("context copy rejects symlinks and never writes outside the run root", () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const outside = join(f.root, "outside.txt");
    writeFileSync(outside, "outside");
    symlinkSync(outside, join(f.runRoot, "context.json"));
    expect(expectFailure(() => writeContextCopy(f.runRoot, built.content)).reason).toBe(
      "symlink",
    );
    expect(readFileSync(outside, "utf8")).toBe("outside");
    const local = readVerifiedContextCopy(f.runRoot);
    expect(local.ok).toBeFalse();
    if (!local.ok) expect(local.reason).toBe("symlink");
    const missingRoot = join(f.root, "missing-root");
    expect(
      expectFailure(() => writeContextCopy(missingRoot, built.content)).reason,
    ).toBe("unsafe-path");
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("authorized context preparation writes the verified copy and records it in the manifest", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
    });
    const facts = {
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
      baseRef: "refs/remotes/origin/dev",
      task: "explore",
      ticketRef: "TICKET-1",
      prompt: "read",
    };
    const client = clientReturning((url) => {
      expect(url).toBe(`/api/runs/${f.runId}/context?runnerId=test`);
      return envelopeFor(f.runId, built);
    });
    const verified = await persistAuthorizedContextCopy(
      manifest,
      client,
      facts,
    );
    expect(verified.context).toEqual(built.context);
    expect(verified.checksum).toBe(built.checksum);
    expect(existsSync(contextPathFor(f.runRoot))).toBeTrue();
    expect(readFileSync(contextPathFor(f.runRoot), "utf8")).toBe(
      built.content,
    );
    const reloaded = readManifest(f.runRoot);
    expect(reloaded?.context).toEqual({
      version: 1,
      checksum: built.checksum,
      path: contextPathFor(f.runRoot),
      source: "orchestrator",
    });
    expect(manifest.context).toEqual(reloaded?.context);
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("authorized context preparation refuses invalid context without writing a copy", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
    });
    const facts = {
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    };
    for (const [envelope, reason] of [
      [{ runId: f.runId, available: false, reason: "missing" }, "missing"],
      [{ ...envelopeFor(f.runId, built), checksum: "f".repeat(64) }, "corrupt"],
      [{ ...envelopeFor(f.runId, built), version: 7 }, "unsupported-version"],
      [{ ...envelopeFor(f.runId, built), runId: crypto.randomUUID() }, "divergent"],
    ] as Array<[unknown, RunContextFailureReason]>) {
      let failure: RunContextFailure | null = null;
      try {
        await persistAuthorizedContextCopy(
          manifest,
          clientReturning(() => envelope),
          facts,
        );
      } catch (error) {
        failure = error as RunContextFailure;
      }
      expect(failure).toBeInstanceOf(RunContextFailure);
      expect(failure?.reason).toBe(reason);
      expect(existsSync(contextPathFor(f.runRoot))).toBeFalse();
      expect(manifest.context).toBeUndefined();
      expect(readManifest(f.runRoot)?.context).toBeUndefined();
    }
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("authorized context preparation refuses a context request rejected as another runner", async () => {
  const f = gitFixture();
  try {
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
    });
    const facts = {
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    };
    const rejected = clientReturning(() => {
      throw new RunnerClientError(
        "GET",
        `/api/runs/${f.runId}/context?runnerId=test`,
        403,
        "forbidden",
      );
    });
    let failure: RunContextFailure | null = null;
    try {
      await persistAuthorizedContextCopy(manifest, rejected, facts);
    } catch (error) {
      failure = error as RunContextFailure;
    }
    expect(failure).toBeInstanceOf(RunContextFailure);
    expect(failure?.reason).toBe("unauthorized");
    expect(existsSync(contextPathFor(f.runRoot))).toBeFalse();
    expect(manifest.context).toBeUndefined();
    expect(readManifest(f.runRoot)?.context).toBeUndefined();
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("manifest context validation requires the manifest runner identity and sends it to the Orchestrator", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const withoutRunner = { ...manifest, runnerId: undefined };
    let requested = 0;
    const anonymous = await verifyManifestContext(
      withoutRunner,
      clientReturning(() => {
        requested += 1;
        return envelopeFor(f.runId, built);
      }),
    );
    expect(anonymous.ok).toBeFalse();
    if (!anonymous.ok) expect(anonymous.reason).toBe("unauthorized");
    expect(requested).toBe(0);

    const client = clientReturning((url) => {
      requested += 1;
      expect(url).toBe(`/api/runs/${f.runId}/context?runnerId=test`);
      return envelopeFor(f.runId, built);
    });
    const verified = await verifyManifestContext(manifest, client);
    expect(verified.ok).toBeTrue();
    expect(requested).toBe(1);
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("orchestrator context validation rejects missing, corrupt, unsupported and divergent content safely", () => {
  const runId = crypto.randomUUID();
  const projectId = "fixture";
  const baseCommit = "a".repeat(40);
  const built = buildFixtureContext({ runId, projectId, baseCommit });
  const facts = { runId, projectId, baseCommit };

  const valid = verifyOrchestratorContext(
    envelopeFor(runId, built),
    facts,
  );
  expect(valid.ok).toBeTrue();
  if (valid.ok) {
    expect(valid.checksum).toBe(built.checksum);
    expect(valid.context).toEqual(built.context);
  }

  const cases: Array<[unknown, RunContextFailureReason]> = [
    [{ ...envelopeFor(runId, built), available: false, reason: "missing", content: undefined, context: undefined }, "missing"],
    [{ ...envelopeFor(runId, built), available: false, reason: "corrupt", content: undefined, context: undefined }, "corrupt"],
    [{ ...envelopeFor(runId, built), available: false, reason: "unsupported-version" }, "unsupported-version"],
    [{ ...envelopeFor(runId, built), available: false, reason: "token=abcdefghijklmnop" }, "invalid"],
    [{ ...envelopeFor(runId, built), runId: crypto.randomUUID() }, "divergent"],
    [{ ...envelopeFor(runId, built), version: 2 }, "unsupported-version"],
    [{ ...envelopeFor(runId, built), checksum: "b".repeat(64) }, "corrupt"],
    [{ ...envelopeFor(runId, built), content: built.content + " " }, "corrupt"],
    [
      {
        ...envelopeFor(runId, built),
        content: '{"version":1}',
        checksum: runContextChecksum('{"version":1}'),
      },
      "invalid",
    ],
    [null, "invalid"],
    [{ ...envelopeFor(runId, built), available: undefined }, "invalid"],
  ];
  for (const [envelope, reason] of cases) {
    const result = verifyOrchestratorContext(envelope, facts);
    expect(result.ok).toBeFalse();
    if (!result.ok) expect(result.reason).toBe(reason);
  }

  const forbiddenContent = JSON.parse(built.content) as RunContextV1;
  forbiddenContent.run.prompt = "Authorization: Bearer abcdefghijklmnop";
  const forbiddenRaw = JSON.stringify(forbiddenContent);
  const forbidden = verifyOrchestratorContext(
    {
      runId,
      available: true,
      version: 1,
      content: forbiddenRaw,
      checksum: runContextChecksum(forbiddenRaw),
    },
    facts,
  );
  expect(forbidden.ok).toBeFalse();
  if (!forbidden.ok) expect(forbidden.reason).toBe("forbidden-content");

  const otherRun = buildFixtureContext({
    runId: crypto.randomUUID(),
    projectId,
    baseCommit,
  });
  const otherBase = buildFixtureContext({
    runId,
    projectId,
    baseCommit: "b".repeat(40),
  });
  for (const builtOther of [otherRun, otherBase]) {
    const result = verifyOrchestratorContext(
      envelopeFor(runId, builtOther),
      facts,
    );
    expect(result.ok).toBeFalse();
    if (!result.ok) expect(result.reason).toBe("divergent");
  }
  const wrongTask = verifyOrchestratorContext(
    envelopeFor(runId, built),
    { ...facts, task: "implement" },
  );
  expect(wrongTask.ok).toBeFalse();
  if (!wrongTask.ok) expect(wrongTask.reason).toBe("divergent");
});

test("manifest context validation re-validates task, ticket, prompt and base ref", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const client = clientReturning(() => envelopeFor(f.runId, built));
    expect((await verifyManifestContext(manifest, client)).ok).toBeTrue();
    const overrides = [
      { task: "implement" },
      { ticketRef: "OTHER-2" },
      { prompt: "different" },
      { baseRef: "refs/remotes/origin/main" },
    ];
    for (const override of overrides) {
      const result = await verifyManifestContext(
        { ...manifest, contextFacts: { ...manifest.contextFacts!, ...override } },
        client,
      );
      expect(result.ok).toBeFalse();
      if (!result.ok) expect(result.reason).toBe("divergent");
    }
    const legacy = { ...manifest, contextFacts: undefined };
    const legacyResult = await verifyManifestContext(legacy, client);
    expect(legacyResult.ok).toBeFalse();
    if (!legacyResult.ok) expect(legacyResult.reason).toBe("missing");
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("manifest context validation compares the local copy with manifest and authoritative Orchestrator context", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const envelope = envelopeFor(f.runId, built);
    const client = clientReturning(() => envelope);

    const ok = await verifyManifestContext(manifest, client);
    expect(ok.ok).toBeTrue();
    if (ok.ok) expect(ok.context).toEqual(built.context);

    const legacy = { ...manifest, context: undefined };
    const legacyResult = await verifyManifestContext(legacy, client);
    expect(legacyResult.ok).toBeFalse();
    if (!legacyResult.ok) expect(legacyResult.reason).toBe("missing");

    const unsafe = {
      ...manifest,
      context: { ...ref, path: join(f.root, "outside.json") },
    };
    const unsafeResult = await verifyManifestContext(unsafe, client);
    expect(unsafeResult.ok).toBeFalse();
    if (!unsafeResult.ok) expect(unsafeResult.reason).toBe("unsafe-path");

    const unknownVersion = {
      ...manifest,
      context: { ...ref, version: 2 },
    };
    const versionResult = await verifyManifestContext(
      unknownVersion,
      client,
    );
    expect(versionResult.ok).toBeFalse();
    if (!versionResult.ok) expect(versionResult.reason).toBe("unsupported-version");

    const differentOrchestrator = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
      prompt: "different prompt",
    });
    const divergent = await verifyManifestContext(
      manifest,
      clientReturning(() =>
        envelopeFor(f.runId, differentOrchestrator),
      ),
    );
    expect(divergent.ok).toBeFalse();
    if (!divergent.ok) expect(divergent.reason).toBe("divergent");

    const missingRemote = await verifyManifestContext(
      manifest,
      clientReturning(() => ({
        runId: f.runId,
        available: false,
        reason: "missing",
      })),
    );
    expect(missingRemote.ok).toBeFalse();
    if (!missingRemote.ok) expect(missingRemote.reason).toBe("missing");

    const offline = await verifyManifestContext(
      manifest,
      clientReturning(() => {
        throw new Error("offline");
      }),
    );
    expect(offline.ok).toBeFalse();
    if (!offline.ok) expect(offline.reason).toBe("unavailable");

    const copyPath = contextPathFor(f.runRoot);
    renameFile(copyPath, join(f.runRoot, "context.backup"));
    const missingCopy = await verifyManifestContext(manifest, client);
    expect(missingCopy.ok).toBeFalse();
    if (!missingCopy.ok) expect(missingCopy.reason).toBe("missing");

    writeFileSync(copyPath, built.content.replace("read", "tampered"), {
      mode: 0o600,
    });
    const corruptCopy = await verifyManifestContext(manifest, client);
    expect(corruptCopy.ok).toBeFalse();
    if (!corruptCopy.ok) expect(corruptCopy.reason).toBe("corrupt");
    expect(readFileSync(copyPath, "utf8")).toContain("tampered");

    rmSync(copyPath);
    symlinkSync(
      join(f.runRoot, "context.backup"),
      copyPath,
    );
    const symlinkCopy = await verifyManifestContext(manifest, client);
    expect(symlinkCopy.ok).toBeFalse();
    if (!symlinkCopy.ok) expect(symlinkCopy.reason).toBe("symlink");
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("manifest context validation accepts only a finalized context matching the execution checksum", async () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: 1,
      checksum: built.checksum,
    });
    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const finalContext = buildRunContext({
      run: built.context.run,
      project: {
        id: built.context.project.id,
        name: built.context.project.name,
        baseBranch: built.context.project.baseBranch,
        policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
      },
      base: built.context.base,
      requirements: {
        diskMb: 1,
        memoryMb: 1,
        cpuCores: 0.1,
      },
      delivery: {
        state: "persisted",
        proof: {
          artifactPersisted: true,
          changesPresent: false,
          commitPersisted: false,
          bundlePersisted: false,
        },
      },
    });
    const finalContent = serializeRunContext(finalContext);
    const finalChecksum = runContextChecksum(finalContent);
    const finalizedEnvelope = {
      runId: f.runId,
      available: true,
      version: 1,
      checksum: finalChecksum,
      content: finalContent,
      context: finalContext,
      finalized: true,
      executionChecksum: built.checksum,
    };
    const client = clientReturning(() => finalizedEnvelope);

    const active = await verifyManifestContext(manifest, client);
    expect(active.ok).toBeFalse();
    if (!active.ok) expect(active.reason).toBe("divergent");

    const terminal = await verifyManifestContext(manifest, client, {
      allowFinalized: true,
    });
    expect(terminal.ok).toBeTrue();
    if (terminal.ok) {
      expect(terminal.content).toBe(finalContent);
      expect(terminal.checksum).toBe(finalChecksum);
      expect(terminal.executionChecksum).toBe(built.checksum);
    }

    const wrongExecution = await verifyManifestContext(
      manifest,
      clientReturning(() => ({
        ...finalizedEnvelope,
        executionChecksum: finalChecksum,
      })),
      { allowFinalized: true },
    );
    expect(wrongExecution.ok).toBeFalse();
    if (!wrongExecution.ok) expect(wrongExecution.reason).toBe("divergent");

    const missingExecution = await verifyManifestContext(
      manifest,
      clientReturning(() => {
        const { executionChecksum: _drop, ...rest } = finalizedEnvelope;
        return rest;
      }),
      { allowFinalized: true },
    );
    expect(missingExecution.ok).toBeFalse();
    if (!missingExecution.ok) expect(missingExecution.reason).toBe("invalid");
  } finally {
    rmSync(f.root, { recursive: true });
  }
});

test("writes a verified context copy outside the worktree and it survives worktree removal", () => {
  const f = gitFixture();
  try {
    const built = buildFixtureContext({
      runId: f.runId,
      projectId: "fixture",
      baseCommit: f.baseCommit,
    });
    const ref = writeContextCopy(f.runRoot, built.content, {
      version: built.context.version,
      checksum: built.checksum,
    });
    expect(ref).toEqual({
      version: 1,
      checksum: built.checksum,
      path: join(f.runRoot, "context.json"),
      source: "orchestrator",
    });
    expect(ref.path).toBe(contextPathFor(f.runRoot));
    expect(ref.path.startsWith(f.worktreePath)).toBeFalse();
    expect(existsSync(join(f.worktreePath, "context.json"))).toBeFalse();
    expect(statSync(ref.path).mode & 0o777).toBe(0o600);
    expect(readFileSync(ref.path, "utf8")).toBe(built.content);

    const local = readVerifiedContextCopy(
      f.runRoot,
      { version: 1, checksum: built.checksum },
      {
        runId: f.runId,
        projectId: "fixture",
        baseCommit: f.baseCommit,
      },
    );
    expect(local.ok).toBeTrue();
    if (local.ok) {
      expect(local.context).toEqual(built.context);
      expect(local.checksum).toBe(built.checksum);
    }

    const manifest = manifestFixture({
      root: f.root,
      runId: f.runId,
      runRoot: f.runRoot,
      worktreePath: f.worktreePath,
      baseCommit: f.baseCommit,
      context: ref,
    });
    const reloaded = readManifest(f.runRoot);
    expect(reloaded?.context).toEqual(ref);

    removeOwnedWorktree(reloaded!, f.runtimeRoot);
    expect(existsSync(f.worktreePath)).toBeFalse();
    expect(existsSync(ref.path)).toBeTrue();
    expect(manifest.context).toEqual(ref);
    const survived = readVerifiedContextCopy(
      f.runRoot,
      { version: 1, checksum: built.checksum },
      {
        runId: f.runId,
        projectId: "fixture",
        baseCommit: f.baseCommit,
      },
    );
    expect(survived.ok).toBeTrue();
  } finally {
    rmSync(f.root, { recursive: true });
  }
});
