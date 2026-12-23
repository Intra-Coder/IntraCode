import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import {
  parseProcessGroupUsage,
  parsePsTimeSeconds,
  parseLinuxStatUsage,
  startConsumptionSampler,
} from "./consumption";

describe("runner consumption measurement", () => {
  test("parses BSD and Linux ps CPU time formats", () => {
    expect(parsePsTimeSeconds("0:00.00")).toBe(0);
    expect(parsePsTimeSeconds("1:02.50")).toBe(62.5);
    expect(parsePsTimeSeconds("73:06.29")).toBe(4386.29);
    expect(parsePsTimeSeconds("1:02:03")).toBe(3723);
    expect(parsePsTimeSeconds("2-01:02:03")).toBe(2 * 86_400 + 3_723);
    expect(parsePsTimeSeconds("bad")).toBe(0);
  });

  test("sums RSS and CPU time for the sampled process group only", () => {
    const output = [
      "  100  2048  0:01.50",
      "  100  1024  0:02.25",
      "  200  9999  9:59.99",
      "  300  4096  0:00.25",
    ].join("\n");
    expect(parseProcessGroupUsage(output, 100)).toEqual({
      rssKb: 3072,
      cpuSeconds: 3.75,
    });
    expect(parseProcessGroupUsage(output, 400)).toEqual({
      rssKb: 0,
      cpuSeconds: 0,
    });
  });

  test("samples peak disk, memory and CPU while the run directory is active", async () => {
    const root = mkdtempSync(join(os.tmpdir(), "sf-consumption-"));
    try {
      writeFileSync(join(root, "base.txt"), "x".repeat(1024));
      const sampler = startConsumptionSampler({
        runRoot: root,
        psIntervalMs: 40,
        diskIntervalMs: 40,
      });
      const child = spawn(
        "/bin/sh",
        [
          "-c",
          "dd if=/dev/zero of=peak.bin bs=1048576 count=2 2>/dev/null; sleep 0.5; rm -f peak.bin; sleep 0.15",
        ],
        { cwd: root, detached: true, stdio: "ignore" },
      );
      sampler.watchProcessGroup(child.pid!);
      await new Promise<void>((resolve) => child.once("close", () => resolve()));
      sampler.clearProcessGroup();
      const observation = sampler.stop();
      expect(observation).not.toBeNull();
      expect(observation!.diskMb).toBeGreaterThanOrEqual(1.5);
      expect(observation!.memoryMb).toBeGreaterThan(0);
      expect(observation!.cpuCores).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(Date.parse(observation!.measuredAt ?? ""))).toBe(
        true,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("returns no observation when no Run process was watched", () => {
    const root = mkdtempSync(join(os.tmpdir(), "sf-consumption-"));
    try {
      writeFileSync(join(root, "artifact.txt"), "x".repeat(1024));
      const sampler = startConsumptionSampler({ runRoot: root });
      expect(sampler.stop()).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("a Linux stat line counts only its group and its ended children", () => {
    const stat =
      "42 (sh (odd) name) S 1 77 77 0 -1 0 0 0 0 0 30 20 7 3 20 0 1 0 100 5000 256 0";
    expect(parseLinuxStatUsage(stat, 77, 4096)).toEqual({
      rssKb: 1024,
      cpuSeconds: 0.6,
    });
    expect(parseLinuxStatUsage(stat, 42, 4096)).toBeNull();
  });

  test("a Run shorter than a second still shows the CPU it used", async () => {
    const root = mkdtempSync(join(os.tmpdir(), "sf-consumption-"));
    try {
      const sampler = startConsumptionSampler({ runRoot: root, psIntervalMs: 40 });
      const child = spawn(
        process.execPath,
        ["-e", "const end = Date.now() + 600; while (Date.now() < end) {}"],
        { detached: true, stdio: "ignore" },
      );
      sampler.watchProcessGroup(child.pid!);
      await new Promise<void>((resolve) => child.once("close", () => resolve()));
      expect(sampler.stop()!.cpuCores).toBeGreaterThan(0.2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
