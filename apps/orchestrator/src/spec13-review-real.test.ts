import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  DELIVERY_FLOW_DEFINITION_CONTENT_V1,
  buildRetroProposal,
  codeDeliveryDiffChecksum,
  createCodeDeliveryContract,
  parseCodeDeliveryArtifact,
  type RetroIntegratedDeliveryRecord,
} from "@software-factory/core";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const SOCKET_HOST = "/tmp";
let postgresAvailable = false;
try {
  execFileSync(
    "psql",
    [
      "-h",
      SOCKET_HOST,
      "-d",
      "postgres",
      "-X",
      "-q",
      "-At",
      "-c",
      "SELECT 1",
    ],
    { stdio: "ignore" },
  );
  postgresAvailable = true;
} catch {
  postgresAvailable = false;
}

const databaseName = `sf_spec13_review_${crypto
  .randomUUID()
  .replaceAll("-", "")
  .slice(0, 12)}`;
const connectionString = `postgres:///${databaseName}?host=${SOCKET_HOST}`;
interface Queryable {
  query(sql: string, params?: unknown[]): Promise<{ rows: any[] }>;
}
let store: FactoryStore;
let pool: Queryable;

function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST" | "DELETE",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

async function seedProject(
  id: string,
  policy: Record<string, unknown> = {},
): Promise<void> {
  await store.upsertProject({
    id,
    name: id,
    repoPath: `/tmp/${id}`,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: ["provider/model#low"],
      ...policy,
    },
  });
}

async function seedRun(input: {
  id?: string;
  projectId: string;
  task?: string;
  status?: string;
  ticketRef?: string;
  prompt?: string;
  result?: Record<string, unknown> | null;
  createdAt?: string;
  finishedAt?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  attempts?: string[];
}): Promise<string> {
  const id = input.id ?? crypto.randomUUID();
  await pool.query(
    `INSERT INTO runs
      (id, project_id, task, ticket_ref, prompt, status, requirements, model_tier,
       result, created_at, started_at, finished_at, base_ref, base_commit, attempts)
     VALUES ($1::uuid, $2, $3, $4, $5, $6, '{"diskMb":1,"memoryMb":1,"cpuCores":0.1}'::jsonb,
             'economy', $7::jsonb, $8::timestamptz, $8::timestamptz, $9::timestamptz,
             $10, $11, $12::text[])`,
    [
      id,
      input.projectId,
      input.task ?? "implement",
      input.ticketRef ?? "T-1",
      input.prompt ?? "fixture",
      input.status ?? "succeeded",
      input.result ? JSON.stringify(input.result) : null,
      input.createdAt ?? "2026-01-01T10:00:00.000Z",
      input.finishedAt === undefined
        ? "2026-01-01T10:10:00.000Z"
        : input.finishedAt,
      input.baseRef ?? "refs/remotes/origin/dev",
      input.baseCommit ?? null,
      input.attempts ?? [],
    ],
  );
  return id;
}

async function seedProof(input: {
  runId: string;
  projectId: string;
  kind: string;
  evaluatedCommit: string;
  baseCommit?: string;
  checksum?: string;
  validity?: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO run_proofs
      (id, run_id, project_id, kind, base_ref, base_commit, evaluated_commit,
       evidence, validity)
     VALUES ($1::uuid, $2::uuid, $3, $4, 'refs/remotes/origin/dev', $5, $6,
             $7::jsonb, $8)
     ON CONFLICT (run_id, kind) DO NOTHING`,
    [
      crypto.randomUUID(),
      input.runId,
      input.projectId,
      input.kind,
      input.baseCommit ?? "1".repeat(40),
      input.evaluatedCommit,
      JSON.stringify([
        {
          kind: `${input.kind}-evidence`,
          checksum: input.checksum ?? "c".repeat(64),
        },
      ]),
      input.validity ?? "current",
    ],
  );
}

async function seedActiveCapacityReservation(
  runId: string,
  projectId: string,
  task: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO capacity_reservations
      (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores,
       state, expires_at)
     VALUES ($1::uuid, $2::uuid, 'runner-1', $3, $4, 1, 1, 0.1, 'active',
             now() + interval '1 hour')`,
    [crypto.randomUUID(), runId, projectId, task],
  );
}

async function seedEvent(
  runId: string | null,
  type: string,
  data: Record<string, unknown>,
  createdAt: string,
): Promise<void> {
  await pool.query(
    `INSERT INTO events (run_id, type, data, created_at)
     VALUES ($1::uuid, $2, $3::jsonb, $4::timestamptz)`,
    [runId, type, JSON.stringify(data), createdAt],
  );
}

