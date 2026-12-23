import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import type { ConsumptionObservation } from "@software-factory/core";
import { approximateBytes } from "./inventory";

export interface ProcessGroupUsage {
  rssKb: number;
  cpuSeconds: number;
}

export function parsePsTimeSeconds(raw: string): number {
  const trimmed = raw.trim();
  if (!trimmed) return 0;
  let rest = trimmed;
  let days = 0;
  const dash = rest.indexOf("-");
  if (dash >= 0) {
    const parsedDays = Number(rest.slice(0, dash));
    if (!Number.isFinite(parsedDays) || parsedDays < 0) return 0;
    days = parsedDays;
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(":");
  const numbers = parts.map((part) => Number(part));
  if (
    numbers.length === 0 ||
    numbers.length > 4 ||
    numbers.some((value) => !Number.isFinite(value) || value < 0)
  ) {
    return 0;
  }
  let hours = 0;
  let minutes = 0;
  let seconds = 0;
  if (numbers.length === 1) {
    seconds = numbers[0]!;
  } else if (numbers.length === 2) {
    minutes = numbers[0]!;
    seconds = numbers[1]!;
  } else if (numbers.length === 3) {
    hours = numbers[0]!;
    minutes = numbers[1]!;
    seconds = numbers[2]!;
  } else {
    days += numbers[0]!;
    hours = numbers[1]!;
    minutes = numbers[2]!;
    seconds = numbers[3]!;
  }
  return days * 86_400 + hours * 3_600 + minutes * 60 + seconds;
}

export function parseProcessGroupUsage(
  output: string,
  pgid: number,
): ProcessGroupUsage {
  let rssKb = 0;
  let cpuSeconds = 0;
  for (const line of output.split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/);
    if (tokens.length < 3) continue;
    if (Number(tokens[0]) !== pgid) continue;
    const rss = Number(tokens[1]);
    if (Number.isFinite(rss) && rss >= 0) rssKb += rss;
    cpuSeconds += parsePsTimeSeconds(tokens[2]!);
  }
  return { rssKb, cpuSeconds };
}

/** Clock ticks per second in /proc; Linux fixes it for user space. */
const LINUX_TICKS_PER_SECOND = 100;

/**
 * Usage of one `/proc/PID/stat` line, or null when it belongs to another
 * group. The CPU includes children that already ended.
 */
export function parseLinuxStatUsage(
  stat: string,
  pgid: number,
  pageBytes: number,
): ProcessGroupUsage | null {
  // The command name is in parentheses and may contain spaces.
  const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
  if (Number(fields[2]) !== pgid) return null;
  const ticks = [11, 12, 13, 14].reduce(
    (sum, index) => sum + (Number(fields[index]) || 0),
    0,
  );
  return {
    rssKb: ((Number(fields[21]) || 0) * pageBytes) / 1024,
    cpuSeconds: ticks / LINUX_TICKS_PER_SECOND,
  };
}

let linuxPageBytes: number | undefined;

function sampleLinuxProcessGroup(pgid: number): ProcessGroupUsage {
  linuxPageBytes ??=
    Number(execFileSync("getconf", ["PAGESIZE"], { encoding: "utf8" })) || 4096;
  const total: ProcessGroupUsage = { rssKb: 0, cpuSeconds: 0 };
  for (const entry of readdirSync("/proc")) {
    if (!/^[0-9]+$/.test(entry)) continue;
    let stat: string;
    try {
      stat = readFileSync(`/proc/${entry}/stat`, "utf8");
    } catch {
      continue; // The process ended while the directory was being read.
    }
    const usage = parseLinuxStatUsage(stat, pgid, linuxPageBytes);
    if (!usage) continue;
    total.rssKb += usage.rssKb;
    total.cpuSeconds += usage.cpuSeconds;
  }
  return total;
}

