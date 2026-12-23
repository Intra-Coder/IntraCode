import type { WorkRef } from "@software-factory/core";

const DECLARATION =
  /^[\s>*_-]*(?:blocked by|bloquead[ao] por)[\s*_]*:[\s*_]*(.+)$/gim;
const ISSUE = /(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#([1-9][0-9]{0,9})\b/g;

/**
 * Reads the `Blocked by: #1, owner/repo#2` lines of an Issue. The body is
 * untrusted: it can only delay its own Issue.
 */
export function parseIssueBlockers(
  repository: string,
  issue: { number: number; body: string },
): WorkRef[] {
  const refs = new Set<WorkRef>();
  for (const [, declared] of issue.body.matchAll(DECLARATION))
    for (const [, otherRepository, number] of declared!.matchAll(ISSUE))
      refs.add(`issue:${otherRepository ?? repository}#${Number(number)}`);
  refs.delete(`issue:${repository}#${issue.number}`);
  return [...refs].slice(0, 50);
}
