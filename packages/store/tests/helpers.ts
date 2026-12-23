import { Client } from "pg";
import { FactoryStore } from "../index";

function adminConnectionString(): string {
  return (
    process.env.FACTORY_TEST_DATABASE_URL ??
    process.env.FACTORY_DATABASE_URL ??
    "postgres:///postgres?host=/tmp"
  );
}

function databaseUrlFor(base: string, database: string): string {
  const url = new URL(base);
  url.pathname = `/${database}`;
  return url.toString();
}

export interface TestStoreContext {
  store: FactoryStore;
  connectionString: string;
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<T[]>;
  close(): Promise<void>;
}

export async function createTestStore(): Promise<TestStoreContext> {
  const adminUrl = adminConnectionString();
  const database = `sf_store_test_${crypto
    .randomUUID()
    .replaceAll("-", "")
    .slice(0, 16)}`;
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  try {
    await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
  } finally {
    await admin.end();
  }
  const connectionString = databaseUrlFor(adminUrl, database);
  const store = new FactoryStore(connectionString);
  await store.init();
  const client = new Client({ connectionString });
  await client.connect();
  return {
    store,
    connectionString,
    async query(sql, params) {
      const result = await client.query(sql, params);
      return result.rows as never[];
    },
    async close() {
      await client.end().catch(() => {});
      await store.close().catch(() => {});
      const cleanup = new Client({ connectionString: adminUrl });
      await cleanup.connect();
      try {
        // The pool resolves before its backends are gone; dropping by force
        // meanwhile raises an unhandled error in the closing connection.
        for (let attempt = 0; attempt < 40; attempt += 1) {
          const open = await cleanup.query(
            "SELECT 1 FROM pg_stat_activity WHERE datname = $1",
            [database],
          );
          if (open.rowCount === 0) break;
          await Bun.sleep(50);
        }
        await cleanup.query(
          `DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`,
        );
      } catch {
        // Best effort cleanup; unique names avoid cross-test collisions.
      } finally {
        await cleanup.end().catch(() => {});
      }
    },
  };
}

export async function withTestStore(
  run: (context: TestStoreContext) => Promise<void>,
): Promise<void> {
  const context = await createTestStore();
  try {
    await run(context);
  } finally {
    await context.close();
  }
}
