import { createAccessClient } from "@software-factory/access";
import {
  OPERATION_CATALOG,
  OPERATION_KINDS,
  type OperationKind,
} from "@software-factory/core";
import {
  createToolServer,
  type JsonRpcHandler,
  serveStdio,
} from "@software-factory/tool-server";

const OPERATION_TOOL_BY_KIND = new Map<OperationKind, string>(
  OPERATION_KINDS.map((kind) => [kind, kind.replaceAll("-", "_")]),
);
const OPERATION_KIND_BY_TOOL = new Map<string, OperationKind>(
  [...OPERATION_TOOL_BY_KIND.entries()].map(([kind, tool]) => [tool, kind]),
);

interface HttpResult {
  status: number;
  ok: boolean;
  payload: unknown;
}

export type McpFetch = (url: string, init?: RequestInit) => Promise<Response>;

export interface McpHandlerOptions {
  baseUrl?: string;
  fetchImpl?: McpFetch;
  env?: Record<string, string | undefined>;
}

function actorProperty() {
  return {
    description:
      "Human actor id or actor object. The surface is always recorded as mcp.",
    oneOf: [
      { type: "string" },
      {
        type: "object",
        properties: { id: { type: "string" } },
        required: ["id"],
      },
    ],
  };
}

function confirmationProperty() {
  return {
    type: "object",
    description:
      "Structured human confirmation for privileged operations: { confirmed: true, by: non-empty actor id }.",
    properties: {
      confirmed: { type: "boolean" },
      by: { type: "string" },
    },
    required: ["confirmed", "by"],
  };
}

function inputFieldSchema(kind: OperationKind, field: string) {
  const definition = OPERATION_CATALOG[kind];
  const structured = definition.input.structured?.includes(field) === true;
  const type = structured
    ? "object"
    : field === "priority"
      ? "number"
      : field === "recommendation" ||
          field === "requirements" ||
          field === "content"
        ? "object"
        : "string";
  const description = structured
    ? `Structured non-empty object required by ${definition.label}.`
    : `${definition.label} input field "${field}".`;
  return { type, description };
}

function operationToolSchema(kind: OperationKind) {
  const definition = OPERATION_CATALOG[kind];
  const fields = [
    ...new Set([...definition.input.required, ...definition.input.optional]),
  ];
  const inputProperties = Object.fromEntries(
    fields.map((field) => [field, inputFieldSchema(kind, field)]),
  );
  return {
    type: "object",
    description: `Structured envelope for ${definition.label}.`,
    properties: {
      projectId: {
        type: "string",
        description: "Project identifier when the operation is project-scoped.",
      },
      actor: actorProperty(),
      input: {
        type: "object",
        description: `${definition.label} input (${definition.intendedEffect})`,
        properties: inputProperties,
        ...(definition.input.required.length > 0
          ? { required: [...definition.input.required] }
          : {}),
      },
      branch: { type: "string", description: "Requested integration branch." },
      changeNature: {
        type: "string",
        description: "Optional change nature override (restrictive only).",
      },
      confirmation: confirmationProperty(),
      recommendation: {
        type: "object",
        description: "Model recommendation; never authorizes an effect.",
      },
    },
    ...(definition.input.required.length > 0 ? { required: ["input"] } : {}),
  };
}

function buildTools(): Array<Record<string, unknown>> {
  const tools: Array<Record<string, unknown>> = OPERATION_KINDS.map((kind) => {
    const definition = OPERATION_CATALOG[kind];
    return {
      name: OPERATION_TOOL_BY_KIND.get(kind)!,
      description: `${definition.label}: ${definition.intendedEffect}`,
      inputSchema: operationToolSchema(kind),
    };
  });
  tools.push(
    {
      name: "natural_language_command",
      description:
        "Interpret a natural-language operator command as a proposed structured operation and execute it through the single orchestrator operations layer.",
      inputSchema: {
        type: "object",
        properties: {
          projectId: {
            type: "string",
            description: "Project identifier for the command.",
          },
          command: {
            type: "string",
            description: "Natural-language operator command text.",
          },
          actor: actorProperty(),
          branch: {
            type: "string",
            description: "Requested integration branch.",
          },
          confirmation: confirmationProperty(),
          recommendation: {
            type: "object",
            description: "Model recommendation; never authorizes an effect.",
          },
        },
        required: ["projectId", "command"],
      },
    },
    {
      name: "get_decisions_center",
      description:
        "Read the persisted, sanitized decisions center from the orchestrator.",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string" } },
      },
    },
    {
      name: "list_operations",
      description:
        "List sanitized structured operation audit records persisted by the orchestrator.",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          kind: { type: "string" },
          limit: { type: "number" },
        },
      },
    },
    {
      name: "get_operation",
      description: "Read one sanitized structured operation audit record.",
      inputSchema: {
        type: "object",
        properties: { operationId: { type: "string" } },
        required: ["operationId"],
      },
    },
  );
  return tools;
}

const TOOLS = buildTools();