async function seedAttemptUsage(input: {
  runId: string;
  projectId: string;
  task: string;
  attempt: number;
  spec: string;
  costUsd: number;
  reportedAt: string;
  outcome?: string;
}): Promise<void> {
  await pool.query(
    `INSERT INTO attempt_usage
      (id, run_id, project_id, task, attempt, runner_id, harness, provider, model,
       effort, spec, input_tokens, output_tokens, reasoning_tokens,
       cache_read_tokens, cache_write_tokens, total_tokens, cost_usd, duration_ms,
       outcome, failure_cause, reported_at)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5, 'runner-1', 'fixture', 'provider',
             'model', 'low', $6, 100, 20, 0, 0, 0, 120, $7, 1000, $8, NULL,
             $9::timestamptz)`,
    [
      crypto.randomUUID(),
      input.runId,
      input.projectId,
      input.task,
      input.attempt,
      input.spec,
      input.costUsd,
      input.outcome ?? "succeeded",
      input.reportedAt,
    ],
  );
}

beforeAll(async () => {
  if (!postgresAvailable) return;
  execFileSync("createdb", ["-h", SOCKET_HOST, databaseName]);
  store = new FactoryStore(connectionString);
  await store.init();
  pool = (store as unknown as { pool: Queryable }).pool;
});

afterAll(async () => {
  if (!postgresAvailable) return;
  await store?.close().catch(() => undefined);
  try {
    execFileSync(
      "psql",
      [
        "-h",
        SOCKET_HOST,
        "-d",
        "postgres",
        "-X",
        "-q",
        "-At",
        "-c",
        `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = ${sqlLiteral(databaseName)}`,
      ],
      { stdio: "ignore" },
    );
  } catch {
    // Best effort cleanup.
  }
  try {
    execFileSync("dropdb", ["-h", SOCKET_HOST, "--if-exists", databaseName], {
      stdio: "ignore",
    });
  } catch {
    // Best effort cleanup.
  }
});

