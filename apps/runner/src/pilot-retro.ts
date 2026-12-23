import assert from "node:assert/strict";
import { join } from "node:path";
import type { RetroProposalView } from "@software-factory/core";

export interface RetroPilotContext {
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
}

interface RetroProposalRecordView extends RetroProposalView {
  id: string;
  createdAt: string;
}

interface DecisionsCenterView {
  generatedAt: string;
  projectId: string | null;
  counts: { pendingProposals: number; pendingDecisions: number };
  pendingDecisions: Array<{
    id: string;
    kind: string;
    source: string;
    projectId: string;
    proposalId: string;
    runId: null;
    status: string;
    title: string;
  }>;
  retroProposals: RetroProposalRecordView[];
}

export async function runRetroPilot(ctx: RetroPilotContext): Promise<void> {
  const { root, url, client, cli, psql, psqlValue, sqlLiteral } = ctx;
  const projectId = "fixture-retro-55";
  const blockedProjectId = "fixture-retro-55-blocked";
  const promptSecret = "RETRO-PILOT-PROMPT-SECRET-55";
  const errorSecret = "RETRO-PILOT-ERROR-SECRET-55";
  const ticketSecret = "ghp_" + "retro55".repeat(5);

  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model-a#low"],
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/projects", {
    id: blockedProjectId,
    name: blockedProjectId,
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: ["fixture/model-a#low"],
      maxConcurrentRuns: 1,
    },
  });
  await client.post("/api/maintenance/limits", {
    projectId,
    budgetUsd: 1,
    maxConcurrentRuns: 2,
  });

  const configuredCli = JSON.parse(
    cli("retro", "configure", projectId, "--sample", "2", "--json"),
  ) as {
    projectId: string;
    configured: boolean;
    trigger: { kind: string; sampleSize: number };
  };
  assert.equal(configuredCli.projectId, projectId);
  assert.equal(configuredCli.configured, true);
  assert.deepEqual(configuredCli.trigger, { kind: "sample", sampleSize: 2 });

  const runs = {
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
         ${sqlLiteral(`${promptSecret} ${input.ticketRef}`)},
         'succeeded',
         '{"diskMb":1,"memoryMb":1,"cpuCores":0.1}'::jsonb,
         'economy',
         ARRAY['attempt-1']::text[],
         ${sqlLiteral(errorSecret)},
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
         'acme/retro-pilot',
         ${sqlLiteral(`factory/run/${input.runId}`)},
         'dev',
         ${sqlLiteral(input.baseSha)},
         ${sqlLiteral(input.commitSha)},
         'published',
         ${input.prNumber},
         ${sqlLiteral(`https://github.example/acme/retro-pilot/pull/${input.prNumber}`)}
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
  const insertArtifact = (input: {
    runId: string;
    checksum: string;
  }) => {
    psql(
      `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata)
       VALUES (
         ${sqlLiteral(crypto.randomUUID())}::uuid,
         ${sqlLiteral(input.runId)}::uuid,
         'run-summary',
         '/tmp/retro-pilot-run-summary.json',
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
    id: runs.a1,
    ticketRef: `RETRO-PR-55 ${ticketSecret}`,
    createdAt: "2026-04-01T10:00:00.000Z",
    finishedAt: "2026-04-01T10:10:00.000Z",
  });
  insertRun({
    id: runs.a2,
    ticketRef: "RETRO-PR-56",
    createdAt: "2026-04-02T10:00:00.000Z",
    finishedAt: "2026-04-02T10:10:00.000Z",
  });
  insertEvent(
    runs.a1,
    "integration.granted",
    { runId: runs.a1, projectId, mode: "integration" },
    "2026-04-01T12:00:00.000Z",
  );
  insertEvent(
    runs.a1,
    "acceptance.granted",
    { runId: runs.a1, projectId, mode: "acceptance" },
    "2026-04-01T13:00:00.000Z",
  );
  insertEvent(
    runs.a2,
    "integration.granted",
    { runId: runs.a2, projectId, mode: "integration" },
    "2026-04-02T12:00:00.000Z",
  );
  insertEvent(
    runs.a2,
    "acceptance.granted",
    { runId: runs.a2, projectId, mode: "acceptance" },
    "2026-04-02T13:00:00.000Z",
  );
  insertPublication({
    runId: runs.a1,
    prNumber: 55,
    commitSha: commitA1,
    baseSha,
  });
  insertPublication({
    runId: runs.a2,
    prNumber: 56,
    commitSha: commitA2,
    baseSha,
  });
  insertProof({
    runId: runs.a1,
    kind: "delivery",
    evaluatedCommit: commitA1,
    checksum: "c".repeat(64),
  });
  insertProof({
    runId: runs.a2,
    kind: "verification",
    evaluatedCommit: commitA2,
    checksum: "d".repeat(64),
  });
  insertArtifact({ runId: runs.a1, checksum: "e".repeat(64) });
  insertArtifact({ runId: runs.a2, checksum: "f".repeat(64) });
  insertUsage({
    runId: runs.a1,
    attempt: 1,
    costUsd: 0.05,
    outcome: "failed",
    failureCause: "quota-exhausted",
    reportedAt: "2026-04-01T10:05:00.000Z",
  });
  insertUsage({
    runId: runs.a1,
    attempt: 2,
    costUsd: 0.1,
    outcome: "succeeded",
    reportedAt: "2026-04-01T10:10:00.000Z",
  });
  insertUsage({
    runId: runs.a2,
    attempt: 1,
    costUsd: 0.2,
    outcome: "succeeded",
    reportedAt: "2026-04-02T10:10:00.000Z",
  });

  const runsBefore = Number(
    psqlValue(`SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectId)}`),
  );
  const triggersBefore = Number(
    psqlValue(`SELECT count(*) FROM triggers WHERE project_id = ${sqlLiteral(projectId)}`),
  );
  const proposalsBefore = Number(
    psqlValue(`SELECT count(*) FROM retro_proposals WHERE project_id = ${sqlLiteral(projectId)}`),
  );

  const proposal = JSON.parse(
    cli(
      "retro",
      "trigger",
      projectId,
      "--requested-by",
      "operator-55",
      "--json",
    ),
  ) as RetroProposalRecordView;
  assert.match(proposal.id, /^[0-9a-f-]{36}$/);
  assert.equal(proposal.status, "pending");
  assert.equal(proposal.requiresHumanDecision, true);
  assert.equal(proposal.authorizesEffect, false);
  assert.equal(proposal.contractVersion, 1);
  assert.deepEqual(proposal.trigger, { kind: "sample", sampleSize: 2 });
  assert(String(proposal.problem).includes("1 de 3"));
  assert(String(proposal.hypothesis).length > 10);
  assert.equal(proposal.expectedMetric?.metric, "costPerAcceptedDeliveryUsd");
  assert.equal(proposal.expectedMetric?.baseline, 0.175);
  assert.equal(proposal.expectedMetric?.target, 0.1575);
  assert.equal(proposal.estimatedCostUsd, 0.175);
  assert.deepEqual(proposal.suggestedScope?.tasks, ["implement"]);
  assert.equal(proposal.origin?.source, "task-retro");
  assert.equal(proposal.origin?.projectId, projectId);
  assert.deepEqual(proposal.origin?.selectedRunIds, [runs.a1, runs.a2]);
  assert.deepEqual(
    proposal.origin?.selectedPrs?.map((entry) => entry.prNumber),
    [55, 56],
  );
  assert.equal(proposal.origin?.requestedBy, "operator-55");
  assert.equal(proposal.origin?.maintenance?.allowed, true);
  assert.equal(proposal.origin?.maintenance?.reason, "allowed");
  assert(
    proposal.artifacts?.every((entry: any) =>
      /^[0-9a-f]{64}$/.test(entry.checksum),
    ),
  );
  assert.match(proposal.inputChecksum ?? "", /^[0-9a-f]{64}$/);
  const serialized = JSON.stringify(proposal);
  for (const secret of [
    promptSecret,
    errorSecret,
    ticketSecret,
  ]) {
    assert(!serialized.includes(secret), `proposal leaked secret ${secret}`);
  }

  const runsAfter = Number(
    psqlValue(`SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectId)}`),
  );
  const triggersAfter = Number(
    psqlValue(`SELECT count(*) FROM triggers WHERE project_id = ${sqlLiteral(projectId)}`),
  );
  const proposalsAfter = Number(
    psqlValue(`SELECT count(*) FROM retro_proposals WHERE project_id = ${sqlLiteral(projectId)}`),
  );
  assert.equal(runsAfter, runsBefore);
  assert.equal(triggersAfter, triggersBefore);
  assert.equal(proposalsAfter, proposalsBefore + 1);
  const storedStatus = psqlValue(
    `SELECT status FROM retro_proposals WHERE id = ${sqlLiteral(proposal.id)}::uuid`,
  );
  assert.equal(storedStatus, "pending");
  const proposalEventRows = Number(
    psqlValue(
      `SELECT count(*) FROM events WHERE type = 'retro.proposal-recorded' AND data->>'proposalId' = ${sqlLiteral(proposal.id)}`,
    ),
  );
  assert.equal(proposalEventRows, 1);
  const retroEventText = psqlValue(
    `SELECT coalesce(string_agg(data::text, ' '), '') FROM events WHERE type IN ('retro.proposal-recorded', 'retro.configured', 'retro.blocked') AND (data->>'projectId' = ${sqlLiteral(projectId)} OR data->>'projectId' = ${sqlLiteral(blockedProjectId)})`,
  );
  assert(!retroEventText.includes(promptSecret));
  assert(!retroEventText.includes(errorSecret));
  assert(!retroEventText.includes(ticketSecret));

  const proposalsApi = await client.get<RetroProposalRecordView[]>(
    `/api/retro-proposals?projectId=${projectId}&status=pending`,
  );
  assert.equal(proposalsApi.length, 1);
  assert.equal(proposalsApi[0]!.id, proposal.id);
  const proposalApi = await client.get<RetroProposalRecordView>(
    `/api/retro-proposals/${proposal.id}`,
  );
  assert.equal(proposalApi.id, proposal.id);
  assert.equal(proposalApi.status, "pending");

  const center = await client.get<DecisionsCenterView>(
    `/api/decisions-center?projectId=${projectId}`,
  );
  assert.equal(center.counts.pendingProposals, 1);
  assert.equal(center.counts.pendingDecisions, 1);
  assert.equal(center.pendingDecisions[0]!.kind, "retro-proposal");
  assert.equal(center.pendingDecisions[0]!.proposalId, proposal.id);
  assert.equal(center.pendingDecisions[0]!.runId, null);
  assert.equal(center.pendingDecisions[0]!.status, "pending");
  assert.equal(center.retroProposals[0]!.id, proposal.id);

  const statusApi = await client.get<{
    retroProposals?: RetroProposalRecordView[];
  }>("/api/status");
  assert(
    statusApi.retroProposals?.some((entry) => entry.id === proposal.id),
    "status must expose pending retro proposal",
  );

  const listCli = JSON.parse(
    cli("retro", "proposals", "--project", projectId, "--json"),
  ) as RetroProposalRecordView[];
  assert.equal(listCli.length, 1);
  assert.equal(listCli[0]!.id, proposal.id);
  const showCli = cli("retro", "show", proposal.id);
  assert(showCli.includes(`Retro proposta ${proposal.id}`));
  assert(showCli.includes("status: pending"));
  assert(showCli.includes("problema:"));
  assert(showCli.includes("hipótese:"));
  assert(showCli.includes("métrica esperada:"));
  assert(showCli.includes("custo estimado:"));
  assert(showCli.includes("escopo sugerido:"));
  assert(showCli.includes("origem:"));
  assert(showCli.includes("acme/retro-pilot pr #55"));
  assert(showCli.includes("evidências ("));
  assert(showCli.includes("artefatos ("));
  assert(!showCli.includes(promptSecret));
  assert(!showCli.includes(ticketSecret));
  const decisionsCli = cli("decisions", "--project", projectId);
  assert(decisionsCli.includes("Central de decisões"));
  assert(decisionsCli.includes(proposal.id));
  assert(decisionsCli.includes("retro-proposal"));
  assert(decisionsCli.includes("status pending"));
  const statusCli = cli("status");
  assert(statusCli.includes("Propostas Retro pendentes"));
  assert(statusCli.includes(proposal.id.slice(0, 8)));
  const statusJsonCli = JSON.parse(cli("status", "--json")) as {
    retroProposals?: RetroProposalRecordView[];
  };
  assert(statusJsonCli.retroProposals?.some((entry) => entry.id === proposal.id));

  // Maintenance limits block a Retro before any proposal or Run is created.
  const blockedConfigured = JSON.parse(
    cli(
      "retro",
      "configure",
      blockedProjectId,
      "--sample",
      "1",
      "--json",
    ),
  ) as { configured: boolean };
  assert.equal(blockedConfigured.configured, true);
  const blockedRunsBefore = Number(
    psqlValue(`SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(blockedProjectId)}`),
  );
  const blockedTriggersBefore = Number(
    psqlValue(`SELECT count(*) FROM triggers WHERE project_id = ${sqlLiteral(blockedProjectId)}`),
  );
  const blockedResponse = await fetch(
    `${url}/api/projects/${blockedProjectId}/retro`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ requestedBy: "operator-55" }),
    },
  );
  assert.equal(blockedResponse.status, 409);
  const blockedBody = (await blockedResponse.json()) as Record<string, any>;
  assert.equal(blockedBody.blocked, true);
  assert.equal(blockedBody.reason, "maintenance-budget-unconfigured");
  assert.equal(
    Number(
      psqlValue(`SELECT count(*) FROM retro_proposals WHERE project_id = ${sqlLiteral(blockedProjectId)}`),
    ),
    0,
  );
  assert.equal(
    Number(
      psqlValue(`SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(blockedProjectId)}`),
    ),
    blockedRunsBefore,
  );
  assert.equal(
    Number(
      psqlValue(`SELECT count(*) FROM triggers WHERE project_id = ${sqlLiteral(blockedProjectId)}`),
    ),
    blockedTriggersBefore,
  );
  assert.equal(
    Number(
      psqlValue(
        `SELECT count(*) FROM events WHERE type = 'retro.blocked' AND data->>'projectId' = ${sqlLiteral(blockedProjectId)} AND data->>'reason' = 'maintenance-budget-unconfigured'`,
      ),
    ),
    1,
  );
}
