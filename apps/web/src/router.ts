import { useSyncExternalStore } from "react";

const subscribe = (listener: () => void) => {
  addEventListener("hashchange", listener);
  return () => removeEventListener("hashchange", listener);
};

export interface Route {
  page: string;
  id: string | null;
  query: URLSearchParams;
}

/** The address is `#/page/id?filters`, so any view can be linked. */
export function useRoute(): Route {
  const hash = useSyncExternalStore(subscribe, () => location.hash);
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const [page = "", id = ""] = path.split("/");
  return {
    page: page || "overview",
    id: id ? decodeURIComponent(id) : null,
    query: new URLSearchParams(query),
  };
}

export const specLink = (id: string) => `#/planning/${encodeURIComponent(id)}`;
export const runLink = (id: string) => `#/runs/${encodeURIComponent(id)}`;

/** Changes filters in the address without adding a history entry per key. */
export function setQuery(route: Route, changes: Record<string, string>) {
  const query = new URLSearchParams(route.query);
  for (const [key, value] of Object.entries(changes))
    if (value) query.set(key, value);
    else query.delete(key);
  const text = query.toString();
  const path = route.id
    ? `${route.page}/${encodeURIComponent(route.id)}`
    : route.page;
  location.replace(`#/${path}${text ? `?${text}` : ""}`);
}
