import {
  type Browse,
  type BrowseTarget,
  openBrowse,
  type PageAction,
} from "@software-factory/browse";
import type { VisualCaptureContract } from "@software-factory/core";
import { readFileSync } from "node:fs";
import path from "node:path";
import { startApplication, stopApplication } from "./application";
import {
  projectVariables,
  secretSource,
  secretTools,
  type Settings,
  string,
  target,
  text,
  tool,
  type Toolset,
} from "./settings";

const { env } = process;

/** The free browser: open any page of the project, act and save tests. */
export function exploreTools(settings: Settings): Toolset {
  const capture =
    env.FACTORY_VISUAL_CAPTURE_CONTRACT && env.FACTORY_VISUAL_EVIDENCE_DIR
      ? {
          contract: JSON.parse(
            readFileSync(env.FACTORY_VISUAL_CAPTURE_CONTRACT, "utf8"),
          ) as VisualCaptureContract,
          directory: env.FACTORY_VISUAL_EVIDENCE_DIR,
        }
      : undefined;

  const tools = [
    tool(
      "open",
      "Abre um endereço em um perfil limpo e devolve o conteúdo da página.",
      {
        address: string(
          "Caminho da aplicação, como /login, ou URL autorizada.",
        ),
        ...(capture
          ? {
              scenario: {
                type: "string",
                description: "Cenário do contrato; ajusta o dispositivo.",
                enum: capture.contract.scenarios.map((entry) => entry.scenario),
              },
            }
          : {}),
      },
      ["address"],
    ),
    tool("read", "Lê de novo a página aberta."),
    tool(
      "act",
      "Age em um elemento e devolve a página resultante.",
      {
        action: {
          type: "string",
          enum: ["click", "fill", "press", "select", "check"],
        },
        target,
        value: string("Texto, tecla ou opção."),
      },
      ["action", "target"],
    ),
    ...secretTools(settings),
    tool(
      "expect",
      "Confirma que um elemento está visível. Um teste precisa de ao menos um.",
      { target },
      ["target"],
    ),
    ...(capture
      ? [
          tool(
            "capture",
            "Grava a captura do cenário aberto, com o que você observou.",
            { observedResult: string("O que a tela mostra.") },
            ["observedResult"],
          ),
        ]
      : []),
    ...(settings.testDirectory
      ? [
          tool(
            "save_test",
            "Repete os passos desde o último open e, se passarem, grava um teste Playwright.",
            { title: string("Comportamento verificado.") },
            ["title"],
          ),
        ]
      : []),
  ];

  let browse: Promise<Browse> | null = null;
  const session = () =>
    (browse ??= (async () => {
      const variables = await projectVariables(settings);
      return openBrowse({
        baseUrl: settings.serve
          ? await startApplication(settings.serve, settings.worktree, variables)
          : settings.origins[0]!,
        knownSecrets: variables.hidden,
        servesWorktree: settings.serve !== null,
        origins: settings.origins,
        executablePath: env.FACTORY_CHROMIUM || undefined,
        capture,
        ...(settings.secrets?.length ? { secrets: secretSource(settings) } : {}),
        tests: settings.testDirectory
          ? { directory: path.resolve(settings.testDirectory) }
          : undefined,
      });
    })().catch((error) => {
      // The next call may start again, for instance after a fix in the code.
      stopApplication();
      browse = null;
      throw error;
    }));

  return {
    tools,
    async call(name, args) {
      const current = await session();
      const on = (args.target ?? {}) as BrowseTarget;
      switch (name) {
        case "open":
          return text(
            await current.open(
              String(args.address ?? ""),
              args.scenario === undefined ? undefined : String(args.scenario),
            ),
          );
        case "act":
          return text(
            await current.act(
              args.action as PageAction,
              on,
              args.value === undefined ? undefined : String(args.value),
            ),
          );
        case "use_secret":
          return text(
            await current.useSecret({
              name: String(args.secret ?? ""),
              environment: args.environment as string | undefined,
              field: args.field as string | undefined,
              target: args.target as BrowseTarget | undefined,
            }),
          );
        case "expect":
          return text(await current.expect(on));
        case "capture":
          return text(await current.capture(String(args.observedResult ?? "")));
        case "save_test":
          return text(await current.saveTest(String(args.title ?? "")));
        default:
          return text(await current.read());
      }
    },
    async close() {
      await (await browse)?.close();
    },
  };
}
