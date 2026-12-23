import { describe, expect, test } from "bun:test";
import {
  authorizeAccess,
  issueAccessToken,
  parseBearerToken,
  redactSensitiveText,
  verifyAccessToken,
} from "../index";

const now = new Date("2026-12-23T12:00:00.000Z");
const later = (ms: number) => new Date(now.getTime() + ms);
const runner = { kind: "runner", runnerId: "mac-1" } as const;

describe("access tokens", () => {
  test("a token verifies until it expires or is revoked", () => {
    const { token, record } = issueAccessToken({
      subject: runner,
      now,
      ttlMs: 60_000,
    });
    expect(JSON.stringify(record)).not.toContain(token.slice(-43));
    expect(parseBearerToken(`Bearer ${token}`)).toEqual({
      ok: true,
      id: record.id,
      token,
    });
    expect(verifyAccessToken(token, record, now)).toEqual({
      ok: true,
      subject: runner,
    });
    expect(verifyAccessToken(token, record, later(60_000))).toEqual({
      ok: false,
      reason: "expired-token",
    });
    expect(
      verifyAccessToken(
        token,
        { ...record, revokedAt: now.toISOString() },
        now,
      ),
    ).toEqual({ ok: false, reason: "revoked-token" });
  });

  test("the right id with another secret is unknown", () => {
    const { record } = issueAccessToken({ subject: runner, now });
    const other = issueAccessToken({ subject: runner, now });
    const forged = other.token.replace(other.record.id, record.id);
    expect(verifyAccessToken(forged, record, now)).toEqual({
      ok: false,
      reason: "unknown-token",
    });
    expect(verifyAccessToken(forged, null, now)).toEqual({
      ok: false,
      reason: "unknown-token",
    });
  });

  test("headers that are not a bearer token of IntraCode are refused", () => {
    expect(parseBearerToken(null)).toEqual({
      ok: false,
      reason: "missing-token",
    });
    for (const header of ["Basic abc", "Bearer abc", "Bearer sft_x_y"])
      expect(parseBearerToken(header)).toEqual({
        ok: false,
        reason: "malformed-token",
      });
  });

  test("lifetimes and subject ids have limits", () => {
    for (const ttlMs of [0, Number.NaN, 31 * 24 * 60 * 60 * 1000])
      expect(() => issueAccessToken({ subject: runner, now, ttlMs })).toThrow(
        /ttl/,
      );
    expect(() =>
      issueAccessToken({ subject: { kind: "runner", runnerId: "a b" }, now }),
    ).toThrow(/subject id/);
  });

  test("a token that leaks into text is redacted", () => {
    const { token } = issueAccessToken({ subject: runner, now });
    expect(redactSensitiveText(`value ${token} end`)).toBe(
      "value [redacted] end",
    );
  });
});

describe("access authorization", () => {
  const decide = (method: string, path: string, runnerIds: unknown[] = []) =>
    authorizeAccess({ subject: runner, method, path, runnerIds });

  test("a Runner acts only as itself", () => {
    expect(decide("POST", "/api/runs/claim", ["mac-1"])).toEqual({ ok: true });
    for (const ids of [["mac-2"], ["mac-1", "mac-2"], [], [null]])
      expect(decide("POST", "/api/runs/claim", ids)).toEqual({
        ok: false,
        reason: "other-runner",
      });
  });

  // Every address in the Runner's sources, so that required authentication
  // does not stop a Run halfway.
  test.each<[string, string]>([
    ["GET", "/api/projects"],
    ["GET", "/api/projects/p/references/r/original"],
    ["GET", "/api/retention"],
    ...[
      "",
      "/artifacts/result",
      "/checkpoint",
      "/context",
      "/integrations",
      "/publication",
      "/qa",
      "/review",
      "/rework",
      "/validation",
      "/visual-evidence/e/original",
    ].map((path): [string, string] => ["GET", `/api/runs/1${path}`]),
    ["POST", "/api/offers/o/confirm"],
    ["POST", "/api/retention/report"],
    ["POST", "/api/runners"],
    ["POST", "/api/runners/heartbeat"],
    ["POST", "/api/runners/mac-1/reconcile"],
    ...[
      "artifacts",
      "clean-base",
      "events",
      "integration-calls",
      "permit",
      "progress",
      "publication",
      "qa",
      "secret-releases",
      "status",
      "usage",
      "visual-evidence/batch",
    ].map((path): [string, string] => ["POST", `/api/runs/1/${path}`]),
  ])("a Runner may use %s %s", (method, path) => {
    expect(decide(method, path, ["mac-1"])).toEqual({ ok: true });
  });

  test("a Runner reaches no human operation", () => {
    for (const path of [
      "/api/operations",
      "/api/dispatcher/messages",
      "/api/dispatcher/commands/c-1",
      "/api/commands",
      "/api/triggers",
      "/api/projects",
      "/api/decisions-center/actions",
      "/api/runs/1/acceptance",
      "/api/runs/1/integration",
      "/api/runs/1/retry",
      "/api/factory/settings",
    ])
      expect(decide("POST", path, ["mac-1"])).toEqual({
        ok: false,
        reason: "route-not-allowed",
      });
    for (const path of [
      "/api/access/tokens",
      "/api/factory/settings",
      "/api/projects/shop/variables",
    ])
      expect(decide("GET", path)).toEqual({
        ok: false,
        reason: "route-not-allowed",
      });
  });
});
