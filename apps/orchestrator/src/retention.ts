import {
  RETENTION_ITEM_KINDS,
  evaluateRetentionItem,
  isPlainObject,
  redactSensitiveText,
  resolveRetentionPolicy,
  type RetentionEvaluation,
  type RetentionItemFacts,
  type RetentionItemKind,
  type RetentionLifecycle,
  type RetentionPolicy,
  type RetentionStatus,
} from "@software-factory/core";
import path from "node:path";
import type {
  FactoryStore,
  ProjectRecord,
  ProofRecord,
  RetentionCleanupRecord,
  RetentionLocalItemRecord,
  RetentionLocalReportItemInput,
  RunRecord,
  RunReworkRecord,
  RunReviewRecord,
} from "@software-factory/store";

export type RetentionViewStatus = RetentionStatus | "preserved" | "cleaned";

export interface RetentionItemView
  extends Omit<RetentionEvaluation, "status"> {
  status: RetentionViewStatus;
  projectId: string | null;
  runnerId: string | null;
  source: "orchestrator" | "runner";
  artifactKind?: string;
  freedBytes?: number;
  reportedAt?: string;
}

export interface RetentionRunView {
  runId: string;
  projectId: string;
  task: string;
  status: string;
  lifecycle: RetentionLifecycle;
  protected: boolean;
  protectionReasons: string[];
  deliveryPersisted: boolean;
}

export interface RetentionSummary {
  total: number;
  retained: number;
  protected: number;
  expirable: number;
  deferred: number;
  preserved: number;
  cleaned: number;
  approximateBytes: number;
  expirableBytes: number;
  byKind: Array<{
    kind: RetentionItemKind;
    total: number;
    retained: number;
    protected: number;
    expirable: number;
    deferred: number;
    preserved: number;
    cleaned: number;
    approximateBytes: number;
  }>;
}

export interface RetentionProjectView {
  projectId: string;
  name: string;
  policy: RetentionPolicy;
  items: RetentionItemView[];
  summary: RetentionSummary;
}

export interface RetentionView {
  generatedAt: string;
  projects: RetentionProjectView[];
  items: RetentionItemView[];
  runs: RetentionRunView[];
  cleanups: RetentionCleanupRecord[];
  summary: RetentionSummary;
}

export interface RetentionCleanupResult {
  generatedAt: string;
  evaluated: number;
  expired: number;
  cleaned: RetentionCleanupRecord[];
  freedBytes: number;
  deferred: Array<{
    id: string;
    kind: RetentionItemKind;
    runId: string | null;
    projectId: string | null;
    reason: string;
    reasons: string[];
  }>;
  protected: Array<{
    id: string;
    kind: RetentionItemKind;
    runId: string | null;
    projectId: string | null;
    reason: string;
    reasons: string[];
  }>;
}

const ACTIVE_STATUSES = new Set(["queued", "assigned", "running"]);

function toIsoTimestamp(value: unknown): string | null {
  if (value instanceof Date)
    return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
  }
  return null;
}

interface RunRetentionFacts {
  lifecycle: RetentionLifecycle;
  deliveryPersisted: boolean;
  protected: boolean;
  protectionReasons: string[];
}

export interface RetentionSnapshot {
  projects: ProjectRecord[];
  runs: RunRecord[];
  reviews: RunReviewRecord[];
  reworks: RunReworkRecord[];
  proofs: ProofRecord[];
  grants: Array<{ runId: string; type: string; data: Record<string, unknown>; createdAt: string }>;
  localItems: RetentionLocalItemRecord[];
  cleanups: RetentionCleanupRecord[];
}

