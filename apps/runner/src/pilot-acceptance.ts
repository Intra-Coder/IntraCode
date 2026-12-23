import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { createReviewArtifact } from "@software-factory/core";
import { parseReviewComment } from "@software-factory/github";

const sha256Pilot = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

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
}

export async function verifyReviewPublicationAndAcceptance(input: {
  url: string;
  reworkRunId: string;
  cycleRootRunId: string;
  reviewRunId: string;
  reworkCommit: string;
  reviewBase: string;
  nextReview: Record<string, any>;
  seededPull: { number: number };
  githubComments: Array<{ id: string; issueNumber: number; body: string }>;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  client: PilotClient;
}): Promise<void> {
  const {
    reworkRunId,
    cycleRootRunId,
    reviewRunId,
    reworkCommit,
    reviewBase,
    nextReview,
    seededPull,
    githubComments,
    detail,
    cli,
    client,
  } = input;
  let publishedReviewComment:
    | { id: string; issueNumber: number; body: string }
    | undefined;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    publishedReviewComment = githubComments.find(
      (comment) =>
        parseReviewComment(comment.body)?.reviewRunId === reviewRunId,
    );
    if (publishedReviewComment) break;
    await Bun.sleep(100);
  }
  assert(publishedReviewComment, "review verdict comment was not published");
  assert.equal(publishedReviewComment.issueNumber, seededPull.number);
  assert.deepEqual(parseReviewComment(publishedReviewComment.body), {
    reviewRunId,
    sourceRunId: reworkRunId,
    evaluatedCommit: reworkCommit,
  });
  assert(publishedReviewComment.body.includes(reworkCommit));
  assert(publishedReviewComment.body.includes("approved"));
  assert(publishedReviewComment.body.includes("review-runner"));
  assert(publishedReviewComment.body.includes("Rework: tentativa 1/2"));
  assert(!publishedReviewComment.body.includes("pilot-github-token"));
  assert(
    !publishedReviewComment.body.includes("alteração de base para revisão"),
  );
  const reviewWithPublication = await client.get<Record<string, any>>(
    `/api/runs/${reworkRunId}/review`,
  );
  assert.equal(reviewWithPublication.publication.status, "published");
  assert.equal(
    reviewWithPublication.publication.commentId,
    publishedReviewComment.id,
  );
  assert.equal(reviewWithPublication.publication.commitSha, reworkCommit);
  assert.equal(
    reviewWithPublication.publication.targetNumber,
    seededPull.number,
  );
  assert.equal(
    reviewWithPublication.publication.targetType,
    "pull-request",
  );
  const reviewRunDetail = await detail(reviewRunId);
  const reviewRecordedEvent = reviewRunDetail.events.find(
    (event) => event.type === "review.recorded",
  );
  assert(reviewRecordedEvent);
  assert.equal(
    (reviewRecordedEvent.data.producer as Record<string, unknown>)?.runId,
    cycleRootRunId,
  );
  assert.equal(
    (reviewRecordedEvent.data.reworkAuthor as Record<string, unknown>)?.runId,
    reworkRunId,
  );
  assert.equal(
    (reviewRecordedEvent.data.reviewer as Record<string, unknown>)?.runId,
    reviewRunId,
  );
  assert.equal(reviewRecordedEvent.data.evaluatedCommit, reworkCommit);
  assert(!JSON.stringify(reviewRecordedEvent.data).includes("pilot-github-token"));
  const reworkDetailWithComment = await detail(reworkRunId);
  assert(
    reworkDetailWithComment.events.some(
      (event) =>
        event.type === "review.comment_published" &&
        event.data.commentId === publishedReviewComment!.id &&
        event.data.commitSha === reworkCommit,
    ),
  );
  const reworkCompletedEvent = reworkDetailWithComment.events.find(
    (event) => event.type === "rework.completed",
  );
  assert(reworkCompletedEvent);
  assert.equal(
    (reworkCompletedEvent.data.reworkAuthor as Record<string, unknown>)?.runId,
    reworkRunId,
  );
  assert.equal(
    (reworkCompletedEvent.data.reworkAuthor as Record<string, unknown>)?.role,
    "corrector",
  );
  assert.equal(reworkCompletedEvent.data.commitSha, reworkCommit);
  assert(
    Array.isArray(reworkCompletedEvent.data.evidence) &&
      (reworkCompletedEvent.data.evidence as unknown[]).length >= 1,
  );
  assert(
    !JSON.stringify(reworkCompletedEvent.data).includes("pilot-github-token"),
  );
  const acceptanceEnvelope = await client.get<Record<string, any>>(
    `/api/runs/${reworkRunId}/proofs`,
  );
  assert.equal(acceptanceEnvelope.acceptance.allowed, true);
  assert.equal(acceptanceEnvelope.acceptance.state, "delivery-accepted");
  assert.equal(
    acceptanceEnvelope.acceptance.stateLabel,
    "Entrega aceita",
  );
  assert.equal(acceptanceEnvelope.acceptance.states?.length, 5);
  assert(
    acceptanceEnvelope.acceptance.states?.some(
      (state: Record<string, any>) =>
        state.state === "delivery-integrated" &&
        state.implemented === true &&
        state.achieved === false &&
        state.reason === "integration-missing",
    ),
  );
  assert(
    acceptanceEnvelope.acceptance.states?.some(
      (state: Record<string, any>) =>
        state.state === "delivery-published" &&
        state.implemented === true &&
        state.achieved === false &&
        state.reason === "publication-missing",
    ),
  );
  const acceptedDelivery = await client.post<Record<string, any>>(
    `/api/runs/${reworkRunId}/acceptance`,
    {},
  );
  assert.equal(acceptedDelivery.accepted, true);
  assert.equal(acceptedDelivery.state, "delivery-accepted");
  assert.equal(acceptedDelivery.stateLabel, "Entrega aceita");
  assert.equal(acceptedDelivery.audit.commit, reworkCommit);
  assert.equal(acceptedDelivery.audit.producer.runId, cycleRootRunId);
  assert.equal(acceptedDelivery.audit.producer.role, "producer");
  assert.equal(acceptedDelivery.audit.reworkAuthor.runId, reworkRunId);
  assert.equal(acceptedDelivery.audit.reworkAuthor.role, "corrector");
  assert.equal(acceptedDelivery.audit.reviewer.runId, reviewRunId);
  assert.equal(acceptedDelivery.audit.reviewer.role, "reviewer");
  assert(
    acceptedDelivery.audit.evidence.some(
      (entry: { kind: string; checksum: string }) =>
        entry.kind === "review" &&
        entry.checksum === nextReview.artifactChecksum,
    ),
  );
  const acceptedDetail = await detail(reworkRunId);
  assert.equal(acceptedDetail.acceptance?.state, "delivery-accepted");
  assert.equal(acceptedDetail.acceptance?.audit?.commit, reworkCommit);
  const acceptedEvent = acceptedDetail.events.find(
    (event) => event.type === "acceptance.granted",
  );
  assert.equal(acceptedEvent?.data.state, "delivery-accepted");
  assert.equal(acceptedEvent?.data.stateLabel, "Entrega aceita");
  assert.equal(
    (acceptedEvent?.data.producer as Record<string, unknown>)?.runId,
    cycleRootRunId,
  );
  assert.equal(
    (acceptedEvent?.data.reworkAuthor as Record<string, unknown>)?.runId,
    reworkRunId,
  );
  assert.equal(
    (acceptedEvent?.data.reviewer as Record<string, unknown>)?.runId,
    reviewRunId,
  );
  assert.equal(acceptedEvent?.data.commit, reworkCommit);
  assert(Array.isArray(acceptedEvent?.data.evidence));
  const acceptedEventText = JSON.stringify(acceptedEvent?.data);
  assert(!acceptedEventText.includes("pilot-github-token"));
  assert(!acceptedEventText.includes("alteração de base para revisão"));
  const acceptedShowCli = cli("run", "show", reworkRunId);
  assert(acceptedShowCli.includes("Estado de aceite: Entrega aceita"));
  assert(acceptedShowCli.includes("Aceite: permitido"));
  const acceptedProofsCli = cli("run", "proofs", reworkRunId);
  assert(acceptedProofsCli.includes("Estado de aceite: Entrega aceita"));
  const acceptedAcceptCli = cli(["run", "accept", reworkRunId]);
  assert(acceptedAcceptCli.status === 0);
  assert(acceptedAcceptCli.stdout.includes("Aceite concedido"));
  assert(acceptedAcceptCli.stdout.includes("Entrega aceita"));
  const acceptedRunsCli = cli("runs");
  assert(acceptedRunsCli.includes("aceite:Entrega aceita"));
  const acceptedStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const acceptedStatusRun = acceptedStatus.recentRuns.find(
    (entry) => entry.id === reworkRunId,
  );
  assert.equal(acceptedStatusRun?.acceptance?.state, "delivery-accepted");
  assert(
    (acceptedStatusRun?.acceptanceEvents ?? []).some(
      (event: { type: string }) => event.type === "acceptance.granted",
    ),
  );
  assert(reviewBase.length === 40);
}

