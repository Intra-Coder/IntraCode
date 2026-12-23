import type { CiReport, CiSample } from "@software-factory/core";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

type Flags = Map<string, string | boolean>;

const textOf = (flags: Flags, name: string): string | undefined => {
  const value = flags.get(name);
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

/** Builds the body that opens or closes an experiment, or null. */
export function ciOperation(input: {
  action: string | undefined;
  id: string | undefined;
  flags: Flags;
  actorId: string;
}): Record<string, unknown> | null {
  const { action, flags, actorId } = input;
  if (action !== "open" && action !== "close") return null;
  const need = (name: string) => {
    const value = textOf(flags, name);
    if (!value) throw new Error(`ci ${action} requires --${name}`);
    return value;
  };
  if (action === "close" && !input.id)
    throw new Error("ci close requires EXPERIMENT_ID");
  const file = textOf(flags, "samples-file");
  const ref = textOf(flags, "ref");
  return {
    kind: `${action}-ci-experiment`,
    projectId: need("project"),
    actor: { id: actorId, surface: "cli" },
    input: {
      ...(action === "open"
        ? {
            pipeline: need("pipeline"),
            metric: need("metric"),
            hypothesis: need("hypothesis"),
          }
        : { experimentId: input.id, commit: need("commit") }),
      ...(ref ? { ref } : {}),
      ...(file
        ? { samples: { entries: JSON.parse(readFileSync(file, "utf8")) } }
        : {}),
    },
    ...(flags.has("confirm")
      ? { confirmation: { confirmed: true, by: actorId } }
      : {}),
  };
}

/**
 * Runs a pipeline on this machine and measures it, for projects without
 * GitHub Actions. A line such as `ok   docs 7.5s` counts as one check.
 */
export function measurePipeline(command: string, runs: number): CiSample[] {
  const commit = execFileSync("git", ["rev-parse", "HEAD"], {
    encoding: "utf8",
  }).trim();
  return Array.from({ length: runs }, (_, index) => {
    const startedAt = new Date();
    const from = performance.now();
    const done = spawnSync("sh", ["-c", command], {
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
    const wallSeconds = (performance.now() - from) / 1_000;
    const output = `${done.stdout}\n${done.stderr}`;
    const checks = Object.fromEntries(
      [...output.matchAll(/^(?:ok|FAIL)\s+(\S+)\s+([\d.]+)s\s*$/gm)].map(
        ([, name, seconds]) => [name!, Number(seconds)],
      ),
    );
    const named = Object.keys(checks).length > 0;
    const tests = [...output.matchAll(/^\s*(\d+) pass\s*$/gm)];
    console.error(
      `${index + 1}/${runs} ${done.status === 0 ? "ok" : "FAIL"} ${wallSeconds.toFixed(1)}s`,
    );
    return {
      id: `local:${startedAt.toISOString()}`,
      commit,
      startedAt: startedAt.toISOString(),
      conclusion: done.status === 0 ? "success" : "failure",
      wallSeconds,
      runnerSeconds: named
        ? Object.values(checks).reduce((sum, one) => sum + one, 0)
        : wallSeconds,
      queueSeconds: null,
      setupSeconds: null,
      cacheHit: null,
      checks: named ? checks : { pipeline: wallSeconds },
      tests:
        tests.length > 0
          ? tests.reduce((sum, [, count]) => sum + Number(count), 0)
          : null,
    };
  });
}

const seconds = (value: number | null) =>
  value === null ? "sem medida" : `${value.toFixed(1)}s`;
const percent = (value: number | null) =>
  value === null ? "sem medida" : `${(value * 100).toFixed(0)}%`;

export function formatCiReport(report: CiReport): string {
  return [
    `Execuções: ${report.samples}`,
    `Relógio: ${seconds(report.median.wallSeconds)}, máquina: ${seconds(report.median.runnerSeconds)}, fila: ${seconds(report.median.queueSeconds)}, preparo: ${seconds(report.median.setupSeconds)} (medianas)`,
    `Falhas: ${percent(report.failureRate)}, instáveis: ${percent(report.flakyRate)}, canceladas: ${percent(report.cancelledRate)}, cache: ${percent(report.cacheHitRate)}`,
    ...report.slowestChecks.map(
      ({ name, medianSeconds }) => `Check ${name}: ${seconds(medianSeconds)}`,
    ),
  ].join("\n");
}

export interface CiExperimentView {
  id: string;
  projectId: string;
  pipeline: string;
  metric: string;
  hypothesis: string;
  commit: string | null;
  revertRunId: string | null;
  verdict: { verdict: string; change: number; reasons: string[] } | null;
}

export function formatCiExperiment(experiment: CiExperimentView): string {
  const { verdict } = experiment;
  const state = verdict
    ? `${verdict.verdict === "accepted" ? "aceito" : "recusado"} (${(verdict.change * 100).toFixed(1)}%)`
    : "aberto";
  return [
    `${experiment.id} ${experiment.projectId} ${experiment.pipeline} ${experiment.metric} ${state} ${experiment.hypothesis}`,
    ...(verdict?.reasons ?? []).map((reason) => `  Motivo: ${reason}`),
    ...(experiment.revertRunId
      ? [`  Run que desfaz: ${experiment.revertRunId}`]
      : []),
  ].join("\n");
}
