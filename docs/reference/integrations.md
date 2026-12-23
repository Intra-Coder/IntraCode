# Catálogo de integrações

Exports públicos de `@software-factory/integrations`, a lista fechada de serviços e ações que um Run pode alcançar com um segredo.

## <a id="INTEGRATIONS"></a>INTEGRATIONS

```ts signature
export declare const INTEGRATIONS: readonly Integration[];
```

Catálogo de serviços: Mailpit, Webhook Tester, Asaas, Stripe, Sentry, Cloudflare, Hostinger, instabox e homemade.dev.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="Integration"></a>Integration

```ts signature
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
```

Um serviço: para que serve, qual tipo de segredo recebe e como, onde atende em cada ambiente e a lista fechada de ações.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="IntegrationAction"></a>IntegrationAction

```ts signature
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
```

Uma ação do serviço, com efeito, custo, exposição e parâmetros validados por `pattern`. `request` monta a chamada e `result` reduz a resposta ao que o agente precisa.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="ActionEffect"></a>ActionEffect

```ts signature
export type ActionEffect = "read" | "write" | "destructive";
```

Efeito de uma ação no serviço.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="ActionRequest"></a>ActionRequest

```ts signature
export interface ActionRequest {
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  /** Starts with `/`; joined to the origin that the secret is bound to. */
  path: string;
  /** What the service asks for besides the credential. */
  headers?: Record<string, string>;
  body?: unknown;
}
```

O que enviar ao serviço. O destino e a credencial não fazem parte: o Broker os acrescenta.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="ACTION_TIMEOUT_MS"></a>ACTION_TIMEOUT_MS

```ts signature
export declare const ACTION_TIMEOUT_MS: 10000;
```

Tempo padrão, em milissegundos, que o Broker espera por um serviço. Uma ação pode declarar outro em `timeoutMs`.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="findAction"></a>findAction

```ts signature
export declare function findAction(
  name: string,
): { integration: Integration; action: IntegrationAction } | null;
```

Encontra a ação pelo nome `integração.ação`. Retorna `null` quando o nome não está no catálogo.

**Learn:** [Integração](../learn/vault.md#integracao)

## <a id="needsNamedRun"></a>needsNamedRun

```ts signature
export declare const needsNamedRun: (action: Pick<IntegrationAction, "effect" | "costs" | "exposes">, environment: string) => boolean;
```

Indica se a ação só vale com uma Concessão que nomeia o Run: a que gera custo, a que expõe algo na internet e a que destrói dados fora de `test`.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="environmentProblem"></a>environmentProblem

```ts signature
export declare function environmentProblem(
  integrationId: string | null,
  environment: string,
  value: Readonly<Record<string, string>>,
): string | null;
```

Diz por que o valor não serve para o ambiente, ou `null`. Fora de `production`, recusa uma chave que não tem o formato de teste declarado pela integração.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="BROWSER_ACTION"></a>BROWSER_ACTION

```ts signature
export declare const BROWSER_ACTION: "browser";
```

Ação que permite ao navegador do Run usar o segredo.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)

## <a id="PROCESS_ACTION"></a>PROCESS_ACTION

```ts signature
export declare const PROCESS_ACTION: "process";
```

Ação que permite aos processos do projeto receber o segredo.

**Learn:** [Concessão de segredo](../learn/vault.md#concessao-de-segredo)
