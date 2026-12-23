import assert from "node:assert/strict";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  create,
  ensureHealthyRunner,
  models,
  postStatus,
  rawArtifact,
  status,
} from "./pilot-harness";

export async function verifyDecisionsCenter(input: {
  fixtureRepo: string;
  acceptedRunId: string;
}): Promise<void> {
  const { fixtureRepo, acceptedRunId } = input;
  const secret = "pilot-github-token";
  await client.post("/api/projects", {
    id: "fixture-decisions-center",
    name: "fixture-decisions-center",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["decisions-center-profile"],
      reviewQueueThreshold: 10,
      implementationPauseMode: "active",
    },
  });
  await ensureHealthyRunner("decisions-center-runner", {
    profile: "decisions-center-profile",
    tasks: ["explore"],
    host: "decisions-center-host",
    reconciled: true,
  });

  const blockedRun = await create("CENTER-BLOCKED", "explore", 1, {
    projectId: "fixture-decisions-center",
    prompt: `inspect ${secret} for the decisions center`,
    priority: 1000,
  });
  const offer = await claimOffer("decisions-center-runner");
  assert.equal(offer?.run.id, blockedRun.id);
  const confirmed = await confirmOffer(
    "decisions-center-runner",
    offer!.offer.id,
  );
  assert.equal(confirmed.run.id, blockedRun.id);
  const fencingToken = confirmed.run.fencingToken;
  for (const kind of ["report", "run-summary"]) {
    const uploaded = await rawArtifact(
      blockedRun.id,
      "decisions-center-runner",
      kind,
      fencingToken,
    );
    assert.equal(uploaded.status, 201);
  }
  const blockedStatus = await postStatus(`/api/runs/${blockedRun.id}/status`, {
    runnerId: "decisions-center-runner",
    fencingToken,
    status: "blocked",
    error: `human decision required ${secret}`,
    result: {
      reason: "human-decision",
      reasoning: "private chain of thought",
      note: `contains ${secret}`,
    },
  });
  assert.equal(
    blockedStatus.status,
    200,
    `center blocked status failed: ${JSON.stringify(blockedStatus.body)}`,
  );
  await status(blockedRun.id, "blocked");

  const queuedRun = await create("CENTER-QUEUED", "explore", 1, {
    projectId: "fixture-decisions-center",
    prompt: "queued for decisions center queue view",
    priority: 1,
  });
  assert.equal(queuedRun.status, "queued");

  const center = await client.get<Record<string, any>>(
    "/api/decisions-center?projectId=fixture-decisions-center",
  );
  assert.equal(center.projectId, "fixture-decisions-center");
  assert.equal(center.generatedAt.length > 0, true);
  assert.equal(center.counts.blockedRuns, 1);
  const blocked = center.blockedRuns.find(
    (entry: Record<string, any>) => entry.runId === blockedRun.id,
  );
  assert(blocked);
  assert(blocked.reason.includes("human decision required"));
  assert(blocked.reason.includes("[redacted]"));
  assert(!blocked.reason.includes(secret));
  assert.equal(blocked.reasonCode, "human-decision");
  assert.equal(blocked.context.available, true);
  assert.equal(blocked.context.version, 1);
  assert.equal(typeof blocked.context.checksum, "string");
  assert(
    blocked.artifacts.some(
      (artifact: Record<string, any>) => artifact.kind === "report",
    ),
  );
  assert(
    blocked.artifacts.some(
      (artifact: Record<string, any>) => artifact.kind === "run-summary",
    ),
  );
  assert(
    blocked.artifacts.some(
      (artifact: Record<string, any>) => artifact.kind === "run-context",
    ),
  );
  assert(
    blocked.evidence.some(
      (entry: Record<string, any>) =>
        entry.source === "artifact" && entry.kind === "report",
    ),
  );
  assert.deepEqual(blocked.actions, [
    "respond-to-blocked",
    "retry-blocked-run",
  ]);
  assert(
    center.pendingDecisions.some(
      (entry: Record<string, any>) =>
        entry.kind === "blocked-run" &&
        entry.runId === blockedRun.id &&
        entry.contextAvailable === true &&
        entry.actions.includes("respond-to-blocked"),
    ),
  );
  assert(
    center.queues.some(
      (queue: Record<string, any>) =>
        queue.projectId === "fixture-decisions-center" &&
        queue.task === "explore" &&
        queue.status === "blocked" &&
        queue.count >= 1,
    ),
  );
  assert(
    center.queues.some(
      (queue: Record<string, any>) =>
        queue.projectId === "fixture-decisions-center" &&
        queue.task === "explore" &&
        queue.status === "queued" &&
        queue.count >= 1,
    ),
  );
  assert(
    center.queueRegimes.some(
      (regime: Record<string, any>) =>
        regime.projectId === "fixture-decisions-center" &&
        regime.regime === "open",
    ),
  );
  assert.deepEqual(
    center.acceptance.states.map((entry: Record<string, any>) => entry.label),
    [
      "Run encerrado",
      "Entrega persistida",
      "Entrega integrada",
      "Entrega aceita",
      "Entrega publicada",
    ],
  );
  const blockedAcceptance = center.acceptance.runs.find(
    (entry: Record<string, any>) => entry.runId === blockedRun.id,
  );
  assert(blockedAcceptance);
  assert.equal(blockedAcceptance.acceptance.state, "run-closed");
  assert.equal(blockedAcceptance.acceptance.stateLabel, "Run encerrado");
  assert.equal(blockedAcceptance.acceptance.states.length, 5);
  const centerText = JSON.stringify(center);
  assert(!centerText.includes(secret));
  assert(!centerText.includes("private chain of thought"));
  assert(!centerText.includes('"reasoning"'));
  assert(!centerText.includes('"note"'));

  const globalCenter = await client.get<Record<string, any>>(
    "/api/decisions-center",
  );
  const acceptedEntry = globalCenter.acceptance.runs.find(
    (entry: Record<string, any>) => entry.runId === acceptedRunId,
  );
  assert(acceptedEntry);
  assert.equal(acceptedEntry.acceptance.state, "delivery-accepted");
  assert.equal(acceptedEntry.acceptance.stateLabel, "Entrega aceita");
  assert.equal(acceptedEntry.acceptance.states.length, 5);
  assert(
    acceptedEntry.acceptance.states.some(
      (entry: Record<string, any>) =>
        entry.state === "delivery-integrated" &&
        entry.implemented === true &&
        entry.reason === "integration-missing",
    ),
  );
  assert(
    globalCenter.reviews.some(
      (review: Record<string, any>) =>
        review.reviewRunId === acceptedEntry.review?.reviewRunId &&
        review.status === "approved" &&
        review.verdict === "approved",
    ),
  );
  const queueShape = (entries: Array<Record<string, any>>) =>
    entries.map(({ updatedAt: _updatedAt, ...rest }) => rest);
  const aliasCenter = await client.get<Record<string, any>>(
    "/api/decisions?projectId=fixture-decisions-center",
  );
  assert.deepEqual(aliasCenter.blockedRuns, center.blockedRuns);
  assert.deepEqual(aliasCenter.pendingDecisions, center.pendingDecisions);
  assert.deepEqual(queueShape(aliasCenter.queues), queueShape(center.queues));
  assert.deepEqual(
    queueShape(aliasCenter.queueRegimes),
    queueShape(center.queueRegimes),
  );
  assert.deepEqual(aliasCenter.acceptance.states, center.acceptance.states);

  const cliJson = JSON.parse(
    cli("decisions", "--project", "fixture-decisions-center", "--json"),
  ) as Record<string, any>;
  assert.deepEqual(Object.keys(cliJson).sort(), Object.keys(center).sort());
  assert.deepEqual(cliJson.blockedRuns, center.blockedRuns);
  assert.deepEqual(cliJson.pendingDecisions, center.pendingDecisions);
  assert.deepEqual(cliJson.reviews, center.reviews);
  assert.deepEqual(cliJson.approvals, center.approvals);
  assert.deepEqual(queueShape(cliJson.queues), queueShape(center.queues));
  assert.deepEqual(
    queueShape(cliJson.queueRegimes),
    queueShape(center.queueRegimes),
  );
  assert.deepEqual(cliJson.acceptance, center.acceptance);
  assert.deepEqual(cliJson.counts, center.counts);
  const cliText = cli("decisions", "--project", "fixture-decisions-center");
  assert(cliText.includes("Central de decisões"));
  assert(cliText.includes("Runs bloqueados (1):"));
  assert(cliText.includes("human decision required"));
  assert(cliText.includes("Estados de aceite:"));
  assert(cliText.includes("Run encerrado"));
  assert(cliText.includes("Entrega publicada"));
}