export async function verifyReviewPolicyAndIdentityRefusals(input: {
  client: PilotClient;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{ run: any; review: any }>;
  seedReviewAttempt: (
    source: any,
    buildArtifact: (context: {
      record: any;
      reportContent: string;
      summaryContent: string;
    }) => Record<string, any>,
  ) => Promise<{
    reviewRun: string;
    statusResponse: { status: number; body: any };
    record: any;
  }>;
  reviewDiff: string;
  reviewChecks: unknown[];
  independentReviewer: Record<string, any>;
  reviewEvidence: (
    record: Record<string, any>,
    reportContent: string,
    summaryContent: string,
  ) => unknown[];
}): Promise<void> {
  const {
    client,
    seedImplementSuccess,
    seedReviewAttempt,
    reviewDiff,
    reviewChecks,
    independentReviewer,
    reviewEvidence,
  } = input;

  // A single arbitrary passing check does not satisfy the policy-mandated
  // deterministic verification command.
  const trivialChecksSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REFUSE-TRIVIAL-CHECK",
  );
  const trivialChecksAttempt = await seedReviewAttempt(
    trivialChecksSource,
    ({ record, reportContent, summaryContent }) =>
      createReviewArtifact({
        sourceRunId: record.sourceRunId,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        diff: reviewDiff,
        checks: [
          {
            name: "trivial",
            command: "true",
            source: "runner",
            status: "passed",
            exitCode: 0,
            timedOut: false,
            outputChecksum: sha256Pilot("ok\n"),
            durationMs: 1,
          },
        ],
        evidence: reviewEvidence(
          record,
          reportContent,
          summaryContent,
        ) as never,
        reviewer: {
          ...independentReviewer,
          runId: record.reviewRunId,
        } as any,
        verdict: "approved",
        findings: [],
      }),
  );
  assert.equal(trivialChecksAttempt.statusResponse.status, 200);
  assert.equal(trivialChecksAttempt.statusResponse.body.status, "failed");
  assert(
    (
      trivialChecksAttempt.statusResponse.body.result
        ?.reviewRejection as string[]
    ).includes("checks-missing"),
  );
  const trivialChecksReview = await client.get<Record<string, any>>(
    `/api/runs/${trivialChecksAttempt.reviewRun}/review`,
  );
  assert.equal(trivialChecksReview.status, "invalid");
  assert(trivialChecksReview.rejectionReasons.includes("checks-missing"));

  // Reviewer identity fields beyond runId are cross-checked against the
  // persisted review Run identity; a spoofed runner cannot evade the check.
  const spoofSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REFUSE-SPOOFED-IDENTITY",
  );
  const spoofAttempt = await seedReviewAttempt(
    spoofSource,
    ({ record, reportContent, summaryContent }) =>
      createReviewArtifact({
        sourceRunId: record.sourceRunId,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        diff: reviewDiff,
        checks: reviewChecks as never,
        evidence: reviewEvidence(
          record,
          reportContent,
          summaryContent,
        ) as never,
        reviewer: {
          ...independentReviewer,
          runId: record.reviewRunId,
          runnerId: "spoofed-runner",
        } as any,
        verdict: "approved",
        findings: [],
      }),
  );
  assert.equal(spoofAttempt.statusResponse.status, 200);
  assert.equal(spoofAttempt.statusResponse.body.status, "failed");
  assert(
    (
      spoofAttempt.statusResponse.body.result?.reviewRejection as string[]
    ).includes("reviewer-identity-mismatch"),
  );
  const spoofReview = await client.get<Record<string, any>>(
    `/api/runs/${spoofAttempt.reviewRun}/review`,
  );
  assert.equal(spoofReview.status, "invalid");
  assert(spoofReview.rejectionReasons.includes("reviewer-identity-mismatch"));
}

