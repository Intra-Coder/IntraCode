import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  client,
  detail,
  extraRunners,
  githubBaseUrl,
  githubIssues,
  githubPulls,
  githubSubIssues,
  models,
  markerLog,
  pilotLockPort,
  postStatus,
  root,
  startWith,
  status,
  waitUntil,
} from "./pilot-harness";
import type { StartupFacts } from "./pilot-startup";

const operator = { id: "pilot-operator", surface: "web" };
const projectId = "fixture-planning";

/** Answers of the architect, which the fake Harness prints line by line. */
export const planAnswerFile = (turn: "open" | "closed") =>
  join(root, `plan-${turn}.ndjson`);

function writeAnswer(turn: "open" | "closed", questions: string[]) {
  const plan = {
    reply: questions.length > 0 ? "Falta decidir o prazo." : "Plano fechado.",
    spec: {
      goal: "Calcular o frete do pedido",
      decisions: questions.length > 0 ? [] : ["Prazo máximo de 30 dias"],
      criteria: ["O pedido mostra o frete"],
      outOfScope: ["Rastreamento"],
      questions,
    },
    slices: ["S1", "S2"].map((key) => ({
      key,
      title: key === "S1" ? "Calcular frete" : "Mostrar frete",
      description: `Entrega ${key}`,
      dependencies: key === "S1" ? [] : ["S1"],
      readinessCriteria: [`${key} verificado`],
      paths: [`${key}.txt`],
    })),
  };
  const lines = [
    { type: "text", part: { type: "text", text: JSON.stringify(plan) } },
    {
      type: "step_finish",
      part: { type: "step-finish", reason: "stop" },
    },
  ];
  writeFileSync(
    planAnswerFile(turn),
    `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`,
  );
}

/**
 * From a conversation to delivered slices: the architect answers in read-only
 * Runs, a person approves one version, the Spec becomes Issues, and one
 * dispatch creates the Runs that the work graph then releases in order.
 */
