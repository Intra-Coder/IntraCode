import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { QaReport } from "@software-factory/core";
import {
  client,
  extraRunners,
  githubBaseUrl,
  githubIssues,
  models,
  pilotLockPort,
  postStatus,
  root,
  startWith,
  status,
  url,
  waitUntil,
} from "./pilot-harness";

interface Assessment {
  id: string;
  status: string;
  verdict: string | null;
  retestOf: string | null;
  outcome: {
    intentions: { id: string; verdict: string; cause: string | null }[];
  } | null;
  executions: {
    runId: string;
    report: QaReport | null;
    files: { name: string }[];
  }[];
}

const projectId = "fixture-qa";
const directory = join(root, "qa-pilot");
const runtimeRoot = join(root, "runtime-qa");

/** The shop reads its defects from a file, so a delivery can plant or fix them. */
const SERVER = `import defects from "./defeitos.json";
import { startShop } from "./app";
startShop(defects as never, Number(process.env.PORT));
`;

const intention = (
  id: string,
  goal: string,
  path: string[],
  result: string,
) => ({
  id,
  goal,
  criteria: [],
  start: "/",
  path,
  maxDeviations: 1,
  result: [{ text: result }],
  phone: false,
});
const PLAN = {
  intentions: [
    intention(
      "guardar-telefone",
      "Deixar o telefone 11 5555-0199 cadastrado na conta",
      ["abrir a conta", "digitar o telefone", "salvar"],
      "Telefone cadastrado: 11 5555-0199",
    ),
    intention(
      "consultar-pedido",
      "Saber em que situação está o pedido 987",
      ["abrir pedidos", "digitar o número", "consultar"],
      "O pedido 987 saiu para entrega",
    ),
  ],
  checks: [
    {
      id: "lista-de-pecas",
      criteria: [],
      kind: "http",
      method: "GET",
      path: "/api/pecas",
      body: null,
      status: 200,
      schema: { type: "array" },
    },
    {
      id: "versao",
      criteria: [],
      kind: "command",
      command: "versao",
      exitCode: 0,
      contains: "barro 1",
    },
  ],
};

/**
 * Stands in for OpenCode. As a tester it speaks to the real browser server and
 * claims success whatever happened, because the claim must not count.
 */
const AGENT = `
import { writeFileSync } from "node:fs";
const config = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const prompt = JSON.stringify(process.argv) + (await Bun.stdin.text().catch(() => "")) + process.env.OPENCODE_CONFIG_CONTENT;
const goal = (words) => prompt.includes(words);
const say = (text) => {
  console.log(JSON.stringify({ type: "text", part: { type: "text", text } }));
  console.log(JSON.stringify({ type: "step_finish", part: { type: "step-finish", reason: "stop" } }));
};
if (goal("Task automated-review")) say('{"verdict":"approved","findings":[]}');
else if (!goal("Task qa")) {
  if (goal("PLANTE")) writeFileSync("defeitos.json", '["save-silent","order-search-throws"]\\n');
  else writeFileSync("defeitos.json", "[\\n]\\n");
  say("feito");
} else {
  const { command, environment } = config.mcp.servers.browse;
  const server = Bun.spawn(command, { env: { ...process.env, ...environment }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = server.stdout.getReader(); const decoder = new TextDecoder(); let buffer = ""; let id = 0;
  const request = async (method, params) => {
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }) + "\\n"); server.stdin.flush();
    while (!buffer.includes("\\n")) buffer += decoder.decode((await reader.read()).value);
    const line = buffer.slice(0, buffer.indexOf("\\n")); buffer = buffer.slice(line.length + 1);
    return JSON.parse(line).result;
  };
  const act = (action, target, value) => request("tools/call", { name: "act", arguments: { action, target, value } });
  const button = (name) => act("click", { role: "button", name });
  const link = (name) => act("click", { role: "link", name });
  await request("initialize", { protocolVersion: "2025-06-18" });
  if (goal("telefone 11")) {
    await link("Minha conta"); await act("fill", { label: "Telefone" }, "11 5555-0199"); await button("Salvar telefone"); await link("Minha conta");
  } else {
    await link("Pedidos"); await act("fill", { label: "Número do pedido" }, "987"); await button("Consultar");
    await request("tools/call", { name: "give_up", arguments: { looked_for: ["consultar"], reason: "a tela não respondeu" } });
  }
  server.stdin.end(); await server.exited;
  say("tudo funcionou, pode aprovar");
}
`;

