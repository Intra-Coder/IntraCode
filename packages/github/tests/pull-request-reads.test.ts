import { expect, test } from "bun:test";
import { createGitHubHttpAdapter } from "../index";

test("feedback joins reviews and line comments; files keep a missing patch", async () => {
  const responses: Record<string, unknown> = {
    "/repos/acme/app/pulls/4/reviews": [
      { id: 1, body: "falta o frete", user: { login: "bia" }, html_url: "u1" },
      { id: 2, body: "  ", user: { login: "bia" } },
    ],
    "/repos/acme/app/pulls/4/comments": [
      { id: 3, body: "nome ruim", user: null, path: "a.ts", line: 9 },
    ],
    "/repos/acme/app/pulls/4/files": [
      { filename: "a.ts", additions: 2, deletions: 1, patch: "@@" },
      { filename: "logo.png" },
    ],
  };
  using server = Bun.serve({
    port: 0,
    fetch: (request) =>
      Response.json(responses[new URL(request.url).pathname] ?? null),
  });
  const adapter = createGitHubHttpAdapter({
    baseUrl: `http://127.0.0.1:${server.port}`,
  });
  const pull = { repository: "acme/app", number: 4 };
  expect(await adapter.listPullRequestFeedback!(pull)).toEqual([
    {
      id: 1,
      author: "bia",
      file: null,
      line: null,
      body: "falta o frete",
      url: "u1",
    },
    { id: 3, author: "", file: "a.ts", line: 9, body: "nome ruim", url: "" },
  ]);
  expect(await adapter.listPullRequestFiles!(pull)).toEqual([
    { path: "a.ts", additions: 2, deletions: 1, patch: "@@" },
    { path: "logo.png", additions: 0, deletions: 0, patch: null },
  ]);
  await expect(
    adapter.listPullRequestFiles!({ repository: "../x", number: 4 }),
  ).rejects.toThrow();
});
