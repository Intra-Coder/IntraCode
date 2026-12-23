import { afterEach, describe, expect, test } from "bun:test";
import {
  chmodSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAccessClient, isLoopbackHost, isTailnetHost } from "../index";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function tokenFile(value: string, mode = 0o600): string {
  const directory = mkdtempSync(path.join(os.tmpdir(), "sf-access-"));
  directories.push(directory);
  const file = path.join(directory, "token");
  writeFileSync(file, value);
  chmodSync(file, mode);
  return file;
}

describe("hosts", () => {
  test("recognises loopback and Tailscale addresses only", () => {
    for (const host of ["127.0.0.1", "localhost", "[::1]"])
      expect(isLoopbackHost(host)).toBe(true);
    for (const host of [
      "100.64.0.1",
      "100.127.255.254",
      "[fd7a:115c:a1e0::1]",
      "factory.example.ts.net",
    ])
      expect(isTailnetHost(host)).toBe(true);
    for (const host of [
      "0.0.0.0",
      "::",
      "100.128.0.1",
      "192.168.0.2",
      "ts.net.evil.com",
      "fd7a:115c:a1e1::1",
    ]) {
      expect(isLoopbackHost(host)).toBe(false);
      expect(isTailnetHost(host)).toBe(false);
    }
  });
});

describe("access client", () => {
  const make = (baseUrl: string, env: Record<string, string> = {}) =>
    createAccessClient({ baseUrl, env });
  const token = { FACTORY_ACCESS_TOKEN: "secret" };

  test("leaves loopback only with a credential and an encrypted path", () => {
    expect(() => make("http://127.0.0.1:4310")).not.toThrow();
    expect(() => make("https://factory.example.ts.net")).toThrow(/loopback/);
    expect(() => make("https://factory.example.ts.net", token)).not.toThrow();
    expect(() => make("http://100.64.0.1:4310", token)).not.toThrow();
    expect(() => make("http://192.168.0.2:4310", token)).toThrow(/https/);
    expect(() => make("https://a:b@factory.example.ts.net", token)).toThrow(
      /credentials/,
    );
    expect(() => make("ftp://127.0.0.1")).toThrow(/http/);
  });

  test("refuses a token file that others can read", () => {
    const file = tokenFile("secret", 0o644);
    expect(() =>
      make("http://127.0.0.1:4310", { FACTORY_ACCESS_TOKEN_FILE: file }),
    ).toThrow(/only by its owner/);
  });

  test("rotates the file after half of the token's life", async () => {
    const file = tokenFile("first\n");
    const seen: string[] = [];
    const client = createAccessClient({
      baseUrl: "http://127.0.0.1:4310",
      env: { FACTORY_ACCESS_TOKEN_FILE: file },
      fetchImpl: async (url, init) => {
        const authorization = new Headers(init?.headers).get("authorization");
        seen.push(`${new URL(url).pathname} ${authorization}`);
        return url.endsWith("/self")
          ? Response.json({
              createdAt: "2026-12-23T00:00:00.000Z",
              expiresAt: "2026-12-24T00:00:00.000Z",
            })
          : Response.json({
              token: "second",
              createdAt: "2026-12-23T12:00:00.000Z",
              expiresAt: "2026-12-24T12:00:00.000Z",
            });
      },
    });
    expect(await client.rotateIfDue(new Date("2026-12-23T11:59:00Z"))).toBe(
      false,
    );
    expect(await client.rotateIfDue(new Date("2026-12-23T12:00:00Z"))).toBe(
      true,
    );
    expect(await client.rotateIfDue(new Date("2026-12-23T12:01:00Z"))).toBe(
      false,
    );
    await client.fetch("/health");
    expect(seen).toEqual([
      "/api/access/self Bearer first",
      "/api/access/rotate Bearer first",
      "/health Bearer second",
    ]);
    expect(readFileSync(file, "utf8")).toBe("second\n");
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });
});
