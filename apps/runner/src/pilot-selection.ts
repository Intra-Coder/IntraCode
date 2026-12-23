import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SelectionDecision } from "@software-factory/core";

export interface SelectionPilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  selection?: Record<string, any> | null;
  selectionDecision?: SelectionDecision | null;
  [key: string]: any;
}

export interface SelectionPilotRunDetail {
  run: SelectionPilotRunView;
  selectionDecision?: SelectionDecision | null;
  events: Array<{ type: string; data: Record<string, any> }>;
  [key: string]: any;
}

export interface SelectionPilotContext {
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
  detail: (id: string) => Promise<SelectionPilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

const SELECTION_MANUAL_RUNNER = "selection-manual-runner";
const SELECTION_MANUAL_PROFILE = "selection-manual-profile";

export async function runSelectionPilot(
  ctx: SelectionPilotContext,
): Promise<void> {
  const {
    root,
    url,
    lockPort,
    models,
    client,
    cli,
    psqlValue,
    sqlLiteral,
    wait,
    start,
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;
  const markerLog = join(root, "opencode-invocations.log");
  const markerInvocations = () =>
    existsSync(markerLog)
      ? readFileSync(markerLog, "utf8").split("\n").filter(Boolean).length
      : 0;
  const opencodeLog = join(root, "opencode.log");

  const waitRunStatus = async (
    runId: string,
    expected: string,
  ): Promise<SelectionPilotRunDetail> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const current = await detail(runId);
      if (current.run.status === expected) return current;
      if (
        ["failed", "blocked", "cancelled", "expired", "succeeded"].includes(
          current.run.status ?? "",
        )
      ) {
        throw new Error(
          `selection run ${runId} ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events)} opencode=${existsSync(opencodeLog) ? readFileSync(opencodeLog, "utf8").split("\n").slice(-8).join(" | ") : "missing"}`,
        );
      }
      await Bun.sleep(100);
    }
    const current = await detail(runId);
    throw new Error(
      `selection run ${runId} did not reach ${expected}: ${JSON.stringify(current.run)} events=${JSON.stringify(current.events)}`,
    );
  };

