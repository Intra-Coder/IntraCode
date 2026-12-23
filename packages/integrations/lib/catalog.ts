import { asaas } from "./asaas";
import { cloudflare } from "./cloudflare";
import { homemade } from "./homemade";
import { hostinger } from "./hostinger";
import { instabox } from "./instabox";
import { mailpit } from "./mailpit";
import { sentry } from "./sentry";
import { stripe } from "./stripe";
import { webhookTester } from "./webhook-tester";

/** How long the Broker waits for a service. */
export const ACTION_TIMEOUT_MS = 10_000;

export type ActionEffect = "read" | "write" | "destructive";

/** What to send. The destination and the credential are not part of it. */
export interface ActionRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Starts with `/`; joined to the origin that the secret is bound to. */
  path: string;
  /** What the service asks for besides the credential. */
  headers?: Record<string, string>;
  body?: unknown;
}

export interface IntegrationAction {
  label: string;
  effect: ActionEffect;
  /** Whether it can create a new cost. */
  costs?: boolean;
  /** Whether it can make something reachable from the internet. */
  exposes?: boolean;
  /** How long the service may take, when {@link ACTION_TIMEOUT_MS} is short. */
  timeoutMs?: number;
  parameters: Record<
    string,
    {
      description: string;
      required?: boolean;
      pattern: RegExp;
      example: string;
    }
  >;
  request(args: Record<string, string>): ActionRequest;
  /** Keeps what the agent needs; services also answer with secrets. */
  result?(body: unknown, origin: string): unknown;
}

/** A service, what it needs and what it can do. */
export interface Integration {
  id: string;
  name: string;
  purpose: string;
  /** The kind of secret it takes, and how the service receives it. */
  secret: {
    kind: "credential" | "api-key";
    auth: "basic" | "bearer" | { header: string };
    /** What a key that moves no real money or data looks like. */
    testValue?: RegExp;
  };
  /** Where the service answers, by environment. Without it, anywhere. */
  origins?: Readonly<Record<string, string>>;
  actions: Record<string, IntegrationAction>;
}

/** The one catalog of what a Run may reach with a secret. */
export const INTEGRATIONS: readonly Integration[] = [
  mailpit,
  webhookTester,
  asaas,
  stripe,
  sentry,
  cloudflare,
  hostinger,
  instabox,
  homemade,
];

/** Lets the Run's browser type, attach or carry a secret. */
export const BROWSER_ACTION = "browser";
/** Lets the project's own processes in a Run receive a secret. */
export const PROCESS_ACTION = "process";

/** An action is always named `integration.action`. */
export function findAction(
  name: string,
): { integration: Integration; action: IntegrationAction } | null {
  const [id, key, extra] = name.split(".");
  const integration = INTEGRATIONS.find((entry) => entry.id === id);
  if (!integration || !key || extra !== undefined) return null;
  if (!Object.hasOwn(integration.actions, key)) return null;
  return { integration, action: integration.actions[key]! };
}

/**
 * Whether a person has to allow the action for one Run, because a grant for a
 * whole Task would allow a cost, an exposure or a loss that nobody looked at.
 */
export const needsNamedRun = (
  action: Pick<IntegrationAction, "effect" | "costs" | "exposes">,
  environment: string,
): boolean =>
  action.costs === true ||
  action.exposes === true ||
  (action.effect === "destructive" && environment !== "test");

/** Why this value cannot be used in this environment, or null. */
export function environmentProblem(
  integrationId: string | null,
  environment: string,
  value: Readonly<Record<string, string>>,
): string | null {
  const integration = INTEGRATIONS.find(({ id }) => id === integrationId);
  if (environment === "production" || !integration?.secret.testValue)
    return null;
  return integration.secret.testValue.test(value.token ?? "")
    ? null
    : `esta chave não é de teste do ${integration.name}; fora de produção só entram chaves de teste`;
}
