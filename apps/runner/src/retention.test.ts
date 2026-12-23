import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { RunnerClient } from "./client";
import {
  RECOVERY_RECORD_FILE,
  aggregateRecoveryChecksum,
  treeFiles,
} from "./runtime";
import {
  retentionPendingPath,
  sweepRecoveryRetention,
} from "./retention";

const HOUR = 60 * 60 * 1000;
const oldIso = new Date(Date.now() - 2 * HOUR).toISOString();
const nowIso = new Date().toISOString();

const ttl = {
  artifact: 3600,
  "recovery-copy": 60,
  "run-result": 3600,
  "recovery-area": 3600,
};

function dirBytes(dir: string): number {
  let total = 0;
  for (const name of readdirSync(dir)) {
    const full = path.join(dir, name);
    const stat = lstatSync(full);
    if (stat.isDirectory()) total += dirBytes(full);
    else if (stat.isFile()) total += stat.size;
  }
  return total;
}

function writeRecoveryCopy(input: {
  runtimeRoot: string;
  runId: string;
  relativePath: string;
  createdAt?: string;
  content?: string;
}) {
  const copyDir = path.join(
    input.runtimeRoot,
    "recovery",
    input.runId,
    input.relativePath,
  );
  mkdirSync(path.join(copyDir, "src"), { recursive: true });
  const content = input.content ?? `preserved ${input.runId}`;
  writeFileSync(path.join(copyDir, "notes.txt"), content);
  writeFileSync(path.join(copyDir, "src", "file.txt"), "nested-data");
  const files = treeFiles(copyDir);
  const checksum = aggregateRecoveryChecksum(files);
  const createdAt = input.createdAt ?? oldIso;
  const record = {
    path: copyDir,
    checksum,
    reason: "fixture recovery",
    kind: "worktree",
    relativePath: input.relativePath,
    baseCommit: null,
    files,
    createdAt,
  };
  writeFileSync(
    path.join(copyDir, RECOVERY_RECORD_FILE),
    `${JSON.stringify({ ...record, source: "/protected/repo" }, null, 2)}\n`,
  );
  return { copyDir, record, bytes: dirBytes(copyDir) };
}

function createFixture() {
  const base = realpathSync(
    mkdtempSync(path.join(tmpdir(), "sf-retention-runner-")),
  );
  const runtimeRoot = path.join(base, "runtime");
  mkdirSync(path.join(runtimeRoot, "recovery"), { recursive: true });
  return {
    base,
    runtimeRoot,
    cleanup() {
      rmSync(base, { recursive: true, force: true });
    },
  };
}

