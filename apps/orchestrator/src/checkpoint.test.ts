import { afterAll, beforeAll, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { FactoryStore } from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const database = `sf_checkpoint_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
const psql = (sql: string, db = "postgres") =>
  execFileSync("psql", ["-h", "/tmp", "-d", db, "-qAtc", sql]);
const previous = crypto.randomUUID();
const next = crypto.randomUUID();
let store: FactoryStore;
let handler: ReturnType<typeof createOrchestratorFetch>;
const get = async (path: string) => {
  const response = await handler(new Request(`http://127.0.0.1:4310${path}`));
  return { status: response.status, body: await response.json() };
};

beforeAll(async () => {
  psql(`CREATE DATABASE "${database}"`);
  store = new FactoryStore(`postgres:///${database}?host=/tmp`);
  await store.init();
  await store.upsertProject({
    id: "shop",
    name: "Shop",
    repoPath: "/tmp/fixture",
    gitRemote: "/tmp/fixture",
    baseBranch: "dev",
    policy: { autonomy: 2 },
  } as any);
  const insert = (id: string, extra: Record<string, string>) => {
    const columns = Object.entries({
      id: `'${id}'`,
      project_id: "'shop'",
      ticket_ref: "'#7'",
      task: "'implement'",
      prompt: "'x'",
      requirements: "'{}'",
      ...extra,
    });
    psql(
      `INSERT INTO runs (${columns.map(([name]) => name)}) VALUES (${columns.map(([, value]) => value)})`,
      database,
    );
  };
  insert(previous, { status: "'failed'", error: "'checks failed'" });
  insert(next, {
    status: "'assigned'",
    assigned_runner: "'r1'",
    previous_run_id: `'${previous}'`,
    lineage_kind: "'retry'",
  });
  const report = "Alterei src/a.ts.";
  psql(
    `INSERT INTO artifacts (id,run_id,kind,path,checksum,metadata,content)
     VALUES ('${crypto.randomUUID()}','${previous}','report','report.md','${createHash("sha256").update(report).digest("hex")}','{}','${report}')`,
    database,
  );
  handler = createOrchestratorFetch(store, {});
});
afterAll(async () => {
  await store?.close();
  psql(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
});

test("only the assigned Runner reads the checkpoint of the earlier Run", async () => {
  expect(await get(`/api/runs/${next}/checkpoint?runnerId=r1`)).toEqual({
    status: 200,
    body: {
      checkpoint: {
        runId: previous,
        lineageKind: "retry",
        status: "failed",
        error: "checks failed",
        report: "Alterei src/a.ts.",
      },
    },
  });
  expect((await get(`/api/runs/${next}/checkpoint?runnerId=r2`)).status).toBe(
    403,
  );
  expect((await get(`/api/runs/${previous}/checkpoint`)).body).toEqual({
    checkpoint: null,
  });
});

test("a report that no longer matches its checksum is left out", async () => {
  psql(`UPDATE artifacts SET content='trocado'`, database);
  expect(await store.getRunCheckpoint(next)).toMatchObject({ report: null });
});
