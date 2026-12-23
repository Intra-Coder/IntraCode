import { useEffect, useState, useSyncExternalStore } from "react";
import { refresh, request } from "./api";

export interface FactoryEvent {
  id: number;
  runId: string | null;
  type: string;
  data: Record<string, unknown>;
  createdAt: string;
}

/**
 * Follows server-sent events. It uses fetch because EventSource cannot send
 * the credential. Reconnects from the last event it saw.
 */
export function follow(
  query: string,
  handlers: {
    onEvent(event: FactoryEvent): void;
    onStatus?(connected: boolean): void;
  },
  after?: number,
): () => void {
  const abort = new AbortController();
  let last = after;
  const run = async () => {
    while (!abort.signal.aborted) {
      try {
        const params = new URLSearchParams(query);
        if (last !== undefined) params.set("after", String(last));
        const response = await request(`/api/stream?${params}`, {
          signal: abort.signal,
        });
        handlers.onStatus?.(true);
        const reader = response
          .body!.pipeThrough(new TextDecoderStream())
          .getReader();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += value;
          const messages = buffer.split("\n\n");
          buffer = messages.pop()!;
          for (const message of messages) {
            const id = /^id: (\d+)$/m.exec(message)?.[1];
            if (id) last = Number(id);
            const data = /^data: (.+)$/m.exec(message)?.[1];
            if (data && !/^event: ready$/m.test(message))
              handlers.onEvent(JSON.parse(data) as FactoryEvent);
          }
        }
      } catch {
        if (abort.signal.aborted) return;
      }
      handlers.onStatus?.(false);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  };
  void run();
  return () => abort.abort();
}

let connected = false;
const listeners = new Set<() => void>();

/** Reloads what is on screen shortly after something happens. */
export function useLiveRefresh(enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = follow("", {
      onEvent() {
        timer ??= setTimeout(() => {
          timer = null;
          refresh();
        }, 700);
      },
      onStatus(value) {
        connected = value;
        for (const listener of listeners) listener();
      },
    });
    // Capacity and health change without an event.
    const poll = setInterval(refresh, 20_000);
    return () => {
      stop();
      clearInterval(poll);
      if (timer) clearTimeout(timer);
    };
  }, [enabled]);
}

export const useConnected = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    () => connected,
  );

/** The events of one Run: what is stored, then what happens next. */
export function useRunEvents(
  runId: string,
  stored: readonly FactoryEvent[] | undefined,
): FactoryEvent[] {
  const [live, setLive] = useState<FactoryEvent[]>([]);
  useEffect(() => {
    setLive([]);
    return follow(new URLSearchParams({ runId }).toString(), {
      onEvent: (event) => setLive((events) => [...events, event]),
    });
  }, [runId]);
  const byId = new Map<number, FactoryEvent>();
  for (const event of [...(stored ?? []), ...live])
    byId.set(Number(event.id), event);
  return [...byId.values()].sort((a, b) => Number(a.id) - Number(b.id));
}
