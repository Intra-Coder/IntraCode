import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultRunDatabaseName } from "./database";
import { runDecisionActivationPilot } from "./pilot-activation";
import type { CrashRecoveryFacts } from "./pilot-crash-recovery";
import { runDecisionObservationPilot } from "./pilot-decision-observation";
import {
  cli,
  client,
  create,
  createdDatabases,
  detail,
  env,
  eventCountFor,
  extraRunners,
  githubBaseUrl,
  models,
  pilotLockPort,
  postStatus,
  processes,
  psql,
  psqlValue,
  root,
  type RunView,
  sqlLiteral,
  start,
  status,
  url,
  wait,
  waitUntil,
} from "./pilot-harness";
import { verifyHumanDecisions } from "./pilot-human-decisions";
import { verifyImplementationPauseOperations } from "./pilot-implementation-pause";
import { verifyAuthorizedDevIntegration } from "./pilot-integration";
import { verifyNaturalLanguageCommands } from "./pilot-language-commands";
import { verifyStructuredOperations } from "./pilot-operations";
import type { ReviewCycleFacts } from "./pilot-review-cycle";
import type { RunSuccessFacts } from "./pilot-run-success";
import type { StartupFacts } from "./pilot-startup";

export async function verifyDecisionPolicies(
  input: Pick<StartupFacts, "opencodeLog" | "fixtureRepo"> &
    Pick<RunSuccessFacts, "successManifest"> &
    Pick<CrashRecoveryFacts, "restorationProofJson"> &
    Pick<
      ReviewCycleFacts,
      | "reviewRepo"
      | "reviewBase"
      | "reviewCommit"
      | "reviewPolicy"
      | "seedImplementSuccess"
    >,
) {
  const {
    opencodeLog,
    fixtureRepo,
    successManifest,
    restorationProofJson,
    reviewRepo,
    reviewBase,
    reviewCommit,
    reviewPolicy,
    seedImplementSuccess,
  } = input;
  await verifyAuthorizedDevIntegration({
    url,
    root,
    client,
    detail,
    cli,
    postStatus,
    waitUntil,
    seedImplementSuccess,
    reviewRepo,
    reviewBase,
    reviewCommit,
    projectPolicy: reviewPolicy,
    githubBaseUrl,
    githubToken: env.FACTORY_GITHUB_TOKEN,
    psqlValue,
    sqlLiteral,
    eventCountFor,
    mcp: processes.mcp!,
  });

  await verifyStructuredOperations({ fixtureRepo, mcp: processes.mcp! });
  await verifyHumanDecisions({ fixtureRepo, mcp: processes.mcp! });

  await verifyImplementationPauseOperations({
    fixtureRepo,
    restorationProofJson: restorationProofJson!,
    mcp: processes.mcp!,
  });

  await verifyNaturalLanguageCommands({ fixtureRepo, mcp: processes.mcp! });
  for (const projectId of [
    "fixture-operations",
    "fixture-human-decisions",
    "fixture-implementation-pause",
    "fixture-natural-commands",
  ]) {
    psql(
      `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE project_id = ${sqlLiteral(projectId)} AND status = 'queued'`,
    );
  }
  for (const extra of extraRunners) {
    try {
      extra.kill("SIGKILL");
    } catch {
      // Already exited.
    }
  }
  await wait(async () =>
    extraRunners.every(
      (extra) => extra.exitCode !== null || extra.signalCode !== null,
    ),
  );
  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE status = 'queued'`,
  );
  assert(successManifest);
  assert.equal(typeof successManifest.fencingToken, "number");

  // Decision model definitions: versioned persistence, immutability, hashes,
  // sanitized records, structured output validation and advisory-only output.
  const decisionDefinitionFile = join(root, "decision-definition.json");
  const decisionDefinition = {
    id: "pilot-effort-selection",
    title: "Escolha de esforço (piloto)",
    description: "Definição versionada exercitada pelo piloto.",
    question: "Qual esforço é adequado para este ticket?",
    alternatives: [
      { id: "low", label: "Baixo" },
      { id: "medium", label: "Médio" },
      { id: "high", label: "Alto" },
    ],
    thresholds: [
      {
        id: "min-confidence",
        metric: "confidence",
        operator: ">=",
        value: 0.6,
      },
    ],
  };
  writeFileSync(decisionDefinitionFile, JSON.stringify(decisionDefinition));
  const decisionRegistered = JSON.parse(
    cli(
      "decision-definition",
      "register",
      "--file",
      decisionDefinitionFile,
      "--json",
    ),
  ) as {
    definitionId: string;
    version: number;
    hash: string;
    title: string;
    question: string;
    description: string | null;
    alternatives: Array<{
      id: string;
      label: string;
      description: string | null;
    }>;
    thresholds: Array<{
      id: string;
      metric: string;
      operator: string;
      value: number;
      description: string | null;
    }>;
    usedAt: string | null;
    createdAt: string;
  };
  assert.equal(decisionRegistered.definitionId, "pilot-effort-selection");
  assert.equal(decisionRegistered.version, 1);
  assert.match(decisionRegistered.hash, /^[a-f0-9]{64}$/);
  assert.equal(decisionRegistered.usedAt, null);
  assert.equal(decisionRegistered.alternatives.length, 3);
  assert.deepEqual(decisionRegistered.thresholds, [
    {
      id: "min-confidence",
      metric: "confidence",
      operator: ">=",
      value: 0.6,
      description: null,
    },
  ]);

  const decisionList = await client.get<
    Array<{ definitionId: string; version: number; hash: string }>
  >("/api/decision-definitions");
  assert.equal(decisionList.length, 1);
  assert.equal(decisionList[0]?.hash, decisionRegistered.hash);
  const decisionLatestApi = await client.get<typeof decisionRegistered>(
    "/api/decision-definitions/pilot-effort-selection",
  );
  assert.deepEqual(decisionLatestApi, decisionRegistered);
  const decisionCliShow = cli(
    "decision-definition",
    "show",
    "pilot-effort-selection",
  );
  assert(decisionCliShow.includes("pilot-effort-selection v1"));
  assert(decisionCliShow.includes(decisionRegistered.hash));
  assert(decisionCliShow.includes("Qual esforço é adequado para este ticket?"));
  assert(decisionCliShow.includes("min-confidence confidence >= 0.6"));
  const decisionCliList = cli("decision-definitions");
  assert(decisionCliList.includes("pilot-effort-selection v1"));
  assert(decisionCliList.includes(decisionRegistered.hash.slice(0, 12)));

  const decisionIdempotent = await client.post<typeof decisionRegistered>(
    "/api/decision-definitions",
    decisionDefinition,
  );
  assert.equal(decisionIdempotent.version, 1);
  assert.equal(decisionIdempotent.hash, decisionRegistered.hash);

  const changedDefinition = {
    ...decisionDefinition,
    question: "Qual esforço mínimo atende este ticket?",
  };
  writeFileSync(decisionDefinitionFile, JSON.stringify(changedDefinition));
  const decisionV2 = JSON.parse(
    cli(
      "decision-definition",
      "register",
      "--file",
      decisionDefinitionFile,
      "--json",
    ),
  ) as typeof decisionRegistered;
  assert.equal(decisionV2.version, 2);
  assert.notEqual(decisionV2.hash, decisionRegistered.hash);
  const decisionV1BeforeUse = await client.get<typeof decisionRegistered>(
    "/api/decision-definitions/pilot-effort-selection/versions/1",
  );
  assert.deepEqual(decisionV1BeforeUse, decisionRegistered);
  const decisionVersions = await client.get<Array<{ version: number }>>(
    "/api/decision-definitions?id=pilot-effort-selection",
  );
  assert.deepEqual(
    decisionVersions.map((entry) => entry.version),
    [1, 2],
  );
  const decisionLatestCli = JSON.parse(
    cli(
      "decision-definitions",
      "--id",
      "pilot-effort-selection",
      "--latest",
      "--json",
    ),
  ) as Array<{ version: number; hash: string }>;
  assert.equal(decisionLatestCli.length, 1);
  assert.equal(decisionLatestCli[0]?.version, 2);
  assert.equal(decisionLatestCli[0]?.hash, decisionV2.hash);
  const decisionShowV1 = JSON.parse(
    cli(
      "decision-definition",
      "show",
      "pilot-effort-selection",
      "--version",
      "1",
      "--json",
    ),
  ) as typeof decisionRegistered;
  assert.equal(decisionShowV1.hash, decisionRegistered.hash);

  const runsBeforeDecision = await client.get<RunView[]>("/api/runs");
  const validDecisionOutput = {
    definitionId: "pilot-effort-selection",
    definitionVersion: 1,
    definitionHash: decisionRegistered.hash,
    model: { id: "fixture-decision-model", version: "1.0.0" },
    recommendedAlternative: "medium",
    confidence: 0.82,
    justification: "Ticket de escopo médio no piloto.",
  };
  const decisionValidated = await client.post<{
    ok: boolean;
    recommendation: Record<string, unknown>;
    definition: { usedAt: string | null };
  }>(
    "/api/decision-definitions/pilot-effort-selection/versions/1/validate",
    validDecisionOutput,
  );
  assert.equal(decisionValidated.ok, true);
  assert.equal(decisionValidated.recommendation.advisoryOnly, true);
  assert.equal(decisionValidated.recommendation.authorizesEffect, false);
  assert.equal(decisionValidated.recommendation.alternativeLabel, "Médio");
  assert.equal(
    decisionValidated.recommendation.definitionHash,
    decisionRegistered.hash,
  );
  assert.notEqual(decisionValidated.definition.usedAt, null);
  const runsAfterDecision = await client.get<RunView[]>("/api/runs");
  assert.deepEqual(
    runsAfterDecision.map((run) => [run.id, run.status]),
    runsBeforeDecision.map((run) => [run.id, run.status]),
  );
  const decisionUsed = await client.get<typeof decisionRegistered>(
    "/api/decision-definitions/pilot-effort-selection/versions/1",
  );
  assert.notEqual(decisionUsed.usedAt, null);
  assert.equal(decisionUsed.hash, decisionRegistered.hash);
  const decisionShowUsed = cli(
    "decision-definition",
    "show",
    "pilot-effort-selection",
    "--version",
    "1",
  );
  assert(!decisionShowUsed.includes("usado —"));

  const decisionConflictResponse = await fetch(
    `${url}/api/decision-definitions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...changedDefinition, version: 1 }),
    },
  );
  assert.equal(decisionConflictResponse.status, 409);
  const decisionConflictBody = (await decisionConflictResponse.json()) as {
    reasons?: string[];
    error?: string;
  };
  assert.deepEqual(decisionConflictBody.reasons, ["version-conflict"]);
  assert(decisionConflictBody.error?.includes("immutable"));
  const decisionV1AfterUse = await client.get<typeof decisionRegistered>(
    "/api/decision-definitions/pilot-effort-selection/versions/1",
  );
  assert.equal(decisionV1AfterUse.hash, decisionRegistered.hash);
  assert.equal(decisionV1AfterUse.question, decisionDefinition.question);

  const decisionInvalidResponse = await fetch(
    `${url}/api/decision-definitions/pilot-effort-selection/versions/1/validate`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...validDecisionOutput,
        recommendedAlternative: "premium",
      }),
    },
  );
  assert.equal(decisionInvalidResponse.status, 422);
  const decisionInvalidBody = (await decisionInvalidResponse.json()) as {
    ok: boolean;
    reasons: string[];
  };
  assert.equal(decisionInvalidBody.ok, false);
  assert(decisionInvalidBody.reasons.includes("unknown-alternative"));

  const decisionSecret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
  const decisionSecretOutputResponse = await fetch(
    `${url}/api/decision-definitions/pilot-effort-selection/versions/1/validate`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...validDecisionOutput,
        justification: `token=${decisionSecret}`,
      }),
    },
  );
  assert.equal(decisionSecretOutputResponse.status, 422);
  const decisionSecretOutputText = await decisionSecretOutputResponse.text();
  assert(decisionSecretOutputText.includes("forbidden-content"));
  assert(!decisionSecretOutputText.includes(decisionSecret));
  const decisionSecretDefinitionResponse = await fetch(
    `${url}/api/decision-definitions`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...changedDefinition,
        id: "pilot-secret-definition",
        question: `Qual esforço? token=${decisionSecret}`,
      }),
    },
  );
  assert.equal(decisionSecretDefinitionResponse.status, 400);
  const decisionSecretDefinitionText =
    await decisionSecretDefinitionResponse.text();
  assert(!decisionSecretDefinitionText.includes(decisionSecret));

  const decisionRows = psqlValue(
    `SELECT json_agg(json_build_object('definitionId', definition_id, 'version', version, 'hash', hash, 'used', used_at IS NOT NULL) ORDER BY version) FROM decision_definitions WHERE definition_id = 'pilot-effort-selection'`,
  );
  assert(
    decisionRows.includes('"version" : 1') ||
      decisionRows.includes('"version":1'),
  );
  assert(decisionRows.includes(decisionRegistered.hash));
  assert(decisionRows.includes(decisionV2.hash));
  assert(
    decisionRows.includes('"used" : true') ||
      decisionRows.includes('"used":true'),
  );
  const decisionSecretRows = psqlValue(
    `SELECT count(*) FROM decision_definitions WHERE definition_id = 'pilot-secret-definition'`,
  );
  assert.equal(Number(decisionSecretRows), 0);
  const decisionEvents = psqlValue(
    `SELECT coalesce(json_agg(json_build_object('type', type, 'data', data) ORDER BY id), '[]'::json) FROM events WHERE type IN ('decision-definition.recorded', 'decision-recommendation.validated')`,
  );
  assert(decisionEvents.includes("decision-definition.recorded"));
  assert(decisionEvents.includes("decision-recommendation.validated"));
  assert(
    decisionEvents.includes('"authorizesEffect": false') ||
      decisionEvents.includes('"authorizesEffect":false'),
  );
  assert(!decisionEvents.includes(decisionSecret));
  assert(!decisionEvents.includes("Qual esforço"));
  assert(!decisionEvents.includes(validDecisionOutput.justification));
  assert(!decisionEvents.includes("conversation"));
  assert(!decisionEvents.includes("conversa completa"));

  await runDecisionObservationPilot(decisionRegistered, decisionV2);

  // Historical sanitized evaluation: versioned immutable case sets from real
  // terminal Runs, fixture evaluations over the same set with multiple model
  // and definition versions, comparison metrics and secret-free persistence.
  const evaluationSecret = "pilot-github-token";
  const evaluationSecretRun = await create("PILOT-EVAL-SECRET", "explore", 1, {
    prompt: `Implementar login seguro\n\nDetalhe ${evaluationSecret} proibido`,
  });
  psql(
    `UPDATE runs SET status='failed', finished_at=now(), result='{"reason":"fixture-secret-run"}'::jsonb WHERE id=${sqlLiteral(evaluationSecretRun.id)}`,
  );
  const evaluationRuns = await client.get<RunView[]>("/api/runs");
  const succeededEvaluationRun = evaluationRuns.find(
    (run) => run.status === "succeeded",
  );
  const blockedEvaluationRun = evaluationRuns.find(
    (run) => run.status === "blocked",
  );
  assert(succeededEvaluationRun);
  assert(blockedEvaluationRun);
  const caseSetFile = join(root, "historical-case-set.json");
  const caseSetDefinition = {
    id: "pilot-history",
    title: "Casos históricos do piloto",
    description: "Amostra sanitizada de Runs reais do piloto.",
    runIds: [
      evaluationSecretRun.id,
      succeededEvaluationRun.id,
      blockedEvaluationRun.id,
    ],
  };
  writeFileSync(caseSetFile, JSON.stringify(caseSetDefinition));
  type HistoricalCaseSetResponse = {
    setId: string;
    version: number;
    hash: string;
    title: string;
    description: string | null;
    createdAt: string;
    cases: Array<{
      caseId: string;
      runId: string;
      inputChecksum: string;
      input: {
        ticket: {
          ref: string;
          title: string;
          body: string | null;
          labels: string[];
        };
        run: { id: string; status: string; task: string; modelTier: string };
        project: { id: string; name: string; baseBranch: string };
      };
      outcome: {
        status: string;
        success: boolean;
        effectiveModelTier: string;
        failureCategory: string | null;
        failureCause: string | null;
      };
    }>;
  };
  const caseSetRegistered = JSON.parse(
    cli("historical-case-set", "create", "--file", caseSetFile, "--json"),
  ) as HistoricalCaseSetResponse;
  assert.equal(caseSetRegistered.setId, "pilot-history");
  assert.equal(caseSetRegistered.version, 1);
  assert.match(caseSetRegistered.hash, /^[a-f0-9]{64}$/);
  assert.equal(caseSetRegistered.cases.length, 3);
  const secretHistoricalCase = caseSetRegistered.cases.find(
    (entry) => entry.caseId === evaluationSecretRun.id,
  );
  assert(secretHistoricalCase);
  assert.equal(secretHistoricalCase.outcome.status, "failed");
  assert(secretHistoricalCase.input.ticket.body?.includes("[redacted]"));
  const succeededHistoricalCase = caseSetRegistered.cases.find(
    (entry) => entry.caseId === succeededEvaluationRun.id,
  );
  assert.equal(succeededHistoricalCase?.outcome.status, "succeeded");
  const blockedHistoricalCase = caseSetRegistered.cases.find(
    (entry) => entry.caseId === blockedEvaluationRun.id,
  );
  assert.equal(blockedHistoricalCase?.outcome.status, "blocked");
  assert(!JSON.stringify(caseSetRegistered).includes(evaluationSecret));
  assert(
    !JSON.stringify(caseSetRegistered).includes(
      "Implementar login seguro\n\nDetalhe token=ghp_",
    ),
  );
  assert.equal(
    caseSetRegistered.cases.every(
      (entry) =>
        entry.input.run.id === entry.runId &&
        entry.inputChecksum.length === 64 &&
        Object.keys(entry.input).sort().join(",") ===
          "kind,project,run,ticket,version",
    ),
    true,
  );
  const caseSetLatestApi = await client.get<HistoricalCaseSetResponse>(
    "/api/historical-case-sets/pilot-history",
  );
  assert.deepEqual(caseSetLatestApi, caseSetRegistered);
  const caseSetShowCli = cli(
    "historical-case-set",
    "show",
    "pilot-history",
    "--version",
    "1",
  );
  assert(caseSetShowCli.includes("pilot-history v1"));
  assert(caseSetShowCli.includes(caseSetRegistered.hash));
  assert(caseSetShowCli.includes("Implementar login seguro"));
  const caseSetListCli = cli("historical-case-sets");
  assert(caseSetListCli.includes("pilot-history v1"));
  assert(caseSetListCli.includes(caseSetRegistered.hash.slice(0, 12)));
  const caseSetIdempotent = await client.post<HistoricalCaseSetResponse>(
    "/api/historical-case-sets",
    caseSetDefinition,
  );
  assert.equal(caseSetIdempotent.version, 1);
  assert.equal(caseSetIdempotent.hash, caseSetRegistered.hash);
  const changedCaseSetDefinition = {
    ...caseSetDefinition,
    description: "Subconjunto sanitizado do piloto.",
  };
  writeFileSync(caseSetFile, JSON.stringify(changedCaseSetDefinition));
  const caseSetV2 = JSON.parse(
    cli("historical-case-set", "create", "--file", caseSetFile, "--json"),
  ) as HistoricalCaseSetResponse;
  assert.equal(caseSetV2.version, 2);
  assert.notEqual(caseSetV2.hash, caseSetRegistered.hash);
  const caseSetV1After = await client.get<HistoricalCaseSetResponse>(
    "/api/historical-case-sets/pilot-history/versions/1",
  );
  assert.deepEqual(caseSetV1After, caseSetRegistered);
  assert.deepEqual(
    (
      await client.get<Array<{ version: number }>>(
        "/api/historical-case-sets?id=pilot-history",
      )
    ).map((entry) => entry.version),
    [1, 2],
  );
  const caseSetConflictResponse = await fetch(
    `${url}/api/historical-case-sets`,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...changedCaseSetDefinition, version: 1 }),
    },
  );
  assert.equal(caseSetConflictResponse.status, 409);
  const caseSetConflictBody = (await caseSetConflictResponse.json()) as {
    reasons?: string[];
    error?: string;
  };
  assert.deepEqual(caseSetConflictBody.reasons, ["version-conflict"]);
  assert(caseSetConflictBody.error?.includes("immutable"));
  const caseSetSecretRejected = await fetch(`${url}/api/historical-case-sets`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      id: "pilot-secret-history",
      title: `Casos token=${evaluationSecret}`,
      runIds: [succeededEvaluationRun.id],
    }),
  });
  assert.equal(caseSetSecretRejected.status, 400);
  assert(!(await caseSetSecretRejected.text()).includes(evaluationSecret));

  const evaluationDefinitionFile = join(root, "evaluation-definition.json");
  const evaluationDefinition = {
    id: "pilot-outcome-selection",
    title: "Desfecho esperado (piloto)",
    description: "Definição para avaliação histórica.",
    question: "Qual desfecho é esperado para este Run?",
    alternatives: [
      { id: "succeeded", label: "Sucesso" },
      { id: "failed", label: "Falha" },
      { id: "blocked", label: "Bloqueado" },
    ],
    thresholds: [
      {
        id: "min-confidence",
        metric: "confidence",
        operator: ">=",
        value: 0.6,
      },
    ],
  };
  writeFileSync(evaluationDefinitionFile, JSON.stringify(evaluationDefinition));
  const evaluationDefinitionV1 = JSON.parse(
    cli(
      "decision-definition",
      "register",
      "--file",
      evaluationDefinitionFile,
      "--json",
    ),
  ) as typeof decisionRegistered;
  assert.equal(evaluationDefinitionV1.definitionId, "pilot-outcome-selection");
  assert.equal(evaluationDefinitionV1.version, 1);
  const evaluationDefinitionChanged = {
    ...evaluationDefinition,
    question: "Qual desfecho real é esperado para este Run?",
  };
  writeFileSync(
    evaluationDefinitionFile,
    JSON.stringify(evaluationDefinitionChanged),
  );
  const evaluationDefinitionV2 = JSON.parse(
    cli(
      "decision-definition",
      "register",
      "--file",
      evaluationDefinitionFile,
      "--json",
    ),
  ) as typeof decisionRegistered;
  assert.equal(evaluationDefinitionV2.version, 2);
  assert.notEqual(evaluationDefinitionV2.hash, evaluationDefinitionV1.hash);
  const strictDefinitionFile = join(root, "strict-evaluation-definition.json");
  writeFileSync(
    strictDefinitionFile,
    JSON.stringify({
      ...evaluationDefinition,
      id: "pilot-outcome-strict",
      thresholds: [
        {
          id: "min-confidence",
          metric: "confidence",
          operator: ">=",
          value: 0.99,
        },
      ],
    }),
  );
  const strictDefinition = JSON.parse(
    cli(
      "decision-definition",
      "register",
      "--file",
      strictDefinitionFile,
      "--json",
    ),
  ) as typeof decisionRegistered;

  type DecisionEvaluationResponse = {
    id: string;
    createdAt: string;
    definition: { id: string; version: number; hash: string };
    caseSet: { id: string; version: number; hash: string };
    model: { id: string; version: string };
    advisoryOnly: boolean;
    authorizesEffect: boolean;
    cases: Array<{
      caseId: string;
      runId: string;
      inputChecksum: string;
      outcome: { status: string; effectiveModelTier: string };
      outcomeAlternative: string | null;
      status: string;
      recommendedAlternative: string | null;
      alternativeLabel: string | null;
      confidence: number | null;
      justification: string | null;
      agreed: boolean | null;
      failure: { reason: string; outputReasons?: string[] } | null;
      latencyMs: number;
      costUsd: number | null;
    }>;
    summary: {
      totalCases: number;
      recommendedCases: number;
      failedCases: number;
      failuresByReason: Record<string, number>;
      agreement: {
        comparableCases: number;
        agreedCases: number;
        agreementRate: number | null;
      };
      latency: { totalMs: number; averageMs: number; maxMs: number };
      cost: {
        currency: string;
        measuredCases: number;
        totalUsd: number | null;
        averageUsd: number | null;
      };
    };
  };
  const runsBeforeEvaluation = await client.get<RunView[]>("/api/runs");
  const evaluationModelV1 = JSON.parse(
    cli(
      "decision-evaluation",
      "run",
      "--set",
      "pilot-history",
      "--set-version",
      "1",
      "--definition",
      "pilot-outcome-selection",
      "--definition-version",
      "1",
      "--model",
      "fixture-decision-model@1.0.0",
      "--json",
    ),
  ) as DecisionEvaluationResponse;
  assert.equal(evaluationModelV1.model.id, "fixture-decision-model");
  assert.equal(evaluationModelV1.model.version, "1.0.0");
  assert.deepEqual(evaluationModelV1.definition, {
    id: "pilot-outcome-selection",
    version: 1,
    hash: evaluationDefinitionV1.hash,
  });
  assert.deepEqual(evaluationModelV1.caseSet, {
    id: "pilot-history",
    version: 1,
    hash: caseSetRegistered.hash,
  });
  assert.equal(evaluationModelV1.advisoryOnly, true);
  assert.equal(evaluationModelV1.authorizesEffect, false);
  assert.equal(evaluationModelV1.cases.length, 3);
  for (const entry of evaluationModelV1.cases) {
    assert(
      ["succeeded", "failed", "blocked"].includes(
        entry.recommendedAlternative ?? "",
      ),
    );
    assert.equal(entry.outcomeAlternative, entry.outcome.status);
    assert.equal(
      entry.agreed,
      entry.recommendedAlternative === entry.outcomeAlternative,
    );
    assert.equal(entry.status, "recommended");
    assert(entry.latencyMs >= 0);
    assert.equal(entry.costUsd, 0.0025);
    assert.equal(
      entry.justification,
      "Seleção determinística do adapter fixture.",
    );
  }
  assert.equal(evaluationModelV1.summary.totalCases, 3);
  assert.equal(evaluationModelV1.summary.recommendedCases, 3);
  assert.equal(evaluationModelV1.summary.failedCases, 0);
  assert.deepEqual(evaluationModelV1.summary.failuresByReason, {});
  assert.equal(evaluationModelV1.summary.agreement.comparableCases, 3);
  assert.equal(
    evaluationModelV1.summary.agreement.agreedCases,
    evaluationModelV1.cases.filter((entry) => entry.agreed === true).length,
  );
  assert.equal(
    evaluationModelV1.summary.agreement.agreementRate,
    evaluationModelV1.summary.agreement.agreedCases / 3,
  );
  assert(evaluationModelV1.summary.latency.totalMs >= 0);
  assert(
    evaluationModelV1.summary.latency.maxMs <=
      evaluationModelV1.summary.latency.totalMs,
  );
  assert.deepEqual(evaluationModelV1.summary.cost, {
    currency: "USD",
    measuredCases: 3,
    totalUsd: 0.0075,
    averageUsd: 0.0025,
  });
  assert(!JSON.stringify(evaluationModelV1).includes(evaluationSecret));
  assert(!JSON.stringify(evaluationModelV1).includes("Detalhe token"));

  const evaluationReproduced = await client.post<DecisionEvaluationResponse>(
    "/api/decision-evaluations",
    {
      caseSetId: "pilot-history",
      caseSetVersion: 1,
      definitionId: "pilot-outcome-selection",
      definitionVersion: 1,
      model: { id: "fixture-decision-model", version: "1.0.0" },
    },
  );
  assert.notEqual(evaluationReproduced.id, evaluationModelV1.id);
  assert.deepEqual(
    evaluationReproduced.cases.map((entry) => ({
      caseId: entry.caseId,
      inputChecksum: entry.inputChecksum,
      recommendedAlternative: entry.recommendedAlternative,
      agreed: entry.agreed,
      outcome: entry.outcome,
    })),
    evaluationModelV1.cases.map((entry) => ({
      caseId: entry.caseId,
      inputChecksum: entry.inputChecksum,
      recommendedAlternative: entry.recommendedAlternative,
      agreed: entry.agreed,
      outcome: entry.outcome,
    })),
  );
  assert.deepEqual(
    evaluationReproduced.definition,
    evaluationModelV1.definition,
  );
  assert.deepEqual(evaluationReproduced.caseSet, evaluationModelV1.caseSet);

  const evaluationModelV2 = await client.post<DecisionEvaluationResponse>(
    "/api/decision-evaluations",
    {
      caseSetId: "pilot-history",
      caseSetVersion: 1,
      definitionId: "pilot-outcome-selection",
      definitionVersion: 1,
      model: { id: "fixture-decision-model", version: "2.0.0" },
    },
  );
  assert.equal(evaluationModelV2.model.version, "2.0.0");
  assert.deepEqual(evaluationModelV2.caseSet, evaluationModelV1.caseSet);
  assert.equal(evaluationModelV2.cases.length, 3);

  const evaluationDefinitionV2Run =
    await client.post<DecisionEvaluationResponse>("/api/decision-evaluations", {
      caseSetId: "pilot-history",
      caseSetVersion: 1,
      definitionId: "pilot-outcome-selection",
      definitionVersion: 2,
      model: { id: "fixture-decision-model", version: "1.0.0" },
    });
  assert.equal(evaluationDefinitionV2Run.definition.version, 2);
  assert.equal(
    evaluationDefinitionV2Run.definition.hash,
    evaluationDefinitionV2.hash,
  );
  assert.deepEqual(
    evaluationDefinitionV2Run.caseSet,
    evaluationModelV1.caseSet,
  );

  const evaluationStrict = await client.post<DecisionEvaluationResponse>(
    "/api/decision-evaluations",
    {
      caseSetId: "pilot-history",
      caseSetVersion: 1,
      definitionId: "pilot-outcome-strict",
      definitionVersion: 1,
      model: { id: "fixture-decision-model", version: "1.0.0" },
    },
  );
  assert.equal(evaluationStrict.definition.hash, strictDefinition.hash);
  assert.equal(evaluationStrict.summary.totalCases, 3);
  assert.equal(evaluationStrict.summary.recommendedCases, 0);
  assert.equal(evaluationStrict.summary.failedCases, 3);
  assert.deepEqual(evaluationStrict.summary.failuresByReason, {
    "invalid-response": 3,
  });
  assert.deepEqual(evaluationStrict.summary.agreement, {
    comparableCases: 0,
    agreedCases: 0,
    agreementRate: null,
  });
  assert.equal(evaluationStrict.summary.cost.measuredCases, 3);
  assert.deepEqual(evaluationStrict.summary.cost, {
    currency: "USD",
    measuredCases: 3,
    totalUsd: 0.0075,
    averageUsd: 0.0025,
  });
  assert(
    evaluationStrict.cases.every(
      (entry) =>
        entry.status === "failed" &&
        entry.recommendedAlternative === null &&
        entry.agreed === null &&
        entry.failure?.reason === "invalid-response",
    ),
  );

  const evaluationListCli = JSON.parse(
    cli(
      "decision-evaluations",
      "--set",
      "pilot-history",
      "--set-version",
      "1",
      "--json",
    ),
  ) as DecisionEvaluationResponse[];
  assert.equal(evaluationListCli.length, 5);
  const evaluationShowCli = JSON.parse(
    cli("decision-evaluation", "show", evaluationModelV1.id, "--json"),
  ) as DecisionEvaluationResponse;
  assert.deepEqual(evaluationShowCli, evaluationModelV1);
  const evaluationCompareCli = JSON.parse(
    cli(
      "decision-evaluation",
      "compare",
      "--set",
      "pilot-history",
      "--set-version",
      "1",
      "--json",
    ),
  ) as {
    caseSet: { id: string; version: number | null };
    evaluations: Array<{
      evaluationId: string;
      model: { id: string; version: string };
      definition: { id: string; version: number };
      totalCases: number;
      agreement: {
        comparableCases: number;
        agreedCases: number;
        agreementRate: number | null;
      };
      cost: { totalUsd: number | null; averageUsd: number | null };
      latency: { totalMs: number; averageMs: number; maxMs: number };
      failures: { total: number; byReason: Record<string, number> };
      advisoryOnly: boolean;
      authorizesEffect: boolean;
    }>;
  };
  assert.deepEqual(evaluationCompareCli.caseSet, {
    id: "pilot-history",
    version: 1,
  });
  assert.equal(evaluationCompareCli.evaluations.length, 5);
  assert(
    evaluationCompareCli.evaluations.some(
      (row) => row.model.version === "1.0.0" && row.definition.version === 1,
    ),
  );
  assert(
    evaluationCompareCli.evaluations.some(
      (row) => row.model.version === "2.0.0" && row.definition.version === 1,
    ),
  );
  assert(
    evaluationCompareCli.evaluations.some(
      (row) =>
        row.definition.id === "pilot-outcome-selection" &&
        row.definition.version === 2,
    ),
  );
  assert(
    evaluationCompareCli.evaluations.some(
      (row) =>
        row.failures.total === 3 &&
        row.failures.byReason["invalid-response"] === 3,
    ),
  );
  assert(
    evaluationCompareCli.evaluations.every(
      (row) =>
        row.advisoryOnly === true &&
        row.authorizesEffect === false &&
        row.agreement !== undefined &&
        row.cost !== undefined &&
        row.latency !== undefined &&
        row.failures !== undefined,
    ),
  );
  const evaluationCompareText = cli(
    "decision-evaluation",
    "compare",
    "--set",
    "pilot-history",
    "--set-version",
    "1",
  );
  assert(
    evaluationCompareText.includes("Comparação — conjunto pilot-history v1"),
  );
  assert(evaluationCompareText.includes("fixture-decision-model@1.0.0"));
  const evaluationShowText = cli(
    "decision-evaluation",
    "show",
    evaluationModelV1.id,
  );
  assert(
    evaluationShowText.includes("advisoryOnly: sim · authorizesEffect: não"),
  );
  assert(evaluationShowText.includes("modelo: fixture-decision-model@1.0.0"));
  const evaluationListText = cli(
    "decision-evaluations",
    "--set",
    "pilot-history",
  );
  assert(evaluationListText.includes(evaluationModelV1.id));
  const evaluationApiList = await client.get<DecisionEvaluationResponse[]>(
    "/api/decision-evaluations?caseSetId=pilot-history&caseSetVersion=1",
  );
  assert.equal(evaluationApiList.length, 5);
  const evaluationApiShow = await client.get<DecisionEvaluationResponse>(
    `/api/decision-evaluations/${evaluationModelV2.id}`,
  );
  assert.deepEqual(evaluationApiShow, evaluationModelV2);
  const evaluationApiCompare = await client.get<{
    caseSet: { id: string; version: number | null };
    evaluations: Array<{ evaluationId: string }>;
  }>(
    "/api/decision-evaluations/compare?caseSetId=pilot-history&caseSetVersion=1",
  );
  assert.equal(evaluationApiCompare.evaluations.length, 5);
  const runsAfterEvaluation = await client.get<RunView[]>("/api/runs");
  assert.deepEqual(
    runsAfterEvaluation.map((run) => [run.id, run.status]),
    runsBeforeEvaluation.map((run) => [run.id, run.status]),
  );

  const caseSetRows = psqlValue(
    `SELECT json_agg(json_build_object('version', version, 'hash', hash, 'cases', cases::text) ORDER BY version) FROM historical_case_sets WHERE set_id = 'pilot-history'`,
  );
  assert(caseSetRows.includes(caseSetRegistered.hash));
  assert(caseSetRows.includes(caseSetV2.hash));
  assert(caseSetRows.includes("[redacted]"));
  assert(!caseSetRows.includes(evaluationSecret));
  assert(!caseSetRows.includes("conversa completa"));
  const secretCaseSetRows = psqlValue(
    `SELECT count(*) FROM historical_case_sets WHERE set_id = 'pilot-secret-history'`,
  );
  assert.equal(Number(secretCaseSetRows), 0);
  const evaluationRows = psqlValue(
    `SELECT json_agg(json_build_object('model', model_id || '@' || model_version, 'definitionVersion', definition_version, 'cases', cases::text, 'summary', summary) ORDER BY created_at, id) FROM decision_evaluations WHERE case_set_id = 'pilot-history' AND case_set_version = 1`,
  );
  assert(evaluationRows.includes("fixture-decision-model@1.0.0"));
  assert(evaluationRows.includes("fixture-decision-model@2.0.0"));
  assert(
    evaluationRows.includes('"invalid-response"') ||
      evaluationRows.includes('"invalid-response":3') ||
      evaluationRows.includes('"invalid-response": 3'),
  );
  assert(!evaluationRows.includes(evaluationSecret));
  assert(!evaluationRows.includes("Detalhe token"));
  const evaluationEvents = psqlValue(
    `SELECT coalesce(json_agg(json_build_object('type', type, 'data', data) ORDER BY id), '[]'::json) FROM events WHERE type IN ('historical-case-set.recorded', 'decision-evaluation.recorded')`,
  );
  assert(evaluationEvents.includes("historical-case-set.recorded"));
  assert(evaluationEvents.includes("decision-evaluation.recorded"));
  assert(
    evaluationEvents.includes('"authorizesEffect": false') ||
      evaluationEvents.includes('"authorizesEffect":false'),
  );
  assert(!evaluationEvents.includes(evaluationSecret));
  assert(!evaluationEvents.includes("Implementar login seguro"));
  assert(!evaluationEvents.includes("Detalhe token"));
  assert(!evaluationEvents.includes("Recomendação"));
  assert(!evaluationEvents.includes("Seleção determinística"));

  await runDecisionActivationPilot({
    root,
    url,
    lockPort: pilotLockPort + 38,
    opencodeLog,
    models,
    decisionRegistered,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    status,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });
}
