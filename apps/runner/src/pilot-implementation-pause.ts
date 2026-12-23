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
  globalEventCount,
  models,
  postStatus,
  processes,
  psqlRestorationStatement,
  psqlValue,
  root,
  runtimeIn,
  type RunView,
  setStatus,
  sqlLiteral,
  start,
  status,
  wait,
} from "./pilot-harness";
import type { PilotMcpClient } from "./pilot-mcp";

export async function verifyImplementationPauseOperations(input: {
  fixtureRepo: string;
  restorationProofJson: string;
  mcp: PilotMcpClient;
}): Promise<void> {
  const { fixtureRepo, restorationProofJson, mcp } = input;
  const projectId = "fixture-implementation-pause";
  const secret = "pilot-github-token";
  const humanReason = `drain review queue while ${secret}`;
  const redactedReason = "drain review queue while [redacted]";
  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["implementation-pause-profile"],
      maxConcurrentRuns: 4,
      reviewQueueThreshold: 10,
      implementationPauseMode: "auto",
      verificationCommands: [
        { name: "implemented-file", command: "test -f implemented.txt" },
      ],
    },
  });
  await ensureHealthyRunner("implementation-pause-runner", {
    profile: "implementation-pause-profile",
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
  const pauseRun = async (
    ticketRef: string,
    task: string,
    priority: number,
  ) => {
    const run = await client.post<RunView>("/api/runs", {
      projectId,
      ticketRef,
      task,
      modelTier: "economy",
      priority,
      prompt: `implementation pause fixture ${ticketRef}`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    createdDatabases.push(defaultRunDatabaseName(run.id));
    return run;
  };
  const cancelClaimedRun = async (runId: string, runnerId: string) => {
    await setStatus(runId, runnerId, "cancelled");
    await status(runId, "cancelled");
  };

  const initialQueues = await client.get<{
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  }>(`/api/queues?projectId=${projectId}`);
  assert.equal(initialQueues.regimes[0]?.regime, "open");
  assert.equal(initialQueues.regimes[0]?.source, "threshold");

  // Without structured confirmation the pause is refused, audited and has no
  // effect on the project policy or queue regime.
  const unconfirmedPause = await postStatus("/api/operations", {
    kind: "pause-implementations",
    projectId,
    actor: { id: "operator-api", surface: "api" },
    input: { reason: humanReason },
  });
  assert.equal(unconfirmedPause.status, 428);
  assert.equal(unconfirmedPause.body.decision, "requires-confirmation");
  assert.equal(unconfirmedPause.body.operation.kind, "pause-implementations");
  assert.equal(
    unconfirmedPause.body.operation.effectiveChoice,
    "requires-confirmation",
  );
  const unconfirmedOperationId = String(unconfirmedPause.body.operation.id);
  const unchangedQueues = await client.get<{
    regimes: Array<Record<string, any>>;
  }>(`/api/queues?projectId=${projectId}`);
  assert.equal(unchangedQueues.regimes[0]?.regime, "open");
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "auto",
  );

  // Explicit pause via the single operations layer: structured confirmation,
  // sanitized audit, persisted policy/regime, operation.recorded and
  // queue.regime-changed events, all visible in API, central and CLI.
  const pauseResponse = await postStatus("/api/operations", {
    kind: "pause-implementations",
    projectId,
    actor: { id: "operator-api", surface: "api" },
    input: { reason: humanReason, reasoning: "private chain of thought" },
    confirmation: { confirmed: true, by: "operator-api" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "blocked",
      rationale: `model recommends not pausing ${secret}`,
    },
  });
  assert.equal(pauseResponse.status, 200);
  const pauseBody = pauseResponse.body as Record<string, any>;
  assert.equal(pauseBody.status, "accepted");
  assert.equal(pauseBody.decision, "accepted");
  assert.equal(pauseBody.projectId, projectId);
  assert.equal(pauseBody.regime, "paused");
  assert.equal(pauseBody.mode, "paused");
  assert.equal(pauseBody.queueRegime.regime, "paused");
  assert.equal(pauseBody.queueRegime.implementationPaused, true);
  assert.equal(pauseBody.queueRegime.source, "policy");
  assert.deepEqual(pauseBody.queueRegime.pausedTasks, ["implement", "ratchet"]);
  assert(pauseBody.queueRegime.reason.includes(redactedReason));
  assert(!JSON.stringify(pauseBody).includes(secret));
  assert(!JSON.stringify(pauseBody).includes("private chain of thought"));
  const pauseOperation = pauseBody.operation as Record<string, any>;
  assert.equal(pauseOperation.kind, "pause-implementations");
  assert.equal(pauseOperation.decision, "accepted");
  assert.equal(pauseOperation.effectiveChoice, "pause-implementations");
  assert.deepEqual(pauseOperation.actor, {
    id: "operator-api",
    surface: "api",
  });
  assert.equal(pauseOperation.input.reason, redactedReason);
  assert.equal(pauseOperation.input.reasoning, undefined);
  assert.equal(pauseOperation.recommendation.source, "model/decisions#v1");
  assert.equal(pauseOperation.recommendation.choice, "blocked");
  assert.notEqual(
    pauseOperation.recommendation.choice,
    pauseOperation.effectiveChoice,
  );
  assert(pauseOperation.recommendation.rationale.includes("[redacted]"));
  assert.equal(pauseOperation.result.status, "accepted");
  assert.equal(pauseOperation.result.projectId, projectId);
  assert.equal(pauseOperation.result.regime, "paused");
  assert.equal(pauseOperation.result.implementationPaused, true);
  assert.equal(pauseOperation.result.queueRegimeChanged, true);
  assert.equal(pauseOperation.result.previousRegime, "open");
  assert(
    pauseOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "confirmation" &&
        entry.ok === true &&
        entry.details.confirmed === true,
    ),
  );
  assert(
    pauseOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "autonomy" && entry.ok === true,
    ),
  );
  assert.deepEqual(pauseOperation.cleanup, {
    required: false,
    status: "not-required",
    actions: [],
  });
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(pauseOperation.id)} AND kind = 'pause-implementations' AND decision = 'accepted'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "paused",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseReason' FROM projects WHERE id = '${projectId}'`,
    ),
    redactedReason,
  );
  assert.equal(
    psqlValue(
      `SELECT position('${secret}' in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(pauseOperation.id)}`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = '${projectId}'`,
    ),
    "paused",
  );
  const pauseEvents = await client.get<
    Array<{ type: string; data: Record<string, any> }>
  >("/api/events?limit=300");
  const pauseRegimeEvent = pauseEvents.find(
    (event) =>
      event.type === "queue.regime-changed" &&
      event.data.projectId === projectId &&
      event.data.to === "paused",
  );
  assert(pauseRegimeEvent);
  assert.equal(pauseRegimeEvent.data.from, "open");
  assert.equal(pauseRegimeEvent.data.source, "policy");
  assert.equal(pauseRegimeEvent.data.mode, "paused");
  assert(pauseRegimeEvent.data.reason.includes(redactedReason));
  assert(!JSON.stringify(pauseRegimeEvent).includes(secret));
  assert(
    pauseEvents.some(
      (event) =>
        event.type === "operation.recorded" &&
        event.data.id === pauseOperation.id &&
        event.data.kind === "pause-implementations",
    ),
  );

  const pausedQueues = await client.get<{
    queues: Array<Record<string, any>>;
    regimes: Array<Record<string, any>>;
  }>(`/api/queues?projectId=${projectId}`);
  assert.equal(pausedQueues.regimes[0]?.regime, "paused");
  assert.equal(pausedQueues.regimes[0]?.implementationPaused, true);
  assert.equal(pausedQueues.regimes[0]?.source, "policy");
  assert(pausedQueues.regimes[0]?.reason.includes(redactedReason));
  const pausedCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    pausedCenter.queueRegimes.some(
      (regime: Record<string, any>) =>
        regime.projectId === projectId &&
        regime.regime === "paused" &&
        regime.source === "policy" &&
        String(regime.reason).includes(redactedReason),
    ),
  );
  assert(
    pausedCenter.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === pauseOperation.id &&
        approval.kind === "pause-implementations" &&
        approval.status === "approved" &&
        approval.reason === redactedReason,
    ),
  );
  assert(
    pausedCenter.pendingDecisions.some(
      (decision: Record<string, any>) =>
        decision.operationId === unconfirmedOperationId &&
        decision.kind === "operation-confirmation" &&
        decision.operationKind === "pause-implementations" &&
        decision.status === "pending",
    ),
  );
  assert(!JSON.stringify(pausedCenter).includes(secret));
  const pausedQueuesCli = cli("queues", "--project", projectId);
  assert(pausedQueuesCli.includes("pausa de Implement ativa"));
  assert(pausedQueuesCli.includes("origem policy"));
  assert(pausedQueuesCli.includes(redactedReason));
  assert(!pausedQueuesCli.includes(secret));
  assert(cli("status").includes(projectId));
  const pausedDecisionsCli = cli("decisions", "--project", projectId);
  assert(pausedDecisionsCli.includes("Pausar implementações"));
  assert(pausedDecisionsCli.includes("drain review queue"));
  assert(!pausedDecisionsCli.includes(secret));
  const pauseOperationsCli = JSON.parse(
    cli(
      "operations",
      "--project",
      projectId,
      "--kind",
      "pause-implementations",
      "--json",
    ),
  ) as Array<Record<string, any>>;
  assert(
    pauseOperationsCli.some(
      (operation) =>
        operation.id === pauseOperation.id &&
        operation.decision === "accepted" &&
        operation.actor.surface === "api",
    ),
  );
  assert(
    pauseOperationsCli.some(
      (operation) =>
        operation.id === unconfirmedOperationId &&
        operation.decision === "requires-confirmation",
    ),
  );

  // New Implement and equivalent write Task admissions are blocked with the
  // recorded reason before any offer, capacity reservation, runtime or
  // process, both through POST /api/runs and structured Triggers.
  const blockedImplement = await pauseRun(
    "PAUSE-IMPLEMENT-BLOCKED",
    "implement",
    900001,
  );
  assert.equal(blockedImplement.status, "blocked");
  assert.equal(blockedImplement.result?.reason, "implementation-paused");
  assert(String(blockedImplement.error).includes("implementation paused:"));
  assert(String(blockedImplement.error).includes(redactedReason));
  const blockedImplementDetail = await detail(blockedImplement.id);
  assert.equal(blockedImplementDetail.run.status, "blocked");
  const blockedPriority = blockedImplementDetail.run.result
    ?.queuePriority as Record<string, any>;
  assert.equal(blockedPriority.regime, "paused");
  assert.equal(blockedPriority.source, "policy");
  assert.equal(blockedPriority.mode, "paused");
  assert(String(blockedPriority.reason).includes(redactedReason));
  assert.deepEqual(blockedPriority.pausedTasks, ["implement", "ratchet"]);
  const blockedPauseEvent = blockedImplementDetail.events.find(
    (event) => event.type === "queue.implementation-blocked",
  );
  assert(blockedPauseEvent);
  assert(String(blockedPauseEvent.data.queueReason).includes(redactedReason));
  assert.equal(blockedPauseEvent.data.threshold, 10);
  assert(
    blockedImplementDetail.events.some((event) => event.type === "run.blocked"),
  );
  assert.equal((blockedImplementDetail.capacityReservations ?? []).length, 0);
  assert.equal((blockedImplementDetail.offers ?? []).length, 0);
  assert(!existsSync(runtimeIn(join(root, "runtime"), blockedImplement.id)));
  assert(!JSON.stringify(blockedImplementDetail).includes(secret));

  const blockedTrigger = await postStatus("/api/triggers", {
    projectId,
    task: "implement",
    ticketRef: "PAUSE-TRIGGER-BLOCKED",
    prompt: "implement while paused",
    author: "operator-api",
    actor: { id: "operator-api", surface: "api" },
    priority: 899999,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(blockedTrigger.status, 201);
  assert.equal(blockedTrigger.body.run.status, "blocked");
  assert.equal(blockedTrigger.body.run.result?.reason, "implementation-paused");
  assert.equal(blockedTrigger.body.operation.decision, "accepted");
  assert.equal(blockedTrigger.body.operation.kind, "create-trigger");
  assert(!JSON.stringify(blockedTrigger.body.operation).includes(secret));
  createdDatabases.push(defaultRunDatabaseName(blockedTrigger.body.run.id));

  const blockedRatchet = await postStatus("/api/runs", {
    projectId,
    ticketRef: "PAUSE-RATCHET-BLOCKED",
    task: "ratchet",
    modelTier: "economy",
    priority: 899998,
    prompt: "ratchet bypass while paused",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(blockedRatchet.status, 400);
  assert(String(blockedRatchet.body.error).includes("ratchet schedule"));

  // Automated review, Rework and Integration validation remain eligible
  // while Implement is explicitly paused.
  const eligibleReview = await pauseRun(
    "PAUSE-REVIEW-ELIGIBLE",
    "automated-review",
    900004,
  );
  const eligibleRework = await pauseRun(
    "PAUSE-REWORK-ELIGIBLE",
    "rework",
    900003,
  );
  const eligibleValidation = await pauseRun(
    "PAUSE-VALIDATION-ELIGIBLE",
    "integration-validation",
    900002,
  );
  for (const run of [eligibleReview, eligibleRework, eligibleValidation])
    assert.equal(run.status, "queued");
  psqlRestorationStatement(
    `UPDATE runs SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('restoration', ${restorationProofJson}::jsonb) WHERE id = ${sqlLiteral(eligibleRework.id)}`,
  );
  const eligibleOffer = await claimOffer("implementation-pause-runner");
  assert.equal(eligibleOffer?.run.id, eligibleReview.id);
  assert.equal(eligibleOffer?.run.task, "automated-review");
  await confirmOffer("implementation-pause-runner", eligibleOffer!.offer.id);
  await cancelClaimedRun(eligibleReview.id, "implementation-pause-runner");

  const reworkOffer = await claimOffer("implementation-pause-runner");
  assert.equal(reworkOffer?.run.id, eligibleRework.id);
  assert.equal(reworkOffer?.run.task, "rework");
  await confirmOffer("implementation-pause-runner", reworkOffer!.offer.id);
  await cancelClaimedRun(eligibleRework.id, "implementation-pause-runner");

  const validationOffer = await claimOffer("implementation-pause-runner");
  assert.equal(validationOffer?.run.id, eligibleValidation.id);
  assert.equal(validationOffer?.run.task, "integration-validation");
  await confirmOffer("implementation-pause-runner", validationOffer!.offer.id);
  await cancelClaimedRun(eligibleValidation.id, "implementation-pause-runner");
  const stillPausedQueues = await client.get<{
    regimes: Array<Record<string, any>>;
  }>(`/api/queues?projectId=${projectId}`);
  assert.equal(stillPausedQueues.regimes[0]?.regime, "paused");
  assert.equal(stillPausedQueues.regimes[0]?.source, "policy");

  // Restarting the Orchestrator with the same PostgreSQL keeps the explicit
  // pause policy, persisted regime and admission block across restart.
  const rehydratedBefore = globalEventCount("orchestrator.rehydrated");
  processes.api.kill("SIGKILL");
  await wait(
    async () =>
      processes.api.exitCode !== null || processes.api.signalCode !== null,
  );
  processes.api = start("orchestrator");
  await wait(() =>
    client.get("/health").then(
      () => true,
      () => false,
    ),
  );
  assert.equal(
    globalEventCount("orchestrator.rehydrated"),
    rehydratedBefore + 1,
  );
  const queuesAfterRestart = await client.get<{
    regimes: Array<Record<string, any>>;
  }>(`/api/queues?projectId=${projectId}`);
  assert.equal(queuesAfterRestart.regimes[0]?.regime, "paused");
  assert.equal(queuesAfterRestart.regimes[0]?.implementationPaused, true);
  assert.equal(queuesAfterRestart.regimes[0]?.source, "policy");
  assert(
    String(queuesAfterRestart.regimes[0]?.reason).includes(redactedReason),
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "paused",
  );
  const blockedAfterRestart = await pauseRun(
    "PAUSE-IMPLEMENT-AFTER-RESTART",
    "implement",
    899997,
  );
  assert.equal(blockedAfterRestart.status, "blocked");
  assert.equal(blockedAfterRestart.result?.reason, "implementation-paused");
  assert(String(blockedAfterRestart.error).includes(redactedReason));
  const centerAfterRestart = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    centerAfterRestart.queueRegimes.some(
      (regime: Record<string, any>) =>
        regime.projectId === projectId &&
        regime.regime === "paused" &&
        String(regime.reason).includes(redactedReason),
    ),
  );

  // Resume is also a confirmed structured operation via CLI; it restores
  // normal admission, emits the regime transition and records the audit.
  const resumeCliText = cli(
    "implementations",
    "resume",
    "--project",
    projectId,
    "--reason",
    "queue drained",
    "--author",
    "operator-cli",
    "--confirm",
  );
  assert(resumeCliText.includes("Operação:"));
  assert(resumeCliText.includes("resume-implementations"));
  assert(resumeCliText.includes("regime=open"));
  assert(resumeCliText.includes("pausa de Implement inativa"));
  const resumeOperations = await client.get<Array<Record<string, any>>>(
    `/api/operations?projectId=${projectId}&kind=resume-implementations`,
  );
  assert.equal(resumeOperations.length, 1);
  const resumeOperation = resumeOperations[0]!;
  assert.equal(resumeOperation.decision, "accepted");
  assert.equal(resumeOperation.effectiveChoice, "resume-implementations");
  assert.deepEqual(resumeOperation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(resumeOperation.input.reason, "queue drained");
  assert.equal(resumeOperation.result.regime, "open");
  assert.equal(resumeOperation.result.implementationPaused, false);
  assert.equal(resumeOperation.result.queueRegimeChanged, true);
  assert.equal(resumeOperation.result.previousRegime, "paused");
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "active",
  );
  assert.equal(
    psqlValue(
      `SELECT policy ? 'implementationPauseReason' FROM projects WHERE id = '${projectId}'`,
    ),
    "f",
  );
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = '${projectId}'`,
    ),
    "open",
  );
  const resumeEvents = (
    await client.get<Array<{ type: string; data: Record<string, any> }>>(
      "/api/events?type=queue.regime-changed&limit=300",
    )
  ).filter(
    (event) =>
      event.data.projectId === projectId &&
      event.data.from === "paused" &&
      event.data.to === "open",
  );
  assert.equal(resumeEvents.length, 1);
  assert.equal(resumeEvents[0]!.data.source, "policy");
  assert.equal(resumeEvents[0]!.data.mode, "active");
  const resumedCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    resumedCenter.queueRegimes.some(
      (regime: Record<string, any>) =>
        regime.projectId === projectId && regime.regime === "open",
    ),
  );
  assert(
    resumedCenter.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === resumeOperation.id &&
        approval.kind === "resume-implementations" &&
        approval.status === "approved" &&
        approval.reason === "queue drained",
    ),
  );
  const resumedQueuesCli = cli("queues", "--project", projectId);
  assert(resumedQueuesCli.includes("pausa de Implement inativa"));
  assert(resumedQueuesCli.includes("regime open"));

  const admittedImplement = await pauseRun(
    "PAUSE-IMPLEMENT-ADMITTED",
    "implement",
    900005,
  );
  assert.equal(admittedImplement.status, "queued");
  const admittedOffer = await claimOffer("implementation-pause-runner");
  assert.equal(admittedOffer?.run.id, admittedImplement.id);
  assert.equal(admittedOffer?.run.task, "implement");
  await confirmOffer("implementation-pause-runner", admittedOffer!.offer.id);
  await cancelClaimedRun(admittedImplement.id, "implementation-pause-runner");

  // Pause and resume through the MCP fixture follow the same confirmation,
  // autonomy, persisted policy/regime and sanitized audit rules as API/CLI.
  const mcpReason = `mcp drain review queue while ${secret}`;
  const mcpRedactedReason = "mcp drain review queue while [redacted]";
  const mcpUnconfirmed = await mcp.callTool("pause_implementations", {
    projectId,
    actor: { id: "operator-mcp", surface: "api" },
    input: { reason: mcpReason },
  });
  assert.equal(mcpUnconfirmed.isError, true);
  assert.equal(mcpUnconfirmed.payload.decision, "requires-confirmation");
  assert.equal(mcpUnconfirmed.payload.operation.kind, "pause-implementations");
  assert.deepEqual(mcpUnconfirmed.payload.operation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpUnconfirmed.payload.operation.input.reason,
    mcpRedactedReason,
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "active",
  );

  const mcpPause = await mcp.callTool("pause_implementations", {
    projectId,
    actor: { id: "operator-mcp", surface: "api" },
    input: { reason: mcpReason, reasoning: "private chain of thought" },
    confirmation: { confirmed: true, by: "operator-mcp" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "blocked",
      rationale: `model prefers active queue ${secret}`,
      reasoning: "private chain of thought",
    },
  });
  assert.equal(mcpPause.isError, false);
  assert.equal(mcpPause.payload.status, "accepted");
  assert.equal(mcpPause.payload.decision, "accepted");
  assert.equal(mcpPause.payload.regime, "paused");
  assert.equal(mcpPause.payload.queueRegime.source, "policy");
  const mcpPauseOperation = mcpPause.payload.operation as Record<string, any>;
  assert.equal(mcpPauseOperation.kind, "pause-implementations");
  assert.equal(mcpPauseOperation.decision, "accepted");
  assert.equal(mcpPauseOperation.effectiveChoice, "pause-implementations");
  assert.deepEqual(mcpPauseOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(mcpPauseOperation.input.reason, mcpRedactedReason);
  assert.equal(mcpPauseOperation.input.reasoning, undefined);
  assert.equal(mcpPauseOperation.recommendation.choice, "blocked");
  assert.equal(
    mcpPauseOperation.recommendation.rationale,
    "model prefers active queue [redacted]",
  );
  assert.equal(mcpPauseOperation.recommendation.reasoning, undefined);
  assert.equal(mcpPauseOperation.result.regime, "paused");
  assert.equal(mcpPauseOperation.result.implementationPaused, true);
  assert.equal(mcpPauseOperation.result.queueRegimeChanged, true);
  assert.equal(mcpPauseOperation.result.previousRegime, "open");
  assert.deepEqual(
    mcpPauseOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    pauseOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert.equal(mcpPauseOperation.decision, pauseOperation.decision);
  assert.equal(
    mcpPauseOperation.effectiveChoice,
    pauseOperation.effectiveChoice,
  );
  assert.equal(mcpPauseOperation.result.regime, pauseOperation.result.regime);
  assert.equal(
    mcpPauseOperation.result.implementationPaused,
    pauseOperation.result.implementationPaused,
  );
  assert.equal(
    mcpPauseOperation.result.queueRegimeChanged,
    pauseOperation.result.queueRegimeChanged,
  );
  assert.equal(
    mcpPauseOperation.result.previousRegime,
    pauseOperation.result.previousRegime,
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "paused",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseReason' FROM projects WHERE id = '${projectId}'`,
    ),
    mcpRedactedReason,
  );
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = '${projectId}'`,
    ),
    "paused",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpPauseOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'accepted'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpPauseOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert(!JSON.stringify(mcpPause.payload).includes(secret));
  assert(
    !JSON.stringify(mcpPause.payload).includes("private chain of thought"),
  );

  const mcpResume = await mcp.callTool("resume_implementations", {
    projectId,
    actor: { id: "operator-mcp", surface: "api" },
    input: { reason: `mcp queue drained with ${secret}` },
    confirmation: { confirmed: true, by: "operator-mcp" },
  });
  assert.equal(mcpResume.isError, false);
  assert.equal(mcpResume.payload.status, "accepted");
  assert.equal(mcpResume.payload.regime, "open");
  const mcpResumeOperation = mcpResume.payload.operation as Record<string, any>;
  assert.equal(mcpResumeOperation.kind, "resume-implementations");
  assert.equal(mcpResumeOperation.decision, "accepted");
  assert.equal(mcpResumeOperation.effectiveChoice, "resume-implementations");
  assert.deepEqual(mcpResumeOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpResumeOperation.input.reason,
    "mcp queue drained with [redacted]",
  );
  assert.equal(mcpResumeOperation.result.regime, "open");
  assert.equal(mcpResumeOperation.result.implementationPaused, false);
  assert.deepEqual(
    mcpResumeOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    resumeOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert.equal(mcpResumeOperation.decision, resumeOperation.decision);
  assert.equal(
    mcpResumeOperation.effectiveChoice,
    resumeOperation.effectiveChoice,
  );
  assert.equal(
    mcpResumeOperation.result.queueRegimeChanged,
    resumeOperation.result.queueRegimeChanged,
  );
  assert.equal(
    mcpResumeOperation.result.previousRegime,
    resumeOperation.result.previousRegime,
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = '${projectId}'`,
    ),
    "active",
  );
  assert.equal(
    psqlValue(
      `SELECT regime FROM queue_regimes WHERE project_id = '${projectId}'`,
    ),
    "open",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'id' = ${sqlLiteral(mcpResumeOperation.id)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpResumeOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
}
