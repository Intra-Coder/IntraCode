import { describe, expect, test } from "bun:test";
import { FactoryStore } from "../index";

describe("malformed UUID lookups", () => {
  test("real store returns not-found/empty without issuing SQL for non-UUID keys", async () => {
    const store = new FactoryStore("postgres:///sf_unused?host=/tmp");
    try {
      expect(await store.getRun("run-command-93")).toBeNull();
      expect(await store.getOperation("op-1")).toBeNull();
      expect(await store.getSlice("slice-1")).toBeNull();
      expect(await store.listArtifacts("run-command-93")).toEqual([]);
      expect(await store.getEvents("run-command-93")).toEqual([]);
      expect(await store.listRunProofs("run-command-93")).toEqual([]);
      expect(await store.listProofs({ runId: "run-command-93" })).toEqual([]);
      expect(await store.getRunIntegrationForRun("run-command-93")).toBeNull();
      expect(
        await store.getRunEnvironmentPublicationForRun("run-command-93"),
      ).toBeNull();
      expect(await store.getRunPublication("run-command-93")).toBeNull();
    } finally {
      await store.close();
    }
  });
});
