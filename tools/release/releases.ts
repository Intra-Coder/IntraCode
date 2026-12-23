import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseEnv } from "node:util";
import { type Role, ROLES } from "./services";

const KEEP_UNUSED = 2;

export interface Release {
  commit: string;
  installedAt: string;
}

const run = (command: string, args: string[], cwd: string) =>
  execFileSync(command, args, { cwd, stdio: ["ignore", "ignore", "inherit"] });
const releasePath = (home: string, commit: string) =>
  path.join(home, "releases", commit);

function linkedCommit(link: string): string | null {
  try {
    return path.basename(readlinkSync(link));
  } catch {
    return null;
  }
}

export const currentCommit = (home: string, role: Role) =>
  linkedCommit(path.join(home, role));
export const previousCommit = (home: string, role: Role) =>
  linkedCommit(path.join(home, `${role}.previous`));

/**
 * Installs one commit in its own directory, without Git metadata. It only
 * gets its final name when complete, so a link never points to half a build.
 */
export function buildRelease(input: {
  home: string;
  source: string;
  ref: string;
  bun: string;
}): string {
  const commit = execFileSync(
    "git",
    ["rev-parse", "--verify", "--end-of-options", `${input.ref}^{commit}`],
    { cwd: input.source, encoding: "utf8" },
  ).trim();
  const target = releasePath(input.home, commit);
  if (existsSync(target)) return commit;
  const staging = path.join(input.home, "releases", `.building-${commit}`);
  rmSync(staging, { recursive: true, force: true });
  mkdirSync(staging, { recursive: true, mode: 0o700 });
  const archive = `${staging}.tar`;
  try {
    run("git", ["archive", `--output=${archive}`, commit], input.source);
    run("tar", ["-xf", archive, "-C", staging], input.home);
  } finally {
    rmSync(archive, { force: true });
  }
  run(input.bun, ["install", "--frozen-lockfile"], staging);
  run(input.bun, ["run", "web:build"], staging);
  const release: Release = { commit, installedAt: new Date().toISOString() };
  writeFileSync(path.join(staging, "release.json"), JSON.stringify(release));
  renameSync(staging, target);
  return commit;
}

/**
 * Points the role at a commit. `previous` is where a rollback goes: normally
 * the commit being replaced, but never a release that failed to start.
 */
export function switchTo(
  home: string,
  role: Role,
  commit: string,
  previous = currentCommit(home, role),
): void {
  if (!existsSync(path.join(releasePath(home, commit), "release.json")))
    throw new Error(`release ${commit} is not installed`);
  const point = (name: string, to: string) => {
    const temporary = path.join(home, `.${name}.${process.pid}`);
    rmSync(temporary, { force: true });
    symlinkSync(path.join("releases", to), temporary);
    renameSync(temporary, path.join(home, name));
  };
  if (previous === null)
    rmSync(path.join(home, `${role}.previous`), { force: true });
  else if (previous !== commit) point(`${role}.previous`, previous);
  point(role, commit);
}

/** Removes builds that no role uses, except the most recent ones. */
export function pruneReleases(home: string): string[] {
  const used = new Set(
    ROLES.flatMap((role) => [
      currentCommit(home, role),
      previousCommit(home, role),
    ]),
  );
  const unused = readdirSync(path.join(home, "releases"))
    .filter((name) => /^[0-9a-f]{40}$/.test(name) && !used.has(name))
    .flatMap((commit) => {
      const file = path.join(releasePath(home, commit), "release.json");
      if (!existsSync(file)) return [];
      return [JSON.parse(readFileSync(file, "utf8")) as Release];
    })
    .sort((left, right) => (left.installedAt < right.installedAt ? 1 : -1))
    .slice(KEEP_UNUSED)
    .map(({ commit }) => commit);
  for (const commit of unused)
    rmSync(releasePath(home, commit), { recursive: true });
  return unused;
}

const ENV_TEMPLATE: Record<Role, (home: string) => string> = {
  orchestrator:
    () => `# Read by the Orchestrator only. See docs/reference/environment.md.
FACTORY_DATABASE_URL=postgres:///software_factory?host=${process.platform === "darwin" ? "/tmp" : "/var/run/postgresql"}
PORT=4310
`,
  runner: (
    home,
  ) => `# Read by the Runner only. See docs/reference/environment.md.
FACTORY_ORCHESTRATOR_URL=http://127.0.0.1:4310
FACTORY_RUNNER_ID=${os.hostname().split(".")[0]!.toLowerCase()}
FACTORY_WORKSPACE_ROOT=${path.join(home, "runtime")}
# In another machine of the Tailnet, use the HTTPS address and a token file:
# FACTORY_ACCESS_TOKEN_FILE=${path.join(home, "runner.token")}
`,
};

/** Creates the role's env file once. It is never overwritten. */
export function ensureEnvFile(home: string, role: Role): boolean {
  const file = path.join(home, `${role}.env`);
  if (existsSync(file)) return false;
  writeFileSync(file, ENV_TEMPLATE[role](home), { mode: 0o600, flag: "wx" });
  return true;
}

export const readEnvFile = (home: string, role: Role) =>
  parseEnv(readFileSync(path.join(home, `${role}.env`), "utf8"));

/**
 * Dumps the database before an upgrade. The connection goes in variables,
 * because arguments are visible to every process of the machine.
 */
export function backupDatabase(home: string, now = new Date()): string {
  const url = new URL(
    readEnvFile(home, "orchestrator").FACTORY_DATABASE_URL ??
      "postgres:///software_factory?host=/tmp",
  );
  const directory = path.join(home, "backups");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const file = path.join(
    directory,
    `${now.toISOString().replaceAll(/[:.]/g, "-")}.dump`,
  );
  const connection = {
    PGHOST: url.searchParams.get("host") ?? url.hostname,
    PGPORT: url.port,
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
  };
  const { status, error, stderr } = spawnSync(
    "pg_dump",
    ["--format=custom", `--file=${file}`],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        ...Object.fromEntries(
          Object.entries(connection).filter(([, value]) => value),
        ),
      },
    },
  );
  if (status !== 0) {
    rmSync(file, { force: true });
    throw new Error(
      `database backup failed: ${error?.message ?? stderr.trim()}`,
    );
  }
  return file;
}
