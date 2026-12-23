/**
 * The only process that reads secrets. The Orchestrator decides whether a use
 * is granted; the Broker still refuses what no grant may allow.
 */
import {
  ACTION_TIMEOUT_MS,
  environmentProblem,
  findAction,
  type Integration,
} from "@software-factory/integrations";
import {
  createSecretRedactor,
  totpCode,
  type VaultKeyring,
} from "@software-factory/vault";
import {
  hiddenParts,
  type SealedValue,
  sealSecret,
  type SecretBinding,
  type SecretValue,
  secretValueProblem,
} from "@software-factory/vault/seal";

const MAXIMUM_RESPONSE_BYTES = 1_000_000;
const MAXIMUM_ANSWER_CHARACTERS = 20_000;

export interface BrokerCall {
  binding: SecretBinding;
  sealed: SealedValue;
  /** `integration.action`. */
  action: string;
  args: Record<string, string>;
}

export interface BrokerRelease {
  binding: SecretBinding;
  sealed: SealedValue;
  /** Where the browser is, and the key it made for this delivery. */
  origin: string;
  recipient: string;
}

/** A refusal whose text is safe to show to the agent. */
class Refusal extends Error {}

function credentialHeader(
  { secret: { auth } }: Integration,
  value: SecretValue,
): Record<string, string> {
  if (typeof auth === "object") return { [auth.header]: value.token! };
  return {
    authorization:
      auth === "basic"
        ? `Basic ${Buffer.from(`${value.username}:${value.password}`).toString("base64")}`
        : `Bearer ${value.token}`,
  };
}

async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > MAXIMUM_RESPONSE_BYTES)
      throw new Refusal("a resposta do serviço é grande demais");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export function createBroker(
  keyring: VaultKeyring,
  now: () => Date = () => new Date(),
): (request: Request) => Promise<Response> {
  const call = async ({ binding, sealed, action: name, args }: BrokerCall) => {
    const found = findAction(name);
    if (!found) throw new Refusal(`ação desconhecida: ${name}`);
    const { integration, action } = found;
    if (
      binding.integration !== integration.id ||
      binding.kind !== integration.secret.kind
    )
      throw new Refusal(`este segredo não serve para ${integration.name}`);
    if (binding.environment === "production" && action.effect !== "read")
      throw new Refusal("em produção só há leitura");
    for (const [key, given] of Object.entries(args))
      if (
        !Object.hasOwn(action.parameters, key) ||
        !action.parameters[key]!.pattern.test(given)
      )
        throw new Refusal(`parâmetro inválido: ${key}`);
    const missing = Object.entries(action.parameters).find(
      ([key, { required }]) => required && !args[key],
    );
    if (missing) throw new Refusal(`falta o parâmetro ${missing[0]}`);

    const value = await keyring.open(sealed, binding);
    const problem = environmentProblem(
      integration.id,
      binding.environment,
      value,
    );
    if (problem) throw new Refusal(problem);
    const redact = createSecretRedactor([
      ...hiddenParts(binding.kind, value),
      ...(integration.secret.auth === "basic"
        ? [`${value.username}:${value.password}`]
        : []),
    ]);
    const { method, path, headers, body } = action.request(args);
    const origin = binding.origins[0]!;
    let response: Response;
    let text: string;
    try {
      response = await fetch(new URL(path, origin), {
        method,
        // Following one would send the credential to an address nobody chose.
        redirect: "manual",
        signal: AbortSignal.timeout(action.timeoutMs ?? ACTION_TIMEOUT_MS),
        headers: {
          ...headers,
          accept: "application/json",
          ...credentialHeader(integration, value),
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      text = await readLimited(response);
    } catch (error) {
      if (error instanceof Refusal) throw error;
      throw new Refusal(`${integration.name} não respondeu`);
    }
    if (response.ok && action.result) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Refusal(`${integration.name} respondeu em outro formato`);
      }
      text = JSON.stringify(action.result(parsed, origin));
    }
    return {
      ok: response.ok,
      status: response.status,
      // Before cutting, or half of a value could remain.
      text: redact(text).slice(0, MAXIMUM_ANSWER_CHARACTERS),
    };
  };

  const release = async (input: BrokerRelease) => {
    const { binding, sealed, origin, recipient } = input;
    if (binding.integration !== null)
      throw new Refusal("este segredo não pode ir para o navegador");
    if (binding.environment === "production")
      throw new Refusal("em produção só há leitura");
    if (!binding.origins.includes(origin))
      throw new Refusal(`este segredo não pode ser usado em ${origin}`);
    const value = await keyring.open(sealed, binding);
    return sealSecret(
      recipient,
      binding,
      binding.kind === "totp" ? { code: totpCode(value.seed!, now()) } : value,
    );
  };

  /** Confirms a value and seals it with the current key. */
  const reseal = async (input: Pick<BrokerCall, "binding" | "sealed">) => {
    const value = await keyring.open(input.sealed, input.binding);
    const { kind, integration, environment } = input.binding;
    const problem =
      secretValueProblem(kind, value) ??
      environmentProblem(integration, environment, value);
    if (problem) throw new Refusal(problem);
    return sealSecret(keyring.publicKey, input.binding, value);
  };

  const routes: Record<string, (input: never) => Promise<unknown>> = {
    "/call": call,
    "/release": release,
    "/reseal": reseal,
  };
  return async (request) => {
    const { pathname } = new URL(request.url);
    if (request.method === "GET" && pathname === "/key")
      return Response.json({
        keyId: keyring.keyId,
        publicKey: keyring.publicKey,
      });
    const route = request.method === "POST" ? routes[pathname] : undefined;
    if (!route) return Response.json({ error: "not found" }, { status: 404 });
    try {
      return Response.json(await route((await request.json()) as never));
    } catch (error) {
      if (error instanceof Refusal)
        return Response.json({ error: error.message }, { status: 422 });
      // The cause may quote what was being read.
      console.error(`[vault] ${pathname} failed`);
      return Response.json(
        { error: "o cofre não conseguiu abrir este segredo" },
        { status: 500 },
      );
    }
  };
}
