import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseIntegrationValidationArtifact } from "@software-factory/core";

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");

type Cli = (...args: any[]) => any;

interface PilotClient {
  get<T>(pathname: string): Promise<T>;
  post<T>(pathname: string, body?: unknown): Promise<T>;
}

interface PilotDetail {
  run: Record<string, any>;
  events: Array<{ type: string; data: Record<string, any> }>;
  artifacts: Array<Record<string, any>>;
  proofs?: Array<Record<string, any>>;
  acceptance?: Record<string, any>;
  validation?: Record<string, any> | null;
  integration?: Record<string, any>;
  integrationRecord?: Record<string, any> | null;
}

interface PilotProofView {
  id: string;
  runId: string;
  kind: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity: string;
  staleReason: string | null;
  invalidatedByCommit?: string | null;
  evidence?: Array<{ kind: string; checksum: string }>;
}

interface PilotProofReadinessView {
  allowed: boolean;
  reasons: string[];
  missingKinds?: string[];
  requiredAction: string | null;
}

interface PilotValidationView {
  id: string;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  branchOwnerRunId: string;
  projectId: string;
  status: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  trigger: string;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  verdict: string | null;
  artifactChecksum: string | null;
  bindingChecksum: string | null;
  evidence: Array<{ kind: string; checksum: string; bytes: number }>;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
}

interface PilotProofEnvelope {
  runId: string;
  projectId: string;
  base: { ref: string; commit: string; observedAt?: string } | null;
  proofs: PilotProofView[];
  validation?: PilotValidationView | null;
  acceptance: PilotProofReadinessView;
  integration: PilotProofReadinessView;
}

