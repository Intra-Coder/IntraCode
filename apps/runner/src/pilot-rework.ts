import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  codeRestorationChecksum,
  evaluateCodeRestoration,
  parseCodeDeliveryArtifact,
} from "@software-factory/core";
import { defaultRunDatabaseName } from "./database";
import {
  verifyReviewPublicationAndAcceptance,
  verifyStaleAcceptance,
} from "./pilot-acceptance";
import type { CrashRecoveryFacts } from "./pilot-crash-recovery";
import { verifyDecisionsCenter } from "./pilot-decisions-center";
import {
  cli,
  client,
  createdDatabases,
  detail,
  extraRunners,
  githubBaseUrl,
  githubComments,
  githubNumbers,
  githubPulls,
  models,
  pilotLockPort,
  type PilotProofEnvelope,
  postStatus,
  psql,
  root,
  type RunDetail,
  type RunnerRow,
  runtimeIn,
  sha256,
  sqlLiteral,
  startWith,
  url,
  wait,
  waitUntil,
} from "./pilot-harness";
import { verifyQueuePriority } from "./pilot-queue-priority";
import { verifyApprovedReferencePilot } from "./pilot-reference";
import { verifyRetention } from "./pilot-retention";
import type { ReviewCycleFacts } from "./pilot-review-cycle";
import { verifyFeedbackRework } from "./pilot-run-control";
import type { StartupFacts } from "./pilot-startup";
import { verifyDevAdvanceConflictValidation } from "./pilot-validation";
import { verifyVisualEvidencePilot } from "./pilot-visual";
import { verifyVisualReviewPilot } from "./pilot-visual-review";

function fixtureRestorationProof(baseCommit: string) {
  const files = [
    {
      path: "implemented.txt",
      checksum: createHash("sha256").update("fixture\n").digest("hex"),
      bytes: 8,
    },
  ];
  const checksum = codeRestorationChecksum(files);
  return evaluateCodeRestoration({
    expectedBaseCommit: baseCommit,
    reference: { baseCommit, checksum, files },
    observation: { present: true, baseCommit, files, checksum },
  });
}