function classifyRuns(
  snapshot: Pick<RetentionSnapshot, "runs" | "reviews" | "reworks" | "proofs" | "grants">,
  artifacts: Array<{ runId: string; kind: string; verified: boolean }>,
  policyByProject: Map<string, RetentionPolicy>,
  defaultPolicy: RetentionPolicy,
  now: Date,
): {
  facts: Map<string, RunRetentionFacts>;
  runs: RetentionRunView[];
} {
  const runsById = new Map(snapshot.runs.map((run) => [run.id, run]));
  const pendingReviewRuns = new Set<string>();
  for (const review of snapshot.reviews) {
    const worker = runsById.get(review.reviewRunId);
    const pending =
      review.status === "scheduled" ||
      (worker !== undefined && ACTIVE_STATUSES.has(worker.status));
    if (!pending) continue;
    pendingReviewRuns.add(review.reviewRunId);
    pendingReviewRuns.add(review.sourceRunId);
  }
  const pendingReworkRuns = new Set<string>();
  for (const rework of snapshot.reworks) {
    const worker = rework.reworkRunId
      ? runsById.get(rework.reworkRunId)
      : undefined;
    const pending =
      rework.status === "scheduled" ||
      (worker !== undefined && ACTIVE_STATUSES.has(worker.status));
    if (!pending) continue;
    pendingReworkRuns.add(rework.sourceRunId);
    pendingReworkRuns.add(rework.reviewRunId);
    pendingReworkRuns.add(rework.branchOwnerRunId);
    if (rework.reworkRunId) pendingReworkRuns.add(rework.reworkRunId);
  }
  const activeIntegrationProjects = new Set<string>();
  for (const run of snapshot.runs) {
    if (
      run.task === "integration-validation" &&
      ACTIVE_STATUSES.has(run.status)
    ) {
      activeIntegrationProjects.add(run.projectId);
    }
  }
  const accepted = new Set<string>();
  const integrationGranted = new Set<string>();
  for (const grant of snapshot.grants) {
    if (grant.type === "acceptance.granted") accepted.add(grant.runId);
    if (grant.type === "integration.granted") integrationGranted.add(grant.runId);
  }
  const proofKindsByRun = new Map<string, Set<string>>();
  for (const proof of snapshot.proofs) {
    const kinds = proofKindsByRun.get(proof.runId) ?? new Set<string>();
    kinds.add(proof.kind);
    proofKindsByRun.set(proof.runId, kinds);
  }
  const artifactKindsByRun = new Map<string, Set<string>>();
  for (const artifact of artifacts) {
    if (!artifact.verified) continue;
    const kinds = artifactKindsByRun.get(artifact.runId) ?? new Set<string>();
    kinds.add(artifact.kind);
    artifactKindsByRun.set(artifact.runId, kinds);
  }

  const facts = new Map<string, RunRetentionFacts>();
  const runs: RetentionRunView[] = [];
  for (const run of snapshot.runs) {
    let lifecycle: RetentionLifecycle;
    if (ACTIVE_STATUSES.has(run.status)) lifecycle = "active";
    else if (pendingReviewRuns.has(run.id) || pendingReworkRuns.has(run.id))
      lifecycle = "in-review";
    else if (
      activeIntegrationProjects.has(run.projectId) ||
      (integrationGranted.has(run.id) && !accepted.has(run.id))
    )
      lifecycle = "in-integration";
    else if (accepted.has(run.id)) lifecycle = "accepted";
    else if (["blocked", "succeeded", "failed", "cancelled", "expired"].includes(run.status))
      lifecycle = "terminal";
    else lifecycle = "unknown";

    const artifactKinds = artifactKindsByRun.get(run.id) ?? new Set<string>();
    const proofKinds = proofKindsByRun.get(run.id) ?? new Set<string>();
    const deliveryPersisted =
      accepted.has(run.id) ||
      proofKinds.has("delivery") ||
      (run.status === "succeeded" &&
        artifactKinds.has("report") &&
        artifactKinds.has("run-summary"));

    const evaluation = evaluateRetentionItem(
      {
        id: run.id,
        kind: "run-result",
        runId: run.id,
        owner: "factory",
        createdAt: toIsoTimestamp(run.finishedAt ?? run.createdAt),
        activeConsumers: 0,
        lifecycle,
        deliveryPersisted,
        changesPresent: false,
      },
      policyByProject.get(run.projectId) ?? defaultPolicy,
      { now },
    );
    const protectionReasons = evaluation.protectedReasons;
    facts.set(run.id, {
      lifecycle,
      deliveryPersisted,
      protected: evaluation.protected,
      protectionReasons,
    });
    runs.push({
      runId: run.id,
      projectId: run.projectId,
      task: run.task,
      status: run.status,
      lifecycle,
      protected: evaluation.protected,
      protectionReasons,
      deliveryPersisted,
    });
  }
  return { facts, runs };
}

