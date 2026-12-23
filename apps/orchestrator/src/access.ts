import {
  type AccessRefusalReason,
  type AccessSubject,
  type AccessTokenRecord,
  authorizeAccess,
  isPlainObject,
  issueAccessToken,
  parseBearerToken,
  verifyAccessToken,
} from "@software-factory/core";
import { isLoopbackHost, isTailnetHost } from "@software-factory/access";
import type { FactoryStore } from "@software-factory/store";
import { json } from "./http";

type Env = Record<string, string | undefined>;

export interface AccessPolicy {
  /** Address the server binds to. */
  bindHost: string;
  /** Whether every request must carry a credential. */
  required: boolean;
  /** `Host` values accepted besides loopback. */
  allowedHosts: ReadonlySet<string>;
  /** Logins that Tailscale Serve may vouch for as operators. */
  tailscaleOperators: ReadonlySet<string>;
}

const list = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);

/** Reads the exposure settings and refuses the combinations that are unsafe. */
export function resolveAccessPolicy(env: Env): AccessPolicy {
  const bindHost = env.FACTORY_BIND_HOST?.trim() || "127.0.0.1";
  const allowedHosts = new Set(list(env.FACTORY_ALLOWED_HOSTS));
  const tailscaleOperators = new Set(list(env.FACTORY_TAILSCALE_OPERATORS));
  const local = isLoopbackHost(bindHost);
  if (!local && !isTailnetHost(bindHost))
    throw new Error(
      "FACTORY_BIND_HOST must be loopback or a Tailscale address of this host",
    );
  const mode = env.FACTORY_AUTH?.trim() || "auto";
  if (!["auto", "required", "off"].includes(mode))
    throw new Error("FACTORY_AUTH must be auto, required or off");
  const exposed =
    !local || allowedHosts.size > 0 || tailscaleOperators.size > 0;
  if (exposed && mode === "off")
    throw new Error("FACTORY_AUTH=off is only allowed on loopback");
  // Serve strips forged identity headers, but a direct listener does not.
  if (!local && tailscaleOperators.size > 0)
    throw new Error("FACTORY_TAILSCALE_OPERATORS requires a loopback bind");
  if (!local) allowedHosts.add(bindHost.toLowerCase());
  return {
    bindHost,
    required: exposed || mode === "required",
    allowedHosts,
    tailscaleOperators,
  };
}

export function isAllowedHost(policy: AccessPolicy, hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    isLoopbackHost(host) ||
    policy.allowedHosts.has(host) ||
    policy.allowedHosts.has(host.replace(/^\[|\]$/g, ""))
  );
}

function refuse(
  call: { method: string; path: string },
  reason: AccessRefusalReason,
  subject?: AccessSubject,
): Response {
  const who = subject?.kind === "runner" ? ` runner=${subject.runnerId}` : "";
  console.warn(
    `[access] refused ${call.method} ${call.path} reason=${reason}${who}`,
  );
  const forbidden = reason === "other-runner" || reason === "route-not-allowed";
  const response = json(
    { error: "access refused", reason },
    forbidden ? 403 : 401,
  );
  if (!forbidden) response.headers.set("www-authenticate", "Bearer");
  return response;
}

function claimedRunnerIds(url: URL, body: Record<string, unknown>): unknown[] {
  const inPath = /^\/api\/runners\/([^/]+)\/reconcile$/.exec(url.pathname)?.[1];
  return [
    ...(inPath ? [decodeURIComponent(inPath)] : []),
    ...url.searchParams.getAll("runnerId"),
    ...(body.runnerId === undefined ? [] : [body.runnerId]),
    // A registration and a heartbeat describe the Runner itself.
    ...(["/api/runners", "/api/runners/heartbeat"].includes(url.pathname) &&
    body.id !== undefined
      ? [body.id]
      : []),
  ];
}

