import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type {
  DeliveryProof,
  ProcessIdentity,
  ResourceEntry,
  ResourceKind,
} from "@software-factory/core";
import type { RunnerClient } from "./client";
import { writeContextCopy } from "./context";
import type {
  DatabaseAdapter,
  DatabaseCatalogEntry,
} from "./database";
import { buildContext } from "./test-helpers";
import {
  captureProcessIdentity,
  processMatches,
  writeManifest,
  type CleanupRecord,
  type RunManifest,
} from "./runtime";

export const persistedProof: DeliveryProof = {
  artifactPersisted: true,
  changesPresent: false,
  commitPersisted: false,
  bundlePersisted: false,
};

const sha256 = (value: string) =>
  createHash("sha256").update(value).digest("hex");

const fixtureContexts = new Map<string, Record<string, unknown>>();

/**
 * Gives a manifest the verified Run context the Runner checks before syncing
 * delivery (ADR 0011): a local copy outside the worktree, the expected facts
 * and the matching Orchestrator envelope served by the fake clients.
 */
export function attachRunContext(manifest: RunManifest): RunManifest {
  const built = buildContext(
    manifest.runId,
    manifest.projectId,
    manifest.baseCommit,
  );
  manifest.context = writeContextCopy(manifest.runRoot, built.content, {
    version: 1,
    checksum: built.checksum,
  });
  manifest.contextFacts = {
    baseRef: "refs/remotes/origin/dev",
    task: "explore",
    ticketRef: "TICKET-1",
    prompt: "read",
  };
  fixtureContexts.set(manifest.runId, {
    runId: manifest.runId,
    available: true,
    version: 1,
    checksum: built.checksum,
    content: built.content,
    context: built.context,
  });
  return manifest;
}

/** Orchestrator context envelope for `GET /api/runs/:id/context?...`. */
export function fixtureContextEnvelope(
  url: string,
): Record<string, unknown> | null {
  const match = url.match(/^\/api\/runs\/([^/?]+)\/context\?/);
  if (!match) return null;
  return (
    fixtureContexts.get(match[1]!) ?? {
      runId: match[1],
      available: false,
      reason: "missing",
    }
  );
}

export function tempRoot(prefix: string): string {
  return realpathSync(mkdtempSync(path.join(tmpdir(), prefix)));
}

export function createGitRepo(
  repo: string,
  files: Record<string, string> = { tracked: "base" },
): void {
  mkdirSync(repo, { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: repo, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "IntraCode");
  git("config", "user.email", "test@example.invalid");
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(path.join(repo, name), content);
  }
  git("add", ".");
  git("commit", "-qm", "fixture");
}

export function writePersistedEvidence(runRoot: string): RunManifest["artifacts"] {
  const evidence = path.join(runRoot, "evidence");
  mkdirSync(evidence, { recursive: true });
  const files = {
    report: "deliverable.md",
    "run-summary": "run-summary.json",
  } as const;
  const artifacts: RunManifest["artifacts"] = [];
  for (const [kind, name] of Object.entries(files)) {
    const file = path.join(evidence, name);
    const content = kind === "report" ? "# fixture\n" : "{}\n";
    writeFileSync(file, content, { mode: 0o600 });
    artifacts.push({ kind, path: file, checksum: sha256(content) });
  }
  return artifacts;
}

export function baseManifest(
  runtimeRoot: string,
  runId: string,
  overrides: Partial<RunManifest> = {},
): RunManifest {
  const runRoot = path.join(runtimeRoot, "runs", runId);
  return {
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId,
    projectId: "fixture",
    repoPath: "/repo",
    runRoot,
    worktreePath: path.join(runRoot, "worktree"),
    phase: "cleanup-deferred",
    baseCommit: null,
    process: null,
    artifacts: [],
    deliveryProof: null,
    createdAt: new Date().toISOString(),
    updatedAt: "",
    ...overrides,
  };
}

