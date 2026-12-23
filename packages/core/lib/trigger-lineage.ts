import { redactSensitiveText } from "./redaction";
import {
  identifySelfMaintenanceChange,
  type SelfMaintenancePolicy,
  type SelfMaintenanceProjectFacts,
} from "./self-maintenance";

export const TRIGGER_LINEAGE_VERSION = 1;

export const TRIGGER_ORIGIN_KINDS = [
  "github",
  "manual",
  "human-decision",
  "automation",
] as const;

export type TriggerOriginKind = (typeof TRIGGER_ORIGIN_KINDS)[number];

export const TRIGGER_RECURSION_REASON =
  "recursive-self-maintenance-trigger" as const;

export interface TriggerOrigin {
  version: 1;
  kind: TriggerOriginKind;
  source: string | null;
  actorId: string | null;
  surface: string | null;
  operationId: string | null;
  decisionId: string | null;
  sourceRunId: string | null;
  sourceTriggerId: string | null;
  repository: string | null;
  task: string | null;
  selfMaintenance: boolean;
}

export interface TriggerLineageStep {
  kind: "trigger" | "run";
  id: string;
  task: string | null;
  originKind: TriggerOriginKind | null;
  selfMaintenance: boolean;
}

export interface TriggerLineage {
  version: 1;
  lineageKind: string | null;
  rootTriggerId: string | null;
  rootRunId: string | null;
  parentTriggerId: string | null;
  parentRunId: string | null;
  sourceRunId: string | null;
  sourceTriggerId: string | null;
  depth: number;
  selfMaintenance: boolean;
  selfMaintenanceRunIds: string[];
  steps: TriggerLineageStep[];
}

