import { containsSensitiveText, redactSensitiveText } from "./redaction";

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function normalizeKey(key: string): string {
  return key.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export const DECISION_FORBIDDEN_KEYS: ReadonlySet<string> = new Set(
  [
    "reasoning",
    "chainOfThought",
    "chain_of_thought",
    "transcript",
    "transcripts",
    "conversation",
    "conversations",
    "messages",
    "prompt",
    "prompts",
    "thoughts",
    "env",
    "environment",
    "secrets",
    "secret",
    "credentials",
    "credential",
    "authorization",
    "apiKey",
    "api_key",
    "token",
    "tokens",
    "password",
    "passwords",
    "passwd",
    "session",
    "cookie",
    "cookies",
    "headers",
    "rawOutput",
    "toolOutputs",
    "fullConversation",
  ].map((key) => normalizeKey(key)),
);

export function redactAndTrimText(
  value: string,
  knownSecrets: readonly (string | null | undefined)[],
  maxLength: number,
): string {
  return redactSensitiveText(value, knownSecrets).trim().slice(0, maxLength);
}

export function compareCodePoints(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function scanForbiddenContent<R extends string>(
  value: unknown,
  path: string,
  collector: { add(reason: R, error: string): void },
  options: {
    reason: R;
    knownSecrets?: readonly (string | null | undefined)[];
    forbiddenKeys?: ReadonlySet<string>;
    seen?: WeakSet<object>;
  },
): void {
  const knownSecrets = options.knownSecrets ?? [];
  const forbiddenKeys = options.forbiddenKeys ?? DECISION_FORBIDDEN_KEYS;
  const seen = options.seen ?? new WeakSet<object>();
  if (typeof value === "string") {
    if (containsSensitiveText(value, knownSecrets)) {
      collector.add(
        options.reason,
        `sensitive content is not allowed at ${path}`,
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((entry, index) =>
      scanForbiddenContent(entry, `${path}[${index}]`, collector, {
        ...options,
        knownSecrets,
        forbiddenKeys,
        seen,
      }),
    );
    return;
  }
  if (!isRecord(value)) return;
  if (seen.has(value)) return;
  seen.add(value);
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenKeys.has(normalizeKey(key))) {
      collector.add(
        options.reason,
        `forbidden key at ${path}.${key}`,
      );
      continue;
    }
    scanForbiddenContent(child, `${path}.${key}`, collector, {
      ...options,
      knownSecrets,
      forbiddenKeys,
      seen,
    });
  }
}
