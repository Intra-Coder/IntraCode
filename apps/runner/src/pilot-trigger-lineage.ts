import assert from "node:assert/strict";

type Cli = (...args: any[]) => any;

interface PilotClient {
  get<T>(pathname: string): Promise<T>;
  post<T>(pathname: string, body?: unknown): Promise<T>;
}

interface PilotDetail {
  run: Record<string, any>;
  events: Array<{ type: string; data: Record<string, any> }>;
}

interface PostResult {
  status: number;
  body: Record<string, any>;
}

export async function verifyTriggerRecursionProhibition(input: {
  url: string;
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  postStatus: (pathname: string, body: unknown) => Promise<PostResult>;
  reviewRepo: string;
  reviewRemote: string;
  reviewPolicy: Record<string, unknown>;
  secret: string;
  psql: (statement: string) => void;
  psqlValue: (statement: string) => string;
}): Promise<void> {
  const {
    client,
    detail,
    cli,
    postStatus,
    reviewRepo,
    reviewRemote,
    reviewPolicy,
    secret,
    psql,
    psqlValue,
  } = input;

  // Ticket #54: a Run that changes IntraCode itself cannot derive a new
  // self-maintenance Trigger; the rejection is audited with origin, lineage
  // and reason without creating Run or runtime.
  const factoryProjectId = "fixture-self-maintenance";
  const runsBefore = await client.get<Array<Record<string, any>>>("/api/runs");
  const sourceRun = runsBefore.find(
    (run) =>
      run.projectId === factoryProjectId &&
      run.task === "implement" &&
      run.status === "succeeded",
  );
  assert(sourceRun, "IntraCode source run must exist");
  const sourceDetail = await detail(String(sourceRun.id));
  assert.equal(sourceDetail.run.origin?.kind, "manual");
  assert.equal(sourceDetail.run.origin?.source, "manual-create");
  assert.equal(sourceDetail.run.lineage?.selfMaintenance, true);
  assert(
    Array.isArray(sourceDetail.run.lineage?.selfMaintenanceRunIds) &&
      sourceDetail.run.lineage.selfMaintenanceRunIds.includes(sourceRun.id),
  );

  const projectRunsBefore = runsBefore.filter(
    (run) => run.projectId === factoryProjectId,
  ).length;
  const triggersBefore = (
    await client.get<Array<Record<string, any>>>(
      `/api/triggers?projectId=${factoryProjectId}`,
    )
  ).length;

  const rejected = await postStatus("/api/triggers", {
    projectId: factoryProjectId,
    task: "implement",
    ticketRef: "SELF-RECURSIVE-1",
    prompt: `automatic recursive follow-up ${secret}`,
    author: "orchestrator",
    actor: { id: "orchestrator", surface: "api" },
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    originKind: "automation",
    sourceRunId: sourceRun.id,
    reason: `automatic self-maintenance follow-up ${secret}`,
    reasoning: "private chain of thought",
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.body.decision, "blocked");
  assert(
    Array.isArray(rejected.body.reasons) &&
      rejected.body.reasons.includes("recursive-self-maintenance-trigger"),
  );
  assert.equal(rejected.body.reason, "recursive-self-maintenance-trigger");
  assert.equal(rejected.body.origin?.sourceRunId, sourceRun.id);
  assert.equal(rejected.body.origin?.kind, "automation");
  assert.equal(rejected.body.lineage?.parentRunId, sourceRun.id);
  assert.equal(rejected.body.lineage?.selfMaintenance, true);
  assert.equal(rejected.body.runId, undefined);
  const operation = rejected.body.operation as Record<string, any>;
  assert.equal(operation.decision, "blocked");
  assert.equal(operation.effectiveChoice, "blocked");
  assert.equal(operation.result?.reason, "recursive-self-maintenance-trigger");
  assert.equal(operation.result?.origin?.sourceRunId, sourceRun.id);
  assert.equal(operation.result?.lineage?.parentRunId, sourceRun.id);
  const prohibition = (
    operation.policies as Array<Record<string, any>>
  ).find((entry) => entry.name === "prohibition");
  assert(prohibition);
  assert.equal(prohibition.ok, false);
  assert.equal(prohibition.reason, "recursive-self-maintenance-trigger");
  assert(!JSON.stringify(rejected.body).includes("chain of thought"));
  assert(!JSON.stringify(operation).includes(secret));
  const persistedOperation = await client.get<Record<string, any>>(
    `/api/operations/${operation.id}`,
  );
  assert.equal(persistedOperation.decision, "blocked");
  assert(!JSON.stringify(persistedOperation).includes(secret));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM runs WHERE project_id = '${factoryProjectId}' AND ticket_ref = 'SELF-RECURSIVE-1'`,
    ),
    "0",
  );

  const runsAfter = await client.get<Array<Record<string, any>>>("/api/runs");
  assert.equal(
    runsAfter.filter((run) => run.projectId === factoryProjectId).length,
    projectRunsBefore,
  );
  const triggersAfter = await client.get<Array<Record<string, any>>>(
    `/api/triggers?projectId=${factoryProjectId}`,
  );
  assert.equal(triggersAfter.length, triggersBefore);

  const rejectionEvent = (await detail(String(sourceRun.id))).events.find(
    (event) => event.type === "trigger.rejected",
  );
  assert(rejectionEvent);
  assert.equal(rejectionEvent.data.reason, "recursive-self-maintenance-trigger");
  assert.equal(rejectionEvent.data.origin?.sourceRunId, sourceRun.id);
  assert.equal(rejectionEvent.data.lineage?.parentRunId, sourceRun.id);
  assert.equal(rejectionEvent.data.result?.runId, null);
  assert.equal(rejectionEvent.data.result?.runtimeCreated, false);
  assert(!JSON.stringify(rejectionEvent.data).includes(secret));

  // Fresh manual self-maintenance work is not recursive: the Trigger and its
  // Run persist sanitized origin and lineage with self-maintenance ancestry.
  const lineageProjectId = "fixture-trigger-lineage";
  await client.post("/api/projects", {
    id: lineageProjectId,
    name: lineageProjectId,
    repoPath: reviewRepo,
    gitRemote: reviewRemote,
    baseBranch: "dev",
    policy: {
      ...reviewPolicy,
      autonomy: 4,
      allowedRunnerProfiles: ["trigger-lineage-unused-profile"],
      selfMaintenance: { enabled: true },
    },
  });
  const manual = await postStatus("/api/triggers", {
    projectId: lineageProjectId,
    task: "implement",
    ticketRef: "TRIGGER-LINEAGE-MANUAL",
    prompt: `manual self-maintenance work ${secret}`,
    author: "alice",
    actor: { id: "alice", surface: "api" },
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    originKind: "manual",
    reason: `manual origin ${secret}`,
  });
  assert.equal(manual.status, 201);
  const manualTrigger = manual.body.trigger as Record<string, any>;
  const manualRun = manual.body.run as Record<string, any>;
  assert.equal(manualTrigger.origin?.kind, "manual");
  assert.equal(manualTrigger.origin?.source, "manual-create");
  assert.equal(manualTrigger.origin?.actorId, "alice");
  assert.equal(manualTrigger.origin?.selfMaintenance, false);
  assert.equal(manualTrigger.lineage?.rootTriggerId, manualTrigger.id);
  assert.equal(manualTrigger.lineage?.selfMaintenance, true);
  assert.equal(manualTrigger.lineage?.depth, 0);
  assert.equal(manualRun.origin?.kind, "manual");
  assert.equal(manualRun.lineage?.selfMaintenance, true);
  assert.equal(manualRun.lineage?.parentTriggerId, manualTrigger.id);
  assert(
    manualRun.lineage?.selfMaintenanceRunIds?.includes(manualRun.id),
  );
  assert.deepEqual(
    manualRun.lineage?.steps?.map((step: Record<string, any>) => step.kind),
    ["trigger", "run"],
  );
  assert(!JSON.stringify(manual.body.operation).includes(secret));
  assert(!JSON.stringify(manualTrigger).includes(secret));

  // A second derivation from that IntraCode-control Run is rejected as a
  // recursive self-maintenance chain and leaves no new Run, Trigger or runtime.
  const chainAttempt = await postStatus("/api/triggers", {
    projectId: lineageProjectId,
    task: "implement",
    ticketRef: "TRIGGER-LINEAGE-CHAIN",
    prompt: "automatic chained follow-up",
    author: "orchestrator",
    actor: { id: "orchestrator", surface: "api" },
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    originKind: "automation",
    sourceRunId: manualRun.id,
    sourceTriggerId: manualTrigger.id,
  });
  assert.equal(chainAttempt.status, 403);
  assert.equal(chainAttempt.body.reason, "recursive-self-maintenance-trigger");
  assert.equal(chainAttempt.body.lineage?.parentRunId, manualRun.id);
  assert(
    chainAttempt.body.lineage?.selfMaintenanceRunIds?.includes(manualRun.id),
  );
  const lineageRuns = (
    await client.get<Array<Record<string, any>>>("/api/runs")
  ).filter((run) => run.projectId === lineageProjectId);
  assert.equal(lineageRuns.length, 1);
  assert.equal(lineageRuns[0]?.id, manualRun.id);
  const lineageTriggers = await client.get<Array<Record<string, any>>>(
    `/api/triggers?projectId=${lineageProjectId}`,
  );
  assert.equal(lineageTriggers.length, 1);
  assert.equal(lineageTriggers[0]?.id, manualTrigger.id);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM runs WHERE project_id = '${lineageProjectId}' AND ticket_ref = 'TRIGGER-LINEAGE-CHAIN'`,
    ),
    "0",
  );

  const status = await client.get<Record<string, any>>("/api/status");
  const statusTrigger = (status.recentTriggers as Array<Record<string, any>>).find(
    (trigger) => trigger.id === manualTrigger.id,
  );
  assert(statusTrigger);
  assert.equal(statusTrigger.origin?.kind, "manual");
  assert(
    (status.triggerEvents as Array<Record<string, any>>).some(
      (event) =>
        event.type === "trigger.rejected" &&
        event.data?.reason === "recursive-self-maintenance-trigger",
    ),
  );
  const cliTriggers = cli("triggers");
  assert(cliTriggers.includes("recursive-self-maintenance-trigger"));
  assert(cliTriggers.includes("origem:manual/manual-create"));
  const cliTriggersJson = JSON.parse(cli("triggers", "--json")) as Array<
    Record<string, any>
  >;
  const cliManual = cliTriggersJson.find(
    (trigger) => trigger.id === manualTrigger.id,
  );
  assert(cliManual);
  assert.equal(cliManual.origin?.kind, "manual");
  assert.equal(cliManual.lineage?.rootTriggerId, manualTrigger.id);
  // This Run intentionally targets an unused Runner profile; cancel it so it
  // cannot hold the global queue head for later pilot scenarios.
  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE id = '${manualRun.id}'`,
  );
}
