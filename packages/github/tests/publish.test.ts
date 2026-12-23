import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { createCodeDeliveryContract } from "@software-factory/core";
import {
  createGitHubHttpAdapter,
  renderDraftPullRequest,
} from "../index";

const sha256 = (value: string) =>
  createHash("sha256").update(value, "utf8").digest("hex");
const runId = "11111111-2222-4333-8444-555555555555";
const baseSha = "a".repeat(40);
const commitSha = "b".repeat(40);
const diff = "diff --git a/implemented.txt b/implemented.txt\n+ok\n";
const report = "# Resumo\nalterou implemented.txt\n";

function contract() {
  return createCodeDeliveryContract({
    runId,
    task: "implement",
    baseSha,
    commitSha,
    diff,
    checks: [
      {
        name: "implemented-file",
        command: "test -f implemented.txt",
        source: "runner",
        status: "passed",
        exitCode: 0,
        timedOut: false,
        outputChecksum: sha256("ok\n"),
        durationMs: 12,
      },
    ],
    evidence: [
      { kind: "diff", checksum: sha256(diff), bytes: Buffer.byteLength(diff) },
      { kind: "report", checksum: sha256(report), bytes: Buffer.byteLength(report) },
      {
        kind: "run-summary",
        checksum: sha256("{}\n"),
        bytes: 3,
      },
    ],
  });
}

describe("draft pull request rendering", () => {
  test("binds summary, diff, checks and evidence links to the exact commit", () => {
    const delivery = contract();
    const rendered = renderDraftPullRequest({
      runId,
      task: "implement",
      ticketRef: "acme/app#9",
      repository: "acme/app",
      issue: { repository: "acme/app", number: 9 },
      baseBranch: "dev",
      branch: `factory/run/${runId}`,
      baseSha,
      commitSha,
      delivery,
      report,
      orchestratorUrl: "http://127.0.0.1:4310/",
    });
    expect(rendered.marker).toBe(
      `<!-- software-factory:draft-pr run=${runId} commit=${commitSha} binding=${delivery.bindingChecksum} -->`,
    );
    expect(rendered.title).toContain("implement");
    expect(rendered.title).toContain("acme/app#9");
    expect(rendered.body).toContain(rendered.marker);
    expect(rendered.body).toContain(commitSha);
    expect(rendered.body).toContain(baseSha);
    expect(rendered.body).toContain(delivery.bindingChecksum);
    expect(rendered.body).toContain("acme/app#9");
    expect(rendered.body).toContain("alterou implemented.txt");
    expect(rendered.body).toContain("diff --git a/implemented.txt");
    expect(rendered.body).toContain("implemented-file");
    expect(rendered.body).toContain("test -f implemented.txt");
    expect(rendered.body).toContain(
      `http://127.0.0.1:4310/api/runs/${runId}/artifacts/report`,
    );
    expect(rendered.body).toContain(
      `http://127.0.0.1:4310/api/runs/${runId}/artifacts/run-summary`,
    );
    expect(rendered.body).toContain(
      `http://127.0.0.1:4310/api/runs/${runId}/artifacts/code-delivery`,
    );
    for (const evidence of delivery.evidence)
      expect(rendered.body).toContain(evidence.checksum);
  });


  test("renders a Rework update for the same draft PR with new commit, evidence and attempt", () => {
    const reworkRunId = "66666666-7777-4888-8999-aaaaaaaaaaaa";
    const commitSha = "c".repeat(40);
    const delivery = createCodeDeliveryContract({
      runId: reworkRunId,
      task: "rework",
      baseSha,
      commitSha,
      diff,
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: sha256("ok\n"),
          durationMs: 7,
        },
      ],
      evidence: [
        { kind: "diff", checksum: sha256(diff), bytes: Buffer.byteLength(diff) },
        { kind: "report", checksum: sha256(report), bytes: Buffer.byteLength(report) },
        { kind: "run-summary", checksum: sha256("{}\n"), bytes: 3 },
      ],
    });
    const rendered = renderDraftPullRequest({
      runId: reworkRunId,
      task: "rework",
      ticketRef: "acme/app#9",
      repository: "acme/app",
      baseBranch: "dev",
      branch: `factory/run/${runId}`,
      baseSha,
      commitSha,
      delivery,
      report,
      orchestratorUrl: "http://127.0.0.1:4310",
      rework: {
        reviewRunId: "77777777-8888-4999-8aaa-bbbbbbbbbbbb",
        sourceRunId: runId,
        attempt: 1,
        maxAttempts: 2,
        findingsCount: 1,
      },
    });
    expect(rendered.title).toContain("rework");
    expect(rendered.body).toContain(commitSha);
    expect(rendered.body).toContain("Rework: tentativa 1/2");
    expect(rendered.body).toContain("achados 1");
    expect(rendered.body).toContain(
      `http://127.0.0.1:4310/api/runs/${reworkRunId}/artifacts/report`,
    );
    expect(rendered.body).toContain(delivery.diffChecksum);
  });

  test("redacts credentials from title and body", () => {
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
    const delivery = contract();
    const rendered = renderDraftPullRequest({
      runId,
      task: "implement",
      ticketRef: "acme/app#9",
      repository: "acme/app",
      baseBranch: "dev",
      branch: `factory/run/${runId}`,
      baseSha,
      commitSha,
      delivery,
      report: `Resumo com token ${secret}`,
      orchestratorUrl: "http://127.0.0.1:4310",
      knownSecrets: [secret],
    });
    expect(rendered.title).not.toContain(secret);
    expect(rendered.body).not.toContain(secret);
    expect(rendered.body).toContain("[redacted]");
  });
});

