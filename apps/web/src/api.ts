import { useCallback, useEffect, useSyncExternalStore } from "react";

const TOKEN_KEY = "software-factory.token";

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly reasons: string[] = [],
  ) {
    super(message);
  }
}

const authorization = (): Record<string, string> => {
  const token = sessionStorage.getItem(TOKEN_KEY);
  return token ? { authorization: `Bearer ${token}` } : {};
};

/** Raw request with the operator's credential, for images and live events. */
export async function request(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const response = await fetch(path, {
    ...init,
    headers: { ...init.headers, ...authorization() },
  });
  if (response.ok) return response;
  const body = (await response.json().catch(() => ({}))) as {
    error?: string;
    reasons?: unknown[];
  };
  if (response.status === 401) setSignedOut(true);
  throw new ApiError(
    body.error ?? `HTTP ${response.status}`,
    response.status,
    (body.reasons ?? []).map(String),
  );
}

export async function post<T>(path: string, body: unknown): Promise<T> {
  const response = await request(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return (await response.json()) as T;
}

// One listener set for everything the components read from outside React.
const listeners = new Set<() => void>();
const notify = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

let signedOut = false;
function setSignedOut(value: boolean) {
  if (signedOut === value) return;
  signedOut = value;
  notify();
}
export const useSignedOut = () =>
  useSyncExternalStore(subscribe, () => signedOut);

export function signIn(token: string) {
  // Only for this tab: closing it forgets the credential.
  sessionStorage.setItem(TOKEN_KEY, token);
  setSignedOut(false);
  refresh();
}

export interface Resource<T> {
  data: T | undefined;
  error: string | null;
  loadedAt: number | null;
}
const EMPTY: Resource<never> = { data: undefined, error: null, loadedAt: null };
const cache = new Map<string, Resource<unknown>>();
const inUse = new Map<string, number>();
const loading = new Set<string>();
const stale = new Set<string>();

async function load(path: string): Promise<void> {
  if (loading.has(path)) {
    stale.add(path);
    return;
  }
  loading.add(path);
  try {
    const data = await (await request(path)).json();
    cache.set(path, { data, error: null, loadedAt: Date.now() });
  } catch (error) {
    cache.set(path, {
      ...(cache.get(path) ?? EMPTY),
      error: error instanceof Error ? error.message : String(error),
    });
  } finally {
    loading.delete(path);
    notify();
    if (stale.delete(path) && inUse.has(path)) void load(path);
  }
}

/** Reloads what is on screen. */
export function refresh() {
  for (const path of inUse.keys()) void load(path);
}

/** Reads a path, shares it between components and keeps the last good data. */
export function useResource<T>(path: string | null): Resource<T> {
  const read = useCallback(
    () => (path && (cache.get(path) as Resource<T> | undefined)) || EMPTY,
    [path],
  );
  useEffect(() => {
    if (!path) return;
    inUse.set(path, (inUse.get(path) ?? 0) + 1);
    void load(path);
    return () => {
      const count = (inUse.get(path) ?? 1) - 1;
      if (count > 0) inUse.set(path, count);
      else inUse.delete(path);
    };
  }, [path]);
  return useSyncExternalStore(subscribe, read);
}
