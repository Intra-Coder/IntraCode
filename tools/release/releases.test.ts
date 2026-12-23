import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  currentCommit,
  ensureEnvFile,
  previousCommit,
  pruneReleases,
  switchTo,
} from "./releases";
import { launchdAgent, systemdUnit } from "./services";

let home: string;
const commit = (digit: number) => String(digit).repeat(40);
const install = (digit: number) => {
  const directory = path.join(home, "releases", commit(digit));
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    path.join(directory, "release.json"),
    JSON.stringify({
      commit: commit(digit),
      installedAt: `2026-12-0${digit}T00:00:00.000Z`,
    }),
  );
};
const links = () => [
  currentCommit(home, "runner"),
  previousCommit(home, "runner"),
];

beforeEach(() => {
  home = mkdtempSync(path.join(os.tmpdir(), "sf-release-"));
  for (const digit of [1, 2, 3, 4, 5, 6]) install(digit);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

test("a rollback goes to the release that worked, not to a broken one", () => {
  switchTo(home, "runner", commit(1));
  expect(links()).toEqual([commit(1), null]);
  switchTo(home, "runner", commit(2));
  expect(links()).toEqual([commit(2), commit(1)]);
  // 3 does not start: both links return to what they were.
  switchTo(home, "runner", commit(3));
  switchTo(home, "runner", commit(2), commit(1));
  expect(links()).toEqual([commit(2), commit(1)]);
  // Installing the same commit again does not lose the way back.
  switchTo(home, "runner", commit(2));
  expect(links()).toEqual([commit(2), commit(1)]);
  expect(() => switchTo(home, "runner", commit(9))).toThrow("not installed");
});

test("cleaning keeps what a role uses and anything that is not a release", () => {
  switchTo(home, "runner", commit(1));
  switchTo(home, "runner", commit(2));
  const unfinished = path.join(home, "releases", "7".repeat(40));
  mkdirSync(unfinished);
  expect(pruneReleases(home).sort()).toEqual([commit(3), commit(4)]);
  for (const kept of [1, 2, 5, 6])
    expect(existsSync(path.join(home, "releases", commit(kept)))).toBe(true);
  expect(existsSync(unfinished)).toBe(true);
});

test("the env file is private and never overwritten", () => {
  const file = path.join(home, "runner.env");
  expect(ensureEnvFile(home, "runner")).toBe(true);
  expect(statSync(file).mode & 0o777).toBe(0o600);
  writeFileSync(file, "FACTORY_RUNNER_ID=meu\n");
  expect(ensureEnvFile(home, "runner")).toBe(false);
  expect(readFileSync(file, "utf8")).toBe("FACTORY_RUNNER_ID=meu\n");
});

test("services point to the env file and escape what is special to them", () => {
  const input = {
    role: "runner" as const,
    home: "/srv/a & b%c",
    bun: "/opt/bun",
    searchPath: "/opt/100%:/bin",
  };
  const unit = systemdUnit(input);
  expect(unit).toContain('"--env-file=/srv/a & b%%c/runner.env"');
  expect(unit).toContain('Environment="PATH=/opt/100%%:/bin"');
  expect(launchdAgent(input)).toContain(
    "<string>--env-file=/srv/a &amp; b%c/runner.env</string>",
  );
  expect(() => systemdUnit({ ...input, home: '/a"b' })).toThrow("unsupported");
});
