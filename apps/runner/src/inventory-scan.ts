import {
  readdirSync,
  readFileSync,
  realpathSync,
} from "node:fs";
import path from "node:path";
import {
  RESOURCE_KINDS,
  evaluateCacheBudget,
  summarizeInventory,
  type CleanupPolicy,
  type InventoryResource,
  type PendingResourceSummary,
  type ResourceEntry,
  type ResourceKind,
} from "@software-factory/core";
import {
  verifyDatabaseProvenance,
  type DatabaseAdapter,
  type DatabaseCatalogEntry,
  type DatabaseCatalogResult,
} from "./database";
import {
  isInsidePath,
  isPlainObject,
  lstatOrNull,
  manifestResourceEntries,
  processDisplayName,
  proofMatchesKind,
  unique,
  validateDatabaseProof,
  validateProcessIdentity,
  validateRunPath,
} from "./ownership";
import { RECOVERY_RECORD_FILE } from "./recovery";
import {
  isInside,
  manifestPath,
  processAlive,
  processGroupAlive,
  processMatches,
  readManifest,
  type RunManifest,
} from "./runtime";

export interface InventoryScan {
  generatedAt: string;
  owned: InventoryResource[];
  unknown: InventoryResource[];
  summary: PendingResourceSummary;
  databaseCatalog?: {
    status: "unconfigured" | "ok" | "inconclusive";
    reason?: string;
  };
}

const MAX_BYTES_ENTRIES = 5_000;
const MAX_BYTES_DEPTH = 32;

function isInsideOrEqual(root: string, candidate: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedCandidate = path.resolve(candidate);
  return (
    resolvedCandidate === resolvedRoot ||
    isInsidePath(resolvedRoot, resolvedCandidate)
  );
}

/** Bounded approximate bytes; never traverses outside root or through symlinks. */
export function approximateBytes(target: string, root?: string): number {
  const stat = lstatOrNull(target);
  if (!stat || stat.isSymbolicLink()) return 0;
  if (stat.isFile()) return stat.size;
  if (!stat.isDirectory()) return 0;
  if (root !== undefined && !isInsideOrEqual(root, target)) return 0;
  let visited = 0;
  let total = 0;
  const walk = (dir: string, depth: number) => {
    if (visited >= MAX_BYTES_ENTRIES || depth > MAX_BYTES_DEPTH) return;
    let entries: string[];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      if (visited >= MAX_BYTES_ENTRIES) return;
      visited += 1;
      const full = path.join(dir, entry);
      const entryStat = lstatOrNull(full);
      if (!entryStat || entryStat.isSymbolicLink()) continue;
      if (entryStat.isFile()) total += entryStat.size;
      else if (entryStat.isDirectory()) walk(full, depth + 1);
    }
  };
  walk(target, 0);
  return total;
}

function unknownResource(
  target: string | undefined,
  kind: ResourceKind,
  options: {
    runId?: string | null;
    name?: string;
    createdAt?: string | null;
    reasons: string[];
    bytesRoot?: string;
  },
): InventoryResource {
  const stat = target ? lstatOrNull(target) : null;
  return {
    kind,
    owner: "unknown",
    runId: options.runId ?? null,
    ...(target ? { path: target } : {}),
    ...(options.name ? { name: options.name } : {}),
    approximateBytes:
      target !== undefined
        ? approximateBytes(target, options.bytesRoot)
        : 0,
    createdAt:
      options.createdAt ??
      (stat ? new Date(stat.mtimeMs).toISOString() : null),
    reasons: unique(options.reasons),
  };
}

type CatalogState =
  | { status: "unconfigured" }
  | { status: "ok"; databases: DatabaseCatalogEntry[] }
  | { status: "inconclusive"; reason: string };

