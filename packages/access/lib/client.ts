import {
  chmodSync,
  existsSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { isLoopbackHost, isTailnetHost } from "./hosts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface AccessClientOptions {
  baseUrl: string;
  /** Reads `FACTORY_ACCESS_TOKEN_FILE` or `FACTORY_ACCESS_TOKEN`. */
  env: Record<string, string | undefined>;
  fetchImpl?: Fetch;
}

export interface AccessClient {
  readonly baseUrl: string;
  /** Requests a path of the Orchestrator with the current credential. */
  fetch(pathname: string, init?: RequestInit): Promise<Response>;
  /**
   * Replaces the token file with a new token once half of its life has passed.
   * Returns whether it did. Tokens from the environment are never rotated.
   */
  rotateIfDue(now?: Date): Promise<boolean>;
}

function validateBaseUrl(raw: string, authenticated: boolean): string {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Orchestrator URL is invalid");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new Error("Orchestrator URL must use http or https");
  if (url.username || url.password)
    throw new Error("Orchestrator URL must not carry credentials");
  if (!isLoopbackHost(url.hostname)) {
    if (!authenticated)
      throw new Error(
        "Orchestrator URL outside loopback requires FACTORY_ACCESS_TOKEN_FILE",
      );
    // Inside the tailnet WireGuard already encrypts plain HTTP.
    if (url.protocol === "http:" && !isTailnetHost(url.hostname))
      throw new Error("Orchestrator URL outside the tailnet requires https");
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, "")}`;
}

function readTokenFile(file: string): string {
  if (!existsSync(file))
    throw new Error(`access token file not found: ${file}`);
  if ((statSync(file).mode & 0o077) !== 0)
    throw new Error(
      `access token file must be readable only by its owner: ${file}`,
    );
  return readFileSync(file, "utf8").trim();
}

function replaceTokenFile(file: string, token: string): void {
  const next = `${file}.next`;
  writeFileSync(next, `${token}\n`, { mode: 0o600 });
  chmodSync(next, 0o600);
  renameSync(next, file);
}

/** The one way a Runner, the CLI and the MCP adapter reach the Orchestrator. */
export function createAccessClient(options: AccessClientOptions): AccessClient {
  const { env } = options;
  const fetchImpl: Fetch = options.fetchImpl ?? fetch;
  const file = env.FACTORY_ACCESS_TOKEN_FILE;
  // Read per request: another process may have rotated the file.
  const token = (): string | undefined =>
    file ? readTokenFile(file) : env.FACTORY_ACCESS_TOKEN || undefined;
  const baseUrl = validateBaseUrl(options.baseUrl, token() !== undefined);
  let life: { startsAt: number; expiresAt: number } | null = null;

  const request: AccessClient["fetch"] = (pathname, init = {}) => {
    const credential = token();
    const headers = {
      ...Object.fromEntries(new Headers(init.headers)),
      ...(credential ? { authorization: `Bearer ${credential}` } : {}),
    };
    // A redirect could carry the credential to another host.
    return fetchImpl(`${baseUrl}${pathname}`, {
      ...init,
      headers,
      redirect: "error",
    });
  };

  return {
    baseUrl,
    fetch: request,
    async rotateIfDue(now = new Date()) {
      if (!file) return false;
      if (!life) {
        const response = await request("/api/access/self");
        if (!response.ok) return false;
        const self = (await response.json()) as {
          createdAt?: string;
          expiresAt?: string;
        };
        // Without required authentication there is no token to rotate.
        if (!self.createdAt || !self.expiresAt) return false;
        life = {
          startsAt: Date.parse(self.createdAt),
          expiresAt: Date.parse(self.expiresAt),
        };
      }
      if (now.getTime() < (life.startsAt + life.expiresAt) / 2) return false;
      const response = await request("/api/access/rotate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!response.ok)
        throw new Error(`access token rotation failed (${response.status})`);
      const next = (await response.json()) as {
        token: string;
        createdAt: string;
        expiresAt: string;
      };
      replaceTokenFile(file, next.token);
      life = {
        startsAt: Date.parse(next.createdAt),
        expiresAt: Date.parse(next.expiresAt),
      };
      return true;
    },
  };
}
