import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { CleanupPolicy } from "@software-factory/core";
import type {
  DatabaseAdapter,
  DatabaseCatalogResult,
} from "./database";
import {
  scanInventory,
  type InventoryScan,
} from "./inventory-scan";
import { lstatOrNull } from "./ownership";
import { manifestPath } from "./runtime";

export interface InventoryTracker {
  refresh(now?: Date): InventoryScan;
  refreshIfChanged(now?: Date): InventoryScan;
}

export interface InventoryTrackerOptions {
  /**
   * Optional cache window for the PostgreSQL catalog during forced refreshes.
   * Forced refreshes always rescan manifests/files; this avoids spawning psql
   * on every reconciliation poll in production. Tests/default stay fresh.
   */
  catalogCacheMs?: number;
}

const MAX_SIGNATURE_ENTRIES = 20_000;

function hashTree(
  hash: ReturnType<typeof createHash>,
  dir: string,
  prefix: string,
  state: { entries: number },
): void {
  if (state.entries >= MAX_SIGNATURE_ENTRIES) return;
  let names: string[];
  try {
    names = readdirSync(dir).sort();
  } catch {
    hash.update(`${prefix}:unreadable\n`);
    return;
  }
  for (const name of names) {
    if (state.entries >= MAX_SIGNATURE_ENTRIES) {
      hash.update(`${prefix}:truncated\n`);
      return;
    }
    state.entries += 1;
    const full = path.join(dir, name);
    const relative = prefix ? `${prefix}/${name}` : name;
    const stat = lstatOrNull(full);
    if (!stat) {
      hash.update(`${relative}:missing\n`);
      continue;
    }
    hash.update(
      `${relative}:${stat.isSymbolicLink() ? "l" : stat.isDirectory() ? "d" : "f"}:${stat.size}:${stat.mtimeMs}\n`,
    );
    if (
      stat.isFile() &&
      (name === "ownership.json" || name === ".factory-recovery.json")
    ) {
      try {
        hash.update(readFileSync(full));
      } catch {
        hash.update(`${relative}:unreadable\n`);
      }
    }
    if (stat.isDirectory() && !stat.isSymbolicLink()) {
      hashTree(hash, full, relative, state);
    }
  }
}

export function inventorySignature(runtimeRoot: string): string {
  const hash = createHash("sha256");
  const roots = path.resolve(runtimeRoot);
  const rootStat = lstatOrNull(roots);
  if (!rootStat) return "absent";
  hash.update(`root:${rootStat.mtimeMs}:${rootStat.size}\n`);
  hashTree(hash, roots, "", { entries: 0 });
  const runsDirectory = path.join(roots, "runs");
  let runEntries: string[] = [];
  try {
    runEntries = readdirSync(runsDirectory).sort();
  } catch {
    runEntries = [];
  }
  for (const name of runEntries) {
    const file = manifestPath(path.join(runsDirectory, name));
    const manifestStat = lstatOrNull(file);
    if (manifestStat?.isFile() && !manifestStat.isSymbolicLink()) {
      try {
        hash.update(readFileSync(file));
      } catch {
        hash.update("unreadable");
      }
    }
  }
  return hash.digest("hex");
}

export function createInventoryTracker(
  runtimeRoot: string,
  database?: DatabaseAdapter,
  policy?: CleanupPolicy,
  options: InventoryTrackerOptions = {},
): InventoryTracker {
  let signature: string | null = null;
  let current: InventoryScan | null = null;
  let cachedCatalog: { result: DatabaseCatalogResult; at: number } | null =
    null;
  const catalogCacheMs = options.catalogCacheMs ?? 0;
  const catalogFor = (nowMs: number): DatabaseCatalogResult | undefined => {
    if (!database) return undefined;
    if (
      catalogCacheMs > 0 &&
      cachedCatalog &&
      nowMs - cachedCatalog.at < catalogCacheMs
    ) {
      return cachedCatalog.result;
    }
    let result: DatabaseCatalogResult;
    try {
      result = database.catalog();
    } catch (error) {
      result = {
        ok: false,
        reason:
          error instanceof Error ? error.message : "database catalog failed",
      };
    }
    cachedCatalog = { result, at: nowMs };
    return result;
  };
  const refresh = (now: Date = new Date()): InventoryScan => {
    const catalogResult = catalogFor(now.getTime());
    current = scanInventory(runtimeRoot, now, database, policy, {
      ...(catalogResult !== undefined ? { catalogResult } : {}),
    });
    signature = inventorySignature(runtimeRoot);
    return current;
  };
  return {
    refresh,
    refreshIfChanged(now: Date = new Date()): InventoryScan {
      const next = inventorySignature(runtimeRoot);
      if (!current || next !== signature) return refresh(now);
      return current;
    },
  };
}
