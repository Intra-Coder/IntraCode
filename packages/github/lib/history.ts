import type { AuthorDecision } from "./authors";
import type { GitHubIssueHistory } from "./contracts";

const UNCONFIRMED = "issue history unconfirmed";

/**
 * A command or label vouches for the Issue text of its moment. Returns why the
 * current text is not that one, or undefined when it is, or when whoever
 * changed it could have given the command.
 */
export async function refuseChangedIssue(input: {
  action: "command" | "label";
  actedAt: string | undefined;
  history: GitHubIssueHistory | undefined;
  authorize: (login: string) => Promise<AuthorDecision>;
}): Promise<string | undefined> {
  const actedAt = Date.parse(input.actedAt ?? "");
  if (!input.history || Number.isNaN(actedAt)) return UNCONFIRMED;
  for (const change of input.history.changes) {
    // GitHub counts in seconds: a change in the same one may have come later.
    if (Date.parse(change.at) < actedAt) continue;
    if (change.author && (await input.authorize(change.author)).authorized)
      continue;
    return `issue changed after the ${input.action} by unauthorized author: ${change.author ?? "unknown"}`;
  }
  return undefined;
}
