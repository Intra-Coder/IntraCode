import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  computeRatchetDiffStats,
  validateOperationAudit,
} from "@software-factory/core";

export interface RatchetPilotContext {
  root: string;
  url: string;
  lockPort: number;
  models: string[];
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (command: string, ...rest: string[]) => string;
  psql: (statement: string) => unknown;
  psqlValue: (statement: string) => string;
  sqlLiteral: (value: string) => string;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  start: (name: string, overrides: Record<string, string>) => any;
  extraRunners: any[];
  detail: (id: string) => Promise<{
    run: Record<string, any>;
    events: Array<{ type: string; data: Record<string, any> }>;
    artifacts?: Array<Record<string, any>>;
    [key: string]: any;
  }>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

interface FakePullRequest {
  number: number;
  url: string;
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
}

export async function runRatchetPilot(ctx: RatchetPilotContext): Promise<void> {
  const {
    root,
    url,
    models,
    client,
    cli,
    psql,
    psqlValue,
    sqlLiteral,
    start,
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;

  const waitFor = async (
    check: () => Promise<boolean>,
    label: string,
    attempts = 300,
  ) => {
    for (let i = 0; i < attempts; i += 1) {
      if (await check()) return;
      await Bun.sleep(100);
    }
    throw new Error(`ratchet pilot timeout: ${label}`);
  };
  const sleep = (ms: number) => Bun.sleep(ms);
  const waitForResult = async <T>(
    check: () => Promise<T | null>,
    label: string,
    attempts = 300,
  ): Promise<T> => {
    for (let i = 0; i < attempts; i += 1) {
      const value = await check();
      if (value !== null) return value;
      await sleep(100);
    }
    throw new Error(`ratchet pilot timeout: ${label}`);
  };
  const repoPath = join(root, "repo");
  const remotePath = join(root, "ratchet-remote.git");
  const head = execFileSync("git", ["-C", repoPath, "rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  const repoHeadBefore = head;
  const repoStatusBefore = execFileSync(
    "git",
    ["-C", repoPath, "status", "--porcelain"],
    { encoding: "utf8" },
  ).trim();
  execFileSync("git", ["init", "--bare", "-q", remotePath]);
  execFileSync("git", ["-C", repoPath, "push", "-q", remotePath, "HEAD:refs/heads/dev"]);

  const token = "ghp_ratchetPilotToken57abcdefghij";
  const pulls: FakePullRequest[] = [];
  const comments: Array<{ id: string; issueNumber: number; body: string }> = [];
  let nextPull = 1;
  let nextComment = 1;
  const postJson = async (pathname: string, body: unknown) => {
    const response = await fetch(`${url}${pathname}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any>,
    };
  };
  const fakeGitHub = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const parsed = new URL(request.url);
      if (request.headers.get("authorization") !== `Bearer ${token}`) {
        return new Response(JSON.stringify({ message: "unauthorized" }), {
          status: 401,
          headers: { "content-type": "application/json" },
        });
      }
      const commentsMatch = parsed.pathname.match(
        /^\/repos\/acme\/ratchet\/issues\/(\d+)\/comments$/,
      );
      if (commentsMatch) {
        const issueNumber = Number(commentsMatch[1]);
        if (request.method === "GET") {
          return new Response(
            JSON.stringify(
              comments
                .filter((comment) => comment.issueNumber === issueNumber)
                .map((comment) => ({
                  id: comment.id,
                  body: comment.body,
                  user: { login: "fixture" },
                })),
            ),
            { headers: { "content-type": "application/json" } },
          );
        }
        if (request.method === "POST") {
          const body = (await request.json().catch(() => ({}))) as Record<
            string,
            unknown
          >;
          const comment = {
            id: String(nextComment++),
            issueNumber,
            body: String(body.body ?? ""),
          };
          comments.push(comment);
          return new Response(JSON.stringify({ id: comment.id }), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        }
      }
      const pullMatch = parsed.pathname.match(
        /^\/repos\/acme\/ratchet\/pulls(?:\/(\d+))?$/,
      );
      if (!pullMatch) {
        return new Response(JSON.stringify({ message: "not found" }), {
          status: 404,
          headers: { "content-type": "application/json" },
        });
      }
      if (request.method === "GET" && !pullMatch[1]) {
        const headParam = parsed.searchParams.get("head") ?? "";
        const branch = headParam.includes(":")
          ? headParam.slice(headParam.indexOf(":") + 1)
          : headParam;
        const base = parsed.searchParams.get("base");
        const matches = pulls.filter(
          (pull) =>
            (!branch || pull.head === branch) && (!base || pull.base === base),
        );
        return new Response(JSON.stringify(matches), {
          headers: { "content-type": "application/json" },
        });
      }
      if (request.method === "POST" && !pullMatch[1]) {
        const body = (await request.json()) as {
          title: string;
          body: string;
          head: string;
          base: string;
          draft?: boolean;
        };
        const number = nextPull++;
        const pull: FakePullRequest = {
          number,
          url: `https://github.example/acme/ratchet/pull/${number}`,
          title: body.title,
          body: body.body,
          head: body.head,
          base: body.base,
          draft: body.draft === true,
        };
        pulls.push(pull);
        return new Response(
          JSON.stringify({
            number: pull.number,
            html_url: pull.url,
            url: pull.url,
            state: "open",
            draft: pull.draft,
            head: { ref: pull.head },
            base: { ref: pull.base },
          }),
          { status: 201, headers: { "content-type": "application/json" } },
        );
      }
      if (request.method === "PATCH" && pullMatch[1]) {
        const number = Number(pullMatch[1]);
        const pull = pulls.find((entry) => entry.number === number);
        if (!pull) {
          return new Response(JSON.stringify({ message: "not found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          });
        }
        const body = (await request.json()) as { title?: string; body?: string };
        if (typeof body.title === "string") pull.title = body.title;
        if (typeof body.body === "string") pull.body = body.body;
        return new Response(
          JSON.stringify({
            number: pull.number,
            html_url: pull.url,
            url: pull.url,
            state: "open",
            draft: pull.draft,
            head: { ref: pull.head },
            base: { ref: pull.base },
          }),
          { headers: { "content-type": "application/json" } },
        );
      }
      return new Response(JSON.stringify({ message: "not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    },
  });
  const githubUrl = `http://127.0.0.1:${fakeGitHub.port}`;

  const createProject = async (
    id: string,
    profile: string,
    policyOverrides: Record<string, unknown> = {},
  ) => {
    await client.post("/api/projects", {
      id,
      name: id,
      repoPath,
      gitRemote: remotePath,
      baseBranch: "dev",
      github: { repository: "acme/ratchet" },
      policy: {
        autonomy: 1,
        allowedModels: models.map((model) => `${model}#low`),
        allowedRunnerProfiles: [profile],
        maxConcurrentRuns: 1,
        maxAttempts: 2,
        maxAttemptCostUsd: 0.25,
        verificationCommands: [
          { name: "ratchet-file", command: "test -f ratchet-debt.txt" },
        ],
        ...policyOverrides,
      },
    });
  };
  const setMaintenanceLimits = async (
    projectId: string,
    budgetUsd: number,
    maxConcurrentRuns: number,
  ) => {
    await client.post("/api/maintenance/limits", {
      projectId,
      budgetUsd,
      maxConcurrentRuns,
    });
  };
  const registerManualRunner = async (
    runnerId: string,
    profile: string,
    host: string,
  ) => {
    const workspaceRoot = join(root, "manual-ratchet", runnerId);
    await client.post("/api/runners", {
      id: runnerId,
      name: runnerId,
      kind: "temporary",
      profile,
      host,
      workspaceRoot,
      capabilities: { tasks: ["explore", "retro", "ratchet"] },
      measurementLimits: [],
      margins: {},
    });
    const sendHeartbeat = () =>
      client.post("/api/runners/heartbeat", {
        id: runnerId,
        name: runnerId,
        kind: "temporary",
        host,
        workspaceRoot,
        totalDiskMb: 200000,
        freeDiskMb: 150000,
        totalMemoryMb: 32768,
        availableMemoryMb: 16384,
        swapUsedMb: 0,
        cpuCount: 8,
        load1: 0,
        load5: 0,
        load15: 0,
        activeRuns: 0,
        measuredAt: new Date().toISOString(),
        reconciled: true,
      });
    await sendHeartbeat();
    return sendHeartbeat;
  };
  const runtimePathFor = (runtimeRoot: string, runId: string) =>
    join(runtimeRoot, "runs", runId);

  try {
    // Scenario A: real clock triggers Ratchet selection inside dedicated limits,
    // the real Runner executes a small change and publishes a draft PR through
    // the normal code-delivery contract.
    const projectA = "fixture-ratchet-clock";
    const runnerA = "ratchet-clock-runner";
    const profileA = "ratchet-clock-profile";
    const hostA = "ratchet-clock-host";
    const workspaceA = join(root, "runtime-ratchet-clock");
    const reviewRunnerA = "ratchet-review-runner";
    const reviewProfileA = "ratchet-review-profile";
    const reviewHostA = "ratchet-review-host";
    const workspaceReviewA = join(root, "runtime-ratchet-review");
    await createProject(projectA, profileA, {
      autonomy: 2,
      allowedRunnerProfiles: [profileA, reviewProfileA],
    });
    await setMaintenanceLimits(projectA, 1, 1);
    const itemA = JSON.parse(
      cli(
        "ratchet",
        "debt",
        "add",
        "--project",
        projectA,
        "--key",
        "pilot-ratchet-small",
        "--title",
        "Reduce docs debt",
        "--description",
        "Write one bounded file for ratchet PR.",
        "--area",
        "docs",
        "--paths",
        "ratchet-debt.txt",
        "--evidence",
        "incident:DOC-1,event:repeat",
        "--priority",
        "90",
        "--max-files",
        "2",
        "--max-changed-lines",
        "20",
        "--json",
      ),
    ) as Record<string, any>;
    assert.equal(itemA.key, "pilot-ratchet-small");
    assert.equal(itemA.status, "open");

    const configuredA = JSON.parse(
      cli(
        "ratchet",
        "configure",
        "--project",
        projectA,
        "--interval-seconds",
        "1",
        "--max-files",
        "2",
        "--max-changed-lines",
        "20",
        "--json",
      ),
    ) as Record<string, any>;
    assert.equal(configuredA.enabled, true);
    assert.equal(configuredA.intervalSeconds, 1);

    const selectionState = await waitForResult<{
      selection: Record<string, any>;
      runId: string;
    }>(async () => {
      const overview = await client.get<Record<string, any>>(
        `/api/maintenance/ratchet?projectId=${encodeURIComponent(projectA)}`,
      );
      const selected = overview.selections.find(
        (entry: Record<string, any>) =>
          entry.projectId === projectA &&
          entry.status === "selected" &&
          typeof entry.runId === "string",
      );
      if (!selected) return null;
      return { selection: selected, runId: selected.runId as string };
    }, "clock-triggered ratchet selection");
    const selectionA = selectionState.selection;
    const runAId = selectionState.runId;
    assert.equal(selectionA.triggerSource, "clock");
    assert.equal(selectionA.debtItemKey, "pilot-ratchet-small");
    assert.deepEqual(selectionA.scope, {
      area: "docs",
      paths: ["ratchet-debt.txt"],
      maxFiles: 2,
      maxChangedLines: 20,
    });
    assert.deepEqual(selectionA.evidence, [
      "incident:DOC-1",
      "event:repeat",
    ]);

    const disabledA = JSON.parse(
      cli("ratchet", "configure", "--project", projectA, "--disable", "--json"),
    ) as Record<string, any>;
    assert.equal(disabledA.enabled, false);

    const runBefore = await detail(runAId);
    assert.equal(runBefore.run.task, "ratchet");
    assert.equal(runBefore.run.status, "queued");
    const selectionArtifact = await client.get<{
      content: string;
      checksum: string;
    }>(`/api/runs/${runAId}/artifacts/ratchet-selection`);
    const selectionDoc = JSON.parse(selectionArtifact.content) as Record<
      string,
      any
    >;
    assert.equal(selectionDoc.version, 1);
    assert.equal(selectionDoc.item.key, "pilot-ratchet-small");
    assert.deepEqual(selectionDoc.scope.paths, ["ratchet-debt.txt"]);
    assert.deepEqual(selectionDoc.evidence, [
      "incident:DOC-1",
      "event:repeat",
    ]);
    assert.equal(selectionDoc.trigger.source, "clock");
    assert(
      runBefore.events.some(
        (event) =>
          event.type === "ratchet.selected" &&
          event.data.selectionId === selectionA!.id &&
          event.data.artifactChecksum === selectionArtifact.checksum,
      ),
    );
    assert(
      !JSON.stringify(runBefore.events).includes(token),
    );

    const runnerProcessA = start("runner", {
      FACTORY_RUNNER_ID: runnerA,
      FACTORY_RUNNER_NAME: "Ratchet Clock Runner",
      FACTORY_RUNNER_PROFILE: profileA,
      FACTORY_RUNNER_KIND: "dedicated",
      FACTORY_RUNNER_HOST: hostA,
      FACTORY_RUNNER_WORKSPACE_ROOT: workspaceA,
      FACTORY_RUNNER_TASKS: "ratchet",
      FACTORY_LOCK_PORT: String(ctx.lockPort),
      FACTORY_GITHUB_API_URL: githubUrl,
      FACTORY_GITHUB_TOKEN: token,
      FACTORY_RECONCILE_MS: "600000",
      FACTORY_OPENCODE_TIMEOUT_MS: "10000",
    });
    extraRunners.push(runnerProcessA);
    await waitFor(async () => {
      const runners = await client.get<
        Array<{
          id: string;
          health?: { status?: string };
          reconciliationRequired?: boolean;
        }>
      >("/api/runners");
      const entry = runners.find((runner) => runner.id === runnerA);
      return (
        entry?.health?.status === "healthy" &&
        entry.reconciliationRequired !== true
      );
    }, "ratchet runner registration");

    const runADetail = await waitForResult<
      Awaited<ReturnType<RatchetPilotContext["detail"]>>
    >(async () => {
      const current = await detail(runAId);
      return ["failed", "blocked", "cancelled", "expired", "succeeded"].includes(
        current.run.status,
      )
        ? current
        : null;
    }, "ratchet run completion");
    assert.equal(
      runADetail.run.status,
      "succeeded",
      `ratchet run failed: ${runADetail.run.error}`,
    );
    const publicationA = await client.get<Record<string, any>>(
      `/api/runs/${runAId}/publication`,
    );
    assert.equal(publicationA.status, "published");
    assert.equal(publicationA.branch, `factory/run/${runAId}`);
    assert.equal(publicationA.prNumber, 1);
    assert.equal(publicationA.repository, "acme/ratchet");
    assert.equal(publicationA.commitSha, publicationA.remoteCommitSha);

    const codeDeliveryArtifact = await client.get<{
      content: string;
    }>(`/api/runs/${runAId}/artifacts/code-delivery`);
    const codeDelivery = JSON.parse(codeDeliveryArtifact.content) as Record<
      string,
      any
    >;
    const diffStats = computeRatchetDiffStats(codeDelivery.diff);
    assert.deepEqual(diffStats.files, ["ratchet-debt.txt"]);
    assert(diffStats.fileCount <= 2);
    assert(diffStats.changedLines <= 20);

    assert.equal(pulls.length, 1);
    const pull = pulls[0]!;
    assert.equal(pull.draft, true);
    assert.equal(pull.base, "dev");
    assert.equal(pull.head, `factory/run/${runAId}`);
    assert(pull.title.includes("ratchet"));
    assert(pull.title.includes(runAId.slice(0, 8)));
    assert(pull.body.includes(runAId));
    assert(pull.body.includes(publicationA.commitSha));
    assert(pull.body.includes("## Verificações"));
    assert(pull.body.includes("ratchet-file"));
    assert(pull.body.includes(`/api/runs/${runAId}/artifacts/code-delivery`));
    assert(!pull.body.includes(token));
    const remoteBranch = execFileSync(
      "git",
      ["--git-dir", remotePath, "rev-parse", "refs/heads/factory/run/" + runAId],
      { encoding: "utf8" },
    ).trim();
    assert.equal(remoteBranch, publicationA.commitSha);
    const remoteDev = execFileSync(
      "git",
      ["--git-dir", remotePath, "rev-parse", "refs/heads/dev"],
      { encoding: "utf8" },
    ).trim();
    assert.equal(remoteDev, head);
    assert(!existsSync(runtimePathFor(workspaceA, runAId)));

    const runRatchetDetail = await client.get<Record<string, any>>(
      `/api/runs/${runAId}/ratchet`,
    );
    assert.equal(
      runRatchetDetail.ratchet.id,
      selectionA.id,
    );
    assert.equal(runRatchetDetail.ratchet.publication.prUrl, pull.url);
    const overviewA = await client.get<Record<string, any>>(
      `/api/maintenance/ratchet?projectId=${encodeURIComponent(projectA)}`,
    );
    const overviewSelectionA = overviewA.selections.find(
      (entry: Record<string, any>) => entry.id === selectionA!.id,
    );
    assert.equal(overviewSelectionA.publication.prNumber, 1);
    assert.equal(overviewSelectionA.run.status, "succeeded");
    const statusA = await client.get<Record<string, any>>("/api/status");
    assert(
      statusA.maintenance.ratchet.selections.some(
        (entry: Record<string, any>) =>
          entry.id === selectionA!.id &&
          entry.publication?.prUrl === pull.url,
      ),
    );
    const maintenanceA = await client.get<Record<string, any>>(
      `/api/maintenance?projectId=${encodeURIComponent(projectA)}`,
    );
    assert.equal(
      maintenanceA.ratchet.selections[0].publication.prUrl,
      pull.url,
    );
    const maintenanceSingleA = await client.get<Record<string, any>>(
      `/api/maintenance/limits/${encodeURIComponent(projectA)}`,
    );
    assert.equal(
      maintenanceSingleA.ratchet.selections[0].publication.prUrl,
      pull.url,
    );

    const ratchetCli = JSON.parse(
      cli("ratchet", "--project", projectA, "--json"),
    ) as Record<string, any>;
    assert(
      ratchetCli.selections.some(
        (entry: Record<string, any>) =>
          entry.id === selectionA!.id &&
          entry.publication?.prUrl === pull.url,
      ),
    );
    const ratchetText = cli("ratchet", "--project", projectA);
    assert(ratchetText.includes("pilot-ratchet-small"));
    assert(ratchetText.includes("PR #1"));
    assert(ratchetText.includes("ratchet-debt.txt"));
    assert(ratchetText.includes("incident:DOC-1"));
    const runShowText = cli("run", "show", runAId);
    assert(runShowText.includes("ratchet:"));
    assert(runShowText.includes("pilot-ratchet-small"));
    assert(runShowText.includes("PR #1"));
    const statusText = cli("status");
    assert(statusText.includes("Ratchet"));
    assert(statusText.includes("pilot-ratchet-small"));
    const maintenanceText = cli("maintenance", "--project", projectA);
    assert(maintenanceText.includes("Ratchet"));
    assert(maintenanceText.includes("pilot-ratchet-small"));
    const maintenanceShowText = cli("maintenance", "show", projectA);
    assert(maintenanceShowText.includes("pilot-ratchet-small"));
    assert(!ratchetText.includes(token));
    assert(!statusText.includes(token));

    // Ticket #58: the Ratchet PR crosses Automated review and Integration
    // validation through the same contracts as any other write delivery,
    // including an independent reviewer Runner/identity.
    const reviewRunnerProcessA = start("runner", {
      FACTORY_RUNNER_ID: reviewRunnerA,
      FACTORY_RUNNER_NAME: "Ratchet Review Runner",
      FACTORY_RUNNER_PROFILE: reviewProfileA,
      FACTORY_RUNNER_KIND: "dedicated",
      FACTORY_RUNNER_HOST: reviewHostA,
      FACTORY_RUNNER_WORKSPACE_ROOT: workspaceReviewA,
      FACTORY_RUNNER_TASKS: "automated-review,integration-validation",
      FACTORY_LOCK_PORT: String(ctx.lockPort + 1),
      FACTORY_GITHUB_API_URL: githubUrl,
      FACTORY_GITHUB_TOKEN: token,
      FACTORY_RECONCILE_MS: "600000",
      FACTORY_OPENCODE_TIMEOUT_MS: "10000",
    });
    extraRunners.push(reviewRunnerProcessA);
    await waitFor(async () => {
      const runners = await client.get<
        Array<{
          id: string;
          health?: { status?: string };
          reconciliationRequired?: boolean;
        }>
      >("/api/runners");
      const entry = runners.find((runner) => runner.id === reviewRunnerA);
      return (
        entry?.health?.status === "healthy" &&
        entry.reconciliationRequired !== true
      );
    }, "ratchet review runner registration");
    let ratchetReview: Record<string, any> | null = null;
    await waitForResult<Record<string, any>>(async () => {
      const response = await fetch(`${url}/api/runs/${runAId}/review`);
      if (response.status !== 200) return null;
      const review = (await response.json()) as Record<string, any>;
      if (review.status === "approved" && review.verdict === "approved") {
        ratchetReview = review;
        return review;
      }
      if (
        ["invalid", "failed", "environment-failure", "findings"].includes(
          review.status,
        )
      )
        throw new Error(
          `ratchet automated review did not approve: ${JSON.stringify(review)}`,
        );
      return null;
    }, "ratchet automated review approval", 600);
    const approvedRatchetReview = ratchetReview as Record<string, any> | null;
    assert(approvedRatchetReview);
    assert.notEqual(approvedRatchetReview.reviewRunId, runAId);
    assert.equal(approvedRatchetReview.sourceRunId, runAId);
    assert.equal(approvedRatchetReview.status, "approved");
    assert.equal(approvedRatchetReview.verdict, "approved");
    assert.equal(approvedRatchetReview.baseRef, "refs/remotes/origin/dev");
    assert.equal(approvedRatchetReview.baseCommit, head);
    assert.equal(approvedRatchetReview.evaluatedCommit, publicationA.commitSha);
    assert.equal(approvedRatchetReview.reviewer.role, "reviewer");
    assert.equal(
      approvedRatchetReview.reviewer.runId,
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(approvedRatchetReview.reviewer.runnerId, reviewRunnerA);
    assert.notEqual(approvedRatchetReview.reviewer.runnerId, runnerA);
    assert.equal(approvedRatchetReview.findings.length, 0);
    assert(approvedRatchetReview.checks.length >= 1);
    assert(
      approvedRatchetReview.checks.every(
        (check: Record<string, any>) => check.status === "passed",
      ),
    );
    assert.deepEqual(
      approvedRatchetReview.evidence
        .map((entry: Record<string, any>) => entry.kind)
        .sort(),
      ["diff", "report", "run-summary", "source-context", "source-delivery"],
    );
    const ratchetReviewRunDetail = await detail(
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(ratchetReviewRunDetail.run.task, "automated-review");
    assert.equal(ratchetReviewRunDetail.run.status, "succeeded");
    assert(
      ratchetReviewRunDetail.events.some(
        (event) => event.type === "review.recorded",
      ),
    );
    assert(
      ratchetReviewRunDetail.events.some(
        (event) => event.type === "review.approved",
      ),
    );
    assert(
      ratchetReviewRunDetail.artifacts?.some(
        (artifact) => artifact.kind === "review",
      ),
    );
    const reviewProofs = await client.get<{
      proofs: Array<Record<string, any>>;
    }>(`/api/runs/${approvedRatchetReview.reviewRunId}/proofs`);
    assert(
      reviewProofs.proofs.some(
        (proof) =>
          proof.kind === "review" &&
          proof.validity === "current" &&
          proof.baseCommit === head &&
          proof.evaluatedCommit === publicationA.commitSha,
      ),
    );

    let ratchetValidation: Record<string, any> | null = null;
    await waitForResult<Record<string, any>>(async () => {
      const response = await fetch(`${url}/api/runs/${runAId}/validation`);
      if (response.status !== 200) return null;
      const validation = (await response.json()) as Record<string, any>;
      if (validation.status === "valid" && validation.verdict === "valid") {
        ratchetValidation = validation;
        return validation;
      }
      if (
        ["conflict", "invalid", "failed", "environment-failure"].includes(
          validation.status,
        )
      )
        throw new Error(
          `ratchet integration validation failed: ${JSON.stringify(validation)}`,
        );
      return null;
    }, "ratchet integration validation valid", 600);
    const validRatchetValidation = ratchetValidation as Record<
      string,
      any
    > | null;
    assert(validRatchetValidation);
    assert.notEqual(validRatchetValidation.validationRunId, runAId);
    assert.notEqual(
      validRatchetValidation.validationRunId,
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(validRatchetValidation.sourceRunId, runAId);
    assert.equal(
      validRatchetValidation.reviewRunId,
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(validRatchetValidation.baseRef, "refs/remotes/origin/dev");
    assert.equal(validRatchetValidation.baseCommit, head);
    assert.equal(
      validRatchetValidation.evaluatedCommit,
      publicationA.commitSha,
    );
    const ratchetValidationRunDetail = await detail(
      validRatchetValidation.validationRunId,
    );
    assert.equal(
      ratchetValidationRunDetail.run.task,
      "integration-validation",
    );
    assert.equal(ratchetValidationRunDetail.run.status, "succeeded");
    assert(
      ratchetValidationRunDetail.events.some(
        (event) => event.type === "validation.recorded",
      ),
    );
    assert(
      ratchetValidationRunDetail.artifacts?.some(
        (artifact) => artifact.kind === "integration-validation",
      ),
    );
    const sourceProofsBeforeIntegration = await client.get<
      Record<string, any>
    >(`/api/runs/${runAId}/proofs`);
    assert.equal(
      sourceProofsBeforeIntegration.integration.allowed,
      true,
    );
    assert(
      sourceProofsBeforeIntegration.integration.requiredKinds.includes(
        "review",
      ),
    );
    assert(
      sourceProofsBeforeIntegration.integration.requiredKinds.includes(
        "validation",
      ),
    );
    assert.equal(
      sourceProofsBeforeIntegration.acceptance.state,
      "delivery-accepted",
    );
    const directReview = await client.get<Record<string, any>>(
      `/api/runs/${runAId}/review`,
    );
    assert.equal(directReview.status, "approved");
    assert.equal(directReview.reviewRunId, approvedRatchetReview.reviewRunId);

    // Level 2 prepares integration evidence but refuses, recording the
    // impediment and keeping dev untouched.
    const levelTwoRefusal = await postJson(
      `/api/runs/${runAId}/integration`,
      {
        actor: { id: "operator-ratchet-level2", surface: "api" },
        reason: `tentar integrar PR ratchet com ${token}`,
        confirmation: { confirmed: true, by: "operator-ratchet-level2" },
        recommendation: {
          source: "model/decisions#v1",
          choice: "accepted",
          rationale: "ratchet candidate",
          reasoning: "private chain of thought",
        },
      },
    );
    assert.equal(levelTwoRefusal.status, 403);
    assert.equal(levelTwoRefusal.body.accepted, false);
    assert.equal(levelTwoRefusal.body.allowed, false);
    assert.equal(levelTwoRefusal.body.integrated, false);
    assert.equal(levelTwoRefusal.body.prepared, true);
    assert.equal(levelTwoRefusal.body.decision, "blocked");
    assert.equal(levelTwoRefusal.body.branch, "dev");
    assert.equal(levelTwoRefusal.body.operationKind, "authorize-integration");
    const levelTwoOperation = levelTwoRefusal.body.operation as Record<
      string,
      any
    >;
    assert.equal(levelTwoOperation.kind, "authorize-integration");
    assert.equal(levelTwoOperation.decision, "blocked");
    assert.equal(levelTwoOperation.effectiveChoice, "blocked");
    assert.equal(levelTwoOperation.result.requiredAutonomy, 3);
    assert.equal(levelTwoOperation.result.effectiveAutonomy, 2);
    assert.equal(levelTwoOperation.result.integrated, false);
    assert.equal(levelTwoOperation.result.prepared, true);
    assert.equal(
      levelTwoOperation.result.reviewRunId,
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(
      levelTwoOperation.result.validationRunId,
      validRatchetValidation.validationRunId,
    );
    assert.equal(
      validateOperationAudit(
        levelTwoOperation as unknown as Parameters<
          typeof validateOperationAudit
        >[0],
      ).ok,
      true,
    );
    assert(!JSON.stringify(levelTwoRefusal.body).includes(token));
    assert(
      !JSON.stringify(levelTwoRefusal.body).includes(
        "private chain of thought",
      ),
    );
    assert(!JSON.stringify(levelTwoRefusal.body).includes('"reasoning"'));
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM run_integrations WHERE run_id = ${sqlLiteral(runAId)}`,
      ),
      "0",
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(levelTwoOperation.id)} AND decision = 'blocked' AND effective_choice = 'blocked' AND kind = 'authorize-integration'`,
      ),
      "1",
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(levelTwoOperation.id)} AND (position(${sqlLiteral(token)} in row_to_json(o)::text) > 0 OR position('private chain of thought' in row_to_json(o)::text) > 0)`,
      ),
      "0",
    );
    assert(
      Number(
        psqlValue(
          `SELECT count(*) FROM events WHERE run_id = ${sqlLiteral(runAId)} AND type = 'integration.refused' AND data->>'operationKind' = 'authorize-integration' AND data->>'prepared' = 'true'`,
        ),
      ) >= 1,
    );
    assert.equal(
      execFileSync(
        "git",
        ["--git-dir", remotePath, "rev-parse", "refs/heads/dev"],
        { encoding: "utf8" },
      ).trim(),
      head,
    );
    const levelTwoCenter = await client.get<Record<string, any>>(
      `/api/decisions-center?projectId=${encodeURIComponent(projectA)}`,
    );
    assert(
      levelTwoCenter.approvals.some(
        (approval: Record<string, any>) =>
          approval.operationId === levelTwoOperation.id &&
          approval.kind === "authorize-integration" &&
          approval.status === "blocked",
      ),
    );
    assert(
      !JSON.stringify(levelTwoCenter).includes(token),
    );

    // Level 3 with current approved review and validation evidence merges the
    // small Ratchet commit into dev with sanitized audit.
    await createProject(projectA, profileA, {
      autonomy: 3,
      allowedRunnerProfiles: [profileA, reviewProfileA],
    });
    const levelThreeIntegration = await postJson(
      `/api/runs/${runAId}/integration`,
      {
        actor: { id: "operator-ratchet-level3", surface: "api" },
        reason: `integrar PR ratchet em dev com ${token}`,
        confirmation: { confirmed: true, by: "operator-ratchet-level3" },
        recommendation: {
          source: "model/decisions#v1",
          choice: "rejected",
          rationale: "confirmação humana",
          reasoning: "private chain of thought",
        },
      },
    );
    assert.equal(
      levelThreeIntegration.status,
      200,
      `ratchet integration failed: ${JSON.stringify(levelThreeIntegration.body)}`,
    );
    assert.equal(levelThreeIntegration.body.accepted, true);
    assert.equal(levelThreeIntegration.body.allowed, true);
    assert.equal(levelThreeIntegration.body.decision, "accepted");
    assert.equal(levelThreeIntegration.body.integrated, true);
    assert.equal(levelThreeIntegration.body.prepared, false);
    assert.equal(levelThreeIntegration.body.branch, "dev");
    assert.equal(levelThreeIntegration.body.state, "delivery-integrated");
    assert.equal(levelThreeIntegration.body.stateLabel, "Entrega integrada");
    const integratedCommit = levelThreeIntegration.body.integratedCommit as string;
    assert.match(integratedCommit, /^[a-f0-9]{40}$/);
    assert.notEqual(integratedCommit, head);
    assert.notEqual(integratedCommit, publicationA.commitSha);
    const integrationRecord = levelThreeIntegration.body.integrationRecord as Record<
      string,
      any
    >;
    assert.equal(integrationRecord.runId, runAId);
    assert.equal(integrationRecord.branch, "dev");
    assert.equal(integrationRecord.baseRef, "refs/remotes/origin/dev");
    assert.equal(integrationRecord.baseCommit, head);
    assert.equal(integrationRecord.evaluatedCommit, publicationA.commitSha);
    assert.equal(integrationRecord.integratedCommit, integratedCommit);
    assert.equal(
      integrationRecord.validationRunId,
      validRatchetValidation.validationRunId,
    );
    assert.equal(integrationRecord.status, "integrated");
    assert.equal(integrationRecord.cleanup.required, true);
    assert.equal(integrationRecord.cleanup.status, "completed");
    const levelThreeOperation = levelThreeIntegration.body.operation as Record<
      string,
      any
    >;
    assert.equal(levelThreeOperation.kind, "authorize-integration");
    assert.equal(levelThreeOperation.decision, "accepted");
    assert.equal(levelThreeOperation.effectiveChoice, "authorize-integration");
    assert.deepEqual(levelThreeOperation.actor, {
      id: "operator-ratchet-level3",
      surface: "api",
    });
    assert.equal(levelThreeOperation.result.integrated, true);
    assert.equal(levelThreeOperation.result.integratedCommit, integratedCommit);
    assert.equal(
      levelThreeOperation.result.reviewRunId,
      approvedRatchetReview.reviewRunId,
    );
    assert.equal(levelThreeOperation.result.reviewVerdict, "approved");
    assert.equal(
      levelThreeOperation.result.validationRunId,
      validRatchetValidation.validationRunId,
    );
    assert.equal(levelThreeOperation.result.branch, "dev");
    assert.equal(
      validateOperationAudit(
        levelThreeOperation as unknown as Parameters<
          typeof validateOperationAudit
        >[0],
      ).ok,
      true,
    );
    assert(!JSON.stringify(levelThreeIntegration.body).includes(token));
    assert(
      !JSON.stringify(levelThreeOperation).includes(
        "private chain of thought",
      ),
    );
    assert(!JSON.stringify(levelThreeOperation).includes('"reasoning"'));
    assert.equal(
      execFileSync(
        "git",
        ["--git-dir", remotePath, "rev-parse", "refs/heads/dev"],
        { encoding: "utf8" },
      ).trim(),
      integratedCommit,
    );
    assert.equal(
      spawnSync(
        "git",
        [
          "--git-dir",
          remotePath,
          "merge-base",
          "--is-ancestor",
          publicationA.commitSha,
          "refs/heads/dev",
        ],
        { stdio: "ignore" },
      ).status,
      0,
    );
    assert.equal(
      execFileSync("git", ["-C", repoPath, "rev-parse", "HEAD"], {
        encoding: "utf8",
      }).trim(),
      repoHeadBefore,
    );
    assert.equal(
      execFileSync("git", ["-C", repoPath, "status", "--porcelain"], {
        encoding: "utf8",
      }).trim(),
      repoStatusBefore,
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM run_integrations WHERE run_id = ${sqlLiteral(runAId)} AND status = 'integrated' AND integrated_commit = ${sqlLiteral(integratedCommit)} AND evaluated_commit = ${sqlLiteral(publicationA.commitSha)} AND validation_run_id = ${sqlLiteral(validRatchetValidation.validationRunId)}`,
      ),
      "1",
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(levelThreeOperation.id)} AND decision = 'accepted' AND effective_choice = 'authorize-integration' AND run_id = ${sqlLiteral(runAId)}`,
      ),
      "1",
    );
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM operations o WHERE o.id = ${sqlLiteral(levelThreeOperation.id)} AND (position(${sqlLiteral(token)} in row_to_json(o)::text) > 0 OR position('private chain of thought' in row_to_json(o)::text) > 0)`,
      ),
      "0",
    );
    for (const eventType of [
      "review.recorded",
      "review.approved",
      "validation.recorded",
      "operation.recorded",
      "integration.granted",
      "integration.recorded",
    ]) {
      assert(
        Number(
          psqlValue(
            `SELECT count(*) FROM events WHERE run_id = ${sqlLiteral(runAId)} AND type = ${sqlLiteral(eventType)}`,
          ),
        ) >= 1,
        `missing ratchet integration audit event ${eventType}`,
      );
    }
    assert.equal(
      psqlValue(
        `SELECT count(*) FROM events e WHERE e.run_id = ${sqlLiteral(runAId)} AND e.type IN ('review.recorded','review.approved','validation.recorded','operation.recorded','integration.granted','integration.recorded') AND (position(${sqlLiteral(token)} in row_to_json(e)::text) > 0 OR position('private chain of thought' in row_to_json(e)::text) > 0)`,
      ),
      "0",
    );
    const runAfterIntegration = await detail(runAId);
    assert.equal(runAfterIntegration.run.status, "succeeded");
    assert.equal(runAfterIntegration.acceptance?.state, "delivery-integrated");
    assert.equal(runAfterIntegration.acceptance?.stateLabel, "Entrega integrada");
    assert.equal(
      runAfterIntegration.integrationRecord?.integratedCommit,
      integratedCommit,
    );
    assert.equal(
      runAfterIntegration.review?.status,
      "approved",
    );
    const integrationGrantedEvent = runAfterIntegration.events.find(
      (event) => event.type === "integration.granted",
    );
    assert(integrationGrantedEvent);
    assert.equal(integrationGrantedEvent.data.review?.reviewRunId, approvedRatchetReview.reviewRunId);
    assert.equal(integrationGrantedEvent.data.review?.verdict, "approved");
    assert.equal(
      integrationGrantedEvent.data.validationRunId,
      validRatchetValidation.validationRunId,
    );
    assert(
      !JSON.stringify(integrationGrantedEvent.data).includes(token),
    );
    assert(
      !JSON.stringify(runAfterIntegration.events).includes(token),
    );
    const runShowAfterIntegration = cli("run", "show", runAId);
    assert(runShowAfterIntegration.includes("Entrega integrada"));
    assert(runShowAfterIntegration.includes("approved"));
    const proofsAfterIntegration = await client.get<Record<string, any>>(
      `/api/runs/${runAId}/proofs`,
    );
    assert.equal(
      proofsAfterIntegration.acceptance.state,
      "delivery-integrated",
    );
    assert.equal(
      proofsAfterIntegration.integrationRecord.integratedCommit,
      integratedCommit,
    );
    assert.equal(
      proofsAfterIntegration.integration.allowed,
      false,
    );
    const integrationView = await client.get<Record<string, any>>(
      `/api/runs/${runAId}/integration`,
    );
    assert.equal(integrationView.acceptance.state, "delivery-integrated");
    assert.equal(
      integrationView.integrationRecord.integratedCommit,
      integratedCommit,
    );
    reviewRunnerProcessA.kill("SIGKILL");
    await waitFor(
      async () =>
        reviewRunnerProcessA.exitCode !== null ||
        reviewRunnerProcessA.signalCode !== null,
      "ratchet review runner stop",
    );

    // Stop the first runner before testing clock de-duplication and the
    // oversized change scenario.
    runnerProcessA.kill("SIGKILL");
    await waitFor(
      async () =>
        runnerProcessA.exitCode !== null || runnerProcessA.signalCode !== null,
      "first ratchet runner stop",
    );
    await sleep(200);

    const enabledA = JSON.parse(
      cli(
        "ratchet",
        "configure",
        "--project",
        projectA,
        "--enable",
        "--interval-seconds",
        "3600",
        "--json",
      ),
    ) as Record<string, any>;
    assert.equal(enabledA.enabled, true);
    const notDue = await client.post<Record<string, any>>(
      "/api/maintenance/ratchet/trigger",
      { projectId: projectA, source: "clock" },
    );
    assert.equal(notDue.status, "skipped");
    assert.equal(notDue.reason, "ratchet-not-due");
    assert.equal(notDue.run, null);
    const runsBeforeLarge = Number(
      psqlValue(
        `SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectA)} AND task = 'ratchet'`,
      ),
    );
    assert.equal(runsBeforeLarge, 1);

    const itemLarge = JSON.parse(
      cli(
        "ratchet",
        "debt",
        "add",
        "--project",
        projectA,
        "--key",
        "pilot-ratchet-large",
        "--title",
        "Oversized debt change",
        "--description",
        "Change more lines than allowed by the bounded scope.",
        "--area",
        "docs",
        "--paths",
        "ratchet-debt.txt",
        "--evidence",
        "incident:LARGE-1",
        "--max-files",
        "1",
        "--max-changed-lines",
        "2",
        "--json",
      ),
    ) as Record<string, any>;
    assert.equal(itemLarge.key, "pilot-ratchet-large");
    const future = new Date(Date.now() + 7_200_000).toISOString();
    const tickLarge = await client.post<Record<string, any>>(
      "/api/maintenance/ratchet/tick",
      { projectId: projectA, now: future },
    );
    const largeOutcome = tickLarge.outcomes.find(
      (entry: Record<string, any>) => entry.projectId === projectA,
    );
    assert.equal(largeOutcome.status, "selected");
    assert.equal(largeOutcome.selection.debtItemKey, "pilot-ratchet-large");
    assert.equal(largeOutcome.selection.scope.maxChangedLines, 2);
    const largeRunId = largeOutcome.run.id as string;
    const workspaceLarge = join(root, "runtime-ratchet-large");
    const runnerProcessLarge = start("runner", {
      FACTORY_RUNNER_ID: "ratchet-large-runner",
      FACTORY_RUNNER_NAME: "Ratchet Large Runner",
      FACTORY_RUNNER_PROFILE: profileA,
      FACTORY_RUNNER_KIND: "dedicated",
      FACTORY_RUNNER_HOST: "ratchet-large-host",
      FACTORY_RUNNER_WORKSPACE_ROOT: workspaceLarge,
      FACTORY_RUNNER_TASKS: "ratchet",
      FACTORY_LOCK_PORT: String(ctx.lockPort),
      FACTORY_GITHUB_API_URL: githubUrl,
      FACTORY_GITHUB_TOKEN: token,
      FACTORY_RECONCILE_MS: "600000",
      FACTORY_OPENCODE_TIMEOUT_MS: "10000",
    });
    extraRunners.push(runnerProcessLarge);
    await waitFor(async () => {
      const runners = await client.get<
        Array<{
          id: string;
          health?: { status?: string };
          reconciliationRequired?: boolean;
        }>
      >("/api/runners");
      const entry = runners.find(
        (runner) => runner.id === "ratchet-large-runner",
      );
      return (
        entry?.health?.status === "healthy" &&
        entry.reconciliationRequired !== true
      );
    }, "large ratchet runner registration");
    const largeDetail = await waitForResult<
      Awaited<ReturnType<RatchetPilotContext["detail"]>>
    >(async () => {
      const current = await detail(largeRunId);
      return ["failed", "blocked", "cancelled", "expired", "succeeded"].includes(
        current.run.status,
      )
        ? current
        : null;
    }, "oversized ratchet run terminal state");
    assert.notEqual(largeDetail.run.status, "succeeded");
    assert(
      String(largeDetail.run.error ?? "").includes("ratchet scope violation"),
    );
    assert.equal(pulls.length, 1);
    const largePublication = await fetch(
      `${url}/api/runs/${largeRunId}/publication`,
    );
    assert.equal(largePublication.status, 404);

    // Scenario B: exhausted dedicated budget blocks a new Ratchet with a
    // recorded reason without creating a Run, Offer, reservation or runtime.
    const projectB = "fixture-ratchet-budget-block";
    await createProject(projectB, "ratchet-block-profile");
    await setMaintenanceLimits(projectB, 0, 1);
    JSON.parse(
      cli(
        "ratchet",
        "configure",
        "--project",
        projectB,
        "--interval-seconds",
        "3600",
        "--max-files",
        "2",
        "--max-changed-lines",
        "20",
        "--json",
      ),
    );
    JSON.parse(
      cli(
        "ratchet",
        "debt",
        "add",
        "--project",
        projectB,
        "--key",
        "pilot-ratchet-budget-block",
        "--title",
        "Blocked by budget",
        "--description",
        "Must not run without dedicated budget.",
        "--area",
        "docs",
        "--paths",
        "ratchet-debt.txt",
        "--evidence",
        "issue:#57",
        "--json",
      ),
    );
    const budgetBlocked = await client.post<Record<string, any>>(
      "/api/maintenance/ratchet/trigger",
      { projectId: projectB, source: "policy" },
    );
    assert.equal(budgetBlocked.status, "blocked");
    assert.equal(budgetBlocked.reason, "maintenance-budget-exhausted");
    assert.equal(budgetBlocked.run, null);
    assert.equal(budgetBlocked.selection.status, "blocked");
    assert.equal(budgetBlocked.selection.reason, "maintenance-budget-exhausted");
    assert.equal(
      Number(
        psqlValue(
          `SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectB)}`,
        ),
      ),
      0,
    );
    assert.equal(
      Number(
        psqlValue(
          `SELECT count(*) FROM runner_offers WHERE project_id = ${sqlLiteral(projectB)}`,
        ),
      ),
      0,
    );
    assert.equal(
      Number(
        psqlValue(
          `SELECT count(*) FROM capacity_reservations WHERE project_id = ${sqlLiteral(projectB)}`,
        ),
      ),
      0,
    );
    assert(
      Number(
        psqlValue(
          `SELECT count(*) FROM events WHERE type = 'ratchet.blocked' AND data->>'projectId' = ${sqlLiteral(projectB)} AND data->>'reason' = 'maintenance-budget-exhausted'`,
        ),
      ) >= 1,
    );
    const budgetOverview = await client.get<Record<string, any>>(
      `/api/maintenance/ratchet?projectId=${encodeURIComponent(projectB)}`,
    );
    assert.equal(budgetOverview.selections[0].status, "blocked");
    assert.equal(
      budgetOverview.selections[0].reason,
      "maintenance-budget-exhausted",
    );
    const budgetCli = cli("ratchet", "--project", projectB);
    assert(budgetCli.includes("maintenance-budget-exhausted"));
    const budgetMaintenanceCli = cli("maintenance", "show", projectB);
    assert(budgetMaintenanceCli.includes("maintenance-budget-exhausted"));
    assert(!JSON.stringify(budgetBlocked).includes(token));

    // Scenario C: exhausted dedicated capacity blocks a new Ratchet with a
    // recorded reason without creating a new Run, Offer, reservation or runtime.
    // Cancel any stale queued runs from earlier pilot fixtures so the active
    // maintenance Run below is the global queue head.
    psql(
      `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE status = 'queued'`,
    );
    const projectC = "fixture-ratchet-capacity-block";
    const profileC = "ratchet-cap-profile";
    const runnerC = "ratchet-cap-runner";
    const hostC = "ratchet-cap-host";
    await createProject(projectC, profileC);
    await setMaintenanceLimits(projectC, 1, 1);
    const heartbeatC = await registerManualRunner(
      runnerC,
      profileC,
      hostC,
    );
    const activeRetro = await client.post<Record<string, any>>("/api/runs", {
      projectId: projectC,
      task: "retro",
      ticketRef: "RATCHET-CAP-ACTIVE",
      prompt: "active maintenance run",
      priority: 100,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    assert.match(String(activeRetro.id), /^[0-9a-f-]{36}$/);
    assert.equal(activeRetro.status, "queued");
    createdDatabases.push(defaultRunDatabaseName(activeRetro.id));
    const queuedActiveDetail = await detail(activeRetro.id);
    assert.equal(queuedActiveDetail.run.status, "queued");
    assert.equal(queuedActiveDetail.run.projectId, projectC);
    assert.equal(queuedActiveDetail.run.task, "retro");
    const limitsBeforeClaim = await client.get<Record<string, any>>(
      `/api/maintenance/limits/${encodeURIComponent(projectC)}`,
    );
    assert.equal(limitsBeforeClaim.allowed, true);
    assert.equal(limitsBeforeClaim.budget?.configured, true);
    assert.equal(limitsBeforeClaim.budget?.limitUsd, 1);
    assert.equal(limitsBeforeClaim.capacity?.configured, true);
    assert.equal(limitsBeforeClaim.capacity?.maxConcurrentRuns, 1);
    assert.equal(limitsBeforeClaim.capacity?.activeRuns, 0);
    const queueHead = psqlValue(
      `SELECT id::text || '|' || project_id || '|' || task || '|' || priority::text || '|' || status
       FROM runs WHERE status = 'queued'
       ORDER BY priority DESC, created_at ASC
       LIMIT 1`,
    );
    assert.equal(
      queueHead.split("|")[0],
      activeRetro.id,
      `unexpected queue head: ${queueHead}`,
    );
    const withHeartbeatDuring = async <T>(
      action: () => Promise<T>,
    ): Promise<T> => {
      let pending = false;
      const timer = setInterval(() => {
        if (pending) return;
        pending = true;
        void heartbeatC()
          .catch(() => undefined)
          .finally(() => {
            pending = false;
          });
      }, 400);
      try {
        return await action();
      } finally {
        clearInterval(timer);
      }
    };
    let claimedActive: {
      run: Record<string, any>;
      offer: { id: string };
    } | null = null;
    for (let attempt = 0; attempt < 4 && !claimedActive; attempt += 1) {
      await heartbeatC();
      const claimed = await withHeartbeatDuring(() =>
        client.post<{
          run: Record<string, any>;
          offer: { id: string };
        } | null>("/api/runs/claim", { runnerId: runnerC }),
      );
      if (!claimed) continue;
      assert.equal(claimed.run.id, activeRetro.id);
      await heartbeatC();
      try {
        const confirmed = await withHeartbeatDuring(() =>
          client.post<{ run: Record<string, any> }>(
            `/api/offers/${claimed.offer.id}/confirm`,
            {
              runnerId: runnerC,
            },
          ),
        );
        assert.equal(confirmed.run.status, "running");
        claimedActive = claimed;
      } catch (error) {
        const state = await detail(activeRetro.id);
        if (state.run.status === "queued") continue;
        throw error;
      }
    }
    assert(claimedActive);
    assert.equal(claimedActive.run.id, activeRetro.id);
    JSON.parse(
      cli(
        "ratchet",
        "configure",
        "--project",
        projectC,
        "--interval-seconds",
        "3600",
        "--max-files",
        "2",
        "--max-changed-lines",
        "20",
        "--json",
      ),
    );
    JSON.parse(
      cli(
        "ratchet",
        "debt",
        "add",
        "--project",
        projectC,
        "--key",
        "pilot-ratchet-capacity-block",
        "--title",
        "Blocked by capacity",
        "--description",
        "Must not run when dedicated capacity is exhausted.",
        "--area",
        "docs",
        "--paths",
        "ratchet-debt.txt",
        "--evidence",
        "issue:#57",
        "--json",
      ),
    );
    const runsBeforeCapacity = Number(
      psqlValue(
        `SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectC)}`,
      ),
    );
    const offersBeforeCapacity = Number(
      psqlValue(
        `SELECT count(*) FROM runner_offers WHERE project_id = ${sqlLiteral(projectC)}`,
      ),
    );
    const capacityBlocked = await client.post<Record<string, any>>(
      "/api/maintenance/ratchet/trigger",
      { projectId: projectC, source: "policy" },
    );
    assert.equal(capacityBlocked.status, "blocked");
    assert.equal(capacityBlocked.reason, "maintenance-capacity-exhausted");
    assert.equal(capacityBlocked.run, null);
    assert.equal(
      capacityBlocked.selection.reason,
      "maintenance-capacity-exhausted",
    );
    assert.equal(
      Number(
        psqlValue(
          `SELECT count(*) FROM runs WHERE project_id = ${sqlLiteral(projectC)}`,
        ),
      ),
      runsBeforeCapacity,
    );
    assert.equal(
      Number(
        psqlValue(
          `SELECT count(*) FROM runner_offers WHERE project_id = ${sqlLiteral(projectC)}`,
        ),
      ),
      offersBeforeCapacity,
    );
    assert(
      Number(
        psqlValue(
          `SELECT count(*) FROM events WHERE type = 'ratchet.blocked' AND data->>'projectId' = ${sqlLiteral(projectC)} AND data->>'reason' = 'maintenance-capacity-exhausted'`,
        ),
      ) >= 1,
    );
    const capacityOverview = await client.get<Record<string, any>>(
      `/api/maintenance/ratchet?projectId=${encodeURIComponent(projectC)}`,
    );
    assert.equal(
      capacityOverview.selections[0].reason,
      "maintenance-capacity-exhausted",
    );
  } finally {
    fakeGitHub.stop(true);
  }
}