export async function verifyBlockedReworkBookkeeping(input: {
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{ run: any; review: any }>;
  seedReviewAttempt: (
    source: any,
    buildArtifact: (context: {
      record: any;
      reportContent: string;
      summaryContent: string;
    }) => Record<string, any>,
  ) => Promise<{
    reviewRun: string;
    statusResponse: { status: number; body: any };
    record: any;
  }>;
  reviewDiff: string;
  reviewChecks: unknown[];
  reviewEvidence: (
    record: Record<string, any>,
    reportContent: string,
    summaryContent: string,
  ) => unknown[];
  assignWithoutRunner: (runId: string) => void;
}): Promise<void> {
  const source = await input.seedImplementSuccess(
    "fixture-review-refusal",
    "REWORK-BLOCKED-PREEXEC",
  );
  const attempt = await input.seedReviewAttempt(
    source,
    ({ record, reportContent, summaryContent }) =>
      createReviewArtifact({
        sourceRunId: record.sourceRunId,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        diff: input.reviewDiff,
        checks: input.reviewChecks as never,
        evidence: input.reviewEvidence(
          record,
          reportContent,
          summaryContent,
        ) as never,
        reviewer: {
          runId: record.reviewRunId,
          runnerId: "refusal-writer",
          role: "reviewer",
          harness: "opencode",
          agent: "unknown",
        } as any,
        verdict: "findings",
        findings: [
          {
            severity: "high",
            file: "implemented.txt",
            line: 1,
            description: "missing fix",
            evidence: "deterministic check",
          },
        ],
      }),
  );
  assert.equal(attempt.statusResponse.status, 200);
  assert.equal(attempt.statusResponse.body.status, "succeeded");
  const rework = await input.client.get<Record<string, any>>(
    `/api/runs/${source.run.id}/rework`,
  );
  assert.equal(typeof rework.reworkRunId, "string");
  const reworkRunId = rework.reworkRunId as string;
  input.assignWithoutRunner(reworkRunId);
  await input.client.get("/api/reconciliation");
  const blockedRework = await input.client.get<Record<string, any>>(
    `/api/runs/${reworkRunId}/rework`,
  );
  assert.equal(blockedRework.status, "blocked");
  const blockedDetail = await input.detail(reworkRunId);
  assert.equal(blockedDetail.run.status, "blocked");
  assert(
    blockedDetail.events.some((event) => event.type === "rework.blocked"),
  );
  assert(
    blockedDetail.events.some((event) => event.type === "run.blocked"),
  );
}

