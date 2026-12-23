import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  cli,
  client,
  create,
  detail,
  models,
  postStatus,
  root,
  runtime,
  status,
  url,
  wait,
  waitUntil,
} from "./pilot-harness";
import type { StartupFacts } from "./pilot-startup";

const operator = { id: "pilot-operator", surface: "web" };

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** A person cancels a Run that is executing and redirects one that waits. */
export async function verifyRunControl(
  input: Pick<
    StartupFacts,
    "fixtureRepo" | "fixtureHeadBefore" | "fixtureStatusBefore"
  >,
) {
  await client.post("/api/projects", {
    id: "fixture-control",
    name: "fixture-control",
    repoPath: input.fixtureRepo,
    gitRemote: "local",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => `${model}#low`),
    },
  });
  const running = await create("CANCEL-HOLD", "explore", 1, {
    projectId: "fixture-control",
  });
  await status(running.id, "running");
  const pidFile = join(root, "cancel-hold.pid");
  await wait(async () => existsSync(pidFile));
  const harnessPid = Number(readFileSync(pidFile, "utf8"));
  assert(isAlive(harnessPid));

  const cancel = {
    kind: "cancel-run",
    projectId: "fixture-control",
    actor: operator,
    input: { runId: running.id, reason: "pedido errado" },
  };
  assert((await postStatus("/api/operations", cancel)).status >= 400);
  assert.equal((await detail(running.id)).run.status, "running");
  const accepted = await postStatus("/api/operations", {
    ...cancel,
    confirmation: { confirmed: true, by: operator.id },
  });
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));

  await waitUntil(
    async () => !isAlive(harnessPid),
    "cancelled harness stopped",
  );
  // Undelivered work is never discarded: the worktree waits for recovery.
  await waitUntil(
    async () =>
      (await detail(running.id)).events.some(
        (event) => event.type === "cleanup.blocked",
      ),
    "cancelled Run preserved",
  );
  assert(existsSync(join(runtime(running.id), "worktree")));
  const cancelled = await detail(running.id);
  assert.equal(cancelled.run.status, "cancelled");
  assert.equal(cancelled.run.error, "cancelled: pedido errado");
  assert(!cancelled.events.some((event) => event.type === "run.succeeded"));

  // A Run aimed at a Runner that never comes waits until someone redirects it.
  const directed = await client.post<{ run: { id: string } }>("/api/triggers", {
    projectId: "fixture-control",
    task: "explore",
    ticketRef: "DIRECTED",
    prompt: "read",
    runnerId: "absent-runner",
    model: `${models[1]}#low`,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    actor: operator,
  });
  await Bun.sleep(1000);
  assert.equal((await detail(directed.run.id)).run.status, "queued");
  const redirect = cli([
    "run",
    "redirect",
    directed.run.id,
    "--runner",
    "fixture",
    "--reason",
    "Runner fora do ar",
  ]);
  assert.equal(redirect.status, 0, redirect.stderr);
  await status(directed.run.id, "succeeded");
  const finished = await detail(directed.run.id);
  assert.equal(finished.run.assignedRunner, "fixture");
  // The fixed model wins over the cheaper one the policy would try first.
  assert.deepEqual(
    finished.events
      .filter((event) => event.type === "model.attempt")
      .map((event) => event.data.model),
    [`${models[1]}#low`],
  );

  const git = (...args: string[]) =>
    execFileSync("git", ["-C", input.fixtureRepo, ...args], {
      encoding: "utf8",
    });
  assert.equal(git("rev-parse", "HEAD").trim(), input.fixtureHeadBefore.trim());
  assert.equal(
    git("status", "--porcelain").trim(),
    input.fixtureStatusBefore.trim(),
  );
}

/**
 * Feedback on an approved delivery starts one Rework on the same branch and
 * pull request, and the new commit gets a new review.
 */
export async function verifyFeedbackRework(input: {
  deliveredRunId: string;
  pull: { number: number; body: string; head: { ref: string } };
  reviewRemote: string;
}) {
  const { deliveredRunId, pull, reviewRemote } = input;
  const reviewOf = async (runId: string) => {
    const response = await fetch(`${url}/api/runs/${runId}/review`);
    return response.ok
      ? ((await response.json()) as Record<string, unknown>)
      : null;
  };
  await waitUntil(
    async () => (await reviewOf(deliveredRunId))?.status === "approved",
    "delivery approved before the feedback",
  );
  const request = {
    kind: "request-rework",
    projectId: "fixture-review",
    actor: operator,
    input: {
      runId: deliveredRunId,
      feedback: "o frete ficou de fora",
      file: "frete.txt",
      reason: `Comentário no PR #${pull.number}`,
    },
  };
  const accepted = await postStatus("/api/operations", request);
  assert.equal(accepted.status, 201, JSON.stringify(accepted.body));
  assert((await postStatus("/api/operations", request)).status >= 400);

  const rework = await client.get<Record<string, any>>(
    `/api/runs/${deliveredRunId}/rework`,
  );
  assert.equal(rework.findings.length, 1);
  assert.equal(rework.findings[0].description, "o frete ficou de fora");
  const reworkRunId = rework.reworkRunId as string;
  await status(reworkRunId, "succeeded");
  const publication = (
    await client.get<Record<string, any>>(`/api/runs/${deliveredRunId}/rework`)
  ).publication;
  assert.equal(publication.branch, pull.head.ref);
  assert.equal(publication.prNumber, pull.number);
  assert(pull.body.includes(publication.commitSha));
  const head = execFileSync(
    "git",
    ["ls-remote", reviewRemote, `refs/heads/${pull.head.ref}`],
    { encoding: "utf8" },
  ).split(/\s/)[0];
  assert.equal(head, publication.commitSha);
  await waitUntil(async () => {
    const review = await reviewOf(reworkRunId);
    return (
      review?.status === "approved" &&
      review.evaluatedCommit === publication.commitSha
    );
  }, "the corrected commit was reviewed again");

  // Leave nothing queued: a full queue would hold back the next scenarios.
  await waitUntil(async () => {
    const mine = (
      await client.get<Array<Record<string, string>>>("/api/runs?limit=500")
    ).filter(
      (run) =>
        run.ticketRef === "FEEDBACK-APPROVED" &&
        run.task === "integration-validation",
    );
    for (const run of mine)
      if (!["cancelled", "succeeded", "failed"].includes(run.status!))
        await postStatus("/api/operations", {
          kind: "cancel-run",
          actor: operator,
          input: { runId: run.id, reason: "fim do cenário" },
          confirmation: { confirmed: true, by: operator.id },
        });
    return (
      mine.length >= 2 &&
      mine.every((run) =>
        ["cancelled", "succeeded", "failed"].includes(run.status!),
      )
    );
  }, "scenario queue drained");
}
