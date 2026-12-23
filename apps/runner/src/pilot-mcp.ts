import { spawn } from "node:child_process";

export interface PilotMcpToolResult {
  isError: boolean;
  payload: Record<string, any>;
  raw: Record<string, any>;
}

export interface PilotMcpClient {
  request(method: string, params?: Record<string, unknown>): Promise<any>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<PilotMcpToolResult>;
  close(): Promise<void>;
}

interface PendingRequest {
  resolve: (value: any) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export async function createPilotMcpClient(input: {
  url: string;
  env?: Record<string, string | undefined>;
  requestTimeoutMs?: number;
}): Promise<PilotMcpClient> {
  const timeoutMs = input.requestTimeoutMs ?? 30000;
  const child = spawn(process.execPath, ["apps/mcp/src/index.ts"], {
    env: {
      ...(input.env ?? process.env),
      FACTORY_ORCHESTRATOR_URL: input.url,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });
  let nextId = 1;
  let buffer = "";
  let stderr = "";
  let closed = false;
  const pending = new Map<number, PendingRequest>();

  const rejectAll = (error: Error) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }
    pending.clear();
  };
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (chunk: string) => {
    stderr += chunk;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (chunk: string) => {
    buffer += chunk;
    while (buffer.includes("\n")) {
      const index = buffer.indexOf("\n");
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message: Record<string, any>;
      try {
        message = JSON.parse(line) as Record<string, any>;
      } catch {
        continue;
      }
      if (typeof message.id !== "number") continue;
      const entry = pending.get(message.id);
      if (!entry) continue;
      pending.delete(message.id);
      clearTimeout(entry.timer);
      if (message.error) {
        entry.reject(
          new Error(
            `MCP error ${String(message.error.code ?? "unknown")}: ${String(message.error.message ?? "")}`,
          ),
        );
      } else {
        entry.resolve(message.result);
      }
    }
  });
  child.on("exit", (code, signal) => {
    closed = true;
    rejectAll(
      new Error(
        `MCP server exited (${String(code ?? signal)}): ${stderr.trim()}`,
      ),
    );
  });

  const request = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve, reject) => {
      if (closed) {
        reject(new Error(`MCP server unavailable: ${stderr.trim()}`));
        return;
      }
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request timeout: ${method}`));
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer });
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`,
      );
    });

  const initialized = await request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "pilot-mcp-fixture", version: "0.4.0" },
  });
  if (initialized?.protocolVersion !== "2025-06-18") {
    throw new Error(
      `MCP initialize failed: ${JSON.stringify(initialized)}`,
    );
  }
  child.stdin.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      method: "notifications/initialized",
      params: {},
    })}\n`,
  );

  return {
    request,
    async callTool(name, args) {
      const result = await request("tools/call", {
        name,
        arguments: args,
      });
      const text =
        Array.isArray(result?.content) &&
        typeof result.content[0]?.text === "string"
          ? result.content[0].text
          : "";
      let fallbackPayload: Record<string, any> = {};
      try {
        if (text) fallbackPayload = JSON.parse(text) as Record<string, any>;
      } catch {
        fallbackPayload = { raw: text };
      }
      const payload = (result?.structuredContent ??
        fallbackPayload) as Record<string, any>;
      return {
        isError: result?.isError === true,
        payload,
        raw: result as Record<string, any>,
      };
    },
    async close() {
      if (closed) return;
      child.stdin.end();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 2000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    },
  };
}
