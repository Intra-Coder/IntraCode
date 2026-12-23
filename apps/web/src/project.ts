import { useSyncExternalStore } from "react";
import { useResource } from "./api";
import type { Project } from "./types";

const KEY = "factory.project";
const CHANGED = "factory-project";
const subscribe = (listener: () => void) => {
  addEventListener(CHANGED, listener);
  return () => removeEventListener(CHANGED, listener);
};

export function chooseProject(id: string) {
  localStorage.setItem(KEY, id);
  dispatchEvent(new Event(CHANGED));
}

/** The projects, and the one that this device is looking at. */
export function useProjects() {
  const chosen = useSyncExternalStore(
    subscribe,
    () => localStorage.getItem(KEY) ?? "",
  );
  const { data: projects } = useResource<Project[]>("/api/projects");
  // One project needs no choice, and a deleted one is no choice either.
  const current =
    projects?.length === 1
      ? projects[0]!
      : (projects?.find(({ id }) => id === chosen) ?? null);
  return {
    projects: projects ?? [],
    current,
    /** For a path: the filter of the project, or nothing for all of them. */
    filter: current ? `projectId=${encodeURIComponent(current.id)}` : "",
    of: (entry: { projectId: string | null }) =>
      !current || entry.projectId === current.id,
    nameOf: (id: string) =>
      projects?.find((entry) => entry.id === id)?.name ?? id,
  };
}

const TONES = ["aurora", "indigo", "teal", "slate", "sand", "green"];
/** The same project always has the same colour. */
export const projectTone = (id: string) =>
  TONES[
    [...id].reduce((sum, letter) => sum + letter.charCodeAt(0), 0) %
      TONES.length
  ]!;
