import { describe, expect, test } from "bun:test";
import { FactoryStore } from "@software-factory/store";

type QueryRecord = { sql: string; values?: unknown[] };

function makeClient(
  handler: (
    sql: string,
    values?: unknown[],
  ) => Promise<{ rows: Record<string, any>[] }> | { rows: Record<string, any>[] },
) {
  const queries: QueryRecord[] = [];
  const client = {
    queries,
    async query(sql: string, values?: unknown[]) {
      queries.push({ sql, values });
      return handler(sql, values);
    },
    release() {},
  };
  return client;
}

function installPool(
  store: FactoryStore,
  client: ReturnType<typeof makeClient>,
) {
  (store as unknown as { pool: any }).pool = {
    connect: async () => client,
    query: client.query.bind(client),
  };
}

function runRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    project_id: "fixture",
    task: "explore",
    ticket_ref: "TICKET-1",
    prompt: "read",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    model_tier: "economy",
    assigned_runner: "runner-a",
    result: {},
    error: null,
    selection: null,
    progress_seq: 0,
    fencing_token: 2,
    created_at: "2026-12-18T12:00:00.000Z",
    started_at: "2026-12-18T12:00:01.000Z",
    finished_at: null,
    previous_run_id: null,
    lineage_kind: null,
    reassignments: [],
    ...overrides,
  };
}

function makeQueryStore(handler: (sql: string, values?: unknown[]) => Promise<{ rows: Record<string, any>[] }> | { rows: Record<string, any>[] }) {
  const store = new FactoryStore("postgres://unused/invalid");
  const client = makeClient(handler);
  installPool(store, client);
  return { store, client };
}

