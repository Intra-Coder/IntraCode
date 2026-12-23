import { createHash } from "node:crypto";
import type { GitHubEventType, GitHubIssue } from "./contracts";
import { stableValue } from "./stable-value";

export const FACTORY_COMMENT_MARKER = "<!-- software-factory:";

export function computeTriggerIdentity(input: {
  repository: string;
  issue: GitHubIssue;
  eventType: GitHubEventType;
  labelOrCommand: string;
}): { identity: string; digest: string } {
  const snapshot = {
    repository: input.repository,
    issue: {
      id: input.issue.id,
      number: input.issue.number,
      title: input.issue.title,
      body: input.issue.body,
      state: input.issue.state,
      author: input.issue.author,
      labels: [...input.issue.labels].sort(),
    },
    event: {
      type: input.eventType,
      labelOrCommand: input.labelOrCommand,
    },
  };
  const digest = createHash("sha256")
    .update(stableValue(snapshot))
    .digest("hex");
  return {
    digest,
    identity: `${input.repository}#${input.issue.number}:${input.eventType}:${digest}`,
  };
}
