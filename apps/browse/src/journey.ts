import {
  type BrowseTarget,
  type Journey,
  openJourney,
  type PageAction,
  type UploadKind,
} from "@software-factory/browse";
import { mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { startApplication } from "./application";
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

/** A model that failed may have left half a trail; the next one starts anew. */
function ownDirectory(parent: string): string {
  mkdirSync(parent, { recursive: true });
  return path.join(parent, String(readdirSync(parent).length + 1));
}

/**
 * One journey of the QA. The agent does not receive the expected path or how
 * the result is recognized, because it would aim at them.
 */
export function journeyTools(
  settings: Settings,
  { intention, directory }: NonNullable<Settings["journey"]>,
): Toolset {
  let journey: Promise<Journey> | null = null;
  let finished = false;
  const open = () =>
    (journey ??= (async () => {
      const variables = await projectVariables(settings);
      return openJourney({
        baseUrl: settings.serve
          ? await startApplication(settings.serve, settings.worktree, variables)
          : settings.origins[0]!,
        knownSecrets: variables.hidden,
        servesWorktree: settings.serve !== null,
        origins: settings.origins,
        executablePath: process.env.FACTORY_CHROMIUM || undefined,
        intention,
        directory: ownDirectory(directory),
        // Only the Run's own application may be used again from zero.
        disposable: settings.serve !== null,
        ...(settings.secrets?.length ? { secrets: secretSource(settings) } : {}),
      });
    })());
  /** Writes the evidence while the agent waits, since it may end at once. */
  const conclude = async (current: Journey) => {
    if (finished) return;
    finished = true;
    await current.finish();
  };

  return {
    tools: [
      tool("read", "Lê a tela atual."),
      tool("look", "Mostra a imagem da tela atual."),
      tool(
        "act",
        "Age em um elemento da tela, como uma pessoa faria, e devolve a tela resultante.",
        {
          action: {
            type: "string",
            enum: ["click", "fill", "press", "select", "check"],
          },
          target,
          value: string("Texto, tecla ou opção."),
          position: {
            type: "integer",
            minimum: 1,
            description:
              "Só quando vários elementos são iguais e nada os distingue.",
          },
        },
        ["action", "target"],
      ),
      tool(
        "upload",
        "Anexa um arquivo de teste a um campo de arquivo.",
        {
          file: { type: "string", enum: ["text", "csv", "image", "pdf"] },
          target,
        },
        ["file", "target"],
      ),
      ...secretTools(settings),
      tool("back", "Volta para a tela anterior, como o botão do navegador."),
      tool(
        "go_to",
        "Abre um endereço digitado. Conta como desvio: use só se a tela não oferecer caminho.",
        { address: string("Caminho, como /conta.") },
        ["address"],
      ),
      tool(
        "give_up",
        "Encerra a jornada quando a tela não permite cumprir o objetivo.",
        {
          looked_for: {
            type: "array",
            items: { type: "string" },
            description:
              "O nome do controle que faltou, como cancelar ou frete. Uma palavra por item, e só a ação que faltou.",
          },
          reason: string("O que aconteceu, em uma ou duas frases."),
        },
        ["looked_for", "reason"],
      ),
    ],
    async call(name, args) {
      if (finished) return text("A jornada já terminou.");
      const current = await open();
      if (name === "look")
        return {
          content: [
            {
              type: "image",
              data: (await current.look()).toString("base64"),
              mimeType: "image/png",
            },
          ],
        };
      const on = (args.target ?? {}) as BrowseTarget;
      const answer = await (() => {
        switch (name) {
          case "act":
            return current.act(
              args.action as PageAction,
              on,
              args.value === undefined ? undefined : String(args.value),
              args.position === undefined ? undefined : Number(args.position),
            );
          case "upload":
            return current.upload(args.file as UploadKind, on);
          case "use_secret":
            return current.useSecret({
              name: String(args.secret ?? ""),
              environment: args.environment as string | undefined,
              field: args.field as string | undefined,
              target: args.target as BrowseTarget | undefined,
            });
          case "back":
            return current.back();
          case "go_to":
            return current.goTo(String(args.address ?? ""));
          case "give_up":
            return current.giveUp(
              [args.looked_for ?? []].flat().map(String),
              String(args.reason ?? ""),
            );
          default:
            return current.read();
        }
      })();
      if (current.ended()) await conclude(current);
      return text(answer);
    },
    async close() {
      const current = await journey?.catch(() => null);
      if (current) await conclude(current);
    },
  };
}
