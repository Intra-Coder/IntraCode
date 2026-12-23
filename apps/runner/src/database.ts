import { execFileSync } from "node:child_process";
import type { OwnershipProof, ResourceEntry } from "@software-factory/core";
import { manifestResourceEntries } from "./ownership";
import type { RunManifest } from "./runtime";

const PROTECTED_DATABASES = new Set(["postgres", "template0", "template1"]);

export type DatabaseProvenance = "postgres-marker" | "run-binding";

function validDatabaseName(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.trim() !== "" &&
    value.length <= 63 &&
    !value.includes("\0")
  );
}

function sqlLiteral(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function sqlIdentifier(value: string): string {
  return `"${value.replaceAll('"', '""')}"`;
}

export function sanitizeDatabaseReason(
  reason: string,
  secrets: readonly string[] = [],
): string {
  let safe = reason;
  for (const secret of secrets) {
    if (secret && secret.length >= 3) safe = safe.replaceAll(secret, "[redacted]");
  }
  safe = safe.replace(/(password\s*=\s*)\S+/gi, "$1[redacted]");
  safe = safe.replace(/(postgres(?:ql)?:\/\/)[^\s/@]+@/gi, "$1[redacted]@");
  return safe.trim() || "database operation failed";
}

type ConnectionConfig =
  | { ok: true; env: Record<string, string>; secrets: string[] }
  | { ok: false };

function parseConnectionString(connectionString: string): ConnectionConfig {
  if (!connectionString || connectionString.trim() === "") {
    return { ok: false };
  }
  let parsed: URL;
  try {
    parsed = new URL(connectionString);
  } catch {
    return { ok: false };
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return { ok: false };
  }
  const env: Record<string, string> = {};
  const database = decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
  if (database) env.PGDATABASE = database;
  const host = parsed.searchParams.get("host") || parsed.hostname;
  if (host) env.PGHOST = host;
  const port = parsed.searchParams.get("port") || parsed.port;
  if (port) env.PGPORT = port;
  const user = parsed.username
    ? decodeURIComponent(parsed.username)
    : parsed.searchParams.get("user");
  if (user) env.PGUSER = user;
  const password = parsed.password
    ? decodeURIComponent(parsed.password)
    : parsed.searchParams.get("password");
  if (password) env.PGPASSWORD = password;
  const sslmode = parsed.searchParams.get("sslmode");
  if (sslmode) env.PGSSLMODE = sslmode;
  const secrets = [
    connectionString,
    password ?? "",
    decodeURIComponent(parsed.password ?? ""),
  ].filter(Boolean);
  return { ok: true, env, secrets };
}

function runPsql(
  psql: string,
  config: ConnectionConfig,
  sql: string,
  timeoutMs: number,
): { ok: true; stdout: string } | { ok: false; reason: string } {
  if (!config.ok) {
    return { ok: false, reason: "database connection is not configured" };
  }
  try {
    const stdout = execFileSync(
      psql,
      ["-X", "-q", "-A", "-t", "-v", "ON_ERROR_STOP=1", "-c", sql],
      {
        encoding: "utf8",
        timeout: timeoutMs,
        stdio: ["ignore", "pipe", "pipe"],
        maxBuffer: 16 * 1024 * 1024,
        env: { ...process.env, ...config.env },
      },
    );
    return { ok: true, stdout: stdout.trim() };
  } catch (error) {
    const failure = error as { stderr?: string | Buffer };
    const stderr =
      typeof failure.stderr === "string"
        ? failure.stderr
        : (failure.stderr?.toString("utf8") ?? "");
    const lastLine = stderr
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .at(-1);
    return {
      ok: false,
      reason: sanitizeDatabaseReason(
        lastLine || "psql failed",
        config.secrets,
      ),
    };
  }
}

export interface DatabaseCatalogEntry {
  name: string;
  owner: string;
  marker: string | null;
  activeConnections: number;
}

export type DatabaseCatalogResult =
  | { ok: true; databases: DatabaseCatalogEntry[] }
  | { ok: false; reason: string };

export type DatabaseInspectionResult =
  | {
      ok: true;
      exists: boolean;
      owner?: string | null;
      marker?: string | null;
      activeConnections: number;
    }
  | { ok: false; reason: string };

export type DatabaseRemovalResult =
  | { ok: true; removed: boolean }
  | { ok: false; reason: string };

export interface DatabaseProvisionRequest {
  database: string;
  runId: string;
  provenance?: DatabaseProvenance;
}

export type DatabaseProvisionResult =
  | {
      ok: true;
      database: string;
      marker: string;
      provenance: DatabaseProvenance;
    }
  | { ok: false; reason: string };

export interface DatabaseAdapter {
  catalog(): DatabaseCatalogResult;
  inspect(database: string): DatabaseInspectionResult;
  provision(request: DatabaseProvisionRequest): DatabaseProvisionResult;
  remove(database: string): DatabaseRemovalResult;
}

export function runDatabaseMarker(runId: string): string {
  return `run:${runId}`;
}

export function runDatabaseRole(runId: string): string {
  return `sf_run_${runId.replaceAll("-", "")}`;
}

export function verifyDatabaseProvenance(
  runId: string,
  proof: { provenance: unknown; marker: unknown },
  live: { marker?: string | null; owner?: string | null },
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (typeof proof.marker !== "string" || proof.marker.trim() === "")
    reasons.push("database provenance proof is incomplete");
  if (proof.provenance === "postgres-marker") {
    if (proof.marker !== runDatabaseMarker(runId))
      reasons.push("database provenance marker is not bound to the run");
    if ((live.marker ?? "") !== proof.marker)
      reasons.push("database provenance marker mismatch");
  } else if (proof.provenance === "run-binding") {
    if (proof.marker !== runDatabaseRole(runId))
      reasons.push("database run binding is not bound to the run");
    if ((live.owner ?? "") !== proof.marker)
      reasons.push("database run binding mismatch");
  } else {
    reasons.push("invalid database provenance proof");
  }
  return { ok: reasons.length === 0, reasons: [...new Set(reasons)] };
}

export function observeRunDatabases(
  manifest: RunManifest,
  adapter: DatabaseAdapter,
): ResourceEntry[] {
  // Legacy v1 manifests have no resources array: materialize the derived
  // worktree/tmp/process entries before pushing observed databases so they are
  // never dropped from recovery or cleanup.
  manifest.resources ??= manifestResourceEntries(manifest);
  let catalog: DatabaseCatalogResult;
  try {
    catalog = adapter.catalog();
  } catch {
    return [];
  }
  if (!catalog.ok) return [];
  const known = new Set<string>();
  for (const raw of manifest.resources) {
    if (
      typeof raw === "object" &&
      raw !== null &&
      raw.kind === "database"
    ) {
      if (typeof raw.name === "string" && raw.name) known.add(raw.name);
      if (
        typeof raw.proof === "object" &&
        raw.proof !== null &&
        raw.proof.type === "database" &&
        typeof raw.proof.database === "string" &&
        raw.proof.database
      )
        known.add(raw.proof.database);
    }
  }
  const marker = runDatabaseMarker(manifest.runId);
  const role = runDatabaseRole(manifest.runId);
  const createdAt = new Date().toISOString();
  const added: ResourceEntry[] = [];
  for (const entry of catalog.databases) {
    if (known.has(entry.name)) continue;
    let proof: OwnershipProof | null = null;
    if (entry.marker === marker) {
      proof = {
        type: "database",
        runId: manifest.runId,
        database: entry.name,
        provenance: "postgres-marker",
        marker,
      };
    } else if (entry.owner === role) {
      proof = {
        type: "database",
        runId: manifest.runId,
        database: entry.name,
        provenance: "run-binding",
        marker: role,
      };
    }
    if (!proof) continue;
    const resource: ResourceEntry = {
      kind: "database",
      name: entry.name,
      proof,
      createdAt,
    };
    known.add(entry.name);
    added.push(resource);
  }
  if (added.length > 0) manifest.resources.push(...added);
  return added;
}

export function defaultRunDatabaseName(runId: string): string {
  return `sf_run_${runId.replaceAll("-", "")}`;
}

/**
 * Delegates temporary database provisioning to the Runner adapter and records
 * the Run-bound provenance proof in the manifest. The caller persists the
 * manifest after this returns.
 */
export function provisionRunDatabase(
  manifest: RunManifest,
  adapter: DatabaseAdapter,
  options: { database?: string; provenance?: DatabaseProvenance } = {},
): DatabaseProvisionResult {
  const database = options.database ?? defaultRunDatabaseName(manifest.runId);
  const provenance = options.provenance ?? "postgres-marker";
  let result: DatabaseProvisionResult;
  try {
    result = adapter.provision({
      database,
      runId: manifest.runId,
      provenance,
    });
  } catch (error) {
    return {
      ok: false,
      reason: `database provisioning failed: ${
        error instanceof Error ? error.message : String(error)
      }`,
    };
  }
  if (!result.ok) return result;
  manifest.resources ??= manifestResourceEntries(manifest);
  const exists = manifest.resources.some(
    (resource) =>
      resource.kind === "database" &&
      resource.proof.type === "database" &&
      resource.proof.database === result.database,
  );
  if (!exists) {
    manifest.resources.push({
      kind: "database",
      name: result.database,
      proof: {
        type: "database",
        runId: manifest.runId,
        database: result.database,
        provenance: result.provenance,
        marker: result.marker,
      },
      createdAt: new Date().toISOString(),
    });
  }
  return result;
}

export interface LocalPostgresAdapterOptions {
  connectionString: string;
  psql?: string;
  timeoutMs?: number;
}

export function createLocalPostgresAdapter(
  options: LocalPostgresAdapterOptions,
): DatabaseAdapter {
  const psql = options.psql ?? "psql";
  const timeoutMs = options.timeoutMs ?? 5000;
  const config = parseConnectionString(options.connectionString);
  return {
    catalog() {
      const sql = `SELECT COALESCE(pg_catalog.json_agg(pg_catalog.json_build_object('name', d.datname, 'owner', pg_catalog.pg_get_userbyid(d.datdba), 'marker', COALESCE(pg_catalog.shobj_description(d.oid, 'pg_database'), ''), 'activeConnections', (SELECT count(*)::int FROM pg_stat_activity a WHERE a.datname = d.datname)) ORDER BY d.datname), '[]'::json) FROM pg_database d WHERE NOT d.datistemplate AND d.datname NOT IN ('postgres', 'template0', 'template1') AND d.datname <> current_database()`;
      const result = runPsql(psql, config, sql, timeoutMs);
      if (!result.ok) return result;
      try {
        const parsed = JSON.parse(result.stdout) as unknown;
        if (!Array.isArray(parsed))
          return { ok: false, reason: "invalid database catalog output" };
        const databases: DatabaseCatalogEntry[] = [];
        for (const raw of parsed) {
          if (typeof raw !== "object" || raw === null)
            return { ok: false, reason: "invalid database catalog output" };
          const entry = raw as Record<string, unknown>;
          if (
            typeof entry.name !== "string" ||
            !entry.name ||
            typeof entry.owner !== "string" ||
            typeof entry.marker !== "string" ||
            typeof entry.activeConnections !== "number" ||
            !Number.isFinite(entry.activeConnections) ||
            entry.activeConnections < 0
          )
            return { ok: false, reason: "invalid database catalog output" };
          databases.push({
            name: entry.name,
            owner: entry.owner,
            marker: entry.marker,
            activeConnections: entry.activeConnections,
          });
        }
        return { ok: true, databases };
      } catch {
        return { ok: false, reason: "invalid database catalog output" };
      }
    },
    inspect(database: string) {
      if (!validDatabaseName(database))
        return { ok: false, reason: "invalid database name" };
      const sql = `SELECT row_to_json(x) FROM (SELECT d.datname AS name, pg_catalog.pg_get_userbyid(d.datdba) AS owner, COALESCE(pg_catalog.shobj_description(d.oid, 'pg_database'), '') AS marker, (SELECT count(*)::int FROM pg_stat_activity a WHERE a.datname = d.datname) AS "activeConnections" FROM pg_database d WHERE d.datname = ${sqlLiteral(database)}) x`;
      const result = runPsql(psql, config, sql, timeoutMs);
      if (!result.ok) return result;
      if (!result.stdout) {
        return {
          ok: true,
          exists: false,
          owner: "",
          marker: null,
          activeConnections: 0,
        };
      }
      try {
        const parsed = JSON.parse(result.stdout) as unknown;
        if (typeof parsed !== "object" || parsed === null)
          return { ok: false, reason: "invalid database inspection output" };
        const row = parsed as Record<string, unknown>;
        if (
          typeof row.owner !== "string" ||
          typeof row.marker !== "string" ||
          typeof row.activeConnections !== "number" ||
          !Number.isFinite(row.activeConnections) ||
          row.activeConnections < 0
        )
          return { ok: false, reason: "invalid database inspection output" };
        return {
          ok: true,
          exists: true,
          owner: row.owner,
          marker: row.marker,
          activeConnections: row.activeConnections,
        };
      } catch {
        return { ok: false, reason: "invalid database inspection output" };
      }
    },
    provision(request: DatabaseProvisionRequest) {
      const provenance = request.provenance ?? "postgres-marker";
      if (!validDatabaseName(request.database))
        return { ok: false, reason: "invalid database name" };
      if (PROTECTED_DATABASES.has(request.database))
        return {
          ok: false,
          reason: `refusing to provision protected database ${request.database}`,
        };
      if (
        typeof request.runId !== "string" ||
        request.runId.trim() === ""
      )
        return { ok: false, reason: "invalid run identity" };
      const marker =
        provenance === "run-binding"
          ? runDatabaseRole(request.runId)
          : runDatabaseMarker(request.runId);
      if (provenance === "run-binding") {
        const roleSql = `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = ${sqlLiteral(marker)}) THEN CREATE ROLE ${sqlIdentifier(marker)} LOGIN; END IF; END $$;`;
        const roleResult = runPsql(psql, config, roleSql, timeoutMs);
        if (!roleResult.ok) {
          return {
            ok: false,
            reason: `database role provisioning failed: ${roleResult.reason}`,
          };
        }
      }
      const createSql =
        provenance === "run-binding"
          ? `CREATE DATABASE ${sqlIdentifier(request.database)} OWNER ${sqlIdentifier(marker)};`
          : `CREATE DATABASE ${sqlIdentifier(request.database)} TEMPLATE template0;`;
      const created = runPsql(psql, config, createSql, timeoutMs);
      if (!created.ok) {
        if (/already exists/i.test(created.reason)) {
          const inspected = this.inspect(request.database);
          if (inspected.ok && inspected.exists) {
            const verified = verifyDatabaseProvenance(
              request.runId,
              { provenance, marker },
              { marker: inspected.marker, owner: inspected.owner },
            );
            if (verified.ok) {
              return {
                ok: true,
                database: request.database,
                marker,
                provenance,
              };
            }
          }
        }
        return {
          ok: false,
          reason: `database creation failed: ${created.reason}`,
        };
      }
      if (provenance === "postgres-marker") {
        const marked = runPsql(
          psql,
          config,
          `COMMENT ON DATABASE ${sqlIdentifier(request.database)} IS ${sqlLiteral(marker)};`,
          timeoutMs,
        );
        if (!marked.ok) {
          this.remove(request.database);
          return {
            ok: false,
            reason: `database provenance marking failed: ${marked.reason}`,
          };
        }
      }
      return { ok: true, database: request.database, marker, provenance };
    },
    remove(database: string) {
      if (!validDatabaseName(database))
        return { ok: false, reason: "invalid database name" };
      if (PROTECTED_DATABASES.has(database))
        return {
          ok: false,
          reason: `refusing to remove protected database ${database}`,
        };
      const result = runPsql(
        psql,
        config,
        `DROP DATABASE ${sqlIdentifier(database)};`,
        timeoutMs,
      );
      if (result.ok) return { ok: true, removed: true };
      if (/does not exist/i.test(result.reason))
        return { ok: true, removed: false };
      return { ok: false, reason: result.reason };
    },
  };
}

export function probeDatabaseConnection(options: {
  connectionString?: string;
  psql?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
} = {}): { ok: true } | { ok: false; reason: string } {
  const connectionString =
    options.connectionString ?? options.env?.FACTORY_DATABASE_URL;
  if (!connectionString || connectionString.trim() === "")
    return { ok: false, reason: "database connection is not configured" };
  const config = parseConnectionString(connectionString);
  if (!config.ok)
    return { ok: false, reason: "database connection is not configured" };
  const psql = options.psql ?? options.env?.FACTORY_PSQL ?? "psql";
  const parsedTimeout = Number(options.timeoutMs ?? 2000);
  const timeoutMs = Number.isFinite(parsedTimeout) && parsedTimeout > 0
    ? parsedTimeout
    : 2000;
  const result = runPsql(psql, config, "SELECT 1;", timeoutMs);
  return result.ok ? { ok: true } : { ok: false, reason: result.reason };
}

export function createDatabaseAdapterFromEnv(
  env: NodeJS.ProcessEnv,
): DatabaseAdapter {
  const connectionString = env.FACTORY_DATABASE_URL;
  if (!connectionString || connectionString.trim() === "") {
    return createUnavailableDatabaseAdapter(
      "database adapter unavailable: FACTORY_DATABASE_URL is not configured",
    );
  }
  const parsedTimeout = Number(env.FACTORY_DATABASE_TIMEOUT_MS ?? 5000);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 5000;
  return createLocalPostgresAdapter({
    connectionString,
    psql: env.FACTORY_PSQL || "psql",
    timeoutMs,
  });
}

export function createUnavailableDatabaseAdapter(
  reason = "database cleanup adapter unavailable",
): DatabaseAdapter {
  return {
    catalog: () => ({ ok: false, reason }),
    inspect: () => ({ ok: false, reason }),
    provision: () => ({ ok: false, reason }),
    remove: () => ({ ok: false, reason }),
  };
}
