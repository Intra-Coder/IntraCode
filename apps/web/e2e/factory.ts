import { execFileSync, spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  evaluateCiExperiment,
  issueAccessToken,
  runPublicationBranch,
} from "@software-factory/core";
import { FactoryStore } from "@software-factory/store";
import { seedScreens } from "./screens";

const ROOT = join(import.meta.dir, "../../..");
const COMMENT = "O total ignora o frete.";

const freePort = () => {
  const probe = Bun.serve({ port: 0, fetch: () => new Response() });
  const { port } = probe;
  probe.stop(true);
  return port;
};

/** A repository with one commit on `dev` and one delivery on top of it. */
function createRepository(path: string) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=e2e",
        "-c",
        "user.email=e2e@factory.invalid",
        "-C",
        path,
        ...args,
      ],
      { encoding: "utf8" },
    ).trim();
  git("init", "-qb", "dev");
  writeFileSync(join(path, "total.ts"), "export const total = 1;\n");
  writeFileSync(
    join(path, ".env.example"),
    `# Quantos dias a entrega pode levar, no máximo
SHIPPING_DAYS=30
# Nome que aparece no topo da loja
STORE_NAME=Loja
# Chave do serviço de pagamento, em modo de teste
PAYMENT_KEY=
# Para onde vai a cópia de cada pedido
ORDERS_EMAIL=pedidos@example.com
`,
  );
  git("add", "-A");
  git("commit", "-qm", "base");
  const base = git("rev-parse", "HEAD");
  writeFileSync(join(path, "total.ts"), "export const total = 2;\n");
  git("commit", "-qam", "delivery");
  return { base, delivery: git("rev-parse", "HEAD") };
}

/** Answers the two GitHub reads that the panel depends on. */
const fakeGitHub = () =>
  Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/repos/acme/shop/pulls/7/comments")
        return Response.json([
          {
            id: 31,
            user: { login: "ana" },
            path: "total.ts",
            line: 1,
            body: COMMENT,
            html_url: "https://github.com/acme/shop/pull/7#r31",
          },
        ]);
      return Response.json([]);
    },
  });

/**
 * Starts the real Orchestrator with its own database, access control on, and
 * enough state to show every page.
 */