export async function verifyValidIntegrationValidation(input: {
  url: string;
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  eventCountFor: (runId: string, type: string) => number;
  validationRuntimeRoot: string;
  reviewSourceRunId: string;
  reviewRunId: string;
  reviewBase: string;
  reviewCommit: string;
}): Promise<void> {
  const {
    url,
    client,
    detail,
    cli,
    eventCountFor,
    validationRuntimeRoot,
    reviewSourceRunId,
    reviewRunId,
    reviewBase,
    reviewCommit,
  } = input;

  // Ticket #95: an approved candidate triggers Integration validation in an
  // isolated worktree. It records base ref, base commit and evaluated commit,
  // produces checksummed evidence and allows integration while current.
  let validatedCandidate: PilotValidationView | null = null;
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const response = await fetch(`${url}/api/runs/${reviewSourceRunId}/validation`);
    if (response.status === 200) {
      validatedCandidate = (await response.json()) as PilotValidationView;
      if (
        validatedCandidate.status === "valid" &&
        validatedCandidate.verdict === "valid"
      )
        break;
    }
    await Bun.sleep(100);
  }
  assert(
    validatedCandidate &&
      validatedCandidate.status === "valid" &&
      validatedCandidate.verdict === "valid",
    "integration validation was not valid in time",
  );
  const validationRunId = validatedCandidate.validationRunId;
  assert.notEqual(validationRunId, reviewSourceRunId);
  assert.notEqual(validationRunId, reviewRunId);
  assert.equal(validatedCandidate.sourceRunId, reviewSourceRunId);
  assert.equal(validatedCandidate.reviewRunId, reviewRunId);
  assert.equal(validatedCandidate.baseRef, "refs/remotes/origin/dev");
  assert.equal(validatedCandidate.baseCommit, reviewBase);
  assert.equal(validatedCandidate.sourceBaseCommit, reviewBase);
  assert.equal(validatedCandidate.evaluatedCommit, reviewCommit);
  assert.equal(validatedCandidate.trigger, "approved-candidate");
  assert.deepEqual(validatedCandidate.conflictFiles, []);
  assert.equal(validatedCandidate.alreadyIntegrated, false);
  assert(validatedCandidate.artifactChecksum);
  const validationDetail = await detail(validationRunId);
  assert.equal(validationDetail.run.task, "integration-validation");
  assert.equal(validationDetail.run.status, "succeeded");
  assert.equal(validationDetail.run.assignedRunner, "validation-runner");
  for (const type of [
    "validation.scheduled",
    "validation.recorded",
    "validation.valid",
  ])
    assert(
      validationDetail.events.some((event) => event.type === type),
      `missing validation event ${type}`,
    );
  const scheduledValidationEvent = validationDetail.events.find(
    (event) => event.type === "validation.scheduled",
  );
  assert.equal(scheduledValidationEvent?.data.trigger, "approved-candidate");
  assert.equal(scheduledValidationEvent?.data.baseCommit, reviewBase);
  assert.equal(scheduledValidationEvent?.data.evaluatedCommit, reviewCommit);
  assert(
    validationDetail.artifacts.some(
      (artifact) => artifact.kind === "integration-validation",
    ),
  );
  const validationArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${validationRunId}/artifacts/integration-validation`);
  assert.equal(sha256(validationArtifact.content), validationArtifact.checksum);
  const parsedValidation = parseIntegrationValidationArtifact(
    validationArtifact.content,
  );
  assert(parsedValidation.ok, "integration validation artifact is invalid");
  assert.equal(parsedValidation.validation.verdict, "valid");
  assert.equal(parsedValidation.validation.baseRef, "refs/remotes/origin/dev");
  assert.equal(parsedValidation.validation.baseCommit, reviewBase);
  assert.equal(parsedValidation.validation.evaluatedCommit, reviewCommit);
  assert.equal(parsedValidation.validation.sourceRunId, reviewSourceRunId);
  assert.equal(parsedValidation.validation.reviewRunId, reviewRunId);
  assert.deepEqual(parsedValidation.validation.conflictFiles, []);
  assert(!validationArtifact.content.includes("pilot-github-token"));
  assert(!validationArtifact.content.includes("alteração de base para revisão"));
  const validationEventsText = JSON.stringify(validationDetail.events);
  assert(!validationEventsText.includes("pilot-github-token"));
  assert(!validationEventsText.includes("alteração de base para revisão"));
  assert(
    !existsSync(
      join(validationRuntimeRoot, "runs", validationRunId, "worktree"),
    ),
  );
  const validationRunProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${validationRunId}/proofs`,
  );
  const validationProof = validationRunProofs.proofs.find(
    (proof) => proof.kind === "validation",
  );
  assert(validationProof);
  assert.equal(validationProof.baseRef, "refs/remotes/origin/dev");
  assert.equal(validationProof.baseCommit, reviewBase);
  assert.equal(validationProof.evaluatedCommit, reviewCommit);
  assert.equal(validationProof.validity, "current");
  assert(
    validationProof.evidence?.some(
      (entry) => entry.kind === "integration-validation",
    ),
  );
  assert.equal(validationRunProofs.integration.allowed, true);
  const candidateProofsAfterValidation = await client.get<PilotProofEnvelope>(
    `/api/runs/${reviewSourceRunId}/proofs`,
  );
  assert.equal(
    candidateProofsAfterValidation.validation?.validationRunId,
    validationRunId,
  );
  assert.equal(candidateProofsAfterValidation.integration.allowed, true);
  assert.deepEqual(candidateProofsAfterValidation.integration.missingKinds, []);
  assert.equal(eventCountFor(reviewSourceRunId, "validation.scheduled"), 1);
  // Ticket #97: integration is a structured operation requiring explicit
  // confirmation. Without confirmation the operation stays pending and no
  // merge occurs; the authorized level 3 flow is covered separately below.
  const integrationUnconfirmedResponse = await fetch(
    `${url}/api/runs/${reviewSourceRunId}/integration`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        actor: { id: "operator-api", surface: "api" },
        reason: "integrate approved candidate",
      }),
    },
  );
  const integrationPending =
    (await integrationUnconfirmedResponse.json()) as Record<string, any>;
  assert.equal(integrationUnconfirmedResponse.status, 428);
  assert.equal(integrationPending.decision, "requires-confirmation");
  assert.equal(integrationPending.integrated, false);
  assert.equal(integrationPending.operation.kind, "authorize-integration");
  assert.equal(
    integrationPending.operation.decision,
    "requires-confirmation",
  );
  assert.equal(
    integrationPending.operation.effectiveChoice,
    "requires-confirmation",
  );
  assert.equal(integrationPending.operation.result.integrated, false);
  assert.equal(integrationPending.operation.result.prepared, true);
  assert.equal(integrationPending.validation.status, "valid");
  assert.equal(
    integrationPending.validation.validationRunId,
    validationRunId,
  );
  const integrationPendingDetail = await detail(reviewSourceRunId);
  const integrationPendingEvent = integrationPendingDetail.events.find(
    (event) => event.type === "integration.confirmation_required",
  );
  assert(integrationPendingEvent);
  assert.equal(
    integrationPendingEvent.data.operation.id,
    integrationPending.operation.id,
  );
  assert.equal(integrationPendingDetail.integrationRecord ?? null, null);
  assert(
    !JSON.stringify(integrationPendingDetail.events).includes(
      "pilot-github-token",
    ),
  );
  assert(
    !JSON.stringify(integrationPendingDetail.events).includes(
      "alteração de base para revisão",
    ),
  );
  const validationCli = cli("run", "validation", reviewSourceRunId);
  assert(validationCli.includes("Validação: valid"));
  assert(validationCli.includes(reviewBase.slice(0, 12)));
  assert(validationCli.includes(reviewCommit.slice(0, 12)));
  const validationRunCli = cli("run", "validation", validationRunId);
  assert(validationRunCli.includes("Validação: valid"));
  const validationShowCli = cli("run", "show", reviewSourceRunId);
  assert(validationShowCli.includes("Validação:"));
  assert(validationShowCli.includes("valid"));
  const validationProofsCli = cli("run", "proofs", reviewSourceRunId);
  assert(validationProofsCli.includes("Validação: valid"));
  const validationCliJson = JSON.parse(
    cli("run", "validation", reviewSourceRunId, "--json"),
  ) as Record<string, any>;
  assert.equal(validationCliJson.verdict, "valid");
  const statusWithValidation = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusValidatedRun = statusWithValidation.recentRuns.find(
    (run) => run.id === reviewSourceRunId,
  );
  assert.equal(statusValidatedRun?.validation?.status, "valid");
}

