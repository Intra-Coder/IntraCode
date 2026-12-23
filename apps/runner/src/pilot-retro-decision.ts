import assert from "node:assert/strict";
import { join } from "node:path";
import type { PilotMcpClient } from "./pilot-mcp";

export interface RetroDecisionPilotContext {
  root: string;
  url: string;
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (...args: string[]) => string;
  psql: (statement: string) => void;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  mcp: PilotMcpClient;
}

interface RetroProposalView {
  id: string;
  projectId: string;
  status: string;
  problem?: string;
  requiresHumanDecision?: boolean;
  authorizesEffect?: boolean;
  decision?: {
    choice: string;
    status: string;
    reason: string;
    actor: { id: string; surface: string };
    operationId: string;
    materializedWork: boolean;
    triggerId: string | null;
    runId: string | null;
  } | null;
  origin?: { selectedRunIds?: string[] };
}

interface OperationView {
  id: string;
  kind: string;
  projectId: string;
  actor: { id: string; surface: string };
  input: Record<string, any>;
  decision: string;
  policies: Array<{ name: string; ok: boolean }>;
  effectiveChoice: string;
  result: Record<string, any>;
  recommendation: Record<string, any> | null;
  triggerId: string | null;
  runId: string | null;
}

interface DecisionResponse {
  status: string;
  decision: string;
  proposalId: string;
  proposalStatus: string;
  choice: string;
  effectiveChoice: string;
  materializedWork: boolean;
  triggerId: string | null;
  runId: string | null;
  proposal: RetroProposalView;
  operation: OperationView;
}