  const createRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    extra: { priority?: number } = {},
  ) => {
    const created = await client.post<SelectionPilotRunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
      ...(extra.priority !== undefined ? { priority: extra.priority } : {}),
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };

  // Deterministic selection with one real Runner: catalog is filtered by the
  // project policy, classification chooses the effort, alternatives and
  // rejections are persisted and explainable through API and CLI.
  await client.post("/api/projects", {
    id: "fixture-selection",
    name: "fixture-selection",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [
        `${models[0]}#low`,
        `${models[1]}#low`,
        "opencode-go/not-in-catalog#high",
      ],
      allowedRunnerProfiles: ["selection-pilot-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 2,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-selection-effort",
    name: "fixture-selection-effort",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [
        `${models[0]}#low`,
        `${models[1]}#low`,
        `${models[1]}#high`,
      ],
      allowedRunnerProfiles: ["selection-pilot-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 2,
    },
  });
  const selectionRunner = start("runner", {
    FACTORY_RUNNER_ID: "selection-runner",
    FACTORY_RUNNER_NAME: "Selection Runner",
    FACTORY_RUNNER_PROFILE: "selection-pilot-profile",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_HOST: "selection-pilot-host",
    FACTORY_RUNNER_WORKSPACE_ROOT: join(root, "runtime-selection"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  extraRunners.push(selectionRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "selection-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });

  const simpleRun = await createRun(
    "fixture-selection",
    "PILOT-SELECTION-SIMPLE",
    "Corrigir texto do README\n\nAjuste simples de redação",
  );
  const simpleDetail = await waitRunStatus(simpleRun.id, "succeeded");
  const simpleDecision = simpleDetail.selectionDecision;
  assert(simpleDecision);
  assert.equal(simpleDecision.version, 1);
  assert.equal(simpleDecision.deterministic, true);
  assert.equal(simpleDecision.source, "deterministic");
  assert.equal(simpleDecision.choice?.runnerId, "selection-runner");
  assert.equal(simpleDecision.choice?.harness, "opencode");
  assert.equal(simpleDecision.choice?.spec, `${models[0]}#low`);
  assert.equal(simpleDecision.choice?.effort, "low");
  assert.deepEqual(
    simpleDecision.alternatives.map((entry) => entry.spec),
    [`${models[0]}#low`, `${models[1]}#low`],
  );
  assert(
    simpleDecision.rejected.some(
      (entry) =>
        entry.spec === "opencode-go/not-in-catalog#high" &&
        entry.reason.includes("not available in harness catalog"),
    ),
  );
  assert.equal(simpleDecision.modelDecision.present, false);
  assert.deepEqual(simpleDetail.run.selection?.decision, simpleDecision);
  const simpleSelectionApi = await client.get<{
    decision: SelectionDecision | null;
    explanation: string[];
  }>(`/api/runs/${simpleRun.id}/selection`);
  assert.deepEqual(simpleSelectionApi.decision, simpleDecision);
  assert(
    simpleSelectionApi.explanation
      .join("\n")
      .includes(`${models[0]}#low`),
  );
  assert(simpleSelectionApi.explanation.join("\n").includes("Alternativas"));
  assert(
    simpleSelectionApi.explanation.join("\n").includes("Rejeitadas"),
  );
  const simpleDecisionCli = JSON.parse(
    cli("run", "selection", simpleRun.id, "--json"),
  ) as { decision: SelectionDecision };
  assert.deepEqual(simpleDecisionCli.decision, simpleDecision);
  const simpleDecisionText = cli("run", "selection", simpleRun.id);
  assert(simpleDecisionText.includes("Seleção:"));
  assert(simpleDecisionText.includes(`${models[0]}#low`));
  assert(simpleDecisionText.includes("Rejeitadas"));
  const simpleShowText = cli("run", "show", simpleRun.id);
  assert(simpleShowText.includes("Seleção:"));
  assert(simpleShowText.includes(`${models[0]}#low`));
  assert(
    simpleDetail.events.some(
      (event) =>
        event.type === "selection.decided" &&
        event.data.outcome === "selected" &&
        event.data.choice?.spec === `${models[0]}#low`,
    ),
  );
  assert(
    simpleDetail.events.some(
      (event) =>
        event.type === "model.attempt" &&
        event.data.model === `${models[0]}#low`,
    ),
  );
  assert.equal(
    psqlValue(
      `SELECT selection->'decision'->'choice'->>'spec' FROM runs WHERE id = ${sqlLiteral(simpleRun.id)}`,
    ),
    `${models[0]}#low`,
  );
  assert(
    readFileSync(opencodeLog, "utf8")
      .split("\n")
      .some(
        (line) =>
          line.includes(`sf-${simpleRun.id}`) &&
          line.includes(`--model ${models[0]}#low`),
      ),
  );

  // Multidimensional classification selects high effort inside the policy
  // allowed variants and the Harness catalog.
  const effortRun = await createRun(
    "fixture-selection-effort",
    "PILOT-SELECTION-EFFORT",
    "Migração de permissão de autorização\n\nAjustar contrato concorrente e validar banco",
  );
  assert.equal(effortRun.modelTier, "premium");
  assert.equal(effortRun.classification?.recommendedEffort, "high");
  const effortDetail = await waitRunStatus(effortRun.id, "succeeded");
  const effortDecision = effortDetail.selectionDecision;
  assert(effortDecision);
  assert.equal(effortDecision.choice?.spec, `${models[1]}#high`);
  assert.equal(effortDecision.choice?.effort, "high");
  assert.deepEqual(
    effortDecision.alternatives.map((entry) => entry.effort),
    ["high", "low", "low"],
  );
  assert(
    readFileSync(opencodeLog, "utf8")
      .split("\n")
      .some(
        (line) =>
          line.includes(`sf-${effortRun.id}`) &&
          line.includes(`--model ${models[1]}#high`),
      ),
  );

  // Manual Runner used to inspect permit decisions without spawning a process.
  const nowIso = () => new Date().toISOString();
  const manualHeartbeat = async () => {
    await client.post("/api/runners", {
      id: SELECTION_MANUAL_RUNNER,
      name: "Selection Manual Runner",
      kind: "temporary",
      profile: SELECTION_MANUAL_PROFILE,
      host: "selection-manual-host",
      workspaceRoot: "/tmp/selection-manual-runner",
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: {},
    });
    await client.post("/api/runners/heartbeat", {
      id: SELECTION_MANUAL_RUNNER,
      name: "Selection Manual Runner",
      kind: "temporary",
      host: "selection-manual-host",
      workspaceRoot: "/tmp/selection-manual-runner",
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
      measuredAt: nowIso(),
      reconciled: true,
    });
  };
  const manualPermit = async (
    projectId: string,
    policy: Record<string, unknown>,
    ticketRef: string,
    available: string[],
  ) => {
    await client.post("/api/projects", {
      id: projectId,
      name: projectId,
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedRunnerProfiles: [SELECTION_MANUAL_PROFILE],
        maxConcurrentRuns: 2,
        ...policy,
      },
    });
    await manualHeartbeat();
    const run = await createRun(projectId, ticketRef, "read", { priority: 1000 });
    await manualHeartbeat();
    const claimed = await client.post<{
      run: SelectionPilotRunView;
      offer: { id: string };
    } | null>("/api/runs/claim", { runnerId: SELECTION_MANUAL_RUNNER });
    assert(claimed);
    assert.equal(claimed.run.id, run.id);
    await manualHeartbeat();
    const confirmed = await client.post<{
      run: SelectionPilotRunView & { fencingToken: number };
    }>(`/api/offers/${claimed.offer.id}/confirm`, {
      runnerId: SELECTION_MANUAL_RUNNER,
    });
    const response = await fetch(`${url}/api/runs/${run.id}/permit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: SELECTION_MANUAL_RUNNER,
        fencingToken: confirmed.run.fencingToken,
        available,
        attempted: [],
      }),
    });
    assert.equal(response.status, 200);
    const body = (await response.json()) as {
      candidate?: { provider: string; model: string; effort: string };
      selection?: SelectionDecision;
    } | null;
    return {
      runId: run.id,
      fencingToken: confirmed.run.fencingToken,
      body,
    };
  };
  const cancelManualRun = async (runId: string, fencingToken: number) => {
    await client.post(`/api/runs/${runId}/status`, {
      runnerId: SELECTION_MANUAL_RUNNER,
      fencingToken,
      status: "cancelled",
      error: "selection pilot cleanup",
    });
  };

  const forbiddenModel = await manualPermit(
    "fixture-selection-forbidden-model",
    {
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      forbiddenModels: [models[0]],
    },
    "PILOT-SELECTION-FORBIDDEN-MODEL",
    models,
  );
  assert(forbiddenModel.body?.candidate);
  assert.equal(forbiddenModel.body.candidate.model, models[1].split("/")[1]);
  assert.equal(forbiddenModel.body.candidate.effort, "low");
  assert.equal(
    forbiddenModel.body.selection?.choice?.spec,
    `${models[1]}#low`,
  );
  assert(
    forbiddenModel.body.selection?.rejected.some(
      (entry) =>
        entry.spec === `${models[0]}#low` &&
        entry.reason.includes("forbidden by policy"),
    ),
  );
  await cancelManualRun(forbiddenModel.runId, forbiddenModel.fencingToken);

  const markerBeforeDenied = markerInvocations();
  const denied = await manualPermit(
    "fixture-selection-denied",
    {
      allowedModels: [`${models[0]}#low`],
      forbiddenProviders: ["opencode-go"],
    },
    "PILOT-SELECTION-DENIED",
    models,
  );
  assert.equal(denied.body, null);
  assert.equal(markerInvocations(), markerBeforeDenied);
  const deniedDetail = await detail(denied.runId);
  assert.equal(deniedDetail.selectionDecision?.choice, null);
  assert(
    deniedDetail.selectionDecision?.reasons
      .join(" ")
      .includes("provider opencode-go forbidden by policy"),
  );
  assert.equal(
    deniedDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    0,
  );
  assert(
    deniedDetail.events.some(
      (event) =>
        event.type === "selection.decided" &&
        event.data.outcome === "rejected",
    ),
  );
  const deniedCli = cli("run", "selection", denied.runId);
  assert(deniedCli.includes("nenhuma alternativa elegível"));
  assert(deniedCli.includes("forbidden by policy"));
  await cancelManualRun(denied.runId, denied.fencingToken);
  selectionRunner.kill("SIGKILL");
  await wait(
    async () =>
      selectionRunner.exitCode !== null ||
      selectionRunner.signalCode !== null,
  );
}
