import { isLoopbackHost, isTailnetHost } from "@software-factory/access";
import {
  containsSensitiveText,
  SECRET_ENVIRONMENTS,
  SECRET_EXPIRY_WARNING_DAYS,
  type SecretEnvironment,
  variableNameProblem,
} from "@software-factory/core";
import {
  ACTION_TIMEOUT_MS,
  BROWSER_ACTION,
  findAction,
  INTEGRATIONS,
  needsNamedRun,
  PROCESS_ACTION,
} from "@software-factory/integrations";
import type { SealedSecret, VaultSecret } from "@software-factory/store";
import type { SecretBinding, SecretKind } from "@software-factory/vault/seal";
import { SECRET_KINDS, WORKTREE_ORIGIN } from "@software-factory/vault/seal";
import { resolveAccessPolicy } from "./access";

type Env = Record<string, string | undefined>;

/** Beyond what the Broker waits, so that its reason arrives. */
const MARGIN_MS = 4_000;

/** The Broker answered with a reason that may be shown. */
export class VaultRefusal extends Error {}

export interface VaultBroker {
  key(): Promise<{ keyId: string; publicKey: string }>;
  call(input: {
    secret: VaultSecret;
    sealed: SealedSecret;
    action: string;
    args: Record<string, string>;
  }): Promise<{ ok: boolean; status: number; text: string }>;
  /** Seals a value for one browser, at one origin. */
  release(input: {
    secret: VaultSecret;
    sealed: SealedSecret;
    origin: string;
    recipient: string;
  }): Promise<SealedSecret>;
  /** Confirms that a value opens and seals it with the current key. */
  reseal(input: {
    binding: SecretBinding;
    sealed: SealedSecret;
  }): Promise<SealedSecret>;
}

export const bindingOf = (secret: VaultSecret): SecretBinding => ({
  projectId: secret.projectId,
  environment: secret.environment,
  name: secret.name,
  kind: secret.kind as SecretKind,
  integration: secret.integration,
  origins: secret.origins,
});

