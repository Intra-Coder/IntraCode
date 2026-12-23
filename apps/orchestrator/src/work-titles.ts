import type { FactoryStore } from "@software-factory/store";

type Work = { projectId: string; ticketRef: string };

/** Adds to each entry the name of its work, or its reference without one. */
export async function withTitles<T extends Work>(
  store: FactoryStore,
  entries: readonly T[],
): Promise<(T & { title: string })[]> {
  const works = new Map(
    entries.map(({ projectId, ticketRef }) => [
      `${projectId}\n${ticketRef}`,
      { projectId, ticketRef },
    ]),
  );
  const found =
    typeof store.listWorkTitles === "function"
      ? await store.listWorkTitles([...works.values()])
      : [];
  const titles = new Map(
    found.map(({ projectId, ticketRef, title }) => [
      `${projectId}\n${ticketRef}`,
      title,
    ]),
  );
  return entries.map((entry) => ({
    ...entry,
    title:
      titles.get(`${entry.projectId}\n${entry.ticketRef}`) ?? entry.ticketRef,
  }));
}
