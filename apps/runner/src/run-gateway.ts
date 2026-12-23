import {
  chmodSync,
  mkdtempSync,
  readdirSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
} from "node:fs";
import path from "node:path";
import type { SealedValue, SecretBinding } from "@software-factory/vault/seal";
import { type RunnerClient, RunnerClientError } from "./client";
import {
  createProjectEnvironment,
  type ProjectEnvironment,
} from "./project-environment";

/** A tool the grants of a Run give to its agent. */
export interface GrantedTool {
  name: string;
  /** `integration.action`. */
  action: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** Facts of a secret that the Run's browser may ask for. Never its value. */
export interface GrantedSecret extends SecretBinding {
  /** Who the account is, for the agent to choose. */
  note?: string;
}

export interface RunGateway extends AsyncDisposable {
  /** Directory of the socket, which a Sandbox has to see. */
  directory: string;
  socket: string;
  tools: GrantedTool[];
  secrets: GrantedSecret[];
  /** For the processes of the project; null when there is nothing to give. */
  project: ProjectEnvironment | null;
}

/** What each path of the socket may forward, and nothing else. */
const FORWARDS: Record<
  string,
  { route: string; fields: string[]; timeoutMs?: number }
> = {
  "/call": {
    route: "integration-calls",
    fields: ["action", "environment", "args"],
    // Beyond what the Orchestrator waits for the slowest action.
    timeoutMs: 55_000,
  },
  "/release": {
    route: "secret-releases",
    fields: ["name", "environment", "origin", "recipient"],
  },
};

/** What the browser asks before it starts the application. */
const ENVIRONMENT_PATH = "/environment";

/** What the Orchestrator answered, without the request that asked. */
const reasonOf = (error: unknown) =>
  error instanceof RunnerClientError
    ? error.message.replace(/^\S+ \S+ failed \(\d+\): /, "")
    : "o pedido não chegou ao Orchestrator";

const PREFIX = "/tmp/sf-run-";
const SOCKET = "gateway.sock";

/** Collects what a Runner that was killed left: a socket nobody answers. */
async function sweepDeadGateways(): Promise<void> {
  const parent = path.dirname(PREFIX);
  for (const name of readdirSync(parent)) {
    const directory = path.join(parent, name);
    if (!directory.startsWith(PREFIX)) continue;
    try {
      if (statSync(directory).uid !== process.getuid?.()) continue;
      const socket = path.join(directory, SOCKET);
      const answers = await fetch("http://runner/", {
        unix: socket,
        signal: AbortSignal.timeout(1_000),
      }).then(
        () => true,
        (error) => (error as Error).name === "TimeoutError",
      );
      if (answers) continue;
      if (statSync(socket).isSocket()) unlinkSync(socket);
      // Refuses to remove a directory that holds anything else.
      rmdirSync(directory);
    } catch {
      // Another Runner is opening or closing it.
    }
  }
}

/**
 * The agent's way to ask for a secret to be used. Its processes have neither
 * the address nor the credential of the Orchestrator: they reach a socket that
 * speaks for this Run only and ends with it. Returns null when nothing was
 * granted and the project has no variable.
 */
export async function openRunGateway(input: {
  client: RunnerClient;
  runId: string;
  runnerId: string;
  fenced(body: Record<string, unknown>): Record<string, unknown>;
}): Promise<RunGateway | null> {
  const { client, runnerId, fenced } = input;
  const run = `/api/runs/${input.runId}`;
  const {
    tools,
    secrets,
    // An Orchestrator of an earlier release does not know them.
    variables = {},
    processSecrets = [],
  } = await client
    .get<{
      tools: GrantedTool[];
      secrets: GrantedSecret[];
      variables?: Record<string, string>;
      processSecrets?: SecretBinding[];
    }>(
      `${run}/integrations?runnerId=${encodeURIComponent(runnerId)}`,
    )
    .catch((error) => {
      // An Orchestrator of an earlier release has no vault.
      if (error instanceof RunnerClientError && error.status === 404)
        return {
          tools: [],
          secrets: [],
          variables: undefined,
          processSecrets: undefined,
        };
      throw error;
    });
  const project =
    processSecrets.length > 0 || Object.keys(variables).length > 0
      ? createProjectEnvironment({
          variables,
          secrets: processSecrets,
          release: (request) =>
            client
              .post<SealedValue>(
                `${run}/secret-releases`,
                fenced({ ...request, runnerId }),
              )
              .catch((error) => {
                throw new Error(`${request.name}: ${reasonOf(error)}`);
              }),
        })
      : null;
  if (tools.length === 0 && secrets.length === 0 && !project) return null;

  // The Run's own directory is too long for a socket path.
  await sweepDeadGateways();
  const directory = mkdtempSync(PREFIX);
  chmodSync(directory, 0o700);
  const socket = path.join(directory, SOCKET);
  // @ts-expect-error A socket also obeys idleTimeout; Bun's types say no.
  const server = Bun.serve({
    unix: socket,
    // An action of an integration may answer after the usual ten seconds.
    idleTimeout: 60,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      const forward = FORWARDS[pathname];
      if (request.method === "POST" && pathname === ENVIRONMENT_PATH && project)
        return project.open().then(
          (environment) =>
            Response.json({ environment, hidden: project.hidden() }),
          (error: Error) =>
            Response.json({ error: error.message }, { status: 403 }),
        );
      if (request.method !== "POST" || !forward)
        return Response.json({ error: "not found" }, { status: 404 });
      try {
        const body = (await request.json()) as Record<string, unknown>;
        return Response.json(
          await client.post(
            `${run}/${forward.route}`,
            fenced({
              ...Object.fromEntries(
                forward.fields.map((field) => [field, body[field]]),
              ),
              runnerId,
            }),
            forward.timeoutMs,
          ),
        );
      } catch (error) {
        return Response.json(
          { error: reasonOf(error) },
          { status: error instanceof RunnerClientError ? error.status : 502 },
        );
      }
    },
  });
  return {
    directory,
    socket,
    tools,
    secrets,
    project,
    async [Symbol.asyncDispose]() {
      await server.stop(true);
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
