import assert from "node:assert/strict";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  context,
  create,
  detail,
  ensureHealthyRunner,
  models,
  postStatus,
  psql,
  psqlValue,
  rawArtifact,
  type RunView,
  sqlLiteral,
  status,
} from "./pilot-harness";
import type { PilotMcpClient } from "./pilot-mcp";

export async function verifyHumanDecisions(input: {
  fixtureRepo: string;
  mcp: PilotMcpClient;
}): Promise<void> {
  const { fixtureRepo, mcp } = input;
  const secret = "pilot-github-token";
  const projectId = "fixture-human-decisions";
  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["human-decisions-profile"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "active",
    },
  });
  await ensureHealthyRunner("human-decisions-runner", {
    profile: "human-decisions-profile",
    tasks: ["explore"],
    host: "human-decisions-host",
    reconciled: true,
  });

  const run = await create("HUMAN-DEC-1", "explore", 1, {
    projectId,
    prompt: "inspect the human decision fixture",
    priority: 1000,
  });
  const offer = await claimOffer("human-decisions-runner");
  assert.equal(offer?.run.id, run.id);
  const confirmed = await confirmOffer(
    "human-decisions-runner",
    offer!.offer.id,
  );
  assert.equal(confirmed.run.id, run.id);
  const fencingToken = confirmed.run.fencingToken;
  for (const kind of ["report", "run-summary"]) {
    const uploaded = await rawArtifact(
      run.id,
      "human-decisions-runner",
      kind,
      fencingToken,
    );
    assert.equal(uploaded.status, 201);
  }
  const blockedStatus = await postStatus(`/api/runs/${run.id}/status`, {
    runnerId: "human-decisions-runner",
    fencingToken,
    status: "blocked",
    error: `human decision required ${secret}`,
    result: {
      reason: "human-decision",
      reasoning: "private chain of thought",
    },
  });
  assert.equal(
    blockedStatus.status,
    200,
    `human decision blocked status failed: ${JSON.stringify(blockedStatus.body)}`,
  );
  await status(run.id, "blocked");
  const blockedDetail = await detail(run.id);
  const blockedContext = await context(run.id);
  assert.equal(blockedContext.available, true);
  const blockedRunBefore = blockedDetail.run;
  const blockedArtifactsBefore = blockedDetail.artifacts;
  const blockedEventsBefore = blockedDetail.events;
  const runsBefore = (await client.get<RunView[]>(`/api/runs`)).filter(
    (entry) => entry.projectId === projectId,
  ).length;

  const missingReason = await postStatus("/api/operations", {
    kind: "respond-to-blocked",
    input: { runId: run.id, content: { summary: "missing reason" } },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(missingReason.status, 400);
  assert.equal(missingReason.body.decision, "blocked");
  const freeText = await postStatus("/api/operations", {
    kind: "respond-to-blocked",
    input: { runId: run.id, reason: "free text", content: "free text body" },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(freeText.status, 400);
  assert.equal(freeText.body.operation.decision, "blocked");

  const httpReason = `operator answer ${secret}`;
  const httpContent = {
    summary: `Continue ${secret}`,
    checks: ["read report"],
    reasoning: "private chain of thought",
  };
  const httpResponse = await postStatus("/api/operations", {
    kind: "respond-to-blocked",
    input: { runId: run.id, reason: httpReason, content: httpContent },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(
    httpResponse.status,
    201,
    `HTTP human response failed: ${JSON.stringify(httpResponse.body)}`,
  );
  const httpOperation = httpResponse.body.operation as Record<string, any>;
  const httpRun = httpResponse.body.run as RunView;
  assert.equal(httpOperation.kind, "respond-to-blocked");
  assert.equal(httpOperation.decision, "accepted");
  assert.deepEqual(httpOperation.actor, {
    id: "operator-http",
    surface: "api",
  });
  assert.equal(httpOperation.effectiveChoice, "respond-to-blocked");
  assert.equal(httpOperation.input.reason, "operator answer [redacted]");
  assert.equal(httpOperation.input.content.summary, "Continue [redacted]");
  assert.equal(httpOperation.input.content.reasoning, undefined);
  assert.notEqual(httpRun.id, run.id);
  assert.equal(httpRun.previousRunId, run.id);
  assert.equal(httpRun.lineageKind, "human-response");
  assert(
    httpRun.prompt.startsWith(
      `${blockedRunBefore.prompt}\n\nHuman response:\n`,
    ),
  );
  assert(httpRun.prompt.includes("Continue [redacted]"));
  assert(!httpRun.prompt.includes(secret));
  assert(!httpRun.prompt.includes("private chain of thought"));
  assert.equal(httpOperation.result.status, "accepted");
  assert.equal(httpOperation.result.runId, httpRun.id);
  assert.equal(httpOperation.result.previousRunId, run.id);
  assert.equal(httpOperation.result.deduplicated, false);
  const triggersAfterHttp = await client.get<Array<Record<string, any>>>(
    `/api/triggers?projectId=${projectId}`,
  );
  assert.equal(triggersAfterHttp.length, 2);
  assert.equal(
    triggersAfterHttp.filter((trigger) => trigger.eventType === "manual")
      .length,
    1,
  );
  const responseTrigger = triggersAfterHttp.find(
    (trigger) => trigger.id === httpResponse.body.operation.triggerId,
  );
  assert(responseTrigger);
  assert.equal(responseTrigger.eventType, "response");
  assert.equal(responseTrigger.runId, httpRun.id);
  assert.equal(
    triggersAfterHttp.filter((trigger) => trigger.eventType === "response")
      .length,
    1,
  );

  const centralRepeat = await postStatus("/api/decisions-center/actions", {
    kind: "respond-to-blocked",
    input: { runId: run.id, reason: httpReason, content: httpContent },
    actor: { id: "operator-web", surface: "web" },
  });
  assert.equal(centralRepeat.status, 200);
  assert.equal(centralRepeat.body.status, "deduplicated");
  assert.equal(centralRepeat.body.runId, httpRun.id);
  assert.equal(
    centralRepeat.body.triggerId,
    httpResponse.body.operation.triggerId,
  );
  assert.equal(
    centralRepeat.body.operation.effectiveChoice,
    "deduplicate-human-response",
  );
  assert.equal(centralRepeat.body.operation.actor.surface, "web");
  assert.equal(centralRepeat.body.operation.result.deduplicated, true);
  assert.equal(
    (await client.get<RunView[]>(`/api/runs`)).filter(
      (entry) => entry.projectId === projectId,
    ).length,
    runsBefore + 1,
  );
  const triggersAfterRepeat = await client.get<Array<Record<string, any>>>(
    `/api/triggers?projectId=${projectId}`,
  );
  assert.equal(triggersAfterRepeat.length, 2);
  assert.equal(
    triggersAfterRepeat.filter((trigger) => trigger.eventType === "manual")
      .length,
    1,
  );
  assert.equal(
    triggersAfterRepeat.filter((trigger) => trigger.eventType === "response")
      .length,
    1,
  );
  const repeatedResponseTrigger = triggersAfterRepeat.find(
    (trigger) => trigger.eventType === "response",
  );
  assert.equal(
    repeatedResponseTrigger?.id,
    httpResponse.body.operation.triggerId,
  );
  assert.equal(repeatedResponseTrigger?.runId, httpRun.id);

  // The first successor is now finished so a different structured response may
  // open a new lineage while the same identity still deduplicates to it.
  psql(
    `UPDATE runs SET status = 'cancelled', error = 'fixture human response closed', finished_at = now() WHERE id = ${sqlLiteral(httpRun.id)}`,
  );

  const cliContent = {
    summary: "CLI structured response",
    fields: { followUp: "verify-artifacts" },
  };
  const cliRespond = cli([
    "run",
    "respond",
    run.id,
    "--reason",
    `cli reason ${secret}`,
    "--content",
    JSON.stringify(cliContent),
    "--author",
    "operator-cli",
    "--json",
  ]);
  assert.equal(
    cliRespond.status,
    0,
    `CLI human response failed: ${cliRespond.stderr}`,
  );
  const cliResponseBody = JSON.parse(cliRespond.stdout) as Record<string, any>;
  const cliResponseOperation = cliResponseBody.operation as Record<string, any>;
  const cliResponseRun = cliResponseBody.run as Record<string, any>;
  assert.equal(cliResponseOperation.kind, "respond-to-blocked");
  assert.equal(cliResponseOperation.decision, "accepted");
  assert.deepEqual(cliResponseOperation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(cliResponseOperation.input.reason, "cli reason [redacted]");
  assert.equal(
    cliResponseOperation.input.content.summary,
    "CLI structured response",
  );
  assert.equal(cliResponseRun.previousRunId, run.id);
  assert.equal(cliResponseRun.lineageKind, "human-response");
  assert(cliResponseRun.prompt.includes("CLI structured response"));
  assert(!JSON.stringify(cliResponseBody).includes(secret));

  // Close the CLI successor too so the MCP replay deduplicates to the original
  // response trigger instead of conflicting with an active successor.
  psql(
    `UPDATE runs SET status = 'cancelled', error = 'fixture human response closed', finished_at = now() WHERE id = ${sqlLiteral(cliResponseRun.id)}`,
  );

  const mcpRespond = await mcp.callTool("respond_to_blocked", {
    actor: { id: "operator-mcp", surface: "api" },
    input: {
      runId: run.id,
      reason: httpReason,
      content: httpContent,
    },
  });
  assert.equal(mcpRespond.isError, false);
  const mcpResponseBody = mcpRespond.payload;
  assert.equal(mcpResponseBody.status, "deduplicated");
  assert.equal(mcpResponseBody.runId, httpRun.id);
  assert.equal(
    mcpResponseBody.triggerId,
    httpResponse.body.operation.triggerId,
  );
  const mcpResponseOperation = mcpResponseBody.operation as Record<string, any>;
  assert.equal(mcpResponseOperation.kind, "respond-to-blocked");
  assert.equal(mcpResponseOperation.decision, "accepted");
  assert.equal(
    mcpResponseOperation.effectiveChoice,
    "deduplicate-human-response",
  );
  assert.deepEqual(mcpResponseOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(mcpResponseOperation.input.reason, "operator answer [redacted]");
  assert.equal(
    mcpResponseOperation.input.content.summary,
    "Continue [redacted]",
  );
  assert.equal(mcpResponseOperation.input.content.reasoning, undefined);
  assert.equal(mcpResponseOperation.result.status, "deduplicated");
  assert.equal(mcpResponseOperation.result.runId, httpRun.id);
  assert.equal(mcpResponseOperation.result.previousRunId, run.id);
  assert.equal(mcpResponseOperation.result.deduplicated, true);
  assert.notEqual(
    mcpResponseOperation.effectiveChoice,
    httpOperation.effectiveChoice,
  );
  assert.deepEqual(
    mcpResponseOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    httpOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert(!JSON.stringify(mcpResponseBody).includes(secret));
  assert(!JSON.stringify(mcpResponseBody).includes("private chain of thought"));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpResponseOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'accepted' AND effective_choice = 'deduplicate-human-response'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpResponseOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );

  const retry = await postStatus("/api/operations", {
    kind: "retry-blocked-run",
    input: { runId: run.id, reason: `retry ${secret}` },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(retry.status, 201);
  const retryRun = retry.body.run as Record<string, any>;
  const retryOperation = retry.body.operation as Record<string, any>;
  assert.notEqual(retryRun.id, run.id);
  assert.equal(retryRun.previousRunId, run.id);
  assert.equal(retryRun.lineageKind, "retry");
  assert.equal(retryRun.prompt, blockedRunBefore.prompt);
  assert.equal(retryOperation.kind, "retry-blocked-run");
  assert.equal(retryOperation.decision, "accepted");
  assert.equal(retryOperation.effectiveChoice, "retry-blocked-run");
  assert.equal(retryOperation.result.status, "accepted");
  assert.equal(retryOperation.result.deduplicated, false);
  const retryRepeat = await postStatus("/api/decisions-center/actions", {
    kind: "retry-blocked-run",
    input: { runId: run.id },
    actor: { id: "operator-web", surface: "web" },
  });
  assert.equal(retryRepeat.status, 200);
  assert.equal(retryRepeat.body.status, "deduplicated");
  assert.equal(retryRepeat.body.runId, retryRun.id);
  assert.equal(retryRepeat.body.operation.effectiveChoice, "deduplicate-retry");
  assert.equal(
    (await client.get<RunView[]>(`/api/runs`)).filter(
      (entry) => entry.projectId === projectId,
    ).length,
    runsBefore + 3,
  );

  const [concurrentRespondA, concurrentRespondB] = await Promise.all([
    postStatus("/api/operations", {
      kind: "respond-to-blocked",
      input: {
        runId: run.id,
        reason: "concurrent response",
        content: { summary: "concurrent response" },
      },
      actor: { id: "operator-a", surface: "api" },
    }),
    postStatus("/api/operations", {
      kind: "respond-to-blocked",
      input: {
        runId: run.id,
        reason: "concurrent response",
        content: { summary: "concurrent response" },
      },
      actor: { id: "operator-b", surface: "api" },
    }),
  ]);
  assert.deepEqual(
    [concurrentRespondA.status, concurrentRespondB.status].sort(),
    [200, 201],
  );
  assert.equal(concurrentRespondA.body.runId, concurrentRespondB.body.runId);
  assert.equal(
    concurrentRespondA.body.triggerId,
    concurrentRespondB.body.triggerId,
  );
  assert.deepEqual(
    [
      concurrentRespondA.body.operation.effectiveChoice,
      concurrentRespondB.body.operation.effectiveChoice,
    ].sort(),
    ["deduplicate-human-response", "respond-to-blocked"],
  );
  assert.equal(
    (await client.get<RunView[]>(`/api/runs`)).filter(
      (entry) => entry.projectId === projectId,
    ).length,
    runsBefore + 4,
  );

  const blockedAfter = await detail(run.id);
  assert.equal(blockedAfter.run.status, "blocked");
  assert.equal(blockedAfter.run.prompt, blockedRunBefore.prompt);
  assert.deepEqual(blockedAfter.run.result, blockedRunBefore.result);
  assert.equal(blockedAfter.run.finishedAt, blockedRunBefore.finishedAt);
  assert.deepEqual(blockedAfter.artifacts, blockedArtifactsBefore);
  assert.deepEqual(blockedAfter.events, blockedEventsBefore);
  assert.equal((await context(run.id)).checksum, blockedContext.checksum);

  const pendingFor = async (reason: string) => {
    const pending = await postStatus("/api/operations", {
      kind: "pause-implementations",
      projectId,
      input: { reason },
      actor: { id: "operator-http", surface: "api" },
    });
    assert.equal(pending.status, 428);
    assert.equal(pending.body.decision, "requires-confirmation");
    return pending.body.operation as Record<string, any>;
  };
  const pendingApprove = await pendingFor(`pause ${secret}`);
  const approvalRecommended = {
    source: "model/decisions#v1",
    choice: "rejected",
    rationale: `model disagrees ${secret}`,
  };
  const approved = await postStatus("/api/decisions-center/actions", {
    kind: "approve-decision",
    input: {
      decisionId: `operation:${pendingApprove.id}`,
      reason: `approve ${secret}`,
    },
    actor: { id: "operator-web", surface: "web" },
    recommendation: approvalRecommended,
  });
  assert.equal(approved.status, 201);
  const approvalOperation = approved.body.operation as Record<string, any>;
  assert.equal(approvalOperation.kind, "approve-decision");
  assert.equal(approvalOperation.decision, "accepted");
  assert.equal(approvalOperation.effectiveChoice, "approve-decision");
  assert.equal(approvalOperation.recommendation.choice, "rejected");
  assert.equal(approvalOperation.result.choice, "approved");
  assert.equal(approvalOperation.result.targetOperationId, pendingApprove.id);
  assert.equal(approvalOperation.input.reason, "approve [redacted]");
  assert(!JSON.stringify(approvalOperation).includes(secret));
  const approveRepeat = await postStatus("/api/operations", {
    kind: "approve-decision",
    input: {
      decisionId: `operation:${pendingApprove.id}`,
      reason: "again",
    },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(approveRepeat.status, 409);

  const pendingReject = await pendingFor(`pause reject ${secret}`);
  const rejectionRecommended = {
    source: "model/decisions#v1",
    choice: "accepted",
  };
  const cliReject = cli([
    "decision",
    "reject",
    `operation:${pendingReject.id}`,
    "--reason",
    `reject ${secret}`,
    "--recommendation",
    JSON.stringify(rejectionRecommended),
    "--author",
    "operator-cli",
    "--json",
  ]);
  assert.equal(
    cliReject.status,
    0,
    `CLI reject decision failed: ${cliReject.stderr}`,
  );
  const rejected = JSON.parse(cliReject.stdout) as Record<string, any>;
  const rejectionOperation = rejected.operation as Record<string, any>;
  assert.equal(rejectionOperation.kind, "reject-decision");
  assert.equal(rejectionOperation.decision, "accepted");
  assert.equal(rejectionOperation.effectiveChoice, "reject-decision");
  assert.notEqual(
    rejectionOperation.effectiveChoice,
    rejectionOperation.recommendation.choice,
  );
  assert.equal(rejectionOperation.result.choice, "rejected");
  assert.equal(rejectionOperation.result.targetOperationId, pendingReject.id);
  assert.deepEqual(rejectionOperation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert(!JSON.stringify(rejectionOperation).includes(secret));

  const pendingCancel = await pendingFor(`pause cancel ${secret}`);
  const cancelUnconfirmed = await postStatus("/api/operations", {
    kind: "cancel-operation",
    input: {
      operationId: pendingCancel.id,
      reason: `cancel ${secret}`,
    },
    actor: { id: "operator-http", surface: "api" },
  });
  assert.equal(cancelUnconfirmed.status, 428);
  assert.equal(cancelUnconfirmed.body.decision, "requires-confirmation");
  const cancelRecommendation = {
    source: "model/decisions#v1",
    choice: "accepted",
  };
  const cliCancel = cli([
    "operation",
    "cancel",
    pendingCancel.id,
    "--reason",
    `cancel confirmed ${secret}`,
    "--confirm",
    "--recommendation",
    JSON.stringify(cancelRecommendation),
    "--author",
    "operator-cli",
    "--json",
  ]);
  assert.equal(
    cliCancel.status,
    0,
    `CLI cancel operation failed: ${cliCancel.stderr}`,
  );
  const cancelled = JSON.parse(cliCancel.stdout) as Record<string, any>;
  const cancelOperation = cancelled.operation as Record<string, any>;
  assert.equal(cancelOperation.kind, "cancel-operation");
  assert.equal(cancelOperation.decision, "accepted");
  assert.equal(cancelOperation.effectiveChoice, "cancel-operation");
  assert.notEqual(
    cancelOperation.effectiveChoice,
    cancelOperation.recommendation.choice,
  );
  assert.equal(cancelOperation.result.cancelled, true);
  assert.equal(cancelOperation.result.choice, "cancelled");
  assert.equal(cancelOperation.result.targetOperationId, pendingCancel.id);
  assert(!JSON.stringify(cancelOperation).includes(secret));
  const cancelledTarget = await client.get<Record<string, any>>(
    `/api/operations/${pendingCancel.id}`,
  );
  assert.equal(cancelledTarget.decision, "requires-confirmation");
  assert.equal(cancelledTarget.result.status, "requires-confirmation");

  const center = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  for (const resolved of [
    pendingApprove.id,
    pendingReject.id,
    pendingCancel.id,
  ]) {
    assert(
      !center.pendingDecisions.some(
        (decision: Record<string, any>) => decision.operationId === resolved,
      ),
    );
  }
  assert(
    center.approvals.some(
      (approval: Record<string, any>) =>
        approval.kind === "approve-decision" &&
        approval.status === "approved" &&
        approval.effectiveChoice === "approve-decision",
    ),
  );
  assert(
    center.approvals.some(
      (approval: Record<string, any>) =>
        approval.kind === "reject-decision" &&
        approval.status === "rejected" &&
        approval.effectiveChoice === "reject-decision",
    ),
  );
  assert(
    center.approvals.some(
      (approval: Record<string, any>) =>
        approval.kind === "cancel-operation" &&
        approval.status === "cancelled" &&
        approval.effectiveChoice === "cancel-operation",
    ),
  );
  const centerText = JSON.stringify(center);
  assert(!centerText.includes(secret));
  assert(!centerText.includes("private chain of thought"));

  const auditOperations = await client.get<Array<Record<string, any>>>(
    `/api/operations?projectId=${projectId}`,
  );
  const cliOperationsResult = cli([
    "operations",
    "--project",
    projectId,
    "--json",
  ]);
  assert.equal(cliOperationsResult.status, 0);
  const cliOperations = JSON.parse(cliOperationsResult.stdout) as Array<
    Record<string, any>
  >;
  assert.equal(cliOperations.length, auditOperations.length);
  for (const kind of [
    "respond-to-blocked",
    "retry-blocked-run",
    "approve-decision",
    "reject-decision",
    "cancel-operation",
  ]) {
    assert(auditOperations.some((operation) => operation.kind === kind));
  }
  const operationIds = [
    httpOperation.id,
    cliResponseOperation.id,
    mcpResponseOperation.id,
    retryOperation.id,
    approvalOperation.id,
    rejectionOperation.id,
    cancelOperation.id,
  ];
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.project_id = ${sqlLiteral(projectId)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'projectId' = ${sqlLiteral(projectId)} AND (data::text LIKE '%pilot-github-token%' OR data::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  for (const operationId of operationIds) {
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(operationId)}`,
      ),
      "1",
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'id' = ${sqlLiteral(operationId)}`,
      ),
      "1",
    );
  }
}
