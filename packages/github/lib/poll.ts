import { classifyTicket, type TaskKind } from "@software-factory/core";
import { createAuthorGate, type AuthorDecision } from "./authors";
import { parseGitHubProjectConfig } from "./config";
import type {
  GitHubAdapter,
  GitHubIntake,
  GitHubIssue,
  GitHubIssueHistory,
  GitHubPollProject,
  GitHubProjectConfig,
  PollOutcome,
  PollResult,
} from "./contracts";
import { refuseChangedIssue } from "./history";
import { computeTriggerIdentity, FACTORY_COMMENT_MARKER } from "./identity";
import {
  computeResponseTriggerIdentity,
  parseBlockedComment,
} from "./blocked";

function defaultRequirements(task: TaskKind) {
  return task === "explore" || task === "decompose"
    ? { diskMb: 1024, memoryMb: 512, cpuCores: 1 }
    : { diskMb: 4096, memoryMb: 2048, cpuCores: 2 };
}

interface Candidate {
  eventType: "label" | "command";
  labelOrCommand: string;
  author: string;
  task: TaskKind | null;
  /** When a command was given. The history of the Issue tells it for a label. */
  actedAt?: string;
  reason?: string;
}

interface ResponseCandidate {
  previousRunId: string;
  task: TaskKind;
  author: string;
  response: string;
  identity: string;
  digest: string;
}

function isCommandLike(body: string): boolean {
  return body
    .split(/\r?\n/)
    .some((line) => line.trim().startsWith("/"));
}