/** Makes the audited actor the verified one, whatever the client declared. */
function bindOperator(
  body: Record<string, unknown>,
  subject: Extract<AccessSubject, { kind: "operator" }>,
): Record<string, unknown> {
  const { operatorId, surface } = subject;
  const bind = (source: Record<string, unknown>) => ({
    ...source,
    ...(source.actor === undefined
      ? {}
      : { actor: { id: operatorId, surface } }),
    ...(source.surface === undefined ? {} : { surface }),
    ...(isPlainObject(source.confirmation)
      ? { confirmation: { ...source.confirmation, by: operatorId } }
      : {}),
  });
  return {
    ...bind(body),
    ...(isPlainObject(body.input) ? { input: bind(body.input) } : {}),
    actor: { id: operatorId, surface },
  };
}

const publicToken = ({ tokenHash: _, ...record }: AccessTokenRecord) => record;

export type Admission =
  { ok: true; request: Request } | { ok: false; response: Response };

/** Decides whether a request may reach the routes, and as whom. */
export function createAccessGate(
  store: FactoryStore,
  policy: AccessPolicy,
  now: () => Date,
): (request: Request, url: URL) => Promise<Admission> {
  return async (request, url) => {
    const { method } = request;
    const call = { method, path: url.pathname };
    const refused = (reason: AccessRefusalReason, subject?: AccessSubject) =>
      ({ ok: false, response: refuse(call, reason, subject) }) as const;
    const answered = (data: unknown, status = 200) =>
      ({ ok: false, response: json(data, status) }) as const;

    if (!policy.required)
      return call.path === "/api/access/self"
        ? answered({ subject: null, required: false })
        : { ok: true, request };
    if (method === "GET" && call.path === "/health")
      return { ok: true, request };

    let subject: AccessSubject;
    let record: AccessTokenRecord | null = null;
    const login = request.headers.get("tailscale-user-login")?.toLowerCase();
    if (!request.headers.has("authorization") && login) {
      if (!policy.tailscaleOperators.has(login))
        return refused("unknown-token");
      subject = { kind: "operator", operatorId: login, surface: "web" };
    } else {
      const bearer = parseBearerToken(request.headers.get("authorization"));
      if (!bearer.ok) return refused(bearer.reason);
      record = await store.getAccessToken(bearer.id);
      const verified = verifyAccessToken(bearer.token, record, now());
      if (!verified.ok) return refused(verified.reason);
      subject = verified.subject;
    }

    let body: Record<string, unknown> = {};
    if (method !== "GET" && method !== "HEAD" && request.body) {
      const parsed = await request.json().catch(() => undefined);
      if (!isPlainObject(parsed))
        return answered({ error: "a JSON object is required" }, 400);
      body = parsed;
    }
    const allowed = authorizeAccess({
      subject,
      ...call,
      search: url.search,
      runnerIds: claimedRunnerIds(url, body),
    });
    if (!allowed.ok) return refused(allowed.reason, subject);

    if (call.path === "/api/access/self")
      return answered({
        required: true,
        subject,
        ...(record
          ? { createdAt: record.createdAt, expiresAt: record.expiresAt }
          : {}),
      });
    if (call.path === "/api/access/tokens" && method === "GET")
      return answered((await store.listAccessTokens()).map(publicToken));
    if (call.path === "/api/access/rotate" && method === "POST") {
      if (!record)
        return answered({ error: "this identity has no token to rotate" }, 409);
      const issued = issueAccessToken({
        subject,
        now: now(),
        ttlMs: Date.parse(record.expiresAt) - Date.parse(record.createdAt),
        rotatedFrom: record.id,
      });
      await store.createAccessToken(issued.record);
      return answered(
        { ...publicToken(issued.record), token: issued.token },
        201,
      );
    }

    if (method === "GET" || method === "HEAD") return { ok: true, request };
    const headers = new Headers(request.headers);
    headers.delete("authorization");
    headers.delete("content-length");
    return {
      ok: true,
      request: new Request(request.url, {
        method,
        headers,
        body: JSON.stringify(
          subject.kind === "operator" ? bindOperator(body, subject) : body,
        ),
      }),
    };
  };
}
