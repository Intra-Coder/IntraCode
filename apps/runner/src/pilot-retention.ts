import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  RECOVERY_RECORD_FILE,
  aggregateRecoveryChecksum,
  treeFiles,
} from "./runtime";

type Cli = (...args: any[]) => any;

interface PilotClient {
  get<T>(pathname: string): Promise<T>;
  post<T>(pathname: string, body?: unknown): Promise<T>;
}

interface RetentionItem {
  id: string;
  kind: string;
  projectId: string | null;
  runId: string | null;
  runnerId: string | null;
  source: string;
  status: string;
  expired: boolean;
  protected: boolean;
  cleanupCandidate?: boolean;
  lifecycle?: string;
  reason: string;
  reasons: string[];
  ttlSeconds: number;
  approximateBytes: number;
  freedBytes?: number;
  artifactKind?: string;
  owner: string;
  shared: boolean;
}

interface RetentionCleanup {
  id: string;
  itemKind: string;
  itemId: string;
  projectId: string | null;
  runId: string | null;
  runnerId: string | null;
  reason: string;
  freedBytes: number;
}

interface RetentionView {
  generatedAt: string;
  projects: Array<{
    projectId: string;
    name: string;
    policy: { ttlSeconds: Record<string, number> };
    items: RetentionItem[];
    summary: Record<string, any>;
  }>;
  items: RetentionItem[];
  runs: Array<Record<string, any>>;
  cleanups: RetentionCleanup[];
  summary: Record<string, any>;
}

export interface VerifyRetentionInput {
  url: string;
  root: string;
  recoveryRuntimeRoot: string;
  retentionRunnerId: string;
  acceptedRunId: string;
  fixtureHead: string;
  client: PilotClient;
  detail: (id: string) => Promise<Record<string, any>>;
  cli: Cli;
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: any }>;
  psql: (statement: string) => void;
  sqlLiteral: (value: string) => string;
  seedAssignedWithCapacity: (runId: string, runnerId: string) => void;
  uploadRunArtifact: (
    runId: string,
    runnerId: string,
    fencingToken: number,
    kind: string,
    content: string,
    path: string,
  ) => Promise<void>;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
    options?: { restoration?: unknown },
  ) => Promise<{ run: Record<string, any>; review: Record<string, any> }>;
  waitForRunner: (runnerId: string) => Promise<void>;
}

function writeRecoveryCopy(input: {
  runtimeRoot: string;
  runId: string;
  relativePath: string;
  createdAt: string;
}) {
  const copyDir = join(
    input.runtimeRoot,
    "recovery",
    input.runId,
    input.relativePath,
  );
  mkdirSync(join(copyDir, "src"), { recursive: true });
  writeFileSync(join(copyDir, "notes.txt"), `preserved ${input.runId}\n`, {
    mode: 0o600,
  });
  writeFileSync(join(copyDir, "src", "file.txt"), "nested-data\n", {
    mode: 0o600,
  });
  const files = treeFiles(copyDir);
  const checksum = aggregateRecoveryChecksum(files);
  const record = {
    path: copyDir,
    checksum,
    reason: "pilot retention fixture",
    kind: "worktree",
    relativePath: input.relativePath,
    baseCommit: null,
    files,
    createdAt: input.createdAt,
  };
  writeFileSync(
    join(copyDir, RECOVERY_RECORD_FILE),
    `${JSON.stringify({ ...record, source: "/protected/repo" }, null, 2)}\n`,
    { mode: 0o600 },
  );
  return { copyDir, checksum };
}

async function waitFor(
  check: () => Promise<boolean> | boolean,
  label: string,
  timeoutMs = 30000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(100);
  }
  throw new Error(`pilot retention timeout waiting for ${label}`);
}