function fakeContextClient(input: {
  projects: Array<{
    projectId: string;
    ttlSeconds?: Record<string, number>;
  }>;
  runs: Array<{
    runId: string;
    projectId: string;
    lifecycle: string;
    deliveryPersisted: boolean;
  }>;
}) {
  const reports: Array<{
    runnerId: string;
    items: Array<Record<string, any>>;
  }> = [];
  const client: Pick<RunnerClient, "get" | "post"> = {
    async get<T>(pathname: string): Promise<T> {
      if (pathname !== "/api/retention")
        throw new Error(`unexpected GET ${pathname}`);
      return {
        projects: input.projects.map((project) => ({
          projectId: project.projectId,
          policy: {
            ttlSeconds: { ...ttl, ...(project.ttlSeconds ?? {}) },
          },
        })),
        runs: input.runs,
      } as T;
    },
    async post<T>(pathname: string, body: unknown): Promise<T> {
      if (pathname !== "/api/retention/report")
        throw new Error(`unexpected POST ${pathname}`);
      const report = body as {
        runnerId: string;
        items: Array<Record<string, any>>;
      };
      const cleaned = report.items.filter(
        (item) => item.status === "cleaned",
      );
      const seen = new Set<string>();
      const freshCleaned = cleaned.filter((item) => {
        const key = `${item.itemKind}:${item.itemId}`;
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
      reports.push(structuredClone(report));
      return {
        recorded: report.items.length,
        cleaned: freshCleaned,
        expiredEvents: report.items.filter((item) => item.expired).length,
      } as T;
    },
  };
  return { client, reports };
}

const eligibleRunId = "11111111-1111-4111-8111-111111111111";
const reviewRunId = "22222222-2222-4222-8222-222222222222";
const acceptedRunId = "33333333-3333-4333-8333-333333333333";
const failedRunId = "44444444-4444-4444-8444-444444444444";

const baseContext = {
  projects: [{ projectId: "fixture", ttlSeconds: ttl }],
  runs: [
    {
      runId: eligibleRunId,
      projectId: "fixture",
      lifecycle: "terminal",
      deliveryPersisted: true,
    },
    {
      runId: reviewRunId,
      projectId: "fixture",
      lifecycle: "in-review",
      deliveryPersisted: true,
    },
    {
      runId: acceptedRunId,
      projectId: "fixture",
      lifecycle: "accepted",
      deliveryPersisted: true,
    },
    {
      runId: failedRunId,
      projectId: "fixture",
      lifecycle: "terminal",
      deliveryPersisted: false,
    },
  ],
};

describe("runner recovery retention cleanup", () => {
  test("removes only expired, factory-owned, persisted recovery copies without active consumers and reports reason and freed bytes", async () => {
    const f = createFixture();
    try {
      const eligible = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: eligibleRunId,
        relativePath: "worktree",
      });
      const review = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: reviewRunId,
        relativePath: "worktree",
      });
      const failed = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: failedRunId,
        relativePath: "worktree",
      });
      const accepted = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: acceptedRunId,
        relativePath: "worktree",
        createdAt: nowIso,
      });
      const { client, reports } = fakeContextClient({
        ...baseContext,
        projects: [
          {
            projectId: "fixture",
            ttlSeconds: { ...ttl, "recovery-area": 86_400 },
          },
        ],
      });
      const result = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
        now: new Date(),
      });
      expect(existsSync(eligible.copyDir)).toBe(false);
      expect(existsSync(review.copyDir)).toBe(true);
      expect(existsSync(failed.copyDir)).toBe(true);
      expect(existsSync(accepted.copyDir)).toBe(true);
      expect(result.cleaned).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            itemId: `recovery-copy:${eligibleRunId}:worktree`,
            itemKind: "recovery-copy",
            runId: eligibleRunId,
            projectId: "fixture",
            freedBytes: eligible.bytes,
            reason: expect.stringContaining("retention expired"),
          }),
        ]),
      );
      expect(result.cleaned).toHaveLength(1);
      expect(reports).toHaveLength(1);
      const report = reports[0]!;
      expect(report.runnerId).toBe("runner-a");
      const items = report.items;
      const cleanedItem = items.find(
        (item) => item.itemId === `recovery-copy:${eligibleRunId}:worktree`,
      );
      expect(cleanedItem).toMatchObject({
        itemKind: "recovery-copy",
        status: "cleaned",
        expired: true,
        freedBytes: eligible.bytes,
        approximateBytes: eligible.bytes,
      });
      const reviewItem = items.find(
        (item) => item.itemId === `recovery-copy:${reviewRunId}:worktree`,
      );
      expect(reviewItem).toMatchObject({
        status: "protected",
        expired: true,
        protected: true,
        freedBytes: 0,
      });
      expect(reviewItem!.reasons.join(" ")).toContain("delivery is in review");
      const failedItem = items.find(
        (item) => item.itemId === `recovery-copy:${failedRunId}:worktree`,
      );
      expect(failedItem).toMatchObject({
        status: "deferred",
        freedBytes: 0,
      });
      expect(failedItem!.reasons.join(" ")).toContain("no verified artifact");
      const acceptedItem = items.find(
        (item) => item.itemId === `recovery-copy:${acceptedRunId}:worktree`,
      );
      expect(acceptedItem).toMatchObject({
        status: "protected",
        expired: false,
        protected: true,
      });
      expect(acceptedItem!.reasons.join(" ")).toContain("accepted delivery");
      const serialized = JSON.stringify(report);
      expect(serialized).not.toContain(f.runtimeRoot);
      expect(serialized).not.toContain("/protected/repo");
    } finally {
      f.cleanup();
    }
  });

  test("defers a recovery copy with active consumers until the consumer closes", async () => {
    const f = createFixture();
    try {
      const copy = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: eligibleRunId,
        relativePath: "worktree",
      });
      const openFile = path.join(copy.copyDir, "notes.txt");
      const fd = openSync(openFile, "r");
      const context = {
        ...baseContext,
        projects: [
          {
            projectId: "fixture",
            ttlSeconds: { ...ttl, "recovery-area": 86_400 },
          },
        ],
      };
      try {
        const { client } = fakeContextClient(context);
        const first = await sweepRecoveryRetention({
          runtimeRoot: f.runtimeRoot,
          runnerId: "runner-a",
          client,
        });
        expect(existsSync(copy.copyDir)).toBe(true);
        expect(first.cleaned).toEqual([]);
        expect(
          first.items
            .find((item) => item.itemId === `recovery-copy:${eligibleRunId}:worktree`)
            ?.reasons.join(" "),
        ).toContain("active consumer");
      } finally {
        closeSync(fd);
      }
      const { client } = fakeContextClient(context);
      const second = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
      });
      expect(existsSync(copy.copyDir)).toBe(false);
      expect(second.cleaned).toHaveLength(1);
    } finally {
      f.cleanup();
    }
  });

  test("cleans an expired empty recovery area after its copies and preserves unknown entries and malformed copies", async () => {
    const f = createFixture();
    try {
      const copy = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: eligibleRunId,
        relativePath: "worktree",
      });
      const unknownDir = path.join(
        f.runtimeRoot,
        "recovery",
        reviewRunId,
      );
      mkdirSync(unknownDir, { recursive: true });
      writeFileSync(path.join(unknownDir, "unexpected.txt"), "keep me");
      const malformedRunId = "55555555-5555-4555-8555-555555555555";
      const malformedDir = path.join(
        f.runtimeRoot,
        "recovery",
        malformedRunId,
        "worktree",
      );
      mkdirSync(malformedDir, { recursive: true });
      writeFileSync(
        path.join(malformedDir, RECOVERY_RECORD_FILE),
        JSON.stringify({
          path: malformedDir,
          checksum: "0".repeat(64),
          reason: "bad checksum",
          kind: "worktree",
          relativePath: "worktree",
          baseCommit: null,
          files: [],
          createdAt: oldIso,
        }),
      );
      const sharedDir = path.join(f.runtimeRoot, "recovery", "shared");
      mkdirSync(sharedDir, { recursive: true });
      writeFileSync(path.join(sharedDir, "keep.txt"), "shared");
      const externalTarget = path.join(f.base, "outside");
      mkdirSync(externalTarget);
      writeFileSync(path.join(externalTarget, "outside.txt"), "outside");
      symlinkSync(
        externalTarget,
        path.join(f.runtimeRoot, "recovery", "66666666-6666-4666-8666-666666666666"),
      );

      const { client, reports } = fakeContextClient(baseContext);
      const result = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
        now: new Date(),
      });
      expect(existsSync(copy.copyDir)).toBe(false);
      expect(
        existsSync(path.join(f.runtimeRoot, "recovery", eligibleRunId)),
      ).toBe(false);
      expect(result.cleaned).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            itemId: `recovery-area:${eligibleRunId}`,
            itemKind: "recovery-area",
            freedBytes: 0,
          }),
        ]),
      );
      expect(readFileSync(path.join(unknownDir, "unexpected.txt"), "utf8")).toBe(
        "keep me",
      );
      expect(existsSync(malformedDir)).toBe(true);
      expect(readFileSync(path.join(sharedDir, "keep.txt"), "utf8")).toBe(
        "shared",
      );
      expect(readFileSync(path.join(externalTarget, "outside.txt"), "utf8")).toBe(
        "outside",
      );
      const items = reports[0]!.items;
      expect(
        items.find((item) => item.itemId === `recovery-copy:${malformedRunId}:worktree`),
      ).toMatchObject({
        owner: "unknown",
        status: "preserved",
      });
      expect(
        items.some(
          (item) =>
            item.owner === "unknown" &&
            item.status === "preserved" &&
            Array.isArray(item.reasons) &&
            item.reasons.length > 0,
        ),
      ).toBe(true);
      expect(JSON.stringify(reports[0])).not.toContain("outside.txt");
      expect(JSON.stringify(reports[0])).not.toContain("keep.txt");
    } finally {
      f.cleanup();
    }
  });

  test("persists pending cleanup outcomes locally and retries the report after failure", async () => {
    const f = createFixture();
    try {
      const copy = writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: eligibleRunId,
        relativePath: "worktree",
      });
      const { client, reports } = fakeContextClient(baseContext);
      let failOnce = true;
      const flakyClient: Pick<RunnerClient, "get" | "post"> = {
        get: client.get.bind(client),
        async post<T>(pathname: string, body: unknown): Promise<T> {
          if (failOnce) {
            failOnce = false;
            throw new Error("report transport unavailable");
          }
          return client.post<T>(pathname, body);
        },
      };
      await expect(
        sweepRecoveryRetention({
          runtimeRoot: f.runtimeRoot,
          runnerId: "runner-a",
          client: flakyClient,
          now: new Date(),
        }),
      ).rejects.toThrow("report transport unavailable");
      expect(existsSync(copy.copyDir)).toBe(false);
      const pendingPath = retentionPendingPath(f.runtimeRoot);
      expect(existsSync(pendingPath)).toBe(true);
      const second = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
        now: new Date(),
      });
      expect(second.report?.recorded).toBeGreaterThanOrEqual(1);
      const report = reports.at(-1)!;
      expect(
        report.items.find(
          (item) => item.itemId === `recovery-copy:${eligibleRunId}:worktree`,
        ),
      ).toMatchObject({
        status: "cleaned",
        freedBytes: copy.bytes,
      });
      expect(existsSync(pendingPath)).toBe(false);
    } finally {
      f.cleanup();
    }
  });

  test("repeating a cycle does not remove or report the same cleanup twice", async () => {
    const f = createFixture();
    try {
      writeRecoveryCopy({
        runtimeRoot: f.runtimeRoot,
        runId: eligibleRunId,
        relativePath: "worktree",
      });
      const { client, reports } = fakeContextClient(baseContext);
      const first = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
        now: new Date(),
      });
      expect(first.cleaned.length).toBeGreaterThanOrEqual(1);
      const second = await sweepRecoveryRetention({
        runtimeRoot: f.runtimeRoot,
        runnerId: "runner-a",
        client,
        now: new Date(),
      });
      expect(second.cleaned).toEqual([]);
      expect(reports).toHaveLength(2);
      expect(
        reports[1]!.items.filter((item) => item.status === "cleaned"),
      ).toEqual([]);
      expect(
        reports[1]!.items.some(
          (item) => item.itemId === `recovery-copy:${eligibleRunId}:worktree`,
        ),
      ).toBe(false);
      const hash = createHash("sha256").update("noop").digest("hex");
      expect(hash).toHaveLength(64);
    } finally {
      f.cleanup();
    }
  });
});
