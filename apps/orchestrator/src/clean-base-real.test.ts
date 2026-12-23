import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  DEFAULT_CAPACITY_POLICY,
  classifyTicket,
} from "@software-factory/core";
import { FactoryStore, type RunRecord } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SOCKET_HOST = "/tmp";
const psqlArgs = ["-h", SOCKET_HOST, "-d", "postgres", "-X", "-q", "-At", "-c"];
let postgresAvailable = true;
try {
  execFileSync("psql", [...psqlArgs, "SELECT 1"], { stdio: "ignore" });
} catch {
  postgresAvailable = false;
}

const databaseName = `sf_clean_base_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const baseRef = "refs/remotes/origin/dev";
const commit = "a".repeat(40);
const attestation = {
  baseRef,
  baseCommit: commit,
  tree: "c".repeat(40),
  clean: true,
};
let store: FactoryStore;
let observed: string | null = commit;
let handler: ReturnType<typeof createOrchestratorFetch>;

async function post(pathname: string, body: unknown) {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: response.status, body: (await response.json()) as any };
}

/** Creates a Run and brings it to `running` through the public claim path. */
async function startWrite(ticketRef: string) {
  const run = await store.createRun({
    projectId: "clean",
    task: "implement",
    ticketRef,
    prompt: "fixture",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    classification: classifyTicket({ title: ticketRef, body: "Ajuste" }),
  });
  return { run, claim: await claim(run) };
}

async function claim(run: RunRecord) {
  const claimed = await post("/api/runs/claim", { runnerId: "writer" });
  if (!claimed.body) return null;
  expect(claimed.body.run.id).toBe(run.id);
  const confirmed = await post(`/api/offers/${claimed.body.offer.id}/confirm`, {
    runnerId: "writer",
    fencingToken: claimed.body.run.fencingToken,
  });
  expect(confirmed.status).toBe(200);
  return {
    runnerId: "writer",
    fencingToken: confirmed.body.run.fencingToken as number,
  };
}

const permit = (id: string, identity: object) =>
  post(`/api/runs/${id}/permit`, {
    ...identity,
    available: ["alpha/model"],
    attempted: [],
  });

beforeAll(async () => {
  if (!postgresAvailable) return;
  execFileSync("createdb", ["-h", SOCKET_HOST, databaseName]);
  store = new FactoryStore(`postgres:///${databaseName}?host=${SOCKET_HOST}`);
  await store.init();
  await store.upsertProject({
    id: "clean",
    name: "Clean",
    repoPath: "/tmp/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["alpha/model#low"],
      maxConcurrentRuns: 4,
      maxAttempts: 2,
    },
  });
  const identity = {
    id: "writer",
    name: "writer",
    kind: "dedicated" as const,
    host: "writer-host",
    workspaceRoot: "/srv/writer",
  };
  await store.registerRunner({
    ...identity,
    profile: "writer",
    capabilities: { tasks: ["implement"] },
    measurementLimits: [],
    margins: { ...DEFAULT_CAPACITY_POLICY },
  });
  await store.heartbeatRunner({
    ...identity,
    totalDiskMb: 100_000,
    freeDiskMb: 80_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 24_000,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0.1,
    load5: 0.1,
    load15: 0.1,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    reconciled: true,
  });
  handler = createOrchestratorFetch(
    store,
    {},
    {
      observeBase: async () =>
        observed === null ? null : { ref: baseRef, commit: observed },
    },
  );
});

afterAll(async () => {
  if (!postgresAvailable) return;
  await store?.close().catch(() => undefined);
  execFileSync("dropdb", [
    "-h",
    SOCKET_HOST,
    "--if-exists",
    "--force",
    databaseName,
  ]);
});

async function finish(id: string, identity: object, result: object = {}) {
  const done = await post(`/api/runs/${id}/status`, {
    ...identity,
    status: "blocked",
    error: "fixture",
    result,
  });
  expect(done.status).toBe(200);
}

describe("clean base admission through the public API", () => {
  test("a new implement is admitted once its base is proven", async () => {
    if (!postgresAvailable) return;
    observed = commit;
    const { run, claim } = await startWrite("CLEAN-1");
    const confirmed = await post(`/api/runs/${run.id}/permit`, {
      ...claim,
      confirm: true,
    });
    expect(confirmed.body.cleanBaseRequired).toBeTrue();

    const other = "b".repeat(40);
    for (const [change, reason] of [
      [{ baseCommit: other }, "base-mismatch"],
      [{ clean: false }, "dirty"],
      [{ tree: "x" }, "corrupt"],
    ] as const) {
      const refused = await post(`/api/runs/${run.id}/clean-base`, {
        ...claim,
        attestation: { ...attestation, ...change },
      });
      expect(refused.status).toBe(422);
      expect(refused.body.reason).toBe(reason);
    }
    // Neither an intruder nor another token may attest.
    for (const identity of [
      { ...claim, runnerId: "intruder" },
      { ...claim, fencingToken: claim!.fencingToken + 1 },
    ])
      expect(
        (await post(`/api/runs/${run.id}/clean-base`, { ...identity, attestation }))
          .status,
      ).toBe(409);

    const proven = await post(`/api/runs/${run.id}/clean-base`, {
      ...claim,
      attestation,
    });
    expect(proven.body.proof).toMatchObject({
      baseCommit: commit,
      observedBy: "orchestrator",
    });
    // The holder cannot replace the proof through a status report.
    await post(`/api/runs/${run.id}/status`, {
      ...claim,
      status: "running",
      result: { baseCommit: commit, baseRef, cleanBase: { forged: true } },
    });
    expect((await store.getRun(run.id))?.result).toMatchObject({
      baseCommit: commit,
      cleanBase: { checksum: proven.body.proof.checksum },
    });
    expect((await permit(run.id, claim!)).body?.candidate).toBeDefined();
    await finish(run.id, claim!);
  });

  test("a model is never granted before the proof", async () => {
    if (!postgresAvailable) return;
    const { run, claim } = await startWrite("CLEAN-2");
    expect((await permit(run.id, claim!)).body).toBeNull();
    const events = await store.getEvents(run.id);
    expect(events.map((event) => event.type)).toContain("write.refused");
    await finish(run.id, claim!);

    // Nothing ran, so its retry may start clean again.
    const retry = await store.requeueBlockedRun(run.id);
    const second = await claimRun(retry!.id);
    observed = null;
    const proven = await post(`/api/runs/${retry!.id}/clean-base`, {
      ...second,
      attestation,
    });
    expect(proven.body.proof.observedBy).toBe("runner");
    expect((await permit(retry!.id, second!)).body?.candidate).toBeDefined();
    await finish(retry!.id, second!);

    // This one was granted a model and left no restoration behind.
    const third = await store.requeueBlockedRun(retry!.id);
    expect(await claimRun(third!.id)).toBeNull();
    const blocked = await store.getRun(third!.id);
    expect(blocked?.status).toBe("blocked");
    expect(blocked?.error).toContain("code restoration proof missing");
  });
});

async function claimRun(id: string) {
  const run = await store.getRun(id);
  return claim(run!);
}