function checkRunPath(
  manifest: RunManifest,
  proofRunId: unknown,
  relativePath: unknown,
  declaredPath: unknown,
): { path: string | null; reasons: string[]; exists: boolean } {
  const reasons: string[] = [];
  if (proofRunId !== manifest.runId) {
    reasons.push("ownership proof run identity mismatch");
  }
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    return {
      path: typeof declaredPath === "string" ? declaredPath : null,
      reasons: unique([...reasons, "invalid ownership proof"]),
      exists: false,
    };
  }
  const expected = path.join(manifest.runRoot, relativePath);
  const validation = validateRunPath(manifest, {
    path: typeof declaredPath === "string" ? declaredPath : expected,
    proof: {
      type: "run-path",
      runId: manifest.runId,
      relativePath,
    },
  });
  reasons.push(...validation.reasons.filter((r) => r !== "ownership proof run identity mismatch"));
  if (proofRunId !== manifest.runId && !reasons.includes("ownership proof run identity mismatch")) {
    reasons.push("ownership proof run identity mismatch");
  }
  const listedPath =
    typeof declaredPath === "string" && declaredPath ? declaredPath : expected;
  const listedStat = lstatOrNull(listedPath);
  if (!listedStat) {
    return { path: listedPath, reasons: unique(reasons), exists: false };
  }
  if (reasons.length > 0) {
    return { path: listedPath, reasons: unique(reasons), exists: true };
  }
  if (listedStat.isSymbolicLink()) {
    reasons.push("resource path is a symlink");
  } else {
    try {
      if (realpathSync(listedPath) !== listedPath) {
        reasons.push("resource path is not canonical");
      }
    } catch {
      reasons.push("resource path is not canonical");
    }
  }
  return { path: listedPath, reasons: unique(reasons), exists: true };
}

interface Classification {
  owned: InventoryResource | null;
  unknown: InventoryResource | null;
  claimedPath?: string;
  claimedDatabase?: string;
}