describe("spec #13 real-store review fixes", () => {
  test("classifies published deliveries in flow, cost and Retro metrics with child proof evidence", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-published";
    await seedProject(projectId);
    const commitA = "a".repeat(40);
    const commitB = "b".repeat(40);
    const runA = await seedRun({
      projectId,
      ticketRef: "PUB-1",
      result: { codeDelivery: { commitSha: commitA } },
      createdAt: "2026-01-01T10:00:00.000Z",
      finishedAt: "2026-01-01T10:10:00.000Z",
      baseCommit: "1".repeat(40),
    });
    const runB = await seedRun({
      projectId,
      ticketRef: "PUB-2",
      result: { codeDelivery: { commitSha: commitB } },
      createdAt: "2026-01-02T10:00:00.000Z",
      finishedAt: "2026-01-02T10:10:00.000Z",
      baseCommit: "1".repeat(40),
    });
    await seedProof({
      runId: runA,
      projectId,
      kind: "delivery",
      evaluatedCommit: commitA,
    });
    await seedProof({
      runId: runB,
      projectId,
      kind: "delivery",
      evaluatedCommit: commitB,
    });
    await seedEvent(
      runA,
      "integration.granted",
      { runId: runA, projectId },
      "2026-01-01T11:00:00.000Z",
    );
    await seedEvent(
      runB,
      "integration.granted",
      { runId: runB, projectId },
      "2026-01-02T11:00:00.000Z",
    );
    await seedEvent(
      runB,
      "acceptance.granted",
      { runId: runB, projectId },
      "2026-01-02T11:30:00.000Z",
    );
    for (const [runId, commit, createdAt] of [
      [runA, commitA, "2026-01-01T12:00:00.000Z"],
      [runB, commitB, "2026-01-02T12:00:00.000Z"],
    ] as const) {
      await pool.query(
        `INSERT INTO run_environment_publications
          (id, run_id, project_id, environment, base_ref, base_commit,
           evaluated_commit, status, created_at)
         VALUES ($1::uuid, $2::uuid, $3, 'staging', 'refs/remotes/origin/dev',
                 $4, $5, 'published', $6::timestamptz)`,
        [
          crypto.randomUUID(),
          runId,
          projectId,
          "1".repeat(40),
          commit,
          createdAt,
        ],
      );
      await seedAttemptUsage({
        runId,
        projectId,
        task: "implement",
        attempt: 1,
        spec: "provider/model#low",
        costUsd: 1,
        reportedAt: createdAt,
      });
    }

    const flow = await store.getDeliveryFlowMetrics({ projectId });
    expect(flow.summary.acceptedDeliveries).toBe(2);
    expect(
      flow.byRun.map((run) => [run.runId, run.acceptanceState]),
    ).toEqual([
      [runA, "delivery-published"],
      [runB, "delivery-published"],
    ]);
    const cost = await store.getCostPerAcceptedDeliveryMetrics({ projectId });
    expect(cost.summary).toMatchObject({
      acceptedDeliveries: 2,
      totalCostUsd: 2,
      costPerAcceptedDeliveryUsd: 1,
    });

    const reviewRun = await seedRun({
      projectId,
      task: "automated-review",
      ticketRef: "PUB-1-REVIEW",
      result: { codeDelivery: { commitSha: commitA } },
      createdAt: "2026-01-01T10:15:00.000Z",
      finishedAt: "2026-01-01T10:20:00.000Z",
      baseCommit: "1".repeat(40),
    });
    const validationRun = await seedRun({
      projectId,
      task: "integration-validation",
      ticketRef: "PUB-1-VALIDATION",
      result: { codeDelivery: { commitSha: commitA } },
      createdAt: "2026-01-01T10:25:00.000Z",
      finishedAt: "2026-01-01T10:30:00.000Z",
      baseCommit: "1".repeat(40),
    });
    await pool.query(
      `INSERT INTO run_reviews
        (id, review_run_id, source_run_id, branch_owner_run_id, project_id,
         status, base_ref, base_commit, evaluated_commit, diff_checksum,
         source_context_checksum, source_delivery_checksum)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $3::uuid, $4, 'approved',
               'refs/remotes/origin/dev', $5, $6, $7, $7, $7)`,
      [
        crypto.randomUUID(),
        reviewRun,
        runA,
        projectId,
        "1".repeat(40),
        commitA,
        "d".repeat(64),
      ],
    );
    await pool.query(
      `INSERT INTO run_validations
        (id, validation_run_id, source_run_id, review_run_id, branch_owner_run_id,
         project_id, status, base_ref, base_commit, evaluated_commit, verdict)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $3::uuid, $5, 'valid',
               'refs/remotes/origin/dev', $6, $7, 'valid')`,
      [
        crypto.randomUUID(),
        validationRun,
        runA,
        reviewRun,
        projectId,
        "1".repeat(40),
        commitA,
      ],
    );
    await seedProof({
      runId: reviewRun,
      projectId,
      kind: "review",
      evaluatedCommit: commitA,
      checksum: "e".repeat(64),
    });
    await seedProof({
      runId: validationRun,
      projectId,
      kind: "validation",
      evaluatedCommit: commitA,
      checksum: "f".repeat(64),
    });

    const deliveries = await store.listRetroIntegratedDeliveries(projectId);
    expect(deliveries).toHaveLength(2);
    for (const delivery of deliveries) {
      expect(delivery.acceptanceState).toBe("delivery-published");
    }
    const firstDelivery = deliveries.find(
      (entry) => entry.runId === runA,
    ) as RetroIntegratedDeliveryRecord;
    expect(firstDelivery.proofs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: "review",
          runId: reviewRun,
          evaluatedCommit: commitA,
        }),
        expect.objectContaining({
          kind: "validation",
          runId: validationRun,
          evaluatedCommit: commitA,
        }),
      ]),
    );
    const built = buildRetroProposal({
      projectId,
      trigger: { kind: "sample", sampleSize: 2 },
      deliveries,
      generatedAt: "2026-01-04T00:00:00.000Z",
    });
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(
      built.proposal.metrics.find((entry) => entry.scope === "sample")?.values
        .acceptedDeliveries,
    ).toBe(2);
    expect(
      built.proposal.evidence.some(
        (entry) =>
          entry.kind === "proof" &&
          entry.proofKind === "review" &&
          entry.runId === reviewRun,
      ),
    ).toBe(true);
  });

  test("triggerRatchet blocks at intake when implementation is paused and refreshes queues/events/origin", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-ratchet-paused";
    await seedProject(projectId, {
      implementationPauseMode: "paused",
      implementationPauseReason: "review queue saturated",
    });
    await store.upsertMaintenanceLimits({
      projectId,
      budgetUsd: 5,
      maxConcurrentRuns: 2,
    });
    await store.upsertRatchetConfig({
      projectId,
      intervalSeconds: 600,
      maxFiles: 2,
      maxChangedLines: 20,
    });
    const item = await store.addRatchetDebtItem({
      projectId,
      key: "pause-item",
      title: "Pause bounded debt",
      description: "Bounded cleanup",
      area: "src",
      paths: ["src"],
      evidence: ["incident:INC-1"],
      priority: 50,
    });
    const triggered = await store.triggerRatchet({
      projectId,
      source: "policy",
      now: "2026-01-05T12:00:00.000Z",
    });
    expect(triggered.status).toBe("selected");
    expect(triggered.run?.status).toBe("blocked");
    expect(triggered.run?.finishedAt).not.toBeNull();
    expect(triggered.run?.result).toMatchObject({
      reason: "implementation-paused",
    });
    const runId = triggered.run!.id;
    const events = await pool.query(
      "SELECT type, data FROM events WHERE run_id = $1::uuid ORDER BY id ASC",
      [runId],
    );
    const types = events.rows.map((row) => String(row.type));
    expect(types).toEqual(
      expect.arrayContaining([
        "run.created",
        "queue.implementation-blocked",
        "run.blocked",
        "ratchet.selected",
      ]),
    );
    const created = events.rows.find(
      (row) => String(row.type) === "run.created",
    );
    expect(created?.data).toMatchObject({
      task: "ratchet",
      status: "blocked",
      origin: expect.objectContaining({ kind: "automation" }),
      lineage: expect.objectContaining({ lineageKind: "trigger" }),
    });
    const queues = await store.listRunQueues({ projectId });
    expect(queues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          projectId,
          task: "ratchet",
          status: "blocked",
          count: 1,
        }),
      ]),
    );
    const regime = await store.getQueueRegime(projectId);
    expect(regime).toMatchObject({
      regime: "paused",
      implementationPaused: true,
    });
    const items = await store.listRatchetDebtItems({ projectId });
    expect(items.find((entry) => entry.id === item.id)?.status).toBe("open");
    const released = events.rows.find(
      (row) => String(row.type) === "ratchet.debt-released",
    );
    expect(released?.data).toMatchObject({
      reason: "implementation-paused",
      outcome: "blocked",
    });
  });

  test("ratchet debt item lifecycle releases on failure, allows re-trigger and completes on success", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-ratchet-life";
    await seedProject(projectId);
    await store.upsertMaintenanceLimits({
      projectId,
      budgetUsd: 5,
      maxConcurrentRuns: 2,
    });
    await store.upsertRatchetConfig({
      projectId,
      intervalSeconds: 600,
      maxFiles: 2,
      maxChangedLines: 20,
    });
    const item = await store.addRatchetDebtItem({
      projectId,
      key: "life-item",
      title: "Lifecycle bounded debt",
      description: "Bounded cleanup",
      area: "src",
      paths: ["src"],
      evidence: ["incident:INC-2"],
      priority: 50,
    });
    const first = await store.triggerRatchet({
      projectId,
      source: "policy",
      now: "2026-01-05T12:00:00.000Z",
    });
    expect(first.status).toBe("selected");
    const firstRunId = first.run!.id;
    await pool.query(
      "UPDATE runs SET assigned_runner = 'runner-1', fencing_token = 1, status = 'assigned' WHERE id = $1::uuid",
      [firstRunId],
    );
    await seedActiveCapacityReservation(firstRunId, projectId, "ratchet");
    const failed = await store.updateRunStatus(firstRunId, "failed", {
      runnerId: "runner-1",
      fencingToken: 1,
      error: "boom",
    });
    expect(failed?.status).toBe("failed");
    let itemNow = (
      await store.listRatchetDebtItems({ projectId, status: "open" })
    ).find((entry) => entry.id === item.id);
    expect(itemNow?.status).toBe("open");
    const released = await pool.query(
      "SELECT data FROM events WHERE run_id = $1::uuid AND type = 'ratchet.debt-released'",
      [firstRunId],
    );
    expect(released.rows[0]?.data).toMatchObject({
      key: "life-item",
      status: "failed",
      reason: "boom",
    });

    const second = await store.triggerRatchet({
      projectId,
      source: "policy",
      now: "2026-01-05T12:10:00.000Z",
    });
    expect(second.status).toBe("selected");
    const secondRun = second.run!;
    expect(secondRun.id).not.toBe(firstRunId);
    expect(
      (
        await store.listRatchetDebtItems({
          projectId,
          status: "selected",
        })
      ).find((entry) => entry.id === item.id)?.selectedRunId,
    ).toBe(secondRun.id);

    const baseCommit = "a".repeat(40);
    const commitSha = "b".repeat(40);
    const diff = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1 @@",
      "-old",
      "+new",
      "",
    ].join("\n");
    const reportContent = "# report\n";
    const summaryContent = `${JSON.stringify({
      runId: secondRun.id,
      task: "ratchet",
      commitSha,
    })}\n`;
    const contract = createCodeDeliveryContract({
      runId: secondRun.id,
      task: "ratchet",
      baseSha: baseCommit,
      commitSha,
      diff,
      checks: [
        {
          name: "diff-check",
          command: "git diff --check",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: "c".repeat(64),
          durationMs: 1,
        },
      ],
      evidence: [
        {
          kind: "diff",
          checksum: codeDeliveryDiffChecksum(diff),
          bytes: diff.length,
        },
        {
          kind: "report",
          checksum: sha256(reportContent),
          bytes: reportContent.length,
        },
        {
          kind: "run-summary",
          checksum: sha256(summaryContent),
          bytes: summaryContent.length,
        },
      ],
    });
    const artifactContent = JSON.stringify(contract);
    const parsed = parseCodeDeliveryArtifact(artifactContent);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    await pool.query(
      "UPDATE runs SET assigned_runner = 'runner-1', fencing_token = 2, status = 'assigned' WHERE id = $1::uuid",
      [secondRun.id],
    );
    await seedActiveCapacityReservation(secondRun.id, projectId, "ratchet");
    const running = await store.updateRunStatus(secondRun.id, "running", {
      runnerId: "runner-1",
      fencingToken: 2,
      result: {
        baseRef: "refs/remotes/origin/dev",
        baseCommit,
      },
    });
    expect(running?.status).toBe("running");
    for (const [kind, content] of [
      ["report", reportContent],
      ["run-summary", summaryContent],
      ["code-delivery", artifactContent],
    ] as const) {
      await pool.query(
        `INSERT INTO artifacts (id, run_id, kind, path, checksum, metadata, content)
         VALUES ($1::uuid, $2::uuid, $3, $4, $5, '{}'::jsonb, $6)`,
        [
          crypto.randomUUID(),
          secondRun.id,
          kind,
          `${kind}.json`,
          sha256(content),
          content,
        ],
      );
    }
    const succeeded = await store.updateRunStatus(secondRun.id, "succeeded", {
      runnerId: "runner-1",
      fencingToken: 2,
      result: {
        baseRef: "refs/remotes/origin/dev",
        baseCommit,
        codeDelivery: parsed.summary,
      },
    });
    expect(succeeded?.status).toBe("succeeded");
    itemNow = (
      await store.listRatchetDebtItems({ projectId, status: "completed" })
    ).find((entry) => entry.id === item.id);
    expect(itemNow?.status).toBe("completed");
    const completedEvent = await pool.query(
      "SELECT data FROM events WHERE run_id = $1::uuid AND type = 'ratchet.debt-completed'",
      [secondRun.id],
    );
    expect(completedEvent.rows[0]?.data).toMatchObject({
      key: "life-item",
      status: "completed",
    });
  });

  test("self-maintenance approval survives more than 500 newer operations and concurrent decisions stay atomic and ordered", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-factory-real";
    await store.upsertProject({
      id: projectId,
      name: "software-factory",
      repoPath: "/repo-factory",
      gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: ["provider/model#low"],
        selfMaintenance: { enabled: true },
      },
    });
    const baseCommit = "a".repeat(40);
    const deliveredCommit = "b".repeat(40);
    const seedSelfMaintenanceCandidate = async (ticket: string) => {
      const runId = await seedRun({
        projectId,
        task: "implement",
        ticketRef: ticket,
        result: {
          baseRef: "refs/remotes/origin/dev",
          baseCommit,
          codeDelivery: { commitSha: deliveredCommit },
        },
        baseRef: "refs/remotes/origin/dev",
        baseCommit,
      });
      const reviewRunId = await seedRun({
        projectId,
        task: "automated-review",
        ticketRef: `${ticket}-REVIEW`,
        result: { commitSha: deliveredCommit },
        baseRef: "refs/remotes/origin/dev",
        baseCommit,
      });
      await pool.query(
        `INSERT INTO run_reviews
          (id, review_run_id, source_run_id, branch_owner_run_id, project_id,
           status, base_ref, base_commit, evaluated_commit, diff_checksum,
           source_context_checksum, source_delivery_checksum, verdict, reviewer)
         VALUES ($1::uuid, $2::uuid, $3::uuid, $3::uuid, $4, 'approved',
                 'refs/remotes/origin/dev', $5, $6, $7, $7, $7, 'approved',
                 $8::jsonb)`,
        [
          crypto.randomUUID(),
          reviewRunId,
          runId,
          projectId,
          baseCommit,
          deliveredCommit,
          "d".repeat(64),
          JSON.stringify({
            runId: reviewRunId,
            runnerId: "review-runner",
            role: "reviewer",
            harness: "opencode",
            agent: "provider/model#low",
          }),
        ],
      );
      await seedProof({
        runId: reviewRunId,
        projectId,
        kind: "review",
        baseCommit,
        evaluatedCommit: deliveredCommit,
      });
      return runId;
    };
    const handler = createOrchestratorFetch(store, {
      FACTORY_GITHUB_TOKEN: "fixture-token",
    });

    const runId = await seedSelfMaintenanceCandidate("FACTORY-REAL-1");
    const approval = await request(
      handler,
      "POST",
      `/api/runs/${runId}/self-maintenance/approval`,
      {
        decision: "approve",
        actor: { id: "alice", surface: "api" },
        reason: "approved before unrelated history",
      },
    );
    expect(approval.status).toBe(201);
    const unrelated = Array.from({ length: 520 }, () => crypto.randomUUID());
    await pool.query(
      `INSERT INTO operations
        (id, project_id, kind, actor, input, decision, policies, alternatives,
         effective_choice, result, cleanup, created_at)
       SELECT id::uuid, $1, 'pause-implementations',
              '{"id":"alice","surface":"api"}'::jsonb, '{}'::jsonb, 'blocked',
              '[]'::jsonb, '[]'::jsonb, 'blocked', '{}'::jsonb, '{}'::jsonb,
              now() + (row_number() over () * interval '1 millisecond')
       FROM unnest($2::text[]) AS id`,
      [projectId, unrelated],
    );
    const state = await request(
      handler,
      "GET",
      `/api/runs/${runId}/self-maintenance`,
    );
    expect(state.status).toBe(200);
    expect(state.body).toMatchObject({
      status: "approved",
      allowed: true,
      humanApproval: {
        status: "approved",
        actorId: "alice",
      },
    });

    const concurrentRunId = await seedSelfMaintenanceCandidate(
      "FACTORY-REAL-2",
    );
    const [approve, reject] = await Promise.all([
      request(
        handler,
        "POST",
        `/api/runs/${concurrentRunId}/self-maintenance/approval`,
        {
          decision: "approve",
          actor: { id: "bob", surface: "api" },
          reason: "concurrent approve",
        },
      ),
      request(
        handler,
        "POST",
        `/api/runs/${concurrentRunId}/self-maintenance/approval`,
        {
          decision: "reject",
          actor: { id: "carol", surface: "api" },
          reason: "concurrent reject",
        },
      ),
    ]);
    expect(approve.status).toBe(201);
    expect(reject.status).toBe(201);
    const decisions = await pool.query(
      `SELECT id::text AS id, kind, created_at, input->>'decisionId' AS decision_id
       FROM operations
       WHERE project_id = $1
         AND kind IN ('approve-decision', 'reject-decision')
         AND COALESCE(input->>'decisionId', result->>'decisionId') = $2
       ORDER BY created_at ASC, id ASC`,
      [projectId, `self-maintenance:${concurrentRunId}:${deliveredCommit}`],
    );
    expect(decisions.rows).toHaveLength(2);
    const timestamps = decisions.rows.map((row) =>
      new Date(row.created_at).getTime(),
    );
    expect(timestamps[0]).toBeLessThan(timestamps[1]!);
    const decisionEvents = await pool.query(
      `SELECT data FROM events
       WHERE run_id = $1::uuid AND type = 'self-maintenance.decision'`,
      [concurrentRunId],
    );
    expect(decisionEvents.rows).toHaveLength(2);
    expect(
      decisionEvents.rows
        .map((row) => row.data.humanDecision?.operationId)
        .sort(),
    ).toEqual(decisions.rows.map((row) => row.id).sort());
    const concurrentState = await request(
      handler,
      "GET",
      `/api/runs/${concurrentRunId}/self-maintenance`,
    );
    const latest = decisions.rows[1]!;
    expect(concurrentState.body.status).toBe(
      latest.kind === "approve-decision" ? "approved" : "rejected",
    );
    expect(concurrentState.body.humanApproval.operationId).toBe(latest.id);
  });

  test("triggerRatchet re-sanitizes persisted debt item data, artifact, selection and events with known secrets", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-ratchet-secret";
    const knownSecret = "AIzaSyRatchetPersistedSecret1234567890";
    await seedProject(projectId);
    await store.upsertMaintenanceLimits({
      projectId,
      budgetUsd: 5,
      maxConcurrentRuns: 2,
    });
    await store.upsertRatchetConfig({
      projectId,
      intervalSeconds: 600,
    });
    const item = await store.addRatchetDebtItem({
      projectId,
      key: "secret-item",
      title: `cleanup ${knownSecret}`,
      description: `bounded ${knownSecret}`,
      area: "src",
      paths: ["src"],
      evidence: [`incident:${knownSecret}`],
      priority: 50,
    });
    expect(item.title).toContain(knownSecret);
    const triggered = await store.triggerRatchet({
      projectId,
      source: "policy",
      now: "2026-01-05T12:00:00.000Z",
      knownSecrets: [knownSecret],
    });
    expect(triggered.status).toBe("selected");
    const runId = triggered.run!.id;
    expect(JSON.stringify(triggered)).not.toContain(knownSecret);
    const runRow = await pool.query(
      "SELECT prompt FROM runs WHERE id = $1::uuid",
      [runId],
    );
    expect(String(runRow.rows[0]?.prompt)).not.toContain(knownSecret);
    const itemRow = await pool.query(
      "SELECT title, description, evidence FROM ratchet_debt_items WHERE id = $1::uuid",
      [item.id],
    );
    expect(JSON.stringify(itemRow.rows[0])).not.toContain(knownSecret);
    expect(String(itemRow.rows[0]?.title)).toContain("[redacted]");
    const artifact = await pool.query(
      "SELECT content FROM artifacts WHERE run_id = $1::uuid AND kind = 'ratchet-selection'",
      [runId],
    );
    expect(String(artifact.rows[0]?.content)).not.toContain(knownSecret);
    const selection = await pool.query(
      "SELECT title, evidence FROM ratchet_selections WHERE run_id = $1::uuid",
      [runId],
    );
    expect(JSON.stringify(selection.rows[0])).not.toContain(knownSecret);
    const events = await pool.query(
      "SELECT data FROM events WHERE run_id = $1::uuid",
      [runId],
    );
    expect(JSON.stringify(events.rows)).not.toContain(knownSecret);
  });

  test("blocked ratchet runs cannot be requeued or responded to into selection-less runs", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-ratchet-derived";
    await seedProject(projectId, {
      implementationPauseMode: "paused",
      implementationPauseReason: "pause",
    });
    await store.upsertMaintenanceLimits({
      projectId,
      budgetUsd: 5,
      maxConcurrentRuns: 2,
    });
    await store.upsertRatchetConfig({
      projectId,
      intervalSeconds: 600,
      maxFiles: 2,
      maxChangedLines: 20,
    });
    await store.addRatchetDebtItem({
      projectId,
      key: "derived-item",
      title: "Blocked ratchet item",
      description: "Bounded cleanup",
      area: "src",
      paths: ["src"],
      evidence: ["incident:INC-2"],
      priority: 50,
    });
    const triggered = await store.triggerRatchet({
      projectId,
      source: "policy",
      now: "2026-01-05T12:00:00.000Z",
    });
    expect(triggered.status).toBe("selected");
    const runId = triggered.run!.id;
    expect(triggered.run!.status).toBe("blocked");
    const handler = createOrchestratorFetch(store, {});
    const requeue = await request(
      handler,
      "POST",
      `/api/runs/${runId}/requeue`,
      {},
    );
    expect(requeue.status).toBe(400);
    expect(String(requeue.body.error)).toContain("ratchet schedule");
    expect(requeue.body.operation).toMatchObject({
      kind: "retry-blocked-run",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    const respond = await request(
      handler,
      "POST",
      `/api/runs/${runId}/respond`,
      {
        reason: "human continuation",
        content: { summary: "continue" },
      },
    );
    expect(respond.status).toBe(400);
    expect(String(respond.body.error)).toContain("ratchet schedule");
    expect(respond.body.operation).toMatchObject({
      kind: "respond-to-blocked",
      decision: "blocked",
      effectiveChoice: "blocked",
    });
    const legacy = await request(
      handler,
      "POST",
      `/api/runs/${runId}/respond`,
      { response: "continue" },
    );
    expect(legacy.status).toBe(400);
    expect(String(legacy.body.error)).toContain("ratchet schedule");
    await expect(store.requeueBlockedRun(runId)).rejects.toThrow(
      "ratchet schedule",
    );
    await expect(
      store.acceptHumanResponse({
        projectId,
        previousRunId: runId,
        response: "continue",
        author: "human",
        identity: "ratchet-response",
        stateDigest: "digest",
        runId: crypto.randomUUID(),
      } as any),
    ).rejects.toThrow("ratchet schedule");
    const runs = await pool.query(
      "SELECT count(*)::int AS count FROM runs WHERE project_id = $1",
      [projectId],
    );
    expect(runs.rows[0].count).toBe(1);
  });

  test("store recursion refusals persist blocked operations atomically with trigger.rejected", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-factory-recursion";
    await store.upsertProject({
      id: projectId,
      name: "software-factory",
      repoPath: "/repo-factory",
      gitRemote: "https://github.com/Intra-Coder/IntraCode.git",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: ["provider/model#low"],
        selfMaintenance: { enabled: true },
      },
    });
    const blockedRunId = await seedRun({
      projectId,
      task: "implement",
      ticketRef: "FACTORY-RECURSION",
      status: "blocked",
      result: { reason: "human-decision-required" },
      finishedAt: "2026-01-01T10:10:00.000Z",
    });
    const baseOperation = (
      kind: "respond-to-blocked" | "retry-blocked-run",
    ) => ({
      id: crypto.randomUUID(),
      projectId,
      kind,
      actor: { id: "alice", surface: "api" as const },
      input: { runId: blockedRunId, reason: "retry recursion" },
      decision: "accepted" as const,
      policies: [],
      alternatives: [],
      recommendation: null,
      effectiveChoice: kind,
      result: { status: "accepted" },
      cleanup: { required: false, status: "not-required" as const, actions: [] },
      triggerId: null,
      runId: blockedRunId,
    });
    const retryOperation = baseOperation("retry-blocked-run");
    let caught: (Error & { operation?: any }) | null = null;
    try {
      await store.requeueBlockedRun(blockedRunId, {
        kind: "retry",
        operation: retryOperation,
        actorId: "alice",
        surface: "api",
      });
    } catch (error) {
      caught = error as Error & { operation?: any };
    }
    expect(caught?.message).toBe("recursive-self-maintenance-trigger");
    expect(caught?.operation).toMatchObject({
      kind: "retry-blocked-run",
      decision: "blocked",
      effectiveChoice: "blocked",
      runId: blockedRunId,
      result: {
        status: "blocked",
        reason: "recursive-self-maintenance-trigger",
        runId: null,
        runtimeCreated: false,
      },
    });
    expect(
      caught?.operation.policies.find(
        (entry: any) => entry.name === "prohibition",
      ),
    ).toMatchObject({
      ok: false,
      reason: "recursive-self-maintenance-trigger",
    });
    const retryEvents = await pool.query(
      `SELECT type FROM events
       WHERE run_id = $1::uuid AND type IN ('trigger.rejected', 'operation.recorded')`,
      [blockedRunId],
    );
    expect(retryEvents.rows.map((row) => String(row.type)).sort()).toEqual([
      "operation.recorded",
      "trigger.rejected",
    ]);

    const respondOperation = baseOperation("respond-to-blocked");
    const response = await store.acceptHumanResponse({
      projectId,
      previousRunId: blockedRunId,
      response: "continue",
      author: "alice",
      identity: `manual:${projectId}:recursion-response`,
      stateDigest: "digest",
      repository: null,
      issueNumber: null,
      issueId: null,
      issueAuthor: null,
      surface: "api",
      operation: respondOperation,
    });
    expect(response).toMatchObject({
      status: "rejected",
      reason: "recursive-self-maintenance-trigger",
      operation: expect.objectContaining({
        kind: "respond-to-blocked",
        decision: "blocked",
        effectiveChoice: "blocked",
        result: expect.objectContaining({
          status: "blocked",
          reason: "recursive-self-maintenance-trigger",
          runId: null,
          runtimeCreated: false,
        }),
      }),
    });
    const respondEvents = await pool.query(
      `SELECT count(*)::int AS count FROM events
       WHERE run_id = $1::uuid AND type IN ('trigger.rejected', 'operation.recorded')`,
      [blockedRunId],
    );
    expect(respondEvents.rows[0]?.count).toBe(4);
  });

  test("usage history keeps the newest window for estimates after more than 200 attempts", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-usage-window";
    await seedProject(projectId);
    const runId = await seedRun({
      projectId,
      ticketRef: "USAGE-1",
      status: "succeeded",
      result: {},
      finishedAt: "2026-01-01T10:10:00.000Z",
    });
    for (let index = 1; index <= 205; index += 1) {
      await seedAttemptUsage({
        runId,
        projectId,
        task: "implement",
        attempt: index,
        spec: "provider/model#low",
        costUsd: index,
        reportedAt: new Date(
          Date.parse("2026-01-01T00:00:00.000Z") + index * 60_000,
        ).toISOString(),
      });
    }
    const records = await store.listAttemptUsage({
      projectId,
      task: "implement",
      limit: 200,
    });
    expect(records).toHaveLength(200);
    expect(records[0]?.costUsd).toBe(6);
    expect(records.at(-1)?.costUsd).toBe(205);
    expect(records[0]!.reportedAt <= records.at(-1)!.reportedAt).toBe(true);
    const handler = createOrchestratorFetch(store, {});
    const estimates = await request(
      handler,
      "GET",
      `/api/estimates?projectId=${encodeURIComponent(projectId)}&task=implement&spec=${encodeURIComponent("provider/model#low")}`,
    );
    expect(estimates.status).toBe(200);
    const estimate = estimates.body.estimates.find(
      (entry: any) =>
        entry.task === "implement" && entry.spec === "provider/model#low",
    );
    expect(estimate).toMatchObject({
      source: "history",
      costUsd: 203,
      sampleCount: 5,
    });
  });

  test("metric definition and retro config events are persisted transactionally and deletion is audited", async () => {
    if (!postgresAvailable) return;
    const projectId = "p-audit-tx";
    await seedProject(projectId);
    await store.listMetricDefinitions();
    const seeded = await pool.query(
      `SELECT data FROM events
       WHERE type = 'metric-definition.recorded'
       ORDER BY id ASC`,
    );
    expect(
      seeded.rows.some(
        (row) =>
          row.data.definitionId === "delivery-flow" &&
          Number(row.data.version) === 1,
      ),
    ).toBe(true);
    const content = {
      ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
      description: "Review audit version",
    };
    const created = await store.createMetricDefinition({
      content,
      requestedVersion: 2,
    });
    expect(created.created).toBe(true);
    const v2Events = await pool.query(
      `SELECT data FROM events
       WHERE type = 'metric-definition.recorded'
         AND data->>'definitionId' = 'delivery-flow'
         AND data->>'version' = '2'`,
    );
    expect(v2Events.rows).toHaveLength(1);

    const trigger = { kind: "sample" as const, sampleSize: 3 };
    await store.setProjectRetroConfig(projectId, trigger);
    const configured = await pool.query(
      `SELECT data FROM events
       WHERE type = 'retro.configured' AND data->>'projectId' = $1`,
      [projectId],
    );
    expect(configured.rows).toHaveLength(1);
    await store.clearProjectRetroConfig(projectId);
    const cleared = await pool.query(
      `SELECT data FROM events
       WHERE type = 'retro.config-cleared' AND data->>'projectId' = $1`,
      [projectId],
    );
    expect(cleared.rows).toHaveLength(1);
    expect(cleared.rows[0]?.data.previousTrigger).toEqual(trigger);
  });

  test("init keeps budget scope constraints stable on repeated and concurrent initialization", async () => {
    if (!postgresAvailable) return;
    const oidQuery = `SELECT conname, oid::bigint AS oid
      FROM pg_constraint
      WHERE conname IN ('budgets_scope_check', 'budget_debits_scope_check')
      ORDER BY conname ASC`;
    const before = await pool.query(oidQuery);
    expect(before.rows).toHaveLength(2);
    await store.init();
    await Promise.all([store.init(), store.init()]);
    const after = await pool.query(oidQuery);
    expect(after.rows).toEqual(before.rows);
    const budget = await store.upsertBudget({
      scope: "maintenance",
      scopeId: "p-audit-tx",
      limitUsd: 1,
    });
    expect(budget.scope).toBe("maintenance");
  });
});
