import type { GitHubAdapter, GitHubProjectConfig } from "./contracts";

export interface AuthorDecision {
  authorized: boolean;
  /** Present only when the author is refused. */
  reason?: string;
}

const AUTHORIZED: AuthorDecision = { authorized: true };

/**
 * Decides who may command a project from GitHub. Commands and human responses
 * consume capacity and budget, so an author that cannot be confirmed is refused.
 * Lookups are shared by the whole poll of a project.
 */
export function createAuthorGate(
  config: GitHubProjectConfig,
  adapter: GitHubAdapter,
): (login: string) => Promise<AuthorDecision> {
  const allowlist = new Set(
    config.authorizedAuthors.map((login) => login.toLowerCase()),
  );
  const decisions = new Map<string, Promise<AuthorDecision>>();

  const decide = async (login: string): Promise<AuthorDecision> => {
    if (allowlist.size > 0)
      return allowlist.has(login.toLowerCase())
        ? AUTHORIZED
        : { authorized: false, reason: `author not authorized: ${login}` };
    const unconfirmed: AuthorDecision = {
      authorized: false,
      reason: `author permission unconfirmed: ${login}`,
    };
    if (!adapter.getAuthorPermission) return unconfirmed;
    try {
      const permission = await adapter.getAuthorPermission({
        repository: config.repository,
        login,
      });
      if (permission === null) return unconfirmed;
      return permission === "admin" || permission === "write"
        ? AUTHORIZED
        : { authorized: false, reason: `author not authorized: ${login}` };
    } catch {
      return unconfirmed;
    }
  };

  return (login) => {
    const key = login.toLowerCase();
    let decision = decisions.get(key);
    if (!decision) {
      decision = decide(login);
      decisions.set(key, decision);
    }
    return decision;
  };
}