export async function verifyReworkAndRetention(
  input: Pick<
    StartupFacts,
    "opencodeLog" | "fixtureRepo" | "fixtureHeadBefore"
  > &
    Pick<CrashRecoveryFacts, "restorationProofJson"> &
    Pick<
      ReviewCycleFacts,
      | "reviewRepo"
      | "reviewBase"
      | "reviewCommit"
      | "reviewRemote"
      | "cycleRuntimeRoot"
      | "uploadRunArtifact"
      | "seedAssignedWithCapacity"
      | "seedImplementSuccess"
    >,
) {
  const {
    opencodeLog,
    fixtureRepo,
    fixtureHeadBefore,
    restorationProofJson,
    reviewRepo,
    reviewBase,
    reviewCommit,
    reviewRemote,
    cycleRuntimeRoot,
    uploadRunArtifact,
    seedAssignedWithCapacity,
    seedImplementSuccess,
  } = input;
  await verifyQueuePriority({
    fixtureRepo,
    restorationProofJson: restorationProofJson!,
  });
  // Ticket #43: delimited findings create a Rework Run with the exact
  // base/commit and findings, in an isolated worktree. Rework produces a new
  // commit and evidence, the publisher updates the existing draft PR, and a
  // fresh Automated review approves the new commit. A configurable attempt
  // limit ends the cycle blocked for human decision without waiting in-Run.
  const seedDraftPull = (head: string, base = "dev") => {
    const number = githubNumbers.nextPull++;
    const pull = {
      number,
      title: "fixture draft",
      body: "stale body",
      draft: true,
      state: "open",
      html_url: `https://github.example/acme/fixture/pull/${number}`,
      head: { ref: head },
      base: { ref: base },
    };
    githubPulls.push(pull);
    return pull;
  };

  const cycleRoot = await seedImplementSuccess("fixture-review", "REWORK-FIX", {
    restoration: fixtureRestorationProof(reviewBase),
  });
  const cycleRootBranch = `factory/run/${cycleRoot.run.id}`;
  const seededCyclePull = seedDraftPull(cycleRootBranch);
  let cycleRework: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${cycleRoot.run.id}/rework`);
    if (response.status !== 200) return false;
    cycleRework = (await response.json()) as Record<string, any>;
    return typeof cycleRework.reworkRunId === "string";
  }, "rework scheduled");
  const reworkRunId = cycleRework!.reworkRunId as string;
  let reworkDetail: RunDetail | null = null;
  await waitUntil(async () => {
    reworkDetail = await detail(reworkRunId);
    return ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
      reworkDetail.run.status,
    );
  }, "rework terminal");
  assert.equal(
    reworkDetail!.run.status,
    "succeeded",
    JSON.stringify(reworkDetail!.run),
  );
  assert.equal(reworkDetail!.run.task, "rework");
  assert.equal(reworkDetail!.run.assignedRunner, "cycle-runner");
  assert.equal(reworkDetail!.run.previousRunId, cycleRoot.run.id);
  assert.equal(reworkDetail!.run.lineageKind, "rework");
  const reworkDeliveryArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${reworkRunId}/artifacts/code-delivery`);
  assert.equal(
    sha256(reworkDeliveryArtifact.content),
    reworkDeliveryArtifact.checksum,
  );
  const parsedReworkDelivery = parseCodeDeliveryArtifact(
    reworkDeliveryArtifact.content,
  );
  assert(parsedReworkDelivery.ok);
  const reworkContract = parsedReworkDelivery.contract;
  const reworkCommit = reworkContract.commitSha;
  assert.equal(reworkContract.task, "rework");
  assert.equal(reworkContract.baseSha, reviewBase);
  assert.notEqual(reworkCommit, reviewCommit);
  const cycleReworkAfter = await client.get<Record<string, any>>(
    `/api/runs/${cycleRoot.run.id}/rework`,
  );
  assert.equal(cycleReworkAfter.status, "completed");
  assert.equal(cycleReworkAfter.attempt, 1);
  assert.equal(cycleReworkAfter.maxAttempts, 2);
  assert.equal(cycleReworkAfter.baseRef, "refs/remotes/origin/dev");
  assert.equal(cycleReworkAfter.baseCommit, reviewBase);
  assert.equal(cycleReworkAfter.evaluatedCommit, reviewCommit);
  assert.equal(cycleReworkAfter.commitSha, reworkCommit);
  assert.equal(cycleReworkAfter.branchOwnerRunId, cycleRoot.run.id);
  assert.equal(cycleReworkAfter.findings.length, 1);
  assert.equal(cycleReworkAfter.findings[0].file, "fixed.txt");
  assert.equal(cycleReworkAfter.publication.status, "published");
  assert.equal(cycleReworkAfter.publication.branch, cycleRootBranch);
  assert.equal(cycleReworkAfter.publication.prNumber, seededCyclePull.number);
  assert.equal(cycleReworkAfter.publication.commitSha, reworkCommit);
  assert.equal(cycleReworkAfter.publication.branchOwnerRunId, cycleRoot.run.id);
  const reworkEventTypes = reworkDetail!.events.map((event) => event.type);
  for (const type of [
    "rework.scheduled",
    "publish.push_verified",
    "publish.pr_created",
    "rework.completed",
  ]) {
    assert(reworkEventTypes.includes(type), `missing rework event ${type}`);
  }
  assert(
    reworkDetail!.artifacts.some(
      (artifact) => artifact.kind === "code-delivery",
    ),
  );
  assert.equal(reworkDetail!.context.available, true);
  assert(
    !existsSync(join(runtimeIn(cycleRuntimeRoot, reworkRunId), "worktree")),
  );
  assert.equal(
    githubPulls.filter((pull) => pull.head.ref === cycleRootBranch).length,
    1,
  );
  assert(!seededCyclePull.body.includes("stale body"));
  assert(seededCyclePull.body.includes(reworkCommit));
  assert(
    seededCyclePull.body.includes(`/api/runs/${reworkRunId}/artifacts/report`),
  );
  assert(
    seededCyclePull.body.includes(
      `/api/runs/${reworkRunId}/artifacts/code-delivery`,
    ),
  );
  assert(seededCyclePull.body.includes(reworkContract.diffChecksum));
  assert(seededCyclePull.body.includes("Rework: tentativa 1/2"));
  const remoteCycleHead = execFileSync(
    "git",
    ["ls-remote", reviewRemote, `refs/heads/${cycleRootBranch}`],
    { encoding: "utf8" },
  )
    .trim()
    .split(/\s+/)[0];
  assert.equal(remoteCycleHead, reworkCommit);
  let nextReview: Record<string, any> = {};
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${reworkRunId}/review`);
    if (response.status !== 200) return false;
    nextReview = (await response.json()) as Record<string, any>;
    return nextReview.status === "approved";
  }, "second review approved");
  assert.notEqual(nextReview.reviewRunId, cycleRoot.review.reviewRunId);
  assert.notEqual(nextReview.reviewRunId, reworkRunId);
  assert.equal(nextReview.sourceRunId, reworkRunId);
  assert.equal(nextReview.baseCommit, reviewBase);
  assert.equal(nextReview.evaluatedCommit, reworkCommit);
  assert.equal(nextReview.reviewer.runId, nextReview.reviewRunId);
  assert.equal(nextReview.reviewer.runnerId, "review-runner");
  assert.equal(nextReview.findings.length, 0);
  assert.equal(nextReview.diffChecksum, reworkContract.diffChecksum);
  const nextProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${nextReview.reviewRunId}/proofs`,
  );
  const nextReviewProof = nextProofs.proofs.find(
    (proof) => proof.kind === "review",
  );
  assert(nextReviewProof);
  assert.equal(nextReviewProof.baseCommit, reviewBase);
  assert.equal(nextReviewProof.evaluatedCommit, reworkCommit);
  assert.equal(nextReviewProof.validity, "current");

  await verifyReviewPublicationAndAcceptance({
    url,
    reworkRunId,
    cycleRootRunId: cycleRoot.run.id,
    reviewRunId: nextReview.reviewRunId,
    reworkCommit,
    reviewBase,
    nextReview,
    seededPull: seededCyclePull,
    githubComments,
    detail,
    cli,
    client,
  });

  const cycleLineage = await client.get<Record<string, any>>(
    `/api/runs/${cycleRoot.run.id}/lineage`,
  );
  assert.equal(cycleLineage.attempts.used, 1);
  assert.equal(cycleLineage.attempts.max, 2);
  assert.equal(cycleLineage.attempts.exhausted, false);
  assert.equal(cycleLineage.steps.length, 3);
  assert.equal(cycleLineage.steps[0].kind, "review");
  assert.equal(cycleLineage.steps[0].verdict, "findings");
  assert.equal(cycleLineage.steps[1].kind, "rework");
  assert.equal(cycleLineage.steps[1].runId, reworkRunId);
  assert.equal(cycleLineage.steps[1].commitSha, reworkCommit);
  assert.equal(cycleLineage.steps[2].kind, "review");
  assert.equal(cycleLineage.steps[2].verdict, "approved");
  assert.equal(cycleLineage.steps[2].evaluatedCommit, reworkCommit);
  const reworkCli = cli("run", "show", reworkRunId);
  assert(reworkCli.includes("Rework:"));
  assert(reworkCli.includes("Linhagem:"));
  assert(reworkCli.includes("achado→Rework→commit→revisão"));
  assert(reworkCli.includes(reworkCommit.slice(0, 12)));
  const reworkCliJson = JSON.parse(
    cli("run", "show", reworkRunId, "--json"),
  ) as Record<string, any>;
  assert.equal(reworkCliJson.rework.commitSha, reworkCommit);
  assert.equal(reworkCliJson.lineage.steps.length, 3);
  const reworkCliCommand = JSON.parse(
    cli("run", "rework", cycleRoot.run.id, "--json"),
  ) as Record<string, any>;
  assert.equal(reworkCliCommand.reworkRunId, reworkRunId);
  const lineageCli = JSON.parse(
    cli("run", "lineage", cycleRoot.run.id, "--json"),
  ) as Record<string, any>;
  assert.equal(lineageCli.steps.length, 3);
  const cycleStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusReworkRun = cycleStatus.recentRuns.find(
    (entry) => entry.id === reworkRunId,
  );
  assert(statusReworkRun);
  assert.equal(statusReworkRun.rework.commitSha, reworkCommit);
  assert.equal(statusReworkRun.lineage.steps.length, 3);

  const approvedRoot = await seedImplementSuccess(
    "fixture-review",
    "FEEDBACK-APPROVED",
    { restoration: fixtureRestorationProof(reviewBase) },
  );
  await verifyFeedbackRework({
    deliveredRunId: approvedRoot.run.id,
    pull: seedDraftPull(`factory/run/${approvedRoot.run.id}`),
    reviewRemote,
  });

  // Attempt limit reached: with maxReworkAttempts=1, the second findings
  // review ends the cycle blocked for human decision without creating another
  // Rework Run or waiting inside the Run.
  const limitRoot = await seedImplementSuccess(
    "fixture-review-limit",
    "REWORK-LIMIT",
    { restoration: fixtureRestorationProof(reviewBase) },
  );
  const limitRootBranch = `factory/run/${limitRoot.run.id}`;
  seedDraftPull(limitRootBranch);
  let limitRework: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${limitRoot.run.id}/rework`);
    if (response.status !== 200) return false;
    limitRework = (await response.json()) as Record<string, any>;
    return typeof limitRework.reworkRunId === "string";
  }, "limit rework scheduled");
  const limitReworkRunId = limitRework!.reworkRunId as string;
  let limitReworkDetail: RunDetail | null = null;
  await waitUntil(async () => {
    limitReworkDetail = await detail(limitReworkRunId);
    return ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
      limitReworkDetail.run.status,
    );
  }, "limit rework terminal");
  assert.equal(
    limitReworkDetail!.run.status,
    "succeeded",
    JSON.stringify(limitReworkDetail!.run),
  );
  let secondLimitReview: Record<string, any> = {};
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${limitReworkRunId}/review`);
    if (response.status !== 200) return false;
    secondLimitReview = (await response.json()) as Record<string, any>;
    return secondLimitReview.status === "findings";
  }, "limit second review findings");
  const limitReviewRunId = secondLimitReview.reviewRunId as string;
  let limitReviewDetail: RunDetail | null = null;
  await waitUntil(async () => {
    limitReviewDetail = await detail(limitReviewRunId);
    return limitReviewDetail.run.status === "blocked";
  }, "limit review blocked");
  assert.equal(limitReviewDetail!.run.status, "blocked");
  assert.equal(limitReviewDetail!.run.result?.reason, "rework-limit-exhausted");
  assert.deepEqual(limitReviewDetail!.run.result?.rework, {
    status: "exhausted",
    attempt: 1,
    maxAttempts: 1,
  });
  assert(
    limitReviewDetail!.events.some(
      (event) => event.type === "rework.exhausted",
    ),
  );
  assert(
    limitReviewDetail!.events.some((event) => event.type === "review.recorded"),
  );
  assert.equal(secondLimitReview.status, "findings");
  assert.equal(secondLimitReview.findings.length, 1);
  const limitReworkExhausted = await client.get<Record<string, any>>(
    `/api/runs/${limitReviewRunId}/rework`,
  );
  assert.equal(limitReworkExhausted.status, "exhausted");
  assert.equal(limitReworkExhausted.reworkRunId, null);
  assert.equal(limitReworkExhausted.attempt, 1);
  assert.equal(limitReworkExhausted.maxAttempts, 1);
  const limitLineage = await client.get<Record<string, any>>(
    `/api/runs/${limitRoot.run.id}/lineage`,
  );
  assert.equal(limitLineage.attempts.used, 1);
  assert.equal(limitLineage.attempts.max, 1);
  assert.equal(limitLineage.attempts.exhausted, true);
  assert.equal(limitLineage.steps.length, 4);
  assert.equal(limitLineage.steps[3].kind, "rework");
  assert.equal(limitLineage.steps[3].status, "exhausted");
  assert.equal(limitLineage.steps[3].runId, null);
  const limitRuns = await client.get<Array<Record<string, any>>>("/api/runs");
  assert.equal(
    limitRuns.filter(
      (run) =>
        run.task === "rework" && run.projectId === "fixture-review-limit",
    ).length,
    1,
  );
  const limitLineageCli = cli("run", "lineage", limitRoot.run.id);
  assert(limitLineageCli.includes("esgotado"));
  assert(limitLineageCli.includes("exhausted"));

  // Ticket #46: per-project retention policy expires eligible persisted
  // artifacts, old run results, recovery copies and recovery areas only after
  // ownership/consumer/persistence proofs, protecting accepted, in-review and
  // in-integration deliveries. Cycles are idempotent and visible in API/CLI.
  const retentionRuntimeRoot = join(root, "runtime-retention");
  const retentionRunnerId = "retention-runner";
  const retentionRunner = startWith("runner", {
    FACTORY_RUNNER_ID: retentionRunnerId,
    FACTORY_RUNNER_NAME: "Retention Runner",
    FACTORY_RUNNER_PROFILE: "retention-profile",
    FACTORY_RUNNER_HOST: "retention-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "retro",
    FACTORY_WORKSPACE_ROOT: retentionRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 40),
    FACTORY_RETENTION_INTERVAL_MS: "200",
  });
  extraRunners.push(retentionRunner);
  await verifyRetention({
    url,
    root,
    recoveryRuntimeRoot: retentionRuntimeRoot,
    retentionRunnerId,
    acceptedRunId: reworkRunId,
    fixtureHead: fixtureHeadBefore,
    client,
    detail,
    cli,
    postStatus,
    psql,
    sqlLiteral,
    seedAssignedWithCapacity,
    uploadRunArtifact,
    seedImplementSuccess,
    waitForRunner: async (runnerId) => {
      await wait(async () => {
        const entries = await client.get<RunnerRow[]>("/api/runners");
        const entry = entries.find((runner) => runner.id === runnerId);
        return (
          entry?.health?.status === "healthy" &&
          entry.reconciliationRequired === false
        );
      });
    },
  });

  await verifyDecisionsCenter({
    fixtureRepo,
    acceptedRunId: reworkRunId,
  });

  await verifyStaleAcceptance({
    url,
    root,
    reviewRepo,
    reviewRemote,
    reviewBase,
    reworkRunId,
    detail,
    cli,
    postStatus,
  });

  await verifyVisualEvidencePilot({
    url,
    pilotLockPort,
    reviewBase,
    reviewCommit,
    reviewRepo,
    reviewRemote,
    githubBaseUrl,
    models,
    opencodeLogPath: opencodeLog,
    rootDir: root,
    createdDatabases,
    defaultRunDatabaseName,
    startWith,
    extraRunners,
    client,
    postStatus,
    detail,
    wait,
    waitUntil,
    cli: (...args) => cli(...args),
    psql,
    sqlLiteral,
    seedAssignedWithCapacity,
  });

  await verifyApprovedReferencePilot({
    url,
    rootDir: root,
    client,
    cli: (...args) => cli(...args),
    cliRun: (args) => cli(args),
    psql,
    sqlLiteral,
  });

  await verifyVisualReviewPilot({
    url,
    pilotLockPort,
    reviewBase,
    reviewCommit,
    reviewRepo,
    reviewRemote,
    githubBaseUrl,
    models,
    opencodeLogPath: opencodeLog,
    rootDir: root,
    createdDatabases,
    defaultRunDatabaseName,
    startWith,
    extraRunners,
    client,
    postStatus,
    detail,
    wait,
    waitUntil,
    cli: (...args) => cli(...args),
    psql,
    sqlLiteral,
    seedAssignedWithCapacity,
  });
  await verifyDevAdvanceConflictValidation({
    url,
    root,
    reviewRepo,
    reviewRemote,
    reviewBase,
    reworkRunId,
    nextReviewRunId: nextReview.reviewRunId,
    reworkCommit,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
  });
}
