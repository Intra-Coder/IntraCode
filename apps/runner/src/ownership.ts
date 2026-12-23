import { lstatSync } from "node:fs";
import path from "node:path";
import {
  RESOURCE_KIND_METADATA,
  type OwnershipProof,
  type ProcessIdentity,
  type ResourceEntry,
  type ResourceKind,
} from "@software-factory/core";
import type {
  CleanupRecord,
  CleanupResourceOutcome,
  RunManifest,
} from "./runtime";


export function unique(values: string[]): string[] {
  return [...new Set(values)];
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function isPlainObject(
  value: unknown,
): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function lstatOrNull(target: string) {
  try {
    return lstatSync(target);
  } catch {
    return null;
  }
}

export function legacyEntries(m: RunManifest): ResourceEntry[] {
  const entries: ResourceEntry[] = [
    {
      kind: "worktree",
      path: m.worktreePath,
      proof: {
        type: "run-path",
        runId: m.runId,
        relativePath: "worktree",
      },
      createdAt: m.createdAt,
    },
    {
      kind: "temp-dir",
      path: path.join(m.runRoot, "tmp"),
      proof: {
        type: "run-path",
        runId: m.runId,
        relativePath: "tmp",
      },
      createdAt: m.createdAt,
    },
  ];
  if (m.process) {
    entries.push({
      kind: "process",
      name: processDisplayName(m.process.command),
      proof: { type: "process", identity: m.process },
      createdAt: m.createdAt,
    });
  }
  return entries;
}

/**
 * Display name for a process resource: the executable only. The full command
 * line carries Harness arguments (the Run prompt among them), and resource
 * names reach cleanup events, inventory and the API, which never hold secrets.
 * Ownership is proven by `proof.identity`, not by this name.
 */
export function processDisplayName(command: string | undefined): string {
  const [executable = ""] = (command ?? "").trim().split(/\s+/);
  return path.basename(executable) || "process";
}

/**
 * Normalizes a persisted process resource name to its executable. Manifests
 * written before the display-name rule may still hold the full command line in
 * `name`; every read and serialization path derives the safe name from the
 * proof instead of trusting that field.
 */
export function sanitizeProcessEntry(entry: ResourceEntry): ResourceEntry {
  if (entry.kind !== "process") return entry;
  const proof = entry.proof;
  const command =
    proof.type === "process"
      ? proof.identity.command
      : typeof entry.name === "string"
        ? entry.name
        : "";
  const name = processDisplayName(command);
  return entry.name === name ? entry : { ...entry, name };
}

export function sanitizeCleanupResourceName(
  resource: CleanupResourceOutcome,
): CleanupResourceOutcome {
  if (resource.kind !== "process" || typeof resource.name !== "string") {
    return resource;
  }
  const name = processDisplayName(resource.name);
  return name === resource.name ? resource : { ...resource, name };
}

export function sanitizeCleanupRecord(cleanup: CleanupRecord): CleanupRecord {
  const sanitize = (items: CleanupResourceOutcome[]) =>
    items.map(sanitizeCleanupResourceName);
  const resources = sanitize(cleanup.resources);
  const removed = sanitize(cleanup.removed);
  const preserved = sanitize(cleanup.preserved);
  const deferred = sanitize(cleanup.deferred);
  const changed =
    resources.some((item, index) => item !== cleanup.resources[index]) ||
    removed.some((item, index) => item !== cleanup.removed[index]) ||
    preserved.some((item, index) => item !== cleanup.preserved[index]) ||
    deferred.some((item, index) => item !== cleanup.deferred[index]);
  if (!changed) return cleanup;
  return {
    ...cleanup,
    resources,
    removed,
    preserved,
    deferred,
  };
}

export function manifestResourceEntries(m: RunManifest): ResourceEntry[] {
  return m.resources === undefined
    ? legacyEntries(m)
    : m.resources.map(sanitizeProcessEntry);
}

export function resourceId(entry: unknown, index: number): string {
  if (!isPlainObject(entry)) return `invalid:${index}`;
  const kind = typeof entry.kind === "string" ? entry.kind : "invalid";
  const proof = entry.proof;
  if (isPlainObject(proof)) {
    if (proof.type === "run-path" && typeof proof.relativePath === "string") {
      return `${kind}:${proof.relativePath}`;
    }
    if (
      proof.type === "process" &&
      isPlainObject(proof.identity) &&
      typeof proof.identity.pid === "number" &&
      typeof proof.identity.startedAt === "string"
    ) {
      return `${kind}:${proof.identity.pid}:${proof.identity.startedAt}`;
    }
    if (proof.type === "process-and-path") {
      const relative =
        typeof proof.relativePath === "string" ? proof.relativePath : "?";
      const pid = isPlainObject(proof.identity) ? proof.identity.pid : "?";
      return `${kind}:${relative}:${String(pid)}`;
    }
    if (proof.type === "database" && typeof proof.database === "string") {
      return `${kind}:${proof.database}`;
    }
  }
  if (typeof entry.path === "string" && entry.path)
    return `${kind}:${entry.path}`;
  if (typeof entry.name === "string" && entry.name)
    return `${kind}:${entry.name}`;
  return `${kind}:${index}`;
}

export function proofMatchesKind(
  kind: ResourceKind,
  proofType: string,
): boolean {
  const metadata = RESOURCE_KIND_METADATA[kind];
  return (
    metadata !== undefined &&
    (metadata.proofTypes as readonly string[]).includes(proofType)
  );
}

export interface PathValidation {
  ok: boolean;
  path?: string;
  relativePath?: string;
  reasons: string[];
}

export function validateRunPath(
  m: Pick<RunManifest, "runId" | "runRoot">,
  entry: Partial<ResourceEntry>,
  allowedProofTypes: readonly string[] = ["run-path"],
): PathValidation {
  const reasons: string[] = [];
  const proof = entry.proof;
  if (
    !isPlainObject(proof) ||
    typeof proof.type !== "string" ||
    !allowedProofTypes.includes(proof.type)
  ) {
    return {
      ok: false,
      reasons: ["ownership proof does not match resource kind"],
    };
  }
  const proofRecord = proof as Record<string, unknown>;
  if (proofRecord.runId !== m.runId) {
    reasons.push("ownership proof run identity mismatch");
  }
  const relativePath = proofRecord.relativePath;
  if (typeof relativePath !== "string" || relativePath.length === 0) {
    return {
      ok: false,
      reasons: unique([...reasons, "invalid ownership proof"]),
    };
  }
  const segments = relativePath.split(/[\\/]+/);
  if (path.isAbsolute(relativePath) || segments.some((s) => s === "..")) {
    reasons.push("resource path is outside the run runtime root");
  } else if (segments.some((s) => s === "" || s === ".")) {
    reasons.push("invalid ownership proof");
  }
  const expected = path.join(m.runRoot, relativePath);
  if (typeof entry.path !== "string" || entry.path !== expected) {
    reasons.push("resource path does not match ownership proof");
  }
  if (!isInsidePath(m.runRoot, expected)) {
    reasons.push("resource path is outside the run runtime root");
  }
  if (reasons.length > 0) return { ok: false, reasons: unique(reasons) };
  return { ok: true, path: expected, relativePath, reasons: [] };
}

export function isInsidePath(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

export function isSafeProcessNumber(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value > 1
  );
}

export function validateProcessIdentity(value: unknown): {
  identity?: ProcessIdentity;
  reasons: string[];
} {
  if (!isPlainObject(value)) {
    return { reasons: ["invalid process identity proof"] };
  }
  const { pid, pgid, startedAt, command } = value;
  if (
    !isSafeProcessNumber(pid) ||
    !isSafeProcessNumber(pgid) ||
    typeof startedAt !== "string" ||
    startedAt.trim() === "" ||
    typeof command !== "string" ||
    command.trim() === ""
  ) {
    return { reasons: ["invalid process identity proof"] };
  }
  return {
    identity: { pid, pgid, startedAt, command },
    reasons: [],
  };
}

export function validateDatabaseProof(
  m: Pick<RunManifest, "runId">,
  entry: Partial<ResourceEntry>,
): { databaseName?: string; reasons: string[] } {
  if (!isPlainObject(entry.proof) || entry.proof.type !== "database") {
    return { reasons: ["ownership proof does not match resource kind"] };
  }
  const reasons: string[] = [];
  if (entry.proof.runId !== m.runId) {
    reasons.push("ownership proof run identity mismatch");
  }
  if (
    typeof entry.proof.database !== "string" ||
    entry.proof.database.trim() === "" ||
    typeof entry.proof.marker !== "string" ||
    entry.proof.marker.trim() === ""
  ) {
    reasons.push("database provenance proof is incomplete");
  }
  if (
    entry.proof.provenance !== "postgres-marker" &&
    entry.proof.provenance !== "run-binding"
  ) {
    reasons.push("invalid database provenance proof");
  }
  if (
    typeof entry.name === "string" &&
    typeof entry.proof.database === "string" &&
    entry.name !== entry.proof.database
  ) {
    reasons.push("resource name does not match ownership proof");
  }
  return {
    databaseName:
      typeof entry.proof.database === "string"
        ? entry.proof.database
        : undefined,
    reasons: unique(reasons),
  };
}

export function ownsProofType(proof: unknown): proof is OwnershipProof {
  return (
    isPlainObject(proof) &&
    typeof proof.type === "string" &&
    ["run-path", "process", "database", "process-and-path"].includes(
      proof.type,
    )
  );
}
