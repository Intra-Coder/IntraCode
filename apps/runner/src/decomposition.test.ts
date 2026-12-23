import { describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerClient } from "./client";
import { writeContextCopy } from "./context";
import { finish, stage } from "./delivery";
import {
  readManifest,
  writeManifest,
  type RunManifest,
} from "./runtime";
import { buildContext } from "./test-helpers";
import { worktreeFixture } from "./test-fixtures";

async function fixtureRun(task: string) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "sf-decompose-")));
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, stdio: "pipe" });
  git("init", "-q");
  git("config", "user.name", "IntraCode");
  git("config", "user.email", "test@example.invalid");
  writeFileSync(join(root, "tracked"), "base");
  git("add", ".");
  git("commit", "-qm", "fixture");
  const runId = crypto.randomUUID();
  const runRoot = join(root, "runs", runId);
  const worktreePath = join(runRoot, "worktree");
  mkdirSync(join(runRoot, "evidence"), { recursive: true });
  const { baseCommit } = worktreeFixture(root, "HEAD", worktreePath);
  const built = buildContext(runId, "test", baseCommit);
  const contextRef = writeContextCopy(runRoot, built.content, {
    version: 1,
    checksum: built.checksum,
  });
  const manifest: RunManifest = writeManifest({
    version: 1,
    runnerId: "test",
    owner: "factory",
    runId,
    runRoot,
    worktreePath,
    repoPath: root,
    baseCommit,
    projectId: "test",
    phase: "running",
    process: null,
    artifacts: [],
    deliveryProof: null,
    context: contextRef,
    contextFacts: {
      baseRef: "refs/remotes/origin/dev",
      task: "explore",
      ticketRef: "TICKET-1",
      prompt: "read",
    },
    createdAt: "",
    updatedAt: "",
  });
  let state = "running";
  const data = new Map<string, unknown>();
  const posts: Array<{ url: string; body: any }> = [];
  const client = {
    async get(url: string) {
      if (url === `/api/runs/${runId}/context?runnerId=test`)
        return {
          runId,
          available: true,
          version: 1,
          checksum: built.checksum,
          content: built.content,
          context: built.context,
        };
      return (
        data.get(url) ?? {
          run: {
            task,
            assignedRunner: "test",
            status: state,
            fencingToken: 3,
            result: { baseCommit },
          },
        }
      );
    },
    async post(url: string, body: any) {
      posts.push({ url, body });
      if (url.endsWith("artifacts")) data.set(url + "/" + body.kind, body);
      if (url.endsWith("status")) state = body.status;
    },
  } as RunnerClient;
  return { root, manifest, client, getState: () => state, data, posts };
}

describe("decompose delivery", () => {
  test("stages, persists and verifies the decomposition artifact with the report", async () => {
    const fixture = await fixtureRun("decompose");
    try {
      const decomposition = JSON.stringify({
        version: 1,
        issue: { repository: "acme/app", number: 7 },
        slices: [
          {
            key: "S1",
            title: "Entrada",
            description: "Criar entrada.",
            dependencies: [],
            readinessCriteria: ["teste passa"],
          },
        ],
      });
      stage(fixture.manifest, "relatório", { ok: true }, [
        {
          kind: "decomposition",
          name: "decomposition.json",
          content: decomposition,
        },
      ]);
      expect(
        fixture.manifest.artifacts.map((artifact) => artifact.kind),
      ).toEqual(["report", "run-summary", "decomposition"]);
      const stored = fixture.manifest.artifacts.find(
        (artifact) => artifact.kind === "decomposition",
      );
      expect(stored && existsSync(stored.path)).toBeTrue();

      await finish(readManifest(fixture.manifest.runRoot)!, fixture.root, fixture.client);
      expect(readManifest(fixture.manifest.runRoot)?.synced).toBeTrue();
      expect(fixture.getState()).toBe("succeeded");
      expect(fixture.data.has(`/api/runs/${fixture.manifest.runId}/artifacts/decomposition`)).toBeTrue();
    } finally {
      rmSync(fixture.root, { recursive: true });
    }
  }, 20000);

  test("a slow finalization keeps the reservation until the Run ends", async () => {
    const fixture = await fixtureRun("explore");
    try {
      stage(fixture.manifest, "relatório", { ok: true });
      const post = fixture.client.post.bind(fixture.client);
      fixture.client.post = async (url: string, body: any) => {
        if (url.endsWith("/artifacts")) await Bun.sleep(80);
        return post(url, body);
      };
      await finish(
        readManifest(fixture.manifest.runRoot)!,
        fixture.root,
        fixture.client,
        undefined,
        { progressIntervalMs: 10 },
      );
      const progress = () =>
        fixture.posts.filter(({ url }) => url.endsWith("/progress"));
      const sent = progress().map(({ body }) => body);
      expect(sent.length).toBeGreaterThan(3);
      expect(sent.map(({ progress }) => progress.seq)).toEqual(
        sent.map((_, index) => index + 1),
      );
      expect(sent[0]).toMatchObject({ runnerId: "test", fencingToken: 3 });
      expect(fixture.getState()).toBe("succeeded");
      await Bun.sleep(40);
      expect(progress()).toHaveLength(sent.length);
    } finally {
      rmSync(fixture.root, { recursive: true });
    }
  }, 20000);

  test("legacy manifest without fencingToken adopts the active server epoch before writes", async () => {
    const fixture = await fixtureRun("explore");
    try {
      expect(readManifest(fixture.manifest.runRoot)?.fencingToken).toBeUndefined();
      stage(fixture.manifest, "relatório", { ok: true });
      await finish(
        readManifest(fixture.manifest.runRoot)!,
        fixture.root,
        fixture.client,
      );
      const stored = readManifest(fixture.manifest.runRoot)!;
      expect(stored.fencingToken).toBe(3);
      expect(stored.synced).toBeTrue();
      const statusPost = fixture.posts.find((post) =>
        post.url.endsWith("/status"),
      );
      expect(statusPost?.body.fencingToken).toBe(3);
      expect(
        fixture.posts
          .filter((post) => post.url.endsWith("/artifacts"))
          .every((post) => post.body.fencingToken === 3),
      ).toBeTrue();
    } finally {
      rmSync(fixture.root, { recursive: true });
    }
  }, 20000);

  test("rejects a decompose delivery without decomposition or with corrupted evidence", async () => {
    const fixture = await fixtureRun("decompose");
    try {
      stage(fixture.manifest, "relatório", { ok: true });
      await expect(
        finish(readManifest(fixture.manifest.runRoot)!, fixture.root, fixture.client),
      ).rejects.toThrow("missing decomposition artifact");

      const fixtureCorrupt = await fixtureRun("decompose");
      try {
        stage(fixtureCorrupt.manifest, "relatório", { ok: true }, [
          {
            kind: "decomposition",
            name: "decomposition.json",
            content: '{"version":1,"slices":[]}',
          },
        ]);
        const artifact = fixtureCorrupt.manifest.artifacts.find(
          (candidate) => candidate.kind === "decomposition",
        )!;
        writeFileSync(artifact.path, "tampered");
        await expect(
          finish(
            readManifest(fixtureCorrupt.manifest.runRoot)!,
            fixtureCorrupt.root,
            fixtureCorrupt.client,
          ),
        ).rejects.toThrow("corrupted");
      } finally {
        rmSync(fixtureCorrupt.root, { recursive: true });
      }
    } finally {
      rmSync(fixture.root, { recursive: true });
    }
  }, 20000);
});