describe("GitHub pull request adapter", () => {
  test("finds by head, creates draft, updates and reads a pull request against a fixture server", async () => {
    const token = "fixture-secret-token";
    const requests: Array<{
      method: string;
      url: string;
      auth: string | null;
      body: unknown;
    }> = [];
    const pulls: Array<Record<string, any>> = [];
    let nextNumber = 41;
    let fail = false;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const url = new URL(request.url);
        if (request.headers.get("authorization") !== `Bearer ${token}`)
          return Response.json({ message: "Bad credentials" }, { status: 401 });
        const body =
          request.method === "POST" || request.method === "PATCH"
            ? await request.json().catch(() => ({}))
            : undefined;
        requests.push({
          method: request.method,
          url: `${url.pathname}${url.search}`,
          auth: request.headers.get("authorization"),
          body,
        });
        if (fail) return new Response("boom", { status: 500 });
        if (request.method === "GET" && url.pathname === "/repos/acme/app/pulls") {
          const head = url.searchParams.get("head");
          const branch = head?.split(":")[1];
          return Response.json(
            pulls.filter((pull) => pull.head.ref === branch),
          );
        }
        if (
          request.method === "POST" &&
          url.pathname === "/repos/acme/app/pulls"
        ) {
          const number = nextNumber++;
          const pull = {
            number,
            html_url: `https://github.example/acme/app/pull/${number}`,
            state: "open",
            draft: true,
            head: { ref: body.head },
            base: { ref: body.base },
            title: body.title,
            body: body.body,
          };
          pulls.push(pull);
          return Response.json(pull, { status: 201 });
        }
        const patch = url.pathname.match(
          /^\/repos\/acme\/app\/pulls\/(\d+)$/,
        );
        if (patch) {
          const pull = pulls.find((entry) => entry.number === Number(patch[1]));
          if (!pull) return new Response("not found", { status: 404 });
          if (request.method === "PATCH") {
            pull.title = body.title;
            pull.body = body.body;
          }
          return Response.json(pull);
        }
        return new Response("not found", { status: 404 });
      },
    });
    try {
      const adapter = createGitHubHttpAdapter({
        baseUrl: `http://127.0.0.1:${server.port}`,
        token,
      });
      expect(
        await adapter.findPullRequestByHead({
          repository: "acme/app",
          head: `factory/run/${runId}`,
          base: "dev",
        }),
      ).toBeNull();
      const created = await adapter.createPullRequest({
        repository: "acme/app",
        title: "Draft title",
        body: "Draft body",
        head: `factory/run/${runId}`,
        base: "dev",
        draft: true,
      });
      expect(created).toMatchObject({
        number: 41,
        draft: true,
        headBranch: `factory/run/${runId}`,
        baseBranch: "dev",
        url: "https://github.example/acme/app/pull/41",
      });
      expect(requests[1]).toMatchObject({
        method: "POST",
        url: "/repos/acme/app/pulls",
        auth: `Bearer ${token}`,
        body: {
          title: "Draft title",
          body: "Draft body",
          head: `factory/run/${runId}`,
          base: "dev",
          draft: true,
        },
      });
      const found = await adapter.findPullRequestByHead({
        repository: "acme/app",
        head: `factory/run/${runId}`,
        base: "dev",
      });
      expect(found?.number).toBe(41);
      expect(requests[2]!.url).toContain(
        `head=${encodeURIComponent(`acme:factory/run/${runId}`)}`,
      );
      const updated = await adapter.updatePullRequest({
        repository: "acme/app",
        number: 41,
        title: "Updated",
        body: "Updated body",
      });
      expect(updated).toMatchObject({
        number: 41,
        draft: true,
        headBranch: `factory/run/${runId}`,
        baseBranch: "dev",
      });
      expect(requests[3]).toMatchObject({
        method: "PATCH",
        url: "/repos/acme/app/pulls/41",
        body: { title: "Updated", body: "Updated body" },
      });
      fail = true;
      let message = "";
      try {
        await adapter.createPullRequest({
          repository: "acme/app",
          title: "x",
          body: "y",
          head: `factory/run/${runId}`,
          base: "dev",
          draft: true,
        });
      } catch (error) {
        message = error instanceof Error ? error.message : String(error);
      }
      expect(message).toContain("GitHub");
      expect(message).not.toContain(token);
    } finally {
      server.stop(true);
    }
  });
});