function classifyEntry(
  manifest: RunManifest,
  raw: unknown,
  roots: string,
  catalog: CatalogState,
): Classification {
  if (!isPlainObject(raw)) {
    return {
      owned: null,
      unknown: unknownResource(manifest.runRoot, "temp-dir", {
        runId: manifest.runId,
        createdAt: manifest.createdAt,
        reasons: ["invalid resource record"],
        bytesRoot: roots,
      }),
    };
  }
  const entry = raw as Partial<ResourceEntry>;
  const kind = entry.kind as ResourceKind;
  const declaredPath = typeof entry.path === "string" ? entry.path : undefined;
  const rawDeclaredName =
    typeof entry.name === "string" ? entry.name : undefined;
  const declaredName =
    rawDeclaredName &&
    (kind === "process" || kind === "browser" || kind === "local-service")
      ? processDisplayName(rawDeclaredName)
      : rawDeclaredName;
  const createdAt =
    typeof entry.createdAt === "string" ? entry.createdAt : manifest.createdAt;
  const declaredBytes =
    typeof entry.approximateBytes === "number" &&
    Number.isFinite(entry.approximateBytes)
      ? Math.max(0, entry.approximateBytes)
      : undefined;

  if (!RESOURCE_KINDS.includes(kind)) {
    return {
      owned: null,
      unknown: unknownResource(declaredPath ?? manifest.runRoot, "temp-dir", {
        runId: manifest.runId,
        name: declaredName,
        createdAt,
        reasons: ["unknown resource kind"],
        bytesRoot: roots,
      }),
    };
  }
  const proof = entry.proof;
  if (!isPlainObject(proof) || typeof proof.type !== "string") {
    return {
      owned: null,
      unknown: unknownResource(declaredPath, kind, {
        runId: manifest.runId,
        name: declaredName,
        createdAt,
        reasons: ["invalid ownership proof"],
        bytesRoot: roots,
      }),
      claimedPath: declaredPath,
    };
  }
  if (!proofMatchesKind(kind, proof.type)) {
    return {
      owned: null,
      unknown: unknownResource(declaredPath, kind, {
        runId: manifest.runId,
        name: declaredName,
        createdAt,
        reasons: ["ownership proof does not match resource kind"],
        bytesRoot: roots,
      }),
      claimedPath: declaredPath,
    };
  }

  if (proof.type === "run-path") {
    const check = checkRunPath(
      manifest,
      proof.runId,
      proof.relativePath,
      declaredPath,
    );
    if (!check.path || !check.exists) return { owned: null, unknown: null };
    if (check.reasons.length > 0) {
      return {
        owned: null,
        unknown: unknownResource(check.path, kind, {
          runId: manifest.runId,
          name: declaredName,
          createdAt,
          reasons: check.reasons,
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    return {
      owned: {
        kind,
        owner: "factory",
        runId: manifest.runId,
        path: check.path,
        ...(declaredName ? { name: declaredName } : {}),
        approximateBytes: approximateBytes(check.path, roots),
        createdAt,
      },
      unknown: null,
      claimedPath: declaredPath,
    };
  }

  if (proof.type === "process") {
    const validated = validateProcessIdentity(proof.identity);
    if (!validated.identity) {
      return {
        owned: null,
        unknown: unknownResource(declaredPath, kind, {
          runId: manifest.runId,
          name: declaredName,
          createdAt,
          reasons: validated.reasons,
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    const identity = validated.identity;
    const alive =
      processAlive(identity.pid) || processGroupAlive(identity.pgid);
    if (!alive) return { owned: null, unknown: null };
    if (!processMatches(identity)) {
      return {
        owned: null,
        unknown: unknownResource(declaredPath, kind, {
          runId: manifest.runId,
          name: declaredName ?? processDisplayName(identity.command),
          createdAt,
          reasons: ["process identity diverged"],
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    return {
      owned: {
        kind,
        owner: "factory",
        runId: manifest.runId,
        ...(declaredPath ? { path: declaredPath } : {}),
        name: declaredName ?? processDisplayName(identity.command),
        approximateBytes: declaredBytes ?? 0,
        createdAt,
      },
      unknown: null,
    };
  }

  if (proof.type === "database") {
    const validated = validateDatabaseProof(manifest, entry);
    const reasons = validated.reasons;
    const databaseName =
      declaredName ??
      validated.databaseName ??
      (typeof proof.database === "string" ? proof.database : undefined);
    if (reasons.length > 0) {
      return {
        owned: null,
        unknown: unknownResource(undefined, kind, {
          runId: manifest.runId,
          name: databaseName,
          createdAt,
          reasons,
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
        ...(databaseName !== undefined
          ? { claimedDatabase: databaseName }
          : {}),
      };
    }
    const provenDatabase = proof.database as string;
    if (catalog.status === "inconclusive") {
      return {
        owned: null,
        unknown: unknownResource(undefined, kind, {
          runId: manifest.runId,
          name: provenDatabase,
          createdAt,
          reasons: [`database catalog inconclusive: ${catalog.reason}`],
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
        claimedDatabase: provenDatabase,
      };
    }
    if (catalog.status === "ok") {
      const live = catalog.databases.find(
        (entry) => entry.name === provenDatabase,
      );
      if (!live) {
        return {
          owned: null,
          unknown: null,
          claimedPath: declaredPath,
          claimedDatabase: provenDatabase,
        };
      }
      const provenance = verifyDatabaseProvenance(manifest.runId, proof, {
        marker: live.marker,
        owner: live.owner,
      });
      if (!provenance.ok) {
        return {
          owned: null,
          unknown: unknownResource(undefined, kind, {
            runId: manifest.runId,
            name: provenDatabase,
            createdAt,
            reasons: provenance.reasons,
            bytesRoot: roots,
          }),
          claimedPath: declaredPath,
          claimedDatabase: provenDatabase,
        };
      }
    }
    return {
      owned: {
        kind,
        owner: "factory",
        runId: manifest.runId,
        name: provenDatabase,
        approximateBytes: declaredBytes ?? 0,
        createdAt,
      },
      unknown: null,
      claimedPath: declaredPath,
      claimedDatabase: provenDatabase,
    };
  }

  if (proof.type === "process-and-path") {
    const pathCheck = checkRunPath(
      manifest,
      proof.runId,
      proof.relativePath,
      declaredPath,
    );
    const identityCheck = validateProcessIdentity(proof.identity);
    const reasons = unique([...pathCheck.reasons, ...identityCheck.reasons]);
    if (reasons.length > 0) {
      return {
        owned: null,
        unknown: unknownResource(pathCheck.path ?? declaredPath, kind, {
          runId: manifest.runId,
          name: declaredName,
          createdAt,
          reasons,
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    if (!pathCheck.path || !identityCheck.identity) {
      return {
        owned: null,
        unknown: unknownResource(declaredPath, kind, {
          runId: manifest.runId,
          name: declaredName,
          createdAt,
          reasons: ["invalid ownership proof"],
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    const identity = identityCheck.identity;
    const processAliveNow =
      processAlive(identity.pid) || processGroupAlive(identity.pgid);
    if (!pathCheck.exists) {
      if (!processAliveNow) return { owned: null, unknown: null };
      return {
        owned: null,
        unknown: unknownResource(pathCheck.path, kind, {
          runId: manifest.runId,
          name: declaredName ?? processDisplayName(identity.command),
          createdAt,
          reasons: ["runtime directory is missing; ownership not proven"],
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    if (pathCheck.reasons.length > 0) {
      return {
        owned: null,
        unknown: unknownResource(pathCheck.path, kind, {
          runId: manifest.runId,
          name: declaredName,
          createdAt,
          reasons: pathCheck.reasons,
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    if (!processAliveNow) {
      return {
        owned: {
          kind,
          owner: "factory",
          runId: manifest.runId,
          path: pathCheck.path,
          ...(declaredName ? { name: declaredName } : {}),
          approximateBytes: approximateBytes(pathCheck.path, roots),
          createdAt,
          reasons: ["process already exited; runtime directory remains"],
        },
        unknown: null,
        claimedPath: declaredPath,
      };
    }
    if (!processMatches(identity)) {
      return {
        owned: null,
        unknown: unknownResource(pathCheck.path, kind, {
          runId: manifest.runId,
          name: declaredName ?? processDisplayName(identity.command),
          createdAt,
          reasons: ["process identity diverged"],
          bytesRoot: roots,
        }),
        claimedPath: declaredPath,
      };
    }
    return {
      owned: {
        kind,
        owner: "factory",
        runId: manifest.runId,
        path: pathCheck.path,
        name: declaredName ?? processDisplayName(identity.command),
        approximateBytes: approximateBytes(pathCheck.path, roots),
        createdAt,
      },
      unknown: null,
      claimedPath: declaredPath,
    };
  }

  return {
    owned: null,
    unknown: unknownResource(declaredPath, kind, {
      runId: manifest.runId,
      name: declaredName,
      createdAt,
      reasons: ["invalid ownership proof"],
      bytesRoot: roots,
    }),
    claimedPath: declaredPath,
  };
}

function manifestProblem(runRoot: string): string {
  const file = manifestPath(runRoot);
  const stat = lstatOrNull(file);
  if (!stat) return "manifest missing";
  if (stat.isSymbolicLink()) return "manifest is a symlink";
  return "manifest is invalid";
}

function scanRecoveryArea(
  roots: string,
  recoveryRoot: string,
  owned: InventoryResource[],
  unknown: InventoryResource[],
): void {
  const recoveryStat = lstatOrNull(recoveryRoot);
  if (!recoveryStat) return;
  if (recoveryStat.isSymbolicLink() || !recoveryStat.isDirectory()) {
    unknown.push(
      unknownResource(recoveryRoot, "temp-dir", {
        reasons: [
          recoveryStat.isSymbolicLink()
            ? "recovery directory is a symlink"
            : "recovery entry is not a directory",
        ],
        bytesRoot: roots,
      }),
    );
    return;
  }
  let runDirs: string[] = [];
  try {
    runDirs = readdirSync(recoveryRoot).sort();
  } catch {
    return;
  }
  for (const runName of runDirs) {
    const runDir = path.join(recoveryRoot, runName);
    const runStat = lstatOrNull(runDir);
    if (!runStat) continue;
    if (runStat.isSymbolicLink() || !runStat.isDirectory()) {
      unknown.push(
        unknownResource(runDir, "temp-dir", {
          reasons: ["recovery run entry is not a canonical directory"],
          bytesRoot: roots,
        }),
      );
      continue;
    }
    if (!/^[a-f0-9-]{36}$/.test(runName)) {
      unknown.push(
        unknownResource(runDir, "temp-dir", {
          reasons: ["recovery entry has invalid run identity"],
          bytesRoot: roots,
        }),
      );
      continue;
    }
    const found: string[] = [];
    const visit = (dir: string) => {
      const markerPath = path.join(dir, RECOVERY_RECORD_FILE);
      const markerStat = lstatOrNull(markerPath);
      if (markerStat && !markerStat.isSymbolicLink() && markerStat.isFile()) {
        found.push(dir);
        return;
      }
      let children: string[] = [];
      try {
        children = readdirSync(dir).sort();
      } catch {
        return;
      }
      for (const child of children) {
        const full = path.join(dir, child);
        const stat = lstatOrNull(full);
        if (!stat || stat.isSymbolicLink()) {
          unknown.push(
            unknownResource(full, "temp-dir", {
              runId: runName,
              reasons: ["symlink or unreadable entry in recovery area"],
              bytesRoot: roots,
            }),
          );
          continue;
        }
        if (stat.isDirectory()) visit(full);
        else if (stat.isFile()) {
          unknown.push(
            unknownResource(full, "temp-dir", {
              runId: runName,
              reasons: ["unrecognized recovery entry without record"],
              bytesRoot: roots,
            }),
          );
        }
      }
    };
    visit(runDir);
    if (found.length === 0) {
      unknown.push(
        unknownResource(runDir, "temp-dir", {
          runId: runName,
          reasons: ["recovery area has no recovery record"],
          bytesRoot: roots,
        }),
      );
      continue;
    }
    for (const copyDir of found) {
      let record: Record<string, unknown> | null = null;
      try {
        const parsed = JSON.parse(
          readFileSync(path.join(copyDir, RECOVERY_RECORD_FILE), "utf8"),
        ) as unknown;
        if (isPlainObject(parsed)) record = parsed;
      } catch {
        record = null;
      }
      if (!record || !isInside(roots, copyDir)) {
        unknown.push(
          unknownResource(copyDir, "temp-dir", {
            runId: runName,
            reasons: ["invalid recovery record or path outside runtime root"],
            bytesRoot: roots,
          }),
        );
        continue;
      }
      const kind: ResourceKind =
        typeof record.kind === "string" &&
        (RESOURCE_KINDS as readonly string[]).includes(record.kind)
          ? (record.kind as ResourceKind)
          : "temp-dir";
      const createdAt =
        typeof record.createdAt === "string" ? record.createdAt : null;
      const reasons = ["preserved for manual recovery"];
      if (typeof record.reason === "string" && record.reason.trim()) {
        reasons.push(record.reason);
      }
      owned.push({
        kind,
        owner: "factory",
        runId: runName,
        path: copyDir,
        approximateBytes: approximateBytes(copyDir, roots),
        createdAt,
        reasons: unique(reasons),
      });
    }
  }
}

export function scanInventory(
  runtimeRoot: string,
  now: Date = new Date(),
  database?: DatabaseAdapter,
  policy?: CleanupPolicy,
  options: { catalogResult?: DatabaseCatalogResult } = {},
): InventoryScan {
  const generatedAt = now.toISOString();
  const owned: InventoryResource[] = [];
  const unknown: InventoryResource[] = [];
  const projectByRunId = new Map<string, string>();
  const roots = path.resolve(runtimeRoot);
  let catalogState: CatalogState;
  if (!database) {
    catalogState = { status: "unconfigured" };
  } else {
    let catalogResult: DatabaseCatalogResult;
    if (options.catalogResult !== undefined) {
      catalogResult = options.catalogResult;
    } else {
      try {
        catalogResult = database.catalog();
      } catch (error) {
        catalogResult = {
          ok: false,
          reason:
            error instanceof Error ? error.message : "database catalog failed",
        };
      }
    }
    catalogState = catalogResult.ok
      ? { status: "ok", databases: catalogResult.databases }
      : { status: "inconclusive", reason: catalogResult.reason };
  }
  const claimedDatabases = new Set<string>();

  const runsDirectory = path.join(roots, "runs");
  const runsStat = lstatOrNull(runsDirectory);
  if (runsStat) {
    if (runsStat.isSymbolicLink() || !runsStat.isDirectory()) {
      unknown.push(
        unknownResource(runsDirectory, "temp-dir", {
          reasons: [
            runsStat.isSymbolicLink()
              ? "runtime runs directory is a symlink"
              : "runtime runs entry is not a directory",
          ],
          bytesRoot: roots,
        }),
      );
    } else {
      let runEntries: string[] = [];
      try {
        runEntries = readdirSync(runsDirectory).sort();
      } catch {
        runEntries = [];
      }
      for (const name of runEntries) {
        const runDir = path.join(runsDirectory, name);
        const stat = lstatOrNull(runDir);
        if (!stat) continue;
        if (stat.isSymbolicLink()) {
          unknown.push(
            unknownResource(runDir, "temp-dir", {
              reasons: ["run directory is a symlink"],
              bytesRoot: roots,
            }),
          );
          continue;
        }
        if (!stat.isDirectory()) {
          unknown.push(
            unknownResource(runDir, "temp-dir", {
              reasons: ["run entry is not a directory"],
              bytesRoot: roots,
            }),
          );
          continue;
        }
        const manifest = readManifest(runDir);
        if (!manifest) {
          unknown.push(
            unknownResource(runDir, "temp-dir", {
              reasons: [manifestProblem(runDir)],
              bytesRoot: roots,
            }),
          );
          continue;
        }
        if (
          path.resolve(manifest.runRoot) !== path.resolve(runDir) ||
          !isInside(roots, path.resolve(manifest.runRoot))
        ) {
          unknown.push(
            unknownResource(runDir, "temp-dir", {
              reasons: ["run root is outside the runtime root"],
              bytesRoot: roots,
            }),
          );
          continue;
        }
        projectByRunId.set(manifest.runId, manifest.projectId);
        const claimed = new Set<string>([
          manifestPath(runDir),
          path.join(runDir, "evidence"),
        ]);
        const entries = manifestResourceEntries(manifest);
        for (const rawEntry of entries) {
          if (
            isPlainObject(rawEntry) &&
            typeof rawEntry.path === "string" &&
            rawEntry.path
          ) {
            claimed.add(rawEntry.path);
          }
          if (isPlainObject(rawEntry) && rawEntry.kind === "database") {
            if (typeof rawEntry.name === "string" && rawEntry.name)
              claimedDatabases.add(rawEntry.name);
            const rawProof = isPlainObject(rawEntry.proof)
              ? (rawEntry.proof as Record<string, unknown>)
              : null;
            if (
              rawProof &&
              typeof rawProof.database === "string" &&
              rawProof.database
            )
              claimedDatabases.add(rawProof.database);
          }
          const classified = classifyEntry(
            manifest,
            rawEntry,
            roots,
            catalogState,
          );
          if (classified.claimedPath) claimed.add(classified.claimedPath);
          if (classified.claimedDatabase)
            claimedDatabases.add(classified.claimedDatabase);
          if (classified.owned) owned.push(classified.owned);
          if (classified.unknown) unknown.push(classified.unknown);
        }
        for (const claimedPath of [...claimed]) {
          let parent = path.dirname(claimedPath);
          while (parent !== runDir && isInside(runDir, parent)) {
            claimed.add(parent);
            parent = path.dirname(parent);
          }
        }
        let children: string[] = [];
        try {
          children = readdirSync(runDir).sort();
        } catch {
          children = [];
        }
        for (const child of children) {
          const childPath = path.join(runDir, child);
          if (claimed.has(childPath)) continue;
          if (child === "ownership.json" || child.startsWith("ownership.json."))
            continue;
          if (child === "evidence") continue;
          unknown.push(
            unknownResource(childPath, "temp-dir", {
              runId: manifest.runId,
              reasons: ["not recorded in ownership manifest"],
              bytesRoot: roots,
            }),
          );
        }
      }
    }
  }

  const rootStat = lstatOrNull(roots);
  if (rootStat?.isDirectory() && !rootStat.isSymbolicLink()) {
    let rootEntries: string[] = [];
    try {
      rootEntries = readdirSync(roots).sort();
    } catch {
      rootEntries = [];
    }
    for (const name of rootEntries) {
      if (name === "runs") continue;
      const childPath = path.join(roots, name);
      if (name === "recovery") {
        scanRecoveryArea(roots, childPath, owned, unknown);
        continue;
      }
      unknown.push(
        unknownResource(childPath, "temp-dir", {
          reasons: ["unrecognized runtime entry"],
          bytesRoot: roots,
        }),
      );
    }
  }

  if (catalogState.status === "ok") {
    for (const entry of catalogState.databases) {
      if (claimedDatabases.has(entry.name)) continue;
      unknown.push(
        unknownResource(undefined, "database", {
          name: entry.name,
          reasons: ["database ownership is not proven"],
          bytesRoot: roots,
        }),
      );
    }
  }

  // A leftover process-and-path directory already listed as another owned
  // path resource (for example the Run worktree) is not hidden residue; avoid
  // duplicating it as a leftover browser/local-service entry.
  const ownedPathByOther = new Set(
    owned
      .filter(
        (resource) =>
          resource.path &&
          resource.kind !== "browser" &&
          resource.kind !== "local-service",
      )
      .map((resource) => resource.path as string),
  );
  for (let index = owned.length - 1; index >= 0; index -= 1) {
    const resource = owned[index]!;
    if (
      (resource.kind === "browser" || resource.kind === "local-service") &&
      resource.path &&
      ownedPathByOther.has(resource.path) &&
      resource.reasons?.some((reason) =>
        reason.includes("runtime directory remains"),
      )
    ) {
      owned.splice(index, 1);
    }
  }

  let summary = summarizeInventory([...owned, ...unknown], generatedAt);
  if (policy) {
    const ownedCaches = owned.filter((resource) => resource.kind === "cache");
    const cacheKey = (resource: InventoryResource) =>
      resource.path ?? `${resource.runId ?? "unknown"}:${resource.name ?? "cache"}`;
    const budget = evaluateCacheBudget(
      ownedCaches.map((resource) => ({
        id: cacheKey(resource),
        runId: resource.runId,
        projectId:
          resource.runId !== null
            ? (projectByRunId.get(resource.runId) ?? null)
            : null,
        approximateBytes: resource.approximateBytes,
        createdAt: resource.createdAt,
      })),
      policy,
    );
    const excessIds = new Set(budget.excessIds);
    for (const resource of ownedCaches) {
      if (excessIds.has(cacheKey(resource))) {
        resource.reasons = unique([
          ...(resource.reasons ?? []),
          "cache exceeds budget",
        ]);
      }
    }
    summary = {
      ...summary,
      cacheBudget: {
        totalBytes: budget.totalBytes,
        budgetBytes: budget.budgetBytes,
        excessBytes: budget.excessBytes,
        overBudget: budget.overBudget,
        excessCount: budget.excessIds.length,
      },
    };
  }

  return {
    generatedAt,
    owned,
    unknown,
    summary,
    ...(catalogState.status === "unconfigured"
      ? { databaseCatalog: { status: "unconfigured" as const } }
      : catalogState.status === "ok"
        ? { databaseCatalog: { status: "ok" as const } }
        : {
            databaseCatalog: {
              status: "inconclusive" as const,
              reason: catalogState.reason,
            },
          }),
  };
}

export {
  isInsideOrEqual,
  MAX_BYTES_DEPTH,
  MAX_BYTES_ENTRIES,
  type CatalogState,
};
