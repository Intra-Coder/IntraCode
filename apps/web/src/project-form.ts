import { post, refresh, request } from "./api";
import type { Project } from "./types";

/** Each of these is decided through its own command, never with the project. */
const ELSEWHERE = ["decisionObservation", "decisionActivation"];

/**
 * Saves a whole project, as the server expects. An existing one is read again
 * first, so that only what the person changed is different.
 */
export async function saveProject(
  id: string,
  change: (project: Project | undefined) => Partial<Project>,
) {
  const response = await request("/api/projects");
  const before = ((await response.json()) as Project[]).find(
    (entry) => entry.id === id,
  );
  const { name, repoPath, gitRemote, baseBranch, policy, github } = {
    ...before,
    ...change(before),
  } as Project;
  const rules = Object.fromEntries(
    Object.entries(policy).filter(
      ([key, value]) => value !== undefined && !ELSEWHERE.includes(key),
    ),
  );
  await post("/api/projects", {
    id,
    name,
    repoPath,
    gitRemote,
    baseBranch,
    policy: rules,
    ...(github?.repository ? { github } : {}),
  });
  refresh();
}
