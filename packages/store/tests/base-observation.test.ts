import { expect, test } from "bun:test";
import { withTestStore } from "./helpers";

const ref = "refs/remotes/origin/dev";
const [old, next] = ["a".repeat(40), "b".repeat(40)];

test("a slow observer cannot put an older base back", async () => {
  await withTestStore(async ({ store }) => {
    await store.upsertProject({
      id: "shop",
      name: "Shop",
      repoPath: "/tmp/repo",
      gitRemote: "local",
      baseBranch: "dev",
      policy: { autonomy: 0 },
    });
    const observe = (commit: string, previousCommit: string | null) =>
      store.observeProjectBase({
        projectId: "shop",
        ref,
        commit,
        previousCommit,
      });
    await observe(old, null);

    // Both read the remote while `old` was recorded; the second read it first.
    expect((await observe(next, old))?.changed).toBe(true);
    const late = await observe(old, old);

    expect(late?.changed).toBe(false);
    expect(late?.base.commit).toBe(next);
    expect((await store.getProject("shop"))?.baseSnapshot?.commit).toBe(next);
  });
});
