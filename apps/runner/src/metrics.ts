import type { SandboxAdapter } from "./sandbox";
import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import os from "node:os";
import type {
  MemoryPressureLevel,
  RunnerDependencyStatus,
  RunnerKind,
  RunnerPowerStatus,
  RunnerSnapshot,
} from "@software-factory/core";
import { probeDatabaseConnection } from "./database";

export interface RunnerIdentity {
  id: string;
  name: string;
  kind: RunnerKind;
  host: string;
  workspaceRoot: string;
  activeRuns: number;
}

function commandOutput(command: string, args: string[]): string | null {
  try {
    return execFileSync(command, args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
}

export function parseSizeToMb(value: string): number {
  const normalized = value.trim().replace(",", ".");
  const match = normalized.match(/^([\d.]+)\s*([KMGT]?)i?B?$/i);
  if (!match) return 0;
  const amount = Number(match[1]);
  const unit = match[2].toUpperCase();
  const multiplier =
    unit === "T"
      ? 1024 * 1024
      : unit === "G"
        ? 1024
        : unit === "K"
          ? 1 / 1024
          : 1;
  return amount * multiplier;
}

export function parseDfKP(output: string): {
  totalDiskMb: number;
  freeDiskMb: number;
} {
  const lines = output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length < 2) return { totalDiskMb: 0, freeDiskMb: 0 };
  const columns = lines.at(-1)!.split(/\s+/);
  const totalKb = Number(columns[1]);
  const availableKb = Number(columns[3]);
  if (!Number.isFinite(totalKb) || !Number.isFinite(availableKb)) {
    return { totalDiskMb: 0, freeDiskMb: 0 };
  }
  return {
    totalDiskMb: Math.floor(totalKb / 1024),
    freeDiskMb: Math.floor(availableKb / 1024),
  };
}

export function parseVmStat(output: string): {
  availableMemoryMb: number;
  pageSizeBytes: number;
} {
  const pageSizeMatch = output.match(/page size of (\d+) bytes/i);
  const pageSizeBytes = pageSizeMatch ? Number(pageSizeMatch[1]) : 16_384;
  const page = (label: string) => {
    const match = output.match(new RegExp(`${label}:\\s+(\\d+)\\.?`, "i"));
    return match ? Number(match[1]) : 0;
  };
  const availablePages =
    page("Pages free") +
    page("Pages inactive") +
    page("Pages speculative") +
    page("Pages purgeable");
  return {
    availableMemoryMb: Math.floor(
      (availablePages * pageSizeBytes) / (1024 * 1024),
    ),
    pageSizeBytes,
  };
}

export function parseSysctlSwapUsage(output: string): {
  swapTotalMb: number;
  swapUsedMb: number;
} {
  const read = (label: string) => {
    const match = output.match(
      new RegExp(`${label}\\s*=\\s*([\\d.,]+\\s*[KMGT]?)`, "i"),
    );
    return match ? Math.round(parseSizeToMb(match[1])) : 0;
  };
  return { swapTotalMb: read("total"), swapUsedMb: read("used") };
}

export function parseSysctlSwap(output: string): number {
  return parseSysctlSwapUsage(output).swapUsedMb;
}

export function parseLinuxMeminfo(output: string): {
  availableMemoryMb: number;
  swapUsedMb: number;
  swapTotalMb: number;
} {
  const kb = (key: string) => {
    const match = output.match(new RegExp(`^${key}:\\s+(\\d+)\\s+kB`, "m"));
    return match ? Number(match[1]) : 0;
  };
  const totalSwap = kb("SwapTotal");
  const freeSwap = kb("SwapFree");
  return {
    availableMemoryMb: Math.floor(kb("MemAvailable") / 1024),
    swapUsedMb: Math.floor(Math.max(0, totalSwap - freeSwap) / 1024),
    swapTotalMb: Math.floor(totalSwap / 1024),
  };
}

export function parseMemoryPressureFreePercent(
  output: string | null,
): number | null {
  if (!output) return null;
  const match = output.match(
    /memory free percentage:\s*(\d+(?:\.\d+)?)\s*%/i,
  );
  if (!match) return null;
  const value = Number(match[1]);
  return Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : null;
}

export function memoryPressureLevelFromFreePercent(
  freePercent: number,
): MemoryPressureLevel {
  if (freePercent >= 50) return "normal";
  if (freePercent >= 20) return "warning";
  return "critical";
}

export function parseMacNetstatIb(
  output: string | null,
): { networkRxBytes: number; networkTxBytes: number } | null {
  if (!output) return null;
  let networkRxBytes = 0;
  let networkTxBytes = 0;
  let found = false;
  for (const line of output.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 9 || !/^<Link#\d+>$/.test(tokens[2] ?? ""))
      continue;
    const trailing = tokens.slice(-7);
    if (trailing.length !== 7) continue;
    const rx = Number(trailing[2]);
    const tx = Number(trailing[5]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    networkRxBytes += rx;
    networkTxBytes += tx;
    found = true;
  }
  return found ? { networkRxBytes, networkTxBytes } : null;
}

export function parseLinuxNetDev(
  output: string | null,
): { networkRxBytes: number; networkTxBytes: number } | null {
  if (!output) return null;
  let networkRxBytes = 0;
  let networkTxBytes = 0;
  let found = false;
  for (const line of output.split(/\r?\n/)) {
    const separator = line.indexOf(":");
    if (separator < 0) continue;
    const columns = line.slice(separator + 1).trim().split(/\s+/);
    if (columns.length < 16) continue;
    const rx = Number(columns[0]);
    const tx = Number(columns[8]);
    if (!Number.isFinite(rx) || !Number.isFinite(tx)) continue;
    networkRxBytes += rx;
    networkTxBytes += tx;
    found = true;
  }
  return found ? { networkRxBytes, networkTxBytes } : null;
}

export function parsePmsetBattery(
  output: string | null,
): RunnerPowerStatus | null {
  if (!output) return null;
  const source = /drawing from 'AC Power'/i.test(output)
    ? "ac"
    : /drawing from 'Battery Power'/i.test(output)
      ? "battery"
      : "unknown";
  const status: RunnerPowerStatus = { source };
  const percentMatch = output.match(/(\d+)%/);
  if (percentMatch) {
    const percent = Number(percentMatch[1]);
    if (Number.isFinite(percent) && percent >= 0 && percent <= 100)
      status.batteryPercent = percent;
  }
  if (/;\s*charging\s*;/i.test(output)) status.charging = true;
  else if (
    /;\s*(discharging|charged|not charging|finishing charge)\s*;/i.test(
      output,
    )
  )
    status.charging = false;
  return status;
}

export function parseProcessCount(output: string | null): number | null {
  if (output === null) return null;
  return output
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => /^\d+$/.test(line)).length;
}

export function parseThermalMillidegrees(raw: string | null): number | null {
  if (!raw) return null;
  const value = Number(raw.trim());
  if (!Number.isFinite(value)) return null;
  return Number((value / 1000).toFixed(1));
}

export interface CpuTimeSample {
  idle: number;
  total: number;
}

function sampleCpuTimes(): CpuTimeSample | null {
  const cpus = os.cpus();
  if (!cpus.length) return null;
  let idle = 0;
  let total = 0;
  for (const cpu of cpus) {
    const times = cpu.times;
    idle += times.idle;
    total +=
      times.user + times.nice + times.sys + times.idle + times.irq;
  }
  return { idle, total };
}

export function cpuUsagePercentBetween(
  previous: CpuTimeSample,
  current: CpuTimeSample,
): number | null {
  const totalDelta = current.total - previous.total;
  const idleDelta = current.idle - previous.idle;
  if (totalDelta <= 0 || idleDelta < 0) return null;
  const busyDelta = totalDelta - idleDelta;
  const usage = Math.min(
    100,
    Math.max(0, (busyDelta / totalDelta) * 100),
  );
  return Number(usage.toFixed(2));
}

export function diskTrendMbPerHour(
  previous: { freeDiskMb: number; atMs: number },
  current: { freeDiskMb: number; atMs: number },
): number | null {
  const elapsedMs = current.atMs - previous.atMs;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) return null;
  const deltaMb = current.freeDiskMb - previous.freeDiskMb;
  return Number(
    ((deltaMb / elapsedMs) * 60 * 60 * 1000).toFixed(2),
  );
}