export interface TriggerOriginInput {
  kind?: TriggerOriginKind | string | null;
  source?: string | null;
  actorId?: string | null;
  surface?: string | null;
  operationId?: string | null;
  decisionId?: string | null;
  sourceRunId?: string | null;
  sourceTriggerId?: string | null;
  repository?: string | null;
  task?: string | null;
  selfMaintenance?: boolean;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface TriggerRunFacts {
  id: string;
  projectId?: string | null;
  task?: string | null;
  project?: SelfMaintenanceProjectFacts | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  evaluatedCommit?: string | null;
  triggerId?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}

export interface TriggerFacts {
  id: string;
  projectId?: string | null;
  task?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}

export interface BuildTriggerLineageInput {
  triggerId?: string | null;
  task?: string | null;
  origin: TriggerOrigin;
  sourceRun?: TriggerRunFacts | null;
  sourceTrigger?: TriggerFacts | null;
  project?: SelfMaintenanceProjectFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface BuildRunLineageInput {
  runId: string;
  task?: string | null;
  origin: TriggerOrigin;
  lineageKind?: string | null;
  project?: SelfMaintenanceProjectFacts | null;
  triggerId?: string | null;
  triggerLineage?: TriggerLineage | null;
  sourceTrigger?: TriggerFacts | null;
  sourceRun?: TriggerRunFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface TriggerRecursionInput {
  project: SelfMaintenanceProjectFacts;
  task?: string | null;
  triggerId?: string | null;
  origin: TriggerOrigin;
  lineage?: TriggerLineage | null;
  sourceRun?: TriggerRunFacts | null;
  sourceTrigger?: TriggerFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface TriggerRecursionEvaluation {
  allowed: boolean;
  reason: typeof TRIGGER_RECURSION_REASON | null;
  targetSelfMaintenance: boolean;
  sourceSelfMaintenance: boolean;
  selfMaintenance: boolean;
  policy: SelfMaintenancePolicy;
  origin: TriggerOrigin;
  lineage: TriggerLineage;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isOriginKind(value: unknown): value is TriggerOriginKind {
  return (
    typeof value === "string" &&
    (TRIGGER_ORIGIN_KINDS as readonly string[]).includes(value)
  );
}

function normalizeKind(value: unknown): TriggerOriginKind {
  return isOriginKind(value) ? value : "manual";
}

const DEFAULT_SOURCES: Record<TriggerOriginKind, string> = {
  github: "github-issue-event",
  manual: "manual-create",
  "human-decision": "human-decision",
  automation: "automation-trigger",
};

function sanitizedString(
  value: unknown,
  secrets: readonly (string | null | undefined)[],
): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return redactSensitiveText(trimmed, secrets) || null;
}

export function buildTriggerOrigin(input: TriggerOriginInput): TriggerOrigin {
  const secrets = input.knownSecrets ?? [];
  const kind = normalizeKind(input.kind);
  return {
    version: 1,
    kind,
    source: sanitizedString(input.source, secrets) ?? DEFAULT_SOURCES[kind],
    actorId: sanitizedString(input.actorId, secrets),
    surface: sanitizedString(input.surface, secrets),
    operationId: sanitizedString(input.operationId, secrets),
    decisionId: sanitizedString(input.decisionId, secrets),
    sourceRunId: sanitizedString(input.sourceRunId, secrets),
    sourceTriggerId: sanitizedString(input.sourceTriggerId, secrets),
    repository: sanitizedString(input.repository, secrets),
    task: sanitizedString(input.task, secrets),
    selfMaintenance: input.selfMaintenance === true,
  };
}

function normalizeOrigin(
  origin: TriggerOrigin | null | undefined,
  secrets: readonly (string | null | undefined)[],
): TriggerOrigin {
  if (!origin) {
    return buildTriggerOrigin({ knownSecrets: secrets });
  }
  return buildTriggerOrigin({ ...origin, knownSecrets: secrets });
}

export function normalizeTriggerLineage(
  lineage: TriggerLineage | null | undefined,
  secrets: readonly (string | null | undefined)[] = [],
): TriggerLineage | null {
  if (!isRecord(lineage)) return null;
  const steps: TriggerLineageStep[] = [];
  if (Array.isArray(lineage.steps)) {
    for (const raw of lineage.steps) {
      if (!isRecord(raw)) continue;
      if (raw.kind !== "trigger" && raw.kind !== "run") continue;
      const id = sanitizedString(raw.id, secrets);
      if (!id) continue;
      steps.push({
        kind: raw.kind,
        id,
        task: sanitizedString(raw.task, secrets),
        originKind: isOriginKind(raw.originKind) ? raw.originKind : null,
        selfMaintenance: raw.selfMaintenance === true,
      });
    }
  }
  const runIds = Array.isArray(lineage.selfMaintenanceRunIds)
    ? lineage.selfMaintenanceRunIds
        .map((entry) => sanitizedString(entry, secrets))
        .filter((entry): entry is string => entry !== null)
    : [];
  return {
    version: TRIGGER_LINEAGE_VERSION,
    lineageKind: sanitizedString(lineage.lineageKind, secrets),
    rootTriggerId: sanitizedString(lineage.rootTriggerId, secrets),
    rootRunId: sanitizedString(lineage.rootRunId, secrets),
    parentTriggerId: sanitizedString(lineage.parentTriggerId, secrets),
    parentRunId: sanitizedString(lineage.parentRunId, secrets),
    sourceRunId: sanitizedString(lineage.sourceRunId, secrets),
    sourceTriggerId: sanitizedString(lineage.sourceTriggerId, secrets),
    depth:
      typeof lineage.depth === "number" && Number.isFinite(lineage.depth)
        ? Math.max(0, Math.floor(lineage.depth))
        : Math.max(0, steps.length - 1),
    selfMaintenance: lineage.selfMaintenance === true,
    selfMaintenanceRunIds: [...new Set(runIds)],
    steps,
  };
}

function triggerFactsSelfMaintenance(trigger: TriggerFacts): boolean {
  return (
    trigger.lineage?.selfMaintenance === true ||
    trigger.origin?.selfMaintenance === true
  );
}

function runFactsSelfMaintenance(
  run: TriggerRunFacts,
  secrets: readonly (string | null | undefined)[],
): boolean {
  if (run.lineage?.selfMaintenance === true) return true;
  if (run.origin?.selfMaintenance === true) return true;
  if (
    Array.isArray(run.lineage?.selfMaintenanceRunIds) &&
    run.lineage.selfMaintenanceRunIds.includes(run.id)
  )
    return true;
  if (run.project) {
    return identifySelfMaintenanceChange({
      project: run.project,
      task: run.task,
      runId: run.id,
      baseRef: run.baseRef,
      baseCommit: run.baseCommit,
      evaluatedCommit: run.evaluatedCommit,
      knownSecrets: secrets,
    }).selfMaintenance;
  }
  return false;
}

function targetSelfMaintenance(
  project: SelfMaintenanceProjectFacts | null | undefined,
  task: string | null | undefined,
  secrets: readonly (string | null | undefined)[],
) {
  if (!project) return null;
  return identifySelfMaintenanceChange({
    project,
    task,
    knownSecrets: secrets,
  });
}

function stepKey(step: TriggerLineageStep): string {
  return `${step.kind}:${step.id}`;
}

function normalizedStep(
  step: TriggerLineageStep,
  secrets: readonly (string | null | undefined)[],
): TriggerLineageStep {
  return {
    kind: step.kind,
    id: sanitizedString(step.id, secrets) ?? step.id,
    task: sanitizedString(step.task, secrets),
    originKind: isOriginKind(step.originKind) ? step.originKind : null,
    selfMaintenance: step.selfMaintenance === true,
  };
}

class StepCollector {
  readonly steps: TriggerLineageStep[] = [];
  readonly seen = new Set<string>();
  readonly selfMaintenanceRunIds = new Set<string>();

  constructor(
    private readonly secrets: readonly (string | null | undefined)[],
  ) {}

  add(step: TriggerLineageStep): void {
    const normalized = normalizedStep(step, this.secrets);
    const key = stepKey(normalized);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.steps.push(normalized);
    if (normalized.kind === "run" && normalized.selfMaintenance)
      this.selfMaintenanceRunIds.add(normalized.id);
  }

  addStepList(steps: readonly TriggerLineageStep[] | undefined): void {
    if (!Array.isArray(steps)) return;
    for (const step of steps) this.add(step);
  }
}

function appendSourceTrigger(
  collector: StepCollector,
  sourceTrigger: TriggerFacts | null | undefined,
  secrets: readonly (string | null | undefined)[],
): void {
  if (!sourceTrigger) return;
  const lineage = normalizeTriggerLineage(
    sourceTrigger.lineage ?? null,
    secrets,
  );
  if (lineage) {
    for (const runId of lineage.selfMaintenanceRunIds)
      collector.selfMaintenanceRunIds.add(runId);
    collector.addStepList(lineage.steps);
  }
  const id = sanitizedString(sourceTrigger.id, secrets);
  if (!id) return;
  if (!collector.steps.some((step) => step.kind === "trigger" && step.id === id)) {
    collector.add({
      kind: "trigger",
      id,
      task: sourceTrigger.task ?? null,
      originKind: sourceTrigger.origin?.kind ?? null,
      selfMaintenance: triggerFactsSelfMaintenance(sourceTrigger),
    });
  }
}

function appendSourceRun(
  collector: StepCollector,
  sourceRun: TriggerRunFacts | null | undefined,
  secrets: readonly (string | null | undefined)[],
  options: { addTriggerPlaceholder?: boolean } = {},
): boolean {
  if (!sourceRun) return false;
  const sourceSelf = runFactsSelfMaintenance(sourceRun, secrets);
  const lineage = normalizeTriggerLineage(sourceRun.lineage ?? null, secrets);
  if (lineage) {
    for (const runId of lineage.selfMaintenanceRunIds)
      collector.selfMaintenanceRunIds.add(runId);
    collector.addStepList(lineage.steps);
  }
  const runId = sanitizedString(sourceRun.id, secrets);
  if (!runId) return sourceSelf;
  const triggerId = sanitizedString(sourceRun.triggerId, secrets);
  if (
    options.addTriggerPlaceholder &&
    triggerId &&
    !collector.steps.some(
      (step) => step.kind === "trigger" && step.id === triggerId,
    )
  ) {
    collector.add({
      kind: "trigger",
      id: triggerId,
      task: sourceRun.task ?? null,
      originKind: sourceRun.origin?.kind ?? null,
      selfMaintenance: sourceSelf,
    });
  }
  collector.add({
    kind: "run",
    id: runId,
    task: sourceRun.task ?? null,
    originKind: sourceRun.origin?.kind ?? null,
    selfMaintenance: sourceSelf,
  });
  if (sourceSelf) collector.selfMaintenanceRunIds.add(runId);
  return sourceSelf;
}

function finalizeLineage(input: {
  steps: TriggerLineageStep[];
  selfMaintenanceRunIds: Set<string>;
  lineageKind: string | null;
  selfMaintenance: boolean;
  sourceRunId: string | null;
  sourceTriggerId: string | null;
  parentRunId: string | null;
  parentTriggerId?: string | null;
}): TriggerLineage {
  const steps = input.steps;
  const triggerSteps = steps.filter((step) => step.kind === "trigger");
  const runSteps = steps.filter((step) => step.kind === "run");
  return {
    version: TRIGGER_LINEAGE_VERSION,
    lineageKind: input.lineageKind,
    rootTriggerId: triggerSteps[0]?.id ?? null,
    rootRunId: runSteps[0]?.id ?? null,
    parentTriggerId:
      input.parentTriggerId ??
      (triggerSteps.length > 1
        ? triggerSteps[triggerSteps.length - 2]!.id
        : null),
    parentRunId: input.parentRunId,
    sourceRunId: input.sourceRunId,
    sourceTriggerId: input.sourceTriggerId,
    depth: Math.max(0, steps.length - 1),
    selfMaintenance: input.selfMaintenance,
    selfMaintenanceRunIds: [...input.selfMaintenanceRunIds],
    steps,
  };
}

export function buildTriggerLineage(
  input: BuildTriggerLineageInput,
): TriggerLineage {
  const secrets = input.knownSecrets ?? [];
  const origin = normalizeOrigin(input.origin, secrets);
  const collector = new StepCollector(secrets);
  const identification = targetSelfMaintenance(
    input.project,
    input.task,
    secrets,
  );
  const targetSelf = identification?.selfMaintenance === true;

  let chainSelf = false;
  if (input.sourceTrigger) {
    chainSelf =
      chainSelf || triggerFactsSelfMaintenance(input.sourceTrigger);
    appendSourceTrigger(collector, input.sourceTrigger, secrets);
  }
  if (input.sourceRun) {
    const sourceSelf = appendSourceRun(collector, input.sourceRun, secrets, {
      addTriggerPlaceholder: !input.sourceTrigger,
    });
    chainSelf = chainSelf || sourceSelf;
  }
  for (const runId of collector.selfMaintenanceRunIds)
    chainSelf = true;
  chainSelf = chainSelf || origin.selfMaintenance;

  let currentTriggerId: string | null = null;
  if (typeof input.triggerId === "string" && input.triggerId.trim()) {
    currentTriggerId = sanitizedString(input.triggerId, secrets);
    if (currentTriggerId) {
      collector.add({
        kind: "trigger",
        id: currentTriggerId,
        task: input.task ?? null,
        originKind: origin.kind,
        selfMaintenance: chainSelf || targetSelf,
      });
    }
  }
  const selfMaintenance = chainSelf || targetSelf;
  const sourceTriggerId =
    sanitizedString(input.sourceTrigger?.id, secrets) ??
    sanitizedString(input.sourceRun?.triggerId, secrets) ??
    null;
  const sourceRunId = sanitizedString(input.sourceRun?.id, secrets) ?? null;
  const parentTriggerId =
    sourceTriggerId ??
    (collector.steps.filter((step) => step.kind === "trigger").at(-2)?.id ??
      null);
  return finalizeLineage({
    steps: collector.steps,
    selfMaintenanceRunIds: collector.selfMaintenanceRunIds,
    lineageKind: "trigger",
    selfMaintenance,
    sourceRunId,
    sourceTriggerId,
    parentRunId: sourceRunId,
    parentTriggerId,
  });
}

export function buildRunLineage(input: BuildRunLineageInput): TriggerLineage {
  const secrets = input.knownSecrets ?? [];
  const origin = normalizeOrigin(input.origin, secrets);
  const collector = new StepCollector(secrets);
  const identification = targetSelfMaintenance(
    input.project,
    input.task,
    secrets,
  );
  const targetSelf = identification?.selfMaintenance === true;

  const triggerLineage = normalizeTriggerLineage(
    input.triggerLineage ?? null,
    secrets,
  );
  if (triggerLineage) {
    for (const runId of triggerLineage.selfMaintenanceRunIds)
      collector.selfMaintenanceRunIds.add(runId);
    collector.addStepList(triggerLineage.steps);
  }
  if (input.sourceTrigger) {
    appendSourceTrigger(collector, input.sourceTrigger, secrets);
  }
  if (
    input.triggerId &&
    !collector.steps.some(
      (step) => step.kind === "trigger" && step.id === input.triggerId,
    )
  ) {
    collector.add({
      kind: "trigger",
      id: input.triggerId,
      task: input.sourceRun?.task ?? input.task ?? null,
      originKind: input.sourceTrigger?.origin?.kind ?? null,
      selfMaintenance: triggerLineage?.selfMaintenance === true,
    });
  }

  const sourceRunSelf = input.sourceRun
    ? appendSourceRun(collector, input.sourceRun, secrets, {
        addTriggerPlaceholder: !input.triggerLineage && !input.sourceTrigger,
      })
    : false;
  let chainSelf =
    sourceRunSelf ||
    collector.selfMaintenanceRunIds.size > 0 ||
    triggerLineage?.selfMaintenance === true ||
    (input.sourceTrigger
      ? triggerFactsSelfMaintenance(input.sourceTrigger)
      : false) ||
    origin.selfMaintenance;

  const previousRunStep =
    collector.steps.filter((step) => step.kind === "run").at(-1) ?? null;
  const runId = sanitizedString(input.runId, secrets);
  if (runId) {
    collector.add({
      kind: "run",
      id: runId,
      task: input.task ?? null,
      originKind: origin.kind,
      selfMaintenance: chainSelf || targetSelf,
    });
    if (chainSelf || targetSelf)
      collector.selfMaintenanceRunIds.add(runId);
  }
  const selfMaintenance = chainSelf || targetSelf;
  const sourceRunId = sanitizedString(input.sourceRun?.id, secrets) ?? null;
  const parentRunId = sourceRunId ?? previousRunStep?.id ?? null;
  const triggerSteps = collector.steps.filter(
    (step) => step.kind === "trigger",
  );
  const parentTriggerId =
    triggerSteps.length > 0 ? triggerSteps[triggerSteps.length - 1]!.id : null;
  const sourceTriggerId =
    sanitizedString(input.sourceTrigger?.id, secrets) ??
    sanitizedString(input.sourceRun?.triggerId, secrets) ??
    input.triggerId ??
    parentTriggerId;
  return finalizeLineage({
    steps: collector.steps,
    selfMaintenanceRunIds: collector.selfMaintenanceRunIds,
    lineageKind: input.lineageKind ?? "trigger",
    selfMaintenance,
    sourceRunId,
    sourceTriggerId,
    parentRunId,
    parentTriggerId,
  });
}

export function evaluateTriggerRecursion(
  input: TriggerRecursionInput,
): TriggerRecursionEvaluation {
  const secrets = input.knownSecrets ?? [];
  const identification = identifySelfMaintenanceChange({
    project: input.project,
    task: input.task,
    knownSecrets: secrets,
  });
  const targetSelf = identification.selfMaintenance;
  const origin = normalizeOrigin(input.origin, secrets);
  const lineage =
    input.lineage !== undefined && input.lineage !== null
      ? (normalizeTriggerLineage(input.lineage, secrets) ??
        buildTriggerLineage({
          triggerId: input.triggerId ?? null,
          task: input.task,
          origin,
          sourceRun: input.sourceRun,
          sourceTrigger: input.sourceTrigger,
          project: input.project,
          knownSecrets: secrets,
        }))
      : buildTriggerLineage({
          triggerId: input.triggerId ?? null,
          task: input.task,
          origin,
          sourceRun: input.sourceRun,
          sourceTrigger: input.sourceTrigger,
          project: input.project,
          knownSecrets: secrets,
        });

  const sourceRunSelf = input.sourceRun
    ? runFactsSelfMaintenance(input.sourceRun, secrets)
    : false;
  const sourceTriggerSelf = input.sourceTrigger
    ? triggerFactsSelfMaintenance(input.sourceTrigger)
    : false;
  const lineageRunSelf =
    lineage.selfMaintenanceRunIds.length > 0 ||
    lineage.steps.some((step) => step.kind === "run" && step.selfMaintenance);
  const sourceSelf = sourceRunSelf || sourceTriggerSelf || lineageRunSelf;
  const allowed = !(targetSelf && sourceSelf);
  const reason = allowed ? null : TRIGGER_RECURSION_REASON;
  const normalizedOrigin: TriggerOrigin = {
    ...origin,
    selfMaintenance: origin.selfMaintenance || sourceSelf,
  };
  return {
    allowed,
    reason,
    targetSelfMaintenance: targetSelf,
    sourceSelfMaintenance: sourceSelf,
    selfMaintenance: targetSelf || sourceSelf,
    policy: identification.policy,
    origin: normalizedOrigin,
    lineage: {
      ...lineage,
      selfMaintenance: lineage.selfMaintenance || targetSelf || sourceSelf,
    },
  };
}