export function persistedManifest(
  runtimeRoot: string,
  runId: string,
  resources: ResourceEntry[],
  overrides: Partial<RunManifest> = {},
): RunManifest {
  const runRoot = path.join(runtimeRoot, "runs", runId);
  mkdirSync(runRoot, { recursive: true });
  const artifacts = overrides.artifacts ?? writePersistedEvidence(runRoot);
  return writeManifest(
    baseManifest(runtimeRoot, runId, {
      phase: "cleanup-deferred",
      synced: true,
      deliveryProof: persistedProof,
      resources,
      artifacts,
      ...overrides,
    }),
  );
}

export function pathEntry(
  kind: ResourceKind,
  runId: string,
  runRoot: string,
  relativePath: string,
  createdAt: string = new Date().toISOString(),
): ResourceEntry {
  return {
    kind,
    path: path.join(runRoot, relativePath),
    proof: { type: "run-path", runId, relativePath },
    createdAt,
  };
}

export function databaseEntry(
  runId: string,
  database: string,
  provenance: "postgres-marker" | "run-binding",
  marker: string,
): ResourceEntry {
  return {
    kind: "database",
    name: database,
    proof: {
      type: "database",
      runId,
      database,
      provenance,
      marker,
    },
    createdAt: new Date().toISOString(),
  };
}

export function processPathEntry(
  kind: "browser" | "local-service",
  runId: string,
  runRoot: string,
  relativePath: string,
  identity: ProcessIdentity,
): ResourceEntry {
  return {
    kind,
    path: path.join(runRoot, relativePath),
    name: kind,
    proof: {
      type: "process-and-path",
      runId,
      identity,
      relativePath,
    },
    createdAt: new Date().toISOString(),
  };
}

interface FakeDatabase {
  marker?: string | null;
  owner?: string;
  activeConnections?: number;
}

export function fakeDatabaseAdapter(
  initial: Record<string, FakeDatabase> = {},
  options: { catalogFailure?: string } = {},
) {
  const databases = new Map<string, FakeDatabase>(
    Object.entries(initial).map(([name, state]) => [name, { ...state }]),
  );
  const removeCalls: string[] = [];
  const provisionCalls: Array<{ database: string; runId: string }> = [];
  let unavailable = false;
  let catalogFailure = options.catalogFailure;
  const entry = (
    name: string,
    state: FakeDatabase,
  ): DatabaseCatalogEntry => ({
    name,
    owner: state.owner ?? "factory",
    marker: state.marker ?? null,
    activeConnections: state.activeConnections ?? 0,
  });
  const adapter: DatabaseAdapter = {
    catalog() {
      if (catalogFailure)
        return { ok: false, reason: catalogFailure };
      if (unavailable)
        return { ok: false, reason: "database catalog unavailable" };
      return {
        ok: true,
        databases: [...databases.entries()].map(([name, state]) =>
          entry(name, state),
        ),
      };
    },
    inspect(name: string) {
      if (unavailable)
        return { ok: false, reason: "database inspection unavailable" };
      const state = databases.get(name);
      if (!state)
        return {
          ok: true,
          exists: false,
          activeConnections: 0,
          owner: "",
          marker: null,
        };
      return {
        ok: true,
        exists: true,
        owner: state.owner ?? "factory",
        marker: state.marker ?? null,
        activeConnections: state.activeConnections ?? 0,
      };
    },
    provision(request) {
      provisionCalls.push({
        database: request.database,
        runId: request.runId,
      });
      if (unavailable)
        return { ok: false, reason: "database provisioning unavailable" };
      if (databases.has(request.database))
        return { ok: false, reason: "database already exists" };
      const provenance = request.provenance ?? "postgres-marker";
      const marker =
        provenance === "run-binding"
          ? `sf_run_${request.runId.replaceAll("-", "")}`
          : `run:${request.runId}`;
      databases.set(request.database, {
        marker: provenance === "postgres-marker" ? marker : null,
        owner:
          provenance === "run-binding"
            ? marker
            : "factory",
        activeConnections: 0,
      });
      return {
        ok: true,
        database: request.database,
        marker,
        provenance,
      };
    },
    remove(name: string) {
      removeCalls.push(name);
      if (unavailable)
        return { ok: false, reason: "database removal unavailable" };
      if (!databases.has(name)) return { ok: true, removed: false };
      databases.delete(name);
      return { ok: true, removed: true };
    },
  };
  return {
    adapter,
    databases,
    removeCalls,
    provisionCalls,
    setUnavailable(value: boolean) {
      unavailable = value;
    },
    setCatalogFailure(reason: string | undefined) {
      catalogFailure = reason;
    },
  };
}

