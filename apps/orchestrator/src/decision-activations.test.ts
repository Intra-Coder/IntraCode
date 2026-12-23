import { describe, expect, test } from "bun:test";
import {
  DecisionModelAdapterError,
  buildDecisionModelDefinition,
  buildRunContext,
  classifyTicket,
  createFixtureDecisionModelAdapter,
  deriveRunContextCleanup,
  deriveRunContextDelivery,
  planDecisionDefinitionVersion,
  runContextChecksum,
  type ClassificationRecommendation,
  type DecisionActivationConfig,
  type DecisionModelAdapter,
  type DecisionObservationConfig,
  type DecisionObservationRecord,
  type RunContextInput,
} from "@software-factory/core";
import {
  StoreError,
  type DecisionDefinitionRecord,
  type DecisionEvaluationRecord,
  type FactoryStore,
  type ProjectRecord,
  type RunContextArtifactRecord,
  type RunContextLifecycle,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const definitionPayload = {
  id: "effort-selection",
  title: "Escolha de esforço",
  description: "Define o esforço recomendado para um Run.",
  question: "Qual esforço é adequado para este ticket?",
  alternatives: [
    { id: "low", label: "Baixo", description: "Tarefa simples." },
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

const changedDefinitionPayload = {
  ...definitionPayload,
  question: "Qual esforço mínimo atende este ticket?",
};

function toModel(record: DecisionDefinitionRecord) {
  return {
    id: record.definitionId,
    version: record.version,
    hash: record.hash,
    title: record.title,
    description: record.description,
    question: record.question,
    alternatives: record.alternatives,
    thresholds: record.thresholds,
  };
}

type EvaluationSeed = {
  id: string;
  definition: { id: string; version: number; hash: string };
  caseSet: { id: string; version: number; hash: string };
  model: { id: string; version: string };
};

class MemoryDecisionActivationStore {
  definitions: DecisionDefinitionRecord[] = [];
  evaluations: DecisionEvaluationRecord[] = [];
  projects = new Map<string, ProjectRecord>();
  runs = new Map<string, RunRecord>();
  observations = new Map<string, DecisionObservationRecord>();
  contextArtifacts = new Map<
    string,
    { record: RunContextArtifactRecord; facts: RunContextInput }
  >();
  triggers = new Map<string, { id: string; runId: string | null; identity: string }>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey?: string;
  }> = [];
  private keys = new Set<string>();
  private counter = 0;

  seedProject(project: Partial<ProjectRecord> & { id: string }): ProjectRecord {
    const record: ProjectRecord = {
      id: project.id,
      name: project.name ?? project.id,
      repoPath: project.repoPath ?? "/tmp/repo",
      gitRemote: project.gitRemote ?? "local",
      baseBranch: project.baseBranch ?? "dev",
      policy: project.policy ?? {
        autonomy: 0,
        allowedModels: [
          "opencode-go/deepseek-v4.1-flash-fast#low",
          "opencode-go/deepseek-v4.1-flash#low",
          "opencode-go/deepseek-v4.1-flash#high",
        ],
      },
      github: project.github ?? {},
      decisionObservation: project.decisionObservation ?? null,
      decisionActivation: project.decisionActivation ?? null,
      createdAt: "2026-12-18T00:00:00.000Z",
    };
    this.projects.set(record.id, record);
    return record;
  }

  seedEvaluation(seed: EvaluationSeed): DecisionEvaluationRecord {
    const record: DecisionEvaluationRecord = {
      id: seed.id,
      definition: seed.definition,
      caseSet: seed.caseSet,
      model: seed.model,
      cases: [],
      summary: {
        totalCases: 1,
        recommendedCases: 1,
        failedCases: 0,
        failuresByReason: {},
        agreement: {
          comparableCases: 1,
          agreedCases: 1,
          agreementRate: 1,
        },
        latency: { totalMs: 10, averageMs: 10, maxMs: 10 },
        cost: {
          currency: "USD",
          measuredCases: 1,
          totalUsd: 0.01,
          averageUsd: 0.01,
        },
      },
      advisoryOnly: true,
      authorizesEffect: false,
      createdAt: "2026-12-18T10:00:00.000Z",
    };
    this.evaluations.push(record);
    return structuredClone(record);
  }

  async upsertProject(project: {
    id: string;
    name: string;
    repoPath: string;
    gitRemote: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
    github?: Record<string, unknown>;
  }): Promise<ProjectRecord> {
    return structuredClone(
      this.seedProject({
        ...project,
        policy: project.policy ?? {},
        github: project.github ?? {},
      }),
    );
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    const project = this.projects.get(id);
    return project ? structuredClone(project) : null;
  }

  async listOpenIssueBlockers(): Promise<number[]> {
    return [];
  }

  async syncIssueWork() {
    return { refused: [] };
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()].map((project) =>
      structuredClone(project),
    );
  }

  async setProjectDecisionObservation(
    projectId: string,
    config: DecisionObservationConfig,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionObservation = { ...config };
    return structuredClone(project);
  }

  async clearProjectDecisionObservation(
    projectId: string,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionObservation = null;
    return structuredClone(project);
  }

  async setProjectDecisionActivation(
    projectId: string,
    config: DecisionActivationConfig,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionActivation = structuredClone(config);
    return structuredClone(project);
  }

  async clearProjectDecisionActivation(
    projectId: string,
  ): Promise<ProjectRecord | null> {
    const project = this.projects.get(projectId);
    if (!project) return null;
    project.decisionActivation = null;
    return structuredClone(project);
  }

  async createDecisionDefinition(input: {
    content: Parameters<typeof planDecisionDefinitionVersion>[0]["content"];
    requestedVersion?: number | null;
  }): Promise<{ definition: DecisionDefinitionRecord; created: boolean }> {
    const existing = this.definitions
      .filter((entry) => entry.definitionId === input.content.id)
      .map(toModel);
    const plan = planDecisionDefinitionVersion({
      content: input.content,
      existing,
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "decision-definition-invalid"
          : "decision-definition-conflict",
        plan.error,
      );
    }
    const existingRecord = this.definitions.find(
      (entry) =>
        entry.definitionId === plan.definition.id &&
        entry.version === plan.definition.version,
    );
    if (plan.action === "existing" && existingRecord) {
      return { definition: structuredClone(existingRecord), created: false };
    }
    this.counter += 1;
    const record: DecisionDefinitionRecord = {
      definitionId: plan.definition.id,
      version: plan.definition.version,
      hash: plan.definition.hash,
      title: plan.definition.title,
      description: plan.definition.description,
      question: plan.definition.question,
      alternatives: plan.definition.alternatives,
      thresholds: plan.definition.thresholds,
      usedAt: null,
      createdAt: `2026-12-18T00:00:0${this.counter}.000Z`,
    };
    this.definitions.push(record);
    return { definition: structuredClone(record), created: true };
  }

  async getDecisionDefinition(
    definitionId: string,
    version?: number,
  ): Promise<DecisionDefinitionRecord | null> {
    const matches = this.definitions
      .filter(
        (entry) =>
          entry.definitionId === definitionId &&
          (version === undefined || entry.version === version),
      )
      .sort((left, right) => right.version - left.version);
    return matches[0] ? structuredClone(matches[0]) : null;
  }

  async listDecisionDefinitions(
    options: {
      definitionId?: string;
      latest?: boolean;
      limit?: number;
    } = {},
  ): Promise<DecisionDefinitionRecord[]> {
    return this.definitions
      .filter(
        (entry) =>
          !options.definitionId || entry.definitionId === options.definitionId,
      )
      .map((entry) => structuredClone(entry));
  }

  async markDecisionDefinitionUsed(
    definitionId: string,
    version: number,
  ): Promise<DecisionDefinitionRecord | null> {
    const record = this.definitions.find(
      (entry) =>
        entry.definitionId === definitionId && entry.version === version,
    );
    if (!record) return null;
    if (!record.usedAt) record.usedAt = "2026-12-18T00:00:09.000Z";
    return structuredClone(record);
  }

  async getDecisionEvaluation(id: string) {
    const record = this.evaluations.find((entry) => entry.id === id);
    return record ? structuredClone(record) : null;
  }

  async listDecisionEvaluations(
    options: {
      caseSetId?: string;
      caseSetVersion?: number;
      definitionId?: string;
      definitionVersion?: number;
      modelId?: string;
      modelVersion?: string;
      limit?: number;
    } = {},
  ) {
    return this.evaluations
      .filter(
        (entry) =>
          (!options.caseSetId || entry.caseSet.id === options.caseSetId) &&
          (!options.caseSetVersion ||
            entry.caseSet.version === options.caseSetVersion) &&
          (!options.definitionId ||
            entry.definition.id === options.definitionId) &&
          (!options.definitionVersion ||
            entry.definition.version === options.definitionVersion) &&
          (!options.modelId || entry.model.id === options.modelId) &&
          (!options.modelVersion ||
            entry.model.version === options.modelVersion),
      )
      .map((entry) => structuredClone(entry));
  }

  async acceptGitHubTrigger(input: {
    projectId: string;
    repository: string;
    issueNumber: number;
    issueId: string;
    issueAuthor: string;
    eventType: string;
    labelOrCommand: string;
    task: RunRecord["task"];
    author: string;
    identity: string;
    stateDigest: string;
    run: {
      id?: string;
      ticketRef: string;
      prompt: string;
      priority: number;
      requirements: RunRecord["requirements"];
      modelTier: RunRecord["modelTier"];
      classification?: RunRecord["classification"];
    };
  }) {
    const existing = [...this.triggers.values()].find(
      (trigger) => trigger.identity === input.identity,
    );
    if (existing) {
      return {
        status: "deduplicated" as const,
        triggerId: existing.id,
        runId: existing.runId,
      };
    }
    const classification =
      input.run.classification ??
      classifyTicket({ title: input.run.ticketRef, body: input.run.prompt });
    const modelTier =
      input.run.modelTier ?? classification.recommendedModelTier;
    const run = await this.createRun({
      ...(input.run.id ? { id: input.run.id } : {}),
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.run.ticketRef,
      prompt: input.run.prompt,
      priority: input.run.priority,
      requirements: input.run.requirements,
      modelTier,
      classification,
    });
    const trigger = {
      id: `trigger-${this.counter}`,
      runId: run.id,
      identity: input.identity,
    };
    this.triggers.set(trigger.id, trigger);
    await this.addEvent(run.id, "run.classified", {
      runId: run.id,
      classification,
      modelTier,
    });
    return {
      status: "accepted" as const,
      triggerId: trigger.id,
      runId: run.id,
    };
  }

  async recordTriggerIgnored(_input: unknown): Promise<void> {}

  async requeueBlockedRun(
    runId: string,
    options: {
      kind?: "retry" | "human-response";
      response?: string;
      id?: string;
      classification?: RunRecord["classification"];
      modelTier?: RunRecord["modelTier"];
    } = {},
  ) {
    const previous = this.runs.get(runId);
    if (!previous || previous.status !== "blocked") return null;
    const kind = options.kind === "human-response" ? "human-response" : "retry";
    const existing = [...this.runs.values()].find(
      (candidate) =>
        candidate.previousRunId === runId && candidate.lineageKind === kind,
    );
    if (existing) return structuredClone(existing);
    const response =
      kind === "human-response" && options.response ? options.response : null;
    const prompt =
      response === null
        ? previous.prompt
        : `${previous.prompt}\n\nHuman response:\n${response}`;
    const classification =
      options.classification ??
      classifyTicket({ title: previous.ticketRef, body: prompt });
    const modelTier =
      options.modelTier ?? classification.recommendedModelTier;
    const id = options.id ?? crypto.randomUUID();
    const run: RunRecord = {
      ...structuredClone(previous),
      id,
      prompt,
      status: "queued",
      modelTier,
      classification,
      assignedRunner: null,
      result: null,
      error: null,
      selection: null,
      triggerId: previous.triggerId,
      createdAt: "2026-12-18T15:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: kind,
    };
    this.runs.set(id, run);
    await this.addEvent(
      id,
      kind === "human-response" ? "run.responded" : "run.retry",
      { previousRunId: runId, kind },
    );
    await this.addEvent(id, "run.classified", {
      runId: id,
      classification,
      modelTier,
    });
    return structuredClone(run);
  }

  async acceptHumanResponse(input: {
    projectId: string;
    previousRunId: string;
    response: string;
    author: string;
    identity: string;
    stateDigest: string;
    repository: string | null;
    issueNumber: number | null;
    issueId: string | null;
    issueAuthor: string | null;
    runId?: string;
    classification?: RunRecord["classification"];
    modelTier?: RunRecord["modelTier"];
  }) {
    const previous = this.runs.get(input.previousRunId);
    if (
      !previous ||
      previous.projectId !== input.projectId ||
      previous.status !== "blocked"
    ) {
      return null;
    }
    const existing = [...this.triggers.values()].find(
      (trigger) => trigger.identity === input.identity,
    );
    if (existing) {
      const existingRun = existing.runId
        ? this.runs.get(existing.runId) ?? null
        : null;
      return {
        status: "deduplicated" as const,
        triggerId: existing.id,
        runId: existing.runId,
        run: existingRun ? structuredClone(existingRun) : null,
      };
    }
    const prompt = `${previous.prompt}\n\nHuman response:\n${input.response}`;
    const classification =
      input.classification ??
      classifyTicket({ title: previous.ticketRef, body: prompt });
    const modelTier =
      input.modelTier ?? classification.recommendedModelTier;
    const runId = input.runId ?? crypto.randomUUID();
    const triggerId = crypto.randomUUID();
    const run: RunRecord = {
      ...structuredClone(previous),
      id: runId,
      prompt,
      status: "queued",
      modelTier,
      classification,
      assignedRunner: null,
      result: null,
      error: null,
      selection: null,
      triggerId,
      createdAt: "2026-12-18T15:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      previousRunId: previous.id,
      lineageKind: "human-response",
    };
    this.runs.set(runId, run);
    this.triggers.set(triggerId, {
      id: triggerId,
      runId,
      identity: input.identity,
    });
    await this.addEvent(runId, "run.created", {
      task: previous.task,
      ticketRef: previous.ticketRef,
      requirements: previous.requirements,
      modelTier,
      triggerId,
      previousRunId: input.previousRunId,
      lineageKind: "human-response",
      classification,
    });
    await this.addEvent(runId, "run.classified", {
      runId,
      classification,
      modelTier,
    });
    await this.addEvent(runId, "run.responded", {
      previousRunId: input.previousRunId,
      kind: "human-response",
    });
    return {
      status: "accepted" as const,
      triggerId,
      runId,
      run: structuredClone(run),
    };
  }

  seedContext(runId: string): RunContextArtifactRecord {
    const run = this.runs.get(runId);
    if (!run) throw new Error("run missing");
    const project = this.projects.get(run.projectId);
    const snapshot = run.projectSnapshot;
    const baseBranch = snapshot?.baseBranch ?? project?.baseBranch ?? "dev";
    const facts: RunContextInput = {
      run: {
        id: run.id,
        task: run.task,
        ticketRef: run.ticketRef,
        prompt: run.prompt,
        createdAt: run.createdAt,
      },
      project: {
        id: run.projectId,
        name: snapshot?.name ?? project?.name ?? run.projectId,
        baseBranch,
        policy: snapshot?.policy ?? project?.policy ?? {},
      },
      base: {
        ref: run.baseSnapshot?.ref ?? `refs/remotes/origin/${baseBranch}`,
        commit: run.baseSnapshot?.commit ?? null,
      },
      requirements: {
        diskMb: run.requirements.diskMb,
        memoryMb: run.requirements.memoryMb,
        cpuCores: run.requirements.cpuCores,
        sharedResources: run.requirements.sharedResources ?? [],
      },
      attempts: [],
      artifacts: [],
      delivery: deriveRunContextDelivery(run, []),
      cleanup: deriveRunContextCleanup(run),
      previousRun: null,
    };
    const built = buildRunContext(facts);
    const content = JSON.stringify(built);
    const checksum = runContextChecksum(content);
    const record: RunContextArtifactRecord = {
      id: crypto.randomUUID(),
      runId,
      kind: "run-context",
      path: "run-context.json",
      checksum,
      metadata: { version: built.version, checksum },
      createdAt: "2026-12-18T15:00:00.000Z",
      content,
    };
    this.contextArtifacts.set(runId, { record, facts });
    return structuredClone(record);
  }

  async getRunContextArtifact(runId: string) {
    const entry = this.contextArtifacts.get(runId);
    return entry ? structuredClone(entry.record) : null;
  }

  async getRunContextLifecycle(runId: string): Promise<RunContextLifecycle> {
    const entry = this.contextArtifacts.get(runId);
    return {
      packagedChecksum: entry?.record.checksum ?? null,
      finalizedChecksum: null,
      previousChecksum: null,
      finalized: false,
      packagedArtifactId: entry?.record.id,
      packagedVersion: (entry?.record.metadata.version as number) ?? null,
    } as RunContextLifecycle;
  }

  async getRunContextFacts(runId: string): Promise<RunContextInput> {
    const entry = this.contextArtifacts.get(runId);
    if (!entry) throw new StoreError("context-missing", "missing");
    return structuredClone(entry.facts);
  }

  async listArtifacts() {
    return [];
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<void> {
    if (idempotencyKey) {
      if (this.keys.has(idempotencyKey)) return;
      this.keys.add(idempotencyKey);
    }
    this.events.push({
      runId,
      type,
      data: structuredClone(data),
      ...(idempotencyKey ? { idempotencyKey } : {}),
    });
  }

  async listEvents() {
    return structuredClone(this.events);
  }

  async getEvents(runId?: string) {
    return structuredClone(
      this.events.filter((event) => !runId || event.runId === runId),
    );
  }

  async createRun(input: {
    id?: string;
    projectId: string;
    task: RunRecord["task"];
    ticketRef: string;
    prompt: string;
    priority?: number;
    requirements: RunRecord["requirements"];
    modelTier?: RunRecord["modelTier"];
    sliceId?: string | null;
    classification?: RunRecord["classification"];
  }): Promise<RunRecord> {
    const project = this.projects.get(input.projectId);
    if (!project) throw new StoreError("project-not-found", "project not found");
    const id =
      input.id ??
      `00000000-0000-4000-8000-${String(this.runs.size + 1).padStart(12, "0")}`;
    const run: RunRecord = {
      id,
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      status: "queued",
      priority: input.priority ?? 50,
      requirements: input.requirements,
      modelTier: input.modelTier ?? "standard",
      classification: input.classification ?? null,
      assignedRunner: null,
      result: null,
      error: null,
      selection: null,
      triggerId: null,
      issueNumber: null,
      issueId: null,
      issueRepository: null,
      issueAuthor: null,
      sliceId: input.sliceId ?? null,
      progressSeq: 0,
      fencingToken: 1,
      createdAt: "2026-12-18T15:00:00.000Z",
      startedAt: null,
      finishedAt: null,
      previousRunId: null,
      lineageKind: null,
      projectSnapshot: {
        name: project.name,
        baseBranch: project.baseBranch,
        policy: structuredClone(project.policy),
      },
    };
    this.runs.set(id, run);
    await this.addEvent(id, "run.created", {
      task: input.task,
      ticketRef: input.ticketRef,
      requirements: input.requirements,
      modelTier: run.modelTier,
      classification: run.classification ?? null,
    });
    return structuredClone(run);
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(): Promise<RunRecord[]> {
    return [...this.runs.values()].map((run) => structuredClone(run));
  }

  async createDecisionObservation(input: {
    runId: string;
    projectId: string;
    definitionId: string;
    definitionVersion: number;
    definitionHash: string;
    model: DecisionObservationRecord["model"];
    input: DecisionObservationRecord["input"];
    inputChecksum: string;
    policy: DecisionObservationRecord["policy"];
    alternatives: DecisionObservationRecord["alternatives"];
    effectiveChoice: DecisionObservationRecord["effectiveChoice"];
  }): Promise<{ record: DecisionObservationRecord; created: boolean }> {
    const existing = this.observations.get(input.runId);
    if (existing) return { record: structuredClone(existing), created: false };
    this.counter += 1;
    const record: DecisionObservationRecord = {
      id: `10000000-0000-4000-8000-${String(this.counter).padStart(12, "0")}`,
      runId: input.runId,
      projectId: input.projectId,
      status: "pending",
      mode: input.policy.mode,
      definitionId: input.definitionId,
      definitionVersion: input.definitionVersion,
      definitionHash: input.definitionHash,
      model: input.model,
      input: input.input,
      inputChecksum: input.inputChecksum,
      policy: input.policy,
      alternatives: input.alternatives,
      recommendation: null,
      failure: null,
      effectiveChoice: input.effectiveChoice,
      outcome: null,
      cleanup: null,
      agreement: null,
      latencyMs: null,
      cost: null,
      createdAt: "2026-12-18T15:00:00.000Z",
      evaluatedAt: null,
      updatedAt: "2026-12-18T15:00:00.000Z",
    };
    this.observations.set(input.runId, record);
    return { record: structuredClone(record), created: true };
  }

  async getDecisionObservation(runId: string) {
    const record = this.observations.get(runId);
    return record ? structuredClone(record) : null;
  }

  async listDecisionObservations(
    options: {
      projectId?: string;
      runId?: string;
      definitionId?: string;
      modelId?: string;
      status?: string;
      limit?: number;
    } = {},
  ) {
    return [...this.observations.values()]
      .filter(
        (record) =>
          (!options.projectId || record.projectId === options.projectId) &&
          (!options.runId || record.runId === options.runId) &&
          (!options.definitionId ||
            record.definitionId === options.definitionId) &&
          (!options.modelId || record.model?.id === options.modelId) &&
          (!options.status || record.status === options.status),
      )
      .map((record) => structuredClone(record))
      .slice(0, options.limit ?? 500);
  }

  async recordDecisionObservationEvaluation(
    runId: string,
    input: {
      status: "recommended" | "fallback";
      model: DecisionObservationRecord["model"];
      recommendation: DecisionObservationRecord["recommendation"];
      failure: DecisionObservationRecord["failure"];
      latencyMs: number | null;
      cost: DecisionObservationRecord["cost"];
    },
  ) {
    const record = this.observations.get(runId);
    if (!record || record.status !== "pending") return null;
    record.status = input.status;
    record.model = input.model;
    record.recommendation = input.recommendation;
    record.failure = input.failure;
    record.latencyMs = input.latencyMs;
    record.cost = input.cost;
    record.evaluatedAt = "2026-12-18T15:00:01.000Z";
    record.updatedAt = "2026-12-18T15:00:01.000Z";
    return structuredClone(record);
  }

  async recordDecisionObservationOutcome(
    runId: string,
    input: {
      effectiveChoice: DecisionObservationRecord["effectiveChoice"];
      outcome: DecisionObservationRecord["outcome"];
      cleanup: DecisionObservationRecord["cleanup"];
      agreement: DecisionObservationRecord["agreement"];
    },
  ) {
    const record = this.observations.get(runId);
    if (!record) return null;
    record.effectiveChoice = input.effectiveChoice;
    record.outcome = input.outcome;
    record.cleanup = input.cleanup;
    record.agreement = input.agreement;
    record.updatedAt = "2026-12-18T15:00:02.000Z";
    return structuredClone(record);
  }

  async recordDecisionObservationAgreement(
    runId: string,
    agreement: DecisionObservationRecord["agreement"],
  ) {
    const record = this.observations.get(runId);
    if (!record) return null;
    record.agreement = agreement;
    record.updatedAt = "2026-12-18T15:00:02.000Z";
    return structuredClone(record);
  }
}

function asStore(store: MemoryDecisionActivationStore): FactoryStore {
  return store as unknown as FactoryStore;
}

async function request(
  fetcher: (request: Request) => Promise<Response>,
  method: "GET" | "POST" | "DELETE",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any; text: string }> {
  const response = await fetcher(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  const text = await response.text();
  return {
    status: response.status,
    body: text ? JSON.parse(text) : null,
    text,
  };
}

async function waitForObservation(
  store: MemoryDecisionActivationStore,
  runId: string,
  predicate: (record: DecisionObservationRecord) => boolean = () => true,
): Promise<DecisionObservationRecord> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const record = store.observations.get(runId);
    if (record && predicate(record)) return structuredClone(record);
    await Bun.sleep(5);
  }
  throw new Error(`observation for run ${runId} did not settle`);
}

async function setup() {
  const store = new MemoryDecisionActivationStore();
  store.seedProject({ id: "project-1" });
  const fetcher = createOrchestratorFetch(asStore(store), {});
  const v1 = await request(fetcher, "POST", "/api/decision-definitions", definitionPayload);
  const v2 = await request(fetcher, "POST", "/api/decision-definitions", changedDefinitionPayload);
  expect(v1.status).toBe(201);
  expect(v2.status).toBe(201);
  const evaluation = store.seedEvaluation({
    id: "evaluation-1",
    definition: {
      id: "effort-selection",
      version: 1,
      hash: v1.body.hash,
    },
    caseSet: { id: "history", version: 1, hash: "c".repeat(64) },
    model: { id: "fixture-model", version: "1.0.0" },
  });
  return { store, fetcher, v1: v1.body, v2: v2.body, evaluation };
}

const simpleRunBody = {
  projectId: "project-1",
  task: "explore",
  ticketRef: "TICKET-ACTIVE",
  prompt: "Corrigir texto do README\n\nAjuste simples de exemplo",
  requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
};

describe("explicit evaluated decision activation API", () => {
  test("requires an explicit human activation backed by a matching registered evaluation and audits refusals", async () => {
    const { store, fetcher, v1 } = await setup();
    const missing = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      { definitionId: "effort-selection", definitionVersion: 1, evaluationId: "missing", decidedBy: "operator" },
    );
    expect(missing.status).toBe(404);
    expect(missing.body.reasons).toContain("evaluation-not-found");
    expect(store.projects.get("project-1")?.decisionActivation).toBeNull();

    const otherVersion = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      { definitionId: "effort-selection", definitionVersion: 2, evaluationId: "evaluation-1", decidedBy: "operator" },
    );
    expect(otherVersion.status).toBe(409);
    expect(otherVersion.body.reasons).toContain("version-mismatch");

    const otherModel = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator",
        model: { id: "fixture-model", version: "2.0.0" },
      },
    );
    expect(otherModel.status).toBe(409);
    expect(otherModel.body.reasons).toContain("model-mismatch");

    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const secretRequest = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: `operator token=${secret}`,
      },
    );
    expect(secretRequest.status).toBe(400);
    expect(secretRequest.text).not.toContain(secret);

    const unknownProject = await request(
      fetcher,
      "POST",
      "/api/projects/unknown/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator",
      },
    );
    expect(unknownProject.status).toBe(404);
    expect(unknownProject.body.reasons).toContain("project-not-found");

    const refusals = store.events.filter(
      (event) => event.type === "decision-activation.refused",
    );
    expect(refusals.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(refusals)).not.toContain(secret);
    expect(
      refusals.some((event) =>
        (event.data.reasons as string[]).includes("version-mismatch"),
      ),
    ).toBe(true);
    expect(
      refusals.some((event) =>
        (event.data.reasons as string[]).includes("forbidden-content"),
      ),
    ).toBe(true);

    const activated = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
        reason: "Avaliação histórica aprovada.",
      },
    );
    expect(activated.status).toBe(200);
    expect(activated.body).toMatchObject({
      projectId: "project-1",
      enabled: true,
      config: {
        definitionId: "effort-selection",
        definitionVersion: 1,
        definitionHash: v1.hash,
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: "Avaliação histórica aprovada.",
      },
      definition: {
        definitionId: "effort-selection",
        version: 1,
        hash: v1.hash,
      },
      evaluation: { id: "evaluation-1" },
    });
    expect(activated.body.config.activatedAt).toBeString();
    expect(store.projects.get("project-1")?.decisionActivation).toEqual(
      activated.body.config,
    );
    expect(
      store.events.filter((event) => event.type === "decision-activation.activated"),
    ).toHaveLength(1);
    expect(
      store.events.find((event) => event.type === "decision-activation.activated")
        ?.data,
    ).toMatchObject({
      projectId: "project-1",
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      model: { id: "fixture-model", version: "1.0.0" },
      decidedBy: "operator-1",
      advisoryOnly: true,
      authorizesEffect: false,
    });

    const shown = await request(
      fetcher,
      "GET",
      "/api/projects/project-1/decision-activation",
    );
    expect(shown.status).toBe(200);
    expect(shown.body).toEqual(activated.body);

    const disabled = await request(
      fetcher,
      "DELETE",
      "/api/projects/project-1/decision-activation",
    );
    expect(disabled.status).toBe(200);
    expect(disabled.body).toEqual({
      projectId: "project-1",
      enabled: false,
      config: null,
    });
    expect(store.projects.get("project-1")?.decisionActivation).toBeNull();
    expect(
      store.events.filter((event) => event.type === "decision-activation.disabled"),
    ).toHaveLength(1);

    const policyKey = await request(fetcher, "POST", "/api/projects", {
      id: "project-policy-key",
      name: "Project",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      policy: {
        autonomy: 0,
        allowedModels: ["model#low"],
        decisionActivation: { anything: true },
      },
    });
    expect(policyKey.status).toBe(400);
    expect(policyKey.body.error).toContain(
      "/api/projects/:id/decision-activation",
    );
  });

  test("applies an active recommendation inside policy and records auditable history, outcome and cleanup", async () => {
    const { store, fetcher, v1 } = await setup();
    const activation = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
      },
    );
    expect(activation.status).toBe(200);
    const adapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      cost: { amount: 0.02, currency: "USD" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
      }),
    });
    const activeFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: adapter,
    });
    const created = await request(activeFetcher, "POST", "/api/runs", simpleRunBody);
    expect(created.status).toBe(201);
    expect(created.body.id).toBeString();
    expect(created.body.modelTier).toBe("premium");
    const recommendation = created.body.classification
      .recommendation as ClassificationRecommendation;
    expect(recommendation.source).toBe("decision-model");
    expect(recommendation.modelTier).toBe("premium");
    expect(recommendation.effort).toBe("high");
    expect(recommendation.reasons.join(" ")).toContain("Modelo de decisão ativo");
    expect(created.body.classification.recommendedModelTier).toBe("premium");
    expect(created.body.classification.recommendedEffort).toBe("high");
    expect(created.body.classification.dimensions).toBeDefined();
    const storedProject = store.projects.get("project-1")!;
    expect(storedProject.policy).toEqual({
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#low",
        "opencode-go/deepseek-v4.1-flash#high",
      ],
    });

    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(record).toMatchObject({
      mode: "active",
      status: "recommended",
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: v1.hash,
      model: { id: "fixture-model", version: "1.0.0" },
      recommendation: {
        recommendedAlternative: "high",
        alternativeLabel: "Alto",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
        advisoryOnly: true,
        authorizesEffect: false,
      },
      failure: null,
      effectiveChoice: {
        source: "decision-model",
        modelTier: "premium",
        effort: "high",
      },
      cost: { amount: 0.02, currency: "USD" },
      outcome: null,
      cleanup: null,
      agreement: null,
    });
    expect(record.policy).toEqual({
      mode: "active",
      observationOnly: false,
      authorizesEffect: false,
      influencesSelection: true,
      definitionId: "effort-selection",
      definitionVersion: 1,
      definitionHash: v1.hash,
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash#high",
        "opencode-go/deepseek-v4.1-flash#low",
        "opencode-go/deepseek-v4.1-flash-fast#low",
      ],
      maxAttempts: null,
      activation: {
        evaluationId: "evaluation-1",
        model: { id: "fixture-model", version: "1.0.0" },
        decidedBy: "operator-1",
        reason: null,
        activatedAt: activation.body.config.activatedAt,
      },
    });
    expect(record.input.run.id).toBe(created.body.id);
    expect(JSON.stringify(record)).not.toContain(
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    );
    expect(record.alternatives.map((entry) => entry.id)).toEqual([
      "low",
      "medium",
      "high",
    ]);
    const events = store.events.filter(
      (event) => event.runId === created.body.id,
    );
    expect(events.map((event) => event.type)).toEqual(
      expect.arrayContaining([
        "decision-observation.recorded",
        "decision-observation.recommended",
        "decision-activation.applied",
      ]),
    );
    const recommendedEvent = events.find(
      (event) => event.type === "decision-observation.recommended",
    )!;
    expect(recommendedEvent.data).toMatchObject({
      mode: "active",
      influencesSelection: true,
      recommendedAlternative: "high",
      advisoryOnly: true,
      authorizesEffect: false,
      applied: true,
      effectiveChoice: {
        modelTier: "premium",
        effort: "high",
        source: "decision-model",
      },
    });
    expect(JSON.stringify(events)).not.toContain("Recomendação de fixture.");
    expect(JSON.stringify(events)).not.toContain(
      "ghp_abcdefghijklmnopqrstuvwxyz123456",
    );

    const run = store.runs.get(created.body.id)!;
    run.status = "succeeded";
    run.finishedAt = "2026-12-18T15:05:00.000Z";
    run.result = {
      cleanup: {
        outcome: "completed",
        reasons: ["delivery persisted; owned resources cleared"],
        worktreeRemoved: true,
        resourcesRemoved: ["temp-dir:run"],
        resourcesPreserved: [],
        recoveryReferences: [],
      },
    };
    const detail = await request(
      activeFetcher,
      "GET",
      `/api/runs/${created.body.id}/decision-observation`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      status: "recommended",
      mode: "active",
      outcome: {
        status: "succeeded",
        successful: true,
        finishedAt: "2026-12-18T15:05:00.000Z",
      },
      cleanup: {
        state: "cleaned",
        worktreeRemoved: true,
      },
      agreement: {
        comparable: true,
        agreed: true,
        basis: "outcome-tier",
        recommendedAlternative: "high",
        actualAlternative: "high",
      },
    });
    expect(
      events.some(
        (event) => event.type === "decision-observation.outcome",
      ),
    ).toBe(false);
    const metrics = await request(
      activeFetcher,
      "GET",
      "/api/decision-observations/metrics?projectId=project-1",
    );
    expect(metrics.body).toMatchObject({
      total: 1,
      recommended: 1,
      fallback: 0,
      agreement: { comparable: 1, agreed: 1, disagreed: 0, rate: 1 },
    });
  });

  test("degrades outside-policy, timeout, unavailable and invalid recommendations to deterministic rules", async () => {
    const { store, fetcher, v1 } = await setup();
    store.projects.get("project-1")!.policy = {
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#low",
      ],
    };
    await request(fetcher, "POST", "/api/projects/project-1/decision-activation", {
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      decidedBy: "operator-1",
    });
    const highAdapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Alto esforço.",
      }),
    });
    const restrictedFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: highAdapter,
    });
    const restrictedRun = await request(
      restrictedFetcher,
      "POST",
      "/api/runs",
      simpleRunBody,
    );
    expect(restrictedRun.status).toBe(201);
    expect(restrictedRun.body.modelTier).toBe("economy");
    expect(restrictedRun.body.classification.recommendation.source).toBe(
      "deterministic",
    );
    const restrictedRecord = await waitForObservation(
      store,
      restrictedRun.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(restrictedRecord).toMatchObject({
      mode: "active",
      status: "fallback",
      failure: { reason: "outside-policy", retryable: false },
      recommendation: {
        recommendedAlternative: "high",
        authorizesEffect: false,
      },
      effectiveChoice: {
        source: "deterministic",
        modelTier: "economy",
        effort: "low",
      },
    });
    const fallbackEvents = store.events.filter(
      (event) => event.runId === restrictedRun.body.id,
    );
    expect(
      fallbackEvents.some(
        (event) =>
          event.type === "decision-observation.fallback" &&
          (event.data.failure as any)?.reason === "outside-policy",
      ),
    ).toBe(true);
    expect(
      fallbackEvents.some(
        (event) =>
          event.type === "decision-activation.fallback" &&
          (event.data.failure as any)?.reason === "outside-policy",
      ),
    ).toBe(true);
    const restrictedMetrics = await request(
      restrictedFetcher,
      "GET",
      "/api/decision-observations/metrics?projectId=project-1",
    );
    expect(restrictedMetrics.body).toMatchObject({
      total: 1,
      fallback: 1,
      failures: { total: 1, byReason: { "outside-policy": 1 } },
    });

    // Explicit deterministic tier takes precedence over the active model.
    store.projects.get("project-1")!.policy = {
      autonomy: 0,
      allowedModels: [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#low",
        "opencode-go/deepseek-v4.1-flash#high",
      ],
    };
    const explicitRun = await request(restrictedFetcher, "POST", "/api/runs", {
      ...simpleRunBody,
      modelTier: "economy",
    });
    expect(explicitRun.body.modelTier).toBe("economy");
    const explicitRecord = await waitForObservation(
      store,
      explicitRun.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(explicitRecord.failure?.reason).toBe("deterministic-precedence");
    expect(explicitRecord.recommendation?.recommendedAlternative).toBe("high");

    // Timeout from a slow adapter degrades without interrupting run creation.
    const slowAdapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        await Bun.sleep(200);
        return {
          recommendedAlternative: "high",
          confidence: 0.9,
          justification: "slow",
        };
      },
    };
    const timeoutStore = new MemoryDecisionActivationStore();
    timeoutStore.seedProject({ id: "project-1" });
    const timeoutSetup = createOrchestratorFetch(asStore(timeoutStore), {
      FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS: "10",
    });
    await request(timeoutSetup, "POST", "/api/decision-definitions", definitionPayload);
    timeoutStore.seedEvaluation({
      id: "evaluation-1",
      definition: { id: "effort-selection", version: 1, hash: v1.hash },
      caseSet: { id: "history", version: 1, hash: "c".repeat(64) },
      model: { id: "fixture-model", version: "1.0.0" },
    });
    await request(timeoutSetup, "POST", "/api/projects/project-1/decision-activation", {
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      decidedBy: "operator-1",
    });
    const timeoutFetcher = createOrchestratorFetch(asStore(timeoutStore), {
      FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS: "10",
    }, { decisionModelAdapter: slowAdapter });
    const timeoutStart = performance.now();
    const timeoutRun = await request(timeoutFetcher, "POST", "/api/runs", simpleRunBody);
    expect(performance.now() - timeoutStart).toBeLessThan(150);
    expect(timeoutRun.status).toBe(201);
    expect(timeoutRun.body.modelTier).toBe("economy");
    const timeoutRecord = await waitForObservation(
      timeoutStore,
      timeoutRun.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(timeoutRecord.failure?.reason).toBe("timeout");
    expect(timeoutRecord.recommendation).toBeNull();
    expect(timeoutRecord.effectiveChoice.source).toBe("deterministic");

    // Unavailable adapter is also a deterministic fallback.
    const unavailableFetcher = createOrchestratorFetch(
      asStore(store),
      {},
      { decisionModelAdapter: null },
    );
    const unavailableRun = await request(
      unavailableFetcher,
      "POST",
      "/api/runs",
      simpleRunBody,
    );
    expect(unavailableRun.status).toBe(201);
    expect(unavailableRun.body.modelTier).toBe("economy");
    const unavailableRecord = await waitForObservation(
      store,
      unavailableRun.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(unavailableRecord.failure?.reason).toBe("unavailable");

    // Invalid output, secrets and private reasoning degrade without leaking.
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const invalidAdapter: DecisionModelAdapter = {
      model: { id: "fixture-model", version: "1.0.0" },
      async recommend() {
        return {
          definitionId: "effort-selection",
          definitionVersion: 1,
          definitionHash: v1.hash,
          model: { id: "fixture-model", version: "1.0.0" },
          recommendedAlternative: "high",
          confidence: 0.9,
          justification: "ok",
          reasoning: `private chain token=${secret}`,
        };
      },
    };
    const invalidFetcher = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: secret },
      { decisionModelAdapter: invalidAdapter },
    );
    const invalidRun = await request(invalidFetcher, "POST", "/api/runs", {
      ...simpleRunBody,
      ticketRef: "TICKET-INVALID-ACTIVE",
    });
    expect(invalidRun.status).toBe(201);
    expect(invalidRun.body.modelTier).toBe("economy");
    const invalidRecord = await waitForObservation(
      store,
      invalidRun.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(invalidRecord.failure?.reason).toBe("invalid-response");
    expect(invalidRecord.failure?.outputReasons).toContain("forbidden-content");
    expect(JSON.stringify(invalidRecord)).not.toContain(secret);
    expect(JSON.stringify(invalidRecord)).not.toContain("private chain");
    expect(
      JSON.stringify(
        store.events.filter((event) => event.runId === invalidRun.body.id),
      ),
    ).not.toContain(secret);
  });

  test("keeps observation mode until a version is activated and returns to observation after disable", async () => {
    const { store, fetcher, v1 } = await setup();
    const configured = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-observation",
      { definitionId: "effort-selection", definitionVersion: 1 },
    );
    expect(configured.status).toBe(200);
    const adapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Recomendação de fixture.",
      }),
    });
    const observationFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: adapter,
    });
    const observed = await request(observationFetcher, "POST", "/api/runs", simpleRunBody);
    expect(observed.body.modelTier).toBe("economy");
    const observedRecord = await waitForObservation(
      store,
      observed.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(observedRecord.mode).toBe("observation");
    expect(observedRecord.policy.influencesSelection).toBe(false);
    expect(observedRecord.policy.observationOnly).toBe(true);
    expect(observedRecord.effectiveChoice.source).toBe("deterministic");
    expect(observedRecord.effectiveChoice.modelTier).toBe("economy");

    const activated = await request(
      observationFetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
      },
    );
    expect(activated.status).toBe(200);
    expect(activated.body.config.definitionHash).toBe(v1.hash);
    const activeRun = await request(observationFetcher, "POST", "/api/runs", {
      ...simpleRunBody,
      ticketRef: "TICKET-ACTIVE-2",
    });
    expect(activeRun.body.modelTier).toBe("premium");
    const activeRecord = await waitForObservation(
      store,
      activeRun.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(activeRecord.mode).toBe("active");
    expect(activeRecord.policy.influencesSelection).toBe(true);
    expect(activeRecord.effectiveChoice.source).toBe("decision-model");

    await request(
      observationFetcher,
      "DELETE",
      "/api/projects/project-1/decision-activation",
    );
    const observedAgain = await request(observationFetcher, "POST", "/api/runs", {
      ...simpleRunBody,
      ticketRef: "TICKET-OBSERVED-AGAIN",
    });
    expect(observedAgain.body.modelTier).toBe("economy");
    const observedAgainRecord = await waitForObservation(
      store,
      observedAgain.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(observedAgainRecord.mode).toBe("observation");
    expect(observedAgainRecord.policy.influencesSelection).toBe(false);
    expect(observedAgainRecord.effectiveChoice.source).toBe("deterministic");
  });

  test("falls back when the activated model version does not match the configured adapter or evaluation", async () => {
    const { store, fetcher } = await setup();
    await request(fetcher, "POST", "/api/projects/project-1/decision-activation", {
      definitionId: "effort-selection",
      definitionVersion: 1,
      evaluationId: "evaluation-1",
      decidedBy: "operator-1",
    });
    const wrongModelAdapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "9.9.9" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Versão errada.",
      }),
    });
    const wrongFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: wrongModelAdapter,
    });
    const run = await request(wrongFetcher, "POST", "/api/runs", simpleRunBody);
    expect(run.status).toBe(201);
    expect(run.body.modelTier).toBe("economy");
    const record = await waitForObservation(
      store,
      run.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record.failure?.reason).toBe("activation-mismatch");
    expect(record.status).toBe("fallback");
  });
});

