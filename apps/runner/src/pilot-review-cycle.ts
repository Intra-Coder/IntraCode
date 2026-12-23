import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  createCodeDeliveryContract,
  createReviewArtifact,
  type ReviewArtifact,
  reviewBindingChecksum,
  type ReviewIdentity,
  summarizeCodeDelivery,
  summarizeReview,
} from "@software-factory/core";
import { defaultRunDatabaseName } from "./database";
import {
  verifyBlockedReviewReplacement,
  verifyBlockedReworkBookkeeping,
  verifyRequeuedReviewBinding,
  verifyReviewPolicyAndIdentityRefusals,
} from "./pilot-acceptance";
import type { CapacityLeasesFacts } from "./pilot-capacity-leases";
import { runCostMetricsPilot } from "./pilot-cost-metrics";
import { verifyVersionedFlowMetrics } from "./pilot-flow-metrics";
import {
  cli,
  client,
  context,
  createdDatabases,
  detail,
  env,
  eventCountFor,
  extraRunners,
  githubBaseUrl,
  models,
  pilotLockPort,
  type PilotProofEnvelope,
  postStatus,
  processes,
  psql,
  psqlValue,
  root,
  type RunDetail,
  type RunnerRow,
  runtimeIn,
  type RunView,
  sha256,
  sqlLiteral,
  startWith,
  url,
  wait,
  waitUntil,
} from "./pilot-harness";
import { verifyMissionGrouping } from "./pilot-missions";
import { verifyAuthorizedEnvironmentPublication } from "./pilot-publication";
import { verifySelfMaintenancePolicy } from "./pilot-self-maintenance";
import type { StartupFacts } from "./pilot-startup";
import { verifyTriggerRecursionProhibition } from "./pilot-trigger-lineage";
import { verifyValidIntegrationValidation } from "./pilot-validation";

