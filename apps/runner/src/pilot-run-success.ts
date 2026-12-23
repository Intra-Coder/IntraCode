import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { cleanupRunResources } from "./cleanup";
import { readVerifiedContextCopy } from "./context";
import { finish } from "./delivery";
import {
  cli,
  client,
  context,
  type ContextEnvelope,
  contextFile,
  create,
  detail,
  eventCountFor,
  models,
  root,
  runtime,
  type RunView,
  sha256,
  status,
  url,
  wait,
} from "./pilot-harness";
import { processAlive, readManifest } from "./runtime";

export async function verifyRunSuccess() {
  let successManifest: ReturnType<typeof readManifest>;
  let serviceRun: RunView;
  const success = await create("fallback");
  await status(success.id, "running");
  await wait(
    async () =>
      (
        await client.get<{ metrics: { activeRuns: number } }[]>("/api/runners")
      )[0]?.metrics.activeRuns === 1,
  );
  await status(success.id, "succeeded");
  await wait(async () =>
    (await detail(success.id)).events.some(
      (event) => event.type === "context.finalized",
    ),
  );
  const successDetail = await detail(success.id);
  const assignedRunnerContext = await client.get<ContextEnvelope>(
    `/api/runs/${success.id}/context?runnerId=fixture`,
  );
  assert.equal(assignedRunnerContext.available, true);
  assert.equal(assignedRunnerContext.checksum, successDetail.context.checksum);
  const assignedRunnerArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${success.id}/artifacts/run-context?runnerId=fixture`);
  assert.equal(assignedRunnerArtifact.checksum, successDetail.context.checksum);
  assert.equal(
    successDetail.events.filter((e) => e.type === "model.attempt").length,
    2,
  );
  const preparedEvent = successDetail.events.find(
    (e) => e.type === "harness.prepared",
  );
  assert.equal(preparedEvent?.data.harnessVersion, "2.5.0");
  assert.match(String(preparedEvent?.data.profile), /^[a-z]+@\d+\+[a-f0-9]{12}$/);
  const successModelFailed = successDetail.events.filter(
    (event) => event.type === "model.failed",
  );
  assert.equal(successModelFailed.length, 1);
  assert.equal(successModelFailed[0]?.data?.fallbackCause, "harness-failure");
  assert.equal(successModelFailed[0]?.data?.taxonomyVersion, 1);
  assert.equal(successModelFailed[0]?.data?.fallbackAllowed, true);
  assert(
    typeof successModelFailed[0]?.data?.evidenceSummary === "string" &&
      String(successModelFailed[0]?.data?.evidenceSummary).includes(
        "harness-failure",
      ),
  );
  assert(
    Array.isArray(successModelFailed[0]?.data?.fallbackEvidence) &&
      (
        successModelFailed[0]?.data?.fallbackEvidence as Array<
          Record<string, unknown>
        >
      ).some((entry) => entry.source === "harness" && entry.code === "timeout"),
  );
  assert(!existsSync(join(runtime(success.id), "worktree")));
  assert.equal(
    execFileSync("git", ["-C", join(root, "repo"), "status", "--porcelain"], {
      encoding: "utf8",
    }).trim(),
    "",
  );
  assert(
    !execFileSync(
      "git",
      ["-C", join(root, "repo"), "worktree", "list", "--porcelain"],
      { encoding: "utf8" },
    ).includes(join(runtime(success.id), "worktree")),
  );
  successManifest = readManifest(runtime(success.id));
  assert(successManifest);
  assert.equal(successManifest.phase, "cleaned");
  assert.equal(successManifest.cleanup?.outcome, "completed");
  assert(
    successManifest.cleanup?.resources.some(
      (resource) =>
        resource.kind === "worktree" && resource.outcome === "removed",
    ),
  );
  assert(
    successManifest.cleanup?.resources.some(
      (resource) => resource.kind === "cache" && resource.outcome === "removed",
    ),
  );
  assert(
    successManifest.cleanup?.resources.some(
      (resource) =>
        (resource.kind === "temp-dir" && resource.outcome === "absent") ||
        (resource.kind === "temp-dir" && resource.outcome === "removed"),
    ),
  );
  assert(
    successManifest.cleanup?.resources.some(
      (resource) =>
        resource.kind === "database" && resource.outcome === "removed",
    ),
  );
  assert.equal(existsSync(join(runtime(success.id), "cache")), false);
  assert((successManifest.cleanup?.freedBytes ?? 0) > 0);
  assert(successManifest.cleanup?.reasons.length);
  assert.deepEqual(
    (successDetail.run.result as { cleanup?: unknown } | undefined)?.cleanup,
    successManifest.cleanup,
  );
  const cleanupEvents = successDetail.events.filter((event) =>
    event.type.startsWith("cleanup."),
  );
  assert.equal(cleanupEvents.length, 1);
  assert.equal(cleanupEvents[0]?.type, "cleanup.completed");
  assert.deepEqual(cleanupEvents[0]?.data?.cleanup, successManifest.cleanup);

  // Repeating cleanup is idempotent: no duplicate removals, events, or outcomes.
  const repeated = await cleanupRunResources(
    successManifest,
    join(root, "runtime"),
    successManifest.deliveryProof!,
  );
  assert.deepEqual(repeated, successManifest.cleanup);
  await finish(successManifest, join(root, "runtime"), client);
  const repeatedDetail = await client.get<{
    run: { status: string; result?: Record<string, unknown> };
    events: Array<{ type: string }>;
  }>(`/api/runs/${success.id}`);
  assert.equal(repeatedDetail.run.status, "succeeded");
  assert.equal(
    repeatedDetail.events.filter((event) => event.type.startsWith("cleanup."))
      .length,
    1,
  );
  assert.deepEqual(
    (repeatedDetail.run.result as { cleanup?: unknown } | undefined)?.cleanup,
    successManifest.cleanup,
  );
  assert(!existsSync(join(runtime(success.id), "worktree")));
  const successContext = await context(success.id);
  assert.equal(successContext.available, true);
  assert.equal(successContext.version, 1);
  assert.equal(successContext.finalized, true);
  assert.equal(successContext.checksum, sha256(successContext.content!));
  assert(successContext.executionChecksum);
  assert.notEqual(successContext.executionChecksum, successContext.checksum);
  const successFinalContext = successContext.context!;
  assert.equal(successFinalContext.kind, "run-context");
  assert.equal(successFinalContext.run.id, success.id);
  assert.equal(
    successFinalContext.base?.commit,
    successDetail.run.result?.baseCommit,
  );
  assert.equal(successFinalContext.base?.ref, "refs/remotes/origin/dev");
  assert.equal(successFinalContext.attempts?.length, 2);
  const firstAttempt = successFinalContext.attempts![0]!;
  const secondAttempt = successFinalContext.attempts![1]!;
  assert.equal(firstAttempt.attempt, 1);
  assert.equal(firstAttempt.model, models[0]);
  assert.equal(firstAttempt.effort, "low");
  assert.equal(firstAttempt.outcome, "failed");
  assert.equal(firstAttempt.fallbackReason, "timeout");
  assert.equal(secondAttempt.attempt, 2);
  assert.equal(secondAttempt.model, models[1]);
  assert.equal(secondAttempt.outcome, "succeeded");
  const successStoredArtifacts = successDetail.artifacts.filter(
    (artifact) => artifact.kind !== "run-context",
  );
  assert.equal(successFinalContext.artifacts?.length, 2);
  assert.deepEqual(
    successFinalContext.artifacts!.map((artifact) => artifact.kind).sort(),
    ["report", "run-summary"],
  );
  for (const artifact of successFinalContext.artifacts!) {
    const stored = successStoredArtifacts.find(
      (candidate) => candidate.kind === artifact.kind,
    );
    assert(stored);
    assert.equal(artifact.checksum, stored.checksum);
    assert.match(artifact.checksum, /^[a-f0-9]{64}$/);
  }
  assert.equal(successFinalContext.delivery?.state, "persisted");
  assert.equal(successFinalContext.delivery?.proof?.artifactPersisted, true);
  assert.equal(successFinalContext.delivery?.proof?.changesPresent, false);
  assert.deepEqual(successFinalContext.delivery?.requiredArtifacts, [
    "report",
    "run-summary",
  ]);
  assert.equal(successFinalContext.cleanup?.state, "cleaned");
  assert.equal(successFinalContext.cleanup?.worktreeRemoved, true);
  assert.equal(successFinalContext.recovery?.references.length, 2);
  assert.deepEqual(
    successFinalContext
      .recovery!.references.map((reference) => reference.artifactKind)
      .sort(),
    ["report", "run-summary"],
  );
  assert.equal(successFinalContext.previousRun, null);
  const successCopy = contextFile(success.id);
  assert.equal(successCopy, join(runtime(success.id), "context.json"));
  assert(existsSync(successCopy));
  assert(!existsSync(join(runtime(success.id), "worktree", "context.json")));
  assert.equal(
    sha256(readFileSync(successCopy, "utf8")),
    successContext.executionChecksum,
  );
  assert.notEqual(readFileSync(successCopy, "utf8"), successContext.content);
  assert.equal(statSync(successCopy).mode & 0o777, 0o600);
  assert(successManifest?.context);
  assert.equal(successManifest.context.version, 1);
  assert.equal(
    successManifest.context.checksum,
    successContext.executionChecksum,
  );
  assert.equal(successManifest.context.path, successCopy);
  assert.equal(successManifest.context.source, "orchestrator");
  assert(successManifest.baseCommit);
  const successCopyVerified = readVerifiedContextCopy(
    runtime(success.id),
    { version: 1, checksum: successContext.executionChecksum! },
    {
      runId: success.id,
      projectId: "fixture",
      baseCommit: successManifest.baseCommit,
    },
  );
  assert(successCopyVerified.ok);
  const successArtifactKinds = successDetail.artifacts.map(
    (artifact) => artifact.kind,
  );
  assert(successArtifactKinds.includes("run-context"));
  assert(successArtifactKinds.includes("report"));
  assert(successArtifactKinds.includes("run-summary"));
  assert.equal(successDetail.context.available, true);
  assert.equal(successDetail.context.checksum, successContext.checksum);
  assert.equal(successDetail.context.finalized, true);
  assert.equal(
    successDetail.context.executionChecksum,
    successContext.executionChecksum,
  );
  const packagedEvents = successDetail.events.filter(
    (event) => event.type === "context.packaged",
  );
  assert.equal(packagedEvents.length, 1);
  assert.equal(
    packagedEvents[0].data.checksum,
    successContext.executionChecksum,
  );
  assert(!("content" in packagedEvents[0].data));
  const finalizedEvents = successDetail.events.filter(
    (event) => event.type === "context.finalized",
  );
  assert.equal(finalizedEvents.length, 1);
  assert.equal(finalizedEvents[0].data.version, 1);
  assert.equal(finalizedEvents[0].data.checksum, successContext.checksum);
  assert.equal(
    finalizedEvents[0].data.previousChecksum,
    successContext.executionChecksum,
  );
  assert(!("content" in finalizedEvents[0].data));
  assert(!JSON.stringify(finalizedEvents[0].data).includes("read"));
  const rawContext = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${success.id}/artifacts/run-context`,
  );
  assert.equal(rawContext.checksum, successContext.checksum);
  assert.equal(rawContext.content, successContext.content);
  const report = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${success.id}/artifacts/report`,
  );
  assert(report.content.length > 0);
  const cliJson = cli(["run", "context", success.id, "--json"]);
  assert.equal(cliJson.status, 0);
  const cliEnvelope = JSON.parse(cliJson.stdout) as ContextEnvelope;
  assert.equal(cliEnvelope.available, true);
  assert.equal(cliEnvelope.version, 1);
  assert.equal(cliEnvelope.checksum, successContext.checksum);
  assert.equal(cliEnvelope.finalized, true);
  assert.equal(cliEnvelope.executionChecksum, successContext.executionChecksum);
  assert.equal(cliEnvelope.content, successContext.content);
  const cliReadable = cli(["run", "context", success.id]);
  assert.equal(cliReadable.status, 0);
  assert(cliReadable.stdout.includes("available:  true"));
  assert(cliReadable.stdout.includes("finalized:  true"));
  assert(cliReadable.stdout.includes(successContext.executionChecksum!));
  assert(cliReadable.stdout.includes(successContext.checksum!));
  assert(cliReadable.stdout.includes("Contexto:"));
  assert(cliReadable.stdout.includes('"kind": "run-context"'));
  const cliShow = cli(["run", "show", success.id]);
  assert.equal(cliShow.status, 0);
  assert(
    cliShow.stdout.includes(
      `context:    available v1 ${successContext.checksum} finalized`,
    ),
  );

  const tooLargeRun = await client.post<RunView>("/api/runs", {
    projectId: "fixture",
    ticketRef: "too-large-context",
    task: "explore",
    modelTier: "economy",
    prompt: "x".repeat(64_300),
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  await status(tooLargeRun.id, "failed");
  const tooLargeDetail = await detail(tooLargeRun.id);
  assert.equal(tooLargeDetail.run.status, "failed");
  assert(
    tooLargeDetail.events.some(
      (event) =>
        event.type === "context.packaging_failed" &&
        event.data.reason === "too-large",
    ),
  );
  assert(existsSync(join(runtime(tooLargeRun.id), "worktree")));
  await wait(
    async () => readManifest(runtime(tooLargeRun.id))?.synced === true,
  );
  const tooLargeManifest = readManifest(runtime(tooLargeRun.id));
  assert(tooLargeManifest?.synced);
  assert.equal(tooLargeManifest.outcome?.status, "failed");
  assert(tooLargeManifest.outcome?.error?.includes("context too-large"));
  assert.equal(
    tooLargeDetail.events.filter((event) => event.type === "context.finalized")
      .length,
    0,
  );

  // Secret-like input is refused before a Run exists, instead of failing the
  // Run after the claim with no way to retry it.
  const runsBeforeSecret = (await client.get<RunView[]>("/api/runs")).length;
  const secretResponse = await fetch(`${url}/api/runs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      projectId: "fixture",
      ticketRef: "secret-prompt",
      task: "explore",
      modelTier: "economy",
      prompt: "Authorization: Bearer abcdefghijklmnop1234",
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    }),
  });
  assert.equal(secretResponse.status, 400);
  const secretBody = (await secretResponse.json()) as Record<string, unknown>;
  assert.equal(secretBody.reason, "forbidden-content");
  assert(!JSON.stringify(secretBody).includes("abcdefghijklmnop1234"));
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    runsBeforeSecret,
  );

  // Production observation registers a descendant local service in the Run
  // process group with process-and-path proof and cleans it by identity.
  serviceRun = await create("SERVICE");
  await status(serviceRun.id, "succeeded");
  const serviceManifest = readManifest(runtime(serviceRun.id));
  assert(serviceManifest);
  assert.equal(serviceManifest.phase, "cleaned");
  assert.equal(serviceManifest.cleanup?.outcome, "completed");
  const observedService = serviceManifest.resources?.find(
    (resource) => resource.kind === "local-service",
  );
  assert(observedService);
  assert.equal(observedService.proof.type, "process-and-path");
  if (observedService.proof.type === "process-and-path") {
    assert.equal(observedService.proof.relativePath, "service");
    assert.equal(observedService.path, join(runtime(serviceRun.id), "service"));
    assert.equal(processAlive(observedService.proof.identity.pid), false);
  }
  assert(
    serviceManifest.cleanup?.resources.some(
      (resource) =>
        resource.kind === "local-service" && resource.outcome === "removed",
    ),
  );
  assert(existsSync(join(runtime(serviceRun.id), "service")));

  // Orchestrator/store dedupe cleanup-style events by idempotency key.
  const dedupeKey = `pilot:${serviceRun.id}:dedupe`;
  const serviceRunToken = (await detail(serviceRun.id)).run.fencingToken;
  const dedupeBefore = eventCountFor(serviceRun.id, "cleanup.completed");
  await client.post(`/api/runs/${serviceRun.id}/events`, {
    type: "cleanup.completed",
    runnerId: "fixture",
    fencingToken: serviceRunToken,
    idempotencyKey: dedupeKey,
    data: { outcome: "completed", reasons: ["pilot-dedupe"] },
  });
  await client.post(`/api/runs/${serviceRun.id}/events`, {
    type: "cleanup.completed",
    runnerId: "fixture",
    fencingToken: serviceRunToken,
    idempotencyKey: dedupeKey,
    data: { outcome: "completed", reasons: ["pilot-dedupe"] },
  });
  assert.equal(
    eventCountFor(serviceRun.id, "cleanup.completed"),
    dedupeBefore + 1,
  );

  const noRetry = await create("DENIED");
  await status(noRetry.id, "failed");
  const noRetryDetail = await detail(noRetry.id);
  assert.equal(
    noRetryDetail.events.filter((e) => e.type === "model.attempt").length,
    1,
  );
  const deniedModelFailed = noRetryDetail.events.find(
    (event) => event.type === "model.failed",
  );
  assert.equal(deniedModelFailed?.data?.fallbackCause, "invalid-authorization");
  assert.equal(deniedModelFailed?.data?.taxonomyVersion, 1);
  assert.equal(deniedModelFailed?.data?.fallbackAllowed, false);
  assert(
    Array.isArray(deniedModelFailed?.data?.fallbackEvidence) &&
      (
        deniedModelFailed?.data?.fallbackEvidence as Array<
          Record<string, unknown>
        >
      ).some(
        (entry) =>
          entry.source === "harness" &&
          entry.code === "permission-denied" &&
          entry.status === 403,
      ),
  );
  assert(!JSON.stringify(deniedModelFailed?.data ?? {}).includes("forbidden"));
  const noRetryFailure =
    noRetryDetail.failure ??
    noRetryDetail.run.failure ??
    (noRetryDetail.run.result as Record<string, any> | null)?.failure;
  assert.equal(noRetryFailure?.category, "authorization");
  assert.equal(noRetryFailure?.cause, "authorization");
  assert.equal(noRetryFailure?.fallback, null);
  assert.equal(
    noRetryFailure?.fallbackTaxonomy?.cause,
    "invalid-authorization",
  );
  assert.equal(noRetryFailure?.fallbackTaxonomy?.taxonomyVersion, 1);
  assert.equal(noRetryFailure?.fallbackTaxonomy?.fallbackAllowed, false);
  assert.deepEqual(noRetryFailure?.fallbackTaxonomy?.allowedDimensions, []);
  assert(
    noRetryFailure?.fallbackTaxonomy?.evidence?.some(
      (entry: Record<string, unknown>) =>
        entry.source === "harness" &&
        entry.code === "permission-denied" &&
        entry.status === 403,
    ),
  );
  const noRetryClassified = noRetryDetail.events.find(
    (event) => event.type === "run.failure-classified",
  );
  assert.equal(noRetryClassified?.data?.fallbackCause, "invalid-authorization");
  assert.equal(noRetryClassified?.data?.taxonomyVersion, 1);
  assert.equal(noRetryClassified?.data?.fallbackAllowed, false);
  assert.deepEqual(noRetryClassified?.data?.allowedDimensions, []);
  assert(typeof noRetryClassified?.data?.evidenceSummary === "string");
  const noRetryShowJson = JSON.parse(
    cli("run", "show", noRetry.id, "--json"),
  ) as {
    fallback?: Record<string, any> | null;
    failure?: Record<string, any> | null;
  };
  assert.equal(noRetryShowJson.fallback?.cause, "invalid-authorization");
  assert.equal(
    noRetryShowJson.failure?.fallbackTaxonomy?.cause,
    "invalid-authorization",
  );
  const noRetryShow = cli("run", "show", noRetry.id);
  assert(noRetryShow.includes("fallback:"));
  assert(noRetryShow.includes("invalid-authorization"));
  assert(noRetryShow.includes("taxonomia=v1"));

  return { successManifest, serviceRun, success, report };
}

export type RunSuccessFacts = Awaited<ReturnType<typeof verifyRunSuccess>>;