function summarizeItems(
  items: readonly RetentionItemView[],
): RetentionSummary {
  const byKind = RETENTION_ITEM_KINDS.map((kind) => {
    const matching = items.filter((item) => item.kind === kind);
    return {
      kind,
      total: matching.length,
      retained: matching.filter((item) => item.status === "retained").length,
      protected: matching.filter((item) => item.status === "protected").length,
      expirable: matching.filter((item) => item.status === "expirable").length,
      deferred: matching.filter((item) => item.status === "deferred").length,
      preserved: matching.filter((item) => item.status === "preserved").length,
      cleaned: matching.filter((item) => item.status === "cleaned").length,
      approximateBytes: matching.reduce(
        (total, item) => total + item.approximateBytes,
        0,
      ),
    };
  });
  return {
    total: items.length,
    retained: items.filter((item) => item.status === "retained").length,
    protected: items.filter((item) => item.status === "protected").length,
    expirable: items.filter((item) => item.status === "expirable").length,
    deferred: items.filter((item) => item.status === "deferred").length,
    preserved: items.filter((item) => item.status === "preserved").length,
    cleaned: items.filter((item) => item.status === "cleaned").length,
    approximateBytes: items.reduce(
      (total, item) => total + item.approximateBytes,
      0,
    ),
    expirableBytes: items
      .filter((item) => item.status === "expirable")
      .reduce((total, item) => total + item.approximateBytes, 0),
    byKind,
  };
}

async function loadSnapshot(
  store: FactoryStore,
  projectId?: string,
): Promise<RetentionSnapshot> {
  const projects: ProjectRecord[] = [];
  if (typeof store.listProjects === "function") {
    if (projectId && typeof store.getProject === "function") {
      const project = await store.getProject(projectId);
      if (project) projects.push(project);
    } else {
      projects.push(...(await store.listProjects()));
    }
  }
  const runs =
    typeof store.listRetentionRuns === "function"
      ? await store.listRetentionRuns(projectId)
      : [];
  const reviews =
    typeof store.listRunReviews === "function" ? await store.listRunReviews() : [];
  const reworks =
    typeof store.listRunReworks === "function" ? await store.listRunReworks() : [];
  const proofs =
    typeof store.listProofs === "function"
      ? await store.listProofs(projectId ? { projectId } : {})
      : [];
  const grants =
    typeof store.listRetentionGrantEvents === "function"
      ? await store.listRetentionGrantEvents(projectId)
      : [];
  const localItems =
    typeof store.listRetentionLocalItems === "function"
      ? await store.listRetentionLocalItems(projectId ? { projectId } : {})
      : [];
  const cleanups =
    typeof store.listRetentionCleanups === "function"
      ? await store.listRetentionCleanups(projectId ? { projectId } : {})
      : [];
  return { projects, runs, reviews, reworks, proofs, grants, localItems, cleanups };
}

const LOCAL_ITEM_STATUSES = new Set<string>([
  "retained",
  "protected",
  "expirable",
  "deferred",
  "preserved",
  "cleaned",
]);

function localItemView(
  item: RetentionLocalItemRecord,
  policy: RetentionPolicy | null,
  lifecycle: RetentionLifecycle = "unknown",
): RetentionItemView {
  const ttlSeconds =
    item.ttlSeconds ??
    (policy ? policy.ttlSeconds[item.itemKind] : null) ??
    0;
  const createdMs = item.createdAt ? Date.parse(item.createdAt) : Number.NaN;
  const expiresAt =
    Number.isFinite(createdMs) && Number.isFinite(ttlSeconds)
      ? new Date(createdMs + ttlSeconds * 1000).toISOString()
      : null;
  const status: RetentionViewStatus = LOCAL_ITEM_STATUSES.has(item.status)
    ? (item.status as RetentionViewStatus)
    : "preserved";
  const reasons = item.reasons.length > 0 ? item.reasons : [item.status];
  return {
    id: item.itemId,
    kind: item.itemKind,
    runId: item.runId,
    owner: item.owner,
    shared: item.shared,
    createdAt: item.createdAt,
    approximateBytes: item.approximateBytes,
    ageSeconds: item.ageSeconds,
    ttlSeconds,
    expiresAt,
    expired: item.expired,
    lifecycle,
    protected: item.protected || status === "protected" || status === "preserved",
    protectedReasons:
      item.protected || status === "protected" || status === "preserved"
        ? reasons
        : [],
    cleanupCandidate: status === "expirable",
    cleanupAllowed: status === "expirable",
    cleanupReasons: status === "deferred" ? reasons : [],
    reasons,
    status,
    reason: reasons[0] ?? item.status,
    projectId: item.projectId,
    runnerId: item.runnerId,
    source: "runner",
    freedBytes: item.freedBytes,
    reportedAt: item.reportedAt,
  };
}

