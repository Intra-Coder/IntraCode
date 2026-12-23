import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";

type Cli = (...args: any[]) => any;
type JsonResponse = { status: number; body: any };

export async function verifyFencingReviewFixes(input: {
  url: string;
  fencingRunId: string;
  fencingToken: number;
  models: string[];
  rawStatus: (
    runId: string,
    runnerId: string,
    status: string,
    token: number | null | undefined,
  ) => Promise<Response>;
  rawArtifactWithContent: (input: {
    runId: string;
    runnerId: string;
    fencingToken: number | null | undefined;
    kind: string;
    content: string;
  }) => Promise<Response>;
  rawEvent: (
    runId: string,
    runnerId: string | null,
    token: number | null | undefined,
    type: string,
    data?: Record<string, unknown>,
    idempotencyKey?: string,
  ) => Promise<Response>;
  rawPermit: (
    runId: string,
    runnerId: string,
    token: number | null | undefined,
    body: { available: string[]; attempted: string[] },
  ) => Promise<Response>;
  rawProgress: (
    runId: string,
    runnerId: string,
    progress: { kind: string; seq: number },
    token: number | null | undefined,
  ) => Promise<Response>;
  cli: Cli;
}): Promise<void> {
  const {
    url,
    fencingRunId,
    fencingToken,
    models,
    rawStatus,
    rawArtifactWithContent,
    rawEvent,
    rawPermit,
    rawProgress,
    cli,
  } = input;
  const expectHolderMismatch = async (response: Response, label: string) => {
    assert.equal(response.status, 409, `${label} holder mismatch must be 409`);
    const body = (await response.json()) as {
      fencing?: { reason?: string };
    };
    assert.equal(body.fencing?.reason, "holder-mismatch");
  };
  await expectHolderMismatch(
    await rawStatus(fencingRunId, "fencing-a", "blocked", fencingToken),
    "status",
  );
  await expectHolderMismatch(
    await rawArtifactWithContent({
      runId: fencingRunId,
      runnerId: "fencing-a",
      fencingToken,
      kind: "report",
      content: "holder-mismatch-secret",
    }),
    "artifact",
  );
  // Runner events require the active assigned Runner before fencing
  // evaluation, so a foreign Runner is refused as an inactive assignment.
  const foreignEvent = await rawEvent(
    fencingRunId,
    "fencing-a",
    fencingToken,
    "model.failed",
    {
      model: "fixture/model#low",
      reason: "holder-mismatch",
    },
  );
  assert.equal(foreignEvent.status, 409);
  assert.equal(
    ((await foreignEvent.json()) as { error?: string }).error,
    "inactive assignment",
  );
  await expectHolderMismatch(
    await rawPermit(fencingRunId, "fencing-a", fencingToken, {
      available: models,
      attempted: [],
    }),
    "permit",
  );
  await expectHolderMismatch(
    await rawProgress(
      fencingRunId,
      "fencing-a",
      { kind: "harness-output", seq: 1 },
      fencingToken,
    ),
    "progress",
  );

  const unknownRunId = crypto.randomUUID();
  const unknownRunEvent = await fetch(`${url}/api/runs/${unknownRunId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      type: "model.failed",
      data: { model: "fixture/model#low", reason: "unknown" },
    }),
  });
  assert.equal(unknownRunEvent.status, 404);
  const legacyCleanupEvent = await fetch(
    `${url}/api/runs/${unknownRunId}/events`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        type: "cleanup.completed",
        data: { outcome: "completed" },
        idempotencyKey: `legacy-cleanup:${unknownRunId}`,
      }),
    },
  );
  assert.equal(legacyCleanupEvent.status, 201);

  const statusCli = cli("status");
  assert(statusCli.includes(`token=${fencingToken}`));
  assert(statusCli.includes("detentor=fencing-b"));
}

export async function verifyFailureReviewFixes(input: {
  client: {
    post<T>(pathname: string, body: unknown): Promise<T>;
  };
  postStatus: (pathname: string, body: unknown) => Promise<JsonResponse>;
  detail: (id: string) => Promise<any>;
  create: (
    ticketRef: string,
    task?: string,
    diskMb?: number,
    extra?: { projectId?: string; prompt?: string },
  ) => Promise<{ id: string }>;
  claimFailureRun: (
    ticket: string,
  ) => Promise<{ run: { id: string }; fencingToken: number }>;
  failRun: (
    runId: string,
    fencingToken: number,
    error: string,
    result: Record<string, unknown>,
  ) => Promise<any>;
}): Promise<void> {
  const { client, postStatus, detail, create, claimFailureRun, failRun } =
    input;
  const forgedFailureRun = await claimFailureRun("FAILURE-FORGED");
  await failRun(
    forgedFailureRun.run.id,
    forgedFailureRun.fencingToken,
    "agent text only",
    {
      reason: "agent text only",
      failure: {
        category: "environment",
        cause: "host-loss",
        functionalRegression: false,
        retryable: true,
        fallback: { dimension: "runner", reason: "forged" },
        evidence: [
          {
            source: "host",
            type: "forged",
            value: "forged-host-loss",
            at: new Date().toISOString(),
          },
        ],
        classifiedAt: new Date().toISOString(),
      },
    },
  );
  const forgedFailureDetail = await detail(forgedFailureRun.run.id);
  const forgedFailure =
    forgedFailureDetail.failure ??
    (forgedFailureDetail.run.result as Record<string, any>)?.failure;
  assert(forgedFailure);
  assert.equal(forgedFailure.category, "functional");
  assert.equal(forgedFailure.functionalRegression, true);
  assert(!JSON.stringify(forgedFailure).includes("forged-host-loss"));
  assert(!JSON.stringify(forgedFailure).includes("forged"));
  assert(
    !forgedFailure.evidence.some(
      (entry: Record<string, unknown>) =>
        entry.value === "forged-host-loss" || entry.type === "forged",
    ),
  );
  const forgedClassified = forgedFailureDetail.events.find(
    (event: { type: string }) => event.type === "run.failure-classified",
  );
  assert.equal(forgedClassified?.data?.classification?.category, "functional");

  const delayedRunnerId = "failure-delayed-runner";
  const delayedHeartbeat = (overrides: Record<string, unknown> = {}) => ({
    id: delayedRunnerId,
    name: "Failure Delayed Runner",
    kind: "temporary",
    host: "failure-delayed-host",
    workspaceRoot: "/tmp/controlled-failure-delayed-runner",
    totalDiskMb: 200_000,
    freeDiskMb: 150_000,
    totalMemoryMb: 32_768,
    availableMemoryMb: 16_384,
    swapUsedMb: 0,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: new Date().toISOString(),
    ...overrides,
  });
  await client.post("/api/runners", {
    id: delayedRunnerId,
    name: "Failure Delayed Runner",
    kind: "temporary",
    profile: "failure-profile",
    host: "failure-delayed-host",
    workspaceRoot: "/tmp/controlled-failure-delayed-runner",
    capabilities: { tasks: ["explore", "implement"] },
    measurementLimits: [],
    margins: {},
  });
  await client.post(
    "/api/runners/heartbeat",
    delayedHeartbeat({ cpuUsagePercent: 10 }),
  );
  const delayedRun = await create("FAILURE-DELAYED", "explore", 1, {
    projectId: "fixture-failure",
    prompt: "FAILURE-DELAYED-secret-prompt",
  });
  const delayedOffer = await client.post<{
    run: { id: string };
    offer: { id: string };
  } | null>("/api/runs/claim", { runnerId: delayedRunnerId });
  assert(delayedOffer);
  assert.equal(delayedOffer.run.id, delayedRun.id);
  const delayedConfirmed = await client.post<{
    run: { fencingToken: number };
  }>(`/api/offers/${delayedOffer.offer.id}/confirm`, {
    runnerId: delayedRunnerId,
  });
  const delayedToken = delayedConfirmed.run.fencingToken;
  assert(delayedToken);
  await Bun.sleep(30);
  const delayedFailureAt = new Date().toISOString();
  await Bun.sleep(30);
  await client.post(
    "/api/runners/heartbeat",
    delayedHeartbeat({ cpuUsagePercent: 90 }),
  );
  const delayedReport = await postStatus(
    `/api/runners/${delayedRunnerId}/reconcile`,
    {
      manifests: [
        {
          runId: delayedRun.id,
          phase: "failed",
          synced: false,
          fencingToken: delayedToken,
          outcomeStatus: "failed",
          runtimeAvailable: false,
          worktreePresent: false,
          deliveryPersisted: false,
          recoveryChecksum: null,
          updatedAt: delayedFailureAt,
        },
      ],
    },
  );
  assert.equal(delayedReport.status, 200);
  const delayedDetail = await detail(delayedRun.id);
  assert.equal(delayedDetail.run.status, "failed");
  const delayedFailure =
    delayedDetail.failure ??
    (delayedDetail.run.result as Record<string, any>)?.failure;
  assert(delayedFailure);
  assert.equal(delayedFailure.category, "functional");
  assert(
    !delayedFailure.evidence.some(
      (entry: Record<string, unknown>) =>
        entry.type === "capacity-stage" && entry.value === "pressure",
    ),
  );
}

export async function verifyDecompositionInvalid(input: {
  create: (
    ticketRef: string,
    task?: string,
    diskMb?: number,
    extra?: { projectId?: string },
  ) => Promise<{ id: string }>;
  status: (id: string, value: string) => Promise<void>;
  detail: (id: string) => Promise<any>;
  models: string[];
}): Promise<void> {
  const run = await input.create("DECOMPOSE-INVALID", "decompose", 1, {
    projectId: "fixture",
  });
  await input.status(run.id, "failed");
  const detail = await input.detail(run.id);
  const invalidEvent = detail.events.find(
    (event: { type: string }) => event.type === "decomposition.invalid",
  );
  assert(invalidEvent);
  const expectedModel = `${input.models[0]}#low`;
  assert.equal(invalidEvent.data.model, expectedModel);
  assert(
    input.models.some((model) => `${model}#low` === invalidEvent.data.model),
  );
  assert(
    typeof invalidEvent.data.reason === "string" &&
      invalidEvent.data.reason.length > 0,
  );
  assert.equal(
    detail.events.filter(
      (event: { type: string }) => event.type === "fencing.rejected",
    ).length,
    0,
  );
}

export async function verifyBaseTransitionCycle(input: {
  baseRepo: string;
  baseRemote: string;
  initialBase: string;
  advancedBase: string;
  models: string[];
  client: {
    post<T>(pathname: string, body: unknown): Promise<T>;
    get<T>(pathname: string): Promise<T>;
  };
}): Promise<void> {
  const { baseRepo, baseRemote, initialBase, advancedBase, models, client } =
    input;
  const forceDev = (commit: string) => {
    execFileSync("git", [
      "-C",
      baseRepo,
      "push",
      "-q",
      "--force",
      "origin",
      `${commit}:refs/heads/dev`,
    ]);
    execFileSync("git", [
      "-C",
      baseRepo,
      "update-ref",
      "refs/remotes/origin/dev",
      commit,
    ]);
  };
  forceDev(initialBase);
  await client.post("/api/projects", {
    id: "fixture-base-cycle",
    name: "fixture-base-cycle",
    repoPath: baseRepo,
    gitRemote: baseRemote,
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["base-proof-profile"],
      maxConcurrentRuns: 2,
    },
  });
  // The periodic monitor may observe a push first, so each step checks which
  // base is recorded and the event count below checks the transitions.
  const observe = async (commit: string) => {
    forceDev(commit);
    const { base } = await client.post<{ base: { commit: string } }>(
      "/api/projects/fixture-base-cycle/base/check",
      {},
    );
    assert.equal(base.commit, commit);
  };
  await observe(initialBase);
  await observe(advancedBase);
  await observe(initialBase);
  await observe(advancedBase);
  assert.equal(
    (
      await client.post<{ changed: boolean }>(
        "/api/projects/fixture-base-cycle/base/check",
        {},
      )
    ).changed,
    false,
  );
  const events = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=project.base-advanced&limit=100");
  assert.equal(
    events.filter((event) => event.data.projectId === "fixture-base-cycle")
      .length,
    3,
  );
}

