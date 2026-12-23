import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  backupDatabase,
  buildRelease,
  currentCommit,
  ensureEnvFile,
  previousCommit,
  pruneReleases,
  readEnvFile,
  switchTo,
} from "./releases";
import {
  launchdAgent,
  launchdLabel,
  logFile,
  type Role,
  ROLES,
  serviceName,
  startCommand,
  systemdUnit,
} from "./services";

const USAGE = `Installs a commit of IntraCode apart from any checkout, and goes back to the previous one.

  bun run release install  --role orchestrator|runner [--ref REF] [--home DIR] [--service systemd|launchd|none]
  bun run release rollback --role orchestrator|runner [--home DIR] [--service systemd|launchd|none]
  bun run release status   [--home DIR]`;
const HEALTH_TIMEOUT_MS = 45_000;

type Manager = "systemd" | "launchd" | "none";

function command(name: string, args: string[], allowFailure = false): boolean {
  const { status, error } = spawnSync(name, args, { stdio: "inherit" });
  if (status === 0) return true;
  if (allowFailure) return false;
  throw new Error(
    `${name} ${args[0]} failed${error ? `: ${error.message}` : ""}`,
  );
}

function writeService(manager: Manager, home: string, role: Role): void {
  const input = {
    role,
    home,
    bun: process.execPath,
    searchPath: process.env.PATH ?? "/usr/bin:/bin",
  };
  if (manager === "systemd") {
    const directory = path.join(os.homedir(), ".config/systemd/user");
    mkdirSync(directory, { recursive: true });
    const file = path.join(directory, `${serviceName(role)}.service`);
    writeFileSync(file, systemdUnit(input), { mode: 0o644 });
  } else if (manager === "launchd") {
    mkdirSync(path.join(home, "logs"), { recursive: true, mode: 0o700 });
    writeFileSync(launchdFile(role), launchdAgent(input), { mode: 0o644 });
  }
}

const launchdFile = (role: Role) =>
  path.join(
    os.homedir(),
    "Library/LaunchAgents",
    `${launchdLabel(role)}.plist`,
  );

function restart(manager: Manager, role: Role): void {
  if (manager === "systemd") {
    const unit = `${serviceName(role)}.service`;
    command("systemctl", ["--user", "daemon-reload"]);
    command("systemctl", ["--user", "enable", unit]);
    command("systemctl", ["--user", "reset-failed", unit], true);
    command("systemctl", ["--user", "restart", unit]);
  } else if (manager === "launchd") {
    const domain = `gui/${process.getuid!()}`;
    command("launchctl", ["bootout", `${domain}/${launchdLabel(role)}`], true);
    command("launchctl", ["bootstrap", domain, launchdFile(role)]);
  }
}

function showLog(manager: Manager, home: string, role: Role): void {
  if (manager === "systemd")
    command(
      "journalctl",
      ["--user", "--no-pager", "-n", "20", "-u", serviceName(role)],
      true,
    );
  else command("tail", ["-n", "20", logFile(home, role)], true);
}

const portIsOpen = (port: number) =>
  new Promise<boolean>((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });

/** The Orchestrator names its commit; the Runner holds its lock port. */
async function isServing(
  home: string,
  role: Role,
  commit: string,
): Promise<boolean> {
  const env = readEnvFile(home, role);
  if (role === "runner")
    return portIsOpen(Number(env.FACTORY_LOCK_PORT ?? 4311));
  try {
    const host = env.FACTORY_BIND_HOST ?? "127.0.0.1";
    const response = await fetch(
      `http://${host.includes(":") ? `[${host}]` : host}:${env.PORT ?? 4310}/health`,
    );
    const health = (await response.json()) as { release?: string | null };
    return response.ok && health.release === commit;
  } catch {
    return false;
  }
}

async function start(
  manager: Manager,
  home: string,
  role: Role,
  commit: string,
): Promise<boolean> {
  restart(manager, role);
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  // Two answers in a row: a process that dies right after start is not up.
  for (let answers = 0; Date.now() < deadline;) {
    answers = (await isServing(home, role, commit)) ? answers + 1 : 0;
    if (answers === 2) return true;
    await Bun.sleep(1_000);
  }
  return false;
}

async function activate(
  manager: Manager,
  home: string,
  role: Role,
  commit: string,
): Promise<void> {
  const before = currentCommit(home, role);
  const previous = previousCommit(home, role);
  switchTo(home, role, commit);
  writeService(manager, home, role);
  if (manager === "none") {
    const input = { role, home, bun: process.execPath, searchPath: "" };
    console.log(`Start it with:\n  ${startCommand(input).join(" ")}`);
    return;
  }
  let started = false;
  try {
    started = await start(manager, home, role, commit);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
  }
  if (started) return;
  showLog(manager, home, role);
  if (!before || before === commit) throw new Error(`${role} did not start`);
  switchTo(home, role, before, previous);
  const restored = await start(manager, home, role, before);
  throw new Error(
    `${role} ${commit.slice(0, 12)} did not start; ${before.slice(0, 12)} is ${restored ? "running again" : "back in place but not running"}`,
  );
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      role: { type: "string" },
      ref: { type: "string", default: "HEAD" },
      home: {
        type: "string",
        default: path.join(os.homedir(), ".software-factory"),
      },
      service: {
        type: "string",
        default: process.platform === "darwin" ? "launchd" : "systemd",
      },
    },
  });
  const [action] = positionals;
  const home = path.resolve(values.home);
  if (action === "status") {
    for (const role of ROLES) {
      const commit = currentCommit(home, role);
      if (commit)
        console.log(
          `${role}  ${commit}  ${(await isServing(home, role, commit)) ? "serving" : "not serving"}  previous ${previousCommit(home, role) ?? "none"}`,
        );
    }
    return;
  }
  const role = ROLES.find((name) => name === values.role);
  const manager = (["systemd", "launchd", "none"] as const).find(
    (name) => name === values.service,
  );
  if (!role || !manager || (action !== "install" && action !== "rollback"))
    throw new Error(USAGE);
  mkdirSync(path.join(home, "releases"), { recursive: true, mode: 0o700 });

  if (action === "rollback") {
    const previous = previousCommit(home, role);
    if (!previous) throw new Error(`${role} has no previous release`);
    await activate(manager, home, role, previous);
    console.log(`${role} is back at ${previous}`);
    return;
  }
  if (ensureEnvFile(home, role))
    console.log(`Created ${path.join(home, `${role}.env`)}`);
  const commit = buildRelease({
    home,
    source: path.resolve(import.meta.dir, "../.."),
    ref: values.ref,
    bun: process.execPath,
  });
  if (
    role === "orchestrator" &&
    ![null, commit].includes(currentCommit(home, role))
  )
    console.log(`Database saved in ${backupDatabase(home)}`);
  await activate(manager, home, role, commit);
  const removed = pruneReleases(home);
  console.log(
    `${role} is at ${commit}${removed.length ? `; removed ${removed.length} old release(s)` : ""}`,
  );
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
}
