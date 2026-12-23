import assert from "node:assert/strict";
import { join } from "node:path";
import { defaultRunDatabaseName } from "./database";
import {
  cli,
  client,
  createdDatabases,
  detail,
  extraRunners,
  models,
  pilotLockPort,
  psqlValue,
  root,
  type RunDetail,
  type RunView,
  sqlLiteral,
  start,
  url,
  wait,
} from "./pilot-harness";

export async function runDecisionObservationPilot(
  decisionRegistered: { definitionId: string; version: number; hash: string },
  decisionV2: { version: number; hash: string },
) {
  // Observation mode: a decision model version is configured per project,
  // runs in parallel with the deterministic flow and records an auditable
  // history without influencing selection, execution or cleanup. Failures
  // degrade to deterministic rules without interrupting the Run.
  await client.post("/api/projects", {
    id: "fixture-observation",
    name: "fixture-observation",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
    },
  });
  await client.post("/api/projects", {
    id: "fixture-observation-control",
    name: "fixture-observation-control",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
    },
  });
  const observationConfiguredCli = JSON.parse(
    cli(
      "decision-observation",
      "configure",
      "--project",
      "fixture-observation",
      "--definition",
      "pilot-effort-selection",
      "--version",
      "1",
      "--json",
    ),
  ) as {
    projectId: string;
    enabled: boolean;
    config: { definitionId: string; definitionVersion: number };
    definition: { definitionId: string; version: number; hash: string };
  };
  assert.equal(observationConfiguredCli.projectId, "fixture-observation");
  assert.equal(observationConfiguredCli.enabled, true);
  assert.deepEqual(observationConfiguredCli.config, {
    definitionId: "pilot-effort-selection",
    definitionVersion: 1,
  });
  assert.equal(
    observationConfiguredCli.definition.hash,
    decisionRegistered.hash,
  );
  const observationConfigApi = await client.get<
    typeof observationConfiguredCli
  >("/api/projects/fixture-observation/decision-observation");
  assert.deepEqual(observationConfigApi, observationConfiguredCli);
  const observationConfiguredV2 = await client.post<
    typeof observationConfiguredCli
  >("/api/projects/fixture-observation/decision-observation", {
    definitionId: "pilot-effort-selection",
    definitionVersion: 2,
  });
  assert.equal(observationConfiguredV2.config.definitionVersion, 2);
  assert.equal(observationConfiguredV2.definition.hash, decisionV2.hash);
  const observationConfiguredBack = JSON.parse(
    cli(
      "decision-observation",
      "configure",
      "--project",
      "fixture-observation",
      "--definition",
      "pilot-effort-selection",
      "--version",
      "1",
      "--json",
    ),
  ) as typeof observationConfiguredCli;
  assert.equal(observationConfiguredBack.config.definitionVersion, 1);
  const observationShowCli = cli(
    "decision-observation",
    "show",
    "--project",
    "fixture-observation",
  );
  assert(
    observationShowCli.includes(
      "Modo de observação fixture-observation: ativo · definição pilot-effort-selection v1",
    ),
  );

  const observationRunner = start("runner", {
    FACTORY_RUNNER_ID: "observation-runner",
    FACTORY_RUNNER_NAME: "Observation Runner",
    FACTORY_RUNNER_PROFILE: "pilot-local",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-observation"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 20),
    FACTORY_RECONCILE_MS: "600000",
  });
  extraRunners.push(observationRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "observation-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  const waitRunSucceeded = async (runId: string) => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const current = await detail(runId);
      if (current.run.status === "succeeded") return current;
      if (
        ["failed", "blocked", "cancelled", "expired"].includes(
          current.run.status,
        )
      ) {
        throw new Error(
          `run ${runId} ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events.filter((event) => /refused|authorization|decision-observation|permit|claim/.test(event.type)))}`,
        );
      }
      await Bun.sleep(100);
    }
    throw new Error(
      `run ${runId} did not succeed: ${JSON.stringify((await detail(runId)).run)}`,
    );
  };
  const createObservationRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    priority: number,
  ) => {
    const created = await client.post<RunView>("/api/runs", {
      projectId,
      task: "explore",
      ticketRef,
      prompt,
      priority,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };
  const observationSimplePrompt =
    "Corrigir texto do README\n\nAjuste simples de redação";
  const observedRun = await createObservationRun(
    "fixture-observation",
    "PILOT-OBSERVATION-SIMPLE",
    observationSimplePrompt,
    1000,
  );
  const controlRun = await createObservationRun(
    "fixture-observation-control",
    "PILOT-OBSERVATION-CONTROL",
    observationSimplePrompt,
    999,
  );
  assert.equal(observedRun.modelTier, "economy");
  assert.equal(controlRun.modelTier, "economy");
  await waitRunSucceeded(observedRun.id);
  await waitRunSucceeded(controlRun.id);
  type ObservationView = {
    id: string;
    runId: string;
    projectId: string;
    status: string;
    mode: string;
    definitionId: string;
    definitionVersion: number;
    definitionHash: string;
    model: { id: string; version: string } | null;
    input: {
      ticket: {
        ref: string;
        title: string;
        body: string | null;
        labels: string[];
      };
      run: {
        id: string;
        modelTier: string;
        [key: string]: unknown;
      };
      project: {
        id: string;
        [key: string]: unknown;
      };
      [key: string]: unknown;
    };
    inputChecksum: string;
    policy: {
      mode: string;
      observationOnly: boolean;
      authorizesEffect: boolean;
      influencesSelection: boolean;
      definitionId: string;
      definitionVersion: number;
      definitionHash: string;
      autonomy: number | null;
      allowedModels: string[];
      maxAttempts: number | null;
      [key: string]: unknown;
    };
    alternatives: Array<{
      id: string;
      label: string;
      description?: string | null;
    }>;
    recommendation: {
      recommendedAlternative: string;
      alternativeLabel: string;
      confidence: number;
      advisoryOnly: boolean;
      authorizesEffect: boolean;
      definitionVersion: number;
      definitionHash: string;
      [key: string]: unknown;
    } | null;
    failure: {
      reason: string;
      outputReasons?: string[];
      message?: string;
      [key: string]: unknown;
    } | null;
    effectiveChoice: {
      source: string;
      modelTier: string;
      effort: string | null;
      reasons?: string[];
      selection: {
        runnerId: string | null;
        runnerName: string | null;
        profile: string | null;
        fitRank: number | null;
        headroom: number | null;
      } | null;
      [key: string]: unknown;
    };
    outcome: {
      status: string;
      successful: boolean;
      finishedAt: string | null;
      error: string | null;
      effectiveModelTier?: string | null;
      effectiveEffort?: string | null;
      failure: unknown;
      [key: string]: unknown;
    } | null;
    cleanup: {
      state: string;
      worktreeRemoved: boolean;
      reasons?: string[];
      [key: string]: unknown;
    } | null;
    agreement: {
      comparable: boolean;
      agreed: boolean | null;
      basis: string;
      recommendedAlternative: string | null;
      actualAlternative: string | null;
      reason?: string;
      [key: string]: unknown;
    } | null;
    latencyMs: number | null;
    cost: { amount: number; currency: string } | null;
    createdAt: string;
    evaluatedAt: string | null;
    updatedAt: string;
  };
  const getObservation = (runId: string) =>
    client.get<ObservationView>(`/api/runs/${runId}/decision-observation`);
  const waitObservation = async (
    runId: string,
    predicate: (record: ObservationView) => boolean,
  ): Promise<ObservationView> => {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      try {
        const record = await getObservation(runId);
        if (predicate(record)) return record;
      } catch {
        // Observation record not created yet.
      }
      await Bun.sleep(50);
    }
    throw new Error(`observation for run ${runId} did not settle`);
  };
  const observedDetail = await detail(observedRun.id);
  const controlDetail = await detail(controlRun.id);
  assert.equal(observedDetail.run.status, "succeeded");
  assert.equal(controlDetail.run.status, "succeeded");
  assert.equal(observedDetail.run.modelTier, controlDetail.run.modelTier);
  assert.equal(
    observedDetail.run.classification?.recommendedEffort,
    controlDetail.run.classification?.recommendedEffort,
  );
  assert.equal("economy", observedDetail.run.modelTier);
  assert.equal("low", observedDetail.run.classification?.recommendedEffort);
  assert.equal(
    (observedDetail.run.result as Record<string, any>).cleanup?.worktreeRemoved,
    true,
  );
  assert.equal(
    (controlDetail.run.result as Record<string, any>).cleanup?.worktreeRemoved,
    true,
  );
  assert.equal(
    (observedDetail.run.result as Record<string, any>).delivery?.state,
    (controlDetail.run.result as Record<string, any>).delivery?.state,
  );
  const controlObservationResponse = await fetch(
    `${url}/api/runs/${controlRun.id}/decision-observation`,
  );
  assert.equal(controlObservationResponse.status, 404);

  const observedRecord = await waitObservation(
    observedRun.id,
    (record) => record.status === "recommended" && record.outcome !== null,
  );
  assert.equal(observedRecord.mode, "observation");
  assert.equal(observedRecord.definitionId, "pilot-effort-selection");
  assert.equal(observedRecord.definitionVersion, 1);
  assert.equal(observedRecord.definitionHash, decisionRegistered.hash);
  assert.deepEqual(observedRecord.model, {
    id: "fixture-decision-model",
    version: "1.0.0",
  });
  assert.deepEqual(
    observedRecord.alternatives.map((entry) => entry.id),
    ["low", "medium", "high"],
  );
  assert.deepEqual(observedRecord.policy, {
    mode: "observation",
    observationOnly: true,
    authorizesEffect: false,
    influencesSelection: false,
    definitionId: "pilot-effort-selection",
    definitionVersion: 1,
    definitionHash: decisionRegistered.hash,
    autonomy: 0,
    allowedModels: models
      .map((model) => `${model}#low`)
      .slice()
      .sort(),
    maxAttempts: null,
  });
  assert.equal(observedRecord.input.ticket.ref, "PILOT-OBSERVATION-SIMPLE");
  assert.equal(observedRecord.input.run.id, observedRun.id);
  assert.equal(observedRecord.input.run.modelTier, "economy");
  assert.equal(observedRecord.input.project.id, "fixture-observation");
  assert.match(observedRecord.inputChecksum, /^[a-f0-9]{64}$/);
  assert.equal(observedRecord.recommendation?.recommendedAlternative, "high");
  assert.equal(observedRecord.recommendation?.alternativeLabel, "Alto");
  assert.equal(observedRecord.recommendation?.confidence, 0.9);
  assert.equal(observedRecord.recommendation?.advisoryOnly, true);
  assert.equal(observedRecord.recommendation?.authorizesEffect, false);
  assert.equal(observedRecord.recommendation?.definitionVersion, 1);
  assert.equal(
    observedRecord.recommendation?.definitionHash,
    decisionRegistered.hash,
  );
  assert.equal(observedRecord.failure, null);
  assert.deepEqual(observedRecord.effectiveChoice, {
    source: "deterministic",
    modelTier: "economy",
    effort: "low",
    reasons: observedDetail.run.classification?.recommendation?.reasons,
    selection: {
      runnerId: "observation-runner",
      runnerName: "Observation Runner",
      profile: "pilot-local",
      fitRank: 0,
      headroom: observedRecord.effectiveChoice.selection?.headroom,
    },
  });
  assert.equal(
    typeof observedRecord.effectiveChoice.selection?.headroom,
    "number",
  );
  assert.deepEqual(observedRecord.outcome, {
    status: "succeeded",
    successful: true,
    finishedAt: observedDetail.run.finishedAt,
    error: null,
    effectiveModelTier: "economy",
    effectiveEffort: "low",
    failure: null,
  });
  assert.equal(observedRecord.cleanup?.state, "cleaned");
  assert.equal(observedRecord.cleanup?.worktreeRemoved, true);
  assert.deepEqual(observedRecord.agreement, {
    comparable: true,
    agreed: false,
    basis: "outcome-tier",
    recommendedAlternative: "high",
    actualAlternative: "low",
    reason: "Recomendação diverge do resultado real de tier/esforço.",
  });
  assert.equal(typeof observedRecord.latencyMs, "number");
  assert((observedRecord.latencyMs ?? -1) >= 0);
  assert.deepEqual(observedRecord.cost, { amount: 0.002, currency: "USD" });

  const observedAfter = await detail(observedRun.id);
  assert(observedAfter.decisionObservation);
  const observationEventTypes = observedAfter.events
    .filter((event) => event.type.startsWith("decision-observation."))
    .map((event) => event.type);
  assert(observationEventTypes.includes("decision-observation.recorded"));
  assert(observationEventTypes.includes("decision-observation.recommended"));
  assert(observationEventTypes.includes("decision-observation.outcome"));
  const recommendedEvent = observedAfter.events.find(
    (event) => event.type === "decision-observation.recommended",
  );
  assert.equal(recommendedEvent?.data.recommendedAlternative, "high");
  assert.equal(recommendedEvent?.data.authorizesEffect, false);
  assert(!("justification" in (recommendedEvent?.data ?? {})));

  const timeoutRun = await createObservationRun(
    "fixture-observation",
    "PILOT-OBSERVATION-FAIL-TIMEOUT",
    "Ajuste simples com fallback de timeout",
    998,
  );
  await waitRunSucceeded(timeoutRun.id);
  const timeoutObservation = await waitObservation(
    timeoutRun.id,
    (record) => record.status === "fallback" && record.outcome !== null,
  );
  assert.equal(timeoutObservation.failure?.reason, "timeout");
  assert.equal(timeoutObservation.recommendation, null);
  assert.equal(timeoutObservation.outcome?.status, "succeeded");
  assert.equal(timeoutObservation.cleanup?.state, "cleaned");
  assert.equal(timeoutObservation.effectiveChoice.modelTier, "economy");
  const timeoutDetail = await detail(timeoutRun.id);
  assert.equal(timeoutDetail.run.status, "succeeded");
  assert.equal(timeoutDetail.run.modelTier, "economy");
  assert(
    timeoutDetail.events.some(
      (event) => event.type === "decision-observation.fallback",
    ),
  );

  const unavailableRun = await createObservationRun(
    "fixture-observation",
    "PILOT-OBSERVATION-FAIL-UNAVAILABLE",
    "Ajuste simples com modelo indisponível",
    997,
  );
  const invalidRun = await createObservationRun(
    "fixture-observation",
    "PILOT-OBSERVATION-FAIL-INVALID",
    "Ajuste simples com resposta inválida",
    996,
  );
  const unavailableObservation = await waitObservation(
    unavailableRun.id,
    (record) => record.status === "fallback",
  );
  const invalidObservation = await waitObservation(
    invalidRun.id,
    (record) => record.status === "fallback",
  );
  assert.equal(unavailableObservation.failure?.reason, "unavailable");
  assert.equal(invalidObservation.failure?.reason, "invalid-response");
  assert(
    invalidObservation.failure?.outputReasons?.includes("unknown-alternative"),
  );
  assert.equal(unavailableObservation.recommendation, null);
  assert.equal(invalidObservation.recommendation, null);

  const observationsApi = await client.get<ObservationView[]>(
    "/api/decision-observations?projectId=fixture-observation",
  );
  assert.equal(observationsApi.length, 4);
  assert.deepEqual(
    new Set(observationsApi.map((record) => record.runId)),
    new Set([observedRun.id, timeoutRun.id, unavailableRun.id, invalidRun.id]),
  );
  const observationsJsonCli = JSON.parse(
    cli("decision-observations", "--project", "fixture-observation", "--json"),
  ) as ObservationView[];
  assert.equal(observationsJsonCli.length, 4);
  const observationsTextCli = cli(
    "decision-observations",
    "--project",
    "fixture-observation",
  );
  assert(observationsTextCli.includes(observedRun.id));
  assert(observationsTextCli.includes("recommended"));
  assert(observationsTextCli.includes("fallback"));
  assert(observationsTextCli.includes("rec=high"));

  const observationMetrics = await client.get<Record<string, any>>(
    "/api/decision-observations/metrics?projectId=fixture-observation",
  );
  assert.equal(observationMetrics.total, 4);
  assert.equal(observationMetrics.recommended, 1);
  assert.equal(observationMetrics.fallback, 3);
  assert.equal(observationMetrics.pending, 0);
  assert.deepEqual(observationMetrics.failures, {
    total: 3,
    byReason: { timeout: 1, unavailable: 1, "invalid-response": 1 },
  });
  assert.deepEqual(observationMetrics.agreement, {
    comparable: 1,
    agreed: 0,
    disagreed: 1,
    rate: 0,
  });
  assert.equal(observationMetrics.latency.samples, 4);
  assert.equal(typeof observationMetrics.latency.averageMs, "number");
  assert.deepEqual(observationMetrics.cost, {
    reported: 1,
    totalByCurrency: { USD: 0.002 },
  });
  assert.equal(
    observationMetrics.byModel["fixture-decision-model@1.0.0"].total,
    4,
  );
  assert.equal(
    observationMetrics.byDefinition["pilot-effort-selection@1"].total,
    4,
  );
  const observationMetricsJsonCli = JSON.parse(
    cli(
      "decision-observation",
      "metrics",
      "--project",
      "fixture-observation",
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(observationMetricsJsonCli.total, 4);
  assert.equal(observationMetricsJsonCli.fallback, 3);
  const observationMetricsTextCli = cli(
    "decision-observation",
    "metrics",
    "--project",
    "fixture-observation",
  );
  assert(observationMetricsTextCli.includes("Observações: total=4"));
  assert(observationMetricsTextCli.includes("Concordância: 0/1"));
  assert(observationMetricsTextCli.includes("Latência: amostras=4"));
  assert(observationMetricsTextCli.includes("Custo: reportado=1 · USD=0.002"));
  assert(observationMetricsTextCli.includes("Falhas: 3"));

  const observationRunCli = cli("run", "show", observedRun.id);
  assert(observationRunCli.includes("Observação: recommended"));
  assert(observationRunCli.includes("recomendação high"));
  assert(observationRunCli.includes("escolha determinística economy/low"));
  assert(observationRunCli.includes("concordância false"));
  assert(observationRunCli.includes("resultado succeeded"));
  assert(observationRunCli.includes("limpeza cleaned"));
  const observationRunCliJson = JSON.parse(
    cli("run", "show", observedRun.id, "--json"),
  ) as RunDetail;
  assert.equal(
    observationRunCliJson.decisionObservation?.recommendation
      ?.recommendedAlternative,
    "high",
  );
  const observationRows = psqlValue(
    `SELECT json_agg(json_build_object('runId', run_id, 'status', status, 'definitionId', definition_id, 'version', definition_version, 'hash', definition_hash, 'model', model, 'hasInput', input IS NOT NULL, 'hasPolicy', policy IS NOT NULL, 'hasAlternatives', alternatives IS NOT NULL, 'hasEffectiveChoice', effective_choice IS NOT NULL, 'hasOutcome', outcome IS NOT NULL, 'hasCleanup', cleanup IS NOT NULL, 'hasAgreement', agreement IS NOT NULL, 'latencyMs', latency_ms, 'cost', cost) ORDER BY created_at) FROM decision_observations WHERE project_id = 'fixture-observation'`,
  );
  assert(observationRows.includes(observedRun.id));
  assert(
    observationRows.includes('"hasInput" : true') ||
      observationRows.includes('"hasInput":true'),
  );
  assert(
    observationRows.includes('"hasPolicy" : true') ||
      observationRows.includes('"hasPolicy":true'),
  );
  assert(
    observationRows.includes('"hasAlternatives" : true') ||
      observationRows.includes('"hasAlternatives":true'),
  );
  assert(
    observationRows.includes('"hasEffectiveChoice" : true') ||
      observationRows.includes('"hasEffectiveChoice":true'),
  );
  assert(
    observationRows.includes('"hasOutcome" : true') ||
      observationRows.includes('"hasOutcome":true'),
  );
  assert(
    observationRows.includes('"hasCleanup" : true') ||
      observationRows.includes('"hasCleanup":true'),
  );
  assert(
    observationRows.includes('"hasAgreement" : true') ||
      observationRows.includes('"hasAgreement":true'),
  );
  assert(!observationRows.includes("conversation"));
  assert(!observationRows.includes("reasoning"));
  const observationEvents = psqlValue(
    `SELECT coalesce(json_agg(json_build_object('runId', run_id, 'type', type, 'data', data) ORDER BY id), '[]'::json) FROM events WHERE run_id IN (${[observedRun.id, timeoutRun.id, unavailableRun.id, invalidRun.id].map(sqlLiteral).join(", ")}) AND type LIKE 'decision-observation.%'`,
  );
  assert(observationEvents.includes("decision-observation.recorded"));
  assert(observationEvents.includes("decision-observation.recommended"));
  assert(observationEvents.includes("decision-observation.outcome"));
  assert(observationEvents.includes("decision-observation.fallback"));
  assert(
    observationEvents.includes('"authorizesEffect": false') ||
      observationEvents.includes('"authorizesEffect":false'),
  );
  assert(!observationEvents.includes("conversation"));
  assert(!observationEvents.includes("reasoning"));
  assert(!observationEvents.includes("conversa completa"));

  observationRunner.kill("SIGKILL");
  await wait(
    async () =>
      observationRunner.exitCode !== null ||
      observationRunner.signalCode !== null,
  );
}
