import { containsSensitiveText } from "@software-factory/core";
import { type FactoryStore, StoreError } from "@software-factory/store";
import {
  closeSync,
  existsSync,
  fsyncSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";
import documentation from "./factory-settings.json";

type Service = "orchestrator" | "runner";
type SettingName = keyof typeof documentation;
type Env = Record<string, string | undefined>;

interface Entry {
  group: string;
  services: Service[];
  /** Why nobody changes it through the API; without it, a person may. */
  locked?: string;
  names: SettingName[];
}

const ACCESS = "decide quem entra na IntraCode";
const DESTINATION = "decide para onde a IntraCode envia uma credencial";
const PROGRAM = "decide o que esta máquina executa e com qual isolamento";
const IDENTITY = "decide quem é o Runner, o que ele recebe e onde trabalha";

/** What the panel shows. Whatever is not listed is not a setting of a person. */
const CATALOG: readonly Entry[] = [
  {
    group: "GitHub",
    services: ["orchestrator", "runner"],
    names: ["FACTORY_GITHUB_TOKEN"],
  },
  {
    group: "GitHub",
    services: ["orchestrator"],
    names: ["FACTORY_GITHUB_POLL_MS"],
  },
  {
    group: "GitHub",
    services: ["orchestrator", "runner"],
    locked: DESTINATION,
    names: ["FACTORY_GITHUB_API_URL"],
  },
  {
    group: "Modelo de decisão",
    services: ["orchestrator"],
    names: [
      "FACTORY_DECISION_MODEL_PROVIDER",
      "FACTORY_DECISION_MODEL_ID",
      "FACTORY_DECISION_MODEL_VERSION",
      "FACTORY_DECISION_MODEL_API_KEY",
      "FACTORY_JEV_API_KEY",
      "FACTORY_JEV_DECISION_MODEL_API_KEY",
      "FACTORY_OPENAI_API_KEY",
      "FACTORY_OPENAI_DECISIONS_API_KEY",
      "FACTORY_GEMINI_API_KEY",
      "FACTORY_GEMINI_DECISIONS_API_KEY",
      "FACTORY_GEMINI_DECISION_MODEL_API_KEY",
      "FACTORY_DECISION_MODEL_COST_PER_CALL_USD",
      "FACTORY_DECISION_MODEL_TIMEOUT_MS",
      "FACTORY_DECISION_MODEL_ACTIVATION_TIMEOUT_MS",
      "FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS",
    ],
  },
  {
    group: "Modelo de decisão",
    services: ["orchestrator"],
    locked: DESTINATION,
    names: [
      "FACTORY_DECISION_MODEL_BASE_URL",
      "FACTORY_JEV_API_URL",
      "FACTORY_JEV_BASE_URL",
      "FACTORY_OPENAI_API_URL",
      "FACTORY_OPENAI_BASE_URL",
      "FACTORY_OPENAI_DECISIONS_BASE_URL",
      "FACTORY_GEMINI_API_URL",
      "FACTORY_GEMINI_BASE_URL",
      "FACTORY_GEMINI_DECISIONS_BASE_URL",
    ],
  },
  {
    group: "Orchestrator",
    services: ["orchestrator"],
    names: [
      "FACTORY_BASE_CHECK_CACHE_MS",
      "FACTORY_HEARTBEAT_TTL_MS",
      "FACTORY_OFFER_TTL_MS",
      "FACTORY_RATCHET_TICK_MS",
      "FACTORY_RECONCILE_MS",
      "FACTORY_REVIEW_PUBLICATION_STALE_MS",
      "FACTORY_RUN_CONTEXT_MAX_BYTES",
    ],
  },
  {
    group: "Runner",
    services: ["runner"],
    names: [
      "FACTORY_RUNNER_NAME",
      "FACTORY_CONTEXT_BUDGET_TOKENS",
      "FACTORY_OPENCODE_TIMEOUT_MS",
      "FACTORY_VERIFICATION_TIMEOUT_MS",
      "FACTORY_POLL_MS",
      "FACTORY_PROGRESS_INTERVAL_MS",
      "FACTORY_DEPENDENCY_PROBE_INTERVAL_MS",
      "FACTORY_DATABASE_TIMEOUT_MS",
    ],
  },
  {
    group: "Runner",
    services: ["runner"],
    locked: IDENTITY,
    names: [
      "FACTORY_RUNNER_ID",
      "FACTORY_RUNNER_HOST",
      "FACTORY_RUNNER_KIND",
      "FACTORY_RUNNER_PROFILE",
      "FACTORY_RUNNER_TASKS",
      "FACTORY_RUNNER_MARGINS",
      "FACTORY_RUNNER_UNMEASURED_SIGNALS",
      "FACTORY_WORKSPACE_ROOT",
      "FACTORY_LOCK_PORT",
    ],
  },
  {
    group: "Limpeza",
    services: ["runner"],
    names: [
      "FACTORY_CLEANUP_INTERVAL_MS",
      "FACTORY_CLEANUP_DISK_PRESSURE_MB",
      "FACTORY_RETENTION_INTERVAL_MS",
      "FACTORY_CACHE_BUDGET_MB",
      "FACTORY_CACHE_BUDGETS_MB",
      "FACTORY_TTL_BROWSER_SECONDS",
      "FACTORY_TTL_CACHE_SECONDS",
      "FACTORY_TTL_DATABASE_SECONDS",
      "FACTORY_TTL_LOCAL_SERVICE_SECONDS",
      "FACTORY_TTL_PROCESS_SECONDS",
      "FACTORY_TTL_TEMP_DIR_SECONDS",
      "FACTORY_TTL_WORKTREE_SECONDS",
    ],
  },
  {
    group: "Programas e Sandbox",
    services: ["runner"],
    locked: PROGRAM,
    names: [
      "FACTORY_SANDBOX",
      "FACTORY_SANDBOX_IMAGE",
      "FACTORY_SANDBOX_NETWORK",
      "FACTORY_SANDBOX_ENV",
      "FACTORY_SANDBOX_STORE",
      "FACTORY_SANDBOX_AUTH_FILE",
      "FACTORY_BROWSE_COMMAND",
      "FACTORY_INTEGRATIONS_COMMAND",
      "FACTORY_CHROMIUM",
      "FACTORY_PSQL",
      "FACTORY_PROVISION_RUN_DATABASE",
    ],
  },
  {
    group: "Acesso",
    services: ["orchestrator"],
    locked: ACCESS,
    names: [
      "FACTORY_AUTH",
      "FACTORY_BIND_HOST",
      "FACTORY_ALLOWED_HOSTS",
      "FACTORY_TAILSCALE_OPERATORS",
    ],
  },
  {
    group: "Acesso",
    services: ["runner"],
    locked: ACCESS,
    names: ["FACTORY_ACCESS_TOKEN", "FACTORY_ACCESS_TOKEN_FILE"],
  },
  {
    group: "Acesso",
    services: ["orchestrator", "runner"],
    locked: DESTINATION,
    names: ["FACTORY_ORCHESTRATOR_URL"],
  },
  {
    group: "Cofre e banco",
    services: ["orchestrator"],
    locked: "mover a chave do cofre pode torná-lo ilegível",
    names: ["FACTORY_VAULT_KEY_FILE", "FACTORY_VAULT_SOCKET"],
  },
  {
    group: "Cofre e banco",
    services: ["orchestrator", "runner"],
    locked: "trocar o banco deixa para trás tudo o que a IntraCode registrou",
    names: ["FACTORY_DATABASE_URL"],
  },
];

const SECRET = /(_API_KEY|_TOKEN|_DATABASE_URL)$/;
const NUMBER = /_(MS|MB|SECONDS|BYTES|TOKENS|USD)$/;
/** Bun and Node read these the same way between single quotes. */
const WRITABLE = /^[^\p{Cc}'$]{1,4000}$/u;

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

function valueProblem(name: string, value: string): string | null {
  if (!WRITABLE.test(value))
    return "o valor é uma linha de até 4000 caracteres, sem aspas simples nem cifrão";
  if (NUMBER.test(name) && !/^\d+(\.\d+)?$/.test(value))
    return `${name} é um número`;
  return null;
}

/** Changes one setting of an env file and keeps every other line. */
export function editEnvText(
  text: string,
  name: string,
  value: string | null,
): string {
  const assigns = new RegExp(`^\\s*(?:export\\s+)?${name}\\s*=`);
  const lines = text === "" ? [] : text.replace(/\n$/, "").split("\n");
  const at = lines.findIndex((line) => assigns.test(line));
  const kept = lines.filter((line) => !assigns.test(line));
  if (value !== null)
    kept.splice(at < 0 ? kept.length : at, 0, `${name}='${value}'`);
  const edited = kept.length === 0 ? "" : `${kept.join("\n")}\n`;
  const expected = { ...parseEnv(text) } as Env;
  if (value === null) delete expected[name];
  else expected[name] = value;
  // A line inside a value of several lines may look like an assignment.
  const actual = parseEnv(edited) as Env;
  const names = new Set([...Object.keys(expected), ...Object.keys(actual)]);
  if ([...names].some((key) => expected[key] !== actual[key]))
    throw refuse("o arquivo de ambiente tem uma forma que não sei editar");
  return edited;
}

/** Whoever reads the file sees the old text or the new one, never half. */
function replaceFile(link: string, text: string): void {
  const file = realpathSync(link);
  const temporary = `${file}.${process.pid}.tmp`;
  rmSync(temporary, { force: true });
  const descriptor = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(descriptor, text);
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  renameSync(temporary, file);
}

/** The env file of an installed Orchestrator, which Bun got as an argument. */
export const installedEnvFile = (
  execArgv: readonly string[] = process.execArgv,
): string | null =>
  execArgv
    .map((argument) => argument.replace(/^--env-file=/, ""))
    .find(
      (file, index) =>
        file !== execArgv[index] &&
        path.basename(file) === "orchestrator.env" &&
        existsSync(file),
    ) ?? null;

export type FactorySettings = ReturnType<typeof openFactorySettings>;

/**
 * The settings of the services installed on this machine. Created when the
 * process starts, so that it knows which values the process runs with.
 */
export function openFactorySettings(env: Env, file: string | null) {
  const files: Partial<Record<Service, string>> = file
    ? {
        orchestrator: file,
        runner: path.join(path.dirname(file), "runner.env"),
      }
    : {};
  const read = (service: Service): Env | null => {
    const at = files[service];
    return at && existsSync(at) ? parseEnv(readFileSync(at, "utf8")) : null;
  };
  const atStart = read("orchestrator") ?? {};
  /** The service got it from elsewhere, and that wins over the file. */
  const overridden = (name: string) =>
    env[name] !== undefined && env[name] !== atStart[name];

  const find = (name: unknown) =>
    CATALOG.find(({ names }) => (names as unknown[]).includes(name));
  const lockedBecause = (entry: Entry, name: string, now: Files) => {
    if (entry.locked) return entry.locked;
    if (!entry.services.some((service) => now[service]))
      return entry.services.includes("orchestrator")
        ? "este Orchestrator não foi instalado com bun run release"
        : "não há um Runner instalado nesta máquina ao lado do Orchestrator";
    if (entry.services.includes("orchestrator") && overridden(name))
      return "vem do ambiente do serviço, que vale mais do que o arquivo";
    return null;
  };
  type Files = Record<Service, Env | null>;
  const readAll = (): Files => ({
    orchestrator: read("orchestrator"),
    runner: read("runner"),
  });
  const closed = (authenticated: boolean) =>
    !file
      ? "este Orchestrator não foi instalado com bun run release, então não há arquivo de ambiente para editar"
      : !authenticated
        ? "alterar exige FACTORY_AUTH=required"
        : null;

  return {
    async describe(store: FactoryStore, authenticated: boolean) {
      const now = readAll();
      const changes = await store.listFactorySettingChanges();
      const runnerId = now.runner?.FACTORY_RUNNER_ID;
      const runnerStart = runnerId
        ? await store.getRunnerStart(runnerId)
        : null;
      const reason = closed(authenticated);
      const settings = CATALOG.flatMap((entry) =>
        entry.names.map((name) => {
          const mine = entry.services.includes("orchestrator");
          const inFile = entry.services
            .map((service) => now[service]?.[name])
            .find((value) => value !== undefined);
          const environment = mine && overridden(name);
          const value = environment ? env[name] : inFile;
          const change = changes.find((entry) => entry.name === name);
          const secret = SECRET.test(name);
          const locked = lockedBecause(entry, name, now);
          return {
            name: name as string,
            group: entry.group,
            ...documentation[name],
            value:
              value === undefined || secret || containsSensitiveText(value)
                ? null
                : value,
            secret,
            isSet: value !== undefined && value !== "",
            source: environment
              ? ("environment" as const)
              : value === undefined
                ? ("default" as const)
                : ("file" as const),
            editable: reason === null && locked === null,
            /** Why this one cannot change, apart from the reason for all. */
            reason: locked,
            services: entry.services,
            restart: true as const,
            pending:
              (mine &&
                !environment &&
                now.orchestrator !== null &&
                now.orchestrator[name] !== atStart[name]) ||
              // A Runner does not tell its values, only when it started.
              (change !== undefined &&
                change.services.includes("runner") &&
                (runnerStart === null || change.at > runnerStart)),
            updatedBy: change?.actor ?? null,
            updatedAt: change?.at ?? null,
          };
        }),
      );
      return { editable: reason === null, reason, settings };
    },

    async change(
      store: FactoryStore,
      input: {
        name: unknown;
        value: string | null;
        actor: { id: string; surface: string };
        authenticated: boolean;
      },
    ): Promise<void> {
      const { value, actor } = input;
      const reason = closed(input.authenticated);
      if (reason) throw refuse(reason);
      if (!["web", "cli"].includes(actor.surface))
        throw refuse(
          "configurações da IntraCode só mudam pelo painel ou pela CLI",
        );
      const entry = find(input.name);
      if (!entry) throw refuse("esta configuração não existe");
      const name = input.name as string;
      const now = readAll();
      const problem =
        lockedBecause(entry, name, now) ??
        (value === null ? null : valueProblem(name, value));
      if (problem) throw refuse(problem);
      const services = entry.services.filter((service) => now[service]);
      const edits = services.map((service) => ({
        file: files[service]!,
        text: editEnvText(readFileSync(files[service]!, "utf8"), name, value),
      }));
      // Recorded first: a change without a record could not be noticed.
      await store.recordFactorySettingChange({
        name,
        services,
        cleared: value === null,
        actor: actor.id,
        surface: actor.surface,
      });
      for (const edit of edits) replaceFile(edit.file, edit.text);
    },
  };
}