export async function verifyBlockedReviewReplacement(input: {
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{ run: any; review: any }>;
  assignWithoutRunner: (runId: string) => void;
  cancelReplacedReview: (runId: string) => Promise<void>;
}): Promise<void> {
  const source = await input.seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-BLOCKED-PREEXEC",
  );
  const reviewRunId = source.review.reviewRunId as string;
  input.assignWithoutRunner(reviewRunId);
  await input.client.get("/api/reconciliation");
  const blockedReview = await input.client.get<Record<string, any>>(
    `/api/runs/${reviewRunId}/review`,
  );
  assert.equal(blockedReview.status, "environment-failure");
  const blockedDetail = await input.detail(reviewRunId);
  assert.equal(blockedDetail.run.status, "blocked");
  assert(
    blockedDetail.events.some(
      (event) => event.type === "review.environment_failed",
    ),
  );
  const replaced = await input.client.get<Record<string, any>>(
    `/api/runs/${source.run.id}/review`,
  );
  assert.notEqual(replaced.reviewRunId, reviewRunId);
  assert.equal(replaced.status, "scheduled");
  assert.equal(replaced.sourceRunId, source.run.id);
  const replacedDetail = await input.detail(replaced.reviewRunId);
  assert.equal(replacedDetail.run.status, "queued");
  assert.equal(replacedDetail.run.task, "automated-review");
  await input.cancelReplacedReview(replaced.reviewRunId);
}