export async function verifyPlanning({ fixtureRepo }: StartupFacts) {
  const repo = join(root, "repo-planning");
  const remote = join(root, "remote-planning.git");
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  git("init", "--bare", "-q", "-b", "dev", remote);
  git("-C", fixtureRepo, "push", "-q", remote, "HEAD:refs/heads/dev");
  git("clone", "-q", remote, repo);
  const base = git("-C", repo, "rev-parse", "HEAD");
  writeAnswer("open", ["Qual o prazo máximo?"]);
  writeAnswer("closed", []);
  const project = {
    id: projectId,
    name: projectId,
    repoPath: repo,
    gitRemote: remote,
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["planning-profile"],
      maxConcurrentRuns: 1,
    },
    github: {
      repository: "acme/fixture",
      allowedLabels: [],
      allowedCommands: [],
      taskMapping: {},
      publishDecomposition: "none",
    },
  };
  await client.post("/api/projects", project);
  const startRunner = (id: string, runtime: string, lockPort: number) =>
    extraRunners.push(
      startWith("runner", {
        FACTORY_RUNNER_ID: id,
        FACTORY_RUNNER_NAME: id,
        FACTORY_RUNNER_PROFILE: "planning-profile",
        FACTORY_RUNNER_HOST: `${id}-host`,
        FACTORY_RUNNER_KIND: "dedicated",
        FACTORY_WORKSPACE_ROOT: join(root, runtime),
        FACTORY_LOCK_PORT: String(lockPort),
        FACTORY_OPENCODE_TIMEOUT_MS: "25000",
        FACTORY_GITHUB_API_URL: githubBaseUrl,
        FACTORY_GITHUB_TOKEN: "pilot-github-token",
      }),
    );
  startRunner("planning-runner", "runtime-planning", pilotLockPort + 60);

  const operate = (kind: string, input: Record<string, unknown>) =>
    postStatus("/api/operations", {
      kind,
      projectId,
      actor: operator,
      confirmation: { confirmed: true, by: operator.id },
      input,
    });
  const first = await operate("discuss-spec", {
    title: "PLANEJAR-FRETE",
    message: "Quero mostrar o frete no pedido",
  });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const { specId } = first.body as { specId: string };
  const second = { specId, message: "O prazo máximo é de 30 dias" };
  const early = await operate("discuss-spec", second);
  assert.equal(early.status, 409, JSON.stringify(early.body));
  await status(String(first.body.runId), "succeeded");
  const openVersion = await operate("dispatch-spec", { specId, version: 1 });
  assert.equal(openVersion.status, 409, JSON.stringify(openVersion.body));
  assert.match(String(openVersion.body.error), /open question/);

  const next = await operate("discuss-spec", second);
  assert.equal(next.status, 201, JSON.stringify(next.body));
  await status(String(next.body.runId), "succeeded");
  // The second Run received the first version instead of the whole history.
  const prompts = readFileSync(markerLog, "utf8");
  assert.match(prompts, /Spec atual \(versão 1\)/);
  const spec = await client.get<{
    currentVersion: number;
    turns: { reply: string }[];
    slices: { id: string; key: string }[];
  }>(`/api/specs/${specId}`);
  assert.equal(spec.currentVersion, 2);
  assert.deepEqual(
    spec.turns.map(({ reply }) => reply),
    ["Falta decidir o prazo.", "Plano fechado."],
  );

  const published = await operate("publish-spec", { specId, version: 2 });
  assert.equal(published.status, 201, JSON.stringify(published.body));
  const again = await operate("publish-spec", { specId, version: 2 });
  assert.equal(again.status, 201);
  assert.equal(githubIssues.length, 3, "publishing twice creates nothing new");
  assert.match(githubIssues[0]!.body, /- \[ \] O pedido mostra o frete/);
  assert.equal(githubSubIssues.length, 2);

  const dispatched = await operate("dispatch-spec", { specId, version: 2 });
  assert.equal(dispatched.status, 201, JSON.stringify(dispatched.body));
  const runOf = Object.fromEntries(
    (dispatched.body.runs as { slice: string; runId: string }[]).map(
      ({ slice, runId }) => [slice, runId],
    ),
  );
  const repeated = await operate("dispatch-spec", { specId, version: 2 });
  assert.deepEqual(repeated.body.runs, dispatched.body.runs);

  await status(runOf.S1!, "succeeded");
  const delivered = await detail(runOf.S1!);
  assert.equal(
    delivered.run.ticketRef,
    `acme/fixture#${githubIssues[1]!.number}`,
  );
  assert(
    githubPulls.some((pull) => pull.head.ref === `factory/run/${runOf.S1}`),
    "the slice was delivered as a pull request",
  );
  assert.equal((await detail(runOf.S2!)).run.status, "queued");
  // Nobody integrates here, so a person declares the first slice finished.
  const done = await operate("set-work-completion", {
    ref: `slice:${spec.slices.find(({ key }) => key === "S1")!.id}`,
    reason: "integrado no piloto",
  });
  assert.equal(done.status, 201, JSON.stringify(done.body));
  await status(runOf.S2!, "succeeded");

  await waitUntil(
    async () =>
      Object.values(runOf).every(
        (runId) =>
          !existsSync(join(root, "runtime-planning", runId, "worktree")),
      ),
    "planning worktrees removed",
  );
  // Two Runners deliver two independent tickets at the same time.
  startRunner("planning-runner-b", "runtime-planning-b", pilotLockPort + 61);
  // The reviews of the slices above must not keep one of the two busy.
  await waitUntil(
    async () =>
      (
        await client.get<{ projectId: string; status: string }[]>("/api/runs")
      ).every(
        (run) =>
          run.projectId !== projectId ||
          ["succeeded", "failed", "blocked"].includes(run.status),
      ),
    "planning reviews to end",
  );
  const parallel = `${projectId}-parallel`;
  await client.post("/api/projects", {
    ...project,
    id: parallel,
    name: parallel,
    policy: { ...project.policy, maxConcurrentRuns: 2 },
  });
  const together = await Promise.all(
    ["MEET-A", "MEET-B"].map((ticketRef) =>
      client.post<{ id: string }>("/api/runs", {
        projectId: parallel,
        task: "implement",
        ticketRef,
        prompt: ticketRef,
      }),
    ),
  );
  for (const { id } of together) await status(id, "succeeded");
  const ran = await Promise.all(together.map(({ id }) => detail(id)));
  assert.deepEqual(ran.map(({ run }) => run.assignedRunner).sort(), [
    "planning-runner",
    "planning-runner-b",
  ]);
  for (const { id } of together)
    assert(
      githubPulls.some((pull) => pull.head.ref === `factory/run/${id}`),
      "each Run delivered its own pull request",
    );

  assert.equal(git("-C", repo, "rev-parse", "HEAD"), base);
  assert.equal(git("-C", repo, "status", "--porcelain"), "");
}