function readSystemMemory(): {
  availableMemoryMb: number;
  swapUsedMb: number;
  swapTotalMb?: number;
} {
  if (os.platform() === "darwin") {
    const vmStat = commandOutput("vm_stat", []);
    const vm = vmStat ? parseVmStat(vmStat) : null;
    const swap = commandOutput("sysctl", ["-n", "vm.swapusage"]);
    const usage = swap ? parseSysctlSwapUsage(swap) : null;
    return {
      availableMemoryMb:
        vm?.availableMemoryMb ?? Math.floor(os.freemem() / (1024 * 1024)),
      swapUsedMb: usage?.swapUsedMb ?? 0,
      ...(usage ? { swapTotalMb: usage.swapTotalMb } : {}),
    };
  }
  if (os.platform() === "linux") {
    try {
      const info = parseLinuxMeminfo(
        readFileSync("/proc/meminfo", { encoding: "utf8" }),
      );
      return info;
    } catch {
      // Fall back to portable measurements below.
    }
  }
  return {
    availableMemoryMb: Math.floor(os.freemem() / (1024 * 1024)),
    swapUsedMb: 0,
  };
}

function readMemoryPressure(): MemoryPressureLevel | undefined {
  if (os.platform() === "darwin") {
    const output = commandOutput("memory_pressure", ["-Q"]);
    const freePercent = parseMemoryPressureFreePercent(output);
    if (freePercent !== null)
      return memoryPressureLevelFromFreePercent(freePercent);
  }
  return undefined;
}

