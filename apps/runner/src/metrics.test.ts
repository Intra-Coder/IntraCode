import { describe, expect, test } from "bun:test";
import {
  cpuUsagePercentBetween,
  diskTrendMbPerHour,
  probeDependencies,
  readDependencyHealth,
  resetDependencyHealthCache,
  memoryPressureLevelFromFreePercent,
  parseDfKP,
  parseLinuxMeminfo,
  parseLinuxNetDev,
  parseMacNetstatIb,
  parseMemoryPressureFreePercent,
  parsePmsetBattery,
  parseProcessCount,
  parseSizeToMb,
  parseSysctlSwap,
  parseSysctlSwapUsage,
  parseThermalMillidegrees,
  parseVmStat,
} from "./metrics";

describe("host metric parsers", () => {
  test("reads disk capacity from portable df output", () => {
    const parsed = parseDfKP(
      "Filesystem 1024-blocks Used Available Capacity Mounted on\n/dev/disk3s5 1000000 300000 700000 30% /",
    );
    expect(parsed.totalDiskMb).toBe(976);
    expect(parsed.freeDiskMb).toBe(683);
  });

  test("reads reclaimable memory and page size from vm_stat", () => {
    const parsed = parseVmStat(
      [
        "Mach Virtual Memory Statistics: (page size of 16384 bytes)",
        "Pages free: 1000.",
        "Pages inactive: 2000.",
        "Pages speculative: 500.",
        "Pages purgeable: 100.",
        "Pages wired down: 4000.",
      ].join("\n"),
    );
    expect(parsed.availableMemoryMb).toBe(56);
  });

  test("reads swap usage from macOS sysctl output", () => {
    expect(
      parseSysctlSwap(
        "total = 2048.00M  used = 752.50M  free = 1295.50M  (encrypted)",
      ),
    ).toBe(753);
  });

  test("reads available memory and swap from Linux meminfo", () => {
    const parsed = parseLinuxMeminfo(
      [
        "MemTotal:        8000000 kB",
        "MemAvailable:    3000000 kB",
        "SwapTotal:       2000000 kB",
        "SwapFree:        1500000 kB",
      ].join("\n"),
    );
    expect(parsed.availableMemoryMb).toBe(2929);
    expect(parsed.swapUsedMb).toBe(488);
    expect(parsed.swapTotalMb).toBe(1953);
  });

  test("normalizes binary units", () => {
    expect(parseSizeToMb("2G")).toBe(2048);
    expect(parseSizeToMb("512M")).toBe(512);
    expect(parseSizeToMb("2048K")).toBe(2);
  });

  test("reads total and used swap from macOS sysctl output", () => {
    expect(
      parseSysctlSwapUsage(
        "total = 1024,00M  used = 165,31M  free = 858,69M  (encrypted)",
      ),
    ).toEqual({ swapTotalMb: 1024, swapUsedMb: 165 });
  });

  test("reads memory pressure free percentage and classifies the level", () => {
    const parsed = parseMemoryPressureFreePercent(
      "The system has 17179869184 bytes of physical memory.\nSystem-wide memory free percentage: 79%",
    );
    expect(parsed).toBe(79);
    expect(memoryPressureLevelFromFreePercent(79)).toBe("normal");
    expect(memoryPressureLevelFromFreePercent(30)).toBe("warning");
    expect(memoryPressureLevelFromFreePercent(10)).toBe("critical");
  });

  test("sums link-level counters from macOS netstat output once per interface", () => {
    const parsed = parseMacNetstatIb(
      [
        "Name       Mtu   Network       Address            Ipkts Ierrs     Ibytes    Opkts Oerrs     Obytes  Coll",
        "lo0        16384 <Link#1>                      275052955     0 952787153658 275052955     0 952787153658     0",
        "lo0        16384 127           127.0.0.1       275052955     - 952787153658 275052955     - 952787153658     -",
        "en0        1500  <Link#4>    ee:a7:bb:63:c1:f9   1000     0      123456     2000     0       654321     0",
        "en0        1500  192.168.1.10    192.168.1.5    1000     -      123456     2000     -       654321     -",
      ].join("\n"),
    );
    expect(parsed).toEqual({
      networkRxBytes: 952_787_153_658 + 123_456,
      networkTxBytes: 952_787_153_658 + 654_321,
    });
  });

  test("reads byte counters from Linux /proc/net/dev", () => {
    const parsed = parseLinuxNetDev(
      [
        "Inter-|   Receive                                                |  Transmit",
        " face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed",
        "    lo: 1000 10 0 0 0 0 0 0 2000 20 0 0 0 0 0 0",
        "  eth0: 3000 30 0 0 0 0 0 0 4000 40 0 0 0 0 0 0",
      ].join("\n"),
    );
    expect(parsed).toEqual({ networkRxBytes: 4000, networkTxBytes: 6000 });
  });

  test("reads power source and battery state from macOS pmset output", () => {
    expect(
      parsePmsetBattery(
        "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=12345)\t73%; discharging; 3:20 remaining present: true",
      ),
    ).toEqual({
      source: "battery",
      batteryPercent: 73,
      charging: false,
    });
    expect(
      parsePmsetBattery(
        "Now drawing from 'AC Power'\n -InternalBattery-0 (id=12345)\t84%; charging; (no estimate) present: true",
      ),
    ).toEqual({ source: "ac", batteryPercent: 84, charging: true });
    expect(parsePmsetBattery("Now drawing from 'AC Power'\n")).toEqual({
      source: "ac",
    });
  });

  test("counts active processes and tolerates unavailable output", () => {
    expect(parseProcessCount("  1\n 42\n 99\n")).toBe(3);
    expect(parseProcessCount("")).toBe(0);
    expect(parseProcessCount(null)).toBeNull();
  });

  test("reads Linux thermal zone millidegrees", () => {
    expect(parseThermalMillidegrees("42500\n")).toBe(42.5);
    expect(parseThermalMillidegrees("not-a-number")).toBeNull();
  });

  test("probes git, opencode and configured PostgreSQL and refreshes after recovery", () => {
    resetDependencyHealthCache();
    let opencodeOk = false;
    let postgresOk = false;
    const env = { FACTORY_DATABASE_URL: "postgres:///sf?host=/tmp" };
    const probe = () => ({
      commandAvailable: (name: string) =>
        name === "git" || (name === "opencode" && opencodeOk),
      postgresAvailable: () =>
        postgresOk ? true : { ok: false, detail: "connection refused" },
    });
    const first = readDependencyHealth({
      env,
      ...probe(),
      nowMs: 1_000,
      ttlMs: 1_000,
    });
    expect(first).toEqual([
      { name: "git", status: "ok" },
      { name: "opencode", status: "unavailable" },
      {
        name: "postgresql",
        status: "unavailable",
        detail: "connection refused",
      },
    ]);
    // Within the probe interval the cached result is reused.
    expect(
      readDependencyHealth({
        env,
        ...probe(),
        nowMs: 1_500,
        ttlMs: 1_000,
      }),
    ).toEqual(first);

    opencodeOk = true;
    postgresOk = true;
    const recovered = readDependencyHealth({
      env,
      ...probe(),
      nowMs: 2_100,
      ttlMs: 1_000,
    });
    expect(recovered).toEqual([
      { name: "git", status: "ok" },
      { name: "opencode", status: "ok" },
      { name: "postgresql", status: "ok" },
    ]);

    // Without a configured database the PostgreSQL dependency is not invented.
    expect(
      probeDependencies({
        env: {},
        commandAvailable: () => true,
      }),
    ).toEqual([
      { name: "git", status: "ok" },
      { name: "opencode", status: "ok" },
    ]);
  });

  test("computes CPU usage between samples and disk trend per hour", () => {
    expect(
      cpuUsagePercentBetween(
        { idle: 100, total: 200 },
        { idle: 150, total: 300 },
      ),
    ).toBe(50);
    expect(
      cpuUsagePercentBetween(
        { idle: 100, total: 200 },
        { idle: 100, total: 200 },
      ),
    ).toBeNull();
    expect(
      diskTrendMbPerHour(
        { freeDiskMb: 10_000, atMs: 0 },
        { freeDiskMb: 9_000, atMs: 30 * 60 * 1000 },
      ),
    ).toBe(-2_000);
    expect(
      diskTrendMbPerHour(
        { freeDiskMb: 10_000, atMs: 10 },
        { freeDiskMb: 9_000, atMs: 10 },
      ),
    ).toBeNull();
  });
});