function requiredArgumentError(
  name: string,
  args: Record<string, unknown>,
): string | null {
  if (OPERATION_KIND_BY_TOOL.has(name)) {
    const kind = OPERATION_KIND_BY_TOOL.get(name)!;
    const definition = OPERATION_CATALOG[kind];
    const input = isPlainRecord(args.input) ? args.input : {};
    for (const field of definition.input.required) {
      const value = input[field];
      if (definition.input.structured?.includes(field)) {
        if (!isPlainRecord(value) || Object.keys(value).length === 0)
          return `Missing required argument: input.${field}`;
      } else if (typeof value !== "string" || !value.trim()) {
        return `Missing required argument: input.${field}`;
      }
    }
    return null;
  }
  if (name === "natural_language_command") {
    if (typeof args.projectId !== "string" || !args.projectId.trim())
      return "Missing required argument: projectId";
    if (typeof args.command !== "string" || !args.command.trim())
      return "Missing required argument: command";
    return null;
  }
  if (name === "get_operation") {
    if (typeof args.operationId !== "string" || !args.operationId.trim())
      return "Missing required argument: operationId";
  }
  return null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function toolContent(
  payload: unknown,
  isError: boolean,
): Record<string, unknown> {
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: payload,
    isError,
  };
}

function actorFromArgs(args: Record<string, unknown>): {
  id: string;
  surface: "mcp";
} {
  const raw = args.actor;
  let id = "mcp-client";
  if (typeof raw === "string" && raw.trim()) id = raw.trim();
  else if (isPlainRecord(raw) && typeof raw.id === "string" && raw.id.trim()) {
    id = raw.id.trim();
  }
  return { id, surface: "mcp" };
}

function operationEnvelope(
  kind: OperationKind,
  args: Record<string, unknown>,
): Record<string, unknown> {
  const envelope: Record<string, unknown> = {
    kind,
    actor: actorFromArgs(args),
    input: isPlainRecord(args.input) ? args.input : {},
  };
  if (typeof args.projectId === "string" && args.projectId.trim())
    envelope.projectId = args.projectId.trim();
  if (typeof args.branch === "string") envelope.branch = args.branch;
  if (args.changeNature !== undefined)
    envelope.changeNature = args.changeNature;
  if (args.confirmation !== undefined)
    envelope.confirmation = args.confirmation;
  if (isPlainRecord(args.recommendation))
    envelope.recommendation = args.recommendation;
  return envelope;
}

export function createMcpHandler(
  options: McpHandlerOptions = {},
): JsonRpcHandler {
  const env = options.env ?? process.env;
  const access = createAccessClient({
    baseUrl:
      options.baseUrl ??
      env.FACTORY_ORCHESTRATOR_URL ??
      "http://127.0.0.1:4310",
    env,
    fetchImpl: options.fetchImpl,
  });

  const requestOrchestrator = async (
    method: "GET" | "POST",
    pathname: string,
    body?: Record<string, unknown>,
  ): Promise<HttpResult> => {
    const response = await access.fetch(pathname, {
      method,
      headers: {
        accept: "application/json",
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    let payload: unknown = text;
    try {
      payload = JSON.parse(text);
    } catch {
      // Preserve non-JSON error text as the payload.
    }
    return { status: response.status, ok: response.ok, payload };
  };

  const callTool = async (
    name: string,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> => {
    if (OPERATION_KIND_BY_TOOL.has(name)) {
      const kind = OPERATION_KIND_BY_TOOL.get(name)!;
      const result = await requestOrchestrator(
        "POST",
        "/api/operations",
        operationEnvelope(kind, args),
      );
      return toolContent(result.payload, !result.ok);
    }
    if (name === "natural_language_command") {
      const body: Record<string, unknown> = {
        projectId: args.projectId,
        command: args.command,
        actor: actorFromArgs(args),
      };
      if (typeof args.branch === "string") body.branch = args.branch;
      if (args.confirmation !== undefined)
        body.confirmation = args.confirmation;
      if (isPlainRecord(args.recommendation))
        body.recommendation = args.recommendation;
      const result = await requestOrchestrator("POST", "/api/commands", body);
      return toolContent(result.payload, !result.ok);
    }
    if (name === "get_decisions_center") {
      const params = new URLSearchParams();
      if (typeof args.projectId === "string" && args.projectId.trim())
        params.set("projectId", args.projectId.trim());
      const query = params.toString();
      const result = await requestOrchestrator(
        "GET",
        `/api/decisions-center${query ? `?${query}` : ""}`,
      );
      return toolContent(result.payload, !result.ok);
    }
    if (name === "list_operations") {
      const params = new URLSearchParams();
      if (typeof args.projectId === "string" && args.projectId.trim())
        params.set("projectId", args.projectId.trim());
      if (typeof args.kind === "string" && args.kind.trim())
        params.set("kind", args.kind.trim());
      if (typeof args.limit === "number" && Number.isFinite(args.limit))
        params.set("limit", String(args.limit));
      const query = params.toString();
      const result = await requestOrchestrator(
        "GET",
        `/api/operations${query ? `?${query}` : ""}`,
      );
      return toolContent(result.payload, !result.ok);
    }
    if (name === "get_operation") {
      if (typeof args.operationId !== "string" || !args.operationId.trim()) {
        return toolContent({ error: "operationId is required" }, true);
      }
      const result = await requestOrchestrator(
        "GET",
        `/api/operations/${encodeURIComponent(args.operationId.trim())}`,
      );
      return toolContent(result.payload, !result.ok);
    }
    return {
      content: [{ type: "text", text: `unknown tool: ${name}` }],
      isError: true,
    };
  };

  return createToolServer({
    name: "software-factory-mcp",
    version: "0.4.0",
    tools: TOOLS,
    invalidArguments: requiredArgumentError,
    call: callTool,
  });
}

if (import.meta.main) {
  serveStdio(createMcpHandler()).catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : "MCP server failed");
    process.exitCode = 1;
  });
}