export async function verifyReassignmentBlockedClassification(input: {
  detail: (id: string) => Promise<any>;
  unpersistedRunId: string;
  contextMissingRunId: string;
}): Promise<void> {
  const unpersistedDetail = await input.detail(input.unpersistedRunId);
  const unpersistedFailure =
    unpersistedDetail.failure ??
    (unpersistedDetail.run.result as Record<string, any>)?.failure;
  assert(unpersistedFailure);
  assert.equal(unpersistedFailure.category, "environment");
  assert.equal(unpersistedFailure.cause, "host-loss");
  assert.equal(unpersistedFailure.functionalRegression, false);
  assert.equal(
    unpersistedDetail.events.filter(
      (event: { type: string }) => event.type === "run.failure-classified",
    ).length,
    1,
  );
  const blockedEvent = unpersistedDetail.events.find(
    (event: { type: string }) => event.type === "run.blocked",
  );
  assert(
    (blockedEvent?.data.result as Record<string, any>)?.failure?.cause ===
      "host-loss",
  );

  const contextMissingDetail = await input.detail(input.contextMissingRunId);
  const contextFailure =
    contextMissingDetail.failure ??
    (contextMissingDetail.run.result as Record<string, any>)?.failure;
  assert(contextFailure);
  assert.equal(contextFailure.category, "harness");
  assert.equal(contextFailure.cause, "context");
  assert.equal(contextFailure.functionalRegression, false);
  assert.equal(
    contextMissingDetail.events.filter(
      (event: { type: string }) => event.type === "run.failure-classified",
    ).length,
    1,
  );
}
