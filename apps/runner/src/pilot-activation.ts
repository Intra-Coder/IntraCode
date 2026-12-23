import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import assert from "node:assert/strict";
import type { SelectionDecision } from "@software-factory/core";

export interface ActivationPilotRunView {
  id: string;
  status?: string;
  error?: string | null;
  modelTier?: string;
  classification?: {
    recommendedModelTier?: string;
    recommendedEffort?: string;
    recommendation?: { source?: string; reasons?: string[] };
  } | null;
  result?: Record<string, unknown> | null;
}

export interface ActivationPilotRunDetail {
  run: ActivationPilotRunView;
  events: Array<{ type: string; data: Record<string, unknown> }>;
  selectionDecision?: SelectionDecision | null;
}

export interface ActivationPilotContext {
  root: string;
  url: string;
  lockPort: number;
  opencodeLog: string;
  models: string[];
  decisionRegistered: { definitionId: string; version: number; hash: string };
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
  status: (id: string, value: string) => Promise<unknown>;
  detail: (id: string) => Promise<ActivationPilotRunDetail>;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
}

export async function runDecisionActivationPilot(
  ctx: ActivationPilotContext,
): Promise<void> {
  type DecisionEvaluationResponse = {
    id: string;
    createdAt: string;
    definition: { id: string; version: number; hash: string };
    caseSet: { id: string; version: number; hash: string };
    model: { id: string; version: string };
    advisoryOnly: boolean;
    authorizesEffect: boolean;
    cases: Array<Record<string, unknown>>;
    summary: Record<string, unknown>;
  };
  const {
    root,
    url,
    lockPort,
    opencodeLog,
    models,
    decisionRegistered,
    client,
    cli,
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start,
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  } = ctx;

  // Explicit activation of an evaluated decision version: the activation is a
  // human decision recorded via API/CLI that must reference a registered
  // evaluation and matching definition/model version. Once active, the model
  // recommendation can influence selection only inside project policy; hard
  // constraints (allowed models, autonomy, authorization, cleanup) stay
  // deterministic and any failure or out-of-policy recommendation degrades to
  // deterministic rules without interrupting the Run.
  const activationSecret = "ghp_pilotactivationsecret1234567890";
  await client.post("/api/projects", {
    id: "fixture-activation",
    name: "fixture-activation",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: [
        ...models.map((model) => `${model}#low`),
        `${models[1]}#high`,
      ],
    },
  });
  await client.post("/api/projects", {
    id: "fixture-activation-restricted",
    name: "fixture-activation-restricted",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
    },
  });
  const effortEvaluation = JSON.parse(
    cli(
      "decision-evaluation",
      "run",
      "--set",
      "pilot-history",
      "--set-version",
      "1",
      "--definition",
      "pilot-effort-selection",
      "--definition-version",
      "1",
      "--model",
      "fixture-decision-model@1.0.0",
      "--json",
    ),
  ) as DecisionEvaluationResponse;
  assert.equal(effortEvaluation.definition.id, "pilot-effort-selection");
  assert.equal(effortEvaluation.definition.version, 1);
  assert.equal(effortEvaluation.definition.hash, decisionRegistered.hash);
  assert.equal(effortEvaluation.model.id, "fixture-decision-model");
  assert.equal(effortEvaluation.model.version, "1.0.0");

  // Refusals: missing evaluation, evaluation for another definition/version,
  // wrong model version and secret-bearing human decisions are audited.
  const activationRefusalMissing = await fetch(
    `${url}/api/projects/fixture-activation/decision-activation`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definitionId: "pilot-effort-selection",
        definitionVersion: 1,
        evaluationId: "00000000-0000-4000-8000-000000000000",
        decidedBy: "pilot-operator",
      }),
    },
  );
  assert.equal(activationRefusalMissing.status, 404);
  assert(
    ((await activationRefusalMissing.json()) as { reasons: string[] }).reasons.includes(
      "evaluation-not-found",
    ),
  );
  const activationRefusalVersion = await fetch(
    `${url}/api/projects/fixture-activation/decision-activation`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definitionId: "pilot-effort-selection",
        definitionVersion: 2,
        evaluationId: effortEvaluation.id,
        decidedBy: "pilot-operator",
      }),
    },
  );
  assert.equal(activationRefusalVersion.status, 409);
  assert(
    ((await activationRefusalVersion.json()) as { reasons: string[] }).reasons.includes(
      "version-mismatch",
    ),
  );
  const activationRefusalDefinition = await fetch(
    `${url}/api/projects/fixture-activation/decision-activation`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definitionId: "pilot-outcome-selection",
        definitionVersion: 1,
        evaluationId: effortEvaluation.id,
        decidedBy: "pilot-operator",
      }),
    },
  );
  assert.equal(activationRefusalDefinition.status, 409);
  assert(
    ((await activationRefusalDefinition.json()) as { reasons: string[] }).reasons.includes(
      "definition-mismatch",
    ),
  );
  const activationRefusalModel = await fetch(
    `${url}/api/projects/fixture-activation/decision-activation`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definitionId: "pilot-effort-selection",
        definitionVersion: 1,
        evaluationId: effortEvaluation.id,
        decidedBy: "pilot-operator",
        model: { id: "fixture-decision-model", version: "2.0.0" },
      }),
    },
  );
  assert.equal(activationRefusalModel.status, 409);
  assert(
    ((await activationRefusalModel.json()) as { reasons: string[] }).reasons.includes(
      "model-mismatch",
    ),
  );
  const activationRefusalSecret = await fetch(
    `${url}/api/projects/fixture-activation/decision-activation`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        definitionId: "pilot-effort-selection",
        definitionVersion: 1,
        evaluationId: effortEvaluation.id,
        decidedBy: `pilot-operator token=${activationSecret}`,
      }),
    },
  );
  assert.equal(activationRefusalSecret.status, 400);
  assert(!(await activationRefusalSecret.text()).includes(activationSecret));
  const noActivationYet = await client.get<{
    projectId: string;
    enabled: boolean;
    config: unknown;
  }>("/api/projects/fixture-activation/decision-activation");
  assert.equal(noActivationYet.enabled, false);
  assert.equal(noActivationYet.config, null);

  type DecisionActivationView = {
    projectId: string;
    enabled: boolean;
    config: {
      definitionId: string;
      definitionVersion: number;
      definitionHash: string;
      evaluationId: string;
      model: { id: string; version: string };
      decidedBy: string;
      reason: string | null;
      activatedAt: string;
    } | null;
    definition?: {
      definitionId: string;
      version: number;
      hash: string;
    } | null;
    evaluation?: { id: string } | null;
  };
  const activationView = JSON.parse(
    cli(
      "decision-activation",
      "activate",
      "--project",
      "fixture-activation",
      "--definition",
      "pilot-effort-selection",
      "--version",
      "1",
      "--evaluation",
      effortEvaluation.id,
      "--decided-by",
      "pilot-operator",
      "--reason",
      "Avaliação histórica aprovada",
      "--json",
    ),
  ) as DecisionActivationView;
  assert.equal(activationView.projectId, "fixture-activation");
  assert.equal(activationView.enabled, true);
  assert.deepEqual(activationView.config?.definitionId, "pilot-effort-selection");
  assert.equal(activationView.config?.definitionVersion, 1);
  assert.equal(activationView.config?.definitionHash, decisionRegistered.hash);
  assert.equal(activationView.config?.evaluationId, effortEvaluation.id);
  assert.deepEqual(activationView.config?.model, {
    id: "fixture-decision-model",
    version: "1.0.0",
  });
  assert.equal(activationView.config?.decidedBy, "pilot-operator");
  assert.equal(activationView.config?.reason, "Avaliação histórica aprovada");
  assert(activationView.config?.activatedAt);
  assert.deepEqual(activationView.definition, {
    definitionId: "pilot-effort-selection",
    version: 1,
    hash: decisionRegistered.hash,
  });
  assert.equal(activationView.evaluation?.id, effortEvaluation.id);
  const activationShowCli = cli(
    "decision-activation",
    "show",
    "--project",
    "fixture-activation",
  );
  assert(
    activationShowCli.includes(
      "Ativação de Modelo de decisão fixture-activation: ativa",
    ),
  );
  assert(activationShowCli.includes(`avaliação ${effortEvaluation.id}`));
  assert(activationShowCli.includes("modelo fixture-decision-model@1.0.0"));
  assert(activationShowCli.includes("decidido por pilot-operator"));
  const activationShowApi = await client.get<DecisionActivationView>(
    "/api/projects/fixture-activation/decision-activation",
  );
  assert.deepEqual(activationShowApi, activationView);
  const restrictedActivation = await client.post<DecisionActivationView>(
    "/api/projects/fixture-activation-restricted/decision-activation",
    {
      definitionId: "pilot-effort-selection",
      definitionVersion: 1,
      evaluationId: effortEvaluation.id,
      decidedBy: "pilot-operator",
    },
  );
  assert.equal(restrictedActivation.enabled, true);
  assert.equal(restrictedActivation.config?.definitionVersion, 1);

  const activationRunner = start("runner", {
    FACTORY_RUNNER_ID: "activation-runner",
    FACTORY_RUNNER_NAME: "Activation Runner",
    FACTORY_RUNNER_PROFILE: "pilot-local",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-activation"),
    FACTORY_LOCK_PORT: String(lockPort),
    FACTORY_RECONCILE_MS: "600000",
  });
  extraRunners.push(activationRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find((runner) => runner.id === "activation-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  const waitActivationRun = async (
    runId: string,
    expected: string,
  ): Promise<ActivationPilotRunDetail> => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      const current = await detail(runId);
      if (current.run.status === expected) return current;
      if (
        ["failed", "blocked", "cancelled", "expired", "succeeded"].includes(
          current.run.status ?? "",
        )
      ) {
        throw new Error(
          `activation run ${runId} ended ${current.run.status}: ${current.run.error ?? ""} events=${JSON.stringify(current.events)} opencode=${existsSync(opencodeLog) ? readFileSync(opencodeLog, "utf8").split("\n").slice(-8).join(" | ") : "missing"}`,
        );
      }
      await Bun.sleep(100);
    }
    const current = await detail(runId);
    throw new Error(
      `activation run ${runId} did not reach ${expected}: ${JSON.stringify(current.run)} events=${JSON.stringify(current.events)} opencode=${existsSync(opencodeLog) ? readFileSync(opencodeLog, "utf8").split("\n").slice(-8).join(" | ") : "missing"}`,
    );
  };
  const createActivationRun = async (
    projectId: string,
    ticketRef: string,
    prompt: string,
    task = "explore",
  ) => {
    const created = await client.post<ActivationPilotRunView>("/api/runs", {
      projectId,
      task,
      ticketRef,
      prompt,
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    return created;
  };
  const getActiveObservation = (runId: string) =>
    client.get<Record<string, any>>(`/api/runs/${runId}/decision-observation`);
  const waitActiveObservation = async (
    runId: string,
    predicate: (record: Record<string, any>) => boolean,
  ): Promise<Record<string, any>> => {
    for (let attempt = 0; attempt < 150; attempt += 1) {
      try {
        const record = await getActiveObservation(runId);
        if (predicate(record)) return record;
      } catch {
        // Observation record not created yet.
      }
      await Bun.sleep(50);
    }
    throw new Error(`active observation for run ${runId} did not settle`);
  };

  // Inside policy: the active recommendation changes selection from the
  // deterministic economy/low to premium/high.
  const allowedRun = await createActivationRun(
    "fixture-activation",
    "PILOT-ACTIVATION-ALLOWED",
    "Corrigir texto do README\n\nAjuste simples de redação",
  );
  assert.equal(allowedRun.modelTier, "premium");
  assert.equal(allowedRun.classification?.recommendedModelTier, "premium");
  assert.equal(allowedRun.classification?.recommendedEffort, "high");
  assert.equal(
    allowedRun.classification?.recommendation?.source,
    "decision-model",
  );
  assert(
    (allowedRun.classification?.recommendation?.reasons ?? [])
      .join(" ")
      .includes("Modelo de decisão ativo pilot-effort-selection v1"),
  );
  await waitActivationRun(allowedRun.id, "succeeded");
  const allowedDetail = await detail(allowedRun.id);
  assert.equal(allowedDetail.run.status, "succeeded");
  assert.equal(allowedDetail.run.modelTier, "premium");
  assert.equal(
    allowedDetail.run.classification?.recommendation?.source,
    "decision-model",
  );
  assert.equal(allowedDetail.selectionDecision?.source, "decision-model");
  assert.equal(allowedDetail.selectionDecision?.choice?.effort, "high");
  assert.equal(allowedDetail.selectionDecision?.modelDecision?.applied, true);
  assert.equal(
    (allowedDetail.run.result as Record<string, any>).cleanup?.worktreeRemoved,
    true,
  );
  const allowedRunCli = cli("run", "show", allowedRun.id);
  assert(
    allowedRunCli.includes(
      "Classificação: modelo de decisão ativo · tier premium · esforço high",
    ),
  );
  assert(allowedRunCli.includes("Observação: recommended"));
  assert(allowedRunCli.includes("modo=active"));
  assert(allowedRunCli.includes("escolha efetiva premium/high"));
  assert(allowedRunCli.includes("limpeza cleaned"));
  const allowedObservation = await waitActiveObservation(
    allowedRun.id,
    (record) => record.status === "recommended" && record.outcome !== null,
  );
  assert.equal(allowedObservation.mode, "active");
  assert.equal(allowedObservation.definitionId, "pilot-effort-selection");
  assert.equal(allowedObservation.definitionVersion, 1);
  assert.equal(allowedObservation.definitionHash, decisionRegistered.hash);
  assert.deepEqual(allowedObservation.model, {
    id: "fixture-decision-model",
    version: "1.0.0",
  });
  assert.deepEqual(allowedObservation.policy.mode, "active");
  assert.equal(allowedObservation.policy.observationOnly, false);
  assert.equal(allowedObservation.policy.influencesSelection, true);
  assert.equal(allowedObservation.policy.authorizesEffect, false);
  assert.deepEqual(allowedObservation.policy.activation, {
    evaluationId: effortEvaluation.id,
    model: { id: "fixture-decision-model", version: "1.0.0" },
    decidedBy: "pilot-operator",
    reason: "Avaliação histórica aprovada",
    activatedAt: activationView.config?.activatedAt,
  });
  assert.deepEqual(
    allowedObservation.alternatives.map((entry: any) => entry.id),
    ["low", "medium", "high"],
  );
  assert.equal(
    allowedObservation.recommendation?.recommendedAlternative,
    "high",
  );
  assert.equal(allowedObservation.recommendation?.advisoryOnly, true);
  assert.equal(allowedObservation.recommendation?.authorizesEffect, false);
  assert.equal(allowedObservation.effectiveChoice?.source, "decision-model");
  assert.equal(allowedObservation.effectiveChoice?.modelTier, "premium");
  assert.equal(allowedObservation.effectiveChoice?.effort, "high");
  assert.equal(allowedObservation.failure, null);
  assert.equal(allowedObservation.outcome?.status, "succeeded");
  assert.equal(allowedObservation.cleanup?.state, "cleaned");
  assert.equal(allowedObservation.cleanup?.worktreeRemoved, true);
  assert.equal(allowedObservation.agreement?.comparable, true);
  assert.equal(allowedObservation.agreement?.agreed, true);
  assert.equal(
    allowedObservation.agreement?.recommendedAlternative,
    allowedObservation.agreement?.actualAlternative,
  );
  assert((allowedObservation.latencyMs ?? -1) >= 0);
  assert.deepEqual(allowedObservation.cost, {
    amount: 0.002,
    currency: "USD",
  });
  assert(!JSON.stringify(allowedObservation).includes(activationSecret));
  const allowedEvents = allowedDetail.events.map((event) => event.type);
  assert(allowedEvents.includes("decision-observation.recorded"));
  assert(allowedEvents.includes("decision-observation.recommended"));
  assert(allowedEvents.includes("decision-observation.outcome"));
  assert(allowedEvents.includes("decision-activation.applied"));
  const allowedRecommendedEvent = allowedDetail.events.find(
    (event) => event.type === "decision-observation.recommended",
  );
  assert.equal(allowedRecommendedEvent?.data.mode, "active");
  assert.equal(allowedRecommendedEvent?.data.influencesSelection, true);
  assert.equal(allowedRecommendedEvent?.data.applied, true);
  assert.equal(allowedRecommendedEvent?.data.authorizesEffect, false);
  assert(!("justification" in (allowedRecommendedEvent?.data ?? {})));
  assert(!JSON.stringify(allowedDetail.events).includes(activationSecret));
  assert(
    !JSON.stringify(allowedDetail.events).includes("Recomendação de fixture."),
  );
  const opencodeLogContent = readFileSync(opencodeLog, "utf8");
  const allowedInvocation = opencodeLogContent
    .split("\n")
    .find((line) => line.includes(`sf-${allowedRun.id}`));
  assert(allowedInvocation?.includes(`--model ${models[1]}#high`));

  // Outside policy: the recommendation is refused and deterministic rules
  // keep the allowed low/effort model, recording the reason without stopping.
  const restrictedRun = await createActivationRun(
    "fixture-activation-restricted",
    "PILOT-ACTIVATION-RESTRICTED",
    "Corrigir texto do README\n\nAjuste simples de redação",
  );
  assert.equal(restrictedRun.modelTier, "economy");
  assert.equal(
    restrictedRun.classification?.recommendation?.source,
    "deterministic",
  );
  await waitActivationRun(restrictedRun.id, "succeeded");
  const restrictedDetail = await detail(restrictedRun.id);
  assert.equal(restrictedDetail.run.status, "succeeded");
  assert.equal(restrictedDetail.run.modelTier, "economy");
  assert.equal(restrictedDetail.selectionDecision?.source, "deterministic");
  assert.equal(restrictedDetail.selectionDecision?.choice?.effort, "low");
  assert.equal(
    restrictedDetail.selectionDecision?.modelDecision?.present,
    false,
  );
  const restrictedOpencodeLog = readFileSync(opencodeLog, "utf8");
  const restrictedInvocation = restrictedOpencodeLog
    .split("\n")
    .find((line) => line.includes(`sf-${restrictedRun.id}`));
  assert(restrictedInvocation?.includes(`--model ${models[0]}#low`));
  const restrictedObservation = await waitActiveObservation(
    restrictedRun.id,
    (record) => record.status === "fallback" && record.outcome !== null,
  );
  assert.equal(restrictedObservation.mode, "active");
  assert.equal(restrictedObservation.policy.mode, "active");
  assert.equal(restrictedObservation.policy.influencesSelection, true);
  assert.equal(restrictedObservation.failure?.reason, "outside-policy");
  assert.equal(
    restrictedObservation.recommendation?.recommendedAlternative,
    "high",
  );
  assert.equal(
    restrictedObservation.recommendation?.authorizesEffect,
    false,
  );
  assert.equal(restrictedObservation.effectiveChoice?.source, "deterministic");
  assert.equal(restrictedObservation.effectiveChoice?.modelTier, "economy");
  assert.equal(restrictedObservation.effectiveChoice?.effort, "low");
  assert.equal(restrictedObservation.outcome?.status, "succeeded");
  assert.equal(restrictedObservation.cleanup?.state, "cleaned");
  assert.equal(restrictedObservation.agreement?.comparable, true);
  assert.equal(restrictedObservation.agreement?.agreed, false);
  const restrictedEvents = restrictedDetail.events;
  assert(
    restrictedEvents.some(
      (event) =>
        event.type === "decision-observation.fallback" &&
        (event.data.failure as any)?.reason === "outside-policy",
    ),
  );
  assert(
    restrictedEvents.some(
      (event) =>
        event.type === "decision-activation.fallback" &&
        (event.data.failure as any)?.reason === "outside-policy",
    ),
  );

  // Deterministic fallback for model timeout, unavailability and invalid
  // response under an active version: the Run finishes normally.
  for (const scenario of [
    { ticketRef: "PILOT-ACTIVATION-FAIL-TIMEOUT", reason: "timeout" },
    {
      ticketRef: "PILOT-ACTIVATION-FAIL-UNAVAILABLE",
      reason: "unavailable",
    },
    {
      ticketRef: "PILOT-ACTIVATION-FAIL-INVALID",
      reason: "invalid-response",
    },
  ]) {
    const fallbackRun = await createActivationRun(
      "fixture-activation",
      scenario.ticketRef,
      "Ajuste simples de redação",
    );
    assert.equal(fallbackRun.modelTier, "economy");
    assert.equal(
      fallbackRun.classification?.recommendation?.source,
      "deterministic",
    );
    await waitActivationRun(fallbackRun.id, "succeeded");
    const fallbackDetail = await detail(fallbackRun.id);
    assert.equal(fallbackDetail.run.status, "succeeded");
    assert.equal(fallbackDetail.run.modelTier, "economy");
    assert(
      fallbackDetail.events.some(
        (event) => event.type === "decision-observation.fallback",
      ),
    );
    assert(
      fallbackDetail.events.some(
        (event) => event.type === "decision-activation.fallback",
      ),
    );
    const fallbackObservation = await waitActiveObservation(
      fallbackRun.id,
      (record) => record.status === "fallback" && record.outcome !== null,
    );
    assert.equal(fallbackObservation.failure?.reason, scenario.reason);
    assert.equal(fallbackObservation.recommendation, null);
    assert.equal(
      fallbackObservation.effectiveChoice?.source,
      "deterministic",
    );
    assert.equal(fallbackObservation.effectiveChoice?.modelTier, "economy");
    assert.equal(fallbackObservation.outcome?.status, "succeeded");
    assert.equal(fallbackObservation.cleanup?.state, "cleaned");
  }

  // Authority is unchanged: an active recommendation cannot authorize a write
  // Task when policy autonomy/restoration gates refuse it, and cleanup is not
  // reported as success.
  // The operations layer blocks creating an implement Run under autonomy 0, so
  // stop the runner, create the Run as explore (allowed under autonomy 0),
  // switch its task to implement in PostgreSQL before any Runner can claim it,
  // and then start a fresh Runner to exercise the write gate.
  activationRunner.kill("SIGKILL");
  await wait(
    async () =>
      activationRunner.exitCode !== null || activationRunner.signalCode !== null,
  );
  const blockedWriteRun = await createActivationRun(
    "fixture-activation",
    "PILOT-ACTIVATION-WRITE",
    "Ajuste simples de redação",
  );
  assert.equal(blockedWriteRun.modelTier, "premium");
  psql(
    `UPDATE runs SET task = 'implement' WHERE id = ${sqlLiteral(blockedWriteRun.id)}`,
  );
  const activationWriteRunner = start("runner", {
    FACTORY_RUNNER_ID: "activation-write-runner",
    FACTORY_RUNNER_NAME: "Activation Write Runner",
    FACTORY_RUNNER_PROFILE: "pilot-local",
    FACTORY_WORKSPACE_ROOT: join(root, "runtime-activation-write"),
    FACTORY_LOCK_PORT: String(lockPort + 100),
    FACTORY_RECONCILE_MS: "600000",
  });
  extraRunners.push(activationWriteRunner);
  await wait(async () => {
    const runners = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = runners.find(
      (runner) => runner.id === "activation-write-runner",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired !== true
    );
  });
  await waitActivationRun(blockedWriteRun.id, "blocked");
  const blockedWriteDetail = await detail(blockedWriteRun.id);
  assert.equal(blockedWriteDetail.run.status, "blocked");
  const blockedWriteRefusal = blockedWriteDetail.events.find(
    (event) => event.type === "write.refused",
  );
  assert(blockedWriteRefusal);
  assert.equal(
    (blockedWriteRefusal.data.checks as any).policy.ok,
    false,
  );
  const blockedWriteObservation = await waitActiveObservation(
    blockedWriteRun.id,
    (record) => record.outcome !== null,
  );
  assert.equal(blockedWriteObservation.status, "recommended");
  assert.equal(blockedWriteObservation.outcome?.status, "blocked");
  assert.equal(blockedWriteObservation.outcome?.successful, false);

  // Persisted activation, history and audit are secret/private-reasoning
  // free and preserve input, policy, alternatives, recommendation, effective
  // choice, outcome and cleanup, while the project policy is untouched.
  const activationRows = psqlValue(
    `SELECT json_agg(json_build_object('id', id, 'policy', policy, 'activation', decision_activation) ORDER BY id) FROM projects WHERE id LIKE 'fixture-activation%'`,
  );
  assert(activationRows.includes("fixture-activation"));
  assert(
    activationRows.includes(effortEvaluation.id),
  );
  assert(activationRows.includes("pilot-operator"));
  assert(activationRows.includes('"autonomy": 0') || activationRows.includes('"autonomy":0'));
  assert(!activationRows.includes(activationSecret));
  const activationEventsDb = psqlValue(
    `SELECT coalesce(json_agg(json_build_object('type', type, 'data', data) ORDER BY id), '[]'::json) FROM events WHERE type LIKE 'decision-activation.%'`,
  );
  assert(activationEventsDb.includes("decision-activation.refused"));
  assert(activationEventsDb.includes("decision-activation.activated"));
  assert(activationEventsDb.includes("decision-activation.applied"));
  assert(activationEventsDb.includes("decision-activation.fallback"));
  assert(activationEventsDb.includes("version-mismatch"));
  assert(activationEventsDb.includes("evaluation-not-found"));
  assert(
    activationEventsDb.includes('"authorizesEffect": false') ||
      activationEventsDb.includes('"authorizesEffect":false'),
  );
  assert(!activationEventsDb.includes(activationSecret));
  assert(!activationEventsDb.includes("Recomendação de fixture."));
  assert(!activationEventsDb.includes("private"));
  const activeObservationRowsRaw = psqlValue(
    `SELECT json_agg(json_build_object('runId', run_id, 'projectId', project_id, 'mode', policy->>'mode', 'influencesSelection', policy->>'influencesSelection', 'hasInput', input IS NOT NULL, 'hasPolicy', policy IS NOT NULL, 'hasAlternatives', jsonb_array_length(alternatives) > 0, 'hasRecommendation', recommendation IS NOT NULL, 'hasEffectiveChoice', effective_choice IS NOT NULL, 'hasOutcome', outcome IS NOT NULL, 'hasCleanup', cleanup IS NOT NULL, 'status', status, 'failure', failure) ORDER BY created_at, id) FROM decision_observations WHERE project_id LIKE 'fixture-activation%'`,
  );
  const activeObservationRows = JSON.parse(activeObservationRowsRaw) as Array<
    Record<string, unknown>
  >;
  assert.equal(activeObservationRows.length, 6);
  for (const runId of [allowedRun.id, restrictedRun.id, blockedWriteRun.id]) {
    const row = activeObservationRows.find((entry) => entry.runId === runId);
    assert(row);
    assert.equal(row.mode, "active");
    assert.equal(row.influencesSelection, "true");
    assert.equal(row.hasInput, true);
    assert.equal(row.hasPolicy, true);
    assert.equal(row.hasAlternatives, true);
    assert.equal(row.hasEffectiveChoice, true);
    assert.equal(row.hasOutcome, true);
    assert.equal(row.hasCleanup, true);
  }
  assert(
    activeObservationRows.every(
      (entry) =>
        entry.mode === "active" &&
        entry.hasInput === true &&
        entry.hasPolicy === true &&
        entry.hasAlternatives === true &&
        entry.hasEffectiveChoice === true &&
        entry.hasOutcome === true &&
        entry.hasCleanup === true,
    ),
  );
  assert(
    activeObservationRows.some(
      (entry) =>
        ((entry.failure as Record<string, unknown> | null)?.reason ?? "") ===
        "outside-policy",
    ),
  );
  assert(activeObservationRowsRaw.includes(allowedRun.id));
  assert(activeObservationRowsRaw.includes(restrictedRun.id));
  assert(activeObservationRowsRaw.includes(blockedWriteRun.id));
  assert(!activeObservationRowsRaw.includes(activationSecret));
  assert(!activeObservationRowsRaw.includes("conversation"));
  assert(!activeObservationRowsRaw.includes("reasoning"));
  assert(!activeObservationRowsRaw.includes("private"));
  const activationDisabledResponse = await fetch(
    `${url}/api/projects/fixture-activation-restricted/decision-activation`,
    { method: "DELETE" },
  );
  assert.equal(activationDisabledResponse.status, 200);
  const activationDisabled = (await activationDisabledResponse.json()) as DecisionActivationView;
  assert.equal(activationDisabled.enabled, false);
  assert.equal(activationDisabled.config, null);
  const activationDisabledCli = cli(
    "decision-activation",
    "show",
    "--project",
    "fixture-activation-restricted",
  );
  assert(
    activationDisabledCli.includes(
      "Ativação de Modelo de decisão fixture-activation-restricted: desativada",
    ),
  );
  activationWriteRunner.kill("SIGKILL");
  await wait(
    async () =>
      activationWriteRunner.exitCode !== null ||
      activationWriteRunner.signalCode !== null,
  );
}
