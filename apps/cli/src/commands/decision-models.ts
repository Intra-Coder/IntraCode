import { readFileSync } from "node:fs";
import type {
  DecisionObservationMetrics,
  DecisionObservationRecord,
} from "@software-factory/core";
import { request } from "../client";
import {
  type CommandCall,
  optionalNumberFlag,
  parseModelReferenceFlag,
  stringFlag,
} from "../flags";
import {
  type DecisionActivationConfigView,
  type DecisionDefinitionView,
  type DecisionEvaluationComparisonView,
  type DecisionEvaluationView,
  type DecisionObservationConfigView,
  formatDecisionActivationConfig,
  formatDecisionDefinitionLines,
  formatDecisionDefinitionSummary,
  formatDecisionEvaluationComparison,
  formatDecisionEvaluationLines,
  formatDecisionEvaluationSummary,
  formatDecisionObservationConfig,
  formatDecisionObservationMetrics,
  formatDecisionObservationSummary,
  formatHistoricalCaseSetLines,
  formatHistoricalCaseSetSummary,
  type HistoricalCaseSetView,
} from "../format-status";

export async function handleDecisionModelCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  const optionalPositiveIntegerFlag = (key: string): number | undefined => {
    const value = optionalNumberFlag(flags, key);
    if (value === undefined) return undefined;
    if (!Number.isSafeInteger(value) || value < 1) {
      throw new Error(`--${key} must be a positive integer`);
    }
    return value;
  };

  const isCaseSetCommand =
    command === "historical-case-set" || command === "case-set";

  const isDecisionObservationCommand = command === "decision-observation";

  const isDecisionActivationCommand = command === "decision-activation";

  const isDecisionModelCommand =
    command === "decision-definition" || command === "decision-model";

  if (
    command === "decision-definitions" ||
    (isDecisionModelCommand && (action === "list" || action === undefined))
  ) {
    const params = new URLSearchParams();
    const definitionId =
      stringFlag(flags, "id") ?? stringFlag(flags, "definition-id");
    if (definitionId) params.set("id", definitionId);
    if (flags.has("latest")) params.set("latest", "true");
    const query = params.toString();
    const definitions = await request<DecisionDefinitionView[]>(
      "GET",
      `/api/decision-definitions${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(definitions, null, 2));
    } else if (!definitions.length) {
      console.log("Nenhuma definição de Modelo de decisão ainda.");
    } else {
      for (const definition of definitions)
        console.log(formatDecisionDefinitionSummary(definition));
    }
    return 0;
  }

  if (isDecisionModelCommand && action === "register") {
    const file = stringFlag(flags, "file");
    if (!file) {
      throw new Error("decision-definition register requires --file PATH");
    }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("decision definition file must contain a JSON object");
    }
    const payload = { ...(parsed as Record<string, unknown>) };
    const versionFlag = optionalNumberFlag(flags, "version");
    if (versionFlag !== undefined) payload.version = versionFlag;
    const definition = await request<DecisionDefinitionView>(
      "POST",
      "/api/decision-definitions",
      payload,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(definition, null, 2));
    } else {
      console.log(formatDecisionDefinitionLines(definition).join("\n"));
    }
    return 0;
  }

  if (isDecisionModelCommand && action === "show") {
    const definitionId = explicitId ?? stringFlag(flags, "id");
    if (!definitionId) throw new Error("decision-definition show requires ID");
    const version = optionalNumberFlag(flags, "version");
    if (
      version !== undefined &&
      (!Number.isSafeInteger(version) || version < 1)
    ) {
      throw new Error("--version must be a positive integer");
    }
    const pathname =
      version !== undefined
        ? `/api/decision-definitions/${encodeURIComponent(definitionId)}/versions/${version}`
        : `/api/decision-definitions/${encodeURIComponent(definitionId)}`;
    const definition = await request<DecisionDefinitionView>("GET", pathname);
    if (flags.has("json")) {
      console.log(JSON.stringify(definition, null, 2));
    } else {
      console.log(formatDecisionDefinitionLines(definition).join("\n"));
    }
    return 0;
  }

  if (isDecisionActivationCommand) {
    if (action === "activate" || action === "configure") {
      const project =
        stringFlag(flags, "project") ?? stringFlag(flags, "project-id");
      const definitionId =
        stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
      const version = optionalNumberFlag(flags, "version");
      const evaluationId =
        stringFlag(flags, "evaluation") ?? stringFlag(flags, "evaluation-id");
      const decidedBy =
        stringFlag(flags, "decided-by") ?? stringFlag(flags, "decidedby");
      const reason = stringFlag(flags, "reason");
      const modelSpecFlag = stringFlag(flags, "model");
      if (!project)
        throw new Error("decision-activation activate requires --project ID");
      if (!definitionId)
        throw new Error(
          "decision-activation activate requires --definition ID",
        );
      if (version === undefined)
        throw new Error("decision-activation activate requires --version N");
      if (!evaluationId)
        throw new Error(
          "decision-activation activate requires --evaluation ID",
        );
      if (!decidedBy)
        throw new Error(
          "decision-activation activate requires --decided-by ACTOR",
        );
      let model: { id: string; version: string } | undefined;
      if (modelSpecFlag) {
        model = parseModelReferenceFlag(modelSpecFlag);
      }
      const view = await request<DecisionActivationConfigView>(
        "POST",
        `/api/projects/${encodeURIComponent(project)}/decision-activation`,
        {
          definitionId,
          definitionVersion: version,
          evaluationId,
          decidedBy,
          ...(reason !== undefined ? { reason } : {}),
          ...(model ? { model } : {}),
        },
      );
      if (flags.has("json")) {
        console.log(JSON.stringify(view, null, 2));
      } else {
        console.log(formatDecisionActivationConfig(view));
      }
      return 0;
    }
    if (action === "show") {
      const project =
        explicitId ??
        stringFlag(flags, "project") ??
        stringFlag(flags, "project-id") ??
        stringFlag(flags, "id");
      if (!project)
        throw new Error("decision-activation show requires --project ID");
      const view = await request<DecisionActivationConfigView>(
        "GET",
        `/api/projects/${encodeURIComponent(project)}/decision-activation`,
      );
      if (flags.has("json")) {
        console.log(JSON.stringify(view, null, 2));
      } else {
        console.log(formatDecisionActivationConfig(view));
      }
      return 0;
    }
    if (action === "disable" || action === "remove") {
      const project =
        explicitId ??
        stringFlag(flags, "project") ??
        stringFlag(flags, "project-id") ??
        stringFlag(flags, "id");
      if (!project)
        throw new Error("decision-activation disable requires --project ID");
      const view = await request<DecisionActivationConfigView>(
        "DELETE",
        `/api/projects/${encodeURIComponent(project)}/decision-activation`,
      );
      if (flags.has("json")) {
        console.log(JSON.stringify(view, null, 2));
      } else {
        console.log(formatDecisionActivationConfig(view));
      }
      return 0;
    }
  }

  if (isDecisionObservationCommand && action === "metrics") {
    const params = new URLSearchParams();
    const project = stringFlag(flags, "project");
    const definitionId =
      stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
    const modelId = stringFlag(flags, "model") ?? stringFlag(flags, "model-id");
    if (project) params.set("projectId", project);
    if (definitionId) params.set("definitionId", definitionId);
    if (modelId) params.set("modelId", modelId);
    const query = params.toString();
    const metrics = await request<DecisionObservationMetrics>(
      "GET",
      `/api/decision-observations/metrics${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(metrics, null, 2));
    } else {
      console.log(formatDecisionObservationMetrics(metrics).join("\n"));
    }
    return 0;
  }

  if (isDecisionObservationCommand && action === "configure") {
    const project =
      stringFlag(flags, "project") ?? stringFlag(flags, "project-id");
    const definitionId =
      stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
    const version = optionalNumberFlag(flags, "version");
    if (!project)
      throw new Error("decision-observation configure requires --project ID");
    if (!definitionId)
      throw new Error(
        "decision-observation configure requires --definition ID",
      );
    if (version === undefined)
      throw new Error("decision-observation configure requires --version N");
    const view = await request<DecisionObservationConfigView>(
      "POST",
      `/api/projects/${encodeURIComponent(project)}/decision-observation`,
      { definitionId, definitionVersion: version },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      console.log(formatDecisionObservationConfig(view));
    }
    return 0;
  }

  if (isDecisionObservationCommand && action === "show") {
    const project =
      explicitId ??
      stringFlag(flags, "project") ??
      stringFlag(flags, "project-id") ??
      stringFlag(flags, "id");
    if (!project) throw new Error("decision-observation show requires --project ID");
    const view = await request<DecisionObservationConfigView>(
      "GET",
      `/api/projects/${encodeURIComponent(project)}/decision-observation`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      console.log(formatDecisionObservationConfig(view));
    }
    return 0;
  }

  if (
    isDecisionObservationCommand &&
    (action === "disable" || action === "remove")
  ) {
    const project =
      explicitId ??
      stringFlag(flags, "project") ??
      stringFlag(flags, "project-id") ??
      stringFlag(flags, "id");
    if (!project)
      throw new Error("decision-observation disable requires --project ID");
    const view = await request<DecisionObservationConfigView>(
      "DELETE",
      `/api/projects/${encodeURIComponent(project)}/decision-observation`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(view, null, 2));
    } else {
      console.log(formatDecisionObservationConfig(view));
    }
    return 0;
  }

  if (
    command === "decision-observations" ||
    (isDecisionObservationCommand &&
      (action === "list" || action === undefined))
  ) {
    const params = new URLSearchParams();
    const project = stringFlag(flags, "project");
    const runId = stringFlag(flags, "run");
    const definitionId =
      stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
    const modelId = stringFlag(flags, "model") ?? stringFlag(flags, "model-id");
    const status = stringFlag(flags, "status");
    const limit = optionalNumberFlag(flags, "limit");
    if (project) params.set("projectId", project);
    if (runId) params.set("runId", runId);
    if (definitionId) params.set("definitionId", definitionId);
    if (modelId) params.set("modelId", modelId);
    if (status) params.set("status", status);
    if (limit !== undefined) params.set("limit", String(limit));
    const query = params.toString();
    const observations = await request<DecisionObservationRecord[]>(
      "GET",
      `/api/decision-observations${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(observations, null, 2));
    } else if (!observations.length) {
      console.log("Nenhuma observação de Modelo de decisão ainda.");
    } else {
      for (const observation of observations)
        console.log(formatDecisionObservationSummary(observation));
    }
    return 0;
  }

  if (
    command === "historical-case-sets" ||
    command === "case-sets" ||
    (isCaseSetCommand && (action === "list" || action === undefined))
  ) {
    const params = new URLSearchParams();
    const setId = stringFlag(flags, "id") ?? stringFlag(flags, "set-id");
    if (setId) params.set("id", setId);
    if (flags.has("latest")) params.set("latest", "true");
    const query = params.toString();
    const caseSets = await request<HistoricalCaseSetView[]>(
      "GET",
      `/api/historical-case-sets${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(caseSets, null, 2));
    } else if (!caseSets.length) {
      console.log("Nenhum conjunto de casos históricos ainda.");
    } else {
      for (const caseSet of caseSets)
        console.log(formatHistoricalCaseSetSummary(caseSet));
    }
    return 0;
  }

  if (isCaseSetCommand && action === "create") {
    const file = stringFlag(flags, "file");
    if (!file) {
      throw new Error("historical-case-set create requires --file PATH");
    }
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("historical case set file must contain a JSON object");
    }
    const payload = { ...(parsed as Record<string, unknown>) };
    const versionFlag = optionalNumberFlag(flags, "version");
    if (versionFlag !== undefined) {
      if (!Number.isSafeInteger(versionFlag) || versionFlag < 1) {
        throw new Error("--version must be a positive integer");
      }
      payload.version = versionFlag;
    }
    const caseSet = await request<HistoricalCaseSetView>(
      "POST",
      "/api/historical-case-sets",
      payload,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(caseSet, null, 2));
    } else {
      console.log(formatHistoricalCaseSetLines(caseSet).join("\n"));
    }
    return 0;
  }

  if (isCaseSetCommand && action === "show") {
    const setId = explicitId ?? stringFlag(flags, "id") ?? stringFlag(flags, "set-id");
    if (!setId) throw new Error("historical-case-set show requires ID");
    const version = optionalNumberFlag(flags, "version");
    if (
      version !== undefined &&
      (!Number.isSafeInteger(version) || version < 1)
    ) {
      throw new Error("--version must be a positive integer");
    }
    const pathname =
      version !== undefined
        ? `/api/historical-case-sets/${encodeURIComponent(setId)}/versions/${version}`
        : `/api/historical-case-sets/${encodeURIComponent(setId)}`;
    const caseSet = await request<HistoricalCaseSetView>("GET", pathname);
    if (flags.has("json")) {
      console.log(JSON.stringify(caseSet, null, 2));
    } else {
      console.log(formatHistoricalCaseSetLines(caseSet).join("\n"));
    }
    return 0;
  }

  if (
    command === "decision-evaluations" ||
    (command === "decision-evaluation" &&
      (action === "list" || action === undefined))
  ) {
    const params = new URLSearchParams();
    const setId =
      stringFlag(flags, "set") ??
      stringFlag(flags, "case-set-id") ??
      stringFlag(flags, "set-id");
    if (setId) params.set("caseSetId", setId);
    const setVersion = optionalPositiveIntegerFlag("set-version");
    if (setVersion !== undefined) params.set("caseSetVersion", String(setVersion));
    const definitionId =
      stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
    if (definitionId) params.set("definitionId", definitionId);
    const definitionVersion = optionalPositiveIntegerFlag("definition-version");
    if (definitionVersion !== undefined)
      params.set("definitionVersion", String(definitionVersion));
    const modelId = stringFlag(flags, "model-id");
    if (modelId) params.set("modelId", modelId);
    const modelVersion = stringFlag(flags, "model-version");
    if (modelVersion) params.set("modelVersion", modelVersion);
    const query = params.toString();
    const evaluations = await request<DecisionEvaluationView[]>(
      "GET",
      `/api/decision-evaluations${query ? `?${query}` : ""}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(evaluations, null, 2));
    } else if (!evaluations.length) {
      console.log("Nenhuma avaliação registrada ainda.");
    } else {
      for (const evaluation of evaluations)
        console.log(formatDecisionEvaluationSummary(evaluation));
    }
    return 0;
  }

  if (command === "decision-evaluation" && action === "run") {
    const setId =
      stringFlag(flags, "set") ??
      stringFlag(flags, "case-set-id") ??
      stringFlag(flags, "set-id");
    const definitionId =
      stringFlag(flags, "definition") ?? stringFlag(flags, "definition-id");
    if (!setId) throw new Error("decision-evaluation run requires --set ID");
    if (!definitionId) {
      throw new Error("decision-evaluation run requires --definition ID");
    }
    const body: Record<string, unknown> = {
      caseSetId: setId,
      definitionId,
    };
    const setVersion = optionalPositiveIntegerFlag("set-version");
    if (setVersion !== undefined) body.caseSetVersion = setVersion;
    const definitionVersion = optionalPositiveIntegerFlag("definition-version");
    if (definitionVersion !== undefined)
      body.definitionVersion = definitionVersion;
    const rawModel = stringFlag(flags, "model");
    if (rawModel !== undefined) {
      body.model = parseModelReferenceFlag(rawModel);
    }
    const evaluation = await request<DecisionEvaluationView>(
      "POST",
      "/api/decision-evaluations",
      body,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(evaluation, null, 2));
    } else {
      console.log(formatDecisionEvaluationLines(evaluation).join("\n"));
    }
    return 0;
  }

  if (command === "decision-evaluation" && action === "show") {
    const evaluationId =
      explicitId ?? stringFlag(flags, "id") ?? stringFlag(flags, "evaluation-id");
    if (!evaluationId) {
      throw new Error("decision-evaluation show requires EVALUATION_ID");
    }
    const evaluation = await request<DecisionEvaluationView>(
      "GET",
      `/api/decision-evaluations/${encodeURIComponent(evaluationId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(evaluation, null, 2));
    } else {
      console.log(formatDecisionEvaluationLines(evaluation).join("\n"));
    }
    return 0;
  }

  if (command === "decision-evaluation" && action === "compare") {
    const setId =
      stringFlag(flags, "set") ??
      stringFlag(flags, "case-set-id") ??
      stringFlag(flags, "set-id");
    if (!setId) {
      throw new Error("decision-evaluation compare requires --set ID");
    }
    const params = new URLSearchParams({ caseSetId: setId });
    const setVersion = optionalPositiveIntegerFlag("set-version");
    if (setVersion !== undefined) params.set("caseSetVersion", String(setVersion));
    const comparison = await request<DecisionEvaluationComparisonView>(
      "GET",
      `/api/decision-evaluations/compare?${params.toString()}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(comparison, null, 2));
    } else {
      console.log(formatDecisionEvaluationComparison(comparison).join("\n"));
    }
    return 0;
  }

  return null;
}
