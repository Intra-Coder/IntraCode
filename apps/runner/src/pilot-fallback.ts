import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SelectionDecision } from "@software-factory/core";

export interface FallbackPilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  result?: Record<string, any> | null;
  selection?: Record<string, any> | null;
  selectionDecision?: SelectionDecision | null;
  fencingToken?: number;
  [key: string]: any;
}

export interface FallbackPilotDetail {
  run: FallbackPilotRunView;
  events: Array<{ type: string; data: Record<string, any> }>;
  failure?: Record<string, any> | null;
  selectionDecision?: SelectionDecision | null;
  [key: string]: any;
}

export interface FallbackPilotContext {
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
  detail: (id: string) => Promise<FallbackPilotDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

const MANUAL_RUNNER = "fallback-manual-runner";
const MANUAL_PROFILE = "fallback-manual-profile";
const MANUAL_HOST = "fallback-manual-host";

export async function runFallbackPilot(
  ctx: FallbackPilotContext,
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
  const available = [
    "alpha/model-one",
    "alpha/model-two",
    "beta/model-one",
    "beta/model-two",
  ];

  const manualHeartbeat = async () => {
    const nowIso = new Date().toISOString();
    await client.post("/api/runners", {
      id: MANUAL_RUNNER,
      name: "Fallback Manual Runner",
      kind: "temporary",
      profile: MANUAL_PROFILE,
      host: MANUAL_HOST,
      workspaceRoot: "/tmp/fallback-manual-runner",
      capabilities: { tasks: ["explore"] },
      measurementLimits: [],
      margins: {},
    });
    await client.post("/api/runners/heartbeat", {
      id: MANUAL_RUNNER,
      name: "Fallback Manual Runner",
      kind: "temporary",
      host: MANUAL_HOST,
      workspaceRoot: "/tmp/fallback-manual-runner",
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
      measuredAt: nowIso,
      reconciled: true,
    });
  };

  const createRun = async (projectId: string, ticketRef: string, prompt: string) => {
    const created = await client.post<FallbackPilotRunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      requirements: { diskMb: 16, memoryMb: 8, cpuCores: 0.1 },
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };

  const claimAndConfirm = async (runId: string) => {
    await manualHeartbeat();
    const claimed = await client.post<{
      run: FallbackPilotRunView;
      offer: { id: string };
    } | null>("/api/runs/claim", { runnerId: MANUAL_RUNNER });
    assert(claimed, `expected claim for fallback run ${runId}`);
    assert.equal(claimed.run.id, runId);
    await manualHeartbeat();
    const confirmed = await client.post<{
      run: FallbackPilotRunView & { fencingToken: number };
    }>(`/api/offers/${claimed.offer.id}/confirm`, {
      runnerId: MANUAL_RUNNER,
    });
    return confirmed.run;
  };

  const rawPermit = async (
    runId: string,
    fencingToken: number,
    attempted: string[],
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/permit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: MANUAL_RUNNER,
        fencingToken,
        available,
        attempted,
      }),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any> | null,
    };
  };

  const rawEvent = async (
    runId: string,
    fencingToken: number,
    type: string,
    data: Record<string, unknown>,
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/events`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId: MANUAL_RUNNER,
        fencingToken,
        type,
        data,
      }),
    });
    return { status: response.status, body: await response.json() };
  };

  const cancelManualRun = async (
    runId: string,
    fencingToken: number,
  ) => {
    await client.post(`/api/runs/${runId}/status`, {
      runnerId: MANUAL_RUNNER,
      fencingToken,
      status: "cancelled",
      error: "fallback pilot cleanup",
    });
  };

  const scenarios: Array<{
    cause: string;
    allowedModels: string[];
    forbiddenModels?: string[];
    forbiddenProviders?: string[];
    reason: string;
    evidence: Array<Record<string, unknown>>;
    expected:
      | {
          blocked: false;
          spec: string;
          changedDimensions: string[];
          allowedDimensions: string[];
          rejectedContains: string;
        }
      | {
          blocked: true;
          reason: string;
          allowedDimensions: string[];
          blockedReason: string;
        };
  }> = [
    {
      cause: "quota-exhausted",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-two#low",
        "beta/model-one#low",
      ],
      forbiddenModels: ["alpha/model-two"],
      reason: "quota",
      evidence: [
        { source: "harness", code: "quota-exhausted", status: 429 },
      ],
      expected: {
        blocked: false,
        spec: "beta/model-one#low",
        changedDimensions: ["provider"],
        allowedDimensions: ["provider", "model"],
        rejectedContains: "forbidden by policy",
      },
    },
    {
      cause: "model-unavailable",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-two#low",
        "beta/model-one#low",
      ],
      forbiddenProviders: ["beta"],
      reason: "unavailable",
      evidence: [
        { source: "harness", code: "model-not-found", status: 404 },
      ],
      expected: {
        blocked: false,
        spec: "alpha/model-two#low",
        changedDimensions: ["model"],
        allowedDimensions: ["model"],
        rejectedContains: "provider beta forbidden by policy",
      },
    },
    {
      cause: "temporary-limit",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-one#high",
        "beta/model-one#low",
      ],
      reason: "quota",
      evidence: [{ source: "harness", code: "rate-limit", status: 429 }],
      expected: {
        blocked: false,
        spec: "beta/model-one#low",
        changedDimensions: ["provider"],
        allowedDimensions: ["provider", "model"],
        rejectedContains: "cannot change effort",
      },
    },
    {
      cause: "api-failure",
      allowedModels: [
        "alpha/model-one#low",
        "beta/model-one#low",
        "beta/model-two#low",
      ],
      reason: "unavailable",
      evidence: [{ source: "harness", code: "api-failure", status: 503 }],
      expected: {
        blocked: false,
        spec: "beta/model-one#low",
        changedDimensions: ["provider"],
        allowedDimensions: ["provider"],
        rejectedContains: "cannot change model",
      },
    },
    {
      cause: "runner-saturation",
      allowedModels: ["alpha/model-one#low"],
      reason: "capacity",
      evidence: [
        { source: "environment", code: "capacity-denied", state: "pressure" },
      ],
      expected: {
        blocked: true,
        reason: "fallback-blocked",
        allowedDimensions: ["runner"],
        blockedReason: "no-eligible-alternative",
      },
    },
    {
      cause: "harness-failure",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-two#low",
        "beta/model-one#low",
      ],
      forbiddenProviders: ["beta"],
      reason: "timeout",
      evidence: [{ source: "harness", code: "timeout" }],
      expected: {
        blocked: false,
        spec: "alpha/model-two#low",
        changedDimensions: ["model"],
        allowedDimensions: ["model", "harness"],
        rejectedContains: "provider beta forbidden by policy",
      },
    },
    {
      cause: "insufficient-context",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-two#low",
        "beta/model-one#low",
      ],
      forbiddenProviders: ["beta"],
      reason: "harness",
      evidence: [{ source: "harness", code: "context-limit" }],
      expected: {
        blocked: false,
        spec: "alpha/model-two#low",
        changedDimensions: ["model"],
        allowedDimensions: ["model", "harness"],
        rejectedContains: "provider beta forbidden by policy",
      },
    },
    {
      cause: "inadequate-result",
      allowedModels: [
        "alpha/model-one#low",
        "alpha/model-one#high",
      ],
      reason: "verification",
      evidence: [{ source: "verification", code: "verification-failed" }],
      expected: {
        blocked: false,
        spec: "alpha/model-one#high",
        changedDimensions: ["effort"],
        allowedDimensions: ["effort", "model"],
        rejectedContains: "must change one of effort, model",
      },
    },
    {
      cause: "invalid-authorization",
      allowedModels: ["alpha/model-one#low", "beta/model-one#low"],
      reason: "authorization",
      evidence: [
        { source: "harness", code: "permission-denied", status: 403 },
      ],
      expected: {
        blocked: true,
        reason: "invalid-authorization",
        allowedDimensions: [],
        blockedReason: "invalid-authorization does not allow fallback",
      },
    },
  ];

  for (const scenario of scenarios) {
    const projectId = `fixture-fallback-${scenario.cause}`;
    await client.post("/api/projects", {
      id: projectId,
      name: projectId,
      repoPath: join(root, "repo"),
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: scenario.allowedModels,
        ...(scenario.forbiddenModels
          ? { forbiddenModels: scenario.forbiddenModels }
          : {}),
        ...(scenario.forbiddenProviders
          ? { forbiddenProviders: scenario.forbiddenProviders }
          : {}),
        allowedRunnerProfiles: [MANUAL_PROFILE],
        maxConcurrentRuns: 2,
        maxAttempts: 3,
      },
    });
    const secret = `fallback-secret-${scenario.cause}`;
    const run = await createRun(
      projectId,
      `PILOT-FALLBACK-${scenario.cause}`,
      `Corrigir texto do README\n\nAjuste simples de redação ${secret}`,
    );
    const confirmed = await claimAndConfirm(run.id);
    const fencingToken = confirmed.fencingToken;
    const first = await rawPermit(run.id, fencingToken, []);
    assert.equal(first.status, 200);
    assert(first.body?.candidate, `initial permit for ${scenario.cause}`);
    assert.equal(first.body!.candidate.provider, "alpha");
    assert.equal(first.body!.candidate.model, "model-one");
    assert.equal(first.body!.candidate.effort, "low");
    const previousSpec = first.body!.selection.choice.spec as string;
    assert.equal(previousSpec, "alpha/model-one#low");
    assert.equal(
      (await rawEvent(run.id, fencingToken, "model.failed", {
        model: previousSpec,
        reason: scenario.reason,
        fallbackCause: scenario.cause,
        taxonomyVersion: 1,
        fallbackEvidence: scenario.evidence,
        agentText: `private reasoning ${secret}`,
      })).status,
      201,
    );
    const second = await rawPermit(run.id, fencingToken, [previousSpec]);
    assert.equal(second.status, 200);
    assert(second.body, `fallback permit for ${scenario.cause}`);
    const selection = second.body!.selection as SelectionDecision;
    assert(selection?.fallback, `fallback audit for ${scenario.cause}`);
    assert.equal(selection.fallback!.cause, scenario.cause);
    assert.equal(selection.fallback!.taxonomyVersion, 1);
    assert.deepEqual(
      selection.fallback!.restrictions,
      ["policy", "quality", "permissions", "privacy", "budget"],
    );
    assert.deepEqual(
      selection.fallback!.allowedDimensions,
      scenario.expected.allowedDimensions,
    );

    if (scenario.expected.blocked) {
      assert.equal(second.body!.blocked, true);
      assert.equal(second.body!.reason, scenario.expected.reason);
      assert.equal(selection.choice, null);
      assert.equal(selection.fallback!.outcome, "blocked");
      assert.equal(
        selection.fallback!.blockedReason,
        scenario.expected.blockedReason,
      );
      const blockedDetail = await detail(run.id);
      assert.equal(blockedDetail.run.status, "blocked");
      assert.equal(blockedDetail.run.result?.reason, scenario.expected.reason);
      assert.equal(
        blockedDetail.run.result?.fallback?.cause,
        scenario.cause,
      );
      assert.equal(
        blockedDetail.events.filter((event) => event.type === "model.attempt")
          .length,
        1,
      );
      assert(
        blockedDetail.events.some(
          (event) =>
            event.type === "fallback.blocked" &&
            event.data.cause === scenario.cause,
        ),
      );
      assert(
        blockedDetail.events.some(
          (event) =>
            event.type === "selection.decided" &&
            event.data.outcome === "rejected" &&
            event.data.fallback?.cause === scenario.cause,
        ),
      );
      assert(!JSON.stringify(blockedDetail.events).includes(secret));
      assert(!JSON.stringify(blockedDetail.run.result).includes(secret));
      const selectionApi = await client.get<{
        decision: SelectionDecision;
        explanation: string[];
      }>(`/api/runs/${run.id}/selection`);
      assert.deepEqual(selectionApi.decision.fallback, selection.fallback);
      assert(
        selectionApi.explanation.join("\n").includes(
          `Fallback: causa=${scenario.cause}`,
        ),
      );
      assert(
        selectionApi.explanation.join("\n").includes("resultado=blocked"),
      );
      const selectionCliJson = JSON.parse(
        cli("run", "selection", run.id, "--json"),
      ) as { decision: SelectionDecision };
      assert.equal(
        selectionCliJson.decision.fallback?.outcome,
        "blocked",
      );
      const selectionCli = cli("run", "selection", run.id);
      assert(selectionCli.includes(`causa=${scenario.cause}`));
      assert(selectionCli.includes("resultado=blocked"));
      const showCli = cli("run", "show", run.id);
      assert(showCli.includes(`Fallback: causa=${scenario.cause}`));
      assert(!showCli.includes(secret));
    } else {
      const expected = scenario.expected as {
        blocked: false;
        spec: string;
        changedDimensions: string[];
        allowedDimensions: string[];
        rejectedContains: string;
      };
      assert.equal(second.body!.blocked, undefined);
      assert.equal(selection.choice?.spec, expected.spec);
      assert.equal(selection.fallback!.outcome, "selected");
      assert.equal(selection.fallback!.blockedReason, null);
      for (const dimension of expected.changedDimensions)
        assert(
          selection.fallback!.changedDimensions.includes(dimension as never),
          `expected changed dimension ${dimension} for ${scenario.cause}`,
        );
      assert(
        selection.alternatives.some(
          (entry) => entry.spec === expected.spec && entry.selected,
        ),
      );
      assert(
        selection.rejected
          .flatMap((entry) => entry.reasons)
          .join(" ")
          .includes(expected.rejectedContains),
      );
      const selectedDetail = await detail(run.id);
      assert.equal(selectedDetail.run.status, "running");
      assert.equal(
        selectedDetail.events.filter(
          (event) => event.type === "model.attempt",
        ).length,
        2,
      );
      assert(
        selectedDetail.events.some(
          (event) =>
            event.type === "selection.decided" &&
            event.data.outcome === "selected" &&
            event.data.fallback?.cause === scenario.cause &&
            event.data.fallback?.outcome === "selected" &&
            event.data.choice?.spec === expected.spec,
        ),
      );
      assert.deepEqual(
        selectedDetail.selectionDecision?.fallback,
        selection.fallback,
      );
      assert(!JSON.stringify(selectedDetail.events).includes(secret));
      const selectionApi = await client.get<{
        decision: SelectionDecision;
        explanation: string[];
      }>(`/api/runs/${run.id}/selection`);
      assert.deepEqual(selectionApi.decision.fallback, selection.fallback);
      assert(
        selectionApi.explanation.join("\n").includes(
          `Fallback: causa=${scenario.cause}`,
        ),
      );
      assert(
        selectionApi.explanation.join("\n").includes("Alternativas:"),
      );
      const selectionCliJson = JSON.parse(
        cli("run", "selection", run.id, "--json"),
      ) as { decision: SelectionDecision };
      assert.equal(
        selectionCliJson.decision.fallback?.cause,
        scenario.cause,
      );
      const selectionCli = cli("run", "selection", run.id);
      assert(selectionCli.includes(`causa=${scenario.cause}`));
      assert(selectionCli.includes("resultado=selected"));
      assert(selectionCli.includes(expected.spec));
      const showCli = cli("run", "show", run.id);
      assert(showCli.includes(`Fallback: causa=${scenario.cause}`));
      assert(showCli.includes(expected.spec));
      assert(!showCli.includes(secret));
      await cancelManualRun(run.id, fencingToken);
    }
  }

  // Real Runner: structured model-unavailable failures fall back to the only
  // other authorized model in the same provider, then block cleanly without
  // spawning a third Harness process.
  await client.post("/api/projects", {
    id: "fixture-fallback-real-block",
    name: "fixture-fallback-real-block",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [`${models[0]}#low`, `${models[1]}#low`],
      allowedRunnerProfiles: ["fallback-pilot-profile"],
      maxConcurrentRuns: 2,
      maxAttempts: 4,
    },
  });
  const fallbackRunner = start("runner", {
    FACTORY_RUNNER_ID: "fallback-pilot-runner",
    FACTORY_RUNNER_NAME: "Fallback Pilot Runner",
    FACTORY_RUNNER_PROFILE: "fallback-pilot-profile",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_HOST: "fallback-pilot-host",
    FACTORY_RUNNER_WORKSPACE_ROOT: join(root, "runtime-fallback-pilot"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
    FACTORY_OPENCODE_TIMEOUT_MS: "10000",
  });
  extraRunners.push(fallbackRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find(
      (runner) => runner.id === "fallback-pilot-runner",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  const blockSecret = "fallback-block-secret-999";
  const blockRun = await createRun(
    "fixture-fallback-real-block",
    "PILOT-FALLBACK-BLOCK",
    `Corrigir texto do README\n\nFALLBACK-BLOCK Ajuste simples de redação ${blockSecret}`,
  );
  let blockDetail: FallbackPilotDetail | null = null;
  for (let attempt = 0; attempt < 300; attempt += 1) {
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
        `fallback block run ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events)}`,
      );
    }
    await Bun.sleep(100);
  }
  assert(blockDetail, "fallback block run did not reach blocked");
  assert.equal(blockDetail.run.status, "blocked");
  assert.equal(blockDetail.run.result?.reason, "fallback-blocked");
  assert.equal(blockDetail.run.result?.fallback?.cause, "model-unavailable");
  assert(String(blockDetail.run.error).includes("model-unavailable"));
  const blockAttempts = blockDetail.events.filter(
    (event) => event.type === "model.attempt",
  );
  assert.equal(blockAttempts.length, 2);
  const blockAttemptSpecs = blockAttempts.map(
    (event) => event.data.model as string,
  );
  assert.equal(new Set(blockAttemptSpecs).size, 2);
  assert.deepEqual(
    [...blockAttemptSpecs].sort(),
    [`${models[0]}#low`, `${models[1]}#low`].sort(),
  );
  for (const spec of blockAttemptSpecs)
    assert(spec.startsWith("opencode-go/"));
  const blockFailures = blockDetail.events.filter(
    (event) => event.type === "model.failed",
  );
  assert.equal(blockFailures.length, 2);
  for (const failure of blockFailures)
    assert.equal(failure.data.fallbackCause, "model-unavailable");
  const fallbackSelectedEvent = blockDetail.events.find(
    (event) =>
      event.type === "selection.decided" &&
      event.data.fallback?.cause === "model-unavailable" &&
      event.data.fallback?.outcome === "selected" &&
      event.data.fallback?.changedDimensions?.includes("model"),
  );
  assert(fallbackSelectedEvent, "missing audited fallback selection");
  assert(
    blockAttemptSpecs.includes(
      fallbackSelectedEvent.data.choice?.spec as string,
    ),
  );
  const fallbackBlockedEvent = blockDetail.events.find(
    (event) =>
      event.type === "selection.decided" &&
      event.data.fallback?.cause === "model-unavailable" &&
      event.data.fallback?.outcome === "blocked",
  );
  assert(fallbackBlockedEvent, "missing blocked fallback selection audit");
  assert.equal(
    fallbackBlockedEvent.data.fallback.previous.spec,
    fallbackSelectedEvent.data.choice.spec,
  );
  assert(
    blockDetail.events.some(
      (event) =>
        event.type === "fallback.blocked" &&
        event.data.cause === "model-unavailable" &&
        event.data.reason === "fallback-blocked",
    ),
  );
  assert(blockDetail.failure?.fallbackTaxonomy);
  assert.equal(blockDetail.failure.fallbackTaxonomy.taxonomyVersion, 1);
  const invocationLines = existsSync(opencodeLog)
    ? readFileSync(opencodeLog, "utf8")
        .split("\n")
        .filter(
          (line) =>
            line.includes(`sf-${blockRun.id}`) && line.includes("--model"),
        )
    : [];
  assert.equal(invocationLines.length, 2);
  for (const spec of blockAttemptSpecs)
    assert(
      invocationLines.some((line) => line.includes(`--model ${spec}`)),
      `missing opencode invocation for ${spec}`,
    );
  assert(!JSON.stringify(blockDetail.events).includes(blockSecret));
  assert(!JSON.stringify(blockDetail.run.result).includes(blockSecret));
  const blockSelectionCli = cli("run", "selection", blockRun.id);
  assert(blockSelectionCli.includes("causa=model-unavailable"));
  assert(blockSelectionCli.includes("resultado=blocked"));
  const blockShowCli = cli("run", "show", blockRun.id);
  assert(blockShowCli.includes("model-unavailable"));
  assert(blockShowCli.includes("fallback blocked"));
  assert(!blockShowCli.includes(blockSecret));
  fallbackRunner.kill("SIGKILL");
  await wait(
    async () =>
      fallbackRunner.exitCode !== null || fallbackRunner.signalCode !== null,
  );
}
