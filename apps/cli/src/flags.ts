import { readFileSync } from "node:fs";
import {
  type RetroTriggerConfig,
  TASK_KINDS,
  type TaskKind,
} from "@software-factory/core";

export function parseArgs(args: string[]): {
  positionals: string[];
  flags: Map<string, string | boolean>;
} {
  const positionals: string[] = [];
  const flags = new Map<string, string | boolean>();
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const key = token.slice(2);
    const next = args[index + 1];
    if (next && !next.startsWith("--")) {
      flags.set(key, next);
      index += 1;
    } else {
      flags.set(key, true);
    }
  }
  return { positionals, flags };
}

export function stringFlag(
  flags: Map<string, string | boolean>,
  key: string,
): string | undefined {
  const value = flags.get(key);
  return typeof value === "string" ? value : undefined;
}

export function parseModelReferenceFlag(raw: string): {
  id: string;
  version: string;
} {
  const separator = raw.lastIndexOf("@");
  const id = separator > 0 ? raw.slice(0, separator).trim() : "";
  const version = separator > 0 ? raw.slice(separator + 1).trim() : "";
  if (!id || !version) throw new Error("--model must use ID@VERSION");
  return { id, version };
}

function parseNumericFlag(key: string, raw: string): number {
  if (!raw.trim()) throw new Error(`--${key} must be numeric`);
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`--${key} must be numeric`);
  return value;
}

export function numberFlag(
  flags: Map<string, string | boolean>,
  key: string,
  fallback: number,
): number {
  const raw = stringFlag(flags, key);
  if (raw === undefined) return fallback;
  return parseNumericFlag(key, raw);
}

export function optionalNumberFlag(
  flags: Map<string, string | boolean>,
  key: string,
): number | undefined {
  if (!flags.has(key)) return undefined;
  const raw = stringFlag(flags, key);
  if (raw === undefined) throw new Error(`--${key} must be numeric`);
  return parseNumericFlag(key, raw);
}

export function retroTriggerFromFlags(
  flags: Map<string, string | boolean>,
  required: boolean,
): RetroTriggerConfig | undefined {
  const sample = optionalNumberFlag(flags, "sample");
  const since = stringFlag(flags, "since");
  const until = stringFlag(flags, "until");
  const periodRequested = since !== undefined || until !== undefined;
  if (sample !== undefined && periodRequested) {
    throw new Error("use --sample or --since/--until, not both");
  }
  if (sample !== undefined) {
    if (!Number.isSafeInteger(sample) || sample < 1) {
      throw new Error("--sample must be a positive integer");
    }
    return { kind: "sample", sampleSize: sample };
  }
  if (periodRequested) {
    if (!since || !until) {
      throw new Error("period trigger requires --since and --until");
    }
    return { kind: "period", since, until };
  }
  if (required) {
    throw new Error("retro configure requires --sample or --since/--until");
  }
  return undefined;
}

export function jsonObjectFlag(
  flags: Map<string, string | boolean>,
  key: string,
  fileKey?: string,
): Record<string, unknown> | undefined {
  const file = fileKey ? stringFlag(flags, fileKey) : undefined;
  const raw =
    stringFlag(flags, key) ??
    (file ? readFileSync(file, "utf8") : undefined);
  if (raw === undefined) return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error(`--${key} must be valid JSON`);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`--${key} must be a JSON object`);
  }
  return parsed as Record<string, unknown>;
}

export function actorIdFlag(
  flags: Map<string, string | boolean>,
  fallback = "human",
): string {
  return stringFlag(flags, "author")?.trim() || fallback;
}

export function parseLevelMap(
  raw: string | undefined,
  flagName: string,
): Record<string, number> | undefined {
  if (raw === undefined) return undefined;
  const map: Record<string, number> = {};
  for (const entry of raw.split(",")) {
    const trimmed = entry.trim();
    if (!trimmed) continue;
    const index = trimmed.indexOf("=");
    if (index <= 0 || index === trimmed.length - 1)
      throw new Error(
        `--${flagName} requires KEY=LEVEL[,KEY=LEVEL]`,
      );
    const key = trimmed.slice(0, index).trim();
    const level = Number(trimmed.slice(index + 1).trim());
    if (!key || !Number.isInteger(level) || level < 0 || level > 4)
      throw new Error(
        `--${flagName} levels must be integers between 0 and 4`,
      );
    map[key] = level;
  }
  if (!Object.keys(map).length)
    throw new Error(`--${flagName} requires KEY=LEVEL[,KEY=LEVEL]`);
  return map;
}

export function parseViewportFlag(raw: string): {
  width: number;
  height: number;
} {
  const match = /^(\d+)x(\d+)$/i.exec(raw.trim());
  const width = match ? Number(match[1]) : Number.NaN;
  const height = match ? Number(match[2]) : Number.NaN;
  if (
    !match ||
    !Number.isSafeInteger(width) ||
    width <= 0 ||
    !Number.isSafeInteger(height) ||
    height <= 0
  )
    throw new Error("--viewport must be WIDTHxHEIGHT");
  return { width, height };
}

export function parseTaskMap(
  raw: string | undefined,
  flag: string,
): Record<string, TaskKind> {
  const mapping: Record<string, TaskKind> = {};
  if (!raw) return mapping;
  for (const item of raw.split(",")) {
    const entry = item.trim();
    if (!entry) continue;
    const separator = entry.lastIndexOf("=");
    const token = separator > 0 ? entry.slice(0, separator).trim() : "";
    const task = separator > 0 ? entry.slice(separator + 1).trim() : "";
    if (!token || !TASK_KINDS.includes(task as TaskKind)) {
      throw new Error(
        `--${flag} entries must be TOKEN=TASK (TASK one of: ${TASK_KINDS.join(", ")})`,
      );
    }
    mapping[token] = task as TaskKind;
  }
  return mapping;
}

/** What the user typed, already parsed. */
export interface CommandCall {
  command: string;
  action: string | undefined;
  explicitId: string | undefined;
  positionals: string[];
  flags: Map<string, string | boolean>;
}
