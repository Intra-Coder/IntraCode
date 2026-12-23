import { describe, expect, test } from "bun:test";
import { resolve } from "node:path";
import { createMcpHandler, type McpFetch } from "./index";

function makeHandler(fetchImpl?: McpFetch) {
  return createMcpHandler({
    baseUrl: "http://127.0.0.1:4310",
    fetchImpl:
      fetchImpl ??
      (async () => {
        throw new Error("unexpected HTTP call");
      }),
  });
}

describe("MCP surface contract", () => {
  test("initializes and exposes the full operation catalog plus decision center reads", async () => {
    const handler = makeHandler();
    const initialized = await handler({
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: "2025-06-18",
        capabilities: {},
        clientInfo: { name: "fixture", version: "1.0.0" },
      },
    });
    expect(initialized).toMatchObject({
      jsonrpc: "2.0",
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
        serverInfo: { name: "software-factory-mcp" },
      },
    });
    expect(
      await handler({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      }),
    ).toBeNull();

    const listed = await handler({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/list",
      params: {},
    });
    const tools = (
      listed?.result as { tools: Array<{ name: string; inputSchema: unknown }> }
    ).tools;
    const names = tools.map((tool) => tool.name).sort();
    expect(names).toEqual(
      [
        "approve_decision",
        "authorize_integration",
        "authorize_publication",
        "cancel_operation",
        "close_ci_experiment",
        "create_trigger",
        "decide_retro_proposal",
        "discuss_spec",
        "dispatch_spec",
        "get_decisions_center",
        "get_operation",
        "list_operations",
        "natural_language_command",
        "open_ci_experiment",
        "pause_implementations",
        "promote_dev_to_main",
        "publish_spec",
        "reject_decision",
        "respond_to_blocked",
        "resume_implementations",
        "retry_blocked_run",
        "grant_secret",
        "retire_secret",
        "revoke_secret_grant",
        "cancel_run",
        "redirect_run",
        "request_rework",
        "set_variable",
        "set_work_completion",
        "set_work_dependency",
        "start_qa",
        "confirm_qa",
        "remove_variable",
        "report_qa",
        "stop_qa",
        "review_choice",
      ].sort(),
    );
    for (const tool of tools) {
      expect(tool.inputSchema).toMatchObject({ type: "object" });
    }
  });

  test("routes every operation through /api/operations with surface forced to mcp", async () => {
    const requests: Array<{
      url: string;
      method: string;
      headers: Record<string, string>;
      body: unknown;
    }> = [];
    const handler = makeHandler(async (url, init) => {
      requests.push({
        url,
        method: init?.method ?? "GET",
        headers: (init?.headers ?? {}) as Record<string, string>,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return new Response(
        JSON.stringify({
          status: "accepted",
          decision: "accepted",
          operation: { id: "op-1", kind: "pause-implementations" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const response = await handler({
      jsonrpc: "2.0",
      id: "pause",
      method: "tools/call",
      params: {
        name: "pause_implementations",
        arguments: {
          projectId: "fixture",
          actor: { id: "operator-mcp", surface: "api" },
          input: { reason: "drain review queue" },
          branch: "dev",
          changeNature: "control",
          confirmation: { confirmed: true, by: "operator-mcp" },
          recommendation: {
            source: "model/decisions#v1",
            choice: "accepted",
          },
        },
      },
    });
    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: "pause",
      result: {
        isError: false,
        structuredContent: {
          decision: "accepted",
          operation: { id: "op-1", kind: "pause-implementations" },
        },
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:4310/api/operations");
    expect(requests[0]!.method).toBe("POST");
    expect(requests[0]!.headers["content-type"]).toBe("application/json");
    expect(requests[0]!.headers.origin).toBeUndefined();
    expect(requests[0]!.body).toEqual({
      kind: "pause-implementations",
      actor: { id: "operator-mcp", surface: "mcp" },
      input: { reason: "drain review queue" },
      projectId: "fixture",
      branch: "dev",
      changeNature: "control",
      confirmation: { confirmed: true, by: "operator-mcp" },
      recommendation: {
        source: "model/decisions#v1",
        choice: "accepted",
      },
    });
  });

  test("routes retro proposal decisions through the single operations endpoint with mcp surface", async () => {
    const requests: Array<{ url: string; method: string; body: unknown }> = [];
    const handler = makeHandler(async (url, init) => {
      requests.push({
        url,
        method: init?.method ?? "GET",
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      return new Response(
        JSON.stringify({
          status: "accepted",
          decision: "accepted",
          proposalId: "proposal-56",
          operation: { id: "op-retro", kind: "decide-retro-proposal" },
        }),
        { status: 201, headers: { "content-type": "application/json" } },
      );
    });
    const response = await handler({
      jsonrpc: "2.0",
      id: "retro",
      method: "tools/call",
      params: {
        name: "decide_retro_proposal",
        arguments: {
          projectId: "fixture",
          actor: { id: "operator-retro", surface: "web" },
          input: {
            proposalId: "proposal-56",
            decision: "accept",
            reason: "accepted after review",
          },
          recommendation: { source: "model/decisions#v1", choice: "reject" },
        },
      },
    });
    expect(response).toMatchObject({
      jsonrpc: "2.0",
      id: "retro",
      result: {
        isError: false,
        structuredContent: { decision: "accepted" },
      },
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]!.url).toBe("http://127.0.0.1:4310/api/operations");
    expect(requests[0]!.body).toEqual({
      kind: "decide-retro-proposal",
      actor: { id: "operator-retro", surface: "mcp" },
      projectId: "fixture",
      input: {
        proposalId: "proposal-56",
        decision: "accept",
        reason: "accepted after review",
      },
      recommendation: { source: "model/decisions#v1", choice: "reject" },
    });

    const invalid = await handler({
      jsonrpc: "2.0",
      id: "retro-missing",
      method: "tools/call",
      params: {
        name: "decide_retro_proposal",
        arguments: {
          input: { proposalId: "proposal-56", decision: "accept" },
        },
      },
    });
    expect(invalid).toMatchObject({
      jsonrpc: "2.0",
      id: "retro-missing",
      error: { code: -32602 },
    });
  });

  test("forwards confirmation and policy refusals without adding a bypass", async () => {
    const handler = makeHandler(
      async () =>
        new Response(
          JSON.stringify({
            error: "confirmation required",
            decision: "requires-confirmation",
            reasons: ["confirmation required"],
            operation: {
              id: "op-pending",
              kind: "authorize-publication",
              decision: "requires-confirmation",
            },
          }),
          { status: 428, headers: { "content-type": "application/json" } },
        ),
    );
    const response = await handler({
      jsonrpc: "2.0",
      id: 9,
      method: "tools/call",
      params: {
        name: "authorize_publication",
        arguments: {
          actor: "release-operator",
          input: { runId: "run-1", environment: "staging", reason: "publish" },
        },
      },
    });
    expect(response).toMatchObject({
      id: 9,
      result: {
        isError: true,
        structuredContent: {
          decision: "requires-confirmation",
          operation: { id: "op-pending" },
        },
      },
    });
  });

  test("routes natural-language commands and decision center reads through the orchestrator", async () => {
    const requests: Array<{ url: string; method: string; body?: unknown }> = [];
    const handler = makeHandler(async (url, init) => {
      requests.push({
        url,
        method: init?.method ?? "GET",
        ...(typeof init?.body === "string"
          ? { body: JSON.parse(init.body) }
          : {}),
      });
      return new Response(
        JSON.stringify(
          (init?.method ?? "GET") === "GET"
            ? { generatedAt: "2026-12-18T00:00:00.000Z", blockedRuns: [] }
            : { recognized: true, decision: "accepted" },
        ),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
    const command = await handler({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "natural_language_command",
        arguments: {
          projectId: "fixture",
          command: "Pausar implementações porque drenar fila",
          actor: { id: "operator-mcp", surface: "web" },
          branch: "dev",
          confirmation: { confirmed: true, by: "operator-mcp" },
          recommendation: {
            source: "model/decisions#v1",
            choice: "rejected",
          },
        },
      },
    });
    expect(command).toMatchObject({
      result: { isError: false, structuredContent: { recognized: true } },
    });
    const center = await handler({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "get_decisions_center",
        arguments: { projectId: "fixture" },
      },
    });
    expect(center).toMatchObject({
      result: { isError: false, structuredContent: { blockedRuns: [] } },
    });
    const operations = await handler({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: {
        name: "list_operations",
        arguments: {
          projectId: "fixture",
          kind: "pause-implementations",
          limit: 5,
        },
      },
    });
    expect(operations).toMatchObject({ result: { isError: false } });
    const detail = await handler({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: {
        name: "get_operation",
        arguments: { operationId: "op/id" },
      },
    });
    expect(detail).toMatchObject({ result: { isError: false } });
    expect(requests.map((entry) => [entry.method, entry.url])).toEqual([
      ["POST", "http://127.0.0.1:4310/api/commands"],
      ["GET", "http://127.0.0.1:4310/api/decisions-center?projectId=fixture"],
      [
        "GET",
        "http://127.0.0.1:4310/api/operations?projectId=fixture&kind=pause-implementations&limit=5",
      ],
      ["GET", "http://127.0.0.1:4310/api/operations/op%2Fid"],
    ]);
    expect(requests[0]!.body).toEqual({
      projectId: "fixture",
      command: "Pausar implementações porque drenar fila",
      actor: { id: "operator-mcp", surface: "mcp" },
      branch: "dev",
      confirmation: { confirmed: true, by: "operator-mcp" },
      recommendation: { source: "model/decisions#v1", choice: "rejected" },
    });
  });

  test("rejects non-loopback orchestrator URLs and keeps local loopback hosts", () => {
    expect(() =>
      createMcpHandler({ baseUrl: "http://192.168.1.10:4310" }),
    ).toThrow(/loopback/i);
    expect(() => createMcpHandler({ baseUrl: "https://example.com" })).toThrow(
      /loopback/i,
    );
    expect(() =>
      createMcpHandler({ baseUrl: "http://user:pass@127.0.0.1:4310" }),
    ).toThrow(/credentials/i);
    for (const baseUrl of [
      "http://127.0.0.1:4310",
      "http://localhost:4310/",
      "http://[::1]:4310",
    ]) {
      expect(() => createMcpHandler({ baseUrl })).not.toThrow();
    }
  });

  test("returns JSON-RPC protocol errors for unknown methods and tools", async () => {
    const handler = makeHandler();
    expect(
      await handler({ jsonrpc: "2.0", id: 20, method: "resources/list" }),
    ).toEqual({
      jsonrpc: "2.0",
      id: 20,
      error: { code: -32601, message: "Method not found: resources/list" },
    });
    expect(
      await handler({
        jsonrpc: "2.0",
        id: 21,
        method: "tools/call",
        params: { name: "unknown_tool", arguments: {} },
      }),
    ).toMatchObject({
      jsonrpc: "2.0",
      id: 21,
      error: { code: -32602 },
    });
  });

  test("advertises required catalog fields, descriptions and structured confirmation", async () => {
    const handler = makeHandler();
    const listed = await handler({
      jsonrpc: "2.0",
      id: 40,
      method: "tools/list",
      params: {},
    });
    const tools = (
      listed?.result as {
        tools: Array<{ name: string; inputSchema: Record<string, any> }>;
      }
    ).tools;
    const createTrigger = tools.find((tool) => tool.name === "create_trigger")!;
    expect(createTrigger.inputSchema.required).toContain("input");
    expect(createTrigger.inputSchema.properties.input.required).toEqual(
      expect.arrayContaining(["task", "ticketRef"]),
    );
    expect(
      createTrigger.inputSchema.properties.input.properties.task.description,
    ).toBeTruthy();
    expect(
      createTrigger.inputSchema.properties.recommendation.description,
    ).toContain("never authorizes");
    expect(createTrigger.inputSchema.properties.confirmation.type).toBe(
      "object",
    );
    expect(
      createTrigger.inputSchema.properties.confirmation.required,
    ).toContain("by");
    expect(
      createTrigger.inputSchema.properties.confirmation.oneOf,
    ).toBeUndefined();
    const getOperation = tools.find((tool) => tool.name === "get_operation")!;
    expect(getOperation.inputSchema.required).toEqual(["operationId"]);
  });

  test("returns JSON-RPC -32602 for missing required arguments without calling the orchestrator", async () => {
    let fetchCalls = 0;
    const handler = makeHandler(async () => {
      fetchCalls += 1;
      return new Response("{}", {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    const missingOperationId = await handler({
      jsonrpc: "2.0",
      id: 41,
      method: "tools/call",
      params: { name: "get_operation", arguments: {} },
    });
    expect(missingOperationId).toMatchObject({
      jsonrpc: "2.0",
      id: 41,
      error: { code: -32602 },
    });
    const missingCommand = await handler({
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: {
        name: "natural_language_command",
        arguments: { projectId: "fixture" },
      },
    });
    expect(missingCommand).toMatchObject({
      jsonrpc: "2.0",
      id: 42,
      error: { code: -32602 },
    });
    const missingTicketRef = await handler({
      jsonrpc: "2.0",
      id: 43,
      method: "tools/call",
      params: {
        name: "create_trigger",
        arguments: {
          projectId: "fixture",
          actor: "operator",
          input: { task: "explore" },
        },
      },
    });
    expect(missingTicketRef).toMatchObject({
      jsonrpc: "2.0",
      id: 43,
      error: { code: -32602 },
    });
    expect(fetchCalls).toBe(0);
  });

  test("reports transport failures as tool errors without leaking request bodies", async () => {
    const handler = makeHandler(async () => {
      throw new Error("connection refused");
    });
    const response = await handler({
      jsonrpc: "2.0",
      id: 30,
      method: "tools/call",
      params: {
        name: "create_trigger",
        arguments: {
          actor: "operator",
          input: {
            projectId: "fixture",
            task: "explore",
            ticketRef: "T-1",
            prompt: "pilot-github-token secret",
            reasoning: "private reasoning",
          },
        },
      },
    });
    expect(response).toMatchObject({
      id: 30,
      result: { isError: true },
    });
    expect(JSON.stringify(response)).not.toContain("pilot-github-token");
    expect(JSON.stringify(response)).not.toContain("private reasoning");
  });

  test("serves newline-delimited JSON-RPC over stdio", async () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const child = Bun.spawn(
      [process.execPath, resolve(import.meta.dir, "index.ts")],
      {
        cwd: repoRoot,
        env: {
          ...process.env,
          FACTORY_ORCHESTRATOR_URL: "http://127.0.0.1:4310",
        },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
      },
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "test", version: "1" },
        },
      })}\n`,
    );
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
      })}\n`,
    );
    child.stdin.write("{ invalid json\n");
    child.stdin.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      })}\n`,
    );
    child.stdin.end();
    const stdout = await new Response(child.stdout).text();
    const stderr = await new Response(child.stderr).text();
    expect(await child.exited).toBe(0);
    expect(stderr).toBe("");
    const lines = stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toHaveLength(3);
    expect(lines[0]).toMatchObject({
      id: 1,
      result: {
        protocolVersion: "2025-06-18",
        capabilities: { tools: {} },
      },
    });
    expect(lines[1]).toMatchObject({
      id: null,
      error: { code: -32700 },
    });
    const tools = (lines[2]!.result as { tools: unknown[] }).tools;
    expect(Array.isArray(tools)).toBe(true);
    expect(tools.length).toBeGreaterThan(10);
  });
});
