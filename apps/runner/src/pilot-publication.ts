import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import type { PilotMcpClient } from "./pilot-mcp";

type Cli = (...input: any[]) => any;

interface PilotClient {
  get<T>(pathname: string): Promise<T>;
  post<T>(pathname: string, body?: unknown): Promise<T>;
}

interface PilotDetail {
  run: Record<string, any>;
  events: Array<{ type: string; data: Record<string, any> }>;
  artifacts: Array<Record<string, unknown>>;
  acceptance?: Record<string, any>;
  environmentPublicationRecord?: Record<string, any> | null;
}

function git(directory: string, args: string[]): string {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export async function verifyAuthorizedEnvironmentPublication(input: {
  url: string;
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: Record<string, any> }>;
  projectId: string;
  repoPath: string;
  gitRemote: string;
  projectPolicy: Record<string, unknown>;
  projectGithub: Record<string, unknown>;
  publicationRunId: string;
  evaluatedCommit: string;
  baseCommit: string;
  githubToken?: string;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  eventCountFor: (runId: string, type: string) => number;
  mcp: PilotMcpClient;
}): Promise<void> {
  const {
    url,
    client,
    detail,
    cli,
    postStatus,
    projectId,
    repoPath,
    gitRemote,
    projectPolicy,
    projectGithub,
    publicationRunId,
    evaluatedCommit,
    baseCommit,
    psqlValue,
    sqlLiteral,
    eventCountFor,
    mcp,
  } = input;
  const secret = input.githubToken ?? "pilot-github-token";
  const projectBase = {
    id: projectId,
    name: projectId,
    repoPath,
    gitRemote,
    baseBranch: "dev",
    github: projectGithub,
  };
  const repoHeadBefore = git(repoPath, ["rev-parse", "HEAD"]);
  const repoStatusBefore = git(repoPath, ["status", "--porcelain"]);

  // Below level 4, publication is refused without effect and the impediment
  // is audited through the same operation layer.
  await client.post("/api/projects", {
    ...projectBase,
    policy: {
      ...projectPolicy,
      autonomy: 3,
      allowedEnvironments: ["staging"],
    },
  });
  const levelThreeRefusal = await postStatus(
    `/api/runs/${publicationRunId}/environment-publication`,
    {
      actor: { id: "operator-level3", surface: "api" },
      environment: "staging",
      reason: `publish at level 3 with ${secret}`,
      confirmation: { confirmed: true, by: "operator-level3" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
        rationale: "looks safe",
        reasoning: "private chain of thought",
      },
    },
  );
  assert.equal(levelThreeRefusal.status, 403);
  assert.equal(levelThreeRefusal.body.decision, "blocked");
  assert.equal(levelThreeRefusal.body.published, false);
  assert.equal(levelThreeRefusal.body.operationKind, "authorize-publication");
  assert.equal(
    levelThreeRefusal.body.reasons.join("; ").includes(
      "insufficient autonomy: requires level 4",
    ),
    true,
  );
  const levelThreeOperation = levelThreeRefusal.body.operation as Record<
    string,
    any
  >;
  assert.equal(levelThreeOperation.kind, "authorize-publication");
  assert.equal(levelThreeOperation.decision, "blocked");
  assert.equal(levelThreeOperation.effectiveChoice, "blocked");
  assert.equal(levelThreeOperation.result.published, false);
  assert.equal(levelThreeOperation.result.requiredAutonomy, 4);
  assert.equal(levelThreeOperation.result.effectiveAutonomy, 3);
  assert.equal(levelThreeOperation.cleanup.status, "not-required");
  assert(Array.isArray(levelThreeOperation.policies));
  assert(Array.isArray(levelThreeOperation.alternatives));
  assert.equal(levelThreeOperation.alternatives.length, 3);
  assert(
    levelThreeOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "autonomy" && entry.ok === false,
    ),
  );
  assert(!JSON.stringify(levelThreeOperation).includes(secret));
  assert(
    !JSON.stringify(levelThreeOperation).includes(
      "private chain of thought",
    ),
  );
  assert(!JSON.stringify(levelThreeOperation).includes('"reasoning"'));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(levelThreeOperation.id)} AND kind = 'authorize-publication' AND decision = 'blocked' AND effective_choice = 'blocked' AND run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT position(${sqlLiteral(secret)} in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(levelThreeOperation.id)}`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "0",
  );
  assert(eventCountFor(publicationRunId, "publication.refused") >= 1);

  const cliLevelThree = cli([
    "run",
    "publish",
    publicationRunId,
    "--environment",
    "staging",
    "--author",
    "operator-cli-level3",
    "--reason",
    "cli publish at level 3",
    "--confirm",
  ]);
  assert.notEqual(cliLevelThree.status, 0);
  assert(
    cliLevelThree.stderr.includes("insufficient autonomy") ||
      cliLevelThree.stderr.includes("operation blocked"),
    cliLevelThree.stderr,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "0",
  );

  // MCP at level 3 is refused with the same policy decision and sanitized audit.
  const mcpLevelThree = await mcp.callTool("authorize_publication", {
    actor: { id: "operator-mcp-level3", surface: "api" },
    input: {
      runId: publicationRunId,
      environment: "staging",
      reason: `mcp publish at level 3 with ${secret}`,
    },
    confirmation: { confirmed: true, by: "operator-mcp-level3" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: `mcp model approves publication ${secret}`,
      reasoning: "private chain of thought",
    },
  });
  assert.equal(mcpLevelThree.isError, true);
  assert.equal(mcpLevelThree.payload.decision, "blocked");
  assert.equal(mcpLevelThree.payload.published, false);
  assert.equal(mcpLevelThree.payload.operationKind, "authorize-publication");
  assert(
    mcpLevelThree.payload.reasons.join("; ").includes(
      "insufficient autonomy: requires level 4",
    ),
  );
  const mcpLevelThreeOperation = mcpLevelThree.payload.operation as Record<
    string,
    any
  >;
  assert.equal(mcpLevelThreeOperation.kind, "authorize-publication");
  assert.equal(mcpLevelThreeOperation.decision, "blocked");
  assert.equal(mcpLevelThreeOperation.effectiveChoice, "blocked");
  assert.deepEqual(mcpLevelThreeOperation.actor, {
    id: "operator-mcp-level3",
    surface: "mcp",
  });
  assert.equal(mcpLevelThreeOperation.result.published, false);
  assert.equal(mcpLevelThreeOperation.result.requiredAutonomy, 4);
  assert.equal(mcpLevelThreeOperation.result.effectiveAutonomy, 3);
  assert.equal(mcpLevelThreeOperation.cleanup.status, "not-required");
  assert.deepEqual(
    mcpLevelThreeOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    levelThreeOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert(!JSON.stringify(mcpLevelThree.payload).includes(secret));
  assert(
    !JSON.stringify(mcpLevelThree.payload).includes("private chain of thought"),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpLevelThreeOperation.id)} AND actor->>'surface' = 'mcp' AND kind = 'authorize-publication' AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpLevelThreeOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "0",
  );

  // Level 4 still requires explicit structured confirmation.
  await client.post("/api/projects", {
    ...projectBase,
    policy: {
      ...projectPolicy,
      autonomy: 4,
      allowedEnvironments: ["staging"],
    },
  });
  const unconfirmed = await postStatus(
    `/api/runs/${publicationRunId}/environment-publication`,
    {
      actor: { id: "operator-pending", surface: "api" },
      environment: "staging",
      reason: "prepare authorized publication",
    },
  );
  assert.equal(unconfirmed.status, 428);
  assert.equal(unconfirmed.body.decision, "requires-confirmation");
  assert.equal(unconfirmed.body.published, false);
  assert.equal(
    unconfirmed.body.operation.kind,
    "authorize-publication",
  );
  assert.equal(
    unconfirmed.body.operation.effectiveChoice,
    "requires-confirmation",
  );
  const pendingCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert(
    pendingCenter.pendingDecisions.some(
      (decision: Record<string, any>) =>
        decision.kind === "operation-confirmation" &&
        decision.operationId === unconfirmed.body.operation.id &&
        decision.operationKind === "authorize-publication",
    ),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "0",
  );

  // An environment outside the project allowlist is refused and audited.
  const unauthorizedEnvironment = await postStatus(
    `/api/runs/${publicationRunId}/environment-publication`,
    {
      actor: { id: "operator-production", surface: "api" },
      environment: "production",
      reason: `publish to production with ${secret}`,
      confirmation: { confirmed: true, by: "operator-production" },
    },
  );
  assert.equal(unauthorizedEnvironment.status, 403);
  assert.equal(unauthorizedEnvironment.body.decision, "blocked");
  assert.equal(unauthorizedEnvironment.body.published, false);
  assert(
    unauthorizedEnvironment.body.reasons.join("; ").includes(
      "environment not authorized: production",
    ),
  );
  const unauthorizedOperation =
    unauthorizedEnvironment.body.operation as Record<string, any>;
  assert.equal(unauthorizedOperation.kind, "authorize-publication");
  assert.equal(unauthorizedOperation.decision, "blocked");
  assert(
    unauthorizedOperation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "environment" &&
        entry.ok === false &&
        entry.reason === "environment not authorized: production",
    ),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(unauthorizedOperation.id)} AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "0",
  );

  // Level 4, confirmed, authorized environment: the delivery transitions to
  // Entrega publicada with persisted proof and sanitized audit, via CLI.
  const cliPublished = cli([
    "run",
    "publish",
    publicationRunId,
    "--environment",
    "staging",
    "--author",
    "release-cli",
    "--reason",
    `publish accepted delivery with ${secret}`,
    "--confirm",
    "--recommendation",
    JSON.stringify({
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "prefer human confirmation",
      reasoning: "private chain of thought",
    }),
    "--json",
  ]);
  assert.equal(cliPublished.status, 0, cliPublished.stderr);
  const published = JSON.parse(cliPublished.stdout) as Record<string, any>;
  assert.equal(published.accepted, true);
  assert.equal(published.allowed, true);
  assert.equal(published.published, true);
  assert.equal(published.decision, "accepted");
  assert.equal(published.environment, "staging");
  assert.equal(published.operationKind, "authorize-publication");
  assert.equal(published.state, "delivery-published");
  assert.equal(published.stateLabel, "Entrega publicada");
  const publishedOperation = published.operation as Record<string, any>;
  assert.equal(publishedOperation.kind, "authorize-publication");
  assert.equal(publishedOperation.decision, "accepted");
  assert.equal(
    publishedOperation.effectiveChoice,
    "authorize-publication",
  );
  assert.deepEqual(publishedOperation.actor, {
    id: "release-cli",
    surface: "cli",
  });
  assert.equal(publishedOperation.input.runId, publicationRunId);
  assert.equal(publishedOperation.input.environment, "staging");
  assert.equal(publishedOperation.result.status, "accepted");
  assert.equal(publishedOperation.result.published, true);
  assert.equal(publishedOperation.result.environment, "staging");
  assert.equal(
    publishedOperation.result.evaluatedCommit,
    evaluatedCommit,
  );
  assert.equal(publishedOperation.result.requiredAutonomy, 4);
  assert.equal(publishedOperation.result.effectiveAutonomy, 4);
  assert.equal(publishedOperation.cleanup.status, "not-required");
  assert.equal(publishedOperation.alternatives.length, 3);
  assert.equal(
    publishedOperation.alternatives.find(
      (entry: Record<string, any>) => entry.selected,
    )?.option,
    "accepted",
  );
  assert.equal(
    publishedOperation.recommendation.source,
    "model/decisions#v1",
  );
  assert.equal(publishedOperation.recommendation.choice, "rejected");
  assert.equal(publishedOperation.recommendation.reasoning, undefined);
  assert.equal(
    publishedOperation.input.reason.includes(secret),
    false,
  );
  assert(publishedOperation.input.reason.includes("[redacted]"));
  for (const policyName of [
    "actor",
    "input",
    "autonomy",
    "branch",
    "changeNature",
    "environment",
    "confirmation",
    "evidence",
  ]) {
    assert(
      publishedOperation.policies.some(
        (entry: Record<string, any>) =>
          entry.name === policyName && entry.ok === true,
      ),
      `missing ok policy ${policyName}`,
    );
  }
  const publishedSerialized = JSON.stringify(publishedOperation);
  assert(!publishedSerialized.includes(secret));
  assert(!publishedSerialized.includes("private chain of thought"));
  assert(!publishedSerialized.includes('"reasoning"'));

  const publicationRecord = published.environmentPublicationRecord as Record<
    string,
    any
  >;
  assert.equal(publicationRecord.runId, publicationRunId);
  assert.equal(publicationRecord.projectId, projectId);
  assert.equal(publicationRecord.environment, "staging");
  assert.equal(publicationRecord.baseRef, "refs/remotes/origin/dev");
  assert.equal(publicationRecord.baseCommit, baseCommit);
  assert.equal(publicationRecord.evaluatedCommit, evaluatedCommit);
  assert.equal(publicationRecord.status, "published");
  assert.equal(publicationRecord.operationId, publishedOperation.id);
  assert.equal(publicationRecord.cleanup.status, "not-required");
  assert(Array.isArray(publicationRecord.proofIds));
  assert(publicationRecord.proofIds.length >= 3);
  assert.equal(
    new Set(publicationRecord.proofIds).size,
    publicationRecord.proofIds.length,
  );
  assert(
    publicationRecord.proofIds.every(
      (id: unknown) => typeof id === "string" && id.length > 0,
    ),
  );
  assert(
    Array.isArray(publicationRecord.evidence) &&
      publicationRecord.evidence.length > 0,
  );
  assert(
    publicationRecord.evidence.every(
      (entry: Record<string, unknown>) =>
        typeof entry.kind === "string" &&
        typeof entry.checksum === "string" &&
        entry.checksum.length > 0,
    ),
  );

  // Persisted publication proof, operation audit and events are sanitized.
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)} AND status = 'published' AND environment = 'staging' AND base_ref = 'refs/remotes/origin/dev' AND base_commit = ${sqlLiteral(baseCommit)} AND evaluated_commit = ${sqlLiteral(evaluatedCommit)} AND operation_id = ${sqlLiteral(publishedOperation.id)} AND jsonb_array_length(proof_ids) >= 3 AND jsonb_array_length(evidence) > 0`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(publishedOperation.id)} AND kind = 'authorize-publication' AND decision = 'accepted' AND effective_choice = 'authorize-publication' AND run_id = ${sqlLiteral(publicationRunId)} AND jsonb_array_length(policies) >= 7 AND jsonb_array_length(alternatives) = 3`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT position(${sqlLiteral(secret)} in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(publishedOperation.id)}`,
    ),
    "0",
  );
  assert(eventCountFor(publicationRunId, "publication.granted") >= 1);
  assert(eventCountFor(publicationRunId, "publication.recorded") >= 1);
  assert(eventCountFor(publicationRunId, "operation.recorded") >= 1);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events e WHERE e.run_id = ${sqlLiteral(publicationRunId)} AND e.type IN ('publication.granted','publication.recorded','operation.recorded') AND position(${sqlLiteral(secret)} in row_to_json(e)::text) > 0`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events e WHERE e.run_id = ${sqlLiteral(publicationRunId)} AND e.type IN ('publication.granted','publication.recorded') AND position('private chain of thought' in row_to_json(e)::text) > 0`,
    ),
    "0",
  );

  // API, central and CLI expose the published state and the operation.
  const detailAfterPublication = await detail(publicationRunId);
  assert.equal(
    detailAfterPublication.acceptance?.state,
    "delivery-published",
  );
  assert.equal(
    detailAfterPublication.acceptance?.stateLabel,
    "Entrega publicada",
  );
  assert(
    detailAfterPublication.acceptance?.states?.some(
      (entry: Record<string, any>) =>
        entry.state === "delivery-published" &&
        entry.achieved === true &&
        entry.implemented === true &&
        entry.reason === null,
    ),
  );
  assert.equal(
    detailAfterPublication.environmentPublicationRecord?.environment,
    "staging",
  );
  assert.equal(
    detailAfterPublication.environmentPublicationRecord?.evaluatedCommit,
    evaluatedCommit,
  );
  const grantedEvent = detailAfterPublication.events.find(
    (event) => event.type === "publication.granted",
  );
  assert(grantedEvent);
  assert.equal(grantedEvent.data.state, "delivery-published");
  assert.equal(grantedEvent.data.stateLabel, "Entrega publicada");
  assert.equal(grantedEvent.data.environment, "staging");
  assert.equal(grantedEvent.data.published, true);
  assert.equal(grantedEvent.data.evaluatedCommit, evaluatedCommit);
  assert.equal(grantedEvent.data.operation.id, publishedOperation.id);
  assert(!JSON.stringify(grantedEvent.data).includes(secret));

  const proofsAfterPublication = await client.get<Record<string, any>>(
    `/api/runs/${publicationRunId}/proofs`,
  );
  assert.equal(
    proofsAfterPublication.acceptance.state,
    "delivery-published",
  );
  assert.equal(
    proofsAfterPublication.environmentPublicationRecord.environment,
    "staging",
  );
  const publicationView = await client.get<Record<string, any>>(
    `/api/runs/${publicationRunId}/environment-publication`,
  );
  assert.equal(publicationView.acceptance.state, "delivery-published");
  assert.equal(
    publicationView.environmentPublicationRecord.evaluatedCommit,
    evaluatedCommit,
  );
  const runsList = await client.get<Array<Record<string, any>>>("/api/runs");
  const listedRun = runsList.find((run) => run.id === publicationRunId);
  assert(listedRun);
  assert.equal(listedRun.acceptance.state, "delivery-published");
  assert.equal(
    listedRun.environmentPublicationRecord?.environment,
    "staging",
  );
  const statusWithPublication = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusRun = statusWithPublication.recentRuns.find(
    (run) => run.id === publicationRunId,
  );
  if (statusRun) {
    assert.equal(statusRun.acceptance.state, "delivery-published");
    assert.equal(
      statusRun.environmentPublicationRecord?.environment,
      "staging",
    );
  }

  const center = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert.equal(
    center.acceptance.states.find(
      (entry: Record<string, any>) =>
        entry.state === "delivery-published",
    )?.implemented,
    true,
  );
  const centerRun = center.acceptance.runs.find(
    (entry: Record<string, any>) =>
      entry.runId === publicationRunId,
  );
  assert(centerRun);
  assert.equal(centerRun.acceptance.state, "delivery-published");
  assert.equal(
    centerRun.environmentPublicationRecord?.environment,
    "staging",
  );
  assert(
    center.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === publishedOperation.id &&
        approval.kind === "authorize-publication" &&
        approval.status === "approved" &&
        approval.effectiveChoice === "authorize-publication",
    ),
  );
  assert(!JSON.stringify(center).includes(secret));
  assert(!JSON.stringify(center).includes('"reasoning"'));

  const showCli = cli("run", "show", publicationRunId);
  assert(showCli.includes("Estado de aceite: Entrega publicada"));
  assert(showCli.includes("Publicação:"));
  assert(showCli.includes("ambiente staging"));
  assert(showCli.includes(evaluatedCommit.slice(0, 12)));
  const proofsCli = cli("run", "proofs", publicationRunId);
  assert(proofsCli.includes("Estado de aceite: Entrega publicada"));
  assert(proofsCli.includes("Publicação:"));
  const decisionsCli = cli("decisions", "--project", projectId);
  assert(decisionsCli.includes("Entrega publicada"));
  assert(decisionsCli.includes("Publicação:"));
  const operationsCli = cli(
    "operations",
    "--project",
    projectId,
    "--kind",
    "authorize-publication",
  );
  assert(operationsCli.includes("authorize-publication"));
  assert(operationsCli.includes("release-cli"));

  const repeatCli = cli([
    "run",
    "publish",
    publicationRunId,
    "--environment",
    "staging",
    "--author",
    "release-cli",
    "--reason",
    "repeat publication",
    "--confirm",
  ]);
  assert.equal(repeatCli.status, 0, repeatCli.stderr);
  assert(repeatCli.stdout.includes("deduplicada"));
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "1",
  );

  // Publication through MCP follows the same level 4/evidence/confirmation
  // policy and deduplicates to the same persisted Entrega publicada state.
  const mcpPublishedResult = await mcp.callTool("authorize_publication", {
    actor: { id: "release-mcp", surface: "api" },
    input: {
      runId: publicationRunId,
      environment: "staging",
      reason: `mcp publish accepted delivery with ${secret}`,
    },
    confirmation: { confirmed: true, by: "release-mcp" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: `mcp model approves publish ${secret}`,
      reasoning: "private chain of thought",
    },
  });
  assert.equal(mcpPublishedResult.isError, false);
  const mcpPublished = mcpPublishedResult.payload;
  assert.equal(mcpPublished.accepted, true);
  assert.equal(mcpPublished.allowed, true);
  assert.equal(mcpPublished.published, true);
  assert.equal(mcpPublished.decision, "accepted");
  assert.equal(mcpPublished.deduplicated, true);
  assert.equal(mcpPublished.environment, "staging");
  assert.equal(mcpPublished.operationKind, "authorize-publication");
  assert.equal(mcpPublished.state, "delivery-published");
  assert.equal(mcpPublished.stateLabel, "Entrega publicada");
  const mcpPublishedOperation = mcpPublished.operation as Record<
    string,
    any
  >;
  assert.equal(mcpPublishedOperation.kind, "authorize-publication");
  assert.equal(mcpPublishedOperation.decision, "accepted");
  assert.equal(
    mcpPublishedOperation.effectiveChoice,
    "deduplicate-publication",
  );
  assert.deepEqual(mcpPublishedOperation.actor, {
    id: "release-mcp",
    surface: "mcp",
  });
  assert.equal(mcpPublishedOperation.input.runId, publicationRunId);
  assert.equal(mcpPublishedOperation.input.environment, "staging");
  assert.equal(
    mcpPublishedOperation.input.reason,
    "mcp publish accepted delivery with [redacted]",
  );
  assert.equal(mcpPublishedOperation.input.reasoning, undefined);
  assert.equal(mcpPublishedOperation.result.status, "deduplicated");
  assert.equal(mcpPublishedOperation.result.published, true);
  assert.equal(mcpPublishedOperation.result.deduplicated, true);
  assert.equal(mcpPublishedOperation.result.environment, "staging");
  assert.equal(
    mcpPublishedOperation.result.evaluatedCommit,
    evaluatedCommit,
  );
  assert.equal(mcpPublishedOperation.recommendation.reasoning, undefined);
  assert.equal(
    mcpPublishedOperation.recommendation.rationale,
    "mcp model approves publish [redacted]",
  );
  assert.deepEqual(
    mcpPublishedOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    publishedOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert.equal(
    mcpPublished.environmentPublicationRecord?.id,
    publicationRecord.id,
  );
  assert.equal(
    mcpPublished.environmentPublicationRecord?.evaluatedCommit,
    evaluatedCommit,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpPublishedOperation.id)} AND actor->>'surface' = 'mcp' AND kind = 'authorize-publication' AND decision = 'accepted' AND effective_choice = 'deduplicate-publication'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpPublishedOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'operation.recorded' AND data->>'id' = ${sqlLiteral(mcpPublishedOperation.id)}`,
    ),
    "1",
  );
  assert(!JSON.stringify(mcpPublished).includes(secret));
  assert(!JSON.stringify(mcpPublished).includes("private chain of thought"));
  assert.equal(
    (await detail(publicationRunId)).acceptance?.state,
    "delivery-published",
  );

  // A second environment is authorized by policy but conflicts with the
  // persisted one-publication-per-run proof: audited 409, never a 500.
  await client.post("/api/projects", {
    ...projectBase,
    policy: {
      ...projectPolicy,
      autonomy: 4,
      allowedEnvironments: ["staging", "production"],
    },
  });
  const crossEnvironmentConflict = await postStatus(
    `/api/runs/${publicationRunId}/environment-publication`,
    {
      actor: { id: "release-conflict", surface: "api" },
      environment: "production",
      reason: "publish production after staging",
      confirmation: { confirmed: true, by: "release-conflict" },
    },
  );
  assert.equal(crossEnvironmentConflict.status, 409);
  assert.equal(crossEnvironmentConflict.body.decision, "blocked");
  assert.equal(crossEnvironmentConflict.body.published, false);
  assert.equal(
    crossEnvironmentConflict.body.existingEnvironment,
    "staging",
  );
  assert(
    crossEnvironmentConflict.body.reasons
      .join("; ")
      .includes("already published to another environment"),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_environment_publications WHERE run_id = ${sqlLiteral(publicationRunId)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(crossEnvironmentConflict.body.operation.id)} AND kind = 'authorize-publication' AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert(eventCountFor(publicationRunId, "publication.refused") >= 1);

  assert.equal(git(repoPath, ["rev-parse", "HEAD"]), repoHeadBefore);
  assert.equal(git(repoPath, ["status", "--porcelain"]), repoStatusBefore);
  assert(url.length > 0);
}
