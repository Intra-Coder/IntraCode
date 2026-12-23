import assert from "node:assert/strict";
import { join } from "node:path";
import type { RunnerOffer } from "@software-factory/core";
import {
  type CapacityRow,
  claim,
  claimOffer,
  type ClaimOfferView,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  heartbeatSnapshot,
  models,
  rawProgress,
  refreshRunner,
  root,
  setStatus,
  status,
  url,
} from "./pilot-harness";

export async function verifyCapacityLeases() {
  const singleRunA = await create("offer-single-a", "explore", 1, {
    projectId: "fixture-offer-single-a",
  });
  const singleRunB = await create("offer-single-b", "explore", 1, {
    projectId: "fixture-offer-single-b",
  });
  await refreshRunner("offer-single");
  const singleClaims = await Promise.all([
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-single",
    }),
    client.post<ClaimOfferView | null>("/api/runs/claim", {
      runnerId: "offer-single",
    }),
  ]);
  const singleOffers = singleClaims.filter(
    (result): result is ClaimOfferView => result !== null,
  );
  assert.equal(singleOffers.length, 2);
  assert.equal(new Set(singleOffers.map((entry) => entry.offer.id)).size, 1);
  assert.equal(singleOffers[0]?.run.id, singleRunA.id);
  assert.equal((await detail(singleRunB.id)).run.status, "queued");
  assert.equal(
    (
      await client.get<RunnerOffer[]>(
        `/api/offers?state=offered&runnerId=offer-single`,
      )
    ).length,
    1,
  );
  assert.equal(
    (
      await client.get<Array<{ state: string }>>(
        `/api/capacity-reservations?state=pending&runnerId=offer-single`,
      )
    ).length,
    1,
  );
  await setStatus(singleRunA.id, "offer-single", "cancelled");
  await status(singleRunA.id, "cancelled");
  assert.equal((await detail(singleRunB.id)).run.status, "queued");
  const leftoverSingle = await claim("offer-single");
  if (leftoverSingle?.id === singleRunB.id) {
    await setStatus(singleRunB.id, "offer-single", "cancelled");
    await status(singleRunB.id, "cancelled");
  }

  // Capacity reservation TTL, progress renewal, reconciliation and pending
  // reservations visible in heartbeat, API and CLI.
  const capacityRows = (runId: string, state = "all") =>
    client.get<CapacityRow[]>(
      `/api/capacity-reservations?state=${state}&runId=${runId}`,
    );
  const registerCapacityRunner = async (
    id: string,
    host: string,
    profile: string,
    margins: Record<string, number> = {},
  ) => {
    const workspaceRoot = join(root, `runtime-${id}`);
    await client.post("/api/runners", {
      id,
      name: `Capacity ${id}`,
      kind: "temporary",
      profile,
      host,
      workspaceRoot,
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins,
    });
    await client.post("/api/runners/heartbeat", {
      ...heartbeatSnapshot(id, host),
      name: `Capacity ${id}`,
      kind: "temporary",
      workspaceRoot,
      reconciled: true,
      measuredAt: new Date().toISOString(),
    });
    return workspaceRoot;
  };
  const invalidCapacityTtl = await fetch(`${url}/api/projects`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "invalid-capacity-ttl",
      name: "invalid-capacity-ttl",
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: models.map((model) => model + "#low"),
        capacityReservationTtlMs: 10,
      },
    }),
  });
  assert.equal(invalidCapacityTtl.status, 400);
  assert(
    (await invalidCapacityTtl.text()).includes("capacityReservationTtlMs"),
  );

  await client.post("/api/projects", {
    id: "fixture-capacity",
    name: "fixture-capacity",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["capacity-profile"],
      maxConcurrentRuns: 1,
      capacityReservationTtlMs: 30_000,
    },
  });
  await registerCapacityRunner(
    "capacity-http-runner",
    "capacity-host",
    "capacity-profile",
    { maxConcurrentRuns: 1 },
  );
  const capacityActiveRun = await create("capacity-ttl-active", "explore", 1, {
    projectId: "fixture-capacity",
    prompt: "capacity-secret-prompt-value",
  });
  const capacityOffered = await claimOffer("capacity-http-runner");
  assert.equal(capacityOffered?.run.id, capacityActiveRun.id);
  const pendingCapacityBefore = await capacityRows(
    capacityActiveRun.id,
    "pending",
  );
  assert.equal(pendingCapacityBefore.length, 1);
  const pendingCapacityRow = pendingCapacityBefore[0]!;
  assert.equal(pendingCapacityRow.state, "pending");
  assert.equal(pendingCapacityRow.ttlMs, 30_000);
  assert.equal(pendingCapacityRow.version, 1);
  const pendingTtl =
    Date.parse(pendingCapacityRow.expiresAt) -
    Date.parse(pendingCapacityRow.acquiredAt);
  assert(pendingTtl >= 29_000 && pendingTtl <= 31_000);
  const heartbeatWithPending = await client.post<{
    ok: boolean;
    capacityReservations?: CapacityRow[];
    pendingCapacityReservations?: number;
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("capacity-http-runner", "capacity-host"),
    name: "Capacity capacity-http-runner",
    kind: "temporary",
    workspaceRoot: join(root, "runtime-capacity-http-runner"),
  });
  assert.equal(heartbeatWithPending.ok, true);
  assert.equal(heartbeatWithPending.pendingCapacityReservations, 1);
  assert(
    heartbeatWithPending.capacityReservations?.some(
      (row) => row.id === pendingCapacityRow.id && row.state === "pending",
    ),
  );
  const runnersWithPending = await client.get<
    Array<{
      id: string;
      pendingCapacityReservations?: number;
      capacityReservations?: CapacityRow[];
    }>
  >("/api/runners");
  const capacityRunnerView = runnersWithPending.find(
    (runner) => runner.id === "capacity-http-runner",
  );
  assert.equal(capacityRunnerView?.pendingCapacityReservations, 1);
  assert(
    capacityRunnerView?.capacityReservations?.some(
      (row) => row.id === pendingCapacityRow.id,
    ),
  );
  const statusWithPending = await client.get<{
    runners: Array<{
      id: string;
      pendingCapacityReservations?: number;
      capacityReservations?: CapacityRow[];
    }>;
  }>("/api/status");
  assert.equal(
    statusWithPending.runners.find(
      (runner) => runner.id === "capacity-http-runner",
    )?.pendingCapacityReservations,
    1,
  );

  await refreshRunner("capacity-http-runner");
  const confirmSentAt = Date.now();
  const capacityConfirmed = await confirmOffer(
    "capacity-http-runner",
    capacityOffered.offer.id,
  );
  const confirmedAt = Date.now();
  assert.equal(capacityConfirmed.run.status, "running");
  assert.equal(capacityConfirmed.capacityReservation?.state, "active");
  const capacityActiveToken = capacityConfirmed.run.fencingToken;
  const activeCapacityAfterConfirm = (
    await capacityRows(capacityActiveRun.id, "active")
  )[0]!;
  assert.equal(activeCapacityAfterConfirm.state, "active");
  assert.equal(activeCapacityAfterConfirm.version, 1);
  assert.equal(activeCapacityAfterConfirm.ttlMs, 30_000);
  // The full time counts from the confirmation, however late it comes.
  const renewedAt = Date.parse(activeCapacityAfterConfirm.expiresAt) - 30_000;
  assert(renewedAt >= confirmSentAt - 1 && renewedAt <= confirmedAt);

  const capacityCliJson = JSON.parse(
    cli(
      "capacity-reservations",
      "--state",
      "active",
      "--run",
      capacityActiveRun.id,
      "--json",
    ),
  ) as CapacityRow[];
  assert.equal(capacityCliJson.length, 1);
  assert.equal(capacityCliJson[0]?.id, activeCapacityAfterConfirm.id);
  assert.equal(capacityCliJson[0]?.version, 1);
  const capacityCliText = cli(
    "capacity-reservations",
    "--state",
    "active",
    "--run",
    capacityActiveRun.id,
  );
  assert(capacityCliText.includes(activeCapacityAfterConfirm.id));
  assert(capacityCliText.includes("active"));
  const capacityRunnersCli = cli("runners");
  assert(capacityRunnersCli.includes("Reservas de capacidade: 1"));
  assert(capacityRunnersCli.includes(capacityActiveRun.id));
  const capacityStatusCli = cli("status");
  assert(capacityStatusCli.includes("Reservas de capacidade: 1"));
  const capacityStatusCliJson = JSON.parse(cli("status", "--json")) as {
    runners: Array<{
      id: string;
      pendingCapacityReservations?: number;
      capacityReservations?: CapacityRow[];
    }>;
  };
  const capacityRunnerCliJson = capacityStatusCliJson.runners.find(
    (runner) => runner.id === "capacity-http-runner",
  );
  assert.equal(capacityRunnerCliJson?.pendingCapacityReservations, 1);
  assert(
    capacityRunnerCliJson?.capacityReservations?.some(
      (row) => row.id === activeCapacityAfterConfirm.id,
    ),
  );
  const capacityShowCli = cli("run", "show", capacityActiveRun.id);
  assert(capacityShowCli.includes("Reservas de capacidade"));
  assert(capacityShowCli.includes(activeCapacityAfterConfirm.id));

  // Bare heartbeat of an active process must not renew the capacity reservation.
  const capacityBareHeartbeat = await client.post<{
    capacityReservations?: CapacityRow[];
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("capacity-http-runner", "capacity-host"),
    name: "Capacity capacity-http-runner",
    kind: "temporary",
    workspaceRoot: join(root, "runtime-capacity-http-runner"),
    activeRuns: 1,
  });
  assert(
    capacityBareHeartbeat.capacityReservations?.some(
      (row) =>
        row.id === activeCapacityAfterConfirm.id &&
        row.version === 1 &&
        row.expiresAt === activeCapacityAfterConfirm.expiresAt,
    ),
  );

  // Confirmed progress renews the capacity reservation with a fresh version
  // and expiry, from progress endpoints, heartbeats and execution events.
  await Bun.sleep(60);
  const capacityProgress = await rawProgress(
    capacityActiveRun.id,
    "capacity-http-runner",
    { kind: "harness-output", seq: 1 },
  );
  assert.equal(capacityProgress.status, 200);
  const capacityProgressBody = (await capacityProgress.json()) as {
    capacityReservation?: CapacityRow | null;
    version?: number | null;
    expiresAt?: string | null;
  };
  assert.equal(capacityProgressBody.capacityReservation?.version, 2);
  assert.equal(capacityProgressBody.version, 2);
  assert(
    Date.parse(capacityProgressBody.capacityReservation!.expiresAt) >
      Date.parse(activeCapacityAfterConfirm.expiresAt),
  );
  const capacityHeartbeatProgress = await client.post<{
    capacityReservations?: CapacityRow[];
    progress?: {
      status: string;
      capacityReservation?: CapacityRow | null;
      version?: number | null;
    };
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("capacity-http-runner", "capacity-host"),
    name: "Capacity capacity-http-runner",
    kind: "temporary",
    workspaceRoot: join(root, "runtime-capacity-http-runner"),
    activeRuns: 1,
    progress: {
      runId: capacityActiveRun.id,
      kind: "harness-step",
      seq: 2,
      fencingToken: capacityActiveToken,
    },
  });
  assert.equal(capacityHeartbeatProgress.progress?.status, "renewed");
  assert.equal(capacityHeartbeatProgress.progress?.version, 3);
  assert.equal(
    capacityHeartbeatProgress.progress?.capacityReservation?.version,
    3,
  );
  assert(
    capacityHeartbeatProgress.capacityReservations?.some(
      (row) => row.id === activeCapacityAfterConfirm.id && row.version === 3,
    ),
  );
  const capacityExecutionEvent = await fetch(
    `${url}/api/runs/${capacityActiveRun.id}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "model.failed",
        runnerId: "capacity-http-runner",
        fencingToken: capacityActiveToken,
        data: { model: "fixture/model#low", reason: "timeout" },
      }),
    },
  );
  assert.equal(capacityExecutionEvent.status, 201);
  const capacityExecutionBody = (await capacityExecutionEvent.json()) as {
    progressSeq?: number | null;
  };
  assert.equal(capacityExecutionBody.progressSeq, 3);
  const capacityAfterProgress = (
    await capacityRows(capacityActiveRun.id, "active")
  )[0]!;
  assert.equal(capacityAfterProgress.version, 4);
  assert(
    Date.parse(capacityAfterProgress.expiresAt) >
      Date.parse(capacityProgressBody.capacityReservation!.expiresAt),
  );
  const capacityReplay = await rawProgress(
    capacityActiveRun.id,
    "capacity-http-runner",
    { kind: "harness-output", seq: 3 },
  );
  assert.equal(capacityReplay.status, 409);
  assert.equal(
    (await capacityRows(capacityActiveRun.id, "active"))[0]?.version,
    4,
  );
  const capacityRenewedEvents = (
    await detail(capacityActiveRun.id)
  ).events.filter((event) => event.type === "capacity.renewed");
  assert(capacityRenewedEvents.length >= 3);
  assert(
    capacityRenewedEvents.some(
      (event) => event.data.reason === "harness-output",
    ),
  );
  assert(
    capacityRenewedEvents.some((event) => event.data.reason === "harness-step"),
  );
  assert(
    capacityRenewedEvents.some((event) => event.data.reason === "run-event"),
  );
  for (const event of capacityRenewedEvents) {
    assert.equal(event.data.runId, capacityActiveRun.id);
    assert.equal(event.data.runnerId, "capacity-http-runner");
    assert.equal(typeof event.data.version, "number");
    assert(event.data.expiresAt);
  }
  assert(
    !JSON.stringify((await detail(capacityActiveRun.id)).events).includes(
      "capacity-secret-prompt-value",
    ),
  );
  await setStatus(capacityActiveRun.id, "capacity-http-runner", "cancelled");
  await status(capacityActiveRun.id, "cancelled");
  const capacityReleasedRow = (await capacityRows(capacityActiveRun.id))[0]!;
  assert.equal(capacityReleasedRow.state, "released");
  assert(capacityReleasedRow.releasedAt);
  const capacityReleasedEvent = (
    await detail(capacityActiveRun.id)
  ).events.find((event) => event.type === "capacity.released");
  assert(capacityReleasedEvent);
  assert.equal(typeof capacityReleasedEvent.data.version, "number");
  assert(capacityReleasedEvent.data.expiresAt);
  // Historical released/expired reservations are not reported as outstanding
  // by heartbeat, API or CLI.
  const failureHeartbeat = (overrides: Record<string, unknown> = {}) => ({
    id: "failure-runner",
    name: "Failure Runner",
    kind: "temporary",
    host: "failure-host",
    workspaceRoot: "/tmp/controlled-failure-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    ...overrides,
  });
  const heartbeatAfterCapacityRelease = await client.post<{
    capacityReservations?: CapacityRow[];
    pendingCapacityReservations?: number;
  }>("/api/runners/heartbeat", {
    ...heartbeatSnapshot("capacity-http-runner", "capacity-host"),
    name: "Capacity capacity-http-runner",
    kind: "temporary",
    workspaceRoot: join(root, "runtime-capacity-http-runner"),
  });
  assert.equal(heartbeatAfterCapacityRelease.pendingCapacityReservations, 0);
  assert.equal(
    (heartbeatAfterCapacityRelease.capacityReservations ?? []).length,
    0,
  );

  // Expired reservation loses authority over status, artifacts, permit,
  // progress and execution, preserving work and freeing capacity for a new Run.
  await client.post("/api/projects", {
    id: "fixture-capacity-ttl",
    name: "fixture-capacity-ttl",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["capacity-ttl-profile"],
      maxConcurrentRuns: 1,
      capacityReservationTtlMs: 1500,
    },
  });
  await registerCapacityRunner(
    "capacity-ttl-runner",
    "capacity-ttl-host",
    "capacity-ttl-profile",
    { maxConcurrentRuns: 1 },
  );

  return { capacityRows, failureHeartbeat };
}

export type CapacityLeasesFacts = Awaited<
  ReturnType<typeof verifyCapacityLeases>
>;