function sampleProcessGroup(pgid: number): ProcessGroupUsage {
  // `ps` on Linux prints whole seconds, so a short Run would show no CPU.
  if (process.platform === "linux") {
    try {
      return sampleLinuxProcessGroup(pgid);
    } catch {
      // Without /proc or getconf, ps still gives an approximation.
    }
  }
  try {
    const output = execFileSync(
      "ps",
      ["-ax", "-o", "pgid=,rss=,time="],
      {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "ignore"],
        timeout: 2_000,
      },
    );
    return parseProcessGroupUsage(output, pgid);
  } catch {
    return { rssKb: 0, cpuSeconds: 0 };
  }
}

function roundTo(value: number, digits: number): number {
  return Number(value.toFixed(digits));
}

export interface ConsumptionSamplerOptions {
  runRoot: string;
  psIntervalMs?: number;
  diskIntervalMs?: number;
  /** Called once, when the Run directory grows past `diskLimitMb`. */
  onDiskLimit?: () => void;
  diskLimitMb?: number;
}

export interface ConsumptionSampler {
  watchProcessGroup(pgid: number): void;
  clearProcessGroup(): void;
  stop(): ConsumptionObservation | null;
}

export function startConsumptionSampler(
  options: ConsumptionSamplerOptions,
): ConsumptionSampler {
  const psIntervalMs =
    Number.isFinite(options.psIntervalMs) && options.psIntervalMs! > 0
      ? options.psIntervalMs!
      : 100;
  const diskIntervalMs =
    Number.isFinite(options.diskIntervalMs) && options.diskIntervalMs! > 0
      ? options.diskIntervalMs!
      : 250;
  const startMs = Date.now();
  let diskPeakBytes = approximateBytes(options.runRoot);
  let rssPeakKb = 0;
  let processObserved = false;
  let diskLimitReached = false;
  let activePgid: number | null = null;
  const cpuByGroup = new Map<number, number>();

  const sampleProcess = () => {
    if (activePgid === null) return;
    const usage = sampleProcessGroup(activePgid);
    if (usage.rssKb > rssPeakKb) rssPeakKb = usage.rssKb;
    const previous = cpuByGroup.get(activePgid) ?? 0;
    if (usage.cpuSeconds > previous)
      cpuByGroup.set(activePgid, usage.cpuSeconds);
  };
  const sampleDisk = () => {
    const current = approximateBytes(options.runRoot);
    if (current > diskPeakBytes) diskPeakBytes = current;
    if (
      options.diskLimitMb !== undefined &&
      !diskLimitReached &&
      current > options.diskLimitMb * 1024 * 1024
    ) {
      diskLimitReached = true;
      options.onDiskLimit?.();
    }
  };
  const psTimer = setInterval(sampleProcess, psIntervalMs);
  const diskTimer = setInterval(sampleDisk, diskIntervalMs);
  psTimer.unref?.();
  diskTimer.unref?.();

  return {
    watchProcessGroup(pgid: number) {
      if (!Number.isSafeInteger(pgid) || pgid <= 0) return;
      activePgid = pgid;
      processObserved = true;
      if (!cpuByGroup.has(pgid)) cpuByGroup.set(pgid, 0);
      sampleProcess();
    },
    clearProcessGroup() {
      sampleProcess();
      activePgid = null;
    },
    stop() {
      sampleProcess();
      sampleDisk();
      clearInterval(psTimer);
      clearInterval(diskTimer);
      if (!processObserved) return null;
      const elapsedSeconds = Math.max(1, Date.now() - startMs) / 1000;
      let totalCpuSeconds = 0;
      for (const value of cpuByGroup.values()) totalCpuSeconds += value;
      return {
        diskMb: roundTo(diskPeakBytes / (1024 * 1024), 3),
        memoryMb: roundTo(rssPeakKb / 1024, 3),
        cpuCores: roundTo(Math.max(0, totalCpuSeconds / elapsedSeconds), 3),
        measuredAt: new Date().toISOString(),
      };
    },
  };
}