export async function loadRetentionView(
  store: FactoryStore,
  options: {
    projectId?: string;
    now?: Date | string;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<RetentionView> {
  const now =
    options.now !== undefined
      ? options.now instanceof Date
        ? options.now
        : new Date(options.now)
      : new Date();
  const snapshot = await loadSnapshot(store, options.projectId);
  const artifacts =
    typeof store.listRetentionArtifacts === "function"
      ? await store.listRetentionArtifacts(options.projectId)
      : [];
  const projectById = new Map(snapshot.projects.map((project) => [project.id, project]));
  const policyByProject = new Map<string, RetentionPolicy>();
  for (const project of snapshot.projects) {
    policyByProject.set(project.id, resolveRetentionPolicy(project.policy));
  }
  const defaultPolicy = resolveRetentionPolicy({});
  const { facts: factsByRun, runs: runViews } = classifyRuns(
    snapshot,
    artifacts,
    policyByProject,
    defaultPolicy,
    now,
  );
  const runsById = new Map(snapshot.runs.map((run) => [run.id, run]));

  const items: RetentionItemView[] = [];
  for (const artifact of artifacts) {
    const project = projectById.get(artifact.projectId);
    if (!project) continue;
    const policy = policyByProject.get(project.id) ?? defaultPolicy;
    const run = runsById.get(artifact.runId);
    const entryFacts = factsByRun.get(artifact.runId) ?? {
      lifecycle: "unknown" as RetentionLifecycle,
      deliveryPersisted: false,
      protected: true,
      protectionReasons: ["run lifecycle is unknown"],
    };
    const activeConsumers =
      entryFacts.lifecycle === "active" ||
      entryFacts.lifecycle === "in-review" ||
      entryFacts.lifecycle === "in-integration"
        ? 1
        : 0;
    const facts: RetentionItemFacts = {
      id: artifact.id,
      kind: "artifact",
      runId: artifact.runId,
      owner: run ? "factory" : "unknown",
      shared: false,
      createdAt: artifact.createdAt,
      activeConsumers,
      lifecycle: run ? entryFacts.lifecycle : "unknown",
      deliveryPersisted: entryFacts.deliveryPersisted,
      changesPresent: false,
      approximateBytes: artifact.bytes,
    };
    const evaluation = evaluateRetentionItem(facts, policy, { now });
    items.push({
      ...evaluation,
      projectId: project.id,
      runnerId: null,
      source: "orchestrator",
      artifactKind: artifact.kind,
    });
  }

  for (const run of snapshot.runs) {
    if (run.result === null || run.result === undefined) continue;
    if (
      isPlainObject(run.result) &&
      Object.keys(run.result).length > 0 &&
      Object.keys(run.result).every((key) => key === "failure")
    )
      continue;
    const project = projectById.get(run.projectId);
    if (!project) continue;
    const policy = policyByProject.get(project.id) ?? defaultPolicy;
    const entryFacts = factsByRun.get(run.id) ?? {
      lifecycle: "unknown" as RetentionLifecycle,
      deliveryPersisted: false,
      protected: true,
      protectionReasons: ["run lifecycle is unknown"],
    };
    const activeConsumers =
      entryFacts.lifecycle === "active" ||
      entryFacts.lifecycle === "in-review" ||
      entryFacts.lifecycle === "in-integration"
        ? 1
        : 0;
    const serialized = JSON.stringify(run.result) ?? "";
    const facts: RetentionItemFacts = {
      id: run.id,
      kind: "run-result",
      runId: run.id,
      owner: "factory",
      shared: false,
      createdAt: toIsoTimestamp(run.finishedAt ?? run.createdAt),
      activeConsumers,
      lifecycle: entryFacts.lifecycle,
      deliveryPersisted: entryFacts.deliveryPersisted,
      changesPresent: false,
      approximateBytes: Buffer.byteLength(serialized, "utf8"),
    };
    const evaluation = evaluateRetentionItem(facts, policy, { now });
    items.push({
      ...evaluation,
      projectId: project.id,
      runnerId: null,
      source: "orchestrator",
    });
  }

  for (const local of snapshot.localItems) {
    const policy = local.projectId
      ? (policyByProject.get(local.projectId) ?? defaultPolicy)
      : null;
    const runFacts = local.runId ? factsByRun.get(local.runId) : undefined;
    items.push(localItemView(local, policy, runFacts?.lifecycle ?? "unknown"));
  }

  const projects: RetentionProjectView[] = snapshot.projects.map((project) => {
    const projectItems = items.filter(
      (item) => item.projectId === project.id,
    );
    return {
      projectId: project.id,
      name: project.name,
      policy: policyByProject.get(project.id) ?? defaultPolicy,
      items: projectItems,
      summary: summarizeItems(projectItems),
    };
  });

  const cleanups = snapshot.cleanups;
  const summary = summarizeItems(items);
  return {
    generatedAt: now.toISOString(),
    projects,
    items,
    runs: runViews,
    cleanups,
    summary: {
      ...summary,
      byKind: summary.byKind,
    },
  };
}

export async function runRetentionCleanup(
  store: FactoryStore,
  options: {
    projectId?: string;
    now?: Date | string;
    env?: Record<string, string | undefined>;
  } = {},
): Promise<RetentionCleanupResult> {
  const view = await loadRetentionView(store, options);
  const now = new Date(view.generatedAt);
  let expired = 0;
  const cleaned: RetentionCleanupRecord[] = [];
  let freedBytes = 0;
  const orchestratorItems = view.items.filter(
    (item) => item.source === "orchestrator",
  );
  for (const item of orchestratorItems) {
    const blockedByLifecycle =
      item.lifecycle === "active" ||
      item.lifecycle === "in-review" ||
      item.lifecycle === "in-integration" ||
      item.lifecycle === "unknown";
    if (
      item.owner === "factory" &&
      !item.shared &&
      item.expired &&
      !item.protected &&
      !blockedByLifecycle &&
      typeof store.recordRetentionExpiration === "function"
    ) {
      const inserted = await store.recordRetentionExpiration({
        projectId: item.projectId,
        runId: item.runId,
        itemKind: item.kind,
        itemId: item.id,
        ttlSeconds: item.ttlSeconds,
        ageSeconds: item.ageSeconds,
        expiresAt: item.expiresAt,
        reason: `retention expired (ttl ${item.ttlSeconds}s, age ${
          item.ageSeconds ?? "unknown"
        }s)`,
      });
      if (inserted) expired += 1;
    }
    if (!item.cleanupCandidate || !item.projectId || !item.runId) continue;
    if (item.kind === "artifact") {
      if (typeof store.cleanRetentionArtifact !== "function") continue;
      const result = await store.cleanRetentionArtifact({
        artifactId: item.id,
        projectId: item.projectId,
        runId: item.runId,
        reason: item.reason,
      });
      if (result.record) {
        cleaned.push(result.record);
        freedBytes += result.freedBytes;
      }
    } else if (item.kind === "run-result") {
      if (typeof store.cleanRetentionRunResult !== "function") continue;
      const result = await store.cleanRetentionRunResult({
        runId: item.runId,
        projectId: item.projectId,
        reason: item.reason,
      });
      if (result.record) {
        cleaned.push(result.record);
        freedBytes += result.freedBytes;
      }
    }
  }
  const projectId = options.projectId;
  return {
    generatedAt: now.toISOString(),
    evaluated: orchestratorItems.length,
    expired,
    cleaned,
    freedBytes,
    deferred: orchestratorItems
      .filter((item) => item.status === "deferred")
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        runId: item.runId,
        projectId: item.projectId ?? projectId ?? null,
        reason: item.reason,
        reasons: item.reasons,
      })),
    protected: orchestratorItems
      .filter((item) => item.status === "protected")
      .map((item) => ({
        id: item.id,
        kind: item.kind,
        runId: item.runId,
        projectId: item.projectId ?? projectId ?? null,
        reason: item.reason,
        reasons: item.reasons,
      })),
  };
}

