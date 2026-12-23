import type { AccessClient } from "@software-factory/access";

export interface RunnerClient {
  get<T>(path: string): Promise<T>;
  post<T>(path: string, body: unknown, timeoutMs?: number): Promise<T>;
}

export class RunnerClientError extends Error {
  readonly method?: "GET" | "POST";
  readonly pathname?: string;
  readonly status: number;
  fencingReason?: string;

  constructor(message: string, status: number);
  constructor(
    method: "GET" | "POST",
    pathname: string,
    status: number,
    message: string,
  );
  constructor(
    methodOrMessage: "GET" | "POST" | string,
    pathnameOrStatus: string | number,
    status?: number,
    message?: string,
  ) {
    if (typeof pathnameOrStatus === "number") {
      super(methodOrMessage);
      this.status = pathnameOrStatus;
    } else {
      const method = methodOrMessage as "GET" | "POST";
      const resolvedStatus = status ?? 0;
      super(
        `${method} ${pathnameOrStatus} failed (${resolvedStatus}): ${message ?? "unknown error"}`,
      );
      this.method = method;
      this.pathname = pathnameOrStatus;
      this.status = resolvedStatus;
    }
    this.name = "RunnerClientError";
  }
}

export function createClient(access: AccessClient): RunnerClient {
  const request = async <T>(
    method: "GET" | "POST",
    pathname: string,
    body?: unknown,
    timeoutMs = 15_000,
  ): Promise<T> => {
    const response = await access.fetch(pathname, {
      signal: AbortSignal.timeout(timeoutMs),
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = (await response.json()) as T & {
      error?: string;
      fencing?: { reason?: unknown };
    };
    if (!response.ok) {
      const error = new RunnerClientError(
        method,
        pathname,
        response.status,
        data.error ?? "unknown error",
      );
      if (typeof data.fencing?.reason === "string")
        error.fencingReason = data.fencing.reason;
      throw error;
    }
    return data;
  };

  return {
    get: (pathname) => request("GET", pathname),
    post: (pathname, body, timeoutMs) =>
      request("POST", pathname, body, timeoutMs),
  };
}