describe("active decision coverage across Run creation paths and precedence", () => {
  const highAdapter = () =>
    createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Alto esforço.",
      }),
    });
  const activateProject = async (
    fetcher: ReturnType<typeof createOrchestratorFetch>,
  ) => {
    const activated = await request(
      fetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: "operator-1",
      },
    );
    expect(activated.status).toBe(200);
  };

  test("applies active selection and history to retry and human-response Runs", async () => {
    const { store, fetcher } = await setup();
    await activateProject(fetcher);
    const activeFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: highAdapter(),
    });
    const parentRun = await store.createRun({
      projectId: "project-1",
      task: "explore",
      ticketRef: "TICKET-BLOCKED",
      prompt: "Ajuste simples",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    parentRun.status = "blocked";
    store.runs.set(parentRun.id, parentRun);
    store.seedContext(parentRun.id);

    const retried = await request(
      activeFetcher,
      "POST",
      `/api/runs/${parentRun.id}/requeue`,
      {},
    );
    expect(retried.status).toBe(200);
    expect(retried.body.modelTier).toBe("premium");
    expect(retried.body.classification.recommendation.source).toBe(
      "decision-model",
    );
    const retryRecord = await waitForObservation(
      store,
      retried.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(retryRecord.mode).toBe("active");
    expect(retryRecord.effectiveChoice).toMatchObject({
      source: "decision-model",
      modelTier: "premium",
      effort: "high",
    });

    const responded = await request(
      activeFetcher,
      "POST",
      `/api/runs/${parentRun.id}/respond`,
      { response: "Seguir com ajuste" },
    );
    expect(responded.status).toBe(201);
    expect(responded.body.modelTier).toBe("premium");
    expect(responded.body.classification.recommendation.source).toBe(
      "decision-model",
    );
    const responseRecord = await waitForObservation(
      store,
      responded.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(responseRecord.mode).toBe("active");
    expect(responseRecord.effectiveChoice).toMatchObject({
      source: "decision-model",
      modelTier: "premium",
      effort: "high",
    });
  });

  test("applies active selection and history to GitHub-triggered Runs", async () => {
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(incoming) {
        const createdAt = "2026-01-01T12:00:00Z";
        if (new URL(incoming.url).pathname === "/graphql")
          return Response.json({
            data: {
              nodes: [
                {
                  id: "issue-1",
                  labeled: {
                    nodes: [{ createdAt, label: { name: "implement" } }],
                  },
                },
              ],
            },
          });
        return Response.json([
          {
            id: 1,
            node_id: "issue-1",
            created_at: createdAt,
            number: 7,
            title: "Ajuste GitHub",
            body: "Corrigir texto do README",
            state: "open",
            user: { login: "octocat" },
            labels: [{ name: "implement" }],
            comments: [],
          },
        ]);
      },
    });
    try {
      const store = new MemoryDecisionActivationStore();
      store.seedProject({
        id: "project-1",
        github: {
          repository: "owner/repo",
          allowedLabels: ["implement"],
          allowedCommands: [],
          taskMapping: { implement: "implement" },
          publishDecomposition: "none",
        },
      });
      const fetcher = createOrchestratorFetch(
        asStore(store),
        { FACTORY_GITHUB_API_URL: `http://127.0.0.1:${server.port}` },
      );
      await request(fetcher, "POST", "/api/decision-definitions", definitionPayload);
      await request(fetcher, "POST", "/api/decision-definitions", changedDefinitionPayload);
      store.seedEvaluation({
        id: "evaluation-1",
        definition: {
          id: "effort-selection",
          version: 1,
          hash: store.definitions.find((entry) => entry.version === 1)!.hash,
        },
        caseSet: { id: "history", version: 1, hash: "c".repeat(64) },
        model: { id: "fixture-model", version: "1.0.0" },
      });
      await activateProject(fetcher);
      const activeFetcher = createOrchestratorFetch(
        asStore(store),
        { FACTORY_GITHUB_API_URL: `http://127.0.0.1:${server.port}` },
        { decisionModelAdapter: highAdapter() },
      );
      const polled = await request(activeFetcher, "POST", "/api/github/poll", {
        projectId: "project-1",
      });
      expect(polled.status).toBe(200);
      expect(polled.body.accepted).toBe(1);
      const runId = polled.body.outcomes[0].runId as string;
      const run = store.runs.get(runId);
      expect(run?.modelTier).toBe("premium");
      expect(run?.classification?.recommendation.source).toBe("decision-model");
      const record = await waitForObservation(
        store,
        runId,
        (entry) => entry.status === "recommended",
      );
      expect(record.mode).toBe("active");
      expect(record.effectiveChoice.source).toBe("decision-model");
    } finally {
      server.stop(true);
    }
  });

  test("rejects active downgrade of a deterministic high-risk classification", async () => {
    const { store, fetcher } = await setup();
    await activateProject(fetcher);
    const lowAdapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      select: () => ({
        recommendedAlternative: "low",
        confidence: 0.9,
        justification: "Baixo esforço.",
      }),
    });
    const activeFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: lowAdapter,
    });
    const run = await request(activeFetcher, "POST", "/api/runs", {
      projectId: "project-1",
      task: "implement",
      ticketRef: "TICKET-HIGH-RISK",
      prompt: "Migração de permissão de autorização\n\nAjustar contrato concorrente e validar banco",
      requirements: { diskMb: 1024, memoryMb: 512, cpuCores: 1 },
    });
    expect(run.status).toBe(201);
    expect(run.body.modelTier).toBe("premium");
    expect(run.body.classification.recommendedEffort).toBe("high");
    expect(run.body.classification.recommendation.source).toBe("deterministic");
    const record = await waitForObservation(
      store,
      run.body.id,
      (entry) => entry.status === "fallback",
    );
    expect(record.failure?.reason).toBe("deterministic-precedence");
    expect(record.recommendation?.recommendedAlternative).toBe("low");
    expect(record.effectiveChoice).toMatchObject({
      source: "deterministic",
      modelTier: "premium",
      effort: "high",
    });
  });

  test("reports configured per-call cost for active recommendations", async () => {
    const { store, fetcher } = await setup();
    await activateProject(fetcher);
    const costAdapter = createFixtureDecisionModelAdapter({
      model: { id: "fixture-model", version: "1.0.0" },
      costPerCallUsd: 0.004,
      select: () => ({
        recommendedAlternative: "high",
        confidence: 0.9,
        justification: "Alto esforço.",
      }),
    });
    const activeFetcher = createOrchestratorFetch(asStore(store), {}, {
      decisionModelAdapter: costAdapter,
    });
    const created = await request(activeFetcher, "POST", "/api/runs", simpleRunBody);
    expect(created.status).toBe(201);
    const record = await waitForObservation(
      store,
      created.body.id,
      (entry) => entry.status === "recommended",
    );
    expect(record.cost).toEqual({ amount: 0.004, currency: "USD" });
  });

  test("rejects configured environment secrets in activation requests", async () => {
    const { store, fetcher } = await setup();
    const secret = "github_pat_11ACTIVATIONAPI_abcdefghijklmnopqrstuvwxyz";
    const secretFetcher = createOrchestratorFetch(
      asStore(store),
      { FACTORY_GITHUB_TOKEN: secret },
    );
    const response = await request(
      secretFetcher,
      "POST",
      "/api/projects/project-1/decision-activation",
      {
        definitionId: "effort-selection",
        definitionVersion: 1,
        evaluationId: "evaluation-1",
        decidedBy: `operator ${secret}`,
      },
    );
    expect(response.status).toBe(400);
    expect(response.text).not.toContain(secret);
    expect(JSON.stringify(store.events)).not.toContain(secret);
  });
});
