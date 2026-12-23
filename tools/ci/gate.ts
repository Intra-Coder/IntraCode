/**
 * Runs the checks of one gate in parallel and prints how long each took. The
 * same command runs on a workstation, before a push and in GitHub Actions.
 *
 *   bun tools/ci/gate.ts fast    types, boundaries and docs
 *   bun tools/ci/gate.ts tests   every test file
 *   bun tools/ci/gate.ts check   fast plus every test (default)
 */
import { appendFileSync } from "node:fs";
import { availableParallelism } from "node:os";

interface Check {
  name: string;
  command: string[];
}

const FAST: Check[] = [
  { name: "typecheck", command: ["bun", "run", "typecheck"] },
  { name: "boundaries", command: ["bun", "run", "lint:boundaries"] },
  { name: "docs", command: ["bun", "run", "docs:check"] },
  { name: "dependencies", command: ["bun", "run", "deps:check"] },
];
const TESTS: Check = {
  name: "tests",
  command: ["bun", "test", `--parallel=${Math.min(4, availableParallelism())}`],
};
const GATES: Record<string, Check[]> = {
  fast: FAST,
  tests: [TESTS],
  check: [...FAST, TESTS],
};

const gate = process.argv[2] ?? "check";
const checks = GATES[gate];
if (!checks) {
  console.error(`unknown gate "${gate}"; use ${Object.keys(GATES).join(" or ")}`);
  process.exit(2);
}

const startedAt = performance.now();
const results = await Promise.all(
  checks.map(async ({ name, command }) => {
    const from = performance.now();
    const child = Bun.spawn(command, { stdout: "pipe", stderr: "pipe" });
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    const seconds = (performance.now() - from) / 1000;
    if (exitCode !== 0) console.error(`\n--- ${name} ---\n${stdout}${stderr}`);
    console.log(`${exitCode === 0 ? "ok  " : "FAIL"} ${name} ${seconds.toFixed(1)}s`);
    return { name, exitCode, seconds };
  }),
);

const wall = (performance.now() - startedAt) / 1000;
const total = results.reduce((sum, result) => sum + result.seconds, 0);
console.log(`${gate} gate: ${wall.toFixed(1)}s wall, ${total.toFixed(1)}s summed`);
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      `| ${gate} gate | result | seconds |`,
      "| --- | --- | --- |",
      ...results.map(
        (result) =>
          `| ${result.name} | ${result.exitCode === 0 ? "ok" : "failed"} | ${result.seconds.toFixed(1)} |`,
      ),
      `| wall clock | | ${wall.toFixed(1)} |`,
      "",
    ].join("\n"),
  );
if (results.some((result) => result.exitCode !== 0)) process.exit(1);
