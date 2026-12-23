import { describe, expect, test } from "bun:test";
import {
  DEFAULT_CAPACITY_POLICY,
  type RunnerSnapshot,
} from "@software-factory/core";
import { evaluateRunAdmission } from "./admission";

const snapshot: RunnerSnapshot = {
  id: "runner-1",
  name: "Runner",
  kind: "dedicated",
  host: "host-1",
  workspaceRoot: "/srv/runner",
  totalDiskMb: 100_000,
  freeDiskMb: 7_168 + 512,
  totalMemoryMb: 16_384,
  availableMemoryMb: 8_192,
  swapUsedMb: 0,
  cpuCount: 4,
  load1: 0,
  load5: 0,
  load15: 0,
  activeRuns: 0,
  measuredAt: "2026-12-18T12:00:00.000Z",
  stage: "normal",
};

const requirements = { diskMb: 2_000, memoryMb: 1_000, cpuCores: 1 };

describe("runner local admission", () => {
  test("uses the persisted recalibrated estimate instead of declared requirements", () => {
    const lowEstimate = evaluateRunAdmission(snapshot, DEFAULT_CAPACITY_POLICY, {
      requirements,
      selection: {
        estimate: {
          estimated: { diskMb: 64, memoryMb: 100, cpuCores: 0.2 },
        },
      },
    });
    expect(lowEstimate.request).toEqual({
      diskMb: 64,
      memoryMb: 100,
      cpuCores: 0.2,
    });
    expect(lowEstimate.assessment.allowed).toBe(true);

    const highEstimate = evaluateRunAdmission(
      { ...snapshot, freeDiskMb: 100_000 },
      DEFAULT_CAPACITY_POLICY,
      {
        requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
        selection: {
          estimate: {
            estimated: { diskMb: 500_000, memoryMb: 1, cpuCores: 0.1 },
          },
        },
      },
    );
    expect(highEstimate.assessment.allowed).toBe(false);
    expect(highEstimate.assessment.reasons.join(" ")).toContain(
      "insufficient disk",
    );
  });

  test("falls back to declared requirements when the estimate is absent or malformed", () => {
    const malformed = evaluateRunAdmission(snapshot, DEFAULT_CAPACITY_POLICY, {
      requirements,
      selection: {
        estimate: { estimated: { diskMb: -1, memoryMb: 1, cpuCores: 1 } },
      },
    });
    expect(malformed.request).toEqual(requirements);
    expect(malformed.assessment.allowed).toBe(false);
  });
});
