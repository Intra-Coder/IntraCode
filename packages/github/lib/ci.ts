import type { CiSample } from "@software-factory/core";

type Json = Record<string, unknown>;

/** Steps that prepare a job instead of checking something. */
const SETUP_STEP =
  /^(set ?up|initialize|pre |post |checkout|cache|restore|install|complete job|run actions\/|run oven-sh\/setup)/i;
/** `::notice title=factory-ci::tests=1355 cache=hit` in any step. */
const ANNOTATION_TITLE = "factory-ci";

const list = (value: unknown): Json[] =>
  Array.isArray(value) ? (value as Json[]) : [];

const seconds = (from: unknown, to: unknown): number => {
  const elapsed = (Date.parse(String(to)) - Date.parse(String(from))) / 1_000;
  return Number.isFinite(elapsed) ? Math.max(0, elapsed) : 0;
};

/** Reads the latest finished executions of one GitHub Actions workflow. */
export async function readWorkflowSamples(
  getJson: (path: string) => Promise<unknown>,
  input: {
    repository: string;
    workflow: string;
    branch: string;
    limit: number;
  },
): Promise<CiSample[]> {
  const base = `/repos/${input.repository}`;
  const query = new URLSearchParams({
    branch: input.branch,
    status: "completed",
    per_page: String(input.limit),
  });
  const found = (await getJson(
    `${base}/actions/workflows/${encodeURIComponent(input.workflow)}/runs?${query}`,
  )) as Json;
  return Promise.all(
    list(found.workflow_runs).map(async (run): Promise<CiSample> => {
      const answer = (await getJson(
        `${base}/actions/runs/${Number(run.id)}/jobs?filter=latest&per_page=100`,
      )) as Json;
      const jobs = list(answer.jobs).filter(
        ({ conclusion }) => conclusion !== "skipped",
      );
      const notes = (
        await Promise.all(
          jobs.map((job) =>
            getJson(`${base}/check-runs/${Number(job.id)}/annotations`),
          ),
        )
      )
        .flatMap(list)
        .filter(({ title }) => title === ANNOTATION_TITLE)
        .map(({ message }) => String(message));
      const tests = notes.flatMap(
        (note) => /\btests=(\d+)/.exec(note)?.[1] ?? [],
      );
      const caches = notes.flatMap(
        (note) => /\bcache=(hit|miss)/.exec(note)?.[1] ?? [],
      );
      const started = jobs.map((job) => Date.parse(String(job.started_at)));
      const ended = jobs.map((job) => Date.parse(String(job.completed_at)));
      const checks = Object.fromEntries(
        jobs.map((job) => [
          String(job.name),
          seconds(job.started_at, job.completed_at),
        ]),
      );
      return {
        id: `${run.id}.${run.run_attempt ?? 1}`,
        commit: String(run.head_sha),
        startedAt: String(run.run_started_at ?? run.created_at),
        conclusion:
          run.conclusion === "success"
            ? "success"
            : run.conclusion === "cancelled"
              ? "cancelled"
              : "failure",
        wallSeconds:
          jobs.length > 0
            ? Math.max(0, Math.max(...ended) - Math.min(...started)) / 1_000
            : 0,
        runnerSeconds: Object.values(checks).reduce((sum, one) => sum + one, 0),
        queueSeconds:
          jobs.length > 0
            ? Math.max(
                ...jobs.map((job) => seconds(job.created_at, job.started_at)),
              )
            : null,
        setupSeconds: jobs
          .flatMap((job) => list(job.steps))
          .filter(({ name }) => SETUP_STEP.test(String(name)))
          .reduce(
            (sum, step) => sum + seconds(step.started_at, step.completed_at),
            0,
          ),
        cacheHit:
          caches.length > 0 ? caches.every((entry) => entry === "hit") : null,
        checks,
        tests:
          tests.length > 0
            ? tests.reduce((sum, count) => sum + Number(count), 0)
            : null,
      };
    }),
  );
}
