import { createInterface } from "node:readline";

export const MCP_PROTOCOL_VERSION = "2025-06-18";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];

type Fields = Record<string, unknown>;

/** Answers one JSON-RPC message; notifications get null. */
export type JsonRpcHandler = (message: unknown) => Promise<Fields | null>;

export interface ToolServerOptions {
  name: string;
  version: string;
  /** Tool definitions, exactly as `tools/list` returns them. */
  tools: readonly Fields[];
  /** Why the arguments cannot be used, or null. */
  invalidArguments?(tool: string, args: Fields): string | null;
  /** Returns the result of `tools/call`. An exception becomes a tool error. */
  call(tool: string, args: Fields): Promise<Fields>;
}

const isRecord = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const failure = (id: unknown, code: number, message: string): Fields => ({
  jsonrpc: "2.0",
  id: id ?? null,
  error: { code, message },
});

/** The part of the Model Context Protocol that a server of tools needs. */
export function createToolServer(options: ToolServerOptions): JsonRpcHandler {
  const names = new Set(options.tools.map((tool) => String(tool.name)));
  return async (message) => {
    if (!isRecord(message)) return failure(null, -32600, "Invalid Request");
    const { id, method } = message;
    if (!("id" in message)) return null;
    if (typeof method !== "string")
      return failure(id, -32600, "Invalid Request");
    if (method.startsWith("notifications/")) return null;
    const answer = (result: Fields): Fields => ({
      jsonrpc: "2.0",
      id: id ?? null,
      result,
    });
    const params = isRecord(message.params) ? message.params : {};
    if (method === "initialize") {
      const requested = String(params.protocolVersion ?? "");
      return answer({
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested)
          ? requested
          : MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: options.name, version: options.version },
      });
    }
    if (method === "ping") return answer({});
    if (method === "tools/list") return answer({ tools: options.tools });
    if (method !== "tools/call")
      return failure(id, -32601, `Method not found: ${method}`);

    if (typeof params.name !== "string" || !params.name.trim())
      return failure(id, -32602, "tool name is required");
    if (!names.has(params.name))
      return failure(id, -32602, `Unknown tool: ${params.name}`);
    const args = isRecord(params.arguments) ? params.arguments : {};
    const invalid = options.invalidArguments?.(params.name, args);
    if (invalid) return failure(id, -32602, invalid);
    try {
      return answer(await options.call(params.name, args));
    } catch (error) {
      const text = error instanceof Error ? error.message : "tool failed";
      return answer({ content: [{ type: "text", text }], isError: true });
    }
  };
}

/** Answers one message per line, in order, until the input ends. */
export async function serveStdio(
  handler: JsonRpcHandler,
  input: NodeJS.ReadableStream = process.stdin,
  output: NodeJS.WritableStream = process.stdout,
): Promise<void> {
  const lines = createInterface({ input, crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    let response: Fields | null;
    try {
      response = await handler(JSON.parse(line));
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
      response = failure(null, -32700, "Parse error");
    }
    if (response !== null) output.write(`${JSON.stringify(response)}\n`);
  }
}
