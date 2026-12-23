import { test, expect } from "bun:test";
import {
  createAuthorityWatchdog,
  earliestAuthorityExpiry,
  earliestDeadline,
} from "./authority";

test("authority watchdog expires at the reservation deadline", async () => {
  let expired = 0;
  const watchdog = createAuthorityWatchdog({
    expiresAt: Date.now() + 40,
    onExpired: () => {
      expired += 1;
    },
  });
  await Bun.sleep(80);
  expect(expired).toBe(1);
  watchdog.stop();
});

test("authority watchdog accepts a newer renewal deadline and can be stopped", async () => {
  let expired = 0;
  const watchdog = createAuthorityWatchdog({
    expiresAt: Date.now() + 40,
    onExpired: () => {
      expired += 1;
    },
  });
  await Bun.sleep(20);
  watchdog.update(Date.now() + 200);
  await Bun.sleep(60);
  expect(expired).toBe(0);
  expect(watchdog.deadline()).toBeGreaterThan(Date.now());
  await Bun.sleep(180);
  expect(expired).toBe(1);

  let stoppedExpired = 0;
  const stopped = createAuthorityWatchdog({
    expiresAt: Date.now() + 20,
    onExpired: () => {
      stoppedExpired += 1;
    },
  });
  stopped.stop();
  await Bun.sleep(60);
  expect(stoppedExpired).toBe(0);
});

test("earliest authority expiry uses the shortest declared reservation TTL", () => {
  const reservations = [
    { resourceKey: "host:a/port:1", expiresAt: "2026-12-17T12:02:00.000Z" },
    { resourceKey: "project:a/db:1", expiresAt: "2026-12-17T12:01:00.000Z" },
    { resourceKey: "project:a/other:1", expiresAt: "2026-12-17T12:00:30.000Z" },
  ];
  expect(
    earliestAuthorityExpiry(reservations, [
      "host:a/port:1",
      "project:a/db:1",
    ]),
  ).toBe(Date.parse("2026-12-17T12:01:00.000Z"));
  expect(
    earliestAuthorityExpiry(reservations, ["project:a/other:1"]),
  ).toBe(Date.parse("2026-12-17T12:00:30.000Z"));
  expect(earliestAuthorityExpiry(reservations, [])).toBeNull();
  expect(earliestAuthorityExpiry(undefined, ["host:a/port:1"])).toBeNull();
});

test("earliest deadline combines shared resource and capacity reservation expiry", () => {
  const t1 = Date.parse("2026-12-17T12:00:30.000Z");
  const t2 = Date.parse("2026-12-17T12:01:00.000Z");
  expect(earliestDeadline(t1, t2, null, undefined)).toBe(t1);
  expect(
    earliestDeadline(
      "2026-12-17T12:02:00.000Z",
      "2026-12-17T12:01:00.000Z",
    ),
  ).toBe(t2);
  expect(earliestDeadline(null, "bad", undefined)).toBeNull();
});

test("earliest authority expiry uses server remaining validity instead of the runner clock", () => {
  const observedAt = Date.parse("2026-12-17T12:00:00.000Z");
  // Absolute timestamps from a database clock 5 minutes ahead of the Runner.
  const reservations = [
    {
      resourceKey: "host:a/port:1",
      expiresAt: "2026-12-17T12:06:00.000Z",
      expiresInMs: 60_000,
    },
    {
      resourceKey: "project:a/db:1",
      expiresAt: "2026-12-17T12:05:30.000Z",
      expiresInMs: 30_000,
    },
  ];
  expect(
    earliestAuthorityExpiry(
      reservations,
      ["host:a/port:1", "project:a/db:1"],
      observedAt,
    ),
  ).toBe(observedAt + 30_000);
  expect(
    earliestAuthorityExpiry(reservations, ["host:a/port:1"], observedAt),
  ).toBe(observedAt + 60_000);
  // Without the observation time the absolute timestamp is the fallback.
  expect(earliestAuthorityExpiry(reservations, ["host:a/port:1"])).toBe(
    Date.parse("2026-12-17T12:06:00.000Z"),
  );
});