/** Why this Orchestrator has no vault, or the way to reach its Broker. */
export function vaultBroker(
  env: Env,
): { ok: true; broker: VaultBroker } | { ok: false; reason: string } {
  const unix = env.FACTORY_VAULT_SOCKET?.trim();
  if (!unix) return { ok: false, reason: "o cofre não está configurado" };
  // Without credentials, any process of this machine could grant itself one.
  if (!resolveAccessPolicy(env).required)
    return { ok: false, reason: "o cofre exige FACTORY_AUTH=required" };
  const send = async <T>(
    path: string,
    body?: unknown,
    timeoutMs = ACTION_TIMEOUT_MS,
  ): Promise<T> => {
    let response: Response;
    try {
      response = await fetch(`http://vault${path}`, {
        unix,
        method: body === undefined ? "GET" : "POST",
        signal: AbortSignal.timeout(timeoutMs + MARGIN_MS),
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      throw new VaultRefusal("o Broker do cofre não respondeu");
    }
    const data = (await response.json()) as T & { error?: string };
    if (!response.ok)
      throw new VaultRefusal(data.error ?? "o cofre recusou o pedido");
    return data;
  };
  return {
    ok: true,
    broker: {
      key: () => send("/key"),
      call: ({ secret, ...rest }) =>
        send(
          "/call",
          { binding: bindingOf(secret), ...rest },
          findAction(rest.action)?.action.timeoutMs,
        ),
      release: ({ secret, ...rest }) =>
        send("/release", { binding: bindingOf(secret), ...rest }),
      reseal: (input) => send("/reseal", input),
    },
  };
}

/** What a person reads about a secret. There is no value to show. */
export function describeSecret(secret: VaultSecret, now: Date) {
  const days =
    secret.expiresAt === null
      ? null
      : Math.floor((Date.parse(secret.expiresAt) - now.getTime()) / 86_400_000);
  return {
    ...secret,
    expiresInDays: days,
    state:
      days === null || days > SECRET_EXPIRY_WARNING_DAYS
        ? "active"
        : days < 0
          ? "expired"
          : "expiring",
  };
}

/** The catalog as the panel and the CLI show it. */
export const describeIntegrations = () =>
  INTEGRATIONS.map(({ actions, secret, ...integration }) => ({
    ...integration,
    secret: { kind: secret.kind },
    actions: Object.entries(actions).map(([key, action]) => ({
      name: `${integration.id}.${key}`,
      label: action.label,
      effect: action.effect,
      costs: action.costs === true,
      exposes: action.exposes === true,
    })),
  }));

const NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAXIMUM_NOTE_LENGTH = 200;
const BASE64URL = /^[A-Za-z0-9_-]{16,400000}$/;

function originProblem(origin: unknown): string | null {
  if (typeof origin !== "string" || !URL.canParse(origin))
    return "cada origem precisa ser um endereço, como https://staging.example.com";
  const url = new URL(origin);
  if (!["http:", "https:"].includes(url.protocol))
    return "a origem precisa ser https";
  if (url.origin !== origin)
    return `use só a origem, sem caminho: ${url.origin}`;
  if (
    url.protocol !== "https:" &&
    !(
      url.protocol === "http:" &&
      (isLoopbackHost(url.hostname) || isTailnetHost(url.hostname))
    )
  )
    return "fora desta máquina e da tailnet, a origem precisa ser https";
  return null;
}

/** Reads a registration. The value arrives already sealed. */
export function parseRegistration(body: Record<string, unknown>):
  | {
      ok: true;
      binding: SecretBinding & { environment: SecretEnvironment };
      sealed: SealedSecret;
      expiresAt: string | null;
      /** Undefined when the registration does not mention it. */
      note?: string | null;
      replace: boolean;
    }
  | { ok: false; error: string } {
  const refuse = (error: string) => ({ ok: false, error }) as const;
  const { projectId, environment, name, kind, integration, origins } = body;
  if (typeof projectId !== "string") return refuse("falta o projeto");
  if (!(SECRET_ENVIRONMENTS as readonly unknown[]).includes(environment))
    return refuse(`o ambiente é um destes: ${SECRET_ENVIRONMENTS.join(", ")}`);
  if (typeof kind !== "string" || !Object.hasOwn(SECRET_KINDS, kind))
    return refuse(
      `o tipo é um destes: ${Object.keys(SECRET_KINDS).join(", ")}`,
    );
  if (typeof name !== "string" || (kind !== "variable" && !NAME.test(name)))
    return refuse("o nome usa letras minúsculas, números e hífen");
  if (!Array.isArray(origins) || origins.length === 0 || origins.length > 10)
    return refuse("informe de uma a dez origens");
  if (kind === "variable") {
    const problem = variableNameProblem(name);
    if (problem) return refuse(problem);
    if (
      environment !== "test" ||
      integration !== null ||
      origins.some((origin) => origin !== WORKTREE_ORIGIN)
    )
      return refuse(
        `uma variável secreta é do ambiente test e da origem ${WORKTREE_ORIGIN}`,
      );
  }
  const wrong = origins
    .filter(
      (origin) =>
        origin !== WORKTREE_ORIGIN ||
        integration !== null ||
        environment !== "test",
    )
    .map(originProblem)
    .find((problem) => problem !== null);
  if (wrong) return refuse(wrong);
  if (integration !== null) {
    const found = INTEGRATIONS.find(({ id }) => id === integration);
    if (!found) return refuse("esta integração não está no catálogo");
    if (found.secret.kind !== kind)
      return refuse(
        `${found.name} usa um segredo do tipo ${found.secret.kind}`,
      );
    if (origins.length !== 1) return refuse("uma integração tem uma origem só");
    const official = found.origins?.[environment as SecretEnvironment];
    const here =
      environment === "test" &&
      isLoopbackHost(new URL(origins[0] as string).hostname);
    // A simulator on this machine cannot take the key anywhere else.
    if (official && origins[0] !== official && !here)
      return refuse(`${found.name} atende em ${official}`);
  } else if (kind === "api-key")
    return refuse("uma chave de API precisa de uma integração do catálogo");
  else if (environment === "production")
    return refuse("em produção só há leitura, e um login não garante isso");
  const sealed = body.sealed as Partial<SealedSecret> | undefined;
  if (
    typeof sealed?.keyId !== "string" ||
    typeof sealed.enc !== "string" ||
    typeof sealed.ct !== "string" ||
    !BASE64URL.test(sealed.enc) ||
    !BASE64URL.test(sealed.ct)
  )
    return refuse("o valor precisa chegar selado");
  const { expiresAt } = body;
  if (
    expiresAt !== null &&
    expiresAt !== undefined &&
    (typeof expiresAt !== "string" || Number.isNaN(Date.parse(expiresAt)))
  )
    return refuse("a data de vencimento é inválida");
  const { note } = body;
  if (
    note !== undefined &&
    note !== null &&
    (typeof note !== "string" ||
      note.length > MAXIMUM_NOTE_LENGTH ||
      /\p{Cc}/u.test(note) ||
      containsSensitiveText(note))
  )
    return refuse(
      `a nota é uma linha de até ${MAXIMUM_NOTE_LENGTH} caracteres, e todos podem lê-la: não ponha segredo nela`,
    );
  return {
    ok: true,
    binding: {
      projectId,
      environment: environment as SecretEnvironment,
      name,
      kind: kind as SecretKind,
      integration: integration as string | null,
      origins: origins as string[],
    },
    sealed: { keyId: sealed.keyId, enc: sealed.enc, ct: sealed.ct },
    expiresAt: expiresAt ? new Date(expiresAt as string).toISOString() : null,
    ...(note === undefined
      ? {}
      : { note: (note as string | null)?.trim() || null }),
    replace: body.replace === true,
  };
}

/** Whether the project's own processes may receive this secret. */
export const servesProcesses = (secret: VaultSecret) =>
  ["variable", "credential"].includes(secret.kind) &&
  secret.integration === null &&
  secret.origins.includes(WORKTREE_ORIGIN);

/** Why these actions cannot be granted for this secret, or null. */
export function grantProblem(
  secret: VaultSecret,
  actions: readonly string[],
  target: { runId: string | null } = { runId: null },
): string | null {
  if (actions.length === 0) return "diga quais ações conceder";
  for (const name of actions) {
    if (secret.integration === null) {
      const possible = [
        ...(secret.kind === "variable" ? [] : [BROWSER_ACTION]),
        ...(servesProcesses(secret) ? [PROCESS_ACTION] : []),
      ];
      if (!possible.includes(name))
        return `este segredo só serve a: ${possible.join(", ")}`;
      continue;
    }
    const found = findAction(name);
    if (found?.integration.id !== secret.integration)
      return `${name} não é uma ação de ${secret.integration}`;
    if (secret.environment === "production" && found.action.effect !== "read")
      return `${name} altera dados, e em produção só há leitura`;
    if (
      target.runId === null &&
      needsNamedRun(found.action, secret.environment)
    )
      return `${name} gera custo, expõe algo ou destrói dados: conceda a um Run, não a uma Task`;
  }
  return null;
}
