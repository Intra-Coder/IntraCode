import type { AuditOptions, SecretSource } from "@software-factory/browse";
import type { QaIntention } from "@software-factory/core";

/** What the Runner writes in `FACTORY_BROWSE`. */
export interface Settings {
  origins: string[];
  serve: { command: string; url: string } | null;
  /** Absolute; null when the Task may not write. */
  testDirectory: string | null;
  worktree: string;
  /** Where to ask for the secrets that were granted to the Run. */
  socket?: string;
  secrets?: readonly (SecretSource["secrets"][number] & { note?: string })[];
  /** Whether the project's processes have variables to ask for. */
  variables?: boolean;
  /** Offers one journey of the QA in place of the free browser. */
  journey?: { intention: QaIntention; directory: string };
  /** Runs the part of the QA without an agent, in place of a server. */
  audit?: Pick<
    AuditOptions,
    "starts" | "checks" | "commands" | "regressions"
  > & { file: string };
}

/** What one mode of this server offers. */
export interface Toolset {
  tools: ReturnType<typeof tool>[];
  call(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{
    content: (
      | { type: "text"; text: string }
      | { type: "image"; data: string; mimeType: string }
    )[];
  }>;
  close(): Promise<void>;
}

export const text = (value: string) => ({
  content: [{ type: "text" as const, text: value }],
});
export const target = {
  type: "object",
  description:
    "Elemento como uma pessoa o descreve: role e name, ou label, ou text. Se o nome se repete, within é um texto do mesmo item ou região.",
  properties: Object.fromEntries(
    ["role", "name", "label", "text", "within"].map((key) => [
      key,
      { type: "string" },
    ]),
  ),
};
export const tool = (
  name: string,
  description: string,
  properties: Record<string, unknown> = {},
  required: string[] = [],
) => ({
  name,
  description,
  inputSchema: { type: "object", properties, required },
});
export const string = (description: string) => ({
  type: "string",
  description,
});

/** Test accounts, when a person granted some to the Run. */
export function secretTools({ secrets = [] }: Settings) {
  return secrets.length > 0
    ? [
        tool(
          "use_secret",
          `Usa uma conta de teste na página aberta, sem mostrar o valor. Disponíveis: ${secrets
            .map(
              ({ name, kind, environment, origins, note }) =>
                `${name} (${note ? `${note}; ` : ""}${kind}, ${environment}, em ${origins.join(" ou ")})`,
            )
            .join("; ")}.`,
          {
            secret: {
              type: "string",
              enum: [...new Set(secrets.map(({ name }) => name))],
            },
            environment: string("Só quando o nome existe em mais de um."),
            field: {
              type: "string",
              enum: ["username", "password", "code", "file"],
            },
            target,
          },
          ["secret"],
        ),
      ]
    : [];
}

/** Speaks to the Runner, which speaks for this Run only. */
async function ask<T>(
  socket: string | undefined,
  route: string,
  body: unknown,
): Promise<T> {
  const response = await fetch(`http://runner/${route}`, {
    unix: socket,
    method: "POST",
    body: JSON.stringify(body),
  });
  const answer = (await response.json()) as T & { error?: string };
  if (!response.ok) throw new Error(answer.error ?? "pedido recusado");
  return answer;
}

export interface ProjectVariables {
  environment: Record<string, string>;
  /** Values that no page, picture or text may show. */
  hidden: string[];
}

/** What the project's processes receive. Only asked for when there is one. */
export const projectVariables = ({
  socket,
  variables,
  serve,
  audit,
}: Settings): Promise<ProjectVariables> =>
  variables && (serve || audit)
    ? ask(socket, "environment", {})
    : Promise.resolve({ environment: {}, hidden: [] });

/** The Orchestrator decides; the answer is sealed for this process only. */
export function secretSource({ socket, secrets = [] }: Settings): SecretSource {
  return {
    secrets,
    release: (input) => ask(socket, "release", input),
  };
}