export async function verifyDevAdvanceConflictValidation(input: {
  url: string;
  root: string;
  reviewRepo: string;
  reviewRemote: string;
  reviewBase: string;
  reworkRunId: string;
  nextReviewRunId: string;
  reworkCommit: string;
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
}): Promise<void> {
  const {
    url,
    root,
    reviewRepo,
    reviewRemote,
    reviewBase,
    reworkRunId,
    nextReviewRunId,
    reworkCommit,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
  } = input;

  // Ticket #95: when dev advances, the previous validation proof is
  // invalidated and a new Integration validation is scheduled against the
  // advanced base. The clean revalidation is then invalidated again when dev
  // advances with a conflicting change; the new validation detects the
  // conflict and integration requires Rework/new validation.
  let postAdvanceValidation: PilotValidationView | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${reworkRunId}/validation`);
    if (response.status !== 200) return false;
    postAdvanceValidation = (await response.json()) as PilotValidationView;
    return (
      postAdvanceValidation.status === "valid" &&
      postAdvanceValidation.verdict === "valid" &&
      postAdvanceValidation.baseCommit !== reviewBase
    );
  }, "post-advance validation valid");
  const advancedReviewBase = postAdvanceValidation!.baseCommit;
  const advancedValidationRunId = postAdvanceValidation!.validationRunId;
  assert.equal(postAdvanceValidation!.sourceRunId, reworkRunId);
  assert.equal(postAdvanceValidation!.reviewRunId, nextReviewRunId);
  assert.equal(postAdvanceValidation!.evaluatedCommit, reworkCommit);
  assert.equal(postAdvanceValidation!.sourceBaseCommit, reviewBase);
  assert.equal(postAdvanceValidation!.trigger, "base-advanced");
  assert.equal(postAdvanceValidation!.baseRef, "refs/remotes/origin/dev");
  assert.equal(postAdvanceValidation!.status, "valid");
  assert.deepEqual(postAdvanceValidation!.conflictFiles, []);
  const postAdvanceValidationDetail = await detail(advancedValidationRunId);
  assert.equal(
    postAdvanceValidationDetail.run.status,
    "succeeded",
    JSON.stringify(postAdvanceValidationDetail.run),
  );
  const advancedValidationScheduled = postAdvanceValidationDetail.events.find(
    (event) => event.type === "validation.scheduled",
  );
  assert.equal(advancedValidationScheduled?.data.trigger, "base-advanced");
  assert.equal(advancedValidationScheduled?.data.baseCommit, advancedReviewBase);

  const conflictBaseWorktree = join(root, "validation-conflict-worktree");
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "add",
    "--detach",
    conflictBaseWorktree,
    advancedReviewBase,
  ]);
  writeFileSync(
    join(conflictBaseWorktree, "fixed.txt"),
    "conflicting dev change\n",
  );
  execFileSync("git", ["-C", conflictBaseWorktree, "add", "-A"]);
  execFileSync("git", [
    "-C",
    conflictBaseWorktree,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "commit",
    "-qm",
    "fixture: conflicting dev change",
  ]);
  const conflictBaseCommit = execFileSync(
    "git",
    ["-C", conflictBaseWorktree, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  assert.notEqual(conflictBaseCommit, advancedReviewBase);
  execFileSync("git", [
    "-C",
    conflictBaseWorktree,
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
    conflictBaseWorktree,
  ]);

  // The periodic monitor may see the push before this request does. Whoever
  // observes it first, the proof below must be invalidated by this commit.
  const conflictBaseCheck = await client.post<{ base: { commit: string } }>(
    "/api/projects/fixture-review/base/check",
    {},
  );
  assert.equal(conflictBaseCheck.base.commit, conflictBaseCommit);
  const invalidatedAdvancedProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${advancedValidationRunId}/proofs`,
  );
  const invalidatedValidationProof = invalidatedAdvancedProofs.proofs.find(
    (proof) => proof.kind === "validation",
  );
  assert(invalidatedValidationProof);
  assert.equal(invalidatedValidationProof.validity, "stale");
  assert.equal(invalidatedValidationProof.staleReason, "base-advanced");
  assert.equal(invalidatedValidationProof.invalidatedByCommit, conflictBaseCommit);
  const advancedValidationDetailAfterConflict = await detail(
    advancedValidationRunId,
  );
  assert(
    advancedValidationDetailAfterConflict.events.some(
      (event) =>
        event.type === "proof.invalidated" &&
        event.data.kind === "validation" &&
        event.data.reason === "base-advanced" &&
        event.data.currentBaseCommit === conflictBaseCommit,
    ),
  );

  let conflictValidation: PilotValidationView | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${reworkRunId}/validation`);
    if (response.status !== 200) return false;
    conflictValidation = (await response.json()) as PilotValidationView;
    return (
      conflictValidation.status === "conflict" &&
      conflictValidation.baseCommit === conflictBaseCommit
    );
  }, "conflict validation recorded");
  const conflictValidationRunId = conflictValidation!.validationRunId;
  assert.notEqual(conflictValidationRunId, advancedValidationRunId);
  assert.equal(conflictValidation!.sourceRunId, reworkRunId);
  assert.equal(conflictValidation!.evaluatedCommit, reworkCommit);
  assert.equal(conflictValidation!.sourceBaseCommit, reviewBase);
  assert.equal(conflictValidation!.trigger, "base-advanced");
  assert.equal(conflictValidation!.verdict, "conflict");
  assert.deepEqual(conflictValidation!.conflictFiles, ["fixed.txt"]);
  assert.equal(conflictValidation!.composedTree, null);
  assert(conflictValidation!.artifactChecksum);
  const conflictRunDetail = await detail(conflictValidationRunId);
  assert.equal(conflictRunDetail.run.task, "integration-validation");
  assert.equal(
    conflictRunDetail.run.status,
    "succeeded",
    JSON.stringify(conflictRunDetail.run),
  );
  assert.equal(conflictRunDetail.run.assignedRunner, "validation-runner");
  const conflictScheduled = conflictRunDetail.events.find(
    (event) => event.type === "validation.scheduled",
  );
  assert.equal(conflictScheduled?.data.trigger, "base-advanced");
  assert.equal(conflictScheduled?.data.baseCommit, conflictBaseCommit);
  assert(
    conflictRunDetail.events.some(
      (event) => event.type === "validation.recorded",
    ),
  );
  const conflictEvent = conflictRunDetail.events.find(
    (event) => event.type === "validation.conflict",
  );
  assert(conflictEvent);
  assert.equal(conflictEvent.data.requiredAction, "rework");
  assert.deepEqual(conflictEvent.data.conflictFiles, ["fixed.txt"]);
  assert(!JSON.stringify(conflictRunDetail.events).includes("pilot-github-token"));
  assert(
    !JSON.stringify(conflictRunDetail.events).includes(
      "alteração de base para revisão",
    ),
  );
  const conflictArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${conflictValidationRunId}/artifacts/integration-validation`);
  assert.equal(sha256(conflictArtifact.content), conflictArtifact.checksum);
  const parsedConflict = parseIntegrationValidationArtifact(
    conflictArtifact.content,
  );
  assert(parsedConflict.ok, "conflict validation artifact is invalid");
  assert.equal(parsedConflict.validation.verdict, "conflict");
  assert.equal(parsedConflict.validation.baseRef, "refs/remotes/origin/dev");
  assert.equal(parsedConflict.validation.baseCommit, conflictBaseCommit);
  assert.equal(parsedConflict.validation.evaluatedCommit, reworkCommit);
  assert.deepEqual(parsedConflict.validation.conflictFiles, ["fixed.txt"]);
  assert(!conflictArtifact.content.includes("pilot-github-token"));
  assert(!conflictArtifact.content.includes("alteração de base para revisão"));
  const conflictRunProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${conflictValidationRunId}/proofs`,
  );
  assert(!conflictRunProofs.proofs.some((proof) => proof.kind === "validation"));
  assert.equal(conflictRunProofs.validation?.status, "conflict");
  assert(conflictRunProofs.integration.reasons.includes("validation-not-valid"));
  assert.equal(conflictRunProofs.integration.requiredAction, "rework");

  const conflictCandidateProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${reworkRunId}/proofs`,
  );
  assert.equal(
    conflictCandidateProofs.validation?.validationRunId,
    conflictValidationRunId,
  );
  assert.equal(conflictCandidateProofs.validation?.status, "conflict");
  assert.equal(conflictCandidateProofs.integration.allowed, false);
  assert(conflictCandidateProofs.integration.reasons.includes("stale-proof"));
  assert(
    conflictCandidateProofs.integration.reasons.includes("validation-not-valid"),
  );
  assert.equal(conflictCandidateProofs.integration.requiredAction, "rework");
  assert.deepEqual(conflictCandidateProofs.integration.missingKinds, []);
  const conflictIntegration = await postStatus(
    `/api/runs/${reworkRunId}/integration`,
    {
      actor: { id: "operator-conflict", surface: "api" },
      reason: "integrate conflicting candidate",
      confirmation: { confirmed: true, by: "operator-conflict" },
    },
  );
  assert.equal(conflictIntegration.status, 409);
  assert.equal(conflictIntegration.body.accepted, false);
  assert.equal(conflictIntegration.body.allowed, false);
  assert(conflictIntegration.body.reasons.includes("validation-not-valid"));
  assert.equal(conflictIntegration.body.requiredAction, "rework");
  assert.equal(conflictIntegration.body.validation.status, "conflict");
  assert.deepEqual(conflictIntegration.body.validation.conflictFiles, [
    "fixed.txt",
  ]);
  const conflictIntegrationDetail = await detail(reworkRunId);
  const conflictCenter = await client.get<Record<string, any>>(
    "/api/decisions-center",
  );
  const conflictCenterRun = conflictCenter.acceptance.runs.find(
    (entry: Record<string, any>) => entry.runId === reworkRunId,
  );
  assert.equal(conflictCenterRun?.validation?.status, "conflict");
  assert.equal(conflictCenterRun?.validation?.verdict, "conflict");
  assert.deepEqual(conflictCenterRun?.validation?.conflictFiles, ["fixed.txt"]);
  assert.equal(conflictCenterRun?.validation?.requiredAction, "rework");
  const conflictDecisionsCli = cli("decisions");
  assert(conflictDecisionsCli.includes("fixed.txt"));
  assert(conflictDecisionsCli.includes("rework"));
  const conflictRefusalEvent = conflictIntegrationDetail.events.find(
    (event) =>
      event.type === "integration.refused" &&
      (event.data.validation as Record<string, unknown> | null)?.status ===
        "conflict",
  );
  assert(conflictRefusalEvent);
  assert.equal(conflictRefusalEvent.data.requiredAction, "rework");
  assert(
    (conflictRefusalEvent.data.reasons as string[]).includes(
      "validation-not-valid",
    ),
  );
  assert(
    !JSON.stringify(conflictRefusalEvent.data).includes("pilot-github-token"),
  );
  assert(
    !JSON.stringify(conflictRefusalEvent.data).includes(
      "alteração de base para revisão",
    ),
  );
  const conflictValidationCli = cli("run", "validation", reworkRunId);
  assert(conflictValidationCli.includes("Validação: conflict"));
  assert(conflictValidationCli.includes("fixed.txt"));
  assert(conflictValidationCli.includes("ação rework"));
  assert(conflictValidationCli.includes(conflictBaseCommit.slice(0, 12)));
  assert(conflictValidationCli.includes(reworkCommit.slice(0, 12)));
  const conflictShowCli = cli("run", "show", reworkRunId);
  assert(conflictShowCli.includes("Validação:"));
  assert(conflictShowCli.includes("conflict"));
  const conflictProofsCli = cli("run", "proofs", reworkRunId);
  assert(conflictProofsCli.includes("Validação: conflict"));
  const conflictStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusConflictValidation = conflictStatus.recentRuns.find(
    (run) => run.id === conflictValidationRunId,
  );
  assert.equal(statusConflictValidation?.validation?.status, "conflict");
  assert.deepEqual(statusConflictValidation?.validation?.conflictFiles, [
    "fixed.txt",
  ]);
}
