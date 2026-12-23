import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

/** Who a request speaks for once its credential was verified. */
export type AccessSubject =
  | { kind: "runner"; runnerId: string }
  | { kind: "operator"; operatorId: string; surface: AccessSurface };

export const ACCESS_SURFACES = ["api", "cli", "mcp", "web"] as const;
export type AccessSurface = (typeof ACCESS_SURFACES)[number];

/** What is persisted about an access token. The secret never is. */
export interface AccessTokenRecord {
  id: string;
  subject: AccessSubject;
  tokenHash: string;
  createdAt: string;
  expiresAt: string;
  revokedAt: string | null;
  rotatedFrom: string | null;
}

export type AccessRefusalReason =
  | "missing-token"
  | "malformed-token"
  | "unknown-token"
  | "expired-token"
  | "revoked-token"
  | "other-runner"
  | "route-not-allowed";

export const DEFAULT_RUNNER_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_OPERATOR_TOKEN_TTL_MS = 12 * 60 * 60 * 1000;
export const MAX_ACCESS_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** How long the previous token of a rotation keeps working. */
export const ACCESS_TOKEN_ROTATION_GRACE_MS = 5 * 60 * 1000;

const TOKEN_PATTERN =
  /^sft_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})_([A-Za-z0-9_-]{43})$/;
const SUBJECT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@:-]{0,127}$/;

const hash = (token: string): string =>
  createHash("sha256").update(token, "utf8").digest("hex");

/** Creates a token. `token` is shown once; only `record` may be persisted. */
export function issueAccessToken(input: {
  subject: AccessSubject;
  now: Date;
  ttlMs?: number;
  rotatedFrom?: string;
}): { token: string; record: AccessTokenRecord } {
  const { subject } = input;
  const subjectId =
    subject.kind === "runner" ? subject.runnerId : subject.operatorId;
  if (!SUBJECT_ID_PATTERN.test(subjectId))
    throw new Error("access token subject id is invalid");
  const ttlMs =
    input.ttlMs ??
    (subject.kind === "runner"
      ? DEFAULT_RUNNER_TOKEN_TTL_MS
      : DEFAULT_OPERATOR_TOKEN_TTL_MS);
  if (
    !Number.isSafeInteger(ttlMs) ||
    ttlMs < 60_000 ||
    ttlMs > MAX_ACCESS_TOKEN_TTL_MS
  )
    throw new Error("access token ttl must be between 1 minute and 30 days");
  const id = randomUUID();
  const token = `sft_${id}_${randomBytes(32).toString("base64url")}`;
  return {
    token,
    record: {
      id,
      subject,
      tokenHash: hash(token),
      createdAt: input.now.toISOString(),
      expiresAt: new Date(input.now.getTime() + ttlMs).toISOString(),
      revokedAt: null,
      rotatedFrom: input.rotatedFrom ?? null,
    },
  };
}

/** Reads the token id of a `Bearer` header without trusting the rest. */
export function parseBearerToken(
  header: string | null,
):
  | { ok: true; id: string; token: string }
  | { ok: false; reason: "missing-token" | "malformed-token" } {
  if (!header) return { ok: false, reason: "missing-token" };
  const token = /^Bearer (\S+)$/i.exec(header)?.[1];
  const id = token && TOKEN_PATTERN.exec(token)?.[1];
  return token && id
    ? { ok: true, id, token }
    : { ok: false, reason: "malformed-token" };
}

export function verifyAccessToken(
  token: string,
  record: AccessTokenRecord | null,
  now: Date,
):
  | { ok: true; subject: AccessSubject }
  | { ok: false; reason: AccessRefusalReason } {
  if (
    !record ||
    !timingSafeEqual(
      Buffer.from(hash(token), "hex"),
      Buffer.from(record.tokenHash, "hex"),
    )
  )
    return { ok: false, reason: "unknown-token" };
  if (record.revokedAt && Date.parse(record.revokedAt) <= now.getTime())
    return { ok: false, reason: "revoked-token" };
  if (Date.parse(record.expiresAt) <= now.getTime())
    return { ok: false, reason: "expired-token" };
  return { ok: true, subject: record.subject };
}

const RUN = "/api/runs/[^/]+";
/** Everything a Runner needs to execute Runs, and nothing else. */
const RUNNER_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
  ["GET", /^\/(health|api\/access\/self)$/],
  [
    "GET",
    new RegExp(
      `^${RUN}(/(context|checkpoint|artifacts/.+|integrations|publication|visual-review|visual-evidence.*|review|rework|validation|qa|lineage))?$`,
    ),
  ],
  ["GET", /^\/api\/projects(\/[^/]+\/references(\/.+)?)?$/],
  ["GET", /^\/api\/(quotas|usage|retention)$/],
  ["POST", /^\/api\/runs\/claim$/],
  ["POST", /^\/api\/offers\/[^/]+\/confirm$/],
  [
    "POST",
    new RegExp(
      `^${RUN}/(progress|clean-base|permit|status|usage|artifacts|events|publication|integration-calls|secret-releases|qa|visual-evidence.*)$`,
    ),
  ],
  ["POST", /^\/api\/runners(\/heartbeat|\/[^/]+\/reconcile)?$/],
  ["POST", /^\/api\/retention\/report$/],
  ["POST", /^\/api\/access\/rotate$/],
];

/**
 * Whether a verified subject may make this request. `runnerIds` are all Runner
 * identities the request claims, in its path and body.
 */
export function authorizeAccess(input: {
  subject: AccessSubject;
  method: string;
  path: string;
  /** The query, which decides whose Runs a list holds. */
  search?: string;
  runnerIds: readonly unknown[];
}): { ok: true } | { ok: false; reason: AccessRefusalReason } {
  const { subject } = input;
  if (subject.kind === "operator") return { ok: true };
  const mustNameItself =
    input.method !== "GET" && input.path !== "/api/access/rotate";
  if (
    input.runnerIds.some((id) => id !== subject.runnerId) ||
    (mustNameItself && input.runnerIds.length === 0)
  )
    return { ok: false, reason: "other-runner" };
  // After a restart, a Runner asks which Runs it still holds.
  const itsActiveRuns =
    input.method === "GET" &&
    input.path === "/api/runs" &&
    input.search ===
      `?assignedRunner=${encodeURIComponent(subject.runnerId)}&active=true`;
  return itsActiveRuns ||
    RUNNER_ROUTES.some(
      ([method, path]) => method === input.method && path.test(input.path),
    )
    ? { ok: true }
    : { ok: false, reason: "route-not-allowed" };
}
