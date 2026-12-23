import { describe, expect, test } from "bun:test";
import {
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  createDatabaseAdapterFromEnv,
  createLocalPostgresAdapter,
} from "./database";

function psqlStub(state: {
  catalog: string;
  inspect: string;
  dropExit?: number;
  dropError?: string;
  inspectExit?: number;
  inspectError?: string;
  createExit?: number;
  createError?: string;
  commentExit?: number;
  commentError?: string;
  failExit?: number;
  failError?: string;
}) {
  const base = realpathSync(mkdtempSync(path.join(tmpdir(), "sf-psql-")));
  const log = path.join(base, "psql.log");
  const envLog = path.join(base, "env.log");
  const script = path.join(base, "psql");
  writeFileSync(
    script,
    `#!/bin/sh
printf 'ARGS:%s\\n' "$*" >> ${JSON.stringify(log)}
printf 'DB:%s HOST:%s PORT:%s USER:%s PASS:%s\\n' "$PGDATABASE" "$PGHOST" "$PGPORT" "$PGUSER" "$PGPASSWORD" >> ${JSON.stringify(envLog)}
sql=""
while [ $# -gt 0 ]; do
  if [ "$1" = "-c" ]; then sql="$2"; shift 2; continue; fi
  shift
done
printf '%s\\n---\\n' "$sql" >> ${JSON.stringify(log)}
case "$sql" in
  *json_agg*)
    ${
      state.failExit
        ? `echo ${JSON.stringify(state.failError ?? "")} >&2; exit ${state.failExit}`
        : `cat <<'EOF'\n${state.catalog}\nEOF`
    }
    exit 0
    ;;
  *row_to_json*)
    ${state.inspectExit ? `echo ${JSON.stringify(state.inspectError ?? "inspect failed")} >&2; exit ${state.inspectExit}` : `cat <<'EOF'\n${state.inspect}\nEOF`}
    exit 0
    ;;
  CREATE\\ DATABASE*|CREATE\\ ROLE*|DO\\ \\$\\$*)
    ${
      state.createExit
        ? `echo ${JSON.stringify(state.createError ?? "create failed")} >&2; exit ${state.createExit}`
        : "exit 0"
    }
    ;;
  COMMENT\\ ON\\ DATABASE*)
    ${
      state.commentExit
        ? `echo ${JSON.stringify(state.commentError ?? "comment failed")} >&2; exit ${state.commentExit}`
        : "exit 0"
    }
    ;;
  DROP*)
    ${
      state.dropExit
        ? `echo ${JSON.stringify(state.dropError ?? "drop failed")} >&2; exit ${state.dropExit}`
        : "exit 0"
    }
    ;;
esac
exit 0
`,
    { mode: 0o755 },
  );
  return {
    base,
    log,
    envLog,
    psql: script,
    readLog: () => readFileSync(log, "utf8"),
    readEnvLog: () => readFileSync(envLog, "utf8"),
  };
}

