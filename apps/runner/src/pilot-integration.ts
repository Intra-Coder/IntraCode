import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";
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
  proofs?: Array<Record<string, any>>;
  acceptance?: Record<string, any>;
  validation?: Record<string, any> | null;
  integration?: Record<string, any>;
  integrationRecord?: Record<string, any> | null;
}

function git(directory: string, args: string[]): string {
  return execFileSync("git", ["-C", directory, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function gitDir(gitDirectory: string, args: string[]): string {
  return execFileSync("git", ["--git-dir", gitDirectory, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function isAncestor(
  gitDirectory: string,
  ancestor: string,
  descendant: string,
): boolean {
  try {
    execFileSync(
      "git",
      [
        "--git-dir",
        gitDirectory,
        "merge-base",
        "--is-ancestor",
        ancestor,
        descendant,
      ],
      { stdio: "ignore" },
    );
    return true;
  } catch {
    return false;
  }
}

export async function verifyAuthorizedDevIntegration(input: {
  url: string;
  root: string;
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: Record<string, any> }>;
  waitUntil: (
    check: () => Promise<boolean>,
    label: string,
    timeoutMs?: number,
  ) => Promise<void>;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{ run: any; review: Record<string, any> }>;
  reviewRepo: string;
  reviewBase: string;
  reviewCommit: string;
  projectPolicy: Record<string, unknown>;
  githubBaseUrl: string;
  githubToken?: string;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  eventCountFor: (runId: string, type: string) => number;
  mcp: PilotMcpClient;
}): Promise<void> {
  const {
    url,
    root,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
    seedImplementSuccess,
    reviewRepo,
    reviewBase,
    reviewCommit,
    projectPolicy,
    psqlValue,
    sqlLiteral,
    eventCountFor,
    mcp,
  } = input;
  const secret = input.githubToken ?? "pilot-github-token";
  const integrationRemote = join(root, "remote-integration.git");
  execFileSync("git", ["init", "--bare", "-q", integrationRemote]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "push",
    "-q",
    integrationRemote,
    `${reviewBase}:refs/heads/dev`,
    `${reviewBase}:refs/heads/main`,
  ]);
  const projectBase = {
    id: "fixture-integration",
    name: "fixture-integration",
    repoPath: reviewRepo,
    gitRemote: integrationRemote,
    baseBranch: "dev",
    policy: { ...projectPolicy, autonomy: 2 },
  };
  await client.post("/api/projects", projectBase);

  const candidate = await seedImplementSuccess(
    "fixture-integration",
    "INTEGRATION-DEV-97-REVIEW-APPROVE",
  );
  const sourceRunId = candidate.run.id as string;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${sourceRunId}/review`);
    if (response.status !== 200) return false;
    const review = (await response.json()) as Record<string, any>;
    return review.status === "approved" && review.verdict === "approved";
  }, "integration candidate review approved");
  let validValidation: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${sourceRunId}/validation`);
    if (response.status !== 200) return false;
    validValidation = (await response.json()) as Record<string, any>;
    return (
      validValidation.status === "valid" && validValidation.verdict === "valid"
    );
  }, "integration candidate validation valid");
  const confirmedValidation = validValidation as Record<string, any> | null;
  assert(confirmedValidation);
  const validationRunId = confirmedValidation.validationRunId as string;
  assert.equal(confirmedValidation.baseCommit, reviewBase);
  assert.equal(confirmedValidation.evaluatedCommit, reviewCommit);

  // Level 2 only prepares and records the impediment; it never integrates.
  const levelTwoRefusal = await postStatus(
    `/api/runs/${sourceRunId}/integration`,
    {
      actor: { id: "operator-level2", surface: "api" },
      reason: `attempt merge at level 2 with ${secret}`,
      confirmation: { confirmed: true, by: "operator-level2" },
    },
  );
  assert.equal(levelTwoRefusal.status, 403);
  assert.equal(levelTwoRefusal.body.decision, "blocked");
  assert.equal(levelTwoRefusal.body.integrated, false);
  assert.equal(levelTwoRefusal.body.prepared, true);
  assert.equal(levelTwoRefusal.body.operationKind, "authorize-integration");
  assert.equal(levelTwoRefusal.body.operation.kind, "authorize-integration");
  assert.equal(levelTwoRefusal.body.operation.decision, "blocked");
  assert.equal(levelTwoRefusal.body.operation.effectiveChoice, "blocked");
  assert.equal(levelTwoRefusal.body.operation.result.prepared, true);
  assert.equal(levelTwoRefusal.body.operation.result.requiredAutonomy, 3);
  assert.equal(levelTwoRefusal.body.operation.result.effectiveAutonomy, 2);
  assert.equal(levelTwoRefusal.body.operation.cleanup.status, "not-required");
  assert.equal(gitDir(integrationRemote, ["rev-parse", "refs/heads/dev"]), reviewBase);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_integrations WHERE run_id = ${sqlLiteral(sourceRunId)}`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(levelTwoRefusal.body.operation.id)} AND decision = 'blocked' AND effective_choice = 'blocked' AND kind = 'authorize-integration'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT position(${sqlLiteral(secret)} in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(levelTwoRefusal.body.operation.id)}`,
    ),
    "0",
  );
  assert.equal(eventCountFor(sourceRunId, "integration.refused"), 1);

  // CLI at level 2 is also refused with the same policy and audit rules.
  const cliLevelTwo = cli([
    "run",
    "integrate",
    sourceRunId,
    "--author",
    "operator-cli-level2",
    "--reason",
    "cli merge at level 2",
    "--confirm",
  ]);
  assert.notEqual(cliLevelTwo.status, 0);
  assert(
    cliLevelTwo.stderr.includes("insufficient autonomy") ||
      cliLevelTwo.stderr.includes("operation blocked"),
  );

  // MCP at level 2 obeys the same autonomy/evidence policy and audit contract.
  const mcpLevelTwo = await mcp.callTool("authorize_integration", {
    actor: { id: "operator-mcp-level2", surface: "api" },
    input: {
      runId: sourceRunId,
      reason: `mcp merge at level 2 with ${secret}`,
    },
    confirmation: { confirmed: true, by: "operator-mcp-level2" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "accepted",
      rationale: `mcp model approves integration ${secret}`,
      reasoning: "private chain of thought",
    },
  });
  assert.equal(mcpLevelTwo.isError, true);
  assert.equal(mcpLevelTwo.payload.decision, "blocked");
  assert.equal(mcpLevelTwo.payload.integrated, false);
  assert.equal(mcpLevelTwo.payload.prepared, true);
  assert.equal(mcpLevelTwo.payload.operationKind, "authorize-integration");
  const mcpLevelTwoOperation = mcpLevelTwo.payload.operation as Record<
    string,
    any
  >;
  assert.equal(mcpLevelTwoOperation.kind, "authorize-integration");
  assert.equal(mcpLevelTwoOperation.decision, "blocked");
  assert.equal(mcpLevelTwoOperation.effectiveChoice, "blocked");
  assert.deepEqual(mcpLevelTwoOperation.actor, {
    id: "operator-mcp-level2",
    surface: "mcp",
  });
  assert.equal(mcpLevelTwoOperation.result.integrated, false);
  assert.equal(mcpLevelTwoOperation.result.prepared, true);
  assert.equal(mcpLevelTwoOperation.result.requiredAutonomy, 3);
  assert.equal(mcpLevelTwoOperation.result.effectiveAutonomy, 2);
  assert.equal(mcpLevelTwoOperation.cleanup.status, "not-required");
  const apiLevelTwoOperation =
    levelTwoRefusal.body.operation as Record<string, any>;
  assert.deepEqual(
    mcpLevelTwoOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
    apiLevelTwoOperation.policies.map((entry: Record<string, any>) => ({
      name: entry.name,
      ok: entry.ok,
      reason: entry.reason,
    })),
  );
  assert(!JSON.stringify(mcpLevelTwo.payload).includes(secret));
  assert(
    !JSON.stringify(mcpLevelTwo.payload).includes("private chain of thought"),
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(mcpLevelTwoOperation.id)} AND actor->>'surface' = 'mcp' AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(mcpLevelTwoOperation.id)} AND (row_to_json(o)::text LIKE '%pilot-github-token%' OR row_to_json(o)::text LIKE '%private chain of thought%')`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_integrations WHERE run_id = ${sqlLiteral(sourceRunId)}`,
    ),
    "0",
  );
  assert.equal(
    gitDir(integrationRemote, ["rev-parse", "refs/heads/dev"]),
    reviewBase,
  );

  // Level 3 still requires explicit structured confirmation before merging.
  await client.post("/api/projects", {
    ...projectBase,
    policy: { ...projectPolicy, autonomy: 3 },
  });
  const unconfirmed = await postStatus(
    `/api/runs/${sourceRunId}/integration`,
    {
      actor: { id: "operator-pending", surface: "api" },
      reason: "prepare authorized integration",
    },
  );
  assert.equal(unconfirmed.status, 428);
  assert.equal(unconfirmed.body.decision, "requires-confirmation");
  assert.equal(unconfirmed.body.integrated, false);
  assert.equal(
    unconfirmed.body.operation.kind,
    "authorize-integration",
  );
  assert.equal(
    unconfirmed.body.operation.effectiveChoice,
    "requires-confirmation",
  );
  assert.equal(gitDir(integrationRemote, ["rev-parse", "refs/heads/dev"]), reviewBase);
  const pendingCenter = await client.get<Record<string, any>>(
    "/api/decisions-center?projectId=fixture-integration",
  );
  assert(
    pendingCenter.pendingDecisions.some(
      (decision: Record<string, any>) =>
        decision.kind === "operation-confirmation" &&
        decision.operationId === unconfirmed.body.operation.id &&
        decision.operationKind === "authorize-integration",
    ),
  );
  assert(
    pendingCenter.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === unconfirmed.body.operation.id &&
        approval.kind === "authorize-integration" &&
        approval.status === "pending",
    ),
  );

  // Authorized at level 3 with current validation evidence, performed through
  // the MCP fixture: the Approved commit is integrated into dev in an isolated
  // workspace, with full audit.
  const reviewRepoHeadBefore = git(reviewRepo, ["rev-parse", "HEAD"]);
  const reviewRepoStatusBefore = git(reviewRepo, ["status", "--porcelain"]);
  const authorizedMcp = await mcp.callTool("authorize_integration", {
    actor: { id: "operator-level3", surface: "api" },
    input: {
      runId: sourceRunId,
      reason: `merge validated candidate with ${secret}`,
    },
    confirmation: { confirmed: true, by: "operator-level3" },
    recommendation: {
      source: "model/decisions#v1",
      choice: "rejected",
      rationale: "prefer human confirmation",
      reasoning: "private chain of thought",
    },
  });
  const authorized = {
    status: authorizedMcp.isError ? 500 : 200,
    body: authorizedMcp.payload,
  };
  assert.equal(
    authorizedMcp.isError,
    false,
    `integration failed: ${JSON.stringify(authorizedMcp.payload)}`,
  );
  assert.equal(
    authorized.status,
    200,
    `integration failed: ${JSON.stringify(authorized.body)}`,
  );
  assert.equal(authorized.body.accepted, true);
  assert.equal(authorized.body.allowed, true);
  assert.equal(authorized.body.decision, "accepted");
  assert.equal(authorized.body.integrated, true);
  assert.equal(authorized.body.prepared, false);
  assert.equal(authorized.body.branch, "dev");
  assert.equal(authorized.body.state, "delivery-integrated");
  assert.equal(authorized.body.stateLabel, "Entrega integrada");
  const integratedCommit = authorized.body.integratedCommit as string;
  assert.match(integratedCommit, /^[a-f0-9]{40}$/);
  assert.notEqual(integratedCommit, reviewBase);
  assert.notEqual(integratedCommit, reviewCommit);
  assert.equal(authorized.body.integrationRecord.runId, sourceRunId);
  assert.equal(authorized.body.integrationRecord.branch, "dev");
  assert.equal(authorized.body.integrationRecord.baseRef, "refs/remotes/origin/dev");
  assert.equal(authorized.body.integrationRecord.baseCommit, reviewBase);
  assert.equal(authorized.body.integrationRecord.evaluatedCommit, reviewCommit);
  assert.equal(authorized.body.integrationRecord.integratedCommit, integratedCommit);
  assert.equal(authorized.body.integrationRecord.validationRunId, validationRunId);
  assert.equal(authorized.body.integrationRecord.status, "integrated");
  assert.equal(authorized.body.integrationRecord.cleanup.required, true);
  assert.equal(authorized.body.integrationRecord.cleanup.status, "completed");
  assert(authorized.body.integrationRecord.cleanup.actions.length > 0);
  const operation = authorized.body.operation as Record<string, any>;
  assert.equal(operation.kind, "authorize-integration");
  assert.equal(operation.decision, "accepted");
  assert.equal(operation.effectiveChoice, "authorize-integration");
  assert.deepEqual(operation.actor, {
    id: "operator-level3",
    surface: "mcp",
  });
  assert.equal(operation.input.runId, sourceRunId);
  assert.equal(operation.input.branch, "dev");
  assert.equal(operation.result.status, "accepted");
  assert.equal(operation.result.integrated, true);
  assert.equal(operation.result.integratedCommit, integratedCommit);
  assert.equal(operation.result.validationRunId, validationRunId);
  assert.equal(operation.result.branch, "dev");
  assert.equal(operation.cleanup.required, true);
  assert.equal(operation.cleanup.status, "completed");
  assert.equal(operation.alternatives.length, 3);
  assert.equal(
    operation.alternatives.find((entry: any) => entry.selected)?.option,
    "accepted",
  );
  assert.equal(operation.recommendation.source, "model/decisions#v1");
  assert.equal(operation.recommendation.choice, "rejected");
  assert.equal(operation.recommendation.reasoning, undefined);
  assert(operation.policies.some((entry: any) => entry.name === "evidence" && entry.ok === true));
  assert(operation.policies.some((entry: any) => entry.name === "autonomy" && entry.ok === true));
  assert(operation.policies.some((entry: any) => entry.name === "confirmation" && entry.ok === true));
  const operationSerialized = JSON.stringify(operation);
  assert(!operationSerialized.includes(secret));
  assert(!operationSerialized.includes("private chain of thought"));
  assert(!operationSerialized.includes('"reasoning"'));

  const remoteDevHead = gitDir(integrationRemote, [
    "rev-parse",
    "refs/heads/dev",
  ]);
  assert.equal(remoteDevHead, integratedCommit);
  assert(isAncestor(integrationRemote, reviewCommit, integratedCommit));
  assert(isAncestor(integrationRemote, reviewBase, integratedCommit));
  assert.equal(
    gitDir(integrationRemote, ["rev-parse", "refs/heads/main"]),
    reviewBase,
  );
  assert.equal(git(reviewRepo, ["rev-parse", "HEAD"]), reviewRepoHeadBefore);
  assert.equal(git(reviewRepo, ["status", "--porcelain"]), reviewRepoStatusBefore);

  // Persisted integration transition and sanitized audit survive in PostgreSQL.
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM run_integrations WHERE run_id = ${sqlLiteral(sourceRunId)} AND status = 'integrated' AND integrated_commit = ${sqlLiteral(integratedCommit)} AND evaluated_commit = ${sqlLiteral(reviewCommit)} AND validation_run_id = ${sqlLiteral(validationRunId)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(operation.id)} AND actor->>'surface' = 'mcp' AND decision = 'accepted' AND effective_choice = 'authorize-integration' AND run_id = ${sqlLiteral(sourceRunId)}`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(operation.id)} AND jsonb_array_length(policies) >= 6 AND jsonb_array_length(alternatives) = 3`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT position(${sqlLiteral(secret)} in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(operation.id)}`,
    ),
    "0",
  );
  assert(eventCountFor(sourceRunId, "integration.granted") >= 1);
  assert(eventCountFor(sourceRunId, "integration.recorded") >= 1);
  assert(eventCountFor(sourceRunId, "operation.recorded") >= 1);
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM events e WHERE e.run_id = ${sqlLiteral(sourceRunId)} AND e.type IN ('integration.granted','integration.recorded') AND position(${sqlLiteral(secret)} in row_to_json(e)::text) > 0`,
    ),
    "0",
  );

  const detailAfterIntegration = await detail(sourceRunId);
  assert.equal(detailAfterIntegration.run.status, "succeeded");
  assert.equal(
    detailAfterIntegration.acceptance?.state,
    "delivery-integrated",
  );
  assert.equal(
    detailAfterIntegration.acceptance?.stateLabel,
    "Entrega integrada",
  );
  assert(
    detailAfterIntegration.acceptance?.states?.some(
      (entry: Record<string, any>) =>
        entry.state === "delivery-integrated" &&
        entry.achieved === true &&
        entry.implemented === true &&
        entry.reason === null,
    ),
  );
  assert.equal(
    detailAfterIntegration.integrationRecord?.integratedCommit,
    integratedCommit,
  );
  const grantedEvent = detailAfterIntegration.events.find(
    (event) => event.type === "integration.granted",
  );
  assert(grantedEvent);
  assert.equal(grantedEvent.data.state, "delivery-integrated");
  assert.equal(grantedEvent.data.stateLabel, "Entrega integrada");
  assert.equal(grantedEvent.data.branch, "dev");
  assert.equal(grantedEvent.data.integrated, true);
  assert.equal(grantedEvent.data.integratedCommit, integratedCommit);
  assert.equal(grantedEvent.data.operation.id, operation.id);
  assert(!JSON.stringify(grantedEvent.data).includes(secret));
  assert(!JSON.stringify(detailAfterIntegration.events).includes(secret));
  assert(
    detailAfterIntegration.events.some(
      (event) => event.type === "proof.invalidated",
    ),
  );

  const proofsAfterIntegration = await client.get<Record<string, any>>(
    `/api/runs/${sourceRunId}/proofs`,
  );
  assert.equal(proofsAfterIntegration.acceptance.state, "delivery-integrated");
  assert.equal(
    proofsAfterIntegration.integrationRecord.integratedCommit,
    integratedCommit,
  );
  const integrationView = await client.get<Record<string, any>>(
    `/api/runs/${sourceRunId}/integration`,
  );
  assert.equal(integrationView.acceptance.state, "delivery-integrated");
  assert.equal(
    integrationView.integrationRecord.integratedCommit,
    integratedCommit,
  );
  const runsList = await client.get<Array<Record<string, any>>>("/api/runs");
  const listedRun = runsList.find((run) => run.id === sourceRunId);
  assert(listedRun);
  assert.equal(listedRun.acceptance.state, "delivery-integrated");
  assert.equal(listedRun.integrationRecord?.integratedCommit, integratedCommit);
  const statusWithIntegration = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusRun = statusWithIntegration.recentRuns.find(
    (run) => run.id === sourceRunId,
  );
  assert(statusRun);
  assert.equal(statusRun.acceptance.state, "delivery-integrated");
  assert.equal(statusRun.integrationRecord?.integratedCommit, integratedCommit);

  const center = await client.get<Record<string, any>>(
    "/api/decisions-center?projectId=fixture-integration",
  );
  assert.equal(
    center.acceptance.states.find(
      (entry: Record<string, any>) => entry.state === "delivery-integrated",
    )?.implemented,
    true,
  );
  const centerRun = center.acceptance.runs.find(
    (entry: Record<string, any>) => entry.runId === sourceRunId,
  );
  assert(centerRun);
  assert.equal(centerRun.acceptance.state, "delivery-integrated");
  assert.equal(
    centerRun.integrationRecord?.integratedCommit,
    integratedCommit,
  );
  assert(
    center.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === operation.id &&
        approval.kind === "authorize-integration" &&
        approval.status === "approved" &&
        approval.effectiveChoice === "authorize-integration",
    ),
  );
  assert(!JSON.stringify(center).includes(secret));
  assert(!JSON.stringify(center).includes('"reasoning"'));

  const showCli = cli("run", "show", sourceRunId);
  assert(showCli.includes("Estado de aceite: Entrega integrada"));
  assert(showCli.includes("Integração:"));
  assert(showCli.includes("branch dev"));
  assert(showCli.includes(integratedCommit.slice(0, 12)));
  const proofsCli = cli("run", "proofs", sourceRunId);
  assert(proofsCli.includes("Estado de aceite: Entrega integrada"));
  assert(proofsCli.includes("Integração:"));
  const decisionsCli = cli("decisions", "--project", "fixture-integration");
  assert(decisionsCli.includes("Entrega integrada"));
  assert(decisionsCli.includes("Autorizar integração"));
  const operationsCli = cli(
    "operations",
    "--project",
    "fixture-integration",
    "--kind",
    "authorize-integration",
  );
  assert(operationsCli.includes("authorize-integration"));
  assert(operationsCli.includes("operator-level3"));

  // Promotion from dev to main is always refused, even at level 4 and with
  // explicit confirmation; main remains untouched and the refusal is audited.
  await client.post("/api/projects", {
    ...projectBase,
    policy: { ...projectPolicy, autonomy: 4 },
  });
  const promotion = await postStatus(
    `/api/runs/${sourceRunId}/integration`,
    {
      branch: "main",
      actor: { id: "release-manager", surface: "api" },
      reason: "promote dev to main",
      confirmation: { confirmed: true, by: "release-manager" },
    },
  );
  assert.equal(promotion.status, 403);
  assert.equal(promotion.body.decision, "blocked");
  assert.equal(promotion.body.integrated, false);
  assert.equal(promotion.body.operationKind, "promote-dev-to-main");
  assert.equal(promotion.body.operation.kind, "promote-dev-to-main");
  assert.equal(promotion.body.operation.decision, "blocked");
  assert.equal(promotion.body.operation.effectiveChoice, "blocked");
  assert(
    promotion.body.reasons.join("; ").includes(
      "dev-to-main promotion is never automated; it remains human",
    ),
  );
  assert(
    promotion.body.operation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "prohibition" &&
        entry.ok === false &&
        String(entry.reason).includes("dev-to-main promotion"),
    ),
  );
  assert.equal(
    gitDir(integrationRemote, ["rev-parse", "refs/heads/main"]),
    reviewBase,
  );
  assert.equal(
    gitDir(integrationRemote, ["rev-parse", "refs/heads/dev"]),
    integratedCommit,
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(promotion.body.operation.id)} AND kind = 'promote-dev-to-main' AND decision = 'blocked'`,
    ),
    "1",
  );
  const promotionEvent = (
    await detail(sourceRunId)
  ).events.find(
    (event) =>
      event.type === "integration.refused" &&
      event.data.operationKind === "promote-dev-to-main",
  );
  assert(promotionEvent);
  assert(!JSON.stringify(promotionEvent.data).includes(secret));

  const cliPromotion = cli([
    "run",
    "promote",
    sourceRunId,
    "--author",
    "release-cli",
    "--reason",
    "promote via CLI",
    "--confirm",
  ]);
  assert.notEqual(cliPromotion.status, 0);
  assert(
    cliPromotion.stderr.includes("dev-to-main promotion is never automated"),
  );
  assert.equal(
    gitDir(integrationRemote, ["rev-parse", "refs/heads/main"]),
    reviewBase,
  );
  assert(input.githubBaseUrl.length > 0);
}
