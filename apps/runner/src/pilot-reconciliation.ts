import assert from "node:assert/strict";
import { join } from "node:path";
import type { CapacityLeasesFacts } from "./pilot-capacity-leases";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  create,
  detail,
  ensureHealthyRunner,
  eventCountFor,
  models,
  postStatus,
  rawArtifact,
  rawArtifactWithContent,
  rawEvent,
  rawPermit,
  rawProgress,
  rawStatus,
  refreshRunner,
  root,
  type RunnerRow,
  type RunView,
  setStatus,
  status,
  wait,
} from "./pilot-harness";

export async function verifyManifestReconciliation(
  input: Pick<CapacityLeasesFacts, "capacityRows">,
) {
  const { capacityRows } = input;
  const prepareFencedTakeover = async (ticket: string) => {
    const run = await create(ticket, "explore", 1, {
      projectId: "fixture-fencing",
    });
    const oldOffer = await claimOffer("fencing-a");
    assert(oldOffer);
    assert.equal(oldOffer.run.id, run.id);
    const oldToken = oldOffer.offer.fencingToken;
    await Bun.sleep(7400);
    await refreshRunner("fencing-a");
    await Bun.sleep(700);
    await status(run.id, "queued");
    const newOffer = await claimOffer("fencing-b");
    assert(newOffer);
    assert.equal(newOffer.run.id, run.id);
    const newToken = newOffer.offer.fencingToken;
    assert(newToken > oldToken);
    const confirmed = await confirmOffer("fencing-b", newOffer.offer.id);
    assert.equal(confirmed.run.status, "running");
    return { run, oldToken, newToken, offer: newOffer.offer };
  };

  // Concurrency between the old and new holders: only the current token wins.
  const fencingRaceStatus = await prepareFencedTakeover("fencing-race-status");
  const [raceOldStatus, raceNewStatus] = await Promise.all([
    rawStatus(
      fencingRaceStatus.run.id,
      "fencing-a",
      "blocked",
      fencingRaceStatus.oldToken,
    ),
    rawStatus(
      fencingRaceStatus.run.id,
      "fencing-b",
      "cancelled",
      fencingRaceStatus.newToken,
    ),
  ]);
  assert.equal(raceOldStatus.status, 409);
  assert.equal(raceNewStatus.status, 200);
  assert.equal(
    (await detail(fencingRaceStatus.run.id)).run.status,
    "cancelled",
  );

  const fencingRaceArtifact = await prepareFencedTakeover(
    "fencing-race-artifact",
  );
  const raceOldArtifactSecret = "race-old-artifact-secret";
  const [raceOldArtifact, raceNewArtifact] = await Promise.all([
    rawArtifactWithContent({
      runId: fencingRaceArtifact.run.id,
      runnerId: "fencing-a",
      fencingToken: fencingRaceArtifact.oldToken,
      kind: "report",
      content: raceOldArtifactSecret,
    }),
    rawArtifact(
      fencingRaceArtifact.run.id,
      "fencing-b",
      "report",
      fencingRaceArtifact.newToken,
    ),
  ]);
  assert.equal(raceOldArtifact.status, 409);
  assert.equal(raceNewArtifact.status, 201);
  const fencingRaceArtifactDetail = await detail(fencingRaceArtifact.run.id);
  const fencingRaceRunnerArtifacts = fencingRaceArtifactDetail.artifacts.filter(
    (artifact) => artifact.kind !== "run-context",
  );
  assert.equal(fencingRaceRunnerArtifacts.length, 1);
  assert.equal(fencingRaceRunnerArtifacts[0]?.kind, "report");
  assert(
    !JSON.stringify(fencingRaceArtifactDetail.events).includes(
      raceOldArtifactSecret,
    ),
  );
  await setStatus(fencingRaceArtifact.run.id, "fencing-b", "cancelled");
  await status(fencingRaceArtifact.run.id, "cancelled");

  const fencingRaceEvent = await prepareFencedTakeover("fencing-race-event");
  const [raceOldEvent, raceNewEvent] = await Promise.all([
    rawEvent(
      fencingRaceEvent.run.id,
      "fencing-a",
      fencingRaceEvent.oldToken,
      "model.failed",
      { model: "old/model#low", reason: "stale" },
    ),
    rawEvent(
      fencingRaceEvent.run.id,
      "fencing-b",
      fencingRaceEvent.newToken,
      "run.reconciled",
      { marker: "new" },
    ),
  ]);
  assert.equal(raceOldEvent.status, 409);
  assert.equal(raceNewEvent.status, 201);
  const fencingRaceEventDetail = await detail(fencingRaceEvent.run.id);
  assert.equal(
    fencingRaceEventDetail.events.filter(
      (event) => event.type === "run.reconciled",
    ).length,
    1,
  );
  assert.equal(
    fencingRaceEventDetail.events.filter(
      (event) => event.type === "model.failed",
    ).length,
    0,
  );
  await setStatus(fencingRaceEvent.run.id, "fencing-b", "cancelled");
  await status(fencingRaceEvent.run.id, "cancelled");

  const fencingRacePermit = await prepareFencedTakeover("fencing-race-permit");
  const [raceOldPermit, raceNewPermit] = await Promise.all([
    rawPermit(
      fencingRacePermit.run.id,
      "fencing-a",
      fencingRacePermit.oldToken,
      {
        available: models,
        attempted: [],
      },
    ),
    rawPermit(
      fencingRacePermit.run.id,
      "fencing-b",
      fencingRacePermit.newToken,
      {
        available: models,
        attempted: [],
      },
    ),
  ]);
  assert.equal(raceOldPermit.status, 409);
  assert.equal(raceNewPermit.status, 200);
  const fencingRacePermitDetail = await detail(fencingRacePermit.run.id);
  assert.equal(
    fencingRacePermitDetail.events.filter(
      (event) => event.type === "model.attempt",
    ).length,
    1,
  );
  await setStatus(fencingRacePermit.run.id, "fencing-b", "cancelled");
  await status(fencingRacePermit.run.id, "cancelled");

  const fencingRaceProgress = await prepareFencedTakeover(
    "fencing-race-progress",
  );
  const [raceOldProgress, raceNewProgress] = await Promise.all([
    rawProgress(
      fencingRaceProgress.run.id,
      "fencing-a",
      { kind: "harness-output", seq: 1 },
      fencingRaceProgress.oldToken,
    ),
    rawProgress(
      fencingRaceProgress.run.id,
      "fencing-b",
      { kind: "harness-output", seq: 1 },
      fencingRaceProgress.newToken,
    ),
  ]);
  assert.equal(raceOldProgress.status, 409);
  assert.equal(raceNewProgress.status, 200);
  await setStatus(fencingRaceProgress.run.id, "fencing-b", "cancelled");
  await status(fencingRaceProgress.run.id, "cancelled");

  // Distributed reconciliation: Runner writes non-authoritative local facts
  // through the reconciliation endpoint; the Orchestrator reconciles active
  // Runs from persisted state, offers, leases and reservations. Repeated
  // reports/cycles are idempotent and never duplicate transitions or events.
  await client.post("/api/projects", {
    id: "fixture-reconcile",
    name: "fixture-reconcile",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["reconcile-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await ensureHealthyRunner("reconcile-runner", {
    profile: "reconcile-profile",
    host: "reconcile-host-a",
    reconciled: true,
  });
  const reconcileApi = (body: unknown) =>
    postStatus("/api/runners/reconcile-runner/reconcile", body);

  const interruptedRun = await create("reconcile-interrupted", "explore", 1, {
    projectId: "fixture-reconcile",
    prompt: "reconcile-secret-prompt",
  });
  const interruptedOffer = await claimOffer("reconcile-runner");
  assert(interruptedOffer);
  assert.equal(interruptedOffer.run.id, interruptedRun.id);
  const interruptedConfirmed = await confirmOffer(
    "reconcile-runner",
    interruptedOffer.offer.id,
  );
  assert.equal(interruptedConfirmed.run.status, "running");
  const interruptedToken = interruptedConfirmed.run.fencingToken;
  assert(interruptedToken);
  const interruptedReport = {
    runId: interruptedRun.id,
    phase: "running",
    synced: false,
    fencingToken: interruptedToken,
    outcomeStatus: null,
    runtimeAvailable: true,
    worktreePresent: true,
    deliveryPersisted: true,
    recoveryChecksum: null,
    updatedAt: "2026-12-18T12:00:00.000Z",
    prompt: "reconcile-secret-prompt",
  };
  const reportedInterrupted = await reconcileApi({
    manifests: [interruptedReport],
  });
  assert.equal(reportedInterrupted.status, 200);
  assert.deepEqual(
    (reportedInterrupted.body as { changedRunIds: string[] }).changedRunIds,
    [interruptedRun.id],
  );
  const interruptedDetail = await detail(interruptedRun.id);
  assert.equal(interruptedDetail.run.status, "failed");
  assert(interruptedDetail.run.error?.includes("reconcil"));
  const interruptedResult = interruptedDetail.run.result as Record<string, any>;
  assert.equal(interruptedResult.reason, "reconciliation");
  assert.equal(interruptedResult.reconciled, true);
  assert.equal(
    interruptedResult.reconciliation?.reason,
    "interrupted-no-delivery",
  );
  assert.equal(interruptedResult.reconciliation?.phase, "running");
  assert.equal(interruptedResult.reconciliation?.persistedDelivery, false);
  assert.equal(interruptedResult.reconciliation?.deliveryPersisted, true);
  assert.equal(
    interruptedDetail.events.filter((event) => event.type === "run.failed")
      .length,
    1,
  );
  assert.equal(
    interruptedDetail.events.filter((event) => event.type === "run.reconciled")
      .length,
    1,
  );
  assert.equal(
    interruptedDetail.events.filter((event) => event.type === "run.succeeded")
      .length,
    0,
  );
  assert.equal(
    interruptedDetail.events.filter(
      (event) => event.type === "cleanup.completed",
    ).length,
    0,
  );
  assert(
    !JSON.stringify(interruptedDetail.events).includes(
      "reconcile-secret-prompt",
    ),
  );
  assert.equal((await capacityRows(interruptedRun.id))[0]?.state, "released");
  assert(interruptedDetail.reconciliation);
  assert.equal(interruptedDetail.reconciliation.state, "terminal");
  assert.equal(interruptedDetail.reconciliation.manifestReports.length, 1);
  assert.equal(
    interruptedDetail.reconciliation.manifestReports[0]?.phase,
    "running",
  );
  const reportEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?runnerId=reconcile-runner&limit=100");
  assert(
    reportEvents.some((event) => event.type === "runner.manifests-reported"),
  );
  assert(
    reportEvents.some(
      (event) =>
        event.type === "reconciliation.completed" &&
        event.data.trigger === "runner-report",
    ),
  );
  assert(!JSON.stringify(reportEvents).includes("reconcile-secret-prompt"));
  const interruptedFailedEvents = eventCountFor(
    interruptedRun.id,
    "run.failed",
  );
  const repeatedInterrupted = await reconcileApi({
    manifests: [interruptedReport],
  });
  assert.equal(repeatedInterrupted.status, 200);
  assert.deepEqual(
    (repeatedInterrupted.body as { changedRunIds: string[] }).changedRunIds,
    [],
  );
  assert.equal(
    eventCountFor(interruptedRun.id, "run.failed"),
    interruptedFailedEvents,
  );
  assert.equal(
    (await detail(interruptedRun.id)).events.filter(
      (event) => event.type === "run.reconciled",
    ).length,
    1,
  );
  const manifestEventsBefore = (
    await client.get<Array<{ type: string }>>(
      "/api/events?runnerId=reconcile-runner&type=runner.manifests-reported&limit=100",
    )
  ).length;
  await reconcileApi({ manifests: [interruptedReport] });
  assert.equal(
    (
      await client.get<Array<{ type: string }>>(
        "/api/events?runnerId=reconcile-runner&type=runner.manifests-reported&limit=100",
      )
    ).length,
    manifestEventsBefore,
  );

  // A local manifest claiming success without persisted delivery is rejected
  // as failed for reconciliation, never as succeeded or cleaned.
  const falseSuccessRun = await create(
    "reconcile-false-success",
    "explore",
    1,
    { projectId: "fixture-reconcile" },
  );
  const falseSuccessOffer = await claimOffer("reconcile-runner");
  assert(falseSuccessOffer);
  assert.equal(falseSuccessOffer.run.id, falseSuccessRun.id);
  const falseSuccessConfirmed = await confirmOffer(
    "reconcile-runner",
    falseSuccessOffer.offer.id,
  );
  const falseSuccessToken = falseSuccessConfirmed.run.fencingToken;
  assert(falseSuccessToken);
  const falseSuccessReport = {
    runId: falseSuccessRun.id,
    phase: "cleaned",
    synced: true,
    fencingToken: falseSuccessToken,
    outcomeStatus: "succeeded",
    runtimeAvailable: false,
    worktreePresent: false,
    deliveryPersisted: true,
    recoveryChecksum: null,
    updatedAt: "2026-12-18T12:00:00.000Z",
  };
  const falseSuccessResponse = await reconcileApi({
    manifests: [falseSuccessReport],
  });
  assert.equal(falseSuccessResponse.status, 200);
  const falseSuccessDetail = await detail(falseSuccessRun.id);
  assert.equal(falseSuccessDetail.run.status, "failed");
  assert.equal(
    (falseSuccessDetail.run.result as Record<string, any>).reconciliation
      ?.reason,
    "unverified-success",
  );
  assert.equal(
    falseSuccessDetail.events.filter((event) => event.type === "run.succeeded")
      .length,
    0,
  );
  assert.equal(
    falseSuccessDetail.events.filter(
      (event) => event.type === "cleanup.completed",
    ).length,
    0,
  );

  const malformedReport = await reconcileApi({
    manifests: [{ runId: "x", phase: "not-a-phase", synced: false }],
  });
  assert.equal(malformedReport.status, 400);

  // Absent Runner leaves selection and appears as an orphan; the returning
  // Runner report reconciles the orphan Run before new load.
  const orphanRun = await create("reconcile-orphan", "explore", 1, {
    projectId: "fixture-reconcile",
  });
  const orphanOffer = await claimOffer("reconcile-runner");
  assert(orphanOffer);
  assert.equal(orphanOffer.run.id, orphanRun.id);
  const orphanConfirmed = await confirmOffer(
    "reconcile-runner",
    orphanOffer.offer.id,
  );
  const orphanToken = orphanConfirmed.run.fencingToken;
  assert(orphanToken);
  await wait(async () => {
    const state = await client.get<{
      orphanedRuns: Array<{
        runId: string;
        runnerId: string | null;
        reasons: string[];
      }>;
      runners: Array<{
        id: string;
        present: boolean;
        state: string;
      }>;
    }>("/api/reconciliation");
    const runner = state.runners.find(
      (entry) => entry.id === "reconcile-runner",
    );
    const orphan = state.orphanedRuns.find(
      (entry) => entry.runId === orphanRun.id,
    );
    return (
      runner?.present === false &&
      runner.state === "absent" &&
      orphan?.reasons.includes("runner-absent") === true
    );
  });
  const staleReconcileClaim = await client.post<RunView | null>(
    "/api/runs/claim",
    { runnerId: "reconcile-runner" },
  );
  assert.equal(staleReconcileClaim, null);
  const orphanReport = await reconcileApi({
    manifests: [
      {
        runId: orphanRun.id,
        phase: "running",
        synced: false,
        fencingToken: orphanToken,
        outcomeStatus: null,
        runtimeAvailable: false,
        worktreePresent: false,
        deliveryPersisted: false,
        recoveryChecksum: null,
        updatedAt: "2026-12-18T12:00:00.000Z",
      },
    ],
  });
  assert.equal(orphanReport.status, 200);
  const orphanDetail = await detail(orphanRun.id);
  assert.equal(orphanDetail.run.status, "failed");
  assert.equal(
    (orphanDetail.run.result as Record<string, any>).reconciliation?.reason,
    "runtime-absent",
  );
  assert.equal(
    orphanDetail.events.filter((event) => event.type === "cleanup.completed")
      .length,
    0,
  );

  // API and CLI expose reconciliation state, manifest phases and pending
  // offer/lease/reservation states.
  const reconciliationState = await client.get<{
    lastCycle: Record<string, unknown> | null;
    runners: Array<{
      id: string;
      manifestCount: number;
      manifests: Array<{ phase: string }>;
    }>;
    activeRuns: unknown[];
    orphanedRuns: unknown[];
    pending: {
      offers: Record<string, number>;
      capacityReservations: Record<string, number>;
      sharedResources: Record<string, number>;
      manifests: { total: number; byPhase: Record<string, number> };
    };
  }>("/api/reconciliation");
  assert(reconciliationState.lastCycle);
  const reconcileRunnerState = reconciliationState.runners.find(
    (entry) => entry.id === "reconcile-runner",
  );
  assert(reconcileRunnerState);
  assert.equal(reconcileRunnerState.manifestCount, 1);
  assert.equal(reconcileRunnerState.manifests[0]?.phase, "running");
  assert.equal(
    reconciliationState.pending.manifests.total,
    reconciliationState.runners.reduce(
      (total, entry) => total + entry.manifestCount,
      0,
    ),
  );
  assert((reconciliationState.pending.manifests.byPhase.running ?? 0) >= 1);
  assert(
    typeof reconciliationState.pending.offers.released === "number" &&
      typeof reconciliationState.pending.capacityReservations.released ===
        "number" &&
      typeof reconciliationState.pending.sharedResources.active === "number",
  );
  const reconcileRunnerRow = (
    await client.get<RunnerRow[]>("/api/runners")
  ).find((entry) => entry.id === "reconcile-runner");
  assert.equal(reconcileRunnerRow?.manifestReports?.length, 1);
  assert(reconcileRunnerRow?.manifestReportedAt);
  const cliReconciliationJson = JSON.parse(
    cli("reconciliation", "--json"),
  ) as typeof reconciliationState;
  assert(
    cliReconciliationJson.runners.some(
      (entry) => entry.id === "reconcile-runner" && entry.manifestCount === 1,
    ),
  );
  const cliReconciliationText = cli("reconciliation");
  assert(cliReconciliationText.includes("Reconciliação"));
  assert(cliReconciliationText.includes("reconcile-runner"));
  const cliRunShowReconciliation = cli("run", "show", orphanRun.id);
  assert(cliRunShowReconciliation.includes("Reconciliação"));
}
