import { describe, expect, test } from "bun:test";
import { PassThrough } from "node:stream";
import { createToolServer, serveStdio } from "../index";

const server = createToolServer({
  name: "test",
  version: "1.0.0",
  tools: [{ name: "echo" }],
  invalidArguments: (_tool, args) => (args.text ? null : "text is required"),
  async call(_tool, { text }) {
    if (text === "fail") throw new Error("it failed");
    return { content: [{ type: "text", text }] };
  },
});
const call = (params: unknown) =>
  server({ jsonrpc: "2.0", id: 1, method: "tools/call", params });

describe("tool server", () => {
  test("negotiates a version it knows", async () => {
    const version = async (protocolVersion: string) =>
      (
        (await server({
          id: 1,
          method: "initialize",
          params: { protocolVersion },
        })) as { result: { protocolVersion: string } }
      ).result.protocolVersion;
    expect(await version("2024-11-05")).toBe("2024-11-05");
    expect(await version("1999-01-01")).toBe("2025-06-18");
  });

  test("separates a wrong call from a tool that failed", async () => {
    expect(await call({ name: "other" })).toMatchObject({
      error: { code: -32602, message: "Unknown tool: other" },
    });
    expect(await call({ name: "echo" })).toMatchObject({
      error: { message: "text is required" },
    });
    expect(
      await call({ name: "echo", arguments: { text: "fail" } }),
    ).toMatchObject({
      result: { isError: true, content: [{ text: "it failed" }] },
    });
  });

  test("answers line by line and stays up after invalid JSON", async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const served = serveStdio(server, input, output);
    input.end(
      'not json\n\n{"method":"notifications/initialized"}\n{"id":2,"method":"ping"}\n',
    );
    await served;
    output.end();
    const lines = (await output.toArray()).join("").trim().split("\n");
    expect(lines.map((line) => JSON.parse(line))).toEqual([
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: -32700, message: "Parse error" },
      },
      { jsonrpc: "2.0", id: 2, result: {} },
    ]);
  });
});