export async function runRetroDecisionPilot(
  ctx: RetroDecisionPilotContext,
): Promise<void> {
  const { root, url, client, cli, psql, psqlValue, sqlLiteral, mcp } = ctx;
  const projectId = "fixture-retro-decision-56";
  const secret = "pilot-github-token";
  const privateReasoning = "private chain of thought retro 56";
  const hiddenReasoning = "hidden model reasoning retro 56";

  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 2,
      allowedModels: ["fixture/model-a#low"],
      allowedRunnerProfiles: ["no-runner-for-retro-decision"],
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/maintenance/limits", {
    projectId,
    budgetUsd: 2,
    maxConcurrentRuns: 2,
  });
  const configured = JSON.parse(
    cli("retro", "configure", projectId, "--sample", "2", "--json"),
  ) as { configured: boolean; trigger: { kind: string; sampleSize: number } };
  assert.equal(configured.configured, true);
  assert.deepEqual(configured.trigger, { kind: "sample", sampleSize: 2 });

  const seedRuns = {
    a1: crypto.randomUUID(),
    a2: crypto.randomUUID(),
  };
  const insertRun = (input: {
    id: string;
    ticketRef: string;
    createdAt: string;
    finishedAt: string;
  }) => {
    psql(
      `INSERT INTO runs (id, project_id, task, ticket_ref, prompt, status, requirements, model_tier, attempts, error, created_at, started_at, finished_at)
       VALUES (
         ${sqlLiteral(input.id)}::uuid,
         ${sqlLiteral(projectId)},
         'implement',
         ${sqlLiteral(input.ticketRef)},
         ${sqlLiteral(`prompt ${secret}`)},
         'succeeded',
         '{"diskMb":1,"memoryMb":1,"cpuCores":0.1}'::jsonb,
         'economy',
         ARRAY['attempt-1']::text[],
         ${sqlLiteral(`error ${secret}`)},
         ${sqlLiteral(input.createdAt)}::timestamptz,
         ${sqlLiteral(input.createdAt)}::timestamptz,
         ${sqlLiteral(input.finishedAt)}::timestamptz
       )`,
    );
  };
  const insertEvent = (
    runId: string,
    type: string,
    data: Record<string, unknown>,
    at: string,
  ) => {
    psql(
      `INSERT INTO events (run_id, type, data, created_at)
       VALUES (
         ${sqlLiteral(runId)}::uuid,
         ${sqlLiteral(type)},
         ${sqlLiteral(JSON.stringify(data))}::jsonb,
         ${sqlLiteral(at)}::timestamptz
       )`,
    );
  };
  const insertPublication = (input: {
    runId: string;
    prNumber: number;
    commitSha: string;
    baseSha: string;
  }) => {
    psql(
      `INSERT INTO run_publications (run_id, project_id, repository, branch, base_branch, base_sha, commit_sha, status, pr_number, pr_url)
       VALUES (
         ${sqlLiteral(input.runId)}::uuid,
         ${sqlLiteral(projectId)},
         'acme/retro-decision-pilot',
         ${sqlLiteral(`factory/run/${input.runId}`)},
         'dev',
         ${sqlLiteral(input.baseSha)},
         ${sqlLiteral(input.commitSha)},
         'published',
         ${input.prNumber},
         ${sqlLiteral(`https://github.example/acme/retro-decision-pilot/pull/${input.prNumber}`)}
       )`,
    );
  };
  const insertProof = (input: {
    runId: string;
    kind: string;
    evaluatedCommit: string;
    checksum: string;
  }) => {
    psql(
      `INSERT INTO run_proofs (id, run_id, project_id, kind, base_ref, base_commit, evaluated_commit, evidence, validity)
       VALUES (
         ${sqlLiteral(crypto.randomUUID())}::uuid,
         ${sqlLiteral(input.runId)}::uuid,
         ${sqlLiteral(projectId)},
         ${sqlLiteral(input.kind)},
         'refs/remotes/origin/dev',
         ${sqlLiteral("1".repeat(40))},
         ${sqlLiteral(input.evaluatedCommit)},
         ${sqlLiteral(JSON.stringify([{ kind: "code-delivery", checksum: input.checksum }]))}::jsonb,
         'current'
       )`,
    );
  };
  const insertArtifact = (input: { runId: string; checksum: string }) => {
    psql(
      `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata)
       VALUES (
         ${sqlLiteral(crypto.randomUUID())}::uuid,
         ${sqlLiteral(input.runId)}::uuid,
         'run-summary',
         '/tmp/retro-decision-pilot-run-summary.json',
         ${sqlLiteral(input.checksum)},
         '{}'::jsonb
       )`,
    );
  };
  const insertUsage = (input: {
    runId: string;
    attempt: number;
    costUsd: number;
    outcome: string;
    failureCause?: string | null;
    reportedAt: string;
  }) => {
    psql(
      `INSERT INTO attempt_usage (
         id, run_id, project_id, task, attempt, runner_id, harness,
         provider, model, effort, spec, input_tokens, output_tokens,
         reasoning_tokens, cache_read_tokens, cache_write_tokens, total_tokens,
         cost_usd, duration_ms, outcome, failure_cause, reported_at
       ) VALUES (
         ${sqlLiteral(crypto.randomUUID())}::uuid,
         ${sqlLiteral(input.runId)}::uuid,
         ${sqlLiteral(projectId)},
         'implement',
         ${input.attempt},
         'fixture-runner',
         'fixture',
         'fixture',
         'model-a',
         'low',
         'fixture/model-a#low',
         100,
         20,
         5,
         0,
         0,
         125,
         ${input.costUsd},
         1000,
         ${sqlLiteral(input.outcome)},
         ${input.failureCause ? sqlLiteral(input.failureCause) : "NULL"},
         ${sqlLiteral(input.reportedAt)}::timestamptz
       )`,
    );
  };
  const commitA1 = "a".repeat(40);
  const commitA2 = "b".repeat(40);
  const baseSha = "1".repeat(40);
  insertRun({
    id: seedRuns.a1,
    ticketRef: "RETRO-DECISION-56-A",
    createdAt: "2026-04-01T10:00:00.000Z",
    finishedAt: "2026-04-01T10:10:00.000Z",
  });
  insertRun({
    id: seedRuns.a2,
    ticketRef: "RETRO-DECISION-56-B",
    createdAt: "2026-04-02T10:00:00.000Z",
    finishedAt: "2026-04-02T10:10:00.000Z",
  });
  insertEvent(
    seedRuns.a1,
    "integration.granted",
    { runId: seedRuns.a1, projectId, mode: "integration" },
    "2026-04-01T12:00:00.000Z",
  );
  insertEvent(
    seedRuns.a1,
    "acceptance.granted",
    { runId: seedRuns.a1, projectId, mode: "acceptance" },
    "2026-04-01T13:00:00.000Z",
  );
  insertEvent(
    seedRuns.a2,
    "integration.granted",
    { runId: seedRuns.a2, projectId, mode: "integration" },
    "2026-04-02T12:00:00.000Z",
  );
  insertEvent(
    seedRuns.a2,
    "acceptance.granted",
    { runId: seedRuns.a2, projectId, mode: "acceptance" },
    "2026-04-02T13:00:00.000Z",
  );
  insertPublication({
    runId: seedRuns.a1,
    prNumber: 61,
    commitSha: commitA1,
    baseSha,
  });
  insertPublication({
    runId: seedRuns.a2,
    prNumber: 62,
    commitSha: commitA2,
    baseSha,
  });
  insertProof({
    runId: seedRuns.a1,
    kind: "delivery",
    evaluatedCommit: commitA1,
    checksum: "c".repeat(64),
  });
  insertProof({
    runId: seedRuns.a2,
    kind: "verification",
    evaluatedCommit: commitA2,
    checksum: "d".repeat(64),
  });
  insertArtifact({ runId: seedRuns.a1, checksum: "e".repeat(64) });
  insertArtifact({ runId: seedRuns.a2, checksum: "f".repeat(64) });
  insertUsage({
    runId: seedRuns.a1,
    attempt: 1,
    costUsd: 0.05,
    outcome: "failed",
    failureCause: "quota-exhausted",
    reportedAt: "2026-04-01T10:05:00.000Z",
  });
  insertUsage({
    runId: seedRuns.a1,
    attempt: 2,
    costUsd: 0.1,
    outcome: "succeeded",
    reportedAt: "2026-04-01T10:10:00.000Z",
  });
  insertUsage({
    runId: seedRuns.a2,
    attempt: 1,
    costUsd: 0.2,
    outcome: "succeeded",
    reportedAt: "2026-04-02T10:10:00.000Z",
  });

  const count = (table: "runs" | "triggers" | "retro_proposals" | "operations") =>
    Number(
      psqlValue(
        `SELECT count(*) FROM ${table} WHERE project_id = ${sqlLiteral(projectId)}`,
      ),
    );
  const triggerProposal = (requestedBy: string) =>
    JSON.parse(
      cli(
        "retro",
        "trigger",
        projectId,
        "--requested-by",
        requestedBy,
        "--json",
      ),
    ) as RetroProposalView;

  // Proposal creation remains advisory: pending and with no Trigger or Run.
  const triggersBase = count("triggers");
  const runsBase = count("runs");
  const first = triggerProposal("operator-56");
  assert.equal(first.status, "pending");
  assert.equal(first.requiresHumanDecision, true);
  assert.equal(first.authorizesEffect, false);
  assert.equal(count("triggers"), triggersBase);
  assert.equal(count("runs"), runsBase);
  const centerBefore = await client.get<{
    counts: { pendingProposals?: number; pendingDecisions: number };
    pendingDecisions: Array<{ kind: string; proposalId?: string }>;
  }>(`/api/decisions-center?projectId=${projectId}`);
  assert.equal(centerBefore.counts.pendingProposals, 1);
  assert.equal(
    centerBefore.pendingDecisions.some(
      (entry) => entry.kind === "retro-proposal" && entry.proposalId === first.id,
    ),
    true,
  );

  // CLI rejection: records reason, redacts secrets/private reasoning and creates no work.
  const cliReason = `motivo CLI com ${secret}`;
  const cliRecommendation = {
    source: "model/decisions#v1",
    choice: "accept",
    rationale: `recommendation should not authorize ${secret}`,
    reasoning: privateReasoning,
  };
  const rejectedCli = JSON.parse(
    cli(
      "retro",
      "reject",
      first.id,
      "--reason",
      cliReason,
      "--author",
      "operator-cli",
      "--recommendation",
      JSON.stringify(cliRecommendation),
      "--json",
    ),
  ) as DecisionResponse;
  assert.equal(rejectedCli.decision, "accepted");
  assert.equal(rejectedCli.effectiveChoice, "reject-retro-proposal");
  assert.equal(rejectedCli.materializedWork, false);
  assert.equal(rejectedCli.triggerId, null);
  assert.equal(rejectedCli.runId, null);
  assert.equal(rejectedCli.proposal.status, "rejected");
  assert.equal(rejectedCli.proposal.decision?.reason, "motivo CLI com [redacted]");
  assert.deepEqual(rejectedCli.operation.actor, {
    id: "operator-cli",
    surface: "cli",
  });
  assert.equal(
    rejectedCli.operation.input.reason,
    "motivo CLI com [redacted]",
  );
  assert.equal(rejectedCli.operation.decision, "accepted");
  assert.equal(rejectedCli.operation.effectiveChoice, "reject-retro-proposal");
  assert.equal(rejectedCli.operation.result.materializedWork, false);
  assert.equal(rejectedCli.operation.result.triggerId, null);
  assert.equal(rejectedCli.operation.result.runId, null);
  assert.equal(
    rejectedCli.operation.result.reason,
    "motivo CLI com [redacted]",
  );
  assert.equal(rejectedCli.operation.recommendation?.choice, "accept");
  assert.equal(
    rejectedCli.operation.recommendation?.rationale,
    "recommendation should not authorize [redacted]",
  );
  assert.equal(rejectedCli.operation.recommendation?.reasoning, undefined);
  assert(
    rejectedCli.operation.policies.some(
      (entry) => entry.name === "autonomy" && entry.ok === true,
    ),
  );
  const rejectedSerialized = JSON.stringify(rejectedCli);
  assert(!rejectedSerialized.includes(secret));
  assert(!rejectedSerialized.includes(privateReasoning));
  assert.equal(count("triggers"), triggersBase);
  assert.equal(count("runs"), runsBase);
  assert.equal(
    psqlValue(
      `SELECT status FROM retro_proposals WHERE id = ${sqlLiteral(first.id)}::uuid`,
    ),
    "rejected",
  );
  assert.equal(
    psqlValue(
      `SELECT decision->>'reason' FROM retro_proposals WHERE id = ${sqlLiteral(first.id)}::uuid`,
    ),
    "motivo CLI com [redacted]",
  );
  const showRejected = cli("retro", "show", first.id);
  assert(showRejected.includes("status: rejected"));
  assert(showRejected.includes("motivo CLI com [redacted]"));

  // Repeating a decision on a resolved proposal is blocked and audited without effect.
  const repeated = await fetch(`${url}/api/operations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "decide-retro-proposal",
      projectId,
      actor: { id: "operator-cli", surface: "api" },
      input: {
        proposalId: first.id,
        decision: "accept",
        reason: "duplicate decision attempt",
      },
    }),
  });
  assert.equal(repeated.status, 409);
  const repeatedBody = (await repeated.json()) as Record<string, any>;
  assert.equal(repeatedBody.decision, "blocked");
  assert.equal(repeatedBody.operation.effectiveChoice, "blocked");
  assert.equal(count("triggers"), triggersBase);
  assert.equal(count("runs"), runsBase);

  // Central archive: records reason and removes the proposal from the pending queue.
  const second = triggerProposal("operator-56");
  const archived = await client.post<DecisionResponse>(
    "/api/decisions-center/actions",
    {
      kind: "decide-retro-proposal",
      projectId,
      actor: { id: "operator-web", surface: "web" },
      input: {
        proposalId: second.id,
        decision: "archive",
        reason: "proposta obsoleta",
      },
    },
  );
  assert.equal(archived.decision, "accepted");
  assert.equal(archived.effectiveChoice, "archive-retro-proposal");
  assert.equal(archived.proposal.status, "archived");
  assert.equal(archived.proposal.decision?.reason, "proposta obsoleta");
  assert.equal(archived.operation.actor.surface, "web");
  assert.equal(archived.operation.result.materializedWork, false);
  assert.equal(count("triggers"), triggersBase);
  assert.equal(count("runs"), runsBase);
  const centerAfterArchive = await client.get<{
    counts: { pendingProposals?: number };
    retroProposals?: Array<{ id: string }>;
  }>(`/api/decisions-center?projectId=${projectId}`);
  assert.equal(centerAfterArchive.counts.pendingProposals, 0);
  assert.equal(centerAfterArchive.retroProposals?.length ?? 0, 0);

  // API acceptance: explicit human acceptance materializes a linked Trigger and Run.
  const third = triggerProposal("operator-56");
  const acceptedReason = `aceite humano com ${secret}`;
  const accepted = await client.post<DecisionResponse>("/api/operations", {
    kind: "decide-retro-proposal",
    projectId,
    actor: { id: "operator-api", surface: "api" },
    input: {
      proposalId: third.id,
      decision: "accept",
      reason: acceptedReason,
    },
    recommendation: {
      source: "model/decisions#v1",
      choice: "reject",
      rationale: `model prefers reject ${secret}`,
      reasoning: hiddenReasoning,
    },
  });
  assert.equal(accepted.decision, "accepted");
  assert.equal(accepted.effectiveChoice, "accept-retro-proposal");
  assert.equal(accepted.materializedWork, true);
  assert.match(accepted.triggerId ?? "", /^[0-9a-f-]{36}$/);
  assert.match(accepted.runId ?? "", /^[0-9a-f-]{36}$/);
  assert.equal(accepted.proposal.status, "accepted");
  assert.equal(accepted.proposal.decision?.reason, "aceite humano com [redacted]");
  assert.equal(accepted.proposal.decision?.materializedWork, true);
  assert.equal(accepted.proposal.decision?.triggerId, accepted.triggerId);
  assert.equal(accepted.proposal.decision?.runId, accepted.runId);
  assert.equal(accepted.operation.actor.surface, "api");
  assert.equal(accepted.operation.triggerId, accepted.triggerId);
  assert.equal(accepted.operation.runId, accepted.runId);
  assert.equal(accepted.operation.result.materializedWork, true);
  assert.equal(accepted.operation.recommendation?.choice, "reject");
  assert.equal(accepted.operation.recommendation?.reasoning, undefined);
  assert.equal(count("triggers"), triggersBase + 1);
  assert.equal(count("runs"), runsBase + 1);
  assert.equal(
    psqlValue(
      `SELECT task || '|' || event_type || '|' || trigger_value || '|' || author || '|' || run_id::text || '|' || identity
       FROM triggers WHERE id = ${sqlLiteral(accepted.triggerId!)}::uuid`,
    ),
    `implement|manual|retro-proposal-accepted|operator-api|${accepted.runId!}|retro-proposal:${third.id}`,
  );
  assert.equal(
    psqlValue(
      `SELECT (origin->>'kind') || '|' || (origin->>'source') || '|' || (origin->>'decisionId') || '|' || (origin->>'operationId')
       FROM triggers WHERE id = ${sqlLiteral(accepted.triggerId!)}::uuid`,
    ),
    `human-decision|retro-proposal-accepted|retro-proposal:${third.id}|${accepted.operation.id}`,
  );
  assert.equal(
    psqlValue(
      `SELECT status || '|' || task || '|' || ticket_ref || '|' || trigger_id::text || '|' || (origin->>'kind') || '|' || (origin->>'source')
       FROM runs WHERE id = ${sqlLiteral(accepted.runId!)}::uuid`,
    ),
    `queued|implement|retro-proposal:${third.id}|${accepted.triggerId!}|human-decision|retro-proposal-accepted`,
  );
  const acceptedPrompt = psqlValue(
    `SELECT prompt FROM runs WHERE id = ${sqlLiteral(accepted.runId!)}::uuid`,
  );
  assert(acceptedPrompt.includes("Retro proposal"));
  assert(acceptedPrompt.includes(third.problem ?? "Retrabalho"));
  assert(acceptedPrompt.includes("costPerAcceptedDeliveryUsd"));
  assert(!acceptedPrompt.includes(secret));
  assert.equal(
    Number(
      psqlValue(
        `SELECT count(*) FROM events WHERE run_id = ${sqlLiteral(accepted.runId!)}::uuid AND type = 'retro.proposal-decided'`,
      ),
    ),
    1,
  );
  assert.equal(
    Number(
      psqlValue(
        `SELECT count(*) FROM events WHERE run_id = ${sqlLiteral(accepted.runId!)}::uuid AND type = 'operation.recorded' AND data->>'effectiveChoice' = 'accept-retro-proposal'`,
      ),
    ),
    1,
  );

  // MCP rejection: same operation through the MCP adapter, surface forced to mcp, no work.
  const fourth = triggerProposal("operator-56");
  const mcpResult = await mcp.callTool("decide_retro_proposal", {
    projectId,
    actor: { id: "operator-mcp", surface: "web" },
    input: {
      proposalId: fourth.id,
      decision: "reject",
      reason: `rejeitado via MCP com ${secret}`,
    },
    recommendation: {
      source: "model/decisions#v1",
      choice: "accept",
      rationale: `must not authorize ${secret}`,
      reasoning: privateReasoning,
    },
  });
  assert.equal(mcpResult.isError, false);
  const mcpBody = mcpResult.payload as DecisionResponse;
  assert.equal(mcpBody.decision, "accepted");
  assert.equal(mcpBody.effectiveChoice, "reject-retro-proposal");
  assert.equal(mcpBody.proposal.status, "rejected");
  assert.equal(mcpBody.proposal.decision?.reason, "rejeitado via MCP com [redacted]");
  assert.deepEqual(mcpBody.operation.actor, {
    id: "operator-mcp",
    surface: "mcp",
  });
  assert.equal(mcpBody.operation.recommendation?.choice, "accept");
  assert.equal(mcpBody.operation.recommendation?.reasoning, undefined);
  assert.equal(mcpBody.operation.result.materializedWork, false);
  assert.equal(count("triggers"), triggersBase + 1);
  assert.equal(count("runs"), runsBase + 1);
  assert(!JSON.stringify(mcpBody).includes(secret));
  assert(!JSON.stringify(mcpBody).includes(privateReasoning));

  // Recommendation cannot authorize: even with recommendation accepted, low autonomy blocks.
  const fifth = triggerProposal("operator-56");
  psql(
    `UPDATE projects SET policy = jsonb_set(policy, '{autonomy}', '1'::jsonb) WHERE id = ${sqlLiteral(projectId)}`,
  );
  const blocked = await fetch(`${url}/api/operations`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      kind: "decide-retro-proposal",
      projectId,
      actor: { id: "operator-low-autonomy", surface: "api" },
      input: {
        proposalId: fifth.id,
        decision: "accept",
        reason: `tentativa com baixa autonomia ${secret}`,
      },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accept",
        rationale: `recommendation must not authorize ${secret}`,
        reasoning: hiddenReasoning,
      },
    }),
  });
  assert.equal(blocked.status, 403);
  const blockedBody = (await blocked.json()) as Record<string, any>;
  assert.equal(blockedBody.decision, "blocked");
  assert.equal(blockedBody.operation.effectiveChoice, "blocked");
  assert.equal(blockedBody.operation.recommendation.choice, "accept");
  assert.equal(blockedBody.operation.recommendation.reasoning, undefined);
  assert(
    blockedBody.operation.policies.some(
      (entry: any) => entry.name === "autonomy" && entry.ok === false,
    ),
  );
  assert.equal(count("triggers"), triggersBase + 1);
  assert.equal(count("runs"), runsBase + 1);
  assert.equal(
    psqlValue(
      `SELECT status FROM retro_proposals WHERE id = ${sqlLiteral(fifth.id)}::uuid`,
    ),
    "pending",
  );
  psql(
    `UPDATE projects SET policy = jsonb_set(policy, '{autonomy}', '2'::jsonb) WHERE id = ${sqlLiteral(projectId)}`,
  );
  const cleaned = await client.post<DecisionResponse>("/api/operations", {
    kind: "decide-retro-proposal",
    projectId,
    actor: { id: "operator-api", surface: "api" },
    input: {
      proposalId: fifth.id,
      decision: "archive",
      reason: "limpo após bloqueio auditado",
    },
  });
  assert.equal(cleaned.proposal.status, "archived");
  assert.equal(count("triggers"), triggersBase + 1);
  assert.equal(count("runs"), runsBase + 1);

  // Proposal detail/list/status/central and CLI expose resolved decisions and reasons.
  const detail = await client.get<RetroProposalView>(
    `/api/retro-proposals/${third.id}`,
  );
  assert.equal(detail.status, "accepted");
  assert.equal(detail.decision?.reason, "aceite humano com [redacted]");
  assert.equal(detail.decision?.triggerId, accepted.triggerId);
  assert.equal(detail.decision?.runId, accepted.runId);
  const pendingList = await client.get<RetroProposalView[]>(
    `/api/retro-proposals?projectId=${projectId}&status=pending`,
  );
  assert.equal(pendingList.length, 0);
  const rejectedList = await client.get<RetroProposalView[]>(
    `/api/retro-proposals?projectId=${projectId}&status=rejected`,
  );
  assert(
    rejectedList.some(
      (entry) =>
        entry.id === first.id && entry.decision?.reason === "motivo CLI com [redacted]",
    ),
  );
  const archivedList = await client.get<RetroProposalView[]>(
    `/api/retro-proposals?projectId=${projectId}&status=archived`,
  );
  assert(archivedList.some((entry) => entry.id === second.id));
  assert(archivedList.some((entry) => entry.id === fifth.id));
  const centerAfter = await client.get<{
    counts: { pendingProposals?: number };
    pendingDecisions: Array<{ kind: string }>;
  }>(`/api/decisions-center?projectId=${projectId}`);
  assert.equal(centerAfter.counts.pendingProposals, 0);
  assert.equal(
    centerAfter.pendingDecisions.some((entry) => entry.kind === "retro-proposal"),
    false,
  );
  assert.equal(centerAfter.pendingDecisions.length, 0);
  const statusApi = await client.get<{ retroProposals?: RetroProposalView[] }>(
    "/api/status",
  );
  assert.equal(
    (statusApi.retroProposals ?? []).some((entry) => entry.projectId === projectId),
    false,
  );
  const decisionsCli = cli("decisions", "--project", projectId);
  assert(decisionsCli.includes("Central de decisões"));
  assert(decisionsCli.includes("Decisões pendentes: nenhuma"));
  assert(!decisionsCli.includes("Retro proposta"));
  assert(decisionsCli.includes(`retro-proposal:${third.id}`));
  const operationsApi = await client.get<OperationView[]>(
    `/api/operations?projectId=${projectId}&kind=decide-retro-proposal`,
  );
  assert(
    operationsApi.some(
      (operation) =>
        operation.id === rejectedCli.operation.id &&
        operation.actor.surface === "cli" &&
        operation.effectiveChoice === "reject-retro-proposal",
    ),
  );
  assert(
    operationsApi.some(
      (operation) =>
        operation.id === archived.operation.id &&
        operation.actor.surface === "web",
    ),
  );
  assert(
    operationsApi.some(
      (operation) =>
        operation.id === accepted.operation.id &&
        operation.actor.surface === "api" &&
        operation.effectiveChoice === "accept-retro-proposal",
    ),
  );
  assert(
    operationsApi.some(
      (operation) =>
        operation.id === mcpBody.operation.id &&
        operation.actor.surface === "mcp",
    ),
  );
  assert(
    operationsApi.some(
      (operation) =>
        operation.id === blockedBody.operation.id &&
        operation.decision === "blocked" &&
        operation.effectiveChoice === "blocked",
    ),
  );
  const operationDetail = await client.get<OperationView>(
    `/api/operations/${accepted.operation.id}`,
  );
  assert.equal(operationDetail.effectiveChoice, "accept-retro-proposal");
  assert.equal(operationDetail.result.materializedWork, true);
  assert.equal(operationDetail.triggerId, accepted.triggerId);
  assert.equal(operationDetail.runId, accepted.runId);
  const operationsCli = cli(
    "operations",
    "--project",
    projectId,
    "--kind",
    "decide-retro-proposal",
    "--json",
  );
  assert(operationsCli.includes(accepted.operation.id));
  await client.get(
    `/api/operations/${accepted.operation.id}`,
  );

  // Audit rows and events never carry secrets or private reasoning.
  const operationText = psqlValue(
    `SELECT coalesce(string_agg(row_to_json(o)::text, ' '), '')
     FROM operations o WHERE o.project_id = ${sqlLiteral(projectId)}`,
  );
  for (const sensitive of [
    secret,
    privateReasoning,
    hiddenReasoning,
  ]) {
    assert(
      !operationText.includes(sensitive),
      `operations leaked sensitive content ${sensitive}`,
    );
  }
  const eventText = psqlValue(
    `SELECT coalesce(string_agg(e.data::text, ' '), '')
     FROM events e
     WHERE e.data->>'projectId' = ${sqlLiteral(projectId)}
        OR e.run_id = ${sqlLiteral(accepted.runId!)}::uuid`,
  );
  for (const sensitive of [
    secret,
    privateReasoning,
    hiddenReasoning,
  ]) {
    assert(
      !eventText.includes(sensitive),
      `events leaked sensitive content ${sensitive}`,
    );
  }
}
