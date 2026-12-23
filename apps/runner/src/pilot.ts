/**
 * Runs the pilot's groups, one per two CPUs at a time, each with its own
 * ports, database and directories, and prints the log of every group that failed.
 *
 *   bun apps/runner/src/pilot.ts [GROUP...]    default: every group but `sandbox`, `browse`, `vault`, `qa` and `dispatcher`
 */
import { mkdirSync, openSync, readFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { PILOT_GROUPS, parsePilotGroup, pilotGroupIndex } from "./pilot-groups";

/** Runners of one group use lock ports up to 100 above the group's first. */
const PORTS_PER_GROUP = 200;

const requested = process.argv.slice(2).map(parsePilotGroup);
const groups = requested.length > 0 ? requested : [...PILOT_GROUPS];
const port = Number(process.env.FACTORY_PILOT_PORT ?? 14310);
const lockPort = Number(process.env.FACTORY_PILOT_LOCK_PORT ?? port + 1);
const logs =
  process.env.FACTORY_PILOT_LOG_DIR ??
  join(tmpdir(), `sf-pilot-logs-${process.pid}`);
mkdirSync(logs, { recursive: true });

const startedAt = performance.now();
const seconds = () => ((performance.now() - startedAt) / 1000).toFixed(0);
const queue = [...groups];
const children: ReturnType<typeof Bun.spawn>[] = [];
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    queue.length = 0;
    for (const child of children) child.kill(signal);
  });

const runGroup = async (group: (typeof groups)[number]) => {
  const offset = pilotGroupIndex(group) * PORTS_PER_GROUP;
  const log = join(logs, `${group}.log`);
  const output = openSync(log, "w");
  const child = Bun.spawn(
    [process.execPath, join(import.meta.dir, "pilot.integration.ts"), group],
    {
      env: {
        ...process.env,
        FACTORY_PILOT_PORT: String(port + offset),
        FACTORY_PILOT_LOCK_PORT: String(lockPort + offset),
      },
      stdout: output,
      stderr: output,
    },
  );
  children.push(child);
  const exitCode = await child.exited;
  const text = readFileSync(log, "utf8");
  const durations = text
    .split("\n")
    .filter((line) => line.startsWith("[pilot] "))
    .map((line) => line.slice(8));
  if (exitCode !== 0) console.error(`\n--- ${group} (${log}) ---\n${text}`);
  console.log(
    `${exitCode === 0 ? "PASS:" : "FAIL:"} ${group} at ${seconds()}s (${durations.join(", ")})`,
  );
  return exitCode === 0;
};

// Every group runs a whole Orchestrator, Runner and database load against real
// time limits of a few seconds. Two groups fit in two CPUs, but four groups in
// four virtual CPUs starved each other until a healthy reservation expired.
const cpus = availableParallelism();
const atOnce = Math.min(cpus, Math.max(2, Math.floor(cpus / 2)));
const results: boolean[] = [];
await Promise.all(
  Array.from({ length: atOnce }, async () => {
    for (let group = queue.shift(); group; group = queue.shift())
      results.push(await runGroup(group));
  }),
);

const passed = results.filter(Boolean).length;
console.log(`pilot: ${passed}/${groups.length} groups passed in ${seconds()}s`);
process.exit(passed === groups.length ? 0 : 1);
