import { afterEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true });
});

/** A one-package repository; each test breaks one thing in it. */
function check(change: {
  version?: string;
  locked?: string;
  resolved?: string;
  source?: string;
  style?: string;
  bun?: string;
}) {
  const root = mkdtempSync(join(tmpdir(), "sf-deps-"));
  roots.push(root);
  const version = change.version ?? "8.1.0";
  const manifest = { name: "@acme/db", dependencies: { pg: version } };
  const files: Record<string, unknown> = {
    "package.json": { name: "acme", packageManager: change.bun ?? "bun@1.4.5" },
    "packages/db/package.json": manifest,
    "packages/db/index.ts":
      change.source ?? 'import type { Pool } from "pg";\nexport type P = Pool;',
    "packages/db/index.css": change.style ?? "a { color: red; }",
    "bun.lock": {
      workspaces: {
        "": { name: "acme" },
        "packages/db": {
          ...manifest,
          dependencies: { pg: change.locked ?? version },
        },
      },
      packages: { pg: [`pg@${change.resolved ?? "8.1.0"}`] },
    },
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(
      join(root, path),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  }
  const done = Bun.spawnSync([
    process.execPath,
    join(import.meta.dir, "check.ts"),
    "--root",
    root,
  ]);
  return { code: done.exitCode, output: `${done.stdout}${done.stderr}` };
}

test("a consistent tree passes", () => {
  expect(check({})).toMatchObject({ code: 0 });
});

test.each([
  ["a version range", { version: "^8.1.0" }, "is not an exact version"],
  ["a stale lockfile", { locked: "8.0.0" }, "bun.lock is out of date"],
  ["another resolved version", { resolved: "8.2.0" }, "resolves to 8.2.0"],
  [
    "an undeclared import",
    { source: 'import "pg";\nimport "left-pad";' },
    "imports left-pad without declaring it",
  ],
  [
    "an undeclared package in a style sheet",
    { style: '@font-face { src: url("@acme/font/files/a.woff2"); }' },
    "imports @acme/font without declaring it",
  ],
  ["an unused dependency", { source: "export {};" }, "declares pg without"],
  ["an open Bun version", { bun: "bun@latest" }, "exact Bun version"],
] as const)("%s fails", (_name, change, message) => {
  const { code, output } = check(change);
  expect(code).toBe(1);
  expect(output).toContain(message);
});