export async function verifyRequeuedReviewBinding(input: {
  client: PilotClient;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{ run: any; review: any }>;
  seedAssignedWithCapacity: (runId: string, runnerId: string) => void;
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: Record<string, any> }>;
  cancelRun: (runId: string) => Promise<void>;
}): Promise<void> {
  const source = await input.seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REQUEUE-BLOCK",
  );
  const blockedReviewRunId = source.review.reviewRunId as string;
  const runnerId = "requeue-review-runner";
  input.seedAssignedWithCapacity(blockedReviewRunId, runnerId);
  const running = await input.postStatus(
    `/api/runs/${blockedReviewRunId}/status`,
    {
      runnerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: source.review.evaluatedCommit,
        baseRef: source.review.baseRef,
        commitSha: source.review.evaluatedCommit,
      },
    },
  );
  assert.equal(running.status, 200);
  const blocked = await input.postStatus(
    `/api/runs/${blockedReviewRunId}/status`,
    {
      runnerId,
      fencingToken: 1,
      status: "blocked",
      error: "blocked for requeue test",
      result: { reason: "authorization" },
    },
  );
  assert.equal(blocked.status, 200);
  const requeued = await input.client.post<Record<string, any>>(
    `/api/runs/${blockedReviewRunId}/requeue`,
    {},
  );
  assert.equal(requeued.task, "automated-review");
  const review = await input.client.get<Record<string, any>>(
    `/api/runs/${requeued.id}/review`,
  );
  assert.equal(review.reviewRunId, requeued.id);
  assert.equal(review.sourceRunId, source.run.id);
  assert.notEqual(review.status, "approved");
  await input.cancelRun(requeued.id);
}

export async function verifyStaleAcceptance(input: {
  url: string;
  root: string;
  reviewRepo: string;
  reviewRemote: string;
  reviewBase: string;
  reworkRunId: string;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: any }>;
}): Promise<void> {
  const {
    url,
    root,
    reviewRepo,
    reviewRemote,
    reviewBase,
    reworkRunId,
    detail,
    cli,
    postStatus,
  } = input;
  const staleBaseWorktree = join(root, "review-base-advance-worktree");
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "add",
    "--detach",
    staleBaseWorktree,
    reviewBase,
  ]);
  writeFileSync(
    join(staleBaseWorktree, "REVIEW-BASE-ADVANCE.txt"),
    "base advanced after acceptance\n",
  );
  execFileSync("git", ["-C", staleBaseWorktree, "add", "-A"]);
  execFileSync("git", [
    "-C",
    staleBaseWorktree,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "commit",
    "-qm",
    "fixture: advance review base",
  ]);
  const advancedReviewBase = execFileSync(
    "git",
    ["-C", staleBaseWorktree, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  assert.notEqual(advancedReviewBase, reviewBase);
  execFileSync("git", [
    "-C",
    staleBaseWorktree,
    "push",
    "-q",
    reviewRemote,
    "HEAD:refs/heads/dev",
  ]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "remove",
    "--force",
    staleBaseWorktree,
  ]);
  const staleAfterAcceptance = await postStatus(
    `/api/runs/${reworkRunId}/acceptance`,
    {},
  );
  assert.equal(staleAfterAcceptance.status, 409);
  assert.equal(staleAfterAcceptance.body.accepted, false);
  assert.equal(staleAfterAcceptance.body.state, "delivery-persisted");
  assert(staleAfterAcceptance.body.reasons.includes("stale-proof"));
  assert.equal(staleAfterAcceptance.body.requiredAction, "rework");
  assert(
    staleAfterAcceptance.body.staleProofs.some(
      (proof: { kind: string; reasons: string[] }) =>
        proof.kind === "review" &&
        proof.reasons.includes("base-advanced"),
    ),
  );
  const staleAfterAcceptanceDetail = await detail(reworkRunId);
  const staleRefusalEvents = staleAfterAcceptanceDetail.events.filter(
    (event) => event.type === "acceptance.refused",
  );
  assert(staleRefusalEvents.length >= 1);
  const lastStaleRefusal = staleRefusalEvents[0]!;
  assert(
    (lastStaleRefusal.data.reasons as string[]).includes("stale-proof"),
  );
  assert.equal(lastStaleRefusal.data.requiredAction, "rework");
  assert.equal(lastStaleRefusal.data.state, "delivery-persisted");
  assert(
    staleAfterAcceptanceDetail.proofs?.every(
      (proof) =>
        proof.validity === "stale" &&
        proof.staleReason === "base-advanced",
    ),
  );
  const staleAfterAcceptanceCli = cli("run", "show", reworkRunId);
  assert(
    staleAfterAcceptanceCli.includes(
      "Estado de aceite: Entrega persistida",
    ),
  );
  assert(staleAfterAcceptanceCli.includes("stale-proof"));
  const staleAcceptCliAfter = cli(["run", "accept", reworkRunId]);
  assert.notEqual(staleAcceptCliAfter.status, 0);
  assert(
    staleAcceptCliAfter.stderr.includes("stale-proof") ||
      staleAcceptCliAfter.stderr.includes("rework"),
  );
  assert(url.length > 0);
}
