import { test, expect } from "bun:test";
import { RunnerClientError } from "./client";
import {
  classifyHarnessProgressLine,
  createProgressReporter,
} from "./progress";

test("progress reporter sends leading edge, throttles and increments sequence", async () => {
  let now = 10_000;
  const sent: Array<{ kind: string; seq: number }> = [];
  const reporter = createProgressReporter({
    intervalMs: 500,
    now: () => now,
    send: async (signal) => {
      sent.push(signal);
    },
  });
  reporter.record("harness-output");
  await reporter.flush();
  expect(sent).toEqual([{ kind: "harness-output", seq: 1 }]);
  now += 100;
  reporter.record("harness-output");
  reporter.record("harness-output");
  await reporter.flush();
  expect(sent).toHaveLength(1);
  now += 450;
  reporter.record("harness-step");
  await reporter.flush();
  expect(sent).toEqual([
    { kind: "harness-output", seq: 1 },
    { kind: "harness-step", seq: 2 },
  ]);
});

test("forced progress bypasses throttle and renews after attempt reporting", async () => {
  let now = 10_000;
  const sent: Array<{ kind: string; seq: number; phase?: string }> = [];
  const reporter = createProgressReporter({
    intervalMs: 500,
    now: () => now,
    send: async (signal) => {
      sent.push(signal);
    },
  });
  reporter.record("harness-output");
  await reporter.flush();
  now += 50;
  reporter.record("run-event", "attempt-reported", true);
  await reporter.flush();
  expect(sent).toEqual([
    { kind: "harness-output", seq: 1 },
    { kind: "run-event", seq: 2, phase: "attempt-reported" },
  ]);
});

test("progress reporter honors initial and observed server sequence", async () => {
  let now = 10_000;
  const sent: number[] = [];
  const confirmed: Array<string | null | undefined> = [];
  const reporter = createProgressReporter({
    intervalMs: 100,
    initialSeq: 4,
    now: () => now,
    send: async (signal) => {
      sent.push(signal.seq);
      return {
        expiresAt: "2026-12-17T12:01:00.000Z",
        capacityReservation: {
          expiresAt: "2026-12-17T12:02:00.000Z",
          version: signal.seq,
        },
      };
    },
    onConfirmed: (result) => confirmed.push(result?.expiresAt),
  });
  reporter.record("harness-output");
  await reporter.flush();
  reporter.syncSequence(8);
  now += 200;
  reporter.record("run-event", "model-attempt");
  await reporter.flush();
  expect(sent).toEqual([5, 9]);
  expect(confirmed).toEqual([
    "2026-12-17T12:01:00.000Z",
    "2026-12-17T12:01:00.000Z",
  ]);
});

test("progress reporter stops and reports authority loss on rejection", async () => {
  let now = 10_000;
  const sent: number[] = [];
  const lost: unknown[] = [];
  const reporter = createProgressReporter({
    intervalMs: 100,
    now: () => now,
    send: async (signal) => {
      sent.push(signal.seq);
      throw new RunnerClientError("POST", "/progress", 409, "expired");
    },
    onAuthorityLost: (error) => lost.push(error),
  });
  reporter.record("harness-output");
  await reporter.flush();
  expect(lost).toHaveLength(1);
  expect(sent).toEqual([1]);
  now += 1000;
  reporter.record("harness-output");
  await reporter.flush();
  expect(sent).toEqual([1]);
});

test("progress reporter tolerates transient errors and keeps reporting", async () => {
  let now = 10_000;
  let attempts = 0;
  const lost: unknown[] = [];
  const transient: unknown[] = [];
  const reporter = createProgressReporter({
    intervalMs: 100,
    now: () => now,
    send: async () => {
      attempts += 1;
      if (attempts === 1)
        throw new RunnerClientError(
          "POST",
          "/progress",
          503,
          "service unavailable",
        );
    },
    onAuthorityLost: (error) => lost.push(error),
    onTransientError: (error) => transient.push(error),
  });
  reporter.record("harness-output");
  await reporter.flush();
  expect(lost).toHaveLength(0);
  expect(transient).toHaveLength(1);
  now += 100;
  reporter.record("harness-output");
  await reporter.flush();
  expect(attempts).toBe(2);
});

test("progress reporter classifies harness step/tool lines and plain output", () => {
  expect(
    classifyHarnessProgressLine(
      JSON.stringify({ type: "tool", part: { type: "tool", tool: "read" } }),
    ),
  ).toBe("harness-step");
  expect(
    classifyHarnessProgressLine(
      JSON.stringify({
        type: "step_finish",
        part: { type: "step-finish", reason: "stop" },
      }),
    ),
  ).toBe("harness-step");
  expect(
    classifyHarnessProgressLine(
      JSON.stringify({ type: "text", part: { type: "text", text: "ok" } }),
    ),
  ).toBe("harness-output");
  expect(classifyHarnessProgressLine("plain text output")).toBe(
    "harness-output",
  );
  expect(classifyHarnessProgressLine("null")).toBe("harness-output");
  expect(classifyHarnessProgressLine("   ")).toBeNull();
});
