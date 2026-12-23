const SENSITIVE_PATTERNS: readonly RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/gi,
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsft_[0-9a-f-]{36}_[A-Za-z0-9_-]{43}/g,
  /\bsk-[A-Za-z0-9_-]{16,}\b/g,
  /\bgh[pousr]_[A-Za-z0-9_]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAIza[A-Za-z0-9_-]{35}/g,
  /\bxox[abeoprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /(?:api[_-]?key|secret|token|password|passwd|authorization)\s*[:=]\s*(?:Bearer\s+)?["']?[A-Za-z0-9_./+=-]{12,}/gi,
  /:\/\/[^/\s:@]+:[^/\s@]+@/g,
];

function knownSecretList(
  knownSecrets: readonly (string | null | undefined)[],
): string[] {
  return knownSecrets
    .filter(
      (secret): secret is string =>
        typeof secret === "string" && secret.length > 0,
    )
    .sort((left, right) => right.length - left.length);
}

export function redactSensitiveText(
  value: string,
  knownSecrets: readonly (string | null | undefined)[] = [],
): string {
  let result = value;
  for (const secret of knownSecretList(knownSecrets)) {
    result = result.split(secret).join("[redacted]");
  }
  for (const pattern of SENSITIVE_PATTERNS) {
    result = result.replace(pattern, "[redacted]");
  }
  return result;
}

export function containsSensitiveText(
  value: string,
  knownSecrets: readonly (string | null | undefined)[] = [],
): boolean {
  return redactSensitiveText(value, knownSecrets) !== value;
}
