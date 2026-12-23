import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

type Cli = (...args: any[]) => any;

interface PilotClient {
  get<T>(pathname: string): Promise<T>;
  post<T>(pathname: string, body?: unknown): Promise<T>;
}

interface PilotDetail {
  events: Array<{ type: string; data: Record<string, any> }>;
}

interface PostResult {
  status: number;
  body: Record<string, any>;
}

export async function verifySelfMaintenancePolicy(input: {
  url: string;
  client: PilotClient;
  detail: (id: string) => Promise<PilotDetail>;
  cli: Cli;
  postStatus: (pathname: string, body: unknown) => Promise<PostResult>;
  waitUntil: (
    check: () => Promise<boolean>,
    label: string,
    timeoutMs?: number,
  ) => Promise<void>;
  seedImplementSuccess: (
    projectId: string,
    ticket: string,
  ) => Promise<{
    run: { id: string };
    review?: { reviewRunId?: string };
  }>;
  root: string;
  reviewRepo: string;
  reviewRemote: string;
  reviewPolicy: Record<string, unknown>;
  reviewBase: string;
  reviewCommit: string;
  secret: string;
  psql: (statement: string) => void;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
}): Promise<void> {
  const {
    url,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
    seedImplementSuccess,
    root,
    reviewRepo,
    reviewPolicy,
    reviewBase,
    reviewCommit,
    secret,
    psql,
    psqlValue,
    sqlLiteral,
  } = input;

  // Ticket #53: changes to IntraCode itself are identified by the consumer
  // project and self-maintenance policy, independently of the Task, and require
  // explicit human approval before integration while independent review stays
  // mandatory. The pending decision and approval state are shared by the
  // decisions center, API and CLI, with sanitized audit records.
  const selfMaintenanceProject = "fixture-self-maintenance";
  // Integration advances the project's base branch; isolate this remote so it
  // cannot invalidate the review-cycle proofs of the shared fixture projects.
  const selfMaintenanceRemote = join(root, "remote-self-maintenance.git");
  execFileSync("git", ["init", "--bare", "-q", selfMaintenanceRemote]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "push",
    "-q",
    selfMaintenanceRemote,
    `${reviewBase}:refs/heads/dev`,
    `${reviewBase}:refs/heads/main`,
  ]);
  await client.post("/api/projects", {
    id: selfMaintenanceProject,
    name: "fixture-self-maintenance",
    repoPath: reviewRepo,
    gitRemote: selfMaintenanceRemote,
    baseBranch: "dev",
    policy: {
      ...reviewPolicy,
      autonomy: 4,
      maxAttemptCostUsd: 0.01,
      selfMaintenance: { enabled: true },
    },
  });
  // Without its own budget no Run of IntraCode's project starts.
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: selfMaintenanceProject,
    limitUsd: 100,
  });
  const selfSource = await seedImplementSuccess(
    selfMaintenanceProject,
    "SELF-REVIEW-APPROVE-1",
  );
  const selfRunId = selfSource.run.id;
  let selfReviewRecord: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${selfRunId}/review`);
    if (response.status !== 200) return false;
    selfReviewRecord = (await response.json()) as Record<string, any>;
    return (
      selfReviewRecord.status === "approved" &&
      selfReviewRecord.verdict === "approved"
    );
  }, "self-maintenance independent review approval");
  let selfValidationRecord: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${selfRunId}/validation`);
    if (response.status !== 200) return false;
    selfValidationRecord = (await response.json()) as Record<string, any>;
    return (
      selfValidationRecord.status === "valid" &&
      selfValidationRecord.verdict === "valid"
    );
  }, "self-maintenance integration validation");
  assert(selfReviewRecord);
  assert(selfValidationRecord);
  const selfDecisionId = `self-maintenance:${selfRunId}:${reviewCommit}`;
  const selfState = await client.get<Record<string, any>>(
    `/api/runs/${selfRunId}/self-maintenance`,
  );
  assert.equal(selfState.required, true);
  assert.equal(selfState.status, "pending");
  assert.equal(selfState.decisionId, selfDecisionId);
  assert.equal(selfState.origin.projectId, selfMaintenanceProject);
  assert.equal(selfState.origin.task, "implement");
  assert.equal(selfState.origin.evaluatedCommit, reviewCommit);
  assert.equal(selfState.origin.matchedBy, "policy-enabled");
  assert.equal(selfState.independentReview.ok, true);
  assert.equal(selfState.independentReview.status, "approved");
  assert.equal(selfState.humanApproval.status, "pending");
  assert.deepEqual(selfState.actions, [
    "approve-self-maintenance",
    "reject-self-maintenance",
  ]);

  const selfRefusedResponse = await postStatus(
    `/api/runs/${selfRunId}/integration`,
    {
      actor: { id: "alice", surface: "api" },
      reason: `authorized IntraCode integration ${secret}`,
      confirmation: { confirmed: true, by: "alice" },
    },
  );
  assert.equal(selfRefusedResponse.status, 409);
  const selfRefused = selfRefusedResponse.body;
  assert.equal(selfRefused.allowed, false);
  assert(selfRefused.reasons.includes("human-approval-required"));
  assert.equal(selfRefused.requiredAction, "human-approval");
  assert.equal(selfRefused.selfMaintenance.status, "pending");
  assert.equal(selfRefused.selfMaintenance.decisionId, selfDecisionId);
  const selfRefusedEvent = (await detail(selfRunId)).events.find(
    (event) => event.type === "integration.refused",
  );
  assert(selfRefusedEvent);
  assert.equal(
    (selfRefusedEvent.data.selfMaintenance as Record<string, any>).origin
      .projectId,
    selfMaintenanceProject,
  );
  assert(!JSON.stringify(selfRefusedEvent.data).includes(secret));

  const selfPendingCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${selfMaintenanceProject}`,
  );
  assert(
    selfPendingCenter.selfMaintenance.some(
      (entry: Record<string, any>) =>
        entry.runId === selfRunId &&
        entry.status === "pending" &&
        entry.decisionId === selfDecisionId &&
        entry.independentReview?.ok === true,
    ),
  );
  assert(
    selfPendingCenter.pendingDecisions.some(
      (entry: Record<string, any>) =>
        entry.kind === "self-maintenance-approval" &&
        entry.runId === selfRunId &&
        entry.actions.includes("approve-self-maintenance"),
    ),
  );
  const selfPendingCliText = cli(
    "decisions",
    "--project",
    selfMaintenanceProject,
  );
  assert(selfPendingCliText.includes("Automanutenção (1):"));
  assert(selfPendingCliText.includes("SELF-REVIEW-APPROVE-1"));
  assert(selfPendingCliText.includes("aprovação humana pending"));
  assert(selfPendingCliText.includes("revisão independente aprovada"));
  const selfPendingCliJson = JSON.parse(
    cli("decisions", "--project", selfMaintenanceProject, "--json"),
  ) as Record<string, any>;
  assert.equal(selfPendingCliJson.selfMaintenance.length, 1);
  assert.equal(
    selfPendingCliJson.selfMaintenance[0].decisionId,
    selfDecisionId,
  );
  const selfPendingShow = cli("run", "self-maintenance", selfRunId);
  assert(selfPendingShow.includes("status pending"));
  assert(selfPendingShow.includes("aprovação humana pending"));

  const selfApproval = JSON.parse(
    cli(
      "run",
      "self-maintenance-approve",
      selfRunId,
      "--author",
      "alice",
      "--reason",
      `approved IntraCode change ${secret}`,
      "--commit",
      reviewCommit,
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(selfApproval.status, "accepted");
  assert.equal(selfApproval.choice, "approved");
  assert.equal(selfApproval.decisionId, selfDecisionId);
  assert.equal(selfApproval.operation.kind, "approve-decision");
  assert.equal(selfApproval.operation.decision, "accepted");
  assert.deepEqual(selfApproval.operation.actor, {
    id: "alice",
    surface: "cli",
  });
  assert.equal(selfApproval.operation.input.decisionId, selfDecisionId);
  assert(selfApproval.operation.input.reason.includes("[redacted]"));
  assert.equal(
    selfApproval.operation.result.origin.projectId,
    selfMaintenanceProject,
  );
  assert.equal(selfApproval.operation.result.origin.task, "implement");
  assert.equal(selfApproval.operation.result.choice, "approved");
  assert.equal(selfApproval.operation.result.approved, true);
  assert(!JSON.stringify(selfApproval).includes(secret));
  assert.deepEqual(
    selfApproval.operation.alternatives.map(
      (entry: Record<string, any>) => entry.option,
    ),
    ["accepted", "blocked", "requires-confirmation"],
  );
  assert(
    selfApproval.operation.policies.some(
      (entry: Record<string, any>) =>
        entry.name === "autonomy" && entry.ok === true,
    ),
  );
  assert.equal(
    psqlValue(
      `SELECT position('pilot-github-token' in row_to_json(o)::text) FROM operations o WHERE id = ${sqlLiteral(selfApproval.operation.id)}`,
    ),
    "0",
  );
  assert.equal(
    psqlValue(
      `SELECT result->>'choice' FROM operations WHERE id = ${sqlLiteral(selfApproval.operation.id)}`,
    ),
    "approved",
  );
  const selfApprovalEvent = (await detail(selfRunId)).events.find(
    (event) => event.type === "self-maintenance.decision",
  );
  assert(selfApprovalEvent);
  assert.equal(
    (selfApprovalEvent.data.humanDecision as Record<string, any>).choice,
    "approved",
  );
  assert.equal(
    (selfApprovalEvent.data.humanDecision as Record<string, any>).actorId,
    "alice",
  );
  assert.equal(
    (selfApprovalEvent.data.result as Record<string, any>).approved,
    true,
  );
  assert(!JSON.stringify(selfApprovalEvent.data).includes(secret));

  const selfApprovedCenter = await client.get<Record<string, any>>(
    `/api/decisions-center?projectId=${selfMaintenanceProject}`,
  );
  const selfApprovedEntry = selfApprovedCenter.selfMaintenance.find(
    (entry: Record<string, any>) => entry.runId === selfRunId,
  );
  assert(selfApprovedEntry);
  assert.equal(selfApprovedEntry.status, "approved");
  assert.equal(selfApprovedEntry.humanApproval.status, "approved");
  assert.equal(selfApprovedEntry.humanApproval.actorId, "alice");
  assert(
    selfApprovedCenter.approvals.some(
      (approval: Record<string, any>) =>
        approval.operationId === selfApproval.operation.id &&
        approval.kind === "approve-decision" &&
        approval.status === "approved",
    ),
  );
  const selfApprovedCliText = cli(
    "decisions",
    "--project",
    selfMaintenanceProject,
  );
  assert(selfApprovedCliText.includes("aprovação humana approved"));
  assert(selfApprovedCliText.includes("ator alice"));
  const selfApprovedShow = cli("run", "show", selfRunId);
  assert(selfApprovedShow.includes("Automanutenção:"));
  assert(selfApprovedShow.includes("status approved"));

  const selfAllowedResponse = await postStatus(
    `/api/runs/${selfRunId}/integration`,
    {
      actor: { id: "alice", surface: "api" },
      reason: `authorized IntraCode integration ${secret}`,
      confirmation: { confirmed: true, by: "alice" },
    },
  );
  assert.equal(selfAllowedResponse.status, 200);
  const selfAllowed = selfAllowedResponse.body;
  assert.equal(selfAllowed.allowed, true);
  assert.equal(selfAllowed.selfMaintenance.status, "approved");
  assert.equal(selfAllowed.selfMaintenance.humanApproval.actorId, "alice");
  const selfGrantedEvent = (await detail(selfRunId)).events.find(
    (event) =>
      event.type === "integration.granted" && event.data.selfMaintenance,
  );
  assert(selfGrantedEvent);
  assert.equal(
    (selfGrantedEvent.data.selfMaintenance as Record<string, any>).status,
    "approved",
  );
  assert(!JSON.stringify(selfGrantedEvent.data).includes(secret));

  // Human approval never replaces independent review: a second IntraCode change
  // without an approved review is still refused even after explicit approval.
  const selfNoReviewProject = "fixture-self-maintenance-noreview";
  await client.post("/api/projects", {
    id: selfNoReviewProject,
    name: "fixture-self-maintenance-noreview",
    repoPath: reviewRepo,
    gitRemote: selfMaintenanceRemote,
    baseBranch: "dev",
    policy: {
      ...reviewPolicy,
      autonomy: 4,
      allowedRunnerProfiles: ["validation-profile"],
      maxAttemptCostUsd: 0.01,
      selfMaintenance: { enabled: true },
    },
  });
  // Without its own budget no Run of IntraCode's project starts.
  await client.post("/api/budgets", {
    scope: "project",
    scopeId: selfNoReviewProject,
    limitUsd: 100,
  });
  const selfNoReviewSource = await seedImplementSuccess(
    selfNoReviewProject,
    "SELF-NO-REVIEW",
  );
  const selfNoReviewRunId = selfNoReviewSource.run.id;
  const selfNoReviewRunIdForReview =
    selfNoReviewSource.review?.reviewRunId;
  assert(selfNoReviewRunIdForReview);
  // Cancel the queued review run so it cannot hold the global claim queue: this
  // scenario observes the integration gate with explicit approval but without
  // an approved independent review.
  psql(
    `UPDATE runs SET status='cancelled', assigned_runner='refusal-writer', finished_at=now() WHERE id=${sqlLiteral(selfNoReviewRunIdForReview)}`,
  );
  const selfNoReviewApproval = await postStatus(
    `/api/runs/${selfNoReviewRunId}/self-maintenance/approval`,
    {
      decision: "approve",
      actor: { id: "bob", surface: "api" },
      reason: "human approved without independent review",
    },
  );
  assert.equal(selfNoReviewApproval.status, 201);
  assert.equal(
    selfNoReviewApproval.body.selfMaintenance.humanApproval.status,
    "approved",
  );
  const selfNoReviewRefused = await postStatus(
    `/api/runs/${selfNoReviewRunId}/integration`,
    {
      actor: { id: "alice", surface: "api" },
      reason: `authorized IntraCode integration ${secret}`,
      confirmation: { confirmed: true, by: "alice" },
    },
  );
  assert.equal(selfNoReviewRefused.status, 409);
  const selfNoReviewBody = selfNoReviewRefused.body;
  assert(selfNoReviewBody.reasons.includes("independent-review-required"));
  assert(!selfNoReviewBody.reasons.includes("human-approval-required"));
  assert.equal(
    selfNoReviewBody.selfMaintenance.humanApproval.status,
    "approved",
  );
  assert.equal(selfNoReviewBody.selfMaintenance.independentReview.ok, false);
}
