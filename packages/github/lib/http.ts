import { REPOSITORY_NAME_PATTERN } from "@software-factory/core";
import { readWorkflowSamples } from "./ci";
import type {
  GitHubAuthorPermission,
  GitHubClientAdapter,
  GitHubIssue,
  GitHubIssueComment,
  GitHubIssueHistory,
  GitHubPullRequest,
} from "./contracts";

const PAGE_SIZE = 100;
const MAX_PAGES = 100;
const AUTHOR_PERMISSIONS: readonly GitHubAuthorPermission[] = [
  "admin",
  "write",
  "read",
  "none",
];

type JsonRecord = Record<string, unknown>;

function asRecord(value: unknown): JsonRecord {
  return typeof value === "object" && value !== null
    ? (value as JsonRecord)
    : {};
}

function stringValue(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function normalizeComment(raw: unknown, index: number): GitHubIssueComment {
  const record = asRecord(raw);
  const user = asRecord(record.user);
  return {
    id: String(record.id ?? `comment-${index}`),
    author: stringValue(user.login, "ghost"),
    body: stringValue(record.body),
    createdAt: stringValue(record.created_at),
  };
}

/** REST does not tell who edited the body of an Issue, or when. */
const ISSUE_HISTORY_QUERY = `query ($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on Issue {
      id
      lastEditedAt
      editor { login }
      renames: timelineItems(last: 1, itemTypes: [RENAMED_TITLE_EVENT]) {
        nodes { ... on RenamedTitleEvent { createdAt actor { login } } }
      }
      labeled: timelineItems(last: 100, itemTypes: [LABELED_EVENT]) {
        nodes { ... on LabeledEvent { createdAt label { name } } }
      }
    }
  }
}`;
const ISSUES_PER_QUERY = 50;

function nodesOf(connection: unknown): JsonRecord[] {
  const { nodes } = asRecord(connection);
  return Array.isArray(nodes) ? nodes.map(asRecord) : [];
}

function normalizeHistory(node: JsonRecord): GitHubIssueHistory {
  const change = (at: unknown, author: unknown) => ({
    at: stringValue(at),
    author: stringValue(asRecord(author).login) || null,
  });
  const labeledAt: Record<string, string> = {};
  for (const event of nodesOf(node.labeled))
    labeledAt[stringValue(asRecord(event.label).name)] = stringValue(
      event.createdAt,
    );
  return {
    changes: [
      ...(node.lastEditedAt ? [change(node.lastEditedAt, node.editor)] : []),
      ...nodesOf(node.renames).map((event) =>
        change(event.createdAt, event.actor),
      ),
    ],
    labeledAt,
  };
}

function normalizeLabels(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .map((label) => {
      if (typeof label === "string") return label;
      return stringValue(asRecord(label).name);
    })
    .filter(Boolean);
}

function normalizePullRequest(raw: unknown): GitHubPullRequest | null {
  const record = asRecord(raw);
  const number = Number(record.number);
  if (!Number.isSafeInteger(number) || number < 1) return null;
  const url =
    stringValue(record.html_url) || stringValue(record.url);
  const head = asRecord(record.head);
  const base = asRecord(record.base);
  const headBranch = stringValue(head.ref);
  const baseBranch = stringValue(base.ref);
  if (!url || !headBranch || !baseBranch) return null;
  return {
    number,
    url,
    state: stringValue(record.state, "open"),
    draft: record.draft === true,
    headBranch,
    baseBranch,
  };
}

export function createGitHubHttpAdapter(options: {
  baseUrl?: string;
  token?: string;
  fetch?: typeof fetch;
}): GitHubClientAdapter {
  const baseUrl = (options.baseUrl ?? "https://api.github.com").replace(
    /\/+$/,
    "",
  );
  // GitHub Enterprise serves REST at /api/v3 and GraphQL at /api/graphql.
  const graphqlUrl = `${baseUrl.replace(/\/api\/v3$/, "/api")}/graphql`;
  const fetchImpl = options.fetch ?? fetch;

  const requestHeaders = (): Record<string, string> => {
    const headers: Record<string, string> = {
      Accept: "application/vnd.github+json",
      "User-Agent": "software-factory",
      "X-GitHub-Api-Version": "2022-11-28",
    };
    if (options.token) headers.Authorization = `Bearer ${options.token}`;
    return headers;
  };

  const checkRepository = (repository: string) => {
    if (!REPOSITORY_NAME_PATTERN.test(repository))
      throw new Error("invalid GitHub repository");
  };

  const send = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    payload?: unknown,
    options: { allowNotFound?: boolean } = {},
  ): Promise<Response | null> => {
    const headers = requestHeaders();
    if (payload !== undefined) headers["Content-Type"] = "application/json";
    let response: Response;
    try {
      response = await fetchImpl(path === graphqlUrl ? path : baseUrl + path, {
        method,
        headers,
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
    } catch {
      throw new Error("GitHub API request failed");
    }
    if (options.allowNotFound && response.status === 404) return null;
    if (!response.ok)
      throw new Error(`GitHub API request failed (${response.status})`);
    return response;
  };

  const requestJson = async (
    method: "GET" | "POST" | "PATCH",
    path: string,
    payload?: unknown,
    options: { allowNotFound?: boolean } = {},
  ): Promise<unknown> => {
    const response = await send(method, path, payload, options);
    if (response === null) return null;
    try {
      return await response.json();
    } catch {
      throw new Error("GitHub API returned invalid JSON");
    }
  };

  const getJson = (path: string) => requestJson("GET", path);

  /** Reads every page: a silently truncated list would hide commands. */
  const getAllPages = async (path: string): Promise<unknown[]> => {
    const separator = path.includes("?") ? "&" : "?";
    const entries: unknown[] = [];
    for (let page = 1; page <= MAX_PAGES; page += 1) {
      const batch = await getJson(
        `${path}${separator}per_page=${PAGE_SIZE}&page=${page}`,
      );
      if (!Array.isArray(batch)) return entries;
      entries.push(...batch);
      if (batch.length < PAGE_SIZE) return entries;
    }
    throw new Error("GitHub API pagination limit exceeded");
  };

  return {
    async listIssues(repository): Promise<GitHubIssue[]> {
      checkRepository(repository);
      const rawIssues = await getAllPages(
        `/repos/${repository}/issues?state=open`,
      );
      const issues: GitHubIssue[] = [];
      for (const raw of rawIssues) {
        const record = asRecord(raw);
        if (record.pull_request) continue;
        const number = Number(record.number);
        if (!Number.isSafeInteger(number)) continue;
        const user = asRecord(record.user);
        let comments: GitHubIssueComment[] = [];
        if (Array.isArray(record.comments)) {
          comments = record.comments.map(normalizeComment);
        } else if (typeof record.comments === "number" && record.comments > 0) {
          comments = (
            await getAllPages(`/repos/${repository}/issues/${number}/comments`)
          ).map(normalizeComment);
        }
        issues.push({
          id: String(record.node_id ?? record.id ?? `${repository}#${number}`),
          number,
          title: stringValue(record.title),
          body: stringValue(record.body),
          state: record.state === "closed" ? "closed" : "open",
          author: stringValue(user.login, "ghost"),
          labels: normalizeLabels(record.labels),
          createdAt: stringValue(record.created_at),
          comments,
        });
      }
      return issues;
    },

    async getAuthorPermission(input) {
      checkRepository(input.repository);
      const raw = asRecord(
        await requestJson(
          "GET",
          `/repos/${input.repository}/collaborators/${encodeURIComponent(input.login)}/permission`,
          undefined,
          { allowNotFound: true },
        ),
      );
      return AUTHOR_PERMISSIONS.find((entry) => entry === raw.permission) ?? null;
    },

    async readIssueHistories(issueIds) {
      const histories = new Map<string, GitHubIssueHistory>();
      for (let from = 0; from < issueIds.length; from += ISSUES_PER_QUERY) {
        const answer = asRecord(
          await requestJson("POST", graphqlUrl, {
            query: ISSUE_HISTORY_QUERY,
            variables: { ids: issueIds.slice(from, from + ISSUES_PER_QUERY) },
          }),
        );
        for (const node of nodesOf(answer.data))
          if (typeof node.id === "string")
            histories.set(node.id, normalizeHistory(node));
      }
      return histories;
    },

    async isIssueCompleted(input) {
      checkRepository(input.repository);
      const raw = asRecord(
        await requestJson(
          "GET",
          `/repos/${input.repository}/issues/${input.number}`,
          undefined,
          { allowNotFound: true },
        ),
      );
      return raw.state === "closed" && raw.state_reason === "completed";
    },

    async listPullRequestFeedback({ repository, number }) {
      checkRepository(repository);
      const pull = `/repos/${repository}/pulls/${number}`;
      const [comments, reviews] = await Promise.all(
        ["comments", "reviews"].map((kind) =>
          requestJson("GET", `${pull}/${kind}?per_page=100`),
        ),
      );
      return [
        ...(Array.isArray(reviews) ? reviews : []),
        ...(Array.isArray(comments) ? comments : []),
      ]
        .map(asRecord)
        .filter((entry) => typeof entry.body === "string" && entry.body.trim())
        .map((entry) => ({
          id: Number(entry.id),
          author: String(asRecord(entry.user).login ?? ""),
          file: typeof entry.path === "string" ? entry.path : null,
          line: Number.isInteger(entry.line) ? Number(entry.line) : null,
          body: String(entry.body),
          url: String(entry.html_url ?? ""),
        }));
    },

    async listPullRequestFiles({ repository, number }) {
      checkRepository(repository);
      const files = await requestJson(
        "GET",
        `/repos/${repository}/pulls/${number}/files?per_page=100`,
      );
      return (Array.isArray(files) ? files : []).map(asRecord).map((file) => ({
        path: String(file.filename),
        additions: Number(file.additions) || 0,
        deletions: Number(file.deletions) || 0,
        patch: typeof file.patch === "string" ? file.patch : null,
      }));
    },

    async readWorkflowSamples(input) {
      checkRepository(input.repository);
      return readWorkflowSamples(getJson, input);
    },

    async createIssue(input) {
      checkRepository(input.repository);
      const raw = asRecord(
        await requestJson("POST", `/repos/${input.repository}/issues`, {
          title: input.title,
          body: input.body,
        }),
      );
      const id = Number(raw.id);
      const number = Number(raw.number);
      if (!Number.isSafeInteger(id) || !Number.isSafeInteger(number))
        throw new Error("GitHub API returned invalid issue");
      return { id, number };
    },

    async linkSubIssue(input) {
      checkRepository(input.repository);
      await send(
        "POST",
        `/repos/${input.repository}/issues/${input.parentNumber}/sub_issues`,
        { sub_issue_id: input.subIssueId },
      );
    },

    async createComment(input) {
      checkRepository(input.repository);
      const raw = asRecord(
        await requestJson(
          "POST",
          `/repos/${input.repository}/issues/${input.issueNumber}/comments`,
          { body: input.body },
        ),
      );
      if (raw.id === undefined || raw.id === null)
        throw new Error("GitHub API returned invalid comment");
      return { id: String(raw.id) };
    },

    async listIssueComments(input) {
      checkRepository(input.repository);
      const raw = await getAllPages(
        `/repos/${input.repository}/issues/${input.issueNumber}/comments`,
      );
      return raw.map(normalizeComment);
    },

    async findPullRequestByHead(input) {
      checkRepository(input.repository);
      if (!input.head.trim()) throw new Error("invalid pull request head");
      const owner = input.repository.split("/")[0]!;
      const params = new URLSearchParams({
        state: "all",
        per_page: "100",
        head: `${owner}:${input.head}`,
      });
      if (input.base) params.set("base", input.base);
      const raw = await getJson(
        `/repos/${input.repository}/pulls?${params.toString()}`,
      );
      if (!Array.isArray(raw)) return null;
      for (const entry of raw) {
        const pull = normalizePullRequest(entry);
        if (
          pull &&
          pull.headBranch === input.head &&
          (!input.base || pull.baseBranch === input.base)
        )
          return pull;
      }
      return null;
    },

    async createPullRequest(input) {
      checkRepository(input.repository);
      if (!input.head.trim() || !input.base.trim())
        throw new Error("invalid pull request branches");
      const raw = await requestJson(
        "POST",
        `/repos/${input.repository}/pulls`,
        {
          title: input.title,
          body: input.body,
          head: input.head,
          base: input.base,
          draft: true,
        },
      );
      const pull = normalizePullRequest(raw);
      if (!pull) throw new Error("GitHub API returned invalid pull request");
      return pull;
    },

    async updatePullRequest(input) {
      checkRepository(input.repository);
      if (!Number.isSafeInteger(input.number) || input.number < 1)
        throw new Error("invalid pull request number");
      const raw = await requestJson(
        "PATCH",
        `/repos/${input.repository}/pulls/${input.number}`,
        { title: input.title, body: input.body },
      );
      const pull = normalizePullRequest(raw);
      if (!pull) throw new Error("GitHub API returned invalid pull request");
      return pull;
    },

  };
}