export function fakeRunnerClient(
  baseCommit: string,
  options: {
    status?: string;
    runnerId?: string;
    throwAfterEventOnce?: Error;
    dedupeEventsByIdempotencyKey?: boolean;
  } = {},
) {
  let pendingEventThrow: Error | undefined = options.throwAfterEventOnce;
  const state = { status: options.status ?? "running" };
  const artifacts = new Map<string, unknown>();
  const events: Array<{
    url: string;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  const eventKeys = new Set<string>();
  let statusPosts = 0;
  let postedOutcome: Record<string, unknown> | null = null;
  const client: RunnerClient = {
    async get<T>(url: string): Promise<T> {
      if (url.includes("/context?")) {
        const runId = url.split("/api/runs/")[1]?.split("/")[0] ?? "";
        const built = buildContext(runId, "test", baseCommit);
        return {
          runId,
          available: true,
          version: 1,
          checksum: built.checksum,
          content: built.content,
          context: built.context,
        } as T;
      }
      if (url.includes("/artifacts/")) {
        return artifacts.get(url.split("/").at(-1)!) as T;
      }
      const context = fixtureContextEnvelope(url);
      if (context) return context as T;
      return {
        run: {
          assignedRunner: options.runnerId ?? "test",
          status: state.status,
          result: { baseCommit },
        },
      } as T;
    },
    async post<T>(url: string, body: Record<string, unknown>): Promise<T> {
      if (url.endsWith("/artifacts")) {
        artifacts.set(body.kind as string, body);
        return undefined as T;
      }
      if (url.endsWith("/events")) {
        const key =
          typeof body.idempotencyKey === "string"
            ? body.idempotencyKey
            : undefined;
        if (key && eventKeys.has(key)) {
          if (pendingEventThrow) {
            const error = pendingEventThrow;
            pendingEventThrow = undefined;
            throw error;
          }
          return undefined as T;
        }
        if (key) eventKeys.add(key);
        events.push({
          url,
          type: body.type as string,
          data: (body.data ?? {}) as Record<string, unknown>,
          ...(key ? { idempotencyKey: key } : {}),
        });
        if (pendingEventThrow) {
          const error = pendingEventThrow;
          pendingEventThrow = undefined;
          throw error;
        }
        return undefined as T;
      }
      if (url.endsWith("/status")) {
        state.status = body.status as string;
        statusPosts += 1;
        postedOutcome = body;
      }
      return undefined as T;
    },
  };
  return {
    client,
    state,
    events,
    get statusPosts() {
      return statusPosts;
    },
    get postedOutcome() {
      return postedOutcome;
    },
  };
}

export async function waitFor<T>(
  check: () => Promise<T | null>,
  timeoutMs = 10_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await check();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("timeout waiting for fixture state");
}

export async function waitForIdentity(pid: number): Promise<ProcessIdentity> {
  return waitFor(async () => {
    const identity = captureProcessIdentity(pid);
    if (identity.startedAt && identity.command && processMatches(identity))
      return identity;
    return null;
  });
}

/** The worktree of a Run, for tests that start after the Runner created it. */
export function worktreeFixture(
  repo: string,
  ref: string,
  worktree: string,
): { baseCommit: string } {
  mkdirSync(path.dirname(worktree), { recursive: true });
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();
  git("-C", repo, "worktree", "add", "--detach", worktree, ref);
  return { baseCommit: git("-C", worktree, "rev-parse", "HEAD") };
}