function readNetwork():
  | { networkRxBytes: number; networkTxBytes: number }
  | undefined {
  if (os.platform() === "darwin") {
    const output = commandOutput("netstat", ["-ibn"]);
    return parseMacNetstatIb(output) ?? undefined;
  }
  if (os.platform() === "linux") {
    try {
      return (
        parseLinuxNetDev(
          readFileSync("/proc/net/dev", { encoding: "utf8" }),
        ) ?? undefined
      );
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function readPower(): RunnerPowerStatus | undefined {
  if (os.platform() === "darwin") {
    const output = commandOutput("pmset", ["-g", "batt"]);
    return parsePmsetBattery(output) ?? undefined;
  }
  return undefined;
}

function readTemperature(): number | undefined {
  try {
    const raw = readFileSync(
      "/sys/class/thermal/thermal_zone0/temp",
      "utf8",
    );
    const value = parseThermalMillidegrees(raw);
    return value === null ? undefined : value;
  } catch {
    return undefined;
  }
}

export const DEFAULT_DEPENDENCY_PROBE_INTERVAL_MS = 1_000;

export interface DependencyHealthOptions {
  env?: Record<string, string | undefined>;
  commandAvailable?: (command: string) => boolean;
  postgresAvailable?: () => boolean | { ok: boolean; detail?: string };
  nowMs?: number;
  ttlMs?: number;
  force?: boolean;
  /** Where the Harness runs; it must exist there and not on this host. */
  sandbox?: SandboxAdapter;
}

let cachedDependencies: {
  atMs: number;
  dependencies: RunnerDependencyStatus[];
} | null = null;

export function resetDependencyHealthCache(): void {
  cachedDependencies = null;
}

function commandAvailable(command: string): boolean {
  const result = spawnSync(command, ["--version"], {
    stdio: "ignore",
    timeout: 2_000,
  });
  return result.status === 0;
}

export function probeDependencies(
  options: Omit<DependencyHealthOptions, "nowMs" | "ttlMs" | "force"> = {},
): RunnerDependencyStatus[] {
  const env = options.env ?? process.env;
  const checkCommand = options.commandAvailable ?? commandAvailable;
  const sandboxed = options.sandbox && options.sandbox.kind !== "native";
  const dependencies: RunnerDependencyStatus[] = (
    sandboxed ? ["git"] : ["git", "opencode"]
  ).map((name) => ({
    name,
    status: checkCommand(name) ? "ok" : "unavailable",
  }));
  if (sandboxed) {
    const reason = options.sandbox!.check();
    dependencies.push({
      name: options.sandbox!.kind,
      status: reason === null ? "ok" : "unavailable",
      ...(reason === null ? {} : { detail: reason }),
    });
  }
  const connectionString = env.FACTORY_DATABASE_URL?.trim();
  if (connectionString) {
    let probe: boolean | { ok: boolean; detail?: string };
    if (options.postgresAvailable) {
      probe = options.postgresAvailable();
    } else {
      const result = probeDatabaseConnection({
        connectionString,
        env,
      });
      probe = result.ok ? true : { ok: false, detail: result.reason };
    }
    const ok = typeof probe === "boolean" ? probe : probe.ok;
    const detail =
      typeof probe === "object" && probe.detail ? probe.detail : undefined;
    dependencies.push({
      name: "postgresql",
      status: ok ? "ok" : "unavailable",
      ...(ok || !detail ? {} : { detail }),
    });
  }
  return dependencies;
}

/**
 * Refreshes dependency health on a bounded interval instead of caching the
 * startup probe for the process lifetime. This allows a Runner whose
 * dependency failed at startup to report recovery, and later degradation to
 * move it back to emergency.
 */
export function readDependencyHealth(
  options: DependencyHealthOptions = {},
): RunnerDependencyStatus[] {
  const nowMs = options.nowMs ?? Date.now();
  const env = options.env ?? process.env;
  const rawTtl = Number(env.FACTORY_DEPENDENCY_PROBE_INTERVAL_MS);
  const ttlMs =
    options.ttlMs ??
    (Number.isFinite(rawTtl) && rawTtl >= 0
      ? rawTtl
      : DEFAULT_DEPENDENCY_PROBE_INTERVAL_MS);
  if (
    !options.force &&
    cachedDependencies &&
    nowMs - cachedDependencies.atMs < ttlMs
  ) {
    return cachedDependencies.dependencies.map((dependency) => ({
      ...dependency,
    }));
  }
  const dependencies = probeDependencies(options);
  cachedDependencies = { atMs: nowMs, dependencies };
  return dependencies.map((dependency) => ({ ...dependency }));
}

let previousCpuSample: CpuTimeSample | null = null;
let previousDiskSample: { freeDiskMb: number; atMs: number } | null = null;

export function collectMetrics(
  identity: RunnerIdentity,
  options: DependencyHealthOptions = {},
): RunnerSnapshot {
  const nowMs = options.nowMs ?? Date.now();
  const diskOutput = commandOutput("df", ["-kP", identity.workspaceRoot]);
  const disk = diskOutput
    ? parseDfKP(diskOutput)
    : { totalDiskMb: 0, freeDiskMb: 0 };
  const diskTrend = previousDiskSample
    ? diskTrendMbPerHour(previousDiskSample, {
        freeDiskMb: disk.freeDiskMb,
        atMs: nowMs,
      })
    : null;
  previousDiskSample = { freeDiskMb: disk.freeDiskMb, atMs: nowMs };
  const memory = readSystemMemory();
  const loads = os.loadavg();
  const cpuSample = sampleCpuTimes();
  const cpuUsagePercent =
    cpuSample && previousCpuSample
      ? cpuUsagePercentBetween(previousCpuSample, cpuSample)
      : null;
  if (cpuSample) previousCpuSample = cpuSample;
  const memoryPressure = readMemoryPressure();
  const network = readNetwork();
  const power = readPower();
  const temperatureCelsius = readTemperature();
  const activeProcesses = parseProcessCount(
    commandOutput("ps", ["-ax", "-o", "pid="]),
  );

  const snapshot: RunnerSnapshot = {
    id: identity.id,
    name: identity.name,
    kind: identity.kind,
    host: identity.host,
    workspaceRoot: identity.workspaceRoot,
    totalDiskMb: disk.totalDiskMb,
    freeDiskMb: disk.freeDiskMb,
    totalMemoryMb: Math.floor(os.totalmem() / (1024 * 1024)),
    availableMemoryMb: memory.availableMemoryMb,
    swapUsedMb: memory.swapUsedMb,
    cpuCount: os.availableParallelism(),
    load1: Number(loads[0]?.toFixed(2) ?? 0),
    load5: Number(loads[1]?.toFixed(2) ?? 0),
    load15: Number(loads[2]?.toFixed(2) ?? 0),
    activeRuns: identity.activeRuns,
    measuredAt: new Date(nowMs).toISOString(),
    dependencies: readDependencyHealth({ ...options, nowMs }),
  };
  if (memory.swapTotalMb !== undefined)
    snapshot.swapTotalMb = memory.swapTotalMb;
  if (cpuUsagePercent !== null) snapshot.cpuUsagePercent = cpuUsagePercent;
  if (memoryPressure !== undefined) snapshot.memoryPressure = memoryPressure;
  if (diskTrend !== null) snapshot.diskTrendMbPerHour = diskTrend;
  if (network) {
    snapshot.networkRxBytes = network.networkRxBytes;
    snapshot.networkTxBytes = network.networkTxBytes;
  }
  if (power) snapshot.power = power;
  if (temperatureCelsius !== undefined)
    snapshot.temperatureCelsius = temperatureCelsius;
  if (activeProcesses !== null) snapshot.activeProcesses = activeProcesses;
  return snapshot;
}