describe("local PostgreSQL adapter", () => {
  test("passes connection parameters through PG environment, never argv, and sanitizes failures", () => {
    const stub = psqlStub({
      catalog: "[]",
      inspect: "",
      failExit: 2,
      failError: "",
    });
    try {
      const connectionString =
        "postgresql://runner:s3cr3t-pass@db.internal:5433/control?sslmode=require";
      const adapter = createLocalPostgresAdapter({
        connectionString,
        psql: stub.psql,
      });
      const catalog = adapter.catalog();
      expect(catalog.ok).toBeFalse();
      const log = stub.readLog();
      const envLog = stub.readEnvLog();
      expect(log).not.toContain("s3cr3t-pass");
      expect(log).not.toContain(connectionString);
      expect(log).not.toContain("postgresql://");
      expect(envLog).toContain("DB:control");
      expect(envLog).toContain("HOST:db.internal");
      expect(envLog).toContain("PORT:5433");
      expect(envLog).toContain("USER:runner");
      expect(envLog).toContain("PASS:s3cr3t-pass");
      if (!catalog.ok) {
        expect(catalog.reason).not.toContain("s3cr3t-pass");
        expect(catalog.reason).not.toContain(connectionString);
        expect(catalog.reason).not.toContain("ENOENT");
      }
    } finally {
      rmSync(stub.base, { recursive: true, force: true });
    }

    const stderrStub = psqlStub({
      catalog: "[]",
      inspect: "",
      inspectExit: 2,
      inspectError: "password=s3cr3t-pass connection refused",
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString:
          "postgresql://runner:s3cr3t-pass@db.internal:5433/control",
        psql: stderrStub.psql,
      });
      const inspection = adapter.inspect("any_db");
      expect(inspection.ok).toBeFalse();
      if (!inspection.ok) {
        expect(inspection.reason).toContain("connection refused");
        expect(inspection.reason).not.toContain("s3cr3t-pass");
        expect(inspection.reason).toContain("[redacted]");
      }
    } finally {
      rmSync(stderrStub.base, { recursive: true, force: true });
    }
  });

  test("lists databases, inspects sessions and drops only the exact proven identifier", () => {
    const stub = psqlStub({
      catalog: JSON.stringify([
        {
          name: "owned_db",
          owner: "factory",
          marker: "run:abc",
          activeConnections: 0,
        },
        {
          name: "exemplo_test_legacy",
          owner: "factory",
          marker: "",
          activeConnections: 2,
        },
      ]),
      inspect: JSON.stringify({
        name: "owned_db",
        owner: "factory",
        marker: "run:abc",
        activeConnections: 0,
      }),
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: stub.psql,
      });
      const catalog = adapter.catalog();
      expect(catalog.ok).toBeTrue();
      if (catalog.ok) {
        expect(catalog.databases).toEqual([
          {
            name: "owned_db",
            owner: "factory",
            marker: "run:abc",
            activeConnections: 0,
          },
          {
            name: "exemplo_test_legacy",
            owner: "factory",
            marker: "",
            activeConnections: 2,
          },
        ]);
      }
      const inspection = adapter.inspect("owned_db");
      expect(inspection).toEqual({
        ok: true,
        exists: true,
        owner: "factory",
        marker: "run:abc",
        activeConnections: 0,
      });
      expect(adapter.remove("owned_db")).toEqual({ ok: true, removed: true });
      const log = stub.readLog();
      const envLog = stub.readEnvLog();
      expect(envLog).toContain("DB:control HOST:/tmp");
      expect(log).toContain("pg_stat_activity");
      expect(log).toContain("d.datname <> current_database()");
      expect(log).toContain(`WHERE d.datname = 'owned_db'`);
      expect(log).toContain(`DROP DATABASE "owned_db";`);
      expect(log).not.toContain("WITH (FORCE)");
      expect(log).not.toContain('DROP DATABASE "exemplo_test_legacy"');

      const protectedDatabase = adapter.remove("postgres");
      expect(protectedDatabase.ok).toBeFalse();
      if (!protectedDatabase.ok)
        expect(protectedDatabase.reason).toContain("protected");
      expect(stub.readLog()).not.toContain(`DROP DATABASE "postgres"`);
    } finally {
      rmSync(stub.base, { recursive: true, force: true });
    }
  });

  test("provisions temporary databases with canonical Run marker or role binding", () => {
    const markerStub = psqlStub({ catalog: "[]", inspect: "" });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: markerStub.psql,
      });
      const runId = crypto.randomUUID();
      const provisioned = adapter.provision({
        database: "sf_run_marker",
        runId,
        provenance: "postgres-marker",
      });
      expect(provisioned).toEqual({
        ok: true,
        database: "sf_run_marker",
        marker: `run:${runId}`,
        provenance: "postgres-marker",
      });
      const log = markerStub.readLog();
      expect(log).toContain(`CREATE DATABASE "sf_run_marker" TEMPLATE template0;`);
      expect(log).toContain(
        `COMMENT ON DATABASE "sf_run_marker" IS 'run:${runId}';`,
      );
      expect(log).not.toContain("postgres:///control");

      const protectedProvision = adapter.provision({
        database: "postgres",
        runId,
      });
      expect(protectedProvision.ok).toBeFalse();
    } finally {
      rmSync(markerStub.base, { recursive: true, force: true });
    }

    const bindingStub = psqlStub({ catalog: "[]", inspect: "" });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: bindingStub.psql,
      });
      const runId = "11111111-2222-3333-4444-555555555555";
      const role = `sf_run_${runId.replaceAll("-", "")}`;
      const provisioned = adapter.provision({
        database: "sf_run_bound",
        runId,
        provenance: "run-binding",
      });
      expect(provisioned).toEqual({
        ok: true,
        database: "sf_run_bound",
        marker: role,
        provenance: "run-binding",
      });
      const log = bindingStub.readLog();
      expect(log).toContain(`CREATE ROLE "${role}" LOGIN`);
      expect(log).toContain(`CREATE DATABASE "sf_run_bound" OWNER "${role}";`);
    } finally {
      rmSync(bindingStub.base, { recursive: true, force: true });
    }

    const failingComment = psqlStub({
      catalog: "[]",
      inspect: "",
      commentExit: 1,
      commentError: "comment failed",
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: failingComment.psql,
      });
      const provisioned = adapter.provision({
        database: "sf_run_unmarked",
        runId: "11111111-2222-3333-4444-555555555555",
      });
      expect(provisioned.ok).toBeFalse();
      if (!provisioned.ok) expect(provisioned.reason).toContain("marking");
      expect(failingComment.readLog()).toContain(
        `DROP DATABASE "sf_run_unmarked";`,
      );
    } finally {
      rmSync(failingComment.base, { recursive: true, force: true });
    }
  });

  test("handles absent databases, active-connection drop refusal, failures and quotes", () => {
    const absentStub = psqlStub({
      catalog: "[]",
      inspect: "",
      dropExit: 1,
      dropError: `ERROR: database "gone" does not exist`,
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: absentStub.psql,
      });
      expect(adapter.inspect("gone")).toEqual({
        ok: true,
        exists: false,
        activeConnections: 0,
        owner: "",
        marker: null,
      });
      expect(adapter.remove("gone")).toEqual({ ok: true, removed: false });
    } finally {
      rmSync(absentStub.base, { recursive: true, force: true });
    }

    const busyStub = psqlStub({
      catalog: "[]",
      inspect: JSON.stringify({
        name: "busy",
        owner: "factory",
        marker: "run:abc",
        activeConnections: 1,
      }),
      dropExit: 1,
      dropError: `ERROR: database "busy" is being accessed by other users`,
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: busyStub.psql,
      });
      expect(adapter.inspect("busy")).toMatchObject({
        ok: true,
        exists: true,
        activeConnections: 1,
      });
      const busyRemoval = adapter.remove("busy");
      expect(busyRemoval.ok).toBeFalse();
      if (!busyRemoval.ok)
        expect(busyRemoval.reason).toContain("being accessed");
    } finally {
      rmSync(busyStub.base, { recursive: true, force: true });
    }

    const quotedStub = psqlStub({
      catalog: "[]",
      inspect: "",
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: quotedStub.psql,
      });
      expect(adapter.remove(`odd"db`)).toEqual({ ok: true, removed: true });
      expect(quotedStub.readLog()).toContain(`DROP DATABASE "odd""db";`);
    } finally {
      rmSync(quotedStub.base, { recursive: true, force: true });
    }

    const brokenStub = psqlStub({
      catalog: "not-json",
      inspect: "",
      inspectExit: 2,
      inspectError: "psql: connection refused",
    });
    try {
      const adapter = createLocalPostgresAdapter({
        connectionString: "postgres:///control?host=/tmp",
        psql: brokenStub.psql,
      });
      const catalog = adapter.catalog();
      expect(catalog.ok).toBeFalse();
      const inspection = adapter.inspect("any_db");
      expect(inspection.ok).toBeFalse();
      if (!inspection.ok) expect(inspection.reason).toContain("connection refused");
    } finally {
      rmSync(brokenStub.base, { recursive: true, force: true });
    }
  });

  test("defaults to unavailable without FACTORY_DATABASE_URL", () => {
    const unavailable = createDatabaseAdapterFromEnv({});
    const catalog = unavailable.catalog();
    expect(catalog.ok).toBeFalse();
    if (!catalog.ok) expect(catalog.reason).toContain("unavailable");
    expect(unavailable.provision({ database: "x", runId: "r" }).ok).toBeFalse();
  });
});