export async function verifyReviewCycle(
  input: Pick<
    StartupFacts,
    "fixtureRepo" | "fixtureHeadBefore" | "fixtureStatusBefore"
  > &
    Pick<CapacityLeasesFacts, "failureHeartbeat">,
) {
  const {
    fixtureRepo,
    fixtureHeadBefore,
    fixtureStatusBefore,
    failureHeartbeat,
  } = input;
  await verifyMissionGrouping();

  // Stop background Runners before creating inspection-only Runs so the
  // classification snapshot cannot race with ambient claiming.
  for (const process of [processes.runner, ...extraRunners])
    process?.kill("SIGKILL");
  await wait(async () =>
    [processes.runner, ...extraRunners].every(
      (process) =>
        !process || process.exitCode !== null || process.signalCode !== null,
    ),
  );

  await verifyVersionedFlowMetrics();

  await runCostMetricsPilot({
    root,
    url,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    sqlLiteral,
  });

  // Deterministic multidimensional classification is recorded with the Run,
  // drives the tier selection when no explicit tier is provided, and is
  // visible in the API, events and CLI without leaking the prompt.
  const classificationSecret = "CLASSIFICATION-TOP-SECRET-PROMPT";
  const classificationRun = await client.post<RunView>("/api/runs", {
    projectId: "fixture",
    ticketRef: "TICKET-CLASSIFICATION",
    task: "explore",
    prompt: `Migração de permissão de autorização\n\nAjustar contrato concorrente e validar banco\n\n${classificationSecret}`,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(classificationRun.modelTier, "premium");
  const classification = classificationRun.classification;
  assert(classification);
  assert.equal(classification.recommendedModelTier, "premium");
  assert.equal(classification.recommendedEffort, "high");
  assert.equal(classification.recommendation.source, "deterministic");
  assert.deepEqual(Object.keys(classification.dimensions).sort(), [
    "ambiguity",
    "complexity",
    "context",
    "resources",
    "reversibility",
    "risk",
    "scope",
    "specialization",
    "tools",
    "verifiability",
  ]);
  assert.equal(classification.dimensions.risk.level, "high");
  assert.equal(classification.dimensions.complexity.level, "high");
  assert.equal(classification.dimensions.reversibility.level, "low");
  assert(
    classification.dimensions.risk.reasons.join(" ").includes("Risco alto"),
  );
  assert(
    classification.dimensions.complexity.reasons
      .join(" ")
      .includes("Complexidade alta"),
  );
  assert(!JSON.stringify(classification).includes(classificationSecret));
  const classificationDetail = await detail(classificationRun.id);
  assert.deepEqual(classificationDetail.classification, classification);
  assert.deepEqual(classificationDetail.run.classification, classification);
  assert.equal(classificationDetail.run.modelTier, "premium");
  const classificationEvents = classificationDetail.events.filter(
    (event) => event.type === "run.classified",
  );
  assert.equal(classificationEvents.length, 1);
  assert.deepEqual(
    (classificationEvents[0]!.data as Record<string, any>).classification,
    classification,
  );
  const classificationCreated = classificationDetail.events.find(
    (event) => event.type === "run.created",
  );
  assert.deepEqual(
    (classificationCreated?.data as Record<string, any>)?.classification,
    classification,
  );
  assert(
    !JSON.stringify(classificationDetail.events).includes(classificationSecret),
  );
  const classificationList = await client.get<RunView[]>("/api/runs");
  assert.deepEqual(
    classificationList.find((run) => run.id === classificationRun.id)
      ?.classification,
    classification,
  );
  const classificationCli = cli("run", "show", classificationRun.id);
  assert(
    classificationCli.includes(
      "Classificação: determinística · tier premium · esforço high",
    ),
  );
  assert(classificationCli.includes("Risco: high"));
  assert(classificationCli.includes("Complexidade: high"));
  assert(classificationCli.includes("Reversibilidade: low"));
  assert(classificationCli.includes("Recomendação:"));
  const classificationCliJson = JSON.parse(
    cli("run", "show", classificationRun.id, "--json"),
  ) as RunDetail;
  assert.deepEqual(classificationCliJson.classification, classification);
  assert.deepEqual(classificationCliJson.run.classification, classification);

  // The same deterministic recommendation selects economy/low for a simple
  // ticket, preserving the existing tier selection contract.
  const simpleClassificationRun = await client.post<RunView>("/api/runs", {
    projectId: "fixture",
    ticketRef: "TICKET-SIMPLE",
    task: "explore",
    prompt: "Corrigir texto do README\n\nAjuste simples de redação",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(simpleClassificationRun.modelTier, "economy");
  assert.equal(
    simpleClassificationRun.classification?.recommendedModelTier,
    "economy",
  );
  assert.equal(
    simpleClassificationRun.classification?.recommendedEffort,
    "low",
  );
  for (const inspectionRun of [classificationRun, simpleClassificationRun]) {
    psql(
      `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE id = ${sqlLiteral(inspectionRun.id)}`,
    );
  }

  // Ticket #42: Automated review runs as a fresh read-only Run bound to the
  // exact evaluated commit/base/diff/checks/evidence. Implement → Automated
  // review → approval is exercised end to end, plus refusals for self-approval,
  // divergent commit, missing verification and environment failures.
  const reviewRepo = join(root, "repo-review");
  execFileSync("git", ["clone", "-q", "--no-local", fixtureRepo, reviewRepo]);
  const reviewBase = execFileSync(
    "git",
    ["-C", reviewRepo, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  execFileSync("git", [
    "-C",
    reviewRepo,
    "update-ref",
    "refs/remotes/origin/dev",
    reviewBase,
  ]);
  const reviewImplWorktree = join(root, "review-impl-worktree");
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "add",
    "--detach",
    reviewImplWorktree,
    reviewBase,
  ]);
  writeFileSync(
    join(reviewImplWorktree, "implemented.txt"),
    "implemented for review\n",
  );
  execFileSync("git", ["-C", reviewImplWorktree, "add", "-A"]);
  execFileSync("git", [
    "-C",
    reviewImplWorktree,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "commit",
    "-qm",
    "fixture: implement review subject",
  ]);
  const reviewCommit = execFileSync(
    "git",
    ["-C", reviewImplWorktree, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  const reviewDiff = execFileSync(
    "git",
    [
      "-C",
      reviewImplWorktree,
      "diff",
      "--no-color",
      "--no-ext-diff",
      `${reviewBase}..${reviewCommit}`,
    ],
    { encoding: "utf8" },
  );
  execFileSync("git", [
    "-C",
    reviewRepo,
    "update-ref",
    "refs/heads/factory-review-subject",
    reviewCommit,
  ]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "remove",
    "--force",
    reviewImplWorktree,
  ]);
  const reviewRemote = join(root, "remote-review.git");
  execFileSync("git", ["init", "--bare", "-q", reviewRemote]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "push",
    "-q",
    reviewRemote,
    `${reviewBase}:refs/heads/dev`,
    `${reviewBase}:refs/heads/main`,
  ]);
  const reviewGithub = {
    repository: "acme/fixture",
    allowedLabels: [],
    allowedCommands: [],
    taskMapping: {},
    publishDecomposition: "none",
  };
  const reviewPolicy = {
    autonomy: 4,
    // Validations wait longer on a busy machine, and two waiting would pause
    // the implementations below; pilot-implementation-pause.ts tests that.
    implementationPauseMode: "active",
    allowedModels: models.map((model) => `${model}#low`),
    allowedRunnerProfiles: [
      "review-profile",
      "cycle-profile",
      "validation-profile",
    ],
    maxConcurrentRuns: 2,
    maxReworkAttempts: 2,
    verificationCommands: [
      { name: "implemented-file", command: "test -f implemented.txt" },
    ],
  };
  await client.post("/api/projects", {
    id: "fixture-review",
    name: "fixture-review",
    repoPath: reviewRepo,
    gitRemote: reviewRemote,
    baseBranch: "dev",
    policy: reviewPolicy,
    github: reviewGithub,
  });
  await client.post("/api/projects", {
    id: "fixture-review-limit",
    name: "fixture-review-limit",
    repoPath: reviewRepo,
    gitRemote: reviewRemote,
    baseBranch: "dev",
    policy: { ...reviewPolicy, maxReworkAttempts: 1 },
    github: reviewGithub,
  });
  await client.post("/api/projects", {
    id: "fixture-review-refusal",
    name: "fixture-review-refusal",
    repoPath: reviewRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      ...reviewPolicy,
      allowedRunnerProfiles: ["no-review-runner"],
    },
  });
  const reviewRuntimeRoot = join(root, "runtime-review");
  const reviewRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "review-runner",
    FACTORY_RUNNER_NAME: "Review Runner",
    FACTORY_RUNNER_PROFILE: "review-profile",
    FACTORY_RUNNER_HOST: "review-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "automated-review",
    FACTORY_WORKSPACE_ROOT: reviewRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 30),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  extraRunners.push(reviewRunner);
  const cycleRuntimeRoot = join(root, "runtime-cycle");
  const cycleRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "cycle-runner",
    FACTORY_RUNNER_NAME: "Cycle Runner",
    FACTORY_RUNNER_PROFILE: "cycle-profile",
    FACTORY_RUNNER_HOST: "cycle-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "rework",
    FACTORY_WORKSPACE_ROOT: cycleRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 31),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
    FACTORY_GITHUB_API_URL: githubBaseUrl,
    FACTORY_GITHUB_TOKEN: "pilot-github-token",
  });
  extraRunners.push(cycleRunner);
  const validationRuntimeRoot = join(root, "runtime-validation");
  const validationRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "validation-runner",
    FACTORY_RUNNER_NAME: "Validation Runner",
    FACTORY_RUNNER_PROFILE: "validation-profile",
    FACTORY_RUNNER_HOST: "validation-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "integration-validation",
    FACTORY_WORKSPACE_ROOT: validationRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 32),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  extraRunners.push(validationRunner);
  await wait(async () => {
    const entries = await client.get<RunnerRow[]>("/api/runners");
    const reviewEntry = entries.find((runner) => runner.id === "review-runner");
    const cycleEntry = entries.find((runner) => runner.id === "cycle-runner");
    const validationEntry = entries.find(
      (runner) => runner.id === "validation-runner",
    );
    return (
      reviewEntry?.health?.status === "healthy" &&
      reviewEntry.reconciliationRequired === false &&
      cycleEntry?.health?.status === "healthy" &&
      cycleEntry.reconciliationRequired === false &&
      validationEntry?.health?.status === "healthy" &&
      validationEntry.reconciliationRequired === false
    );
  });

  const uploadRunArtifact = async (
    runId: string,
    runnerId: string,
    fencingToken: number,
    kind: string,
    content: string,
    path: string,
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId,
        fencingToken,
        kind,
        path,
        content,
        checksum: sha256(content),
        metadata: {},
      }),
    });
    assert.equal(
      response.status,
      201,
      `artifact ${kind} rejected: ${await response.clone().text()}`,
    );
  };

  const seedAssignedWithCapacity = (runId: string, runnerId: string) => {
    psql(
      `UPDATE runs SET status='assigned', assigned_runner='${runnerId}', fencing_token=1, selection=NULL WHERE id=${sqlLiteral(runId)};
       INSERT INTO capacity_reservations
         (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores, state, expires_at, version, ttl_ms, fencing_token)
       SELECT gen_random_uuid(), id, '${runnerId}', project_id, task, 1, 1, 0.1, 'active',
              now() + interval '60 seconds', 1, 60000, 1
       FROM runs WHERE id=${sqlLiteral(runId)}
         AND NOT EXISTS (
           SELECT 1 FROM capacity_reservations
           WHERE run_id=${sqlLiteral(runId)} AND state IN ('pending','active')
         );
       INSERT INTO runner_offers
         (id, run_id, runner_id, project_id, task, state, lease_ms, offered_at, expires_at, confirmed_at, fencing_token)
       SELECT gen_random_uuid(), id, '${runnerId}', project_id, task, 'confirmed', 60000,
              now(), now() + interval '60 seconds', now(), 1
       FROM runs WHERE id=${sqlLiteral(runId)}
         AND NOT EXISTS (
           SELECT 1 FROM runner_offers
           WHERE run_id=${sqlLiteral(runId)} AND fencing_token = 1
         )`,
    );
  };

  const seedImplementSuccess = async (
    projectId: string,
    ticket: string,
    options: { restoration?: unknown } = {},
  ): Promise<{
    run: RunView;
    contract: ReturnType<typeof createCodeDeliveryContract>;
    reportContent: string;
    summaryContent: string;
    review: Record<string, any>;
  }> => {
    const run = await client.post<RunView>("/api/runs", {
      projectId,
      ticketRef: ticket,
      task: "implement",
      modelTier: "economy",
      prompt: `${ticket} alteração de base para revisão`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    createdDatabases.push(defaultRunDatabaseName(run.id));
    const writerId = "writer-runner";
    seedAssignedWithCapacity(run.id, writerId);
    const running = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        model: "producer/model-review#low",
      },
    });
    assert.equal(running.status, 200);
    const reportContent = `# implement report ${ticket}\n`;
    const summaryContent =
      JSON.stringify(
        {
          runId: run.id,
          task: "implement",
          baseCommit: reviewBase,
          commitSha: reviewCommit,
          model: "producer/model-review#low",
        },
        null,
        2,
      ) + "\n";
    const contract = createCodeDeliveryContract({
      runId: run.id,
      task: "implement",
      baseSha: reviewBase,
      commitSha: reviewCommit,
      diff: reviewDiff,
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: sha256("ok\n"),
          durationMs: 1,
        },
      ],
      evidence: [
        {
          kind: "diff",
          checksum: sha256(reviewDiff),
          bytes: Buffer.byteLength(reviewDiff),
        },
        {
          kind: "report",
          checksum: sha256(reportContent),
          bytes: Buffer.byteLength(reportContent),
        },
        {
          kind: "run-summary",
          checksum: sha256(summaryContent),
          bytes: Buffer.byteLength(summaryContent),
        },
      ],
    });
    const contractContent = `${JSON.stringify(contract, null, 2)}\n`;
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "report",
      reportContent,
      "deliverable.md",
    );
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "run-summary",
      summaryContent,
      "run-summary.json",
    );
    await uploadRunArtifact(
      run.id,
      writerId,
      1,
      "code-delivery",
      contractContent,
      "code-delivery.json",
    );
    const succeeded = await postStatus(`/api/runs/${run.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "succeeded",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        model: "producer/model-review#low",
        codeDelivery: summarizeCodeDelivery(contract),
        ...(options.restoration !== undefined
          ? { restoration: options.restoration }
          : {}),
      },
    });
    assert.equal(
      succeeded.status,
      200,
      `seed implement failed: ${JSON.stringify(succeeded.body)}`,
    );
    assert.equal(succeeded.body.status, "succeeded");
    let review: Record<string, any> | null = null;
    await wait(async () => {
      const response = await fetch(`${url}/api/runs/${run.id}/review`);
      if (response.status !== 200) return false;
      review = (await response.json()) as Record<string, any>;
      return true;
    });
    assert(review);
    return { run, contract, reportContent, summaryContent, review };
  };

  const reviewEvidence = (
    record: Record<string, any>,
    reportContent: string,
    summaryContent: string,
  ) => [
    {
      kind: "diff",
      checksum: record.diffChecksum as string,
      bytes: Buffer.byteLength(reviewDiff),
    },
    {
      kind: "report",
      checksum: sha256(reportContent),
      bytes: Buffer.byteLength(reportContent),
    },
    {
      kind: "run-summary",
      checksum: sha256(summaryContent),
      bytes: Buffer.byteLength(summaryContent),
    },
    {
      kind: "source-context",
      checksum: record.sourceContextChecksum as string,
      bytes: 0,
    },
    {
      kind: "source-delivery",
      checksum: record.sourceDeliveryChecksum as string,
      bytes: 0,
    },
  ];
  const reviewChecks = [
    {
      name: "implemented-file",
      command: "test -f implemented.txt",
      source: "runner" as const,
      status: "passed" as const,
      exitCode: 0,
      timedOut: false,
      outputChecksum: sha256("ok\n"),
      durationMs: 1,
    },
  ];

  // Implement → Automated review → approval.
  const reviewSource = await seedImplementSuccess(
    "fixture-review",
    "REVIEW-APPROVE",
  );
  const sourceContext = await context(reviewSource.run.id);
  let approvedReview: Record<string, any> = reviewSource.review;
  let reviewApproved = false;
  for (let attempt = 0; attempt < 150; attempt += 1) {
    const response = await fetch(
      `${url}/api/runs/${reviewSource.run.id}/review`,
    );
    if (response.status === 200) {
      approvedReview = (await response.json()) as Record<string, any>;
      if (approvedReview.status === "approved") {
        reviewApproved = true;
        break;
      }
    }
    await Bun.sleep(100);
  }
  assert(reviewApproved, "review run was not approved in time");
  const reviewRunId = approvedReview.reviewRunId as string;
  assert.notEqual(reviewRunId, reviewSource.run.id);
  assert.equal(approvedReview.sourceRunId, reviewSource.run.id);
  assert.equal(approvedReview.status, "approved");
  assert.equal(approvedReview.verdict, "approved");
  assert.equal(approvedReview.baseRef, "refs/remotes/origin/dev");
  assert.equal(approvedReview.baseCommit, reviewBase);
  assert.equal(approvedReview.evaluatedCommit, reviewCommit);
  assert.equal(approvedReview.diffChecksum, sha256(reviewDiff));
  assert.equal(approvedReview.findings.length, 0);
  assert(approvedReview.checks.length >= 1);
  assert(
    approvedReview.checks.every(
      (check: Record<string, unknown>) =>
        check.source === "runner" && check.status === "passed",
    ),
  );
  assert.deepEqual(
    approvedReview.evidence.map((entry: { kind: string }) => entry.kind).sort(),
    ["diff", "report", "run-summary", "source-context", "source-delivery"],
  );
  assert.equal(approvedReview.reviewer.runId, reviewRunId);
  assert.equal(approvedReview.reviewer.runnerId, "review-runner");
  assert.equal(approvedReview.reviewer.role, "reviewer");
  assert.equal(approvedReview.reviewer.harness, "opencode");
  assert(approvedReview.reviewer.agent);
  const reviewDetail = await detail(reviewRunId);
  assert.equal(reviewDetail.run.status, "succeeded");
  assert.equal(reviewDetail.run.task, "automated-review");
  assert.equal(reviewDetail.run.assignedRunner, "review-runner");
  assert.equal(
    (reviewDetail.run.result as Record<string, any>)?.review?.verdict,
    "approved",
  );
  assert(reviewDetail.artifacts.some((artifact) => artifact.kind === "review"));
  const reviewEventTypes = reviewDetail.events.map((event) => event.type);
  for (const type of [
    "review.scheduled",
    "review.recorded",
    "review.approved",
  ]) {
    assert(reviewEventTypes.includes(type), `missing review event ${type}`);
  }
  const recordedEvent = reviewDetail.events.find(
    (event) => event.type === "review.recorded",
  );
  assert.equal(recordedEvent?.data.verdict, "approved");
  assert.equal(recordedEvent?.data.evaluatedCommit, reviewCommit);
  assert.equal(
    (recordedEvent?.data.reviewer as Record<string, unknown>)?.runnerId,
    "review-runner",
  );
  assert.equal(reviewDetail.context.available, true);
  assert.notEqual(reviewDetail.context.checksum, sourceContext.checksum);
  const reviewProofs = await client.get<PilotProofEnvelope>(
    `/api/runs/${reviewRunId}/proofs`,
  );
  const reviewProof = reviewProofs.proofs.find(
    (proof) => proof.kind === "review",
  );
  assert(reviewProof);
  assert.equal(reviewProof.baseRef, "refs/remotes/origin/dev");
  assert.equal(reviewProof.baseCommit, reviewBase);
  assert.equal(reviewProof.evaluatedCommit, reviewCommit);
  assert.equal(reviewProof.validity, "current");
  assert(reviewProof.evidence?.some((entry) => entry.kind === "review"));
  const reviewProofArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${reviewRunId}/artifacts/review`);
  assert.equal(
    sha256(reviewProofArtifact.content),
    reviewProofArtifact.checksum,
  );
  const reviewBySource = await client.get<Record<string, any>>(
    `/api/runs/${reviewSource.run.id}/review`,
  );
  assert.equal(reviewBySource.reviewRunId, reviewRunId);
  const reviewByRun = await client.get<Record<string, any>>(
    `/api/runs/${reviewRunId}/review`,
  );
  assert.equal(reviewByRun.sourceRunId, reviewSource.run.id);
  const reviewShowCli = cli("run", "show", reviewRunId);
  assert(reviewShowCli.includes("Revisão:"));
  assert(reviewShowCli.includes("approved"));
  assert(reviewShowCli.includes("review-runner"));
  assert(reviewShowCli.includes(reviewCommit.slice(0, 12)));
  assert(reviewShowCli.includes(reviewBase.slice(0, 12)));
  const reviewShowJson = JSON.parse(
    cli("run", "show", reviewRunId, "--json"),
  ) as {
    review?: Record<string, any>;
  };
  assert.equal(reviewShowJson.review?.status, "approved");
  assert.equal(reviewShowJson.review?.evaluatedCommit, reviewCommit);
  const reviewCliJson = JSON.parse(
    cli("run", "review", reviewRunId, "--json"),
  ) as Record<string, any>;
  assert.equal(reviewCliJson.status, "approved");
  assert.equal(reviewCliJson.reviewer.runnerId, "review-runner");
  const reviewCliText = cli("run", "review", reviewSource.run.id);
  assert(reviewCliText.includes("Revisão: approved"));
  const reviewStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusReviewRun = reviewStatus.recentRuns.find(
    (run) => run.id === reviewRunId,
  );
  assert(statusReviewRun);
  assert.equal(
    (statusReviewRun.review as Record<string, any>)?.status,
    "approved",
  );
  assert(
    !existsSync(join(runtimeIn(reviewRuntimeRoot, reviewRunId), "worktree")),
  );
  assert.equal(
    execFileSync("git", ["-C", fixtureRepo, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    fixtureHeadBefore,
  );
  assert.equal(
    execFileSync("git", ["-C", fixtureRepo, "status", "--porcelain"], {
      encoding: "utf8",
    }),
    fixtureStatusBefore,
  );

  await verifyValidIntegrationValidation({
    url,
    client,
    detail,
    cli,
    eventCountFor,
    validationRuntimeRoot,
    reviewSourceRunId: reviewSource.run.id,
    reviewRunId,
    reviewBase,
    reviewCommit,
  });

  await verifyAuthorizedEnvironmentPublication({
    url,
    client,
    detail,
    cli,
    postStatus,
    projectId: "fixture-review",
    repoPath: reviewRepo,
    gitRemote: reviewRemote,
    projectPolicy: reviewPolicy,
    projectGithub: reviewGithub,
    publicationRunId: reviewSource.run.id,
    evaluatedCommit: reviewCommit,
    baseCommit: reviewBase,
    githubToken: env.FACTORY_GITHUB_TOKEN,
    psqlValue,
    sqlLiteral,
    eventCountFor,
    mcp: processes.mcp!,
  });

  await verifySelfMaintenancePolicy({
    url,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
    seedImplementSuccess,
    root,
    reviewRepo,
    reviewRemote,
    reviewPolicy,
    reviewBase,
    reviewCommit,
    secret: "pilot-github-token",
    psql,
    psqlValue,
    sqlLiteral,
  });

  await verifyTriggerRecursionProhibition({
    url,
    client,
    detail,
    cli,
    postStatus,
    reviewRepo,
    reviewRemote,
    reviewPolicy,
    secret: "pilot-github-token",
    psql,
    psqlValue,
  });

  const seedReviewAttempt = async (
    source: {
      run: RunView;
      review: Record<string, any>;
    },
    buildArtifact: (input: {
      record: Record<string, any>;
      reportContent: string;
      summaryContent: string;
    }) => Record<string, any>,
  ) => {
    const record = source.review;
    const reviewRun = record.reviewRunId as string;
    const reviewRunnerId = "refusal-writer";
    seedAssignedWithCapacity(reviewRun, reviewRunnerId);
    const running = await postStatus(`/api/runs/${reviewRun}/status`, {
      runnerId: reviewRunnerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: record.evaluatedCommit,
        baseRef: record.baseRef,
        commitSha: record.evaluatedCommit,
      },
    });
    assert.equal(running.status, 200);
    const reportContent = `# review report ${reviewRun}\n`;
    const summaryContent =
      JSON.stringify(
        {
          runId: reviewRun,
          task: "automated-review",
          evaluatedCommit: record.evaluatedCommit,
        },
        null,
        2,
      ) + "\n";
    const artifact = buildArtifact({ record, reportContent, summaryContent });
    const artifactContent = `${JSON.stringify(artifact, null, 2)}\n`;
    await uploadRunArtifact(
      reviewRun,
      reviewRunnerId,
      1,
      "report",
      reportContent,
      "deliverable.md",
    );
    await uploadRunArtifact(
      reviewRun,
      reviewRunnerId,
      1,
      "run-summary",
      summaryContent,
      "run-summary.json",
    );
    await uploadRunArtifact(
      reviewRun,
      reviewRunnerId,
      1,
      "review",
      artifactContent,
      "review.json",
    );
    const statusResponse = await postStatus(`/api/runs/${reviewRun}/status`, {
      runnerId: reviewRunnerId,
      fencingToken: 1,
      status: "succeeded",
      result: {
        baseCommit: record.evaluatedCommit,
        baseRef: record.baseRef,
        commitSha: record.evaluatedCommit,
        review: summarizeReview(artifact as ReviewArtifact),
      },
    });
    return { reviewRun, statusResponse, record };
  };
  const independentReviewer: ReviewIdentity = {
    runId: "",
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "opencode-go/review#low",
  };

  // Self-approval is rejected by the domain: the reviewer reuses the producer's
  // runner and agent/harness identity.
  const selfSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REFUSE-SELF",
  );
  const selfAttempt = await seedReviewAttempt(
    selfSource,
    ({ record, reportContent, summaryContent }) => {
      const reviewer: ReviewIdentity = {
        runId: record.reviewRunId,
        runnerId: "writer-runner",
        role: "reviewer",
        harness: "opencode",
        agent: "producer/model-review#low",
      };
      return createReviewArtifact({
        sourceRunId: record.sourceRunId,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: record.evaluatedCommit,
        diff: reviewDiff,
        checks: reviewChecks,
        evidence: reviewEvidence(record, reportContent, summaryContent),
        reviewer,
        verdict: "approved",
        findings: [],
      });
    },
  );
  assert.equal(selfAttempt.statusResponse.status, 200);
  assert.equal(selfAttempt.statusResponse.body.status, "failed");
  assert.equal(
    selfAttempt.statusResponse.body.result?.reason,
    "review-invalid",
  );
  assert(
    (
      selfAttempt.statusResponse.body.result?.reviewRejection as string[]
    ).includes("self-approval"),
  );
  const selfReview = await client.get<Record<string, any>>(
    `/api/runs/${selfAttempt.reviewRun}/review`,
  );
  assert.equal(selfReview.status, "invalid");
  assert(selfReview.rejectionReasons.includes("self-approval"));
  const selfDetail = await detail(selfAttempt.reviewRun);
  assert(
    selfDetail.events.some(
      (event) =>
        event.type === "review.rejected" &&
        (event.data.reasons as string[]).includes("self-approval"),
    ),
  );
  assert.equal(
    (
      await client.get<PilotProofEnvelope>(
        `/api/runs/${selfAttempt.reviewRun}/proofs`,
      )
    ).proofs.length,
    0,
  );

  // Divergent evaluated commit is invalid even with valid approval checks.
  const divergentSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REFUSE-DIVERGENT",
  );
  const divergentAttempt = await seedReviewAttempt(
    divergentSource,
    ({ record, reportContent, summaryContent }) => {
      return createReviewArtifact({
        sourceRunId: record.sourceRunId,
        baseRef: record.baseRef,
        baseCommit: record.baseCommit,
        evaluatedCommit: "f".repeat(40),
        diff: reviewDiff,
        checks: reviewChecks,
        evidence: reviewEvidence(record, reportContent, summaryContent),
        reviewer: {
          ...independentReviewer,
          runId: record.reviewRunId,
        },
        verdict: "approved",
        findings: [],
      });
    },
  );
  assert.equal(divergentAttempt.statusResponse.status, 200);
  assert.equal(divergentAttempt.statusResponse.body.status, "failed");
  assert(
    (
      divergentAttempt.statusResponse.body.result?.reviewRejection as string[]
    ).includes("evaluated-commit-mismatch"),
  );
  const divergentReview = await client.get<Record<string, any>>(
    `/api/runs/${divergentAttempt.reviewRun}/review`,
  );
  assert.equal(divergentReview.status, "invalid");
  assert(
    divergentReview.rejectionReasons.includes("evaluated-commit-mismatch"),
  );

  // Missing mandatory deterministic checks invalidates approval.
  const missingChecksSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-REFUSE-CHECKS",
  );
  const missingChecksAttempt = await seedReviewAttempt(
    missingChecksSource,
    ({ record, reportContent, summaryContent }) => {
      const base = {
        version: 1 as const,
        sourceRunId: record.sourceRunId as string,
        baseRef: record.baseRef as string,
        baseCommit: record.baseCommit as string,
        evaluatedCommit: record.evaluatedCommit as string,
        diff: reviewDiff,
        diffChecksum: sha256(reviewDiff),
        checks: [],
        evidence: reviewEvidence(record, reportContent, summaryContent),
        reviewer: {
          ...independentReviewer,
          runId: record.reviewRunId as string,
        },
        verdict: "approved" as const,
        findings: [],
      };
      return {
        ...base,
        bindingChecksum: reviewBindingChecksum(base),
      };
    },
  );
  assert.equal(missingChecksAttempt.statusResponse.status, 200);
  assert.equal(missingChecksAttempt.statusResponse.body.status, "failed");
  assert(
    (
      missingChecksAttempt.statusResponse.body.result
        ?.reviewRejection as string[]
    ).includes("checks-missing"),
  );
  const missingChecksReview = await client.get<Record<string, any>>(
    `/api/runs/${missingChecksAttempt.reviewRun}/review`,
  );
  assert.equal(missingChecksReview.status, "invalid");
  assert(missingChecksReview.rejectionReasons.includes("checks-missing"));

  await verifyReviewPolicyAndIdentityRefusals({
    client,
    seedImplementSuccess,
    seedReviewAttempt,
    reviewDiff,
    reviewChecks,
    independentReviewer,
    reviewEvidence,
  });

  // Environment failure during review is reported as environment, never as a
  // functional finding or review artifact.
  const environmentSource = await seedImplementSuccess(
    "fixture-review-refusal",
    "REVIEW-ENVIRONMENT",
  );
  const environmentReviewRun = environmentSource.review.reviewRunId as string;
  seedAssignedWithCapacity(environmentReviewRun, "failure-runner");
  await client.post(
    "/api/runners/heartbeat",
    failureHeartbeat({ cpuUsagePercent: 90 }),
  );
  const environmentRunning = await postStatus(
    `/api/runs/${environmentReviewRun}/status`,
    {
      runnerId: "failure-runner",
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: environmentSource.review.evaluatedCommit,
        baseRef: environmentSource.review.baseRef,
        commitSha: environmentSource.review.evaluatedCommit,
      },
    },
  );
  assert.equal(environmentRunning.status, 200);
  const environmentFailed = await postStatus(
    `/api/runs/${environmentReviewRun}/status`,
    {
      runnerId: "failure-runner",
      fencingToken: 1,
      status: "failed",
      error: "assertion failed; functional finding claimed by agent",
      result: {
        reason: "agent-claimed-functional",
        agentText: "functional finding: test failed",
      },
    },
  );
  assert.equal(environmentFailed.status, 200);
  assert.equal(environmentFailed.body.status, "failed");
  assert.equal(environmentFailed.body.result?.failure?.category, "environment");
  assert.equal(
    environmentFailed.body.result?.failure?.functionalRegression,
    false,
  );
  const environmentReview = await client.get<Record<string, any>>(
    `/api/runs/${environmentReviewRun}/review`,
  );
  assert.equal(environmentReview.status, "environment-failure");
  assert.equal(environmentReview.findings.length, 0);
  assert.equal(environmentReview.failure?.category, "environment");
  assert(
    ["resource-pressure", "heartbeat-loss"].includes(
      environmentReview.failure?.cause,
    ),
  );
  const environmentDetail = await detail(environmentReviewRun);
  assert(
    environmentDetail.events.some(
      (event) => event.type === "review.environment_failed",
    ),
  );
  assert(
    !environmentDetail.artifacts.some((artifact) => artifact.kind === "review"),
  );
  assert.equal(
    (
      await client.get<PilotProofEnvelope>(
        `/api/runs/${environmentReviewRun}/proofs`,
      )
    ).proofs.length,
    0,
  );
  await client.post(
    "/api/runners/heartbeat",
    failureHeartbeat({ cpuUsagePercent: 10 }),
  );

  const assignGhostRun = (runId: string) => {
    psql(
      `UPDATE runs SET status='assigned', assigned_runner='ghost-review-runner', fencing_token=1 WHERE id=${sqlLiteral(runId)}`,
    );
  };
  await verifyBlockedReworkBookkeeping({
    client,
    detail,
    seedImplementSuccess,
    seedReviewAttempt,
    reviewDiff,
    reviewChecks,
    reviewEvidence,
    assignWithoutRunner: assignGhostRun,
  });
  const cancelQueuedReview = async (reviewRunId: string) => {
    psql(
      `UPDATE runs SET status='cancelled', finished_at=now() WHERE id=${sqlLiteral(reviewRunId)}`,
    );
    await client.get("/api/queues?projectId=fixture-review-refusal");
  };
  await verifyBlockedReviewReplacement({
    client,
    detail,
    seedImplementSuccess,
    assignWithoutRunner: assignGhostRun,
    cancelReplacedReview: cancelQueuedReview,
  });
  await verifyRequeuedReviewBinding({
    client,
    seedImplementSuccess,
    seedAssignedWithCapacity,
    postStatus,
    cancelRun: cancelQueuedReview,
  });

  return {
    reviewRepo,
    reviewBase,
    reviewCommit,
    reviewRemote,
    reviewPolicy,
    cycleRuntimeRoot,
    uploadRunArtifact,
    seedAssignedWithCapacity,
    seedImplementSuccess,
  };
}

export type ReviewCycleFacts = Awaited<ReturnType<typeof verifyReviewCycle>>;
