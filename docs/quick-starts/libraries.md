# Usar os pacotes como biblioteca TypeScript

Ao final desta página, você executa três arquivos TypeScript independentes que usam `@software-factory/core`, `@software-factory/decisions` e `@software-factory/github` sem rede e sem banco.

## Antes de começar

- Bun 1.4.
- Rode `bun install` na raiz. Salve os exemplos em `apps/orchestrator/`, cujo workspace declara os pacotes usados abaixo. Rode os comandos a partir da raiz.
- Nenhum exemplo precisa de PostgreSQL, do [Harness](../learn/overview.md#harness) OpenCode ou do [Orchestrator](../learn/overview.md#orchestrator) em execução.

## 1. Caracterize um ticket e resolva a autonomia

O [`classifyTicket`](../reference/core/decisions.md#classifyTicket) usa o [Classificador](../learn/overview.md#classificador). O [`resolveAutonomyLevel`](../reference/core/policy-delivery.md#resolveAutonomyLevel) aplica o teto de [Autonomia](../learn/delivery.md#autonomia) para branch e natureza da alteração.

Crie `apps/orchestrator/core-example.ts`:

```ts
import { classifyTicket, resolveAutonomyLevel } from "@software-factory/core";

const classification = classifyTicket({
  title: "Investigar falha de migração",
  body: "Erro no banco de dados durante a migração.",
  labels: ["bug"],
});

const autonomy = resolveAutonomyLevel(
  { autonomy: 2, autonomyByChangeNature: { write: 1 } },
  { branch: "dev", changeNature: "write" },
);

console.log(
  JSON.stringify({
    tier: classification.recommendedModelTier,
    effort: classification.recommendedEffort,
    autonomy: autonomy.level,
  }),
);
```

Rode:

```sh
bun run apps/orchestrator/core-example.ts
```

Resultado:

```text
{"tier":"premium","effort":"high","autonomy":1}
```

## 2. Resolva um adapter de Modelo de decisão

O [`resolveDecisionModelAdapter`](../reference/decisions.md#resolveDecisionModelAdapter) lê o ambiente e devolve um adapter de [Modelo de decisão](../learn/overview.md#modelo-de-decisao) quando a configuração é válida. Aqui o provedor é `fixture`, sem rede.

Crie `apps/orchestrator/decisions-example.ts`:

```ts
import { resolveDecisionModelAdapter } from "@software-factory/decisions";

const resolution = resolveDecisionModelAdapter(
  {
    FACTORY_DECISION_MODEL_PROVIDER: "fixture",
    FACTORY_DECISION_MODEL_ID: "fixture-decision-model",
    FACTORY_DECISION_MODEL_VERSION: "1.0.0",
  },
  {
    fixture: {
      select: () => ({
        recommendedAlternative: "standard",
        confidence: 0.8,
        justification: "Fixture local sem rede.",
      }),
    },
  },
);

if (!resolution.ok || !resolution.adapter) {
  throw new Error(resolution.ok ? "adapter ausente" : resolution.error);
}

console.log(
  JSON.stringify({
    modelId: resolution.adapter.model.id,
    modelVersion: resolution.adapter.model.version,
  }),
);
```

Rode:

```sh
bun run apps/orchestrator/decisions-example.ts
```

Resultado:

```text
{"modelId":"fixture-decision-model","modelVersion":"1.0.0"}
```

## 3. Valide a configuração e a identidade de um Trigger do GitHub

As funções [`parseGitHubProjectConfig`](../reference/github.md#parseGitHubProjectConfig) e [`computeTriggerIdentity`](../reference/github.md#computeTriggerIdentity) validam a configuração de [Triggers GitHub](../learn/queues-and-maintenance.md#triggers-github) e calculam a identidade do [Trigger](../learn/overview.md#trigger) a partir do Issue.

Crie `apps/orchestrator/github-example.ts`:

```ts
import {
  computeTriggerIdentity,
  parseGitHubProjectConfig,
} from "@software-factory/github";

const config = parseGitHubProjectConfig({
  repository: "acme/exemplo",
  allowedLabels: ["sf:explore"],
  taskMapping: { "sf:explore": "explore" },
});

if (!config) {
  throw new Error("configuração GitHub inválida");
}

const { identity } = computeTriggerIdentity({
  repository: config.repository,
  issue: {
    id: "I_1",
    number: 42,
    title: "Investigar falha de migração",
    body: "Erro no banco de dados durante a migração.",
    state: "open",
    author: "octocat",
    labels: ["sf:explore"],
    createdAt: "2026-01-01T12:00:00Z",
  },
  eventType: "label",
  labelOrCommand: "sf:explore",
});

console.log(
  JSON.stringify({
    identity,
    task: config.taskMapping["sf:explore"],
  }),
);
```

Rode:

```sh
bun run apps/orchestrator/github-example.ts
```

Resultado:

```text
{"identity":"acme/exemplo#42:label:c50ace819952fbf32ebdd65a9b221a5dff05b26f4ad7bdea522120e25b613075","task":"explore"}
```

## Resultado completo

```sh
bun run apps/orchestrator/core-example.ts
bun run apps/orchestrator/decisions-example.ts
bun run apps/orchestrator/github-example.ts
```

Resultado esperado:

```text
{"tier":"premium","effort":"high","autonomy":1}
{"modelId":"fixture-decision-model","modelVersion":"1.0.0"}
{"identity":"acme/exemplo#42:label:c50ace819952fbf32ebdd65a9b221a5dff05b26f4ad7bdea522120e25b613075","task":"explore"}
```
