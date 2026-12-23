import { expect, test } from "bun:test";
import { createGitHubHttpAdapter } from "@software-factory/github";

test("reads who changed an Issue, and when each label was last applied", async () => {
  const requests: Array<{ url: string; ids: string[] }> = [];
  const adapter = createGitHubHttpAdapter({
    baseUrl: "https://github.example/api/v3/",
    fetch: (async (url: string, init: RequestInit) => {
      const { ids } = JSON.parse(String(init.body)).variables;
      requests.push({ url, ids });
      return Response.json({
        errors: [{ message: "one node could not be resolved" }],
        data: {
          nodes: ids.map((id: string) =>
            id === "I_1"
              ? {
                  id,
                  lastEditedAt: "2026-01-01T12:01:00Z",
                  editor: { login: "alice" },
                  renames: {
                    nodes: [{ createdAt: "2026-01-01T12:02:00Z", actor: null }],
                  },
                  labeled: {
                    nodes: [
                      { createdAt: "2026-01-01T12:00:00Z", label: { name: "a" } },
                      { createdAt: "2026-01-01T12:03:00Z", label: { name: "a" } },
                    ],
                  },
                }
              : null,
          ),
        },
      });
    }) as unknown as typeof fetch,
  });

  const ids = Array.from({ length: 51 }, (_, index) => `I_${index + 1}`);
  const histories = await adapter.readIssueHistories!(ids);

  expect([...histories]).toEqual([
    [
      "I_1",
      {
        changes: [
          { at: "2026-01-01T12:01:00Z", author: "alice" },
          { at: "2026-01-01T12:02:00Z", author: null },
        ],
        labeledAt: { a: "2026-01-01T12:03:00Z" },
      },
    ],
  ]);
  expect(requests.map(({ url, ids }) => [url, ids.length])).toEqual([
    ["https://github.example/api/graphql", 50],
    ["https://github.example/api/graphql", 1],
  ]);
});