export async function startFactory() {
  const directory = mkdtempSync(join(tmpdir(), "sf-panel-"));
  const database = `sf_panel_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const admin =
    process.env.FACTORY_TEST_DATABASE_URL ?? "postgres:///postgres?host=/tmp";
  const sql = (text: string, url = admin) =>
    execFileSync("psql", [url, "-qAtc", text], { encoding: "utf8" });
  sql(`CREATE DATABASE "${database}"`);
  const databaseUrl = new URL(admin);
  databaseUrl.pathname = `/${database}`;
  const store = new FactoryStore(databaseUrl.toString());
  await store.init();
  const commits = createRepository(directory);
  const github = fakeGitHub();

  await store.upsertProject({
    id: "shop",
    name: "Loja",
    repoPath: directory,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 2,
      allowedModels: ["openai/gpt-economy#low", "openai/gpt-strong#high"],
      allowedRunnerProfiles: ["linux"],
      maxAttemptCostUsd: 2,
      maxAttempts: 2,
      browse: {
        serve: {
          command: "bun run dev --port {port}",
          url: "http://localhost:{port}",
        },
      },
    },
  });
  await store.upsertProject({
    id: "site",
    name: "Site",
    repoPath: join(directory, "site"),
    gitRemote: "local",
    baseBranch: "dev",
    policy: { autonomy: 1, allowedModels: ["openai/gpt-economy#low"] },
  });
  for (const [id, load] of [
    ["mini-1", 0.6],
    ["nuc-2", 3.4],
  ] as const) {
    const identity = {
      id,
      name: id,
      kind: "dedicated" as const,
      host: `${id}.lan`,
      workspaceRoot: `/srv/${id}`,
    };
    await store.registerRunner({
      ...identity,
      profile: "linux",
      capabilities: {
        tasks: ["explore", "implement", "rework", "qa", "dispatch"],
      },
      measurementLimits: [],
      margins: {
        minFreeDiskMb: 5120,
        minFreeMemoryMb: 1024,
        maxLoadPerCpu: 0.85,
        maxConcurrentRuns: 2,
        diskReserveMb: 2048,
        memoryReserveMb: 512,
      },
    });
    await store.heartbeatRunner(
      {
        ...identity,
        totalDiskMb: 512_000,
        freeDiskMb: 190_000,
        totalMemoryMb: 32_768,
        availableMemoryMb: 21_000,
        swapUsedMb: 0,
        cpuCount: 8,
        load1: load,
        load5: load,
        load15: load,
        activeRuns: 0,
        measuredAt: new Date().toISOString(),
        reconciled: true,
      },
      { heartbeatTtlMs: 3_600_000 },
    );
  }

  const run = async (
    task: "explore" | "implement",
    ticketRef: string,
    prompt: string,
    change = "",
  ) => {
    const { id } = await store.createRun({
      projectId: "shop",
      task,
      ticketRef,
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    if (change)
      sql(
        `UPDATE runs SET ${change} WHERE id = '${id}'`,
        databaseUrl.toString(),
      );
    return id;
  };
  const ended =
    "started_at = now() - interval '9 minutes', finished_at = now()";
  const result = JSON.stringify({
    baseCommit: commits.base,
    commitSha: commits.delivery,
  });
  const runs = {
    delivered: await run(
      "implement",
      "acme/shop#12",
      "Mostrar o frete no resumo do pedido",
      "status='running', assigned_runner='mini-1'",
    ),
    blocked: await run(
      "implement",
      "acme/shop#13",
      "Vender para fora do Brasil",
      `status='blocked', assigned_runner='nuc-2', error='Em que moeda o preço aparece para quem compra de fora?', ${ended}`,
    ),
    failed: await run(
      "explore",
      "acme/shop#14",
      "Por que o carrinho esvazia depois do login?",
      `status='failed', assigned_runner='nuc-2', error='verification failed', ${ended}`,
    ),
    queued: await run(
      "explore",
      "acme/shop#15",
      "Quanto tempo leva a entrega para o Norte?",
    ),
  };
  const publication = {
    runId: runs.delivered,
    runnerId: "mini-1",
    repository: "acme/shop",
    branch: runPublicationBranch(runs.delivered),
    baseBranch: "dev",
    baseSha: commits.base,
    commitSha: commits.delivery,
  };
  await store.saveRunPublication({ ...publication, status: "prepared" });
  const pushed = { ...publication, remoteCommitSha: commits.delivery };
  await store.saveRunPublication({ ...pushed, status: "pushed" });
  await store.saveRunPublication({
    ...pushed,
    status: "published",
    prNumber: 7,
    prUrl: "https://github.com/acme/shop/pull/7",
  });
  sql(
    `UPDATE runs SET status='succeeded', result='${result}', ${ended} WHERE id='${runs.delivered}'`,
    databaseUrl.toString(),
  );
  // A visual review with one finding, and a port that one Run holds.
  const findings = JSON.stringify([
    {
      severity: "medium",
      scenario: "checkout",
      device: { name: "phone" },
      referenceVersion: 1,
      deviation: "O total saiu da tela",
    },
  ]);
  sql(
    `INSERT INTO visual_reviews (id, review_run_id, source_run_id, project_id, status, verdict, base_ref, base_commit, evaluated_commit, findings)
     VALUES (gen_random_uuid(), '${runs.failed}', '${runs.delivered}', 'shop', 'findings', 'findings', 'dev', '${commits.base}', '${commits.delivery}', '${findings}');
     INSERT INTO shared_resource_reservations (id, resource_key, run_id, runner_id, expires_at)
     VALUES (gen_random_uuid(), 'port:5173', '${runs.queued}', 'mini-1', now() + interval '1 hour')`,
    databaseUrl.toString(),
  );
  const issue = (number: number) => `issue:acme/shop#${number}`;
  for (const [blocked, blocker] of [
    [13, 12],
    [14, 12],
    [15, 13],
  ] as const)
    await store.setWorkDependency({
      projectId: "shop",
      blocked: issue(blocked),
      blocker: issue(blocker),
      present: true,
    });

  // The architect already answered; no Runner takes part in this suite.
  const specId = await store.createSpec({
    projectId: "shop",
    title: "Mostrar o frete no pedido",
  });
  const version = await store.addSpecTurn({
    specId,
    projectId: "shop",
    message: "Quero que o pedido mostre o frete antes do pagamento.",
    actor: "ana",
  });
  const plan = await store.createRun({
    projectId: "shop",
    task: "decompose",
    ticketRef: `spec:${specId}`,
    prompt: "Quero que o pedido mostre o frete antes do pagamento.",
    requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
  });
  await store.setSpecTurnRun({ specId, version, runId: plan.id });
  const document = JSON.stringify({
    goal: "O pedido mostra o frete e o prazo antes do pagamento.",
    decisions: ["Prazo máximo de 30 dias", "Frete calculado no servidor"],
    criteria: ["O resumo mostra frete e prazo", "Sem CEP, o pedido não fecha"],
    outOfScope: ["Rastreamento da entrega"],
    questions: [],
  });
  const slice = (key: string, title: string, dependencies: string[]) =>
    `INSERT INTO decomposition_slices (id, project_id, run_id, slice_key, title, description, dependencies, readiness_criteria)
     VALUES (gen_random_uuid(), 'shop', '${plan.id}', '${key}', '${title}', 'x', '${JSON.stringify(dependencies)}', '["Teste da regra verde"]')`;
  sql(
    [
      `UPDATE runs SET status='succeeded', ${ended} WHERE id='${plan.id}'`,
      `UPDATE spec_turns SET document='${document}', reply='Dividi em dois Recortes. O cálculo vem antes da tela.' WHERE run_id='${plan.id}'`,
      slice("S1", "Calcular o frete", []),
      slice("S2", "Mostrar o frete no resumo", ["S1"]),
    ].join(";"),
    databaseUrl.toString(),
  );

  // One provider charges per token, one is a subscription, one has no price.
  await store.addPrice({
    price: {
      kind: "rate",
      provider: "openai",
      model: "gpt-strong",
      source: "página de preços",
      effectiveFrom: "2020-01-01T00:00:00.000Z",
      rates: { input: 2, output: 10, cachedInput: 0.2, cacheWrite: 2 },
    },
    createdBy: "ana",
  });
  await store.addPrice({
    price: {
      kind: "plan",
      provider: "go",
      monthlyUsd: 20,
      source: "fatura",
      effectiveFrom: "2020-01-01T00:00:00.000Z",
    },
    createdBy: "ana",
  });
  // A change that got faster by running fewer tests.
  const measured = (wallSeconds: number, tests: number) =>
    Array.from({ length: 5 }, (_, index) => ({
      id: `${tests}-${index}`,
      commit: commits.delivery,
      startedAt: new Date().toISOString(),
      conclusion: "success" as const,
      wallSeconds,
      runnerSeconds: wallSeconds,
      queueSeconds: null,
      setupSeconds: null,
      cacheHit: null,
      checks: { tests: wallSeconds },
      tests,
    }));
  const baseline = measured(100, 100);
  const candidate = measured(60, 80);
  const experiment = await store.openCiExperiment({
    projectId: "shop",
    pipeline: "check",
    metric: "wallSeconds",
    hypothesis: "Dividir os testes em dois jobs",
    baseline,
    openedBy: "ana",
  });
  await store.closeCiExperiment({
    id: experiment.id,
    candidate,
    commit: commits.delivery,
    verdict: evaluateCiExperiment({
      metric: "wallSeconds",
      baseline,
      candidate,
    }),
    revertRunId: runs.failed,
  });
  const usage = (
    [
      [runs.delivered, 1, "openai", "gpt-economy", 0.42, 2],
      [runs.delivered, 2, "openai", "gpt-strong", null, 1],
      [runs.blocked, 1, "go", "large", 0, 0],
      [runs.failed, 1, "other", "unlisted", 0, 3],
    ] as const
  ).map(
    ([run, attempt, provider, model, cost, daysAgo]) => `
      INSERT INTO attempt_usage (id, run_id, project_id, task, attempt, runner_id,
        harness, provider, model, spec, input_tokens, output_tokens, reasoning_tokens,
        cache_read_tokens, cache_write_tokens, total_tokens, cost_usd, duration_ms,
        outcome, reported_at)
      SELECT gen_random_uuid(), id, project_id, task, ${attempt}, 'mini-1', 'opencode',
        '${provider}', '${model}', '${provider}/${model}#high', 120000, 18000, 9000,
        640000, 30000, 817000, ${cost}, 60000, 'succeeded', now()
      FROM runs WHERE id = '${run}';
      UPDATE runs SET created_at = now() - interval '${daysAgo} days' WHERE id = '${run}'`,
  );
  sql(usage.join(";"), databaseUrl.toString());

  const access = issueAccessToken({
    subject: { kind: "operator", operatorId: "ana", surface: "web" },
    now: new Date(),
  });
  await store.createAccessToken(access.record);

  // The vault's Broker, with a key of its own.
  const vaultEnv = {
    ...process.env,
    FACTORY_VAULT_KEY_FILE: join(directory, "vault.key"),
    FACTORY_VAULT_SOCKET: join(directory, "vault.sock"),
  };
  const brokerFile = join(ROOT, "apps/vault/src/index.ts");
  execFileSync("bun", [brokerFile, "keygen"], { env: vaultEnv });
  const broker = spawn("bun", [brokerFile], {
    env: vaultEnv,
    stdio: ["ignore", "ignore", "inherit"],
  });
  // An installed IntraCode reads its settings from this file.
  const settings = join(directory, "orchestrator.env");
  writeFileSync(
    settings,
    "FACTORY_BASE_MONITOR_INTERVAL_MS='60000'\nFACTORY_ARTIFACT_RETENTION_DAYS='30'\n",
  );

  const port = freePort();
  const url = `http://127.0.0.1:${port}`;
  const server = spawn(
    "bun",
    [`--env-file=${settings}`, join(ROOT, "apps/orchestrator/src/index.ts")],
    {
      env: {
        ...vaultEnv,
        PORT: String(port),
        FACTORY_DATABASE_URL: databaseUrl.toString(),
        FACTORY_AUTH: "required",
        FACTORY_HEARTBEAT_TTL_MS: "3600000",
        FACTORY_GITHUB_API_URL: `http://127.0.0.1:${github.port}`,
        FACTORY_GITHUB_TOKEN: "",
      },
      stdio: ["ignore", "ignore", "inherit"],
    },
  );
  for (let attempt = 0; ; attempt += 1) {
    if (
      await fetch(url).then(
        (r) => r.ok,
        () => false,
      )
    )
      break;
    if (attempt > 100) throw new Error("the Orchestrator did not start");
    await Bun.sleep(100);
  }
  const { assessmentId } = await seedScreens({
    store,
    sql: (text) => void sql(text, databaseUrl.toString()),
    runs,
    specId,
    commit: commits.delivery,
    async call(path, body) {
      const response = await fetch(`${url}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          authorization: `Bearer ${access.token}`,
          "content-type": "application/json",
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const answer = (await response.json()) as Record<string, unknown>;
      if (!response.ok)
        throw new Error(`${path}: ${JSON.stringify(answer).slice(0, 500)}`);
      return answer;
    },
  });

  return {
    url,
    store,
    runs,
    specId,
    assessmentId,
    token: access.token,
    comment: COMMENT,
    async stop() {
      server.kill();
      await new Promise((resolve) => server.once("exit", resolve));
      broker.kill();
      github.stop(true);
      await store.close();
      sql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