const REPORT_STATUSES = new Set([
  "retained",
  "protected",
  "expirable",
  "deferred",
  "cleaned",
  "preserved",
]);

export interface ParsedRetentionReport {
  runnerId: string;
  items: RetentionLocalReportItemInput[];
}

export function parseRetentionReport(
  raw: unknown,
  env: Record<string, string | undefined> = {},
): { ok: true; report: ParsedRetentionReport } | { ok: false; error: string } {
  if (!isPlainObject(raw)) return { ok: false, error: "report must be an object" };
  if (typeof raw.runnerId !== "string" || !raw.runnerId.trim())
    return { ok: false, error: "runnerId must be a non-empty string" };
  if (!Array.isArray(raw.items))
    return { ok: false, error: "items must be an array" };
  if (raw.items.length > 1000)
    return { ok: false, error: "too many retention items" };
  const secrets = [env.FACTORY_GITHUB_TOKEN];
  const cleanString = (value: string, max = 500) =>
    redactSensitiveText(value, secrets).slice(0, max);
  const UUID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const LOCAL_KINDS = new Set<string>(["recovery-copy", "recovery-area"]);
  const safeItemId = (value: string): boolean => {
    if (!value || value.length > 512) return false;
    if (value.startsWith("/") || value.includes("\\")) return false;
    if (path.isAbsolute(value)) return false;
    return value
      .split("/")
      .every((segment) => segment !== "" && segment !== "." && segment !== "..");
  };
  const cleanReasons = (value: unknown): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string"))
      return [];
    return value.slice(0, 50).map((entry) => cleanString(entry as string));
  };
  const items: RetentionLocalReportItemInput[] = [];
  const seenItemIds = new Set<string>();
  for (const [index, entry] of raw.items.entries()) {
    if (!isPlainObject(entry))
      return { ok: false, error: `items[${index}] must be an object` };
    const itemId =
      typeof entry.itemId === "string" ? entry.itemId.trim() : "";
    if (!safeItemId(itemId))
      return { ok: false, error: `items[${index}].itemId is invalid` };
    if (seenItemIds.has(itemId))
      return { ok: false, error: `items[${index}].itemId is duplicated` };
    seenItemIds.add(itemId);
    if (
      typeof entry.itemKind !== "string" ||
      !(RETENTION_ITEM_KINDS as readonly string[]).includes(entry.itemKind) ||
      !LOCAL_KINDS.has(entry.itemKind)
    )
      return { ok: false, error: `items[${index}].itemKind is invalid` };
    if (typeof entry.status !== "string" || !REPORT_STATUSES.has(entry.status))
      return { ok: false, error: `items[${index}].status is invalid` };
    if (
      entry.projectId !== undefined &&
      entry.projectId !== null &&
      (typeof entry.projectId !== "string" ||
        !entry.projectId.trim() ||
        entry.projectId.length > 128 ||
        /[\s\x00-\x1f\x7f]/.test(entry.projectId))
    )
      return { ok: false, error: `items[${index}].projectId is invalid` };
    if (entry.runId !== undefined && entry.runId !== null) {
      if (typeof entry.runId !== "string" || !UUID_RE.test(entry.runId))
        return { ok: false, error: `items[${index}].runId is invalid` };
    }
    const finite = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) && value >= 0
        ? value
        : null;
    if (
      entry.approximateBytes !== undefined &&
      finite(entry.approximateBytes) === null
    )
      return { ok: false, error: `items[${index}].approximateBytes is invalid` };
    if (entry.freedBytes !== undefined && finite(entry.freedBytes) === null)
      return { ok: false, error: `items[${index}].freedBytes is invalid` };
    items.push({
      itemId,
      itemKind: entry.itemKind as RetentionItemKind,
      projectId: typeof entry.projectId === "string" ? entry.projectId.trim() : null,
      runId: typeof entry.runId === "string" ? entry.runId : null,
      owner: entry.owner === "unknown" ? "unknown" : "factory",
      shared: entry.shared === true,
      status: entry.status,
      expired: entry.expired === true,
      protected: entry.protected === true,
      approximateBytes: finite(entry.approximateBytes) ?? 0,
      freedBytes: finite(entry.freedBytes) ?? 0,
      ttlSeconds: finite(entry.ttlSeconds),
      ageSeconds: finite(entry.ageSeconds),
      createdAt:
        typeof entry.createdAt === "string" ? entry.createdAt : null,
      reasons: cleanReasons(entry.reasons),
      reason:
        typeof entry.reason === "string" ? cleanString(entry.reason) : null,
    });
  }
  return { ok: true, report: { runnerId: raw.runnerId.trim(), items } };
}
