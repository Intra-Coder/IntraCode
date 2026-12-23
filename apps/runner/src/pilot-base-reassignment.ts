import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunReassignment } from "@software-factory/core";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  context,
  create,
  detail,
  ensureHealthyRunner,
  eventCountFor,
  extraRunners,
  globalEventCount,
  models,
  pilotLockPort,
  pilotPort,
  type PilotProofEnvelope,
  type PilotProofView,
  postStatus,
  processes,
  rawArtifact,
  rawEvent,
  rawPermit,
  rawProgress,
  rawStatus,
  root,
  type RunnerRow,
  runtimeIn,
  type RunView,
  start,
  startWith,
  status,
  wait,
} from "./pilot-harness";
import {
  verifyBaseTransitionCycle,
  verifyDecompositionInvalid,
  verifyReassignmentBlockedClassification,
} from "./pilot-review-fixes";
import type { StartupFacts } from "./pilot-startup";

export async function verifyBaseAndReassignment(
  input: Pick<StartupFacts, "fixtureRepo">,
) {
  const { fixtureRepo } = input;
  await verifyDecompositionInvalid({ create, status, detail, models });

  // Periodic Orchestrator reconciliation closes an expired reservation for
  // an absent Runner without false success or cleanup, records the cycle,
  // and repeated read/reconciliation cycles do not duplicate events.
  await client.post("/api/projects", {
    id: "fixture-reconcile-periodic",
    name: "fixture-reconcile-periodic",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["reconcile-periodic-profile"],
      maxConcurrentRuns: 2,
      capacityReservationTtlMs: 1000,
    },
  });
  await ensureHealthyRunner("reconcile-periodic-runner", {
    profile: "reconcile-periodic-profile",
    host: "reconcile-periodic-host",
    reconciled: true,
  });
  const periodicReconcileRun = await create(
    "reconcile-periodic",
    "explore",
    1,
    { projectId: "fixture-reconcile-periodic" },
  );
  const periodicReconcileOffer = await claimOffer("reconcile-periodic-runner");
  assert(periodicReconcileOffer);
  assert.equal(periodicReconcileOffer.run.id, periodicReconcileRun.id);
  const periodicReconcileConfirm = await confirmOffer(
    "reconcile-periodic-runner",
    periodicReconcileOffer.offer.id,
  );
  assert.equal(periodicReconcileConfirm.run.status, "running");
  // Stop real Runner processes so only the periodic Orchestrator loop calls
  // reconciliation in this isolated slice (claim is also a relevant operation).
  for (const process of [processes.runner, ...extraRunners])
    process?.kill("SIGKILL");
  await wait(async () =>
    [processes.runner, ...extraRunners].every(
      (process) =>
        !process || process.exitCode !== null || process.signalCode !== null,
    ),
  );
  const periodicReconcilePort = pilotPort + 10;
  const periodicReconcileUrl = `http://127.0.0.1:${periodicReconcilePort}`;
  const periodicReconcileApi = start("orchestrator", {
    PORT: String(periodicReconcilePort),
    FACTORY_RECONCILE_MS: "100",
  });
  try {
    await wait(() =>
      fetch(`${periodicReconcileUrl}/health`).then(
        (response) => response.ok,
        () => false,
      ),
    );
    await wait(async () => {
      const active = await client.get<RunView[]>(
        "/api/runs?assignedRunner=reconcile-periodic-runner&active=true",
      );
      return !active.some((run) => run.id === periodicReconcileRun.id);
    });
    const periodicReconcileDetail = await detail(periodicReconcileRun.id);
    assert.equal(periodicReconcileDetail.run.status, "blocked");
    assert(periodicReconcileDetail.run.error?.includes("reconcil"));
    assert.equal(
      periodicReconcileDetail.run.result?.reason,
      "capacity-reservation-expired",
    );
    assert.equal(
      periodicReconcileDetail.events.filter(
        (event) => event.type === "run.succeeded",
      ).length,
      0,
    );
    assert.equal(
      periodicReconcileDetail.events.filter(
        (event) => event.type === "cleanup.completed",
      ).length,
      0,
    );
    const periodicEvents = await client.get<
      Array<{ type: string; data: Record<string, unknown> }>
    >("/api/events?type=reconciliation.completed&limit=100");
    assert(
      periodicEvents.some(
        (event) =>
          event.data.trigger === "periodic" &&
          Array.isArray(event.data.blockedRuns) &&
          event.data.blockedRuns.includes(periodicReconcileRun.id),
      ),
    );
    await wait(async () => {
      const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
        (runner) => runner.id === "reconcile-periodic-runner",
      );
      return entry?.health?.status === "stale";
    });
    const periodicState = (await fetch(
      `${periodicReconcileUrl}/api/reconciliation`,
    ).then((response) => response.json())) as {
      lastCycle: Record<string, unknown> | null;
      runners: Array<{ id: string; present: boolean; state: string }>;
    };
    assert.equal(periodicState.lastCycle?.trigger, "periodic");
    const periodicRunnerState = periodicState.runners.find(
      (runner) => runner.id === "reconcile-periodic-runner",
    );
    assert.equal(periodicRunnerState?.present, false);
    assert.equal(periodicRunnerState?.state, "absent");
    const completedCyclesBefore = globalEventCount("reconciliation.completed");
    for (let index = 0; index < 3; index++)
      await fetch(`${periodicReconcileUrl}/api/reconciliation`);
    assert.equal(
      globalEventCount("reconciliation.completed"),
      completedCyclesBefore,
    );
  } finally {
    periodicReconcileApi.kill();
    await wait(
      async () =>
        periodicReconcileApi.exitCode !== null ||
        periodicReconcileApi.signalCode !== null,
    );
  }

  // Proofs are bound to base ref, base commit and evaluated commit. When
  // origin/dev advances, current proofs become stale with reason and event and
  // acceptance of the old composition is refused until a new execution.
  const baseRemote = join(root, "base-remote.git");
  execFileSync("git", ["init", "-q", "--bare", baseRemote]);
  execFileSync("git", [
    "-C",
    baseRemote,
    "symbolic-ref",
    "HEAD",
    "refs/heads/dev",
  ]);
  const baseRepo = join(root, "repo-base");
  execFileSync("git", ["clone", "-q", "--no-local", fixtureRepo, baseRepo]);
  const initialBase = execFileSync(
    "git",
    ["-C", baseRepo, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  execFileSync("git", [
    "-C",
    baseRepo,
    "remote",
    "set-url",
    "origin",
    baseRemote,
  ]);
  execFileSync("git", [
    "-C",
    baseRepo,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "push",
    "-q",
    "origin",
    "HEAD:refs/heads/dev",
  ]);
  execFileSync("git", [
    "-C",
    baseRepo,
    "update-ref",
    "refs/remotes/origin/dev",
    initialBase,
  ]);
  await client.post("/api/projects", {
    id: "fixture-base",
    name: "fixture-base",
    repoPath: baseRepo,
    gitRemote: baseRemote,
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["base-proof-profile"],
      maxConcurrentRuns: 2,
    },
  });
  const baseRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "base-proof-runner",
    FACTORY_RUNNER_NAME: "Base Proof Runner",
    FACTORY_RUNNER_PROFILE: "base-proof-profile",
    FACTORY_RUNNER_HOST: "base-proof-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-base-proof"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 6),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  extraRunners.push(baseRunner);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "base-proof-runner",
    );
    return entry?.health?.status === "healthy" && !entry.reconciliationRequired;
  });
  const baseRun = await create("base-proof", "explore", 1, {
    projectId: "fixture-base",
    prompt: "base proof fixture",
  });
  await status(baseRun.id, "succeeded");
  const baseCheck = await client.post<{
    projectId: string;
    base: { ref: string; commit: string };
    changed: boolean;
    invalidated: PilotProofView[];
  }>("/api/projects/fixture-base/base/check", {});
  assert.equal(baseCheck.projectId, "fixture-base");
  assert.equal(baseCheck.base.ref, "refs/remotes/origin/dev");
  assert.equal(baseCheck.base.commit, initialBase);
  assert.equal(baseCheck.invalidated.length, 0);

  const initialProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${baseRun.id}/proofs`,
  );
  assert.equal(initialProofs.proofs.length, 2);
  assert.deepEqual(initialProofs.proofs.map((proof) => proof.kind).sort(), [
    "delivery",
    "verification",
  ]);
  for (const proof of initialProofs.proofs) {
    assert.equal(proof.baseRef, "refs/remotes/origin/dev");
    assert.equal(proof.baseCommit, initialBase);
    assert.equal(proof.evaluatedCommit, initialBase);
    assert.equal(proof.validity, "current");
    assert.equal(proof.staleReason, null);
    assert(proof.evidence?.some((entry) => entry.kind === "report"));
    assert(proof.evidence?.some((entry) => entry.kind === "run-summary"));
  }
  // Ticket #44: acceptance requires deterministic verification and an
  // approved independent review over the current commit. This Explore Run
  // has persisted delivery/verification but no review yet.
  assert.equal(initialProofs.acceptance.allowed, false);
  assert.equal(initialProofs.acceptance.state, "delivery-persisted");
  assert.equal(initialProofs.acceptance.stateLabel, "Entrega persistida");
  assert(initialProofs.acceptance.missingKinds?.includes("review"));
  assert.equal(initialProofs.integration.allowed, false);
  assert(initialProofs.integration.missingKinds?.includes("validation"));

  const initialAcceptance = await postStatus(
    `/api/runs/${baseRun.id}/acceptance`,
    {},
  );
  assert.equal(initialAcceptance.status, 409);
  assert.equal(initialAcceptance.body.accepted, false);
  assert.equal(initialAcceptance.body.allowed, false);
  assert.equal(initialAcceptance.body.state, "delivery-persisted");
  const initialDetail = await detail(baseRun.id);
  assert.equal(
    initialDetail.events.filter((event) => event.type === "proof.recorded")
      .length,
    2,
  );
  assert.equal(
    initialDetail.events.filter((event) => event.type === "acceptance.granted")
      .length,
    0,
  );
  assert.equal(
    initialDetail.events.filter((event) => event.type === "acceptance.refused")
      .length,
    1,
  );
  const currentShowCli = cli("run", "show", baseRun.id);
  assert(currentShowCli.includes("Provas (2)"));
  assert(currentShowCli.includes("delivery: current"));
  assert(currentShowCli.includes("Estado de aceite: Entrega persistida"));
  assert(currentShowCli.includes("Aceite: recusado"));
  const currentProofsCli = cli("run", "proofs", baseRun.id);
  assert(currentProofsCli.includes("verification: current"));
  assert(currentProofsCli.includes("Estado de aceite: Entrega persistida"));
  const currentAcceptCli = cli(["run", "accept", baseRun.id]);
  assert.notEqual(currentAcceptCli.status, 0);

  writeFileSync(join(baseRepo, "BASE-ADVANCE.txt"), "base advanced\n");
  execFileSync("git", ["-C", baseRepo, "add", "BASE-ADVANCE.txt"]);
  execFileSync("git", [
    "-C",
    baseRepo,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "commit",
    "-q",
    "-m",
    "fixture: advance dev",
  ]);
  const advancedBase = execFileSync(
    "git",
    ["-C", baseRepo, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  assert.notEqual(advancedBase, initialBase);
  execFileSync("git", [
    "-C",
    baseRepo,
    "push",
    "-q",
    "origin",
    "HEAD:refs/heads/dev",
  ]);
  execFileSync("git", [
    "-C",
    baseRepo,
    "update-ref",
    "refs/remotes/origin/dev",
    advancedBase,
  ]);

  const staleAcceptance = await postStatus(
    `/api/runs/${baseRun.id}/acceptance`,
    {},
  );
  assert.equal(staleAcceptance.status, 409);
  assert.equal(staleAcceptance.body.accepted, false);
  assert.equal(staleAcceptance.body.allowed, false);
  assert(staleAcceptance.body.reasons.includes("stale-proof"));
  assert(staleAcceptance.body.reasons.includes("missing-proof"));
  assert.equal(staleAcceptance.body.requiredAction, "new-execution");
  assert.equal(staleAcceptance.body.state, "delivery-persisted");
  assert(
    staleAcceptance.body.staleProofs.every((proof: { reasons: string[] }) =>
      proof.reasons.includes("base-advanced"),
    ),
  );
  assert.equal(staleAcceptance.body.staleProofs.length, 2);
  const staleDetail = await detail(baseRun.id);
  assert.equal(staleDetail.proofs?.length, 2);
  for (const proof of staleDetail.proofs ?? []) {
    assert.equal(proof.validity, "stale");
    assert.equal(proof.staleReason, "base-advanced");
    assert.equal(proof.invalidatedByCommit, advancedBase);
    assert.equal(proof.staleDetails?.currentBaseCommit, advancedBase);
    assert.equal(proof.baseCommit, initialBase);
    assert.equal(proof.evaluatedCommit, initialBase);
  }
  const invalidatedEvents = staleDetail.events.filter(
    (event) => event.type === "proof.invalidated",
  );
  assert.equal(invalidatedEvents.length, 2);
  for (const event of invalidatedEvents) {
    assert.equal(event.data.reason, "base-advanced");
    assert.equal(event.data.baseCommit, initialBase);
    assert.equal(event.data.evaluatedCommit, initialBase);
    assert.equal(event.data.currentBaseCommit, advancedBase);
  }
  const refusalEvents = staleDetail.events.filter(
    (event) => event.type === "acceptance.refused",
  );
  assert.equal(refusalEvents.length, 2);
  const staleRefusalEvent = refusalEvents[0]!;
  assert((staleRefusalEvent.data.reasons as string[]).includes("stale-proof"));
  assert.equal(staleRefusalEvent.data.requiredAction, "new-execution");
  assert.equal(staleRefusalEvent.data.state, "delivery-persisted");
  const baseAdvancedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=project.base-advanced&limit=100");
  assert(
    baseAdvancedEvents.some(
      (event) =>
        event.data.projectId === "fixture-base" &&
        event.data.previousBaseCommit === initialBase &&
        event.data.baseCommit === advancedBase,
    ),
  );

  const staleShowCli = cli("run", "show", baseRun.id);
  assert(staleShowCli.includes("delivery: stale (base-advanced)"));
  assert(staleShowCli.includes("verification: stale (base-advanced)"));
  assert(staleShowCli.includes("Estado de aceite: Entrega persistida"));
  assert(staleShowCli.includes("stale-proof"));
  assert(staleShowCli.includes("base atual"));
  const staleProofsCli = cli("run", "proofs", baseRun.id);
  assert(staleProofsCli.includes("verification: stale (base-advanced)"));
  const staleAcceptCli = cli(["run", "accept", baseRun.id]);
  assert.notEqual(staleAcceptCli.status, 0);
  assert(
    staleAcceptCli.stderr.includes("stale-proof") ||
      staleAcceptCli.stderr.includes("new-execution"),
  );

  const repeatedCheck = await client.post<{
    changed: boolean;
    invalidated: PilotProofView[];
  }>("/api/projects/fixture-base/base/check", {});
  assert.equal(repeatedCheck.changed, false);
  assert.equal(repeatedCheck.invalidated.length, 0);
  await postStatus(`/api/runs/${baseRun.id}/acceptance`, {});
  assert.equal(eventCountFor(baseRun.id, "proof.invalidated"), 2);
  assert.equal(eventCountFor(baseRun.id, "acceptance.refused"), 2);

  const statusWithProofs = await client.get<{
    recentRuns: Array<{
      id: string;
      proofs?: PilotProofView[];
    }>;
  }>("/api/status");
  const staleStatusRun = statusWithProofs.recentRuns.find(
    (run) => run.id === baseRun.id,
  );
  assert(staleStatusRun?.proofs?.length);
  assert(
    staleStatusRun.proofs.some(
      (proof) =>
        proof.kind === "delivery" &&
        proof.validity === "stale" &&
        proof.staleReason === "base-advanced",
    ),
  );

  const advancedRun = await create("base-proof-advanced", "explore", 1, {
    projectId: "fixture-base",
    prompt: "base proof advanced fixture",
  });
  await status(advancedRun.id, "succeeded");
  const advancedProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${advancedRun.id}/proofs`,
  );
  assert.equal(advancedProofs.proofs.length, 2);
  for (const proof of advancedProofs.proofs) {
    assert.equal(proof.baseRef, "refs/remotes/origin/dev");
    assert.equal(proof.baseCommit, advancedBase);
    assert.equal(proof.evaluatedCommit, advancedBase);
    assert.equal(proof.validity, "current");
    assert.equal(proof.staleReason, null);
  }
  assert.equal(advancedProofs.acceptance.allowed, false);
  assert.equal(advancedProofs.acceptance.state, "delivery-persisted");
  assert(advancedProofs.acceptance.missingKinds?.includes("review"));
  const advancedAcceptance = await postStatus(
    `/api/runs/${advancedRun.id}/acceptance`,
    {},
  );
  assert.equal(advancedAcceptance.status, 409);
  assert.equal(advancedAcceptance.body.accepted, false);
  assert.equal(advancedAcceptance.body.state, "delivery-persisted");
  const advancedShowCli = cli("run", "show", advancedRun.id);
  assert(advancedShowCli.includes("delivery: current"));
  assert(advancedShowCli.includes("Estado de aceite: Entrega persistida"));
  assert(advancedShowCli.includes("Aceite: recusado"));
  // The old composition stays refused after a fresh execution on the new base.
  const oldStillRefused = await postStatus(
    `/api/runs/${baseRun.id}/acceptance`,
    {},
  );
  assert.equal(oldStillRefused.status, 409);
  assert.equal(oldStillRefused.body.accepted, false);
  // Stop the background Runner before the synthetic base-cycle checks: its
  // claim polling triggers Orchestrator base monitors that could observe the
  // newly created project before the explicit first base/check.
  baseRunner.kill("SIGKILL");
  await wait(
    async () => baseRunner.exitCode !== null || baseRunner.signalCode !== null,
  );
  await verifyBaseTransitionCycle({
    baseRepo,
    baseRemote,
    initialBase,
    advancedBase,
    models,
    client,
  });

  // Orphan Run reassignment: killing the holder Runner lets another eligible
  // Runner take over from the persisted run context. The old holder is fenced
  // out of every write and its local runtime is preserved for inspection.
  await client.post("/api/projects", {
    id: "fixture-reassign",
    name: "fixture-reassign",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["reassign-a", "reassign-b"],
      preferredRunnerProfiles: ["reassign-a"],
      maxConcurrentRuns: 2,
      reassignment: { enabled: true, maxReassignments: 2 },
    },
  });
  const reassignRunnerEnv = (
    id: string,
    profile: string,
    suffix: string,
    lockOffset: number,
  ) => ({
    FACTORY_RUNNER_ID: id,
    FACTORY_RUNNER_NAME: id,
    FACTORY_RUNNER_PROFILE: profile,
    FACTORY_RUNNER_HOST: `reassign-host-${suffix}`,
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, `runtime-reassign-${suffix}`),
    FACTORY_LOCK_PORT: String(pilotLockPort + lockOffset),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  const reassignB = startWith(
    "runner",
    reassignRunnerEnv("reassign-b", "reassign-b", "b", 22),
  );
  extraRunners.push(reassignB);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reassign-b",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });
  const reassignA = startWith(
    "runner",
    reassignRunnerEnv("reassign-a", "reassign-a", "a", 21),
  );
  extraRunners.push(reassignA);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reassign-a",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });
  const reassignRun = await create("REASSIGN-CRASH", "explore", 1, {
    projectId: "fixture-reassign",
    prompt: "reassign-secret-prompt",
  });
  await wait(async () => {
    const current = await detail(reassignRun.id);
    return (
      current.run.status === "running" &&
      current.run.assignedRunner === "reassign-a" &&
      current.context?.available === true
    );
  });
  const beforeReassign = await detail(reassignRun.id);
  const oldReassignToken = beforeReassign.run.fencingToken;
  assert(oldReassignToken);
  assert.equal(beforeReassign.run.reassignments?.length ?? 0, 0);
  const reassignSnapshotChecksum = beforeReassign.context?.checksum;
  assert(reassignSnapshotChecksum);
  const oldReassignRuntime = runtimeIn(
    join(root, "runtime-reassign-a"),
    reassignRun.id,
  );
  await wait(async () => existsSync(join(oldReassignRuntime, "worktree")));
  reassignA.kill("SIGKILL");
  await wait(async () => reassignA.signalCode === "SIGKILL");
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reassign-a",
    );
    return entry?.health?.status === "stale";
  });
  await client.get("/api/reconciliation");
  await wait(async () => {
    const current = await detail(reassignRun.id);
    return (
      current.run.reassignments?.length === 1 &&
      current.run.assignedRunner === "reassign-b"
    );
  });
  const reassignActiveDetail = await detail(reassignRun.id);
  assert(
    ["assigned", "running"].includes(reassignActiveDetail.run.status),
    "reassigned run must stay active for the new holder",
  );
  assert.equal(reassignActiveDetail.reassignments?.length, 1);
  const activeReassignment = reassignActiveDetail.run.reassignments![0]!;
  assert.equal(activeReassignment.fromRunnerId, "reassign-a");
  assert.equal(activeReassignment.toRunnerId, "reassign-b");
  assert.equal(activeReassignment.fromFencingToken, oldReassignToken);
  assert(activeReassignment.toFencingToken > oldReassignToken);
  assert.equal(
    activeReassignment.toFencingToken,
    reassignActiveDetail.run.fencingToken,
  );
  assert.equal(activeReassignment.reason, "runner-absent");
  assert.equal(activeReassignment.contextChecksum, reassignSnapshotChecksum);

  // Old holder writes in status, artifact, progress and permit seams are
  // rejected by the monotonic fencing epoch with auditable events.
  for (const [label, response] of [
    [
      "status",
      await rawStatus(reassignRun.id, "reassign-a", "failed", oldReassignToken),
    ],
    [
      "artifact",
      await rawArtifact(
        reassignRun.id,
        "reassign-a",
        "report",
        oldReassignToken,
      ),
    ],
    [
      "progress",
      await rawProgress(
        reassignRun.id,
        "reassign-a",
        { kind: "harness-output", seq: 1 },
        oldReassignToken,
      ),
    ],
    [
      "permit",
      await rawPermit(reassignRun.id, "reassign-a", oldReassignToken, {
        available: models,
        attempted: [],
      }),
    ],
  ] as const) {
    assert.equal(
      response.status,
      409,
      `old holder ${label} write must be rejected after reassignment`,
    );
    const rejected = (await response.json()) as {
      fencing?: {
        reason?: string;
        currentFencingToken?: number;
        currentRunnerId?: string | null;
      };
    };
    assert.equal(rejected.fencing?.reason, "stale-token");
    assert.equal(
      rejected.fencing?.currentFencingToken,
      activeReassignment.toFencingToken,
    );
    assert.equal(rejected.fencing?.currentRunnerId, "reassign-b");
  }
  // Event writes from the old holder are refused by the active assignment
  // guard before fencing evaluation.
  const oldHolderEvent = await rawEvent(
    reassignRun.id,
    "reassign-a",
    oldReassignToken,
    "run.reconciled",
    { marker: "old-holder" },
  );
  assert.equal(oldHolderEvent.status, 409);
  assert.equal(
    ((await oldHolderEvent.json()) as { error?: string }).error,
    "inactive assignment",
  );

  for (let attempt = 0; attempt < 150; attempt += 1) {
    const current = await detail(reassignRun.id);
    if (
      current.run.status === "succeeded" ||
      ["failed", "blocked", "cancelled", "expired"].includes(current.run.status)
    )
      break;
    await Bun.sleep(100);
  }
  const reassignDetail = await detail(reassignRun.id);
  assert.equal(
    reassignDetail.run.status,
    "succeeded",
    `reassigned run ended as ${reassignDetail.run.status} (${reassignDetail.run.error ?? "no error"})`,
  );
  const reassignment = reassignDetail.run.reassignments![0]!;
  assert.equal(reassignDetail.run.assignedRunner, "reassign-b");
  assert.equal(reassignDetail.run.reassignments?.length, 1);
  assert.equal(reassignDetail.reassignments?.length, 1);
  assert.equal(reassignDetail.reassignments?.[0]?.toRunnerId, "reassign-b");
  const reassignedEvents = reassignDetail.events.filter(
    (event) => event.type === "run.reassigned",
  );
  assert.equal(reassignedEvents.length, 1);
  assert.equal(reassignedEvents[0]?.data.fromRunnerId, "reassign-a");
  assert.equal(reassignedEvents[0]?.data.toRunnerId, "reassign-b");
  assert.equal(reassignedEvents[0]?.data.fromFencingToken, oldReassignToken);
  assert.equal(
    reassignedEvents[0]?.data.toFencingToken,
    reassignment.toFencingToken,
  );
  assert.equal(
    reassignedEvents[0]?.data.contextChecksum,
    reassignSnapshotChecksum,
  );
  assert(!JSON.stringify(reassignedEvents).includes("reassign-secret-prompt"));
  const reassignReconciliationEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=reconciliation.completed&limit=100");
  assert(
    reassignReconciliationEvents.some(
      (event) =>
        Array.isArray(event.data.reassignedRuns) &&
        event.data.reassignedRuns.includes(reassignRun.id),
    ),
  );
  const reassignFencingEvents = reassignDetail.events.filter(
    (event) => event.type === "fencing.rejected",
  );
  assert(reassignFencingEvents.length >= 4);
  assert(
    !reassignFencingEvents.some((event) => event.data.operation === "event"),
  );
  for (const event of reassignFencingEvents) {
    assert.equal(event.data.reason, "stale-token");
    assert.equal(
      event.data.currentFencingToken,
      activeReassignment.toFencingToken,
    );
    assert.equal(event.data.currentRunnerId, "reassign-b");
  }
  assert(existsSync(oldReassignRuntime));
  const reassignCliShow = cli("run", "show", reassignRun.id);
  assert(reassignCliShow.includes("Reatribuições (1)"));
  assert(reassignCliShow.includes("reassign-a → reassign-b"));
  assert(
    reassignCliShow.includes(
      `token=${oldReassignToken}→${activeReassignment.toFencingToken}`,
    ),
  );
  assert(reassignCliShow.includes("motivo=runner-absent"));
  const reassignCliJson = JSON.parse(
    cli("run", "show", reassignRun.id, "--json"),
  ) as { run: RunView; reassignments?: RunReassignment[] };
  assert.deepEqual(reassignCliJson.run.reassignments, [reassignment]);
  assert.deepEqual(reassignCliJson.reassignments, [reassignment]);

  // Non-persisted local work reported by the old holder makes the Run block
  // for recovery preserving the local runtime instead of transferring it.
  await client.post("/api/projects", {
    id: "fixture-reassign-block",
    name: "fixture-reassign-block",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["reassign-block-profile"],
      maxConcurrentRuns: 2,
      reassignment: { enabled: true },
    },
  });
  await ensureHealthyRunner("reassign-block-old", {
    profile: "reassign-block-profile",
    host: "reassign-block-host",
    reconciled: true,
  });
  const unpersistedRun = await create("REASSIGN-UNPERSISTED", "explore", 1, {
    projectId: "fixture-reassign-block",
  });
  const unpersistedOffer = await claimOffer("reassign-block-old");
  assert(unpersistedOffer);
  assert.equal(unpersistedOffer.run.id, unpersistedRun.id);
  const unpersistedConfirm = await confirmOffer(
    "reassign-block-old",
    unpersistedOffer.offer.id,
  );
  const unpersistedToken = unpersistedConfirm.run.fencingToken;
  assert(unpersistedToken);
  const unpersistedRunning = await rawStatus(
    unpersistedRun.id,
    "reassign-block-old",
    "running",
    unpersistedToken,
  );
  assert.equal(unpersistedRunning.status, 200);
  assert.equal((await context(unpersistedRun.id)).available, true);
  const unpersistedRuntime = runtimeIn(
    join(root, "runtime-reassign-block"),
    unpersistedRun.id,
  );
  mkdirSync(join(unpersistedRuntime, "worktree"), { recursive: true });
  writeFileSync(
    join(unpersistedRuntime, "worktree", "local-work.txt"),
    "unpersisted",
  );
  const unpersistedReport = await postStatus(
    "/api/runners/reassign-block-old/reconcile",
    {
      manifests: [
        {
          runId: unpersistedRun.id,
          phase: "running",
          synced: false,
          fencingToken: unpersistedToken,
          outcomeStatus: null,
          runtimeAvailable: true,
          worktreePresent: true,
          deliveryPersisted: false,
          recoveryChecksum: null,
          updatedAt: "2026-12-18T12:00:00.000Z",
        },
      ],
    },
  );
  assert.equal(unpersistedReport.status, 200);
  const unpersistedDetail = await detail(unpersistedRun.id);
  assert.equal(unpersistedDetail.run.status, "blocked");
  assert.equal(
    (unpersistedDetail.run.result as Record<string, any>).reason,
    "reassignment-blocked",
  );
  assert.equal(
    (unpersistedDetail.run.result as Record<string, any>).reassignment?.reason,
    "unpersisted-work",
  );
  assert.equal(unpersistedDetail.run.reassignments?.length ?? 0, 0);
  assert.equal(
    unpersistedDetail.events.filter((event) => event.type === "run.reassigned")
      .length,
    0,
  );
  assert.equal(
    unpersistedDetail.events.filter(
      (event) => event.type === "run.reassignment_blocked",
    ).length,
    1,
  );
  assert.equal(
    readFileSync(
      join(unpersistedRuntime, "worktree", "local-work.txt"),
      "utf8",
    ),
    "unpersisted",
  );

  // A lost holder without a persisted context package also blocks for
  // recovery instead of transferring a Run the new Runner cannot resume.
  const contextMissingRun = await create(
    "REASSIGN-CONTEXT-MISSING",
    "explore",
    1,
    { projectId: "fixture-reassign-block" },
  );
  const contextMissingOffer = await claimOffer("reassign-block-old");
  assert(contextMissingOffer);
  assert.equal(contextMissingOffer.run.id, contextMissingRun.id);
  const contextMissingConfirm = await confirmOffer(
    "reassign-block-old",
    contextMissingOffer.offer.id,
  );
  const contextMissingToken = contextMissingConfirm.run.fencingToken;
  assert(contextMissingToken);
  assert.equal((await context(contextMissingRun.id)).available, false);
  await wait(async () => {
    const entry = (await client.get<RunnerRow[]>("/api/runners")).find(
      (runner) => runner.id === "reassign-block-old",
    );
    return entry?.health?.status === "stale";
  });
  await client.get("/api/reconciliation");
  const contextMissingDetail = await detail(contextMissingRun.id);
  assert.equal(contextMissingDetail.run.status, "blocked");
  assert.equal(
    (contextMissingDetail.run.result as Record<string, any>).reassignment
      ?.reason,
    "context-unavailable",
  );
  assert.equal(
    (contextMissingDetail.run.result as Record<string, any>).reassignment
      ?.contextReason,
    "missing",
  );
  assert.equal(
    contextMissingDetail.events.filter(
      (event) => event.type === "run.reassignment_blocked",
    ).length,
    1,
  );
  assert.equal(
    contextMissingDetail.events.filter(
      (event) => event.type === "run.reassigned",
    ).length,
    0,
  );
  await verifyReassignmentBlockedClassification({
    detail,
    unpersistedRunId: unpersistedRun.id,
    contextMissingRunId: contextMissingRun.id,
  });
}