describe("store fencing and terminal guards", () => {
  test("verifyFencingToken rejects and audits a wrong holder presenting the current token", async () => {
    const events: Array<{ sql: string; values?: unknown[] }> = [];
    const { store } = makeQueryStore((sql, values) => {
      if (sql.includes("FROM runs WHERE id::text = $1")) {
        return { rows: [runRow({ assigned_runner: "runner-b" })] };
      }
      if (sql.includes("INSERT INTO events")) {
        events.push({ sql, values });
        return { rows: [] };
      }
      return { rows: [] };
    });
    const result = await store.verifyFencingToken(
      "11111111-1111-4111-8111-111111111111",
      2,
      { operation: "status", runnerId: "runner-a" },
    );
    expect(result).toMatchObject({
      ok: false,
      status: 409,
      reason: "holder-mismatch",
      currentFencingToken: 2,
      currentRunnerId: "runner-b",
    });
    expect(events).toHaveLength(1);
    expect(events[0]?.values?.[1]).toMatchObject({
      operation: "status",
      runnerId: "runner-a",
      presentedToken: 2,
      reason: "holder-mismatch",
      currentFencingToken: 2,
      currentRunnerId: "runner-b",
    });
  });

  test("completeTerminalRun requires a fencing token unconditionally", async () => {
    const { store, client } = makeQueryStore((sql) => {
      if (sql.includes("SELECT r.*,")) {
        return {
          rows: [
            {
              ...runRow({
                resource_authority: true,
                capacity_authority: true,
                has_shared_rows: false,
                has_pending_capacity: false,
              }),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const result = await store.completeTerminalRun(
      "11111111-1111-4111-8111-111111111111",
      {
        status: "failed",
        runnerId: "runner-a",
        fencingToken: undefined as unknown as number,
        context: {
          mode: "persist",
          content: "{}",
          checksum: "a".repeat(64),
          version: 1,
        },
      },
    );
    expect(result).toBeNull();
    expect(
      client.queries.some((entry) => entry.sql.includes("UPDATE runs")),
    ).toBe(false);
  });

  test("addFencedEvent rejects unknown-Run non-cleanup events but keeps legacy cleanup events", async () => {
    const inserted: unknown[][] = [];
    const { store } = makeQueryStore((sql, values) => {
      if (sql.includes("SELECT * FROM runs WHERE id::text = $1 FOR UPDATE")) {
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO events")) {
        inserted.push(values ?? []);
      }
      return { rows: [] };
    });
    const rejected = await store.addFencedEvent({
      runId: "99999999-9999-4999-8999-999999999999",
      type: "model.failed",
      data: { reason: "synthetic" },
    });
    expect(rejected).toMatchObject({ ok: false, status: 404 });
    expect(inserted).toHaveLength(0);
    const legacy = await store.addFencedEvent({
      runId: "99999999-9999-4999-8999-999999999999",
      type: "cleanup.completed",
      data: { outcome: "completed" },
      idempotencyKey: "cleanup:legacy:1",
    });
    expect(legacy).toEqual({ ok: true });
    expect(inserted).toHaveLength(1);
  });
});

describe("retention cleanup preserves failure classification", () => {
  test("clears run-result payload but keeps result.failure and computes freed bytes", async () => {
    const runId = "44444444-4444-4444-8444-444444444444";
    const oldIso = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString();
    const failure = {
      category: "environment",
      cause: "host-loss",
      functionalRegression: false,
      retryable: true,
      fallback: { dimension: "runner", reason: "environment:host-loss" },
      evidence: [{ source: "run-status", type: "failure-status", value: "failed" }],
      classifiedAt: oldIso,
    };
    const resultValue = { summary: "old result payload", failure };
    const totalBytes = JSON.stringify(resultValue).length;
    const preservedBytes = JSON.stringify({ failure }).length;
    const executed: Array<{ sql: string; values?: unknown[] }> = [];
    const { store } = makeQueryStore((sql, values) => {
      executed.push({ sql, values });
      if (sql.includes("octet_length(result::text)")) {
        return {
          rows: [
            {
              id: runId,
              project_id: "fixture",
              status: "failed",
              result: resultValue,
              created_at: oldIso,
              finished_at: oldIso,
              total_bytes: String(totalBytes),
              preserved_bytes: String(preservedBytes),
              already_cleaned: false,
            },
          ],
        };
      }
      if (sql.includes("SELECT policy FROM projects")) {
        return {
          rows: [
            {
              policy: {
                retention: {
                  ttlSeconds: {
                    artifact: 60,
                    "recovery-copy": 60,
                    "run-result": 60,
                    "recovery-area": 60,
                  },
                },
              },
            },
          ],
        };
      }
      if (sql.includes("FROM run_proofs")) {
        return { rows: [{ kind: "delivery" }] };
      }
      if (sql.includes("SELECT now() AS now")) {
        return { rows: [{ now: new Date() }] };
      }
      if (sql.includes("INSERT INTO retention_cleanups")) {
        return {
          rows: [
            {
              id: "cleanup-run-result",
              item_kind: "run-result",
              item_id: runId,
              project_id: "fixture",
              run_id: runId,
              runner_id: null,
              reason: "retention expired",
              freed_bytes: String(totalBytes - preservedBytes),
              details: { runId, preservedFailure: true },
              cleaned_at: new Date().toISOString(),
            },
          ],
        };
      }
      return { rows: [] };
    });
    const result = await store.cleanRetentionRunResult({
      runId,
      projectId: "fixture",
      reason: "retention expired",
    });
    expect(result.cleaned).toBe(true);
    expect(result.freedBytes).toBe(totalBytes - preservedBytes);
    expect(result.record).toMatchObject({
      itemKind: "run-result",
      itemId: runId,
      freedBytes: totalBytes - preservedBytes,
    });
    const update = executed.find((entry) =>
      entry.sql.includes("UPDATE runs"),
    );
    expect(update?.sql).toContain("jsonb_build_object('failure', result->'failure')");
    expect(
      executed.some(
        (entry) =>
          entry.sql.includes("INSERT INTO events") &&
          entry.values?.[1] === "retention.cleaned",
      ),
    ).toBe(true);
  });
});
