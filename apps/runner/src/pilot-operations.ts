import assert from "node:assert/strict";
import {
  cli,
  client,
  detail,
  models,
  postStatus,
  psqlValue,
  sqlLiteral,
  url,
} from "./pilot-harness";
import type { PilotMcpClient } from "./pilot-mcp";

export async function verifyStructuredOperations(input: {
  fixtureRepo: string;
  mcp: PilotMcpClient;
}): Promise<void> {
  const { fixtureRepo, mcp } = input;
  const secret = "pilot-github-token";
  await client.post("/api/projects", {
    id: "fixture-operations",
    name: "fixture-operations",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 1,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["operations-unused-profile"],
      allowedChangeNatures: ["read", "write"],
      autonomyByBranch: { dev: 1, main: 0 },
      autonomyByChangeNature: { read: 0, write: 1 },
    },
  });
  await client.post("/api/projects", {
    id: "fixture-operations-blocked",
    name: "fixture-operations-blocked",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["operations-unused-profile"],
    },
  });

  const apiCreated = await postStatus("/api/triggers", {
    projectId: "fixture-operations",
    task: "explore",
    ticketRef: "OPS-API",
    prompt: `inspect ${secret} safely`,
    author: "operator-api",
    actor: { id: "operator-api", surface: "api" },
    priority: 10,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    reason: "ticket #89 API check",
    reasoning: "private chain of thought",
  });
  assert.equal(apiCreated.status, 201);
  const apiBody = apiCreated.body as Record<string, any>;
  assert.equal(apiBody.status, "accepted");
  assert.equal(apiBody.decision, "accepted");
  assert.equal(apiBody.trigger.eventType, "manual");
  assert.equal(apiBody.trigger.author, "operator-api");
  assert.equal(apiBody.trigger.projectId, "fixture-operations");
  assert.equal(apiBody.run.ticketRef, "OPS-API");
  assert.equal(apiBody.run.status, "queued");
  const apiOperation = apiBody.operation as Record<string, any>;
  assert.equal(apiOperation.kind, "create-trigger");
  assert.equal(apiOperation.decision, "accepted");
  assert.deepEqual(apiOperation.actor, {
    id: "operator-api",
    surface: "api",
  });
  assert.equal(apiOperation.input.prompt, "inspect [redacted] safely");
  assert.equal(apiOperation.input.reasoning, undefined);
  assert.deepEqual(apiOperation.cleanup, {
    required: false,
    status: "not-required",
    actions: [],
  });
  assert.equal(apiOperation.recommendation, null);
  assert.equal(apiOperation.effectiveChoice, "create-trigger");
  assert.equal(apiOperation.result.status, "accepted");
  assert.equal(apiOperation.result.triggerId, apiBody.triggerId);
  assert.equal(apiOperation.result.runId, apiBody.runId);
  assert.equal(apiOperation.result.deduplicated, false);
  assert(Array.isArray(apiOperation.policies));
  assert(
    apiOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "autonomy" && entry.ok === true,
    ),
  );
  assert(Array.isArray(apiOperation.alternatives));
  assert.equal(
    apiOperation.alternatives.find(
      (entry: Record<string, any>) => entry.selected === true,
    )?.option,
    "accepted",
  );
  const apiSerialized = JSON.stringify(apiOperation);
  assert(!apiSerialized.includes(secret));
  assert(!apiSerialized.includes("private chain of thought"));
  assert(!apiSerialized.includes('"reasoning"'));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT actor->>'id' FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "operator-api",
  );
  assert.equal(
    psqlValue(
      `SELECT input->>'prompt' FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "inspect [redacted] safely",
  );
  assert.equal(
    psqlValue(
      `SELECT effective_choice FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "create-trigger",
  );
  assert.equal(
    psqlValue(
      `SELECT jsonb_array_length(policies) > 0 FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "t",
  );
  assert.equal(
    psqlValue(
      `SELECT jsonb_array_length(alternatives) FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "3",
  );
  assert.equal(
    psqlValue(
      `SELECT result->>'triggerId' FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    String(apiBody.triggerId),
  );
  assert.equal(
    psqlValue(
      `SELECT cleanup->>'status' FROM operations WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "not-required",
  );
  assert.equal(
    psqlValue(
      `SELECT position('pilot-github-token' in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(apiOperation.id)}`,
    ),
    "0",
  );
  const apiRunDetail = await detail(apiBody.runId as string);
  assert(
    apiRunDetail.events.some(
      (event) =>
        event.type === "operation.recorded" &&
        (event.data as Record<string, any>).id === apiOperation.id,
    ),
  );
  assert(
    apiRunDetail.events.some((event) => event.type === "trigger.accepted"),
  );

  const apiDedupeFirst = await postStatus("/api/triggers", {
    projectId: "fixture-operations",
    task: "explore",
    ticketRef: "OPS-DEDUPE",
    prompt: "dedupe me",
    author: "operator-api",
    identity: "ops-dedupe",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(apiDedupeFirst.status, 201);
  const apiDedupeSecond = await postStatus("/api/triggers", {
    projectId: "fixture-operations",
    task: "explore",
    ticketRef: "OPS-DEDUPE",
    prompt: "dedupe me",
    author: "operator-api",
    identity: "ops-dedupe",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(apiDedupeSecond.status, 200);
  const dedupeBody = apiDedupeSecond.body as Record<string, any>;
  assert.equal(dedupeBody.status, "deduplicated");
  assert.equal(dedupeBody.triggerId, (apiDedupeFirst.body as any).triggerId);
  assert.equal(dedupeBody.runId, (apiDedupeFirst.body as any).runId);
  assert.equal(dedupeBody.operation.effectiveChoice, "deduplicate-trigger");
  assert.equal(dedupeBody.operation.result.status, "deduplicated");
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM triggers WHERE project_id = 'fixture-operations' AND identity = 'manual:fixture-operations:ops-dedupe'`,
    ),
    "1",
  );

  const cliCreated = JSON.parse(
    cli(
      "trigger",
      "create",
      "--project",
      "fixture-operations",
      "--task",
      "explore",
      "--ticket",
      "OPS-CLI",
      "--prompt",
      `inspect ${secret} via cli`,
      "--author",
      "operator-cli",
      "--priority",
      "11",
      "--disk-mb",
      "1",
      "--memory-mb",
      "1",
      "--cpu-cores",
      "0.1",
      "--reason",
      "ticket #89 CLI check",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(cliCreated.status, "accepted");
  assert.equal(cliCreated.trigger.author, "operator-cli");
  assert.equal(cliCreated.run.ticketRef, "OPS-CLI");
  assert.deepEqual(cliCreated.operation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(cliCreated.operation.effectiveChoice, "create-trigger");
  assert.equal(cliCreated.operation.input.prompt, "inspect [redacted] via cli");
  assert.equal(cliCreated.operation.result.status, "accepted");
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(cliCreated.operation.id)} AND actor->>'surface' = 'cli'`,
    ),
    "1",
  );
  const cliText = cli(
    "trigger",
    "create",
    "--project",
    "fixture-operations",
    "--task",
    "explore",
    "--ticket",
    "OPS-CLI-TEXT",
    "--prompt",
    "text output check",
    "--author",
    "operator-cli",
    "--disk-mb",
    "1",
    "--memory-mb",
    "1",
    "--cpu-cores",
    "0.1",
  );
  assert(cliText.includes("Operação:"));
  assert(cliText.includes("Trigger:"));
  assert(cliText.includes("escolha=create-trigger"));

  const mcpCreatedResult = await mcp.callTool("create_trigger", {
    projectId: "fixture-operations",
    actor: { id: "operator-mcp", surface: "api" },
    input: {
      task: "explore",
      ticketRef: "OPS-MCP",
      prompt: `inspect ${secret} via mcp`,
      author: "operator-mcp",
      priority: 12,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
      reason: `ticket #99 MCP parity with ${secret}`,
      reasoning: "private chain of thought",
    },
    recommendation: {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: `model accepts via mcp ${secret}`,
      reasoning: "private chain of thought",
    },
  });
  assert.equal(mcpCreatedResult.isError, false);
  const mcpCreated = mcpCreatedResult.payload;
  assert.equal(mcpCreated.status, "accepted");
  assert.equal(mcpCreated.decision, "accepted");
  assert.equal(mcpCreated.trigger.author, "operator-mcp");
  assert.equal(mcpCreated.run.ticketRef, "OPS-MCP");
  assert.equal(mcpCreated.run.status, "queued");
  const mcpCreatedOperation = mcpCreated.operation as Record<string, any>;
  assert.equal(mcpCreatedOperation.kind, apiOperation.kind);
  assert.equal(mcpCreatedOperation.decision, apiOperation.decision);
  assert.equal(mcpCreatedOperation.effectiveChoice, "create-trigger");
  assert.deepEqual(mcpCreatedOperation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(mcpCreatedOperation.input.prompt, "inspect [redacted] via mcp");
  assert.equal(
    mcpCreatedOperation.input.reason,
    "ticket #99 MCP parity with [redacted]",
  );
  assert.equal(mcpCreatedOperation.input.reasoning, undefined);
  assert.equal(
    mcpCreatedOperation.recommendation.rationale,
    "model accepts via mcp [redacted]",
  );
  assert.equal(mcpCreatedOperation.recommendation.reasoning, undefined);
  assert.equal(mcpCreatedOperation.result.status, "accepted");
  assert.equal(mcpCreatedOperation.result.runId, mcpCreated.runId);
  assert.deepEqual(
    mcpCreatedOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    apiOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpCreatedOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'accepted'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpCreatedOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert(!JSON.stringify(mcpCreatedOperation).includes(secret));
  assert(!JSON.stringify(mcpCreated.trigger).includes(secret));
  assert(
    !JSON.stringify(mcpCreatedOperation).includes("private chain of thought"),
  );

  const operationsCli = cli(
    "operations",
    "--project",
    "fixture-operations",
    "--kind",
    "create-trigger",
  );
  assert(operationsCli.includes("create-trigger"));
  assert(operationsCli.includes("operator-cli"));
  const operationsCliJson = JSON.parse(
    cli(
      "operations",
      "--project",
      "fixture-operations",
      "--kind",
      "create-trigger",
      "--json",
    ),
  ) as Array<Record<string, any>>;
  assert(
    operationsCliJson.some((operation) => operation.id === apiOperation.id),
  );
  assert(
    operationsCliJson.some(
      (operation) => operation.id === cliCreated.operation.id,
    ),
  );
  assert(
    operationsCliJson.some(
      (operation) => operation.id === mcpCreatedOperation.id,
    ),
  );
  const operationsApi = await client.get<Array<Record<string, any>>>(
    "/api/operations?projectId=fixture-operations&kind=create-trigger",
  );
  assert(operationsApi.some((operation) => operation.id === apiOperation.id));
  assert(
    operationsApi.some((operation) => operation.id === mcpCreatedOperation.id),
  );
  const operationDetail = await client.get<Record<string, any>>(
    `/api/operations/${apiOperation.id}`,
  );
  assert.equal(operationDetail.id, apiOperation.id);
  const operationsBadKind = await fetch(
    `${url}/api/operations?kind=not-an-operation`,
  );
  assert.equal(operationsBadKind.status, 400);

  const blockedRecommendation = {
    source: "model/decisions#v1",
    choice: "accepted",
    rationale: "model recommends proceeding",
  };
  const blockedApi = await postStatus("/api/triggers", {
    projectId: "fixture-operations-blocked",
    task: "implement",
    ticketRef: "OPS-BLOCKED",
    prompt: "implement without autonomy",
    author: "operator-api",
    actor: { id: "operator-api", surface: "api" },
    recommendation: blockedRecommendation,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(blockedApi.status, 403);
  const blockedBody = blockedApi.body as Record<string, any>;
  assert.equal(blockedBody.decision, "blocked");
  assert(String(blockedBody.error).includes("insufficient autonomy"));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM triggers WHERE project_id = 'fixture-operations-blocked'`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM runs WHERE project_id = 'fixture-operations-blocked'`,
    ),
    "0",
  );
  const blockedOperation = blockedBody.operation as Record<string, any>;
  assert.equal(blockedOperation.decision, "blocked");
  assert.equal(blockedOperation.effectiveChoice, "blocked");
  assert.deepEqual(blockedOperation.recommendation, blockedRecommendation);
  assert.notEqual(
    blockedOperation.recommendation.choice,
    blockedOperation.effectiveChoice,
  );
  assert.equal(blockedOperation.result.status, "blocked");
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(blockedOperation.id)} AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );

  const blockedCli = cli([
    "trigger",
    "create",
    "--project",
    "fixture-operations-blocked",
    "--task",
    "implement",
    "--ticket",
    "OPS-BLOCKED-CLI",
    "--prompt",
    "implement without autonomy via cli",
    "--author",
    "operator-cli",
    "--disk-mb",
    "1",
    "--memory-mb",
    "1",
    "--cpu-cores",
    "0.1",
  ]);
  assert.notEqual(blockedCli.status, 0);
  assert(
    blockedCli.stderr.includes("403") ||
      blockedCli.stderr.includes("operation blocked"),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM triggers WHERE project_id = 'fixture-operations-blocked'`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE project_id = 'fixture-operations-blocked' AND decision = 'blocked'`,
    ),
    "2",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE project_id = 'fixture-operations-blocked' AND actor->>'surface' = 'cli' AND decision = 'blocked'`,
    ),
    "1",
  );
  const blockedList = await client.get<Array<Record<string, any>>>(
    "/api/operations?projectId=fixture-operations-blocked",
  );
  assert.equal(blockedList.length, 2);
  assert(
    blockedList.every(
      (operation) =>
        operation.kind === "create-trigger" &&
        operation.decision === "blocked" &&
        operation.effectiveChoice === "blocked",
    ),
  );
}
