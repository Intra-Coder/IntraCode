import { execFileSync } from "node:child_process";
import path from "node:path";
import type { ResourceEntry } from "@software-factory/core";
import { manifestResourceEntries } from "./ownership";
import { isCanonicalDirectory } from "./recovery";
import {
  captureProcessIdentity,
  processResource,
  type ProcessIdentity,
  type RunManifest,
} from "./runtime";

const BROWSER_PATTERN = /chrom(e|ium)|firefox|webkit|playwright|browser/i;

function groupMemberPids(pgid: number): number[] {
  let output: string;
  try {
    output = execFileSync("ps", ["-ax", "-o", "pid=,pgid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
  } catch {
    return [];
  }
  const pids: number[] = [];
  for (const line of output.split(/\r?\n/)) {
    const match = line.trim().match(/^(\d+)\s+(\d+)$/);
    if (!match) continue;
    const pid = Number(match[1]);
    const memberPgid = Number(match[2]);
    if (memberPgid === pgid && Number.isSafeInteger(pid) && pid > 1) {
      pids.push(pid);
    }
  }
  return pids;
}

function alreadyRecorded(m: RunManifest, identity: ProcessIdentity): boolean {
  for (const entry of m.resources ?? []) {
    if (
      entry.kind === "process" ||
      entry.kind === "browser" ||
      entry.kind === "local-service"
    ) {
      const proof = entry.proof;
      if (
        (proof.type === "process" || proof.type === "process-and-path") &&
        proof.identity.pid === identity.pid &&
        proof.identity.startedAt === identity.startedAt
      )
        return true;
    }
  }
  return false;
}

/**
 * Records the Harness leader captured at spawn. An incomplete identity (`ps`
 * failed right after spawn) cannot prove ownership later and would make the
 * manifest fail schema validation, hiding the Run from reconciliation; it is
 * skipped and `observeRunProcessGroup` retries the leader after the attempt.
 */
export function recordHarnessProcess(
  m: RunManifest,
  identity: ProcessIdentity,
): boolean {
  if (!identity.startedAt || !identity.command) return false;
  m.resources ??= manifestResourceEntries(m);
  m.resources.push(processResource(identity));
  m.process = identity;
  return true;
}

/**
 * Observes live descendants in the Run's process group and registers each one
 * with its recorded identity. Browser-looking descendants with a proven
 * `<runRoot>/browser` directory use `process-and-path`; other descendants use
 * the `<runRoot>/service` directory when present, otherwise `process`.
 */
export function observeRunProcessGroup(
  m: RunManifest,
  groupPgid: number,
  options: { leaderPid?: number } = {},
): ResourceEntry[] {
  if (!Number.isSafeInteger(groupPgid) || groupPgid <= 1) return [];
  m.resources ??= manifestResourceEntries(m);
  const browserDir = path.join(m.runRoot, "browser");
  const serviceDir = path.join(m.runRoot, "service");
  const hasBrowserDir = isCanonicalDirectory(browserDir);
  const hasServiceDir = isCanonicalDirectory(serviceDir);
  const added: ResourceEntry[] = [];
  for (const pid of groupMemberPids(groupPgid)) {
    if (options.leaderPid !== undefined && pid === options.leaderPid) {
      // The harness leader is already captured by runProcessGroup onSpawn.
      const recorded = (m.resources ?? []).some((entry) => {
        if (
          entry.kind === "process" &&
          entry.proof.type === "process"
        ) {
          return entry.proof.identity.pid === pid;
        }
        return false;
      });
      if (recorded) continue;
    }
    const identity = captureProcessIdentity(pid);
    if (!identity.startedAt || !identity.command) continue;
    if (identity.pgid !== groupPgid) continue;
    if (alreadyRecorded(m, identity)) continue;
    const createdAt = new Date().toISOString();
    let entry: ResourceEntry;
    if (hasBrowserDir && BROWSER_PATTERN.test(identity.command)) {
      entry = {
        kind: "browser",
        path: browserDir,
        name: "browser",
        proof: {
          type: "process-and-path",
          runId: m.runId,
          relativePath: "browser",
          identity,
        },
        createdAt,
      };
    } else if (hasServiceDir) {
      entry = {
        kind: "local-service",
        path: serviceDir,
        name: "local-service",
        proof: {
          type: "process-and-path",
          runId: m.runId,
          relativePath: "service",
          identity,
        },
        createdAt,
      };
    } else {
      entry = processResource(identity, createdAt);
    }
    m.resources.push(entry);
    added.push(entry);
  }
  return added;
}
