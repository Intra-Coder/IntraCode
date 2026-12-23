import {
  evaluateRatchetSchedule,
  evaluateRatchetSmallPr,
  type RatchetConfigView,
  type RatchetSmallPrEvaluation,
} from "@software-factory/core";
import type {
  FactoryStore,
  RatchetTriggerResult,
} from "@software-factory/store";
import type { RunRecord } from "@software-factory/store";

export interface RatchetClockTickOutcome extends RatchetTriggerResult {
  projectId: string;
}

export interface RatchetClockTickResult {
  evaluatedAt: string;
  outcomes: RatchetClockTickOutcome[];
}

export async function runRatchetClockTick(
  store: FactoryStore,
  options: {
    now?: Date | string;
    projectId?: string;
    knownSecrets?: readonly (string | null | undefined)[];
  } = {},
): Promise<RatchetClockTickResult> {
  const now = options.now ? new Date(options.now) : new Date();
  if (!Number.isFinite(now.getTime()))
    throw new Error("now must be a valid timestamp");
  const nowIso = now.toISOString();
  const configs: RatchetConfigView[] =
    typeof store.listRatchetConfigs === "function"
      ? await store.listRatchetConfigs({
          ...(options.projectId ? { projectId: options.projectId } : {}),
        })
      : [];
  const outcomes: RatchetClockTickOutcome[] = [];
  for (const config of configs) {
    const schedule = evaluateRatchetSchedule({
      config,
      now: nowIso,
      source: "clock",
    });
    if (!schedule.allowed) {
      outcomes.push({
        projectId: config.projectId,
        status: "skipped",
        reason: schedule.reason,
        selection: null,
        run: null,
        decision: null,
        artifact: null,
      });
      continue;
    }
    if (typeof store.triggerRatchet !== "function") continue;
    const result = await store.triggerRatchet({
      projectId: config.projectId,
      source: "clock",
      now: nowIso,
      knownSecrets: options.knownSecrets,
    });
    outcomes.push({ projectId: config.projectId, ...result });
  }
  return { evaluatedAt: nowIso, outcomes };
}

export async function evaluateRatchetPublicationScope(
  store: FactoryStore,
  run: Pick<RunRecord, "id" | "task" | "projectId">,
  diff: string,
): Promise<RatchetSmallPrEvaluation | null> {
  if (run.task !== "ratchet") return null;
  let allowedPaths: string[] = [];
  let maxFiles = 0;
  let maxChangedLines = 0;
  let configured = false;
  const selection =
    typeof store.getRatchetSelectionForRun === "function"
      ? await store.getRatchetSelectionForRun(run.id)
      : null;
  if (selection?.scope) {
    allowedPaths = selection.scope.paths;
    maxFiles = selection.scope.maxFiles;
    maxChangedLines = selection.scope.maxChangedLines;
    configured =
      Number.isFinite(maxFiles) &&
      maxFiles > 0 &&
      Number.isFinite(maxChangedLines) &&
      maxChangedLines > 0;
  } else if (typeof store.getRatchetConfig === "function") {
    const config = await store.getRatchetConfig(run.projectId);
    if (config) {
      maxFiles = config.maxFiles;
      maxChangedLines = config.maxChangedLines;
      configured = true;
    }
  }
  if (!configured) {
    return {
      ok: false,
      reasons: ["missing-scope"],
      stats: {
        files: [],
        fileCount: 0,
        additions: 0,
        deletions: 0,
        changedLines: 0,
      },
      limits: {
        maxFiles,
        maxChangedLines,
        allowedPaths,
      },
    };
  }
  return evaluateRatchetSmallPr({
    diff,
    maxFiles,
    maxChangedLines,
    allowedPaths,
  });
}
