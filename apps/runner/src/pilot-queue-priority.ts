import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { defaultRunDatabaseName } from "./database";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  createdDatabases,
  detail,
  ensureHealthyRunner,
  models,
  psqlRestorationStatement,
  psqlValue,
  root,
  runtimeIn,
  type RunView,
  setStatus,
  sqlLiteral,
  status,
  wait,
} from "./pilot-harness";

export async function verifyQueuePriority(input: {
  fixtureRepo: string;
  restorationProofJson: string;
}): Promise<void> {
  const { fixtureRepo, restorationProofJson } = input;
  const seedRestoration = (runId: string) =>
    psqlRestorationStatement(
      `UPDATE runs SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('restoration', ${restorationProofJson}::jsonb) WHERE id = ${sqlLiteral(runId)}`,
    );
  // Ticket #45: persisted queues by task/state and implementation pause when
  // the review/integration queue exceeds the project threshold. Automated
  // review, Rework and Integration validation remain admissible while
  // Implement is blocked with a recorded reason, and regime changes emit
  // events visible through API and CLI.
  await client.post("/api/projects", {
    id: "fixture-queue-priority",
    name: "fixture-queue-priority",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["queue-priority-profile"],
      maxConcurrentRuns: 4,
      reviewQueueThreshold: 1,
      verificationCommands: [
        { name: "implemented-file", command: "test -f implemented.txt" },
      ],
    },
  });
  await ensureHealthyRunner("queue-priority-runner", {
    profile: "queue-priority-profile",
    tasks: [
      "implement",
      "ratchet",
      "rework",
      "automated-review",
      "integration-validation",
      "explore",
    ],
    reconciled: true,
  });
  const initialQueueRegime = await client.get<{
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-priority");
  assert.equal(initialQueueRegime.regimes.length, 1);
  assert.equal(initialQueueRegime.regimes[0]?.regime, "open");
  assert.equal(initialQueueRegime.regimes[0]?.threshold, 1);
  assert.equal(initialQueueRegime.regimes[0]?.implementationPaused, false);

  const queueCreate = (ticketRef: string, task: string, priority: number) =>
    client.post<RunView>("/api/runs", {
      projectId: "fixture-queue-priority",
      ticketRef,
      task,
      modelTier: "economy",
      priority,
      prompt: `queue priority fixture ${ticketRef}`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
  const queueReviewA = await queueCreate(
    "QUEUE-REVIEW-A",
    "automated-review",
    97000,
  );
  createdDatabases.push(defaultRunDatabaseName(queueReviewA.id));
  const queueReviewB = await queueCreate(
    "QUEUE-REVIEW-B",
    "automated-review",
    90000,
  );
  createdDatabases.push(defaultRunDatabaseName(queueReviewB.id));
  const queueIntegration = await queueCreate(
    "QUEUE-INTEGRATION",
    "integration-validation",
    98000,
  );
  createdDatabases.push(defaultRunDatabaseName(queueIntegration.id));

  let pausedRegimeEvent: Record<string, any> | undefined;
  await wait(async () => {
    const events = await client.get<
      Array<{ type: string; data: Record<string, any> }>
    >("/api/events?type=queue.regime-changed&limit=200");
    pausedRegimeEvent = events.find(
      (event) =>
        event.data.projectId === "fixture-queue-priority" &&
        event.data.to === "paused",
    );
    return Boolean(pausedRegimeEvent);
  });
  assert(pausedRegimeEvent);
  assert.equal(pausedRegimeEvent.data.from, "open");
  assert.equal(pausedRegimeEvent.data.threshold, 1);
  assert.equal(pausedRegimeEvent.data.reviewQueueLength, 2);
  assert.deepEqual(pausedRegimeEvent.data.reviewQueueByTask, {
    "automated-review": 2,
    rework: 0,
    "integration-validation": 0,
  });
  assert.deepEqual(pausedRegimeEvent.data.pausedTasks, [
    "implement",
    "ratchet",
  ]);
  assert.equal(pausedRegimeEvent.data.source, "threshold");
  assert(
    String(pausedRegimeEvent.data.reason).includes(
      "review/integration queue 2 exceeds threshold 1",
    ),
  );

  const pausedQueues = await client.get<{
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-priority");
  const pausedRegime = pausedQueues.regimes[0]!;
  assert.equal(pausedRegime.regime, "paused");
  assert.equal(pausedRegime.implementationPaused, true);
  assert.equal(pausedRegime.threshold, 1);
  assert.equal(pausedRegime.reviewQueueLength, 3);
  assert.deepEqual(pausedRegime.reviewQueueByTask, {
    "automated-review": 2,
    rework: 0,
    "integration-validation": 1,
  });
  assert.deepEqual(pausedRegime.pausedTasks, ["implement", "ratchet"]);
  assert.equal(
    pausedQueues.queues.find(
      (queue) => queue.task === "automated-review" && queue.status === "queued",
    )?.count,
    2,
  );
  assert.equal(
    pausedQueues.queues.find(
      (queue) =>
        queue.task === "integration-validation" && queue.status === "queued",
    )?.count,
    1,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_queues WHERE project_id = 'fixture-queue-priority'`,
    ),
    "2",
  );
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = 'fixture-queue-priority'`,
    ),
    "paused",
  );

  const statusWithQueuePause = await client.get<{
    queues: Array<Record<string, any>>;
    queueRegimes: Array<Record<string, any>>;
  }>("/api/status");
  assert(
    statusWithQueuePause.queues.some(
      (queue) =>
        queue.projectId === "fixture-queue-priority" &&
        queue.task === "automated-review" &&
        queue.status === "queued" &&
        queue.count === 2,
    ),
  );
  assert(
    statusWithQueuePause.queueRegimes.some(
      (regime) =>
        regime.projectId === "fixture-queue-priority" &&
        regime.regime === "paused" &&
        regime.implementationPaused === true &&
        regime.threshold === 1 &&
        regime.reviewQueueLength === 3,
    ),
  );
  const queueCliText = cli("queues", "--project", "fixture-queue-priority");
  assert(queueCliText.includes("Fila fixture-queue-priority"));
  assert(queueCliText.includes("pausa de Implement ativa"));
  assert(queueCliText.includes("revisão/integração 3/1"));
  assert(queueCliText.includes("automated-review/queued: 2"));
  assert(queueCliText.includes("integration-validation/queued: 1"));
  const queueCliJson = JSON.parse(
    cli("queues", "--project", "fixture-queue-priority", "--json"),
  ) as {
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  };
  assert.equal(queueCliJson.regimes[0]?.regime, "paused");
  assert.equal(queueCliJson.regimes[0]?.reviewQueueLength, 3);
  assert.equal(queueCliJson.queues.length, 2);
  const statusQueueCli = cli("status");
  assert(statusQueueCli.includes("Regime das filas:"));
  assert(statusQueueCli.includes("pausa de Implement ativa"));
  assert(statusQueueCli.includes("fixture-queue-priority"));

  // New Implement is blocked already at intake/admission while the pause is
  // active, with the threshold and queue length recorded in the Run result and
  // event, before any Runner claim or capacity reservation exists.
  const blockedImplement = await queueCreate(
    "QUEUE-IMPLEMENT-BLOCKED",
    "implement",
    100000,
  );
  createdDatabases.push(defaultRunDatabaseName(blockedImplement.id));
  assert.equal(blockedImplement.status, "blocked");
  assert.equal(
    (blockedImplement.result as Record<string, any>)?.reason,
    "implementation-paused",
  );
  assert(String(blockedImplement.error).includes("implementation paused:"));
  const blockedImplementDetail = await detail(blockedImplement.id);
  assert.equal(blockedImplementDetail.run.status, "blocked");
  assert.equal(
    blockedImplementDetail.run.result?.reason,
    "implementation-paused",
  );
  assert(
    String(blockedImplementDetail.run.error).includes("implementation paused:"),
  );
  assert(
    String(blockedImplementDetail.run.error).includes("exceeds threshold 1"),
  );
  const blockedQueuePriority = blockedImplementDetail.run.result
    ?.queuePriority as Record<string, any>;
  assert.equal(blockedQueuePriority.regime, "paused");
  assert.equal(blockedQueuePriority.threshold, 1);
  assert.equal(blockedQueuePriority.reviewQueueLength, 3);
  assert.deepEqual(blockedQueuePriority.pausedTasks, ["implement", "ratchet"]);
  assert.equal(blockedQueuePriority.task, "implement");
  const blockedImplementEvent = blockedImplementDetail.events.find(
    (event) => event.type === "queue.implementation-blocked",
  );
  assert(blockedImplementEvent);
  assert.equal(blockedImplementEvent.data.reason, "implementation-paused");
  assert(
    String(blockedImplementEvent.data.queueReason).includes(
      "exceeds threshold 1",
    ),
  );
  assert.equal(blockedImplementEvent.data.threshold, 1);
  assert.equal(blockedImplementEvent.data.reviewQueueLength, 3);
  assert(
    blockedImplementDetail.events.some((event) => event.type === "run.blocked"),
  );
  assert.equal((blockedImplementDetail.capacityReservations ?? []).length, 0);
  assert(!existsSync(runtimeIn(join(root, "runtime"), blockedImplement.id)));
  const blockedImplementCli = cli("run", "show", blockedImplement.id);
  assert(blockedImplementCli.includes("implementation-paused"));
  assert(blockedImplementCli.includes("exceeds threshold 1"));

  const cancelClaimedRun = async (runId: string, runnerId: string) => {
    await setStatus(runId, runnerId, "cancelled");
    await status(runId, "cancelled");
  };

  // Rework remains eligible while Implement is paused: it drains review
  // findings instead of creating new implementation work.
  const admissibleRework = await queueCreate("QUEUE-REWORK", "rework", 99000);
  createdDatabases.push(defaultRunDatabaseName(admissibleRework.id));
  seedRestoration(admissibleRework.id);
  const reworkOffer = await claimOffer("queue-priority-runner");
  assert.equal(reworkOffer?.run.id, admissibleRework.id);
  assert.equal(reworkOffer?.run.task, "rework");
  assert.equal(
    reworkOffer?.run.selection?.selectedRunnerId,
    "queue-priority-runner",
  );
  const reworkConfirmed = await confirmOffer(
    "queue-priority-runner",
    reworkOffer!.offer.id,
  );
  assert.equal(reworkConfirmed.run.id, admissibleRework.id);
  await cancelClaimedRun(admissibleRework.id, "queue-priority-runner");

  // Integration validation remains eligible while the pause is active.
  const integrationOffer = await claimOffer("queue-priority-runner");
  assert.equal(integrationOffer?.run.id, queueIntegration.id);
  assert.equal(integrationOffer?.run.task, "integration-validation");
  assert.equal(
    integrationOffer?.run.selection?.selectedRunnerId,
    "queue-priority-runner",
  );
  const integrationConfirmed = await confirmOffer(
    "queue-priority-runner",
    integrationOffer!.offer.id,
  );
  assert.equal(integrationConfirmed.run.id, queueIntegration.id);
  await cancelClaimedRun(queueIntegration.id, "queue-priority-runner");
  const stillPaused = await client.get<{
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-priority");
  assert.equal(stillPaused.regimes[0]?.regime, "paused");
  assert.equal(stillPaused.regimes[0]?.reviewQueueLength, 2);

  // Automated review remains eligible while the pause is active.
  const reviewOffer = await claimOffer("queue-priority-runner");
  assert.equal(reviewOffer?.run.id, queueReviewA.id);
  assert.equal(reviewOffer?.run.task, "automated-review");
  assert.equal(
    reviewOffer?.run.selection?.selectedRunnerId,
    "queue-priority-runner",
  );
  const reviewConfirmed = await confirmOffer(
    "queue-priority-runner",
    reviewOffer!.offer.id,
  );
  assert.equal(reviewConfirmed.run.id, queueReviewA.id);
  await cancelClaimedRun(queueReviewA.id, "queue-priority-runner");

  // Draining below the threshold reopens Implement and emits the regime event.
  let reopenedRegimeEvent: Record<string, any> | undefined;
  await wait(async () => {
    const events = await client.get<
      Array<{ type: string; data: Record<string, any> }>
    >("/api/events?type=queue.regime-changed&limit=200");
    reopenedRegimeEvent = events.find(
      (event) =>
        event.data.projectId === "fixture-queue-priority" &&
        event.data.to === "open",
    );
    return Boolean(reopenedRegimeEvent);
  });
  assert(reopenedRegimeEvent);
  assert.equal(reopenedRegimeEvent.data.from, "paused");
  assert.equal(reopenedRegimeEvent.data.reviewQueueLength, 1);
  assert.deepEqual(reopenedRegimeEvent.data.pausedTasks, []);
  const reopenedQueues = await client.get<{
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-priority");
  assert.equal(reopenedQueues.regimes[0]?.regime, "open");
  assert.equal(reopenedQueues.regimes[0]?.implementationPaused, false);
  assert.equal(reopenedQueues.regimes[0]?.reviewQueueLength, 1);
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = 'fixture-queue-priority'`,
    ),
    "open",
  );

  const admittedImplement = await queueCreate(
    "QUEUE-IMPLEMENT-ADMITTED",
    "implement",
    100000,
  );
  createdDatabases.push(defaultRunDatabaseName(admittedImplement.id));
  const admittedImplementOffer = await claimOffer("queue-priority-runner");
  assert.equal(admittedImplementOffer?.run.id, admittedImplement.id);
  assert.equal(admittedImplementOffer?.run.task, "implement");
  assert.equal(
    admittedImplementOffer?.run.selection?.selectedRunnerId,
    "queue-priority-runner",
  );
  const admittedImplementConfirmed = await confirmOffer(
    "queue-priority-runner",
    admittedImplementOffer!.offer.id,
  );
  assert.equal(admittedImplementConfirmed.run.id, admittedImplement.id);
  await cancelClaimedRun(admittedImplement.id, "queue-priority-runner");

  // Drain the remaining queued automated-review so later assertions control
  // the global queue head.
  const remainingReviewOffer = await claimOffer("queue-priority-runner");
  assert.equal(remainingReviewOffer?.run.id, queueReviewB.id);
  const remainingReviewConfirmed = await confirmOffer(
    "queue-priority-runner",
    remainingReviewOffer!.offer.id,
  );
  assert.equal(remainingReviewConfirmed.run.id, queueReviewB.id);
  await cancelClaimedRun(queueReviewB.id, "queue-priority-runner");

  const regimeEventsForProject = (
    await client.get<Array<{ type: string; data: Record<string, any> }>>(
      "/api/events?type=queue.regime-changed&limit=200",
    )
  ).filter((event) => event.data.projectId === "fixture-queue-priority");
  assert.equal(regimeEventsForProject.length, 2);

  // The policy can explicitly pause and resume Implement independently of the
  // queue length, emitting the same regime events.
  await client.post("/api/projects", {
    id: "fixture-queue-explicit",
    name: "fixture-queue-explicit",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["queue-priority-profile"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "paused",
    },
  });
  const explicitPaused = await client.get<{
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-explicit");
  assert.equal(explicitPaused.regimes[0]?.regime, "paused");
  assert.equal(explicitPaused.regimes[0]?.implementationPaused, true);
  assert.equal(explicitPaused.regimes[0]?.source, "policy");
  assert.equal(explicitPaused.regimes[0]?.reviewQueueLength, 0);
  await client.post("/api/projects", {
    id: "fixture-queue-explicit",
    name: "fixture-queue-explicit",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["queue-priority-profile"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "active",
    },
  });
  const explicitResumed = await client.get<{
    regimes: Array<Record<string, any>>;
  }>("/api/queues?projectId=fixture-queue-explicit");
  assert.equal(explicitResumed.regimes[0]?.regime, "open");
  assert.equal(explicitResumed.regimes[0]?.implementationPaused, false);
  assert.equal(explicitResumed.regimes[0]?.source, "policy");
  const explicitEvents = (
    await client.get<Array<{ type: string; data: Record<string, any> }>>(
      "/api/events?type=queue.regime-changed&limit=200",
    )
  ).filter((event) => event.data.projectId === "fixture-queue-explicit");
  assert.deepEqual(
    explicitEvents
      .slice()
      .reverse()
      .map((event) => [event.data.from, event.data.to]),
    [
      ["open", "paused"],
      ["paused", "open"],
    ],
  );
}
