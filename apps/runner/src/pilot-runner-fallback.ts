import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import type { SelectionDecision } from "@software-factory/core";

export interface RunnerFallbackPilotRunView {
  id: string;
  status?: string;
  assignedRunner?: string | null;
  error?: string | null;
  result?: Record<string, any> | null;
  selection?: Record<string, any> | null;
  selectionDecision?: SelectionDecision | null;
  fencingToken?: number;
  [key: string]: any;
}

export interface RunnerFallbackPilotDetail {
  run: RunnerFallbackPilotRunView;
  events: Array<{
    type: string;
    data: Record<string, any>;
    createdAt?: string;
  }>;
  offers?: Array<Record<string, any>>;
  capacityReservations?: Array<Record<string, any>>;
  selectionDecision?: SelectionDecision | null;
  [key: string]: any;
}

export interface RunnerFallbackPilotContext {
  root: string;
  url: string;
  lockPort: number;
  models: string[];
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (command: string, ...rest: string[]) => string;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  start: (name: string, overrides: Record<string, string>) => any;
  extraRunners: any[];
  detail: (id: string) => Promise<RunnerFallbackPilotDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runRunnerFallbackPilot(
  ctx: RunnerFallbackPilotContext,
): Promise<void> {
  const {
    root,
    url,
    lockPort,
    models,
    client,
    cli,
    wait,
    start,
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;
  const opencodeLog = join(root, "opencode.log");
  const invocationsFor = (runId: string) =>
    existsSync(opencodeLog)
      ? readFileSync(opencodeLog, "utf8")
          .split("\n")
          .filter(
            (line) =>
              line.includes(`sf-${runId}`) &&
              line.includes("--model"),
          )
      : [];

  const runnerEnv = (
    id: string,
    profile: string,
    suffix: string,
    port: number,
  ) => ({
    FACTORY_RUNNER_ID: id,
    FACTORY_RUNNER_NAME: id,
    FACTORY_RUNNER_PROFILE: profile,
    FACTORY_RUNNER_HOST: `rs-host-${suffix}`,
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_WORKSPACE_ROOT: join(root, `runtime-rs-${suffix}`),
    FACTORY_LOCK_PORT: String(port),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  // A busy CPU puts the Runner in the `pressure` stage through its normal
  // metrics, so saturation comes from environment facts and still allows
  // admission.
  const runnerA = start("runner", {
    ...runnerEnv("rs-runner-a", "rs-a-profile", "a", lockPort),
    PILOT_CPU_BUSY_PERCENT: "88",
  });
  const runnerB = start(
    "runner",
    runnerEnv("rs-runner-b", "rs-b-profile", "b", lockPort + 1),
  );
  extraRunners.push(runnerA, runnerB);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        profile?: string;
        workspaceRoot?: string;
        health?: { status?: string };
        stage?: string;
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const a = runners.find((runner) => runner.id === "rs-runner-a");
    const b = runners.find((runner) => runner.id === "rs-runner-b");
    return (
      // CPU usage needs two samples, so the first heartbeat still looks idle.
      a?.stage === "pressure" &&
      a.health?.status === "healthy" &&
      b?.health?.status === "healthy" &&
      a.reconciliationRequired !== true &&
      b.reconciliationRequired !== true
    );
  });
  assert.equal(runnerA.exitCode, null);
  assert.equal(runnerB.exitCode, null);
  const runnerRows = await client.get<
    Array<{ id: string; profile?: string; workspaceRoot?: string }>
  >("/api/runners");
  const rowA = runnerRows.find((runner) => runner.id === "rs-runner-a");
  const rowB = runnerRows.find((runner) => runner.id === "rs-runner-b");
  assert(rowA && rowB);
  assert.notEqual(rowA.profile, rowB.profile);
  assert.notEqual(rowA.workspaceRoot, rowB.workspaceRoot);

  const createRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
  ) => {
    const created = await client.post<RunnerFallbackPilotRunView>(
      "/api/runs",
      {
        projectId,
        task: "explore",
        ticketRef,
        prompt,
        modelTier: "economy",
        requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
      },
    );
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };

  // Scenario A: Runner A fails with runner-saturation. The Orchestrator
  // deterministically picks Runner B (distinct identity/root, healthy heartbeat
  // and capacity), creates a pending Offer, and only after B confirms the Offer
  // does B permit and run the same model/effort on the same Task/policy.
  const swapProject = "fixture-rs-swap";
  await client.post("/api/projects", {
    id: swapProject,
    name: swapProject,
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: ["rs-a-profile", "rs-b-profile"],
      preferredRunnerProfiles: ["rs-a-profile"],
      maxConcurrentRuns: 4,
      maxAttempts: 3,
      maxAttemptCostUsd: 0.5,
    },
  });
  const swapSecret = "runner-sat-swap-secret-777";
  const swapRun = await createRun(
    swapProject,
    "RS-SWAP",
    `Corrigir texto do README\n\nAjuste simples RUNNER-SAT-SWAP ${swapSecret}`,
  );
  let swapDetail: RunnerFallbackPilotDetail | null = null;
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const current = await detail(swapRun.id);
    if (current.run.status === "succeeded") {
      swapDetail = current;
      break;
    }
    if (
      ["failed", "blocked", "cancelled", "expired"].includes(
        current.run.status ?? "",
      )
    ) {
      throw new Error(
        `runner-saturation swap run ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events)}`,
      );
    }
    await Bun.sleep(100);
  }
  assert(swapDetail, "runner-saturation swap run did not succeed");
  assert.equal(swapDetail.run.status, "succeeded");
  assert.equal(
    swapDetail.run.assignedRunner,
    "rs-runner-b",
    JSON.stringify(
      swapDetail.events.filter(({ type }) =>
        /^(model|selection|offer|runner|run)\./.test(type),
      ),
    ),
  );
  const attempts = swapDetail.events
    .filter((event) => event.type === "model.attempt")
    .slice()
    .sort((left, right) => left.data.attempt - right.data.attempt);
  assert.equal(attempts.length, 2);
  const firstSpec = attempts[0]!.data.model as string;
  assert.equal(attempts[1]!.data.model, firstSpec);
  assert.equal(attempts[1]!.data.attempt, 2);
  const failures = swapDetail.events.filter(
    (event) => event.type === "model.failed",
  );
  assert.equal(failures.length, 1);
  assert.equal(failures[0]!.data.fallbackCause, "runner-saturation");
  assert.equal(failures[0]!.data.fallbackAllowed, true);
  assert(
    Array.isArray(failures[0]!.data.fallbackEvidence) &&
      failures[0]!.data.fallbackEvidence.some(
        (entry: Record<string, any>) =>
          entry.source === "environment" &&
          entry.code === "resource-pressure" &&
          entry.state === "pressure",
      ),
  );
  const fallbackSelections = swapDetail.events.filter(
    (event) =>
      event.type === "selection.decided" &&
      event.data.fallback?.cause === "runner-saturation" &&
      event.data.fallback?.outcome === "selected",
  );
  assert(fallbackSelections.length >= 1);
  for (const event of fallbackSelections) {
    assert.deepEqual(event.data.fallback.changedDimensions, ["runner"]);
    assert.equal(event.data.choice?.runnerId, "rs-runner-b");
    assert.equal(event.data.choice?.spec, firstSpec);
  }
  const offers = swapDetail.offers ?? [];
  const oldOffer = offers.find(
    (entry) => entry.runnerId === "rs-runner-a",
  );
  const newOffer = offers.find(
    (entry) => entry.runnerId === "rs-runner-b",
  );
  assert(oldOffer && newOffer);
  assert.equal(newOffer.state, "confirmed");
  assert.equal(oldOffer.state, "released");
  const confirmedEvent = swapDetail.events.find(
    (event) =>
      event.type === "offer.confirmed" &&
      event.data.runnerId === "rs-runner-b",
  );
  const secondAttemptEvent = swapDetail.events.find(
    (event) =>
      event.type === "model.attempt" &&
      event.data.model === firstSpec &&
      event.data.attempt === 2,
  );
  assert(confirmedEvent && secondAttemptEvent);
  assert(
    confirmedEvent.createdAt &&
      secondAttemptEvent.createdAt &&
      Date.parse(confirmedEvent.createdAt) <=
        Date.parse(secondAttemptEvent.createdAt),
  );
  // The old holder is fenced after transfer. Exercise its stale token
  // explicitly so the rejection does not depend on a progress/flush race.
  assert.equal(typeof oldOffer.fencingToken, "number");
  const staleOldHolderProgress = await fetch(
    `${url}/api/runs/${swapRun.id}/progress`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: "rs-runner-a",
        fencingToken: oldOffer.fencingToken,
        progress: { kind: "harness-output", seq: 99 },
      }),
    },
  );
  assert.equal(staleOldHolderProgress.status, 409);
  const swapDetailAfterStaleWrite = await detail(swapRun.id);
  assert(
    swapDetailAfterStaleWrite.events.some(
      (event) =>
        event.type === "fencing.rejected" &&
        event.data.runnerId === "rs-runner-a" &&
        event.data.reason === "stale-token",
    ),
  );
  const swapSelectionApi = await client.get<{
    selection?: Record<string, any> | null;
    decision: SelectionDecision;
    explanation: string[];
  }>(`/api/runs/${swapRun.id}/selection`);
  assert.equal(
    swapSelectionApi.selection?.selectedRunnerId,
    "rs-runner-b",
  );
  assert(
    (swapSelectionApi.selection?.evaluations ?? []).some(
      (entry: Record<string, any>) =>
        entry.runnerId === "rs-runner-a" &&
        entry.eligible === false &&
        entry.reasons.some((reason: string) =>
          reason.includes("fallback cause runner-saturation"),
        ),
    ),
  );
  assert(
    (swapSelectionApi.selection?.evaluations ?? []).some(
      (entry: Record<string, any>) =>
        entry.runnerId === "rs-runner-b" &&
        entry.eligible === true &&
        entry.selected === true,
    ),
  );
  assert.equal(
    swapSelectionApi.decision.fallback?.cause,
    "runner-saturation",
  );
  assert.deepEqual(
    swapSelectionApi.decision.fallback?.changedDimensions,
    ["runner"],
  );
  assert.deepEqual(
    swapSelectionApi.decision.fallback?.allowedDimensions,
    ["runner"],
  );
  assert.equal(swapSelectionApi.decision.fallback?.outcome, "selected");
  assert.equal(swapSelectionApi.decision.choice?.runnerId, "rs-runner-b");
  assert.equal(swapSelectionApi.decision.choice?.spec, firstSpec);
  const swapExplanation = swapSelectionApi.explanation.join("\n");
  assert(swapExplanation.includes("Fallback: causa=runner-saturation"));
  assert(swapExplanation.includes("alteradas=runner"));
  assert(swapExplanation.includes("resultado=selected"));
  assert(swapExplanation.includes("Alternativas:"));
  assert(swapExplanation.includes(`@rs-runner-b`));
  assert(!swapExplanation.includes(swapSecret));
  const selectionCliJson = JSON.parse(
    cli("run", "selection", swapRun.id, "--json"),
  ) as { decision: SelectionDecision; selection?: Record<string, any> };
  assert.equal(
    selectionCliJson.decision.fallback?.cause,
    "runner-saturation",
  );
  assert.equal(
    selectionCliJson.decision.fallback?.outcome,
    "selected",
  );
  assert.equal(
    selectionCliJson.decision.choice?.spec,
    firstSpec,
  );
  const selectionCli = cli("run", "selection", swapRun.id);
  assert(selectionCli.includes("causa=runner-saturation"));
  assert(selectionCli.includes("alteradas=runner"));
  assert(selectionCli.includes("resultado=selected"));
  assert(selectionCli.includes("@rs-runner-b"));
  const showCli = cli("run", "show", swapRun.id);
  assert(showCli.includes("Fallback: causa=runner-saturation"));
  assert(showCli.includes(firstSpec));
  assert(!showCli.includes(swapSecret));
  const swapInvocations = invocationsFor(swapRun.id);
  assert.equal(swapInvocations.length, 2);
  for (const line of swapInvocations)
    assert(line.includes(`--model ${firstSpec}`));
  assert(
    !JSON.stringify(swapDetail.events).includes(swapSecret),
  );
  assert(!JSON.stringify(swapDetail.run.result).includes(swapSecret));
  assert(!JSON.stringify(swapSelectionApi).includes(swapSecret));

  // Scenario B: the saturated Runner has no eligible alternative (the other
  // real Runner is healthy but outside the project's allowed profiles). The
  // Run ends blocked with the impediment recorded, no Offer for another Runner,
  // and no second Harness process.
  const blockProject = "fixture-rs-block";
  await client.post("/api/projects", {
    id: blockProject,
    name: blockProject,
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: ["rs-a-profile"],
      preferredRunnerProfiles: ["rs-a-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 3,
      maxAttemptCostUsd: 0.5,
    },
  });
  const blockSecret = "runner-sat-block-secret-888";
  const blockRun = await createRun(
    blockProject,
    "RS-BLOCK",
    `Corrigir texto do README\n\nAjuste simples RUNNER-SAT-BLOCK ${blockSecret}`,
  );
  let blockDetail: RunnerFallbackPilotDetail | null = null;
  for (let attempt = 0; attempt < 600; attempt += 1) {
    const current = await detail(blockRun.id);
    if (current.run.status === "blocked") {
      blockDetail = current;
      break;
    }
    if (
      ["failed", "cancelled", "expired", "succeeded"].includes(
        current.run.status ?? "",
      )
    ) {
      throw new Error(
        `runner-saturation block run ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events)}`,
      );
    }
    await Bun.sleep(100);
  }
  assert(blockDetail, "runner-saturation block run did not reach blocked");
  assert.equal(blockDetail.run.status, "blocked");
  assert.equal(blockDetail.run.assignedRunner, "rs-runner-a");
  assert.equal(blockDetail.run.result?.reason, "fallback-blocked");
  assert.equal(
    blockDetail.run.result?.fallback?.cause,
    "runner-saturation",
  );
  assert.equal(
    blockDetail.run.result?.fallback?.outcome,
    "blocked",
  );
  assert.equal(
    blockDetail.run.result?.fallback?.blockedReason,
    "no-eligible-alternative",
  );
  assert(String(blockDetail.run.error).includes("runner-saturation"));
  assert.equal(
    blockDetail.events.filter((event) => event.type === "model.attempt")
      .length,
    1,
  );
  assert(
    blockDetail.events.some(
      (event) =>
        event.type === "model.failed" &&
        event.data.fallbackCause === "runner-saturation",
    ),
  );
  assert(
    blockDetail.events.some(
      (event) =>
        event.type === "fallback.blocked" &&
        event.data.cause === "runner-saturation" &&
        event.data.reason === "fallback-blocked",
    ),
  );
  const blockSelectionApi = await client.get<{
    decision: SelectionDecision;
    explanation: string[];
  }>(`/api/runs/${blockRun.id}/selection`);
  assert.equal(
    blockSelectionApi.decision.fallback?.cause,
    "runner-saturation",
  );
  assert.equal(
    blockSelectionApi.decision.fallback?.outcome,
    "blocked",
  );
  assert.equal(
    blockSelectionApi.decision.fallback?.blockedReason,
    "no-eligible-alternative",
  );
  assert.equal(blockSelectionApi.decision.choice, null);
  const blockRejected = blockSelectionApi.decision.rejected
    .flatMap((entry) => entry.reasons)
    .join(" ");
  assert(
    blockRejected.includes(
      "fallback cause runner-saturation must change one of runner",
    ),
  );
  assert(
    blockRejected.includes("runner profile not allowed by policy"),
  );
  assert(
    (blockDetail.offers ?? []).every(
      (entry) => entry.runnerId !== "rs-runner-b",
    ),
  );
  assert(!existsSync(join(root, "runtime-rs-b", "runs", blockRun.id)));
  assert.equal(invocationsFor(blockRun.id).length, 1);
  const blockSelectionCli = cli("run", "selection", blockRun.id);
  assert(blockSelectionCli.includes("causa=runner-saturation"));
  assert(blockSelectionCli.includes("resultado=blocked"));
  assert(blockSelectionCli.includes("no-eligible-alternative"));
  const blockShowCli = cli("run", "show", blockRun.id);
  assert(blockShowCli.includes("Fallback: causa=runner-saturation"));
  assert(blockShowCli.includes("fallback blocked"));
  assert(!blockShowCli.includes(blockSecret));
  assert(!JSON.stringify(blockDetail.events).includes(blockSecret));
  assert(!JSON.stringify(blockDetail.run.result).includes(blockSecret));
  assert(!JSON.stringify(blockSelectionApi).includes(blockSecret));
  for (const process of [runnerA, runnerB]) process.kill("SIGKILL");
  await wait(async () =>
    [runnerA, runnerB].every(
      (process) =>
        process.exitCode !== null || process.signalCode !== null,
    ),
  );
}