function collectResponseCandidates(
  issue: GitHubIssue,
  repository: string,
): ResponseCandidate[] {
  const candidates: ResponseCandidate[] = [];
  const seen = new Set<string>();
  let blocked: { runId: string; task: TaskKind } | null = null;
  for (const comment of issue.comments ?? []) {
    if (comment.body.trimStart().startsWith(FACTORY_COMMENT_MARKER)) {
      const parsed = parseBlockedComment(comment.body);
      if (parsed) blocked = parsed;
      continue;
    }
    if (!blocked) continue;
    const response = comment.body.trim();
    if (!response || isCommandLike(comment.body)) continue;
    const { identity, digest } = computeResponseTriggerIdentity({
      repository,
      issueNumber: issue.number,
      previousRunId: blocked.runId,
      response,
    });
    // The same text from a refused author must not hide an authorized answer.
    const key = `${identity}:${comment.author.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push({
      previousRunId: blocked.runId,
      task: blocked.task,
      author: comment.author,
      response,
      identity,
      digest,
    });
  }
  return candidates;
}

function commandLines(
  issue: GitHubIssue,
): Array<{ line: string; author: string; actedAt: string }> {
  const entries: ReturnType<typeof commandLines> = [];
  for (const line of issue.body.split(/\r?\n/)) {
    entries.push({
      line: line.trim(),
      author: issue.author,
      actedAt: issue.createdAt,
    });
  }
  for (const comment of issue.comments ?? []) {
    if (comment.body.trimStart().startsWith(FACTORY_COMMENT_MARKER)) continue;
    for (const line of comment.body.split(/\r?\n/)) {
      entries.push({
        line: line.trim(),
        author: comment.author,
        actedAt: comment.createdAt,
      });
    }
  }
  return entries;
}

function startsWithCommand(line: string, command: string): boolean {
  if (!line.startsWith(command)) return false;
  const rest = line.slice(command.length);
  return rest === "" || /^\s/.test(rest);
}

async function collectCandidates(
  config: GitHubProjectConfig,
  issue: GitHubIssue,
  authorize: (login: string) => Promise<AuthorDecision>,
): Promise<Candidate[]> {
  const candidates = new Map<string, Candidate>();
  const push = (candidate: Candidate) => {
    // A refused author never shadows the same command from an authorized one.
    // Comments come in order, so a repeated command keeps its latest moment.
    candidates.set(
      `${candidate.eventType}:${candidate.labelOrCommand}:${candidate.reason ?? ""}`,
      candidate,
    );
  };

  for (const label of [...new Set(issue.labels)].sort()) {
    const task = config.taskMapping[label] ?? null;
    push({
      eventType: "label",
      labelOrCommand: label,
      author: issue.author,
      task,
      reason: config.allowedLabels.includes(label)
        ? undefined
        : "label not allowed",
    });
  }

  const commands = commandLines(issue);
  const allowedByLength = [...config.allowedCommands].sort(
    (a, b) => b.length - a.length,
  );
  for (const entry of commands) {
    let matchedAllowed = false;
    for (const command of allowedByLength) {
      if (startsWithCommand(entry.line, command)) {
        matchedAllowed = true;
        const { reason } = await authorize(entry.author);
        push({
          eventType: "command",
          labelOrCommand: command,
          author: entry.author,
          task: config.taskMapping[command] ?? null,
          actedAt: entry.actedAt,
          ...(reason ? { reason } : {}),
        });
        break;
      }
    }
    if (!matchedAllowed && entry.line.startsWith("/")) {
      const token = entry.line.split(/\s+/)[0]!;
      push({
        eventType: "command",
        labelOrCommand: token,
        author: entry.author,
        task: config.taskMapping[token] ?? null,
        reason: "command not allowed",
      });
    }
  }

  return [...candidates.values()];
}

/** An Issue missing from the answer has an unconfirmed history. */
async function readHistories(
  adapter: GitHubAdapter,
  issueIds: string[],
): Promise<Map<string, GitHubIssueHistory>> {
  if (issueIds.length === 0 || !adapter.readIssueHistories) return new Map();
  try {
    return await adapter.readIssueHistories(issueIds);
  } catch {
    return new Map();
  }
}

export async function pollGitHub(input: {
  projects: GitHubPollProject[];
  adapter: GitHubAdapter;
  intake: GitHubIntake;
}): Promise<PollResult> {
  const result: PollResult = {
    accepted: 0,
    deduplicated: 0,
    ignored: 0,
    outcomes: [],
  };

  for (const project of input.projects) {
    const config = parseGitHubProjectConfig(project.github);
    if (!config) continue;
    const authorize = createAuthorGate(config, input.adapter);
    const issues = await input.adapter.listIssues(config.repository);
    // Blockers must be known before a Run of the Issue can enter the queue.
    await input.intake.observeIssues?.({
      projectId: project.id,
      repository: config.repository,
      issues,
    });
    const observed: Array<{ issue: GitHubIssue; candidates: Candidate[] }> = [];
    for (const issue of [...issues].sort((a, b) => a.number - b.number))
      observed.push({
        issue,
        candidates: await collectCandidates(config, issue, authorize),
      });
    // Read after the Issues, so a change to a text already read always shows.
    const histories = await readHistories(
      input.adapter,
      observed
        .filter(({ candidates }) => candidates.some(({ reason }) => !reason))
        .map(({ issue }) => issue.id),
    );
    for (const { issue, candidates } of observed) {
      const history = histories.get(issue.id);
      for (const candidate of candidates) {
        const actedAt =
          candidate.actedAt ?? history?.labeledAt[candidate.labelOrCommand];
        const { identity, digest } = computeTriggerIdentity({
          repository: config.repository,
          issue,
          eventType: candidate.eventType,
          labelOrCommand: candidate.labelOrCommand,
        });
        const allowedByPolicy =
          candidate.eventType === "label"
            ? config.allowedLabels.includes(candidate.labelOrCommand)
            : config.allowedCommands.includes(candidate.labelOrCommand);
        const reason =
          issue.state !== "open"
            ? "issue is closed"
            : candidate.reason
              ? candidate.reason
              : !allowedByPolicy
                ? candidate.eventType === "label"
                  ? "label not allowed"
                  : "command not allowed"
                : candidate.task === null
                  ? "task mapping missing"
                  : await refuseChangedIssue({
                      action: candidate.eventType,
                      actedAt,
                      history,
                      authorize,
                    });
        if (reason || candidate.task === null) {
          const ignoredReason = reason ?? "task mapping missing";
          result.ignored += 1;
          await input.intake.recordIgnored({
            projectId: project.id,
            repository: config.repository,
            issueNumber: issue.number,
            issueId: issue.id,
            issueAuthor: issue.author,
            eventType: candidate.eventType,
            labelOrCommand: candidate.labelOrCommand,
            author: candidate.author,
            identity,
            reason: ignoredReason,
          });
          result.outcomes.push({
            projectId: project.id,
            repository: config.repository,
            issueNumber: issue.number,
            issueId: issue.id,
            eventType: candidate.eventType,
            labelOrCommand: candidate.labelOrCommand,
            author: candidate.author,
            identity,
            task: candidate.task,
            outcome: "ignored",
            reason: ignoredReason,
          });
          continue;
        }
        const task = candidate.task!;
        const ticketRef = `${config.repository}#${issue.number}`;
        const prompt = issue.body
          ? `${issue.title}\n\n${issue.body}`
          : issue.title;
        const classification = classifyTicket({
          title: issue.title,
          body: issue.body,
          labels: issue.labels,
        });
        const acceptance = await input.intake.acceptTrigger({
          projectId: project.id,
          repository: config.repository,
          issueNumber: issue.number,
          issueId: issue.id,
          issueAuthor: issue.author,
          eventType: candidate.eventType,
          labelOrCommand: candidate.labelOrCommand,
          task,
          author: candidate.author,
          identity,
          stateDigest: digest,
          actedAt: actedAt!,
          run: {
            ticketRef,
            prompt,
            priority: 50,
            requirements: defaultRequirements(task),
            modelTier: classification.recommendedModelTier,
            classification,
          },
        });
        const outcome: PollOutcome = {
          projectId: project.id,
          repository: config.repository,
          issueNumber: issue.number,
          issueId: issue.id,
          eventType: candidate.eventType,
          labelOrCommand: candidate.labelOrCommand,
          author: candidate.author,
          identity,
          task,
          outcome: acceptance.status,
          triggerId: acceptance.triggerId,
          runId: acceptance.runId,
        };
        if (acceptance.status === "accepted") result.accepted += 1;
        else result.deduplicated += 1;
        result.outcomes.push(outcome);
      }
      for (const candidate of collectResponseCandidates(
        issue,
        config.repository,
      )) {
        const { reason: refusal } = await authorize(candidate.author);
        if (refusal) {
          const refused = {
            projectId: project.id,
            repository: config.repository,
            issueNumber: issue.number,
            issueId: issue.id,
            eventType: "response" as const,
            labelOrCommand: "human-response",
            author: candidate.author,
            identity: candidate.identity,
            reason: refusal,
          };
          await input.intake.recordIgnored({
            ...refused,
            issueAuthor: issue.author,
          });
          result.ignored += 1;
          result.outcomes.push({
            ...refused,
            task: candidate.task,
            outcome: "ignored",
          });
          continue;
        }
        const acceptance = await input.intake.acceptResponse({
          projectId: project.id,
          repository: config.repository,
          issueNumber: issue.number,
          issueId: issue.id,
          issueAuthor: issue.author,
          previousRunId: candidate.previousRunId,
          response: candidate.response,
          author: candidate.author,
          identity: candidate.identity,
          stateDigest: candidate.digest,
        });
        const outcome: PollOutcome = {
          projectId: project.id,
          repository: config.repository,
          issueNumber: issue.number,
          issueId: issue.id,
          eventType: "response",
          labelOrCommand: "human-response",
          author: candidate.author,
          identity: candidate.identity,
          task: candidate.task,
          outcome: acceptance.status,
          ...(acceptance.status === "ignored"
            ? { reason: acceptance.reason }
            : {
                triggerId: acceptance.triggerId,
                runId: acceptance.runId,
              }),
        };
        if (acceptance.status === "accepted") result.accepted += 1;
        else if (acceptance.status === "deduplicated") result.deduplicated += 1;
        else result.ignored += 1;
        result.outcomes.push(outcome);
      }
    }
  }

  return result;
}
