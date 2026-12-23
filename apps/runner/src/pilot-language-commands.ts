import assert from "node:assert/strict";
import {
  cli,
  client,
  models,
  postStatus,
  psqlValue,
  sqlLiteral,
} from "./pilot-harness";
import type { PilotMcpClient } from "./pilot-mcp";

export async function verifyNaturalLanguageCommands(input: {
  fixtureRepo: string;
  mcp: PilotMcpClient;
}): Promise<void> {
  const { fixtureRepo, mcp } = input;
  const projectId = "fixture-natural-commands";
  const secret = "pilot-github-token";
  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["natural-commands-unused-profile"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "auto",
    },
  });

  const unknown = await postStatus("/api/commands", {
    projectId,
    command: `Organizar a reunião semanal usando ${secret}`,
    actor: { id: "operator-api", surface: "api" },
  });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.recognized, false);
  assert.equal(unknown.body.decision, "blocked");
  assert.equal(unknown.body.proposal, null);
  assert(!JSON.stringify(unknown.body).includes(secret));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE project_id = ${sqlLiteral(projectId)}`,
    ),
    "0",
  );

  const createCommandText =
    "Criar trigger para a task explore do ticket NL-COMMAND-1: inspecionar o repositório";
  const created = await postStatus("/api/commands", {
    projectId,
    command: createCommandText,
    actor: { id: "operator-api", surface: "api" },
  });
  assert.equal(created.status, 201);
  const createdBody = created.body as Record<string, any>;
  assert.equal(createdBody.status, "accepted");
  assert.equal(createdBody.decision, "accepted");
  assert.equal(createdBody.recognized, true);
  assert.equal(createdBody.proposal.kind, "create-trigger");
  assert.equal(createdBody.proposal.input.task, "explore");
  assert.equal(createdBody.proposal.input.ticketRef, "NL-COMMAND-1");
  assert.equal(createdBody.proposal.input.prompt, "inspecionar o repositório");
  assert.equal(createdBody.trigger.projectId, projectId);
  assert.equal(createdBody.run.ticketRef, "NL-COMMAND-1");
  assert.equal(createdBody.run.task, "explore");
  const createOperation = createdBody.operation as Record<string, any>;
  assert.equal(createOperation.kind, "create-trigger");
  assert.equal(createOperation.decision, "accepted");
  assert.deepEqual(createOperation.actor, {
    id: "operator-api",
    surface: "api",
  });
  assert.equal(createOperation.effectiveChoice, "create-trigger");
  assert.equal(createOperation.input.command, createCommandText);
  assert.equal(createOperation.result.status, "accepted");
  assert.equal(createOperation.result.runId, createdBody.runId);

  const pendingPause = await postStatus("/api/commands", {
    projectId,
    command: `Pausar implementações porque drenar fila usando ${secret}`,
    actor: { id: "operator-api", surface: "api" },
  });
  assert.equal(pendingPause.status, 428);
  assert.equal(pendingPause.body.decision, "requires-confirmation");
  assert.equal(pendingPause.body.proposal.kind, "pause-implementations");
  const pendingOperation = pendingPause.body.operation as Record<string, any>;
  assert.equal(pendingOperation.kind, "pause-implementations");
  assert.equal(pendingOperation.decision, "requires-confirmation");
  assert.equal(pendingOperation.effectiveChoice, "requires-confirmation");
  assert.equal(pendingOperation.input.reason, "drenar fila usando [redacted]");
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "auto",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(pendingOperation.id)} AND decision = 'requires-confirmation'`,
    ),
    "1",
  );
  const centerPending = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    centerPending.pendingDecisions.some(
      (decision: Record<string, any>) =>
        decision.kind === "operation-confirmation" &&
        decision.operationId === pendingOperation.id &&
        decision.operationKind === "pause-implementations" &&
        decision.reason === "confirmation required" &&
        decision.operation?.input?.reason === "drenar fila usando [redacted]",
    ),
  );

  const cliReject = cli([
    "command",
    `Rejeitar a decisão operation:${pendingOperation.id} porque aguardar revisão`,
    "--project",
    projectId,
    "--author",
    "operator-cli",
    "--json",
  ]);
  assert.equal(
    cliReject.status,
    0,
    `CLI natural language reject failed: ${cliReject.stderr}`,
  );
  const rejectedBody = JSON.parse(cliReject.stdout) as Record<string, any>;
  const rejectedOperation = rejectedBody.operation as Record<string, any>;
  assert.equal(rejectedOperation.kind, "reject-decision");
  assert.equal(rejectedOperation.decision, "accepted");
  assert.equal(rejectedOperation.effectiveChoice, "reject-decision");
  assert.deepEqual(rejectedOperation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(
    rejectedOperation.input.command,
    `Rejeitar a decisão operation:${pendingOperation.id} porque aguardar revisão`,
  );
  assert.equal(rejectedOperation.input.reason, "aguardar revisão");
  assert.equal(rejectedOperation.result.reason, "aguardar revisão");
  assert.equal(rejectedBody.targetOperationId, pendingOperation.id);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(pendingOperation.id)} AND decision = 'requires-confirmation'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "auto",
  );

  const pauseRecommendation = {
    source: "model/decisions#v1",
    choice: "rejected",
    rationale: `model prefers waiting ${secret}`,
    reasoning: "private chain of thought",
  };
  const paused = await postStatus("/api/decisions-center/actions", {
    projectId,
    command: `Pausar implementações porque drenar fila usando ${secret}`,
    actor: { id: "operator-web", surface: "web" },
    confirmation: { confirmed: true, by: "operator-web" },
    recommendation: pauseRecommendation,
  });
  assert.equal(
    paused.status,
    200,
    `central natural language pause failed: ${JSON.stringify(paused.body)}`,
  );
  const pausedBody = paused.body as Record<string, any>;
  assert.equal(pausedBody.status, "accepted");
  assert.equal(pausedBody.decision, "accepted");
  assert.equal(pausedBody.regime, "paused");
  const pauseOperation = pausedBody.operation as Record<string, any>;
  assert.equal(pauseOperation.kind, "pause-implementations");
  assert.equal(pauseOperation.decision, "accepted");
  assert.deepEqual(pauseOperation.actor, {
    id: "operator-web",
    surface: "web",
  });
  assert.equal(
    pauseOperation.input.command,
    "Pausar implementações porque drenar fila usando [redacted]",
  );
  assert.equal(pauseOperation.input.reason, "drenar fila usando [redacted]");
  assert.equal(pauseOperation.effectiveChoice, "pause-implementations");
  assert.equal(pauseOperation.recommendation.choice, "rejected");
  assert.equal(
    pauseOperation.recommendation.rationale,
    "model prefers waiting [redacted]",
  );
  assert.equal(pauseOperation.recommendation.reasoning, undefined);
  assert.notEqual(
    pauseOperation.effectiveChoice,
    pauseOperation.recommendation.choice,
  );
  assert(!JSON.stringify(pausedBody).includes(secret));
  assert(!JSON.stringify(pauseOperation).includes("private chain of thought"));
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "paused",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(pauseOperation.id)} AND actor->>'surface' = 'web' AND decision = 'accepted'`,
    ),
    "1",
  );

  const cliResume = cli([
    "command",
    `Retomar implementações porque fila drenada usando ${secret}`,
    "--project",
    projectId,
    "--author",
    "operator-cli",
    "--confirm",
    "--json",
  ]);
  assert.equal(
    cliResume.status,
    0,
    `CLI natural language resume failed: ${cliResume.stderr}`,
  );
  assert(!cliResume.stdout.includes(secret));
  const resumedBody = JSON.parse(cliResume.stdout) as Record<string, any>;
  assert.equal(resumedBody.status, "accepted");
  assert.equal(resumedBody.regime, "open");
  const resumeOperation = resumedBody.operation as Record<string, any>;
  assert.equal(resumeOperation.kind, "resume-implementations");
  assert.equal(resumeOperation.decision, "accepted");
  assert.equal(resumeOperation.effectiveChoice, "resume-implementations");
  assert.deepEqual(resumeOperation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(resumeOperation.input.reason, "fila drenada usando [redacted]");
  assert.equal(
    resumeOperation.input.command,
    "Retomar implementações porque fila drenada usando [redacted]",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "active",
  );

  const blockedRecommendation = {
    source: "model/decisions#v1",
    choice: "accepted",
    rationale: `model approves integration ${secret}`,
    reasoning: "hidden model reasoning",
  };
  const blockedIntegration = await postStatus("/api/commands", {
    projectId,
    command:
      "Autorizar integração do run run-command-93 em dev porque validação atual",
    actor: { id: "operator-api", surface: "api" },
    confirmation: { confirmed: true, by: "operator-api" },
    recommendation: blockedRecommendation,
  });
  assert.equal(blockedIntegration.status, 403);
  const blockedBody = blockedIntegration.body as Record<string, any>;
  assert.equal(blockedBody.decision, "blocked");
  assert(String(blockedBody.error).includes("insufficient autonomy"));
  const blockedOperation = blockedBody.operation as Record<string, any>;
  assert.equal(blockedOperation.kind, "authorize-integration");
  assert.equal(blockedOperation.decision, "blocked");
  assert.equal(blockedOperation.effectiveChoice, "blocked");
  assert.equal(blockedOperation.input.runId, "run-command-93");
  assert.equal(
    blockedOperation.input.command,
    "Autorizar integração do run run-command-93 em dev porque validação atual",
  );
  assert.equal(blockedOperation.recommendation.source, "model/decisions#v1");
  assert.equal(blockedOperation.recommendation.choice, "accepted");
  assert.equal(
    blockedOperation.recommendation.rationale,
    "model approves integration [redacted]",
  );
  assert.equal(blockedOperation.recommendation.reasoning, undefined);
  assert.notEqual(
    blockedOperation.effectiveChoice,
    blockedOperation.recommendation.choice,
  );
  assert(Array.isArray(blockedOperation.policies));
  assert(
    blockedOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "autonomy" && entry.ok === false,
    ),
  );
  assert.equal(blockedOperation.alternatives.length, 3);
  assert.equal(
    blockedOperation.alternatives.find(
      (entry: Record<string, any>) => entry.selected === true,
    )?.option,
    "blocked",
  );
  assert.equal(blockedOperation.result.status, "blocked");
  assert(!JSON.stringify(blockedBody).includes(secret));
  assert(!JSON.stringify(blockedOperation).includes("hidden model reasoning"));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(blockedOperation.id)} AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "active",
  );

  const promotion = await postStatus("/api/commands", {
    projectId,
    command: "Promover dev para main porque release aprovada",
    actor: { id: "operator-api", surface: "api" },
    confirmation: { confirmed: true, by: "operator-api" },
  });
  assert.equal(promotion.status, 403);
  const promotionOperation = promotion.body.operation as Record<string, any>;
  assert.equal(promotionOperation.kind, "promote-dev-to-main");
  assert.equal(promotionOperation.decision, "blocked");
  assert.equal(promotionOperation.effectiveChoice, "blocked");
  assert(String(promotion.body.error).includes("never automated"));

  const center = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    !center.pendingDecisions.some(
      (decision: Record<string, any>) =>
        decision.operationId === pendingOperation.id,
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
  const centerText = JSON.stringify(center);
  assert(!centerText.includes(secret));
  assert(!centerText.includes("private chain of thought"));
  assert(!centerText.includes("hidden model reasoning"));

  const apiOperations = await client.get<Array<Record<string, any>>>(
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
  assert.equal(cliOperations.length, apiOperations.length);
  for (const operationId of [
    createOperation.id,
    pendingOperation.id,
    rejectedOperation.id,
    pauseOperation.id,
    resumeOperation.id,
    blockedOperation.id,
    promotionOperation.id,
  ]) {
    assert(
      apiOperations.some((operation) => operation.id === operationId),
      `missing audited operation ${operationId}`,
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'id' = ${sqlLiteral(operationId)}`,
      ),
      "1",
    );
  }
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.project_id = ${sqlLiteral(projectId)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%' OR row_to_json(o)::text LIKE '%hidden model reasoning%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'projectId' = ${sqlLiteral(projectId)} AND (data::text LIKE '%pilot-github-token%' OR data::text LIKE '%private chain of thought%' OR data::text LIKE '%hidden model reasoning%')`,
    ),
    "0",
  );

  // Natural-language commands through the MCP fixture keep the same proposal,
  // confirmation and sanitized audit contract, and MCP reads match the API.
  const mcpPauseCommand = `Pausar implementações porque drenar fila via MCP usando ${secret}`;
  const mcpPendingPause = await mcp.callTool("natural_language_command", {
    projectId,
    command: mcpPauseCommand,
    actor: { id: "operator-mcp", surface: "api" },
  });
  assert.equal(mcpPendingPause.isError, true);
  assert.equal(mcpPendingPause.payload.decision, "requires-confirmation");
  assert.equal(mcpPendingPause.payload.recognized, true);
  assert.equal(mcpPendingPause.payload.proposal.kind, "pause-implementations");
  const mcpPendingOperation = mcpPendingPause.payload.operation as Record<
    string,
    any
  >;
  assert.equal(mcpPendingOperation.kind, "pause-implementations");
  assert.equal(mcpPendingOperation.decision, "requires-confirmation");
  assert.deepEqual(mcpPendingOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpPendingOperation.input.command,
    "Pausar implementações porque drenar fila via MCP usando [redacted]",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "active",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpPendingOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'requires-confirmation'`,
    ),
    "1",
  );
  assert(!JSON.stringify(mcpPendingPause.payload).includes(secret));

  const mcpPauseRecommendation = {
    source: "model/decisions#v1",
    choice: "accepted",
    rationale: `mcp model approves pause ${secret}`,
    reasoning: "private chain of thought",
  };
  const mcpPaused = await mcp.callTool("natural_language_command", {
    projectId,
    command: mcpPauseCommand,
    actor: { id: "operator-mcp", surface: "api" },
    confirmation: { confirmed: true, by: "operator-mcp" },
    recommendation: mcpPauseRecommendation,
  });
  assert.equal(mcpPaused.isError, false);
  assert.equal(mcpPaused.payload.status, "accepted");
  assert.equal(mcpPaused.payload.decision, "accepted");
  assert.equal(mcpPaused.payload.regime, "paused");
  const mcpPausedOperation = mcpPaused.payload.operation as Record<string, any>;
  assert.equal(mcpPausedOperation.kind, "pause-implementations");
  assert.equal(mcpPausedOperation.decision, "accepted");
  assert.equal(mcpPausedOperation.effectiveChoice, "pause-implementations");
  assert.deepEqual(mcpPausedOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpPausedOperation.input.command,
    "Pausar implementações porque drenar fila via MCP usando [redacted]",
  );
  assert(mcpPausedOperation.input.reason.includes("[redacted]"));
  assert.equal(mcpPausedOperation.recommendation.choice, "accepted");
  assert.equal(
    mcpPausedOperation.recommendation.rationale,
    "mcp model approves pause [redacted]",
  );
  assert.equal(mcpPausedOperation.recommendation.reasoning, undefined);
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "paused",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpPausedOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'accepted'`,
    ),
    "1",
  );
  assert(!JSON.stringify(mcpPaused.payload).includes(secret));
  assert(
    !JSON.stringify(mcpPaused.payload).includes("private chain of thought"),
  );

  const mcpResumeCommand = `Retomar implementações porque fila drenada via MCP usando ${secret}`;
  const mcpResumed = await mcp.callTool("natural_language_command", {
    projectId,
    command: mcpResumeCommand,
    actor: { id: "operator-mcp", surface: "api" },
    confirmation: { confirmed: true, by: "operator-mcp" },
  });
  assert.equal(mcpResumed.isError, false);
  assert.equal(mcpResumed.payload.status, "accepted");
  assert.equal(mcpResumed.payload.regime, "open");
  const mcpResumedOperation = mcpResumed.payload.operation as Record<
    string,
    any
  >;
  assert.equal(mcpResumedOperation.kind, "resume-implementations");
  assert.equal(mcpResumedOperation.decision, "accepted");
  assert.equal(mcpResumedOperation.effectiveChoice, "resume-implementations");
  assert.deepEqual(mcpResumedOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpResumedOperation.input.command,
    "Retomar implementações porque fila drenada via MCP usando [redacted]",
  );
  assert.equal(
    psqlValue(
      `SELECT policy->>'implementationPauseMode' FROM projects WHERE id = ${sqlLiteral(projectId)}`,
    ),
    "active",
  );

  const mcpCreateCommand = `Criar trigger para a task explore do ticket NL-MCP-1: inspecionar via MCP usando ${secret}`;
  const mcpCreated = await mcp.callTool("natural_language_command", {
    projectId,
    command: mcpCreateCommand,
    actor: { id: "operator-mcp", surface: "api" },
  });
  assert.equal(mcpCreated.isError, false);
  assert.equal(mcpCreated.payload.status, "accepted");
  assert.equal(mcpCreated.payload.decision, "accepted");
  assert.equal(mcpCreated.payload.recognized, true);
  assert.equal(mcpCreated.payload.proposal.kind, "create-trigger");
  assert.equal(mcpCreated.payload.run.ticketRef, "NL-MCP-1");
  assert.equal(mcpCreated.payload.run.task, "explore");
  const mcpCreatedOperation = mcpCreated.payload.operation as Record<
    string,
    any
  >;
  assert.equal(mcpCreatedOperation.kind, "create-trigger");
  assert.equal(mcpCreatedOperation.decision, "accepted");
  assert.equal(mcpCreatedOperation.effectiveChoice, "create-trigger");
  assert.deepEqual(mcpCreatedOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(
    mcpCreatedOperation.input.command,
    "Criar trigger para a task explore do ticket NL-MCP-1: inspecionar via MCP usando [redacted]",
  );
  assert(!JSON.stringify(mcpCreated.payload).includes(secret));

  const apiOperationsForCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  const mcpCenterResult = await mcp.callTool("get_decisions_center", {
    projectId,
  });
  assert.equal(mcpCenterResult.isError, false);
  const normalizeCenter = (center: Record<string, any>) => {
    const { generatedAt: _generatedAt, queues, queueRegimes, ...rest } = center;
    return {
      ...rest,
      queues: (queues ?? []).map(
        ({ updatedAt: _updatedAt, ...queue }: Record<string, any>) => queue,
      ),
      queueRegimes: (queueRegimes ?? []).map(
        ({ updatedAt: _updatedAt, ...regime }: Record<string, any>) => regime,
      ),
    };
  };
  assert.deepEqual(
    normalizeCenter(mcpCenterResult.payload),
    normalizeCenter(apiOperationsForCenter),
  );

  const apiOperationsForList = await client.get<Array<Record<string, any>>>(
    `/api/operations?projectId=${projectId}`,
  );
  const mcpOperationsResult = await mcp.callTool("list_operations", {
    projectId,
  });
  assert.equal(mcpOperationsResult.isError, false);
  assert.deepEqual(mcpOperationsResult.payload, apiOperationsForList);
  assert(
    mcpOperationsResult.payload.some(
      (operation: Record<string, any>) =>
        operation.id === mcpCreatedOperation.id &&
        operation.actor.surface === "mcp",
    ),
  );
  const mcpOperationDetail = await mcp.callTool("get_operation", {
    operationId: mcpCreatedOperation.id,
  });
  assert.equal(mcpOperationDetail.isError, false);
  const apiOperationDetail = await client.get<Record<string, any>>(
    `/api/operations/${mcpCreatedOperation.id}`,
  );
  assert.deepEqual(mcpOperationDetail.payload, apiOperationDetail);

  for (const operationId of [
    mcpPendingOperation.id,
    mcpPausedOperation.id,
    mcpResumedOperation.id,
    mcpCreatedOperation.id,
  ]) {
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'id' = ${sqlLiteral(operationId)}`,
      ),
      "1",
    );
  }
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.project_id = ${sqlLiteral(projectId)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%' OR row_to_json(o)::text LIKE '%hidden model reasoning%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'projectId' = ${sqlLiteral(projectId)} AND (data::text LIKE '%pilot-github-token%' OR data::text LIKE '%private chain of thought%' OR data::text LIKE '%hidden model reasoning%')`,
    ),
    "0",
  );
}