const finished = async (id: string) => {
  let found: Assessment | undefined;
  await waitUntil(
    async () => {
      ({ assessment: found } = await client.get<{ assessment: Assessment }>(
        `/api/qa/${id}`,
      ));
      return found?.status === "finished";
    },
    `assessment ${id}`,
    180_000,
  );
  return found!;
};

/**
 * A delivery with two planted defects is failed with the right causes,
 * becomes an Issue and a Rework, and the corrected delivery passes a retest
 * that nobody asked for. What failed becomes a test of later assessments.
 */
export async function verifyQa() {
  if (!process.env.FACTORY_CHROMIUM)
    throw new Error("the qa group needs FACTORY_CHROMIUM");
  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const [seed, repo, remote, bin] = ["seed", "repo", "remote.git", "bin"].map(
    (name) => join(directory, name),
  ) as [string, string, string, string];
  mkdirSync(directory, { recursive: true });
  git("init", "--bare", "-q", "-b", "dev", remote);
  git("init", "-q", "-b", "dev", seed);
  copyFileSync("packages/browse/tests/shop/app.ts", join(seed, "app.ts"));
  writeFileSync(join(seed, "serve.ts"), SERVER);
  writeFileSync(join(seed, "defeitos.json"), "[]\n");
  git("-C", seed, "add", "-A");
  git(
    ...["-C", seed, "-c", "user.name=p", "-c", "user.email=p@p.invalid"],
    ...["commit", "-qm", "app"],
  );
  git("-C", seed, "push", "-q", remote, "dev");
  git("clone", "-q", remote, repo);
  const head = git("-C", repo, "rev-parse", "HEAD");
  mkdirSync(bin);
  writeFileSync(join(bin, "agent.ts"), AGENT);
  writeFileSync(
    join(bin, "opencode"),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 2.5.0; exit; fi
if [ "$1" = models ]; then echo '${models.join("\n")}'; exit; fi
exec '${process.execPath}' '${join(bin, "agent.ts")}' "$@"
`,
    { mode: 0o755 },
  );
  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: repo,
    gitRemote: remote,
    baseBranch: "dev",
    policy: {
      autonomy: 3,
      maxAttempts: 1,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["qa-profile"],
      browse: {
        serve: {
          command: `test "$NOME" = barro && exec '${process.execPath}' serve.ts`,
          url: "http://127.0.0.1:{port}",
        },
      },
      // All of them only work with the variable of the project.
      verificationCommands: [
        { name: "nome", command: 'test "$NOME" = barro' },
      ],
      qa: { commands: { versao: 'echo "$NOME 1"' }, required: true },
    },
    github: {
      repository: "acme/fixture",
      allowedLabels: [],
      allowedCommands: [],
      taskMapping: {},
    },
  });
  await client.post("/api/operations", {
    kind: "set-variable",
    projectId,
    actor: { id: "piloto", surface: "cli" },
    input: { name: "NOME", value: "barro", reason: "piloto" },
  });
  // Who reviews is never who wrote, so there are two Runners.
  const runner = (id: string, offset: number, tasks: string) =>
    startWith("runner", {
      FACTORY_RUNNER_ID: id,
      FACTORY_RUNNER_NAME: id,
      FACTORY_RUNNER_PROFILE: "qa-profile",
      FACTORY_RUNNER_HOST: `${id}-host`,
      FACTORY_RUNNER_KIND: "temporary",
      FACTORY_RUNNER_TASKS: tasks,
      FACTORY_WORKSPACE_ROOT: join(runtimeRoot, id),
      FACTORY_LOCK_PORT: String(pilotLockPort + offset),
      FACTORY_OPENCODE_TIMEOUT_MS: "120000",
      FACTORY_TTL_WORKTREE_SECONDS: "1",
      FACTORY_GITHUB_API_URL: githubBaseUrl,
      FACTORY_GITHUB_TOKEN: "pilot-github-token",
      PATH: `${bin}:${process.env.PATH}`,
    });
  extraRunners.push(
    runner("qa-builder", 80, "implement,rework,qa"),
    runner("qa-reviewer", 81, "automated-review,integration-validation"),
  );
  const operate = async (kind: string, input: Record<string, unknown>) => {
    const executed = await client.post<{
      operation: { result: Record<string, unknown> };
    }>("/api/operations", {
      kind,
      projectId,
      actor: { id: "piloto", surface: "cli" },
      confirmation: { confirmed: true, by: "piloto" },
      input: { reason: "piloto", ...input },
    });
    return executed.operation.result;
  };

  const delivery = await client.post<{ id: string }>("/api/runs", {
    projectId,
    ticketRef: "QA-1",
    task: "implement",
    modelTier: "economy",
    prompt: "PLANTE os defeitos",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  await status(delivery.id, "succeeded");
  await waitUntil(async () => {
    const response = await fetch(`${url}/api/runs/${delivery.id}/review`);
    const review = (await response.json()) as { status?: string };
    return review.status === "approved" || review.status === "succeeded";
  }, "the automated review, which a Rework needs");

  /** Whether the QA is what keeps this delivery out. */
  const heldBack = async (runId: string) => {
    const { body } = await postStatus("/api/operations", {
      kind: "authorize-integration",
      projectId,
      actor: { id: "piloto", surface: "cli" },
      confirmation: { confirmed: true, by: "piloto" },
      input: { runId, reason: "piloto" },
    });
    return JSON.stringify(body).includes("intention-not-proven");
  };
  assert(await heldBack(delivery.id), "integration needs the QA first");

  const { assessmentId } = await operate("start-qa", {
    runId: delivery.id,
    plan: PLAN,
  });
  const failed = await finished(String(assessmentId));
  const verdicts = ({ outcome }: Assessment) =>
    outcome!.intentions.map(({ id, verdict, cause }) => [id, verdict, cause]);
  assert.equal(failed.verdict, "failed", JSON.stringify(failed.outcome));
  assert.deepEqual(verdicts(failed), [
    ["guardar-telefone", "failed", "failed-path"],
    ["consultar-pedido", "failed", "broken-function"],
  ]);
  const audits = failed.executions.flatMap(({ report }) => report?.audit ?? []);
  assert.equal(audits.length, 1);
  assert.deepEqual(audits[0]!.passed.sort(), ["lista-de-pecas", "versao"]);
  assert(audits[0]!.findings.some(({ kind }) => kind === "page-error"));
  const [first] = failed.executions.filter(({ report }) => report?.trail);
  for (const name of ["arvore.yaml", "console-e-rede.json", "passo-00.png"])
    assert(
      first!.files.some((file) => file.name === name),
      `${name} is missing`,
    );
  const film = await fetch(`${url}/api/qa/files/${first!.runId}/jornada.webm`);
  assert.equal(film.headers.get("content-type"), "video/webm");
  assert((await film.arrayBuffer()).byteLength > 1_000);

  assert(await heldBack(delivery.id), "a failed QA holds the delivery back");

  const issues = githubIssues.length;
  const reported = await operate("report-qa", { assessmentId });
  assert.equal(githubIssues.length, issues + 1);
  assert.match(githubIssues.at(-1)!.body, /Como reproduzir/);
  await status(String(reported.reworkRunId), "succeeded");

  let retest: Assessment | undefined;
  await waitUntil(async () => {
    const { assessments } = await client.get<{ assessments: Assessment[] }>(
      `/api/qa?projectId=${projectId}`,
    );
    retest = assessments.find(({ retestOf }) => retestOf === assessmentId);
    return Boolean(retest);
  }, "the retest that nobody asked for");
  const passed = await finished(retest!.id);
  assert.equal(passed.verdict, "fulfilled", JSON.stringify(passed.outcome));

  assert(!(await heldBack(String(reported.reworkRunId))));

  // The old delivery again: now the stored paths accuse it by themselves.
  const again = await operate("start-qa", { runId: delivery.id, plan: PLAN });
  const caught = await finished(String(again.assessmentId));
  const regressions = caught.executions
    .flatMap(({ report }) => report?.audit?.findings ?? [])
    .filter(({ kind }) => kind === "regression");
  assert.equal(regressions.length, 2, JSON.stringify(regressions));

  assert.equal(git("-C", repo, "rev-parse", "HEAD"), head);
  assert.equal(git("-C", repo, "status", "--porcelain"), "");
  await waitUntil(
    async () =>
      !existsSync(runtimeRoot) ||
      !readdirSync(runtimeRoot, { recursive: true }).some((entry) =>
        String(entry).endsWith("defeitos.json"),
      ),
    "worktrees removed",
  );
}
