# Adaptadores e configuração de Modelo de decisão

Exports públicos de `@software-factory/decisions` para configurar, resolver e criar adaptadores de Modelo de decisão (config, factory, gemini, http, jev e openai). Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="DECISION_MODEL_PROVIDERS"></a>DECISION_MODEL_PROVIDERS

```ts signature
export declare const DECISION_MODEL_PROVIDERS: readonly ["jev", "openai-decisions", "gemini-decisions"];
```

Lista fechada dos provedores configuráveis de Modelo de decisão: `jev`, `openai-decisions` e `gemini-decisions`. Não inclui `fixture`, reservado a adaptadores de teste e avaliação.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_ADAPTER_PROVIDERS"></a>DECISION_MODEL_ADAPTER_PROVIDERS

```ts signature
export declare const DECISION_MODEL_ADAPTER_PROVIDERS: readonly ["jev", "openai-decisions", "gemini-decisions", "fixture"];
```

Lista fechada dos provedores aceitos por adaptadores de Modelo de decisão: `jev`, `openai-decisions`, `gemini-decisions` e `fixture`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="DECISION_MODEL_DEFAULT_TIMEOUT_MS"></a>DECISION_MODEL_DEFAULT_TIMEOUT_MS

```ts signature
export declare const DECISION_MODEL_DEFAULT_TIMEOUT_MS: 30000;
```

Valor padrão de `timeoutMs` em milissegundos para adaptadores HTTP de Modelo de decisão: 30000.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_MAX_TIMEOUT_MS"></a>DECISION_MODEL_MAX_TIMEOUT_MS

```ts signature
export declare const DECISION_MODEL_MAX_TIMEOUT_MS: 600000;
```

Valor máximo de `timeoutMs` em milissegundos aceito por configurações e adaptadores HTTP de Modelo de decisão: 600000.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="parseDecisionModelAdapterConfig"></a>parseDecisionModelAdapterConfig

```ts signature
export declare function parseDecisionModelAdapterConfig(
  raw: unknown,
): DecisionModelAdapterConfigValidation;
```

Valida e normaliza uma configuração bruta de adaptador de Modelo de decisão. Aceita apenas as chaves `provider`, `model`, `apiKey`, `baseUrl` e `timeoutMs`; normaliza aliases de provedor como `openai` e `gemini`; exige `model.id` e `model.version` como identificadores válidos; rejeita URL inválida, URL com credenciais, timeout fora do intervalo de 1 a 600000 e `apiKey` ausente em provedores HTTP; aplica `DECISION_MODEL_DEFAULT_TIMEOUT_MS` quando `timeoutMs` não é informado. Retorna `{ ok: true, config }` ou `{ ok: false, error }`; não lança erros.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="parseDecisionModelCostPerCallUsd"></a>parseDecisionModelCostPerCallUsd

```ts signature
export declare function parseDecisionModelCostPerCallUsd(
  raw: string | undefined,
): { ok: true; value: number | null } | { ok: false; error: string };
```

Interpreta o texto de `FACTORY_DECISION_MODEL_COST_PER_CALL_USD`. Texto ausente ou vazio retorna `{ ok: true, value: null }`; número não negativo em dígitos com ponto decimal opcional retorna `{ ok: true, value }`; outro formato ou valor não finito retorna `{ ok: false, error }`. Não lança erros.