export async function verifyRetention(
  input: VerifyRetentionInput,
): Promise<void> {
  const {
    url,
    root,
    recoveryRuntimeRoot,
    retentionRunnerId,
    acceptedRunId,
    fixtureHead,
    client,
    detail,
    cli,
    postStatus,
    psql,
    sqlLiteral,
    seedAssignedWithCapacity,
    uploadRunArtifact,
    seedImplementSuccess,
    waitForRunner,
  } = input;
  await waitForRunner(retentionRunnerId);
  const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
  const ttlSeconds = {
    artifact: 3600,
    "recovery-copy": 3600,
    "run-result": 3600,
    "recovery-area": 3600,
  };
  const retentionPolicy = {
    // Structured create-trigger enforces the task autonomy floor; seeded
    // implement/integration-validation Runs need level 2.
    autonomy: 2,
    allowedModels: ["retention/model#low"],
    allowedRunnerProfiles: ["retention-held"],
    maxConcurrentRuns: 2,
    retention: { ttlSeconds },
  };
  await client.post("/api/projects", {
    id: "fixture-retention",
    name: "fixture-retention",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: retentionPolicy,
  });
  await client.post("/api/projects", {
    id: "fixture-retention-integration",
    name: "fixture-retention-integration",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    // The scenario assigns this Run by hand, before a live Runner can take it.
    policy: {
      ...retentionPolicy,
      allowedRunnerProfiles: ["retention-by-hand"],
    },
  });

  const seedExploreSuccess = async (projectId: string, ticket: string) => {
    const run = await client.post<{ id: string }>("/api/runs", {
      projectId,
      ticketRef: ticket,
      task: "explore",
      modelTier: "economy",
      prompt: `retention ${ticket}`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    const writerId = "retention-writer";
    seedAssignedWithCapacity(run.id, writerId);
    const running = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
        model: "retention/model#low",
      },
    });
    assert.equal(
      running.status,
      200,
      `retention running failed: ${JSON.stringify(running.body)}`,
    );
    const report = `# retention report ${ticket}\n`;
    const summary =
      JSON.stringify(
        { runId: run.id, task: "explore", baseCommit: fixtureHead },
        null,
        2,
      ) + "\n";
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "report",
      report,
      "deliverable.md",
    );
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "run-summary",
      summary,
      "run-summary.json",
    );
    const finished = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "succeeded",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
        model: "retention/model#low",
      },
    });
    assert.equal(
      finished.status,
      200,
      `retention success failed: ${JSON.stringify(finished.body)}`,
    );
    return { runId: run.id };
  };

  const seedFailed = async (projectId: string, ticket: string) => {
    const run = await client.post<{ id: string }>("/api/runs", {
      projectId,
      ticketRef: ticket,
      task: "explore",
      modelTier: "economy",
      prompt: `retention failed ${ticket}`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    const writerId = "retention-writer";
    seedAssignedWithCapacity(run.id, writerId);
    const running = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
        model: "retention/model#low",
      },
    });
    assert.equal(running.status, 200);
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "report",
      `# retention failed report ${ticket}\n`,
      "deliverable.md",
    );
    const failed = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "failed",
      error: "retention fixture failure",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
        model: "retention/model#low",
      },
    });
    assert.equal(
      failed.status,
      200,
      `retention failure seed failed: ${JSON.stringify(failed.body)}`,
    );
    return { runId: run.id };
  };

  const eligible = await seedExploreSuccess(
    "fixture-retention",
    "RETENTION-ELIGIBLE",
  );
  const fresh = await seedExploreSuccess(
    "fixture-retention",
    "RETENTION-FRESH",
  );
  const failed = await seedFailed("fixture-retention", "RETENTION-FAILED");
  const reviewSeed = await seedImplementSuccess(
    "fixture-retention",
    "RETENTION-REVIEW",
  );
  const reviewRunId = reviewSeed.run.id as string;
  assert.equal(reviewSeed.review.status, "scheduled");

  const integrationSource = await seedExploreSuccess(
    "fixture-retention-integration",
    "RETENTION-INTEGRATION",
  );
  const integrationValidation = await client.post<{ id: string }>(
    "/api/runs",
    {
      projectId: "fixture-retention-integration",
      ticketRef: "RETENTION-INTEGRATION-VALIDATION",
      task: "integration-validation",
      modelTier: "economy",
      prompt: "retention integration validation",
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    },
  );
  seedAssignedWithCapacity(integrationValidation.id, "retention-writer");
  const integrationRunning = await postStatus(
    `/api/runs/${integrationValidation.id}/status`,
    {
      runnerId: "retention-writer",
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
      },
    },
  );
  assert.equal(
    integrationRunning.status,
    200,
    `integration seed failed: ${JSON.stringify(integrationRunning.body)}`,
  );

  psql(
    `UPDATE artifacts SET created_at = now() - interval '2 hours'
       WHERE run_id IN (${[
         eligible.runId,
         reviewRunId,
         failed.runId,
         integrationSource.runId,
       ]
         .map(sqlLiteral)
         .join(",")});
     UPDATE runs SET created_at = now() - interval '2 hours',
                     finished_at = now() - interval '2 hours'
       WHERE id IN (${[
         eligible.runId,
         reviewRunId,
         failed.runId,
         integrationSource.runId,
       ]
         .map(sqlLiteral)
         .join(",")});`,
  );

  const getRetention = (projectId?: string) =>
    client.get<RetentionView>(
      `/api/retention${projectId ? `?projectId=${encodeURIComponent(projectId)}` : ""}`,
    );

  const view = await getRetention("fixture-retention");
  const projectView = view.projects.find(
    (project) => project.projectId === "fixture-retention",
  );
  assert(projectView);
  assert.deepEqual(projectView.policy.ttlSeconds, ttlSeconds);
  assert.deepEqual(
    Object.keys(projectView.policy.ttlSeconds).sort(),
    ["artifact", "recovery-area", "recovery-copy", "run-result"],
  );
  const artifactsFor = (v: RetentionView, runId: string) =>
    v.items.filter(
      (item) => item.kind === "artifact" && item.runId === runId,
    );
  const resultFor = (v: RetentionView, runId: string) =>
    v.items.find(
      (item) => item.kind === "run-result" && item.id === runId,
    );

  assert(
    artifactsFor(view, eligible.runId).length >= 2 &&
      artifactsFor(view, eligible.runId).every(
        (item) => item.status === "expirable" && item.cleanupCandidate,
      ),
  );
  assert.equal(resultFor(view, eligible.runId)?.status, "expirable");
  assert(
    artifactsFor(view, fresh.runId).length >= 2 &&
      artifactsFor(view, fresh.runId).every(
        (item) => item.status === "retained" && !item.expired,
      ),
  );
  assert.equal(resultFor(view, fresh.runId)?.status, "retained");
  assert(
    artifactsFor(view, reviewRunId).length >= 2 &&
      artifactsFor(view, reviewRunId).every(
        (item) =>
          item.status === "protected" &&
          item.protected &&
          item.reasons.join(" ").includes("delivery is in review"),
      ),
  );
  assert.equal(resultFor(view, reviewRunId)?.status, "protected");
  const failedArtifact = artifactsFor(view, failed.runId)[0];
  assert(failedArtifact);
  assert.equal(failedArtifact.status, "deferred");
  assert(failedArtifact.reasons.join(" ").includes("no verified artifact"));
  assert.equal(resultFor(view, failed.runId)?.status, "deferred");

  const integrationView = await getRetention(
    "fixture-retention-integration",
  );
  const integrationArtifact = artifactsFor(
    integrationView,
    integrationSource.runId,
  )[0];
  assert(integrationArtifact);
  assert.equal(integrationArtifact.status, "protected");
  assert(
    integrationArtifact.reasons
      .join(" ")
      .includes("delivery is in integration"),
  );

  const acceptedView = await getRetention("fixture-review");
  const acceptedArtifact = artifactsFor(acceptedView, acceptedRunId)[0];
  assert(acceptedArtifact, "accepted delivery artifact not listed");
  assert.equal(acceptedArtifact.status, "protected");
  assert(
    acceptedArtifact.reasons.join(" ").includes("accepted delivery"),
  );

  const retentionCli = cli("retention", "--project", "fixture-retention");
  assert(retentionCli.includes("Prazos:"));
  for (const kind of [
    "artifact",
    "recovery-copy",
    "run-result",
    "recovery-area",
  ]) {
    assert(retentionCli.includes(`${kind}=3600s (1h)`));
  }
  assert(retentionCli.includes("expirável"));
  assert(retentionCli.includes("retido"));
  assert(retentionCli.includes("protegido"));
  assert(retentionCli.includes("adiado"));
  const retentionCliJson = JSON.parse(
    cli("retention", "--project", "fixture-retention", "--json"),
  ) as RetentionView;
  assert.deepEqual(
    retentionCliJson.projects[0]?.policy.ttlSeconds,
    ttlSeconds,
  );
  assert(
    retentionCliJson.items.some(
      (item) =>
        item.kind === "artifact" &&
        item.runId === eligible.runId &&
        item.status === "expirable",
    ),
  );

  const cliProject = JSON.parse(
    cli(
      "project",
      "add",
      "--id",
      "fixture-retention-cli",
      "--name",
      "Retention CLI",
      "--repo-path",
      join(root, "repo"),
      "--remote",
      "local",
      "--allowed-models",
      "retention/model#low",
      "--autonomy",
      "0",
      "--artifact-ttl-seconds",
      "120",
      "--recovery-copy-ttl-seconds",
      "60",
      "--run-result-ttl-seconds",
      "30",
      "--recovery-area-ttl-seconds",
      "10",
    ),
  ) as { policy: { retention: { ttlSeconds: Record<string, number> } } };
  assert.deepEqual(cliProject.policy.retention.ttlSeconds, {
    artifact: 120,
    "recovery-copy": 60,
    "run-result": 30,
    "recovery-area": 10,
  });

  // Model permit works for a project configured with retention policy and
  // allowForcePush (scheduler whitelist compatibility).
  const permitProject = await client.post<Record<string, any>>("/api/projects", {
    id: "fixture-retention-permit",
    name: "fixture-retention-permit",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: ["opencode-go/deepseek-v4.1-flash-fast#low"],
      allowForcePush: true,
      retention: { ttlSeconds },
    },
  });
  assert.equal(permitProject.id, "fixture-retention-permit");
  const permitRun = await client.post<{ id: string }>("/api/runs", {
    projectId: "fixture-retention-permit",
    ticketRef: "RETENTION-PERMIT",
    task: "explore",
    modelTier: "economy",
    prompt: "retention permit",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  seedAssignedWithCapacity(permitRun.id, "retention-writer");
  const permitResponse = await postStatus(
    `/api/runs/${permitRun.id}/permit`,
    {
      runnerId: "retention-writer",
      fencingToken: 1,
      available: ["opencode-go/deepseek-v4.1-flash-fast"],
      attempted: [],
    },
  );
  assert.equal(
    permitResponse.status,
    200,
    `retention permit failed: ${JSON.stringify(permitResponse.body)}`,
  );
  assert.equal(
    permitResponse.body?.candidate?.model,
    "deepseek-v4.1-flash-fast",
    `no model granted: ${JSON.stringify(permitResponse.body)}`,
  );

  // Manifest reconciliation contract validation and persisted-delivery
  // reconciliation under reassignment policy use a dedicated Runner id.
  const reportRunnerId = "retention-report-runner";
  const reportHeartbeat = () =>
    client.post("/api/runners/heartbeat", {
      id: reportRunnerId,
      name: "Retention Report Runner",
      kind: "temporary",
      host: "retention-report-host",
      workspaceRoot: join(root, "runtime-retention-report"),
      totalDiskMb: 200000,
      freeDiskMb: 150000,
      totalMemoryMb: 32768,
      availableMemoryMb: 16384,
      cpuCount: 8,
      load1: 0,
      load5: 0,
      load15: 0,
      activeRuns: 0,
      measuredAt: new Date().toISOString(),
      reconciled: true,
    });
  await reportHeartbeat();
  await client.post("/api/projects", {
    id: "fixture-retention-manifest",
    name: "fixture-retention-manifest",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      // Seeded manifest contract Runs include implement and automated-review,
      // which require autonomy levels 1 and 2.
      autonomy: 2,
      allowedModels: ["opencode-go/deepseek-v4.1-flash-fast#low"],
      // The scenario assigns these Runs by hand, before a live Runner can.
      allowedRunnerProfiles: ["retention-by-hand"],
      reassignment: { enabled: true },
      retention: { ttlSeconds },
    },
  });
  const seedManifestRun = async (ticket: string, task: string) => {
    const run = await client.post<{ id: string }>("/api/runs", {
      projectId: "fixture-retention-manifest",
      ticketRef: ticket,
      task,
      modelTier: "economy",
      prompt: `manifest contract ${ticket}`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    // Each scenario must fit in one heartbeat TTL, or reassignment kicks in.
    await reportHeartbeat();
    seedAssignedWithCapacity(run.id, reportRunnerId);
    const started = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: reportRunnerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: fixtureHead,
        baseRef: "refs/remotes/origin/dev",
        model: "opencode-go/deepseek-v4.1-flash-fast#low",
      },
    });
    assert.equal(
      started.status,
      200,
      `manifest seed failed: ${JSON.stringify(started.body)}`,
    );
    return run.id;
  };
  const uploadGenericDelivery = async (runId: string) => {
    await reportHeartbeat();
    await uploadRunArtifact(
      runId,
      reportRunnerId,
      1,
      "report",
      `# manifest report ${runId}\n`,
      "deliverable.md",
    );
    await uploadRunArtifact(
      runId,
      reportRunnerId,
      1,
      "run-summary",
      `${JSON.stringify({ runId, task: "fixture", baseCommit: fixtureHead })}\n`,
      "run-summary.json",
    );
    await reportHeartbeat();
  };
  const manifestSucceededReport = (runId: string) => ({
    runId,
    phase: "cleaned",
    synced: true,
    fencingToken: 1,
    outcomeStatus: "succeeded",
    runtimeAvailable: false,
    worktreePresent: false,
    deliveryPersisted: true,
    recoveryChecksum: null,
    updatedAt: new Date().toISOString(),
  });
  const persistedRunId = await seedManifestRun(
    "MANIFEST-PERSISTED",
    "explore",
  );
  await uploadGenericDelivery(persistedRunId);
  const persistedReport = await postStatus(
    `/api/runners/${reportRunnerId}/reconcile`,
    { manifests: [manifestSucceededReport(persistedRunId)] },
  );
  assert.equal(persistedReport.status, 200);
  const persistedDetail = await detail(persistedRunId);
  assert.equal(persistedDetail.run.status, "succeeded");
  assert.equal(
    (persistedDetail.run.result as Record<string, any>).reconciliation?.reason,
    "verified-delivery",
  );
  assert.notEqual(
    (persistedDetail.run.result as Record<string, any>).reason,
    "reassignment-blocked",
  );

  const missingDeliveryRunId = await seedManifestRun(
    "MANIFEST-MISSING-DELIVERY",
    "implement",
  );
  await uploadGenericDelivery(missingDeliveryRunId);
  const missingDeliveryReport = await postStatus(
    `/api/runners/${reportRunnerId}/reconcile`,
    { manifests: [manifestSucceededReport(missingDeliveryRunId)] },
  );
  assert.equal(missingDeliveryReport.status, 200);
  const missingDeliveryDetail = await detail(missingDeliveryRunId);
  assert.equal(missingDeliveryDetail.run.status, "failed");
  assert.equal(
    (missingDeliveryDetail.run.result as Record<string, any>).reason,
    "invalid-delivery",
  );
  assert(
    (missingDeliveryDetail.run.error ?? "").includes(
      "invalid code delivery artifact",
    ),
  );
  assert.equal(missingDeliveryDetail.proofs?.length ?? 0, 0);

  const missingDecompositionRunId = await seedManifestRun(
    "MANIFEST-MISSING-DECOMPOSITION",
    "decompose",
  );
  await uploadGenericDelivery(missingDecompositionRunId);
  const missingDecompositionReport = await postStatus(
    `/api/runners/${reportRunnerId}/reconcile`,
    { manifests: [manifestSucceededReport(missingDecompositionRunId)] },
  );
  assert.equal(missingDecompositionReport.status, 200);
  const missingDecompositionDetail = await detail(missingDecompositionRunId);
  assert.equal(missingDecompositionDetail.run.status, "failed");
  assert.equal(
    (missingDecompositionDetail.run.result as Record<string, any>).reason,
    "invalid-decomposition",
  );
  assert(
    (missingDecompositionDetail.run.error ?? "").includes(
      "invalid decomposition artifact",
    ),
  );
  assert.equal(missingDecompositionDetail.proofs?.length ?? 0, 0);

  const invalidReviewRunId = await seedManifestRun(
    "MANIFEST-INVALID-REVIEW",
    "automated-review",
  );
  await uploadGenericDelivery(invalidReviewRunId);
  const invalidReviewReport = await postStatus(
    `/api/runners/${reportRunnerId}/reconcile`,
    { manifests: [manifestSucceededReport(invalidReviewRunId)] },
  );
  assert.equal(invalidReviewReport.status, 200);
  const invalidReviewDetail = await detail(invalidReviewRunId);
  assert.equal(invalidReviewDetail.run.status, "failed");
  assert.equal(
    (invalidReviewDetail.run.result as Record<string, any>).reason,
    "review-invalid",
  );
  assert(
    (invalidReviewDetail.run.error ?? "").includes(
      "invalid review artifact",
    ),
  );
  assert.equal(invalidReviewDetail.proofs?.length ?? 0, 0);

  // Cleanup cycle removes only eligible expired artifacts/run results.
  const firstCleanup = await postStatus("/api/retention/cleanup", {
    projectId: "fixture-retention",
  });
  assert.equal(firstCleanup.status, 200);
  const cleanedEligible = firstCleanup.body.cleaned.filter(
    (record: RetentionCleanup) => record.runId === eligible.runId,
  );
  assert(
    cleanedEligible.filter((record: RetentionCleanup) => record.itemKind === "artifact")
      .length >= 2,
  );
  assert(
    cleanedEligible.some(
      (record: RetentionCleanup) => record.itemKind === "run-result",
    ),
  );
  assert(
    firstCleanup.body.cleaned.every(
      (record: RetentionCleanup) =>
        record.runId !== reviewRunId &&
        record.runId !== fresh.runId &&
        record.runId !== failed.runId,
    ),
  );
  for (const record of firstCleanup.body.cleaned as RetentionCleanup[]) {
    assert(record.reason.includes("retention expired"));
    assert(record.freedBytes > 0);
  }
  assert(firstCleanup.body.freedBytes > 0);
  assert(firstCleanup.body.expired > 0);
  assert.equal(
    (await fetch(`${url}/api/runs/${eligible.runId}/artifacts/report`)).status,
    404,
  );
  assert.equal(
    (await fetch(`${url}/api/runs/${fresh.runId}/artifacts/report`)).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/api/runs/${reviewRunId}/artifacts/report`)).status,
    200,
  );
  assert.equal(
    (await fetch(`${url}/api/runs/${failed.runId}/artifacts/report`)).status,
    200,
  );

  const retentionEvents = () =>
    client.get<Array<{ type: string; data: Record<string, any> }>>(
      "/api/events?types=retention.expired,retention.cleaned&limit=500",
    );
  const eventsAfterFirst = await retentionEvents();
  const eligibleExpiredEvents = eventsAfterFirst.filter(
    (event) =>
      event.type === "retention.expired" &&
      event.data.runId === eligible.runId,
  );
  const eligibleCleanedEvents = eventsAfterFirst.filter(
    (event) =>
      event.type === "retention.cleaned" &&
      event.data.runId === eligible.runId,
  );
  assert(eligibleExpiredEvents.length >= 3);
  assert(eligibleCleanedEvents.length >= 3);
  const cleanupRecordsBefore = (
    await getRetention("fixture-retention")
  ).cleanups.length;

  const secondCleanup = await postStatus("/api/retention/cleanup", {
    projectId: "fixture-retention",
  });
  assert.equal(secondCleanup.status, 200);
  assert.deepEqual(secondCleanup.body.cleaned, []);
  assert.equal(secondCleanup.body.freedBytes, 0);
  assert.equal(secondCleanup.body.expired, 0);
  const eventsAfterSecond = await retentionEvents();
  assert.equal(
    eventsAfterSecond.filter((event) => event.type === "retention.expired")
      .length,
    eventsAfterFirst.filter((event) => event.type === "retention.expired")
      .length,
  );
  assert.equal(
    eventsAfterSecond.filter((event) => event.type === "retention.cleaned")
      .length,
    eventsAfterFirst.filter((event) => event.type === "retention.cleaned")
      .length,
  );
  assert.equal(
    (await getRetention("fixture-retention")).cleanups.length,
    cleanupRecordsBefore,
  );

  // Runner-driven recovery copy/area expiration preserves protected,
  // unpersisted and unknown entries and repeats cycles idempotently.
  let eligibleCopy: ReturnType<typeof writeRecoveryCopy> | null = null;
  let reviewCopy: ReturnType<typeof writeRecoveryCopy> | null = null;
  let failedCopy: ReturnType<typeof writeRecoveryCopy> | null = null;
  const recoveryRoot = join(recoveryRuntimeRoot, "recovery");
  try {
    eligibleCopy = writeRecoveryCopy({
      runtimeRoot: recoveryRuntimeRoot,
      runId: eligible.runId,
      relativePath: "worktree",
      createdAt: twoHoursAgo,
    });
    reviewCopy = writeRecoveryCopy({
      runtimeRoot: recoveryRuntimeRoot,
      runId: reviewRunId,
      relativePath: "worktree",
      createdAt: twoHoursAgo,
    });
    failedCopy = writeRecoveryCopy({
      runtimeRoot: recoveryRuntimeRoot,
      runId: failed.runId,
      relativePath: "worktree",
      createdAt: twoHoursAgo,
    });
    const unknownDir = join(recoveryRoot, "not-a-run");
    mkdirSync(unknownDir, { recursive: true });
    writeFileSync(join(unknownDir, "keep.txt"), "keep me\n");

    await waitFor(
      () =>
        !existsSync(eligibleCopy!.copyDir) &&
        !existsSync(join(recoveryRoot, eligible.runId)) &&
        existsSync(reviewCopy!.copyDir) &&
        existsSync(failedCopy!.copyDir),
      "recovery retention sweep",
    );
    assert.equal(
      readFileSync(join(unknownDir, "keep.txt"), "utf8"),
      "keep me\n",
    );
    const recoveryCleanupItem = `recovery-copy:${eligible.runId}:worktree`;
    const recoveryAreaItem = `recovery-area:${eligible.runId}`;
    await waitFor(async () => {
      const current = await getRetention("fixture-retention");
      return (
        current.cleanups.some(
          (record) =>
            record.itemKind === "recovery-copy" &&
            record.itemId === recoveryCleanupItem,
        ) &&
        current.cleanups.some(
          (record) =>
            record.itemKind === "recovery-area" &&
            record.itemId === recoveryAreaItem,
        )
      );
    }, "recovery retention report");
    const afterRecovery = await getRetention("fixture-retention");
    const recoveryCleanup = afterRecovery.cleanups.find(
      (record) =>
        record.itemKind === "recovery-copy" &&
        record.itemId === recoveryCleanupItem,
    );
    assert(recoveryCleanup);
    assert(recoveryCleanup.freedBytes > 0);
    assert(recoveryCleanup.reason.includes("retention expired"));
    assert.equal(recoveryCleanup.runnerId, retentionRunnerId);
    assert.equal(
      afterRecovery.cleanups.filter(
        (record) => record.itemId === recoveryCleanupItem,
      ).length,
      1,
    );
    assert.equal(
      afterRecovery.cleanups.filter(
        (record) => record.itemId === recoveryAreaItem,
      ).length,
      1,
    );
    const protectedLocal = afterRecovery.items.find(
      (item) =>
        item.source === "runner" &&
        item.id === `recovery-copy:${reviewRunId}:worktree`,
    );
    assert(protectedLocal);
    assert.equal(protectedLocal.status, "protected");
    assert.equal(protectedLocal.runnerId, retentionRunnerId);
    assert(
      protectedLocal.reasons.join(" ").includes("delivery is in review"),
    );
    const deferredLocal = afterRecovery.items.find(
      (item) =>
        item.source === "runner" &&
        item.id === `recovery-copy:${failed.runId}:worktree`,
    );
    assert(deferredLocal);
    assert.equal(deferredLocal.status, "deferred");
    assert(deferredLocal.reasons.join(" ").includes("no verified artifact"));
    const cleanedLocal = afterRecovery.items.find(
      (item) => item.source === "runner" && item.id === recoveryCleanupItem,
    );
    assert(cleanedLocal);
    assert.equal(cleanedLocal.status, "cleaned");
    assert.equal(cleanedLocal.cleanupCandidate, false);
    assert.equal(cleanedLocal.lifecycle, "terminal");

    // Two Runners can clean recovery copies with the same itemId in their own
    // runtime roots; both records/bytes/events are retained.
    const multiRunnerItemId = `recovery-copy:${eligible.runId}:multi-runner`;
    const secondRunner = await postStatus("/api/runners", {
      id: "retention-second",
      name: "retention-second",
      kind: "temporary",
      profile: "retention-second",
      host: "retention-second-host",
      workspaceRoot: "/tmp/controlled-retention-second",
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: {},
    });
    assert(secondRunner.status < 300, JSON.stringify(secondRunner.body));
    for (const [runnerId, freedBytes] of [
      ["retention-second", 111],
      ["fixture", 222],
    ] as const) {
      const report = await postStatus("/api/retention/report", {
        runnerId,
        items: [
          {
            itemId: multiRunnerItemId,
            itemKind: "recovery-copy",
            projectId: "fixture-retention",
            runId: eligible.runId,
            owner: "factory",
            shared: false,
            status: "cleaned",
            expired: true,
            protected: false,
            approximateBytes: freedBytes,
            freedBytes,
            ttlSeconds: 3600,
            ageSeconds: 7200,
            createdAt: twoHoursAgo,
            reasons: ["retention expired; cleanup completed"],
            reason: "retention expired; cleanup completed",
          },
        ],
      });
      assert.equal(
        report.status,
        200,
        `multi-runner retention report failed: ${JSON.stringify(report.body)}`,
      );
      assert.equal(report.body.cleaned?.length, 1);
      assert.equal(report.body.cleaned[0]?.runnerId, runnerId);
      assert.equal(report.body.cleaned[0]?.freedBytes, freedBytes);
    }
    const multiRunnerView = await getRetention("fixture-retention");
    const multiRunnerCleanups = multiRunnerView.cleanups.filter(
      (record) =>
        record.itemKind === "recovery-copy" &&
        record.itemId === multiRunnerItemId,
    );
    assert.equal(multiRunnerCleanups.length, 2);
    assert.deepEqual(
      multiRunnerCleanups
        .map((record) => [record.runnerId, record.freedBytes])
        .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      [
        ["retention-second", 111],
        ["fixture", 222],
      ].sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    );
    const multiRunnerEvents = await retentionEvents();
    assert.equal(
      multiRunnerEvents.filter(
        (event) =>
          event.type === "retention.cleaned" &&
          event.data.itemId === multiRunnerItemId,
      ).length,
      2,
    );

    const allProjects = await getRetention();
    assert(
      allProjects.items.some(
        (item) =>
          item.source === "runner" &&
          item.owner === "unknown" &&
          item.status === "preserved",
      ),
    );
    const recoveryEventsBefore = await retentionEvents();
    const cleanedRecoveryEvents = recoveryEventsBefore.filter(
      (event) =>
        event.type === "retention.cleaned" &&
        event.data.itemId === recoveryCleanupItem,
    );
    const expiredRecoveryEvents = recoveryEventsBefore.filter(
      (event) =>
        event.type === "retention.expired" &&
        event.data.itemId === recoveryCleanupItem,
    );
    assert.equal(cleanedRecoveryEvents.length, 1);
    assert.equal(expiredRecoveryEvents.length, 1);
    await Bun.sleep(600);
    const recoveryEventsAfter = await retentionEvents();
    assert.equal(
      recoveryEventsAfter.filter(
        (event) =>
          event.type === "retention.cleaned" &&
          event.data.itemId === recoveryCleanupItem,
      ).length,
      1,
    );
    assert.equal(
      recoveryEventsAfter.filter(
        (event) =>
          event.type === "retention.expired" &&
          event.data.itemId === recoveryCleanupItem,
      ).length,
      1,
    );
    assert.equal(existsSync(eligibleCopy.copyDir), false);
    assert.equal(existsSync(reviewCopy.copyDir), true);
    assert.equal(existsSync(failedCopy.copyDir), true);
    const afterRepeats = await getRetention("fixture-retention");
    assert.equal(
      afterRepeats.cleanups.filter(
        (record) => record.itemId === recoveryCleanupItem,
      ).length,
      1,
    );
    const recoveryCli = cli(
      "retention",
      "--project",
      "fixture-retention",
    );
    assert(recoveryCli.includes("recovery-copy"));
    assert(recoveryCli.includes("limpo"));
    assert(recoveryCli.includes("protegido"));
  } finally {
    rmSync(recoveryRoot, { recursive: true, force: true });
  }

  // Accepted delivery stays protected within its configured deadline in the
  // accepted project and remains readable.
  const acceptedArtifactRead = await fetch(
    `${url}/api/runs/${acceptedRunId}/artifacts/report`,
  );
  assert.equal(acceptedArtifactRead.status, 200);
  const acceptedDetail = await detail(acceptedRunId);
  assert.equal(acceptedDetail.run.status, "succeeded");

  // Cancel queued fixture review runs so later real-runner pilots are not
  // blocked by an unclaimable global queue head left by synthetic seeds.
  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now()
       WHERE project_id IN ('fixture-retention', 'fixture-retention-integration', 'fixture-retention-manifest')
         AND status = 'queued'`,
  );
}