**Learn:** [Modo de observação](../learn/decisions.md#modo-de-observacao), [Avaliação histórica](../learn/decisions.md#avaliacao-historica)

## <a id="resolveDecisionModelAdapterConfig"></a>resolveDecisionModelAdapterConfig

```ts signature
export declare function resolveDecisionModelAdapterConfig(
  env?: Record<string, string | undefined>,
): DecisionModelAdapterConfigResolution;
```

Resolve a configuração de adaptador de Modelo de decisão a partir de variáveis de ambiente. Sem `FACTORY_DECISION_MODEL_PROVIDER` retorna `{ ok: true, config: null }`; lê `FACTORY_DECISION_MODEL_ID`, `FACTORY_DECISION_MODEL_VERSION` e `FACTORY_DECISION_MODEL_TIMEOUT_MS`; para provedores HTTP lê credencial e URL em `FACTORY_DECISION_MODEL_API_KEY` e `FACTORY_DECISION_MODEL_BASE_URL`, ou nas variáveis específicas do provedor; para `fixture` dispensa credencial; valida o resultado com parseDecisionModelAdapterConfig. Retorna `{ ok: true, config }` ou `{ ok: false, error }`; não lança erros.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelAdapterConfig"></a>DecisionModelAdapterConfig

```ts signature
export type DecisionModelAdapterConfig =
  | {
      provider: DecisionModelProvider;
      model: DecisionModelReference;
      apiKey: string;
      baseUrl?: string;
      timeoutMs: number;
    }
  | {
      provider: "fixture";
      model: DecisionModelReference;
      apiKey?: string;
      baseUrl?: string;
      timeoutMs: number;
    };
```

Configuração normalizada de um adaptador de Modelo de decisão. Provedores HTTP exigem `apiKey`; `fixture` aceita credencial opcional. `baseUrl`, quando presente, é uma URL http ou https sem barra final.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelAdapterConfigResolution"></a>DecisionModelAdapterConfigResolution

```ts signature
export type DecisionModelAdapterConfigResolution =
  | { ok: true; config: DecisionModelAdapterConfig | null }
  | { ok: false; error: string };
```

Resultado da resolução de configuração por ambiente: `{ ok: true, config }`, com `config` nulo quando não configurado, ou `{ ok: false, error }`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelAdapterConfigValidation"></a>DecisionModelAdapterConfigValidation

```ts signature
export type DecisionModelAdapterConfigValidation =
  | { ok: true; config: DecisionModelAdapterConfig }
  | { ok: false; error: string };
```

Resultado da validação de uma configuração de adaptador: `{ ok: true, config }` normalizada ou `{ ok: false, error }`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelAdapterProvider"></a>DecisionModelAdapterProvider

```ts signature
export type DecisionModelAdapterProvider =
  (typeof DECISION_MODEL_ADAPTER_PROVIDERS)[number];
```

Tipo união dos provedores aceitos por um adaptador de Modelo de decisão: `jev`, `openai-decisions`, `gemini-decisions` ou `fixture`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelProvider"></a>DecisionModelProvider

```ts signature
export type DecisionModelProvider = (typeof DECISION_MODEL_PROVIDERS)[number];
```

Tipo união dos provedores configuráveis de Modelo de decisão: `jev`, `openai-decisions` ou `gemini-decisions`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="createDecisionModelAdapterFromConfig"></a>createDecisionModelAdapterFromConfig

```ts signature
export declare function createDecisionModelAdapterFromConfig(
  config: DecisionModelAdapterConfig,
  options?: DecisionModelAdapterFactoryOptions,
): DecisionModelAdapter;
```

Cria um adaptador de Modelo de decisão a partir de uma configuração, revalidando-a. Em `fixture`, exige `options.fixture.select` e usa custos do bloco `fixture` com fallback para `options.cost` e `options.costPerCallUsd`; nos provedores HTTP, instancia o adaptador correspondente repassando `fetch`, `knownSecrets`, `cost` e `costPerCallUsd`. Lança `Error` quando a configuração é inválida, quando falta o callback de fixture ou quando as opções do adaptador são inválidas.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="createDecisionModelAdapterFromEnv"></a>createDecisionModelAdapterFromEnv

```ts signature
export declare function createDecisionModelAdapterFromEnv(
  env?: Record<string, string | undefined>,
  options?: DecisionModelAdapterFactoryOptions,
): DecisionModelAdapter | null;
```

Resolve a configuração e cria o adaptador de Modelo de decisão a partir de `env` e `options`. Retorna `null` quando `FACTORY_DECISION_MODEL_PROVIDER` não está definido e lança `Error` quando a configuração ou a criação do adaptador falham.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)

## <a id="resolveDecisionModelAdapter"></a>resolveDecisionModelAdapter

```ts signature
export declare function resolveDecisionModelAdapter(
  env?: Record<string, string | undefined>,
  options?: DecisionModelAdapterFactoryOptions,
): DecisionModelAdapterResolution;
```

Resolve configuração e adaptador de Modelo de decisão a partir de `env` e `options`. Usa `FACTORY_DECISION_MODEL_COST_PER_CALL_USD` quando `options.costPerCallUsd` não é informado e ignora valor de custo inválido no ambiente. Retorna `{ ok: true, config, adapter }`, com ambos nulos quando não há provedor configurado, ou `{ ok: false, error }` para configuração inválida ou falha ao criar o adaptador; não lança erros.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)

## <a id="DecisionModelAdapterFactoryOptions"></a>DecisionModelAdapterFactoryOptions

```ts signature
export interface DecisionModelAdapterFactoryOptions {
  fetch?: typeof fetch;
  knownSecrets?: readonly (string | null | undefined)[];
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
  fixture?: {
    select: (
      request: DecisionModelRequest,
    ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
    cost?: DecisionModelCost | null;
    costPerCallUsd?: number;
  };
}
```

Opções para criar adaptadores de Modelo de decisão: `fetch` customizado, `knownSecrets` adicionais para redação, custo e custo por chamada em USD e bloco `fixture` com callback `select` e custos próprios.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Modo de observação](../learn/decisions.md#modo-de-observacao)

## <a id="DecisionModelAdapterResolution"></a>DecisionModelAdapterResolution

```ts signature
export type DecisionModelAdapterResolution =
  | {
      ok: true;
      config: DecisionModelAdapterConfig | null;
      adapter: DecisionModelAdapter | null;
    }
  | { ok: false; error: string };
```

Resultado de resolver um adaptador pelo ambiente: configuração e adaptador criados (ou ambos nulos sem provedor) ou erro.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao)

## <a id="createGeminiDecisionsAdapter"></a>createGeminiDecisionsAdapter

```ts signature
export declare function createGeminiDecisionsAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter;
```

Cria um adaptador de Modelo de decisão para a API Gemini. Usa `https://generativelanguage.googleapis.com/v1beta` como base padrão, envia `x-goog-api-key`, pede saída JSON via `generateContent` e exige que a saída traga identidade de definição, versão, hash e modelo. Lança `Error` ao validar opções inválidas (modelo, credencial, URL, timeout ou custo); em `recommend`, lança `DecisionModelAdapterError` com motivo `timeout`, `unavailable`, `api-error` ou `invalid-response`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)

## <a id="DecisionModelHttpAdapterOptions"></a>DecisionModelHttpAdapterOptions

```ts signature
export interface DecisionModelHttpAdapterOptions {
  model: DecisionModelReference;
  apiKey: string;
  baseUrl?: string;
  timeoutMs?: number;
  fetch?: typeof fetch;
  knownSecrets?: readonly (string | null | undefined)[];
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
}
```

Opções compartilhadas pelos adaptadores HTTP de Modelo de decisão: referência `model`, `apiKey`, `baseUrl` opcional, `timeoutMs` opcional (padrão 30000, máximo 600000), `fetch` customizado, `knownSecrets`, custo e custo por chamada em USD.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)

## <a id="createJevDecisionModelAdapter"></a>createJevDecisionModelAdapter

```ts signature
export declare function createJevDecisionModelAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter;
```

Cria um adaptador de Modelo de decisão para a API Jev. Usa `https://api.jev.dev` como base padrão, faz `POST /v1/decisions` com `Authorization: Bearer`, envia modelo, definição e entrada sanitizada e aceita o payload da decisão em `decision` ou no corpo. Lança `Error` ao validar opções inválidas; em `recommend`, lança `DecisionModelAdapterError` com motivo `timeout`, `unavailable`, `api-error` ou `invalid-response`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)

## <a id="createOpenAIDecisionsAdapter"></a>createOpenAIDecisionsAdapter

```ts signature
export declare function createOpenAIDecisionsAdapter(
  options: DecisionModelHttpAdapterOptions,
): DecisionModelAdapter;
```

Cria um adaptador de Modelo de decisão para a API OpenAI. Usa `https://api.openai.com/v1` como base padrão, faz `POST /responses` com `Authorization: Bearer`, instrução de sistema em português, formato JSON e metadados de definição e modelo; extrai o texto de `output_text` ou de `output[].content[].text`. Lança `Error` ao validar opções inválidas; em `recommend`, lança `DecisionModelAdapterError` com motivo `timeout`, `unavailable`, `api-error` ou `invalid-response`.

**Learn:** [Modelo de decisão](../learn/overview.md#modelo-de-decisao), [Fallback](../learn/decisions.md#fallback)
