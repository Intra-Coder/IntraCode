# Chamar a API HTTP local do Orchestrator

Ao final desta página, você cria um [Run](../learn/overview.md#run) por HTTP em loopback e lê o detalhe e o contexto do Run com `curl` e com um exemplo TypeScript que serve as mesmas rotas.

## Antes de começar

- Bun 1.4, PostgreSQL 18 local, Git e `lsof`.
- `bun install` e `createdb software_factory` no diretório do repositório.
- Para executar um Run até o fim, suba também o Runner e o OpenCode 2 do [quick start local](local.md).

O [Orchestrator](../learn/overview.md#orchestrator) escuta em `127.0.0.1:4310` por padrão (`PORT`). Em loopback não há autenticação; para outras máquinas, veja [expor na Tailnet](../guides/expor-na-tailnet.md). Todo `POST` exige `Content-Type: application/json`; as outras regras estão em [Regras das requisições](../reference/orchestrator.md#regras-das-requisições). Criar um Run por `POST /api/runs` passa pela mesma camada de [Operação estruturada](../learn/delivery.md#operacao-estruturada) da CLI.

## 1. Suba o Orchestrator e verifique a saúde

```sh
bun run orchestrator:dev
```

Em outro terminal:

```sh
curl -fsS http://127.0.0.1:4310/health
```

```text
{
  "ok": true,
  "service": "software-factory-orchestrator",
  "release": null,
  "database": "ok"
}
```

Leia o resumo operacional:

```sh
curl -fsS http://127.0.0.1:4310/api/status
```

## 2. Cadastre o projeto pela API

```sh
curl -fsS -X POST http://127.0.0.1:4310/api/projects \
  -H 'Content-Type: application/json' \
  -d '{
    "id": "exemplo",
    "name": "Exemplo",
    "repoPath": "/caminho/para/exemplo",
    "gitRemote": "https://github.com/acme/exemplo",
    "baseBranch": "dev",
    "policy": {
      "autonomy": 2,
      "allowedModels": [
        "opencode-go/deepseek-v4.1-flash-fast#low",
        "opencode-go/deepseek-v4.1-flash#low"
      ]
    }
  }'
```

Troque `repoPath` e `gitRemote` pelos dados do consumidor. A resposta é `201` com o projeto. Se o projeto já existir pelo [quick start local](local.md), pule este passo.

## 3. Crie um Run

```sh
curl -fsS -X POST http://127.0.0.1:4310/api/runs \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "exemplo",
    "task": "explore",
    "ticketRef": "MINHA-TASK",
    "modelTier": "economy",
    "prompt": "Descreva o que deve ser investigado."
  }'
```

A resposta `201` cria o [Trigger](../learn/overview.md#trigger) e o Run. Guarde o campo `id`. O Run entra na fila e é selecionado para um [Runner](../learn/overview.md#runner) compatível.

## 4. Leia o Run e o contexto

```sh
curl -fsS http://127.0.0.1:4310/api/runs/RUN_ID
curl -fsS http://127.0.0.1:4310/api/runs/RUN_ID/context
```

O detalhe traz `run`, `events`, `artifacts`, `acceptance` e o resumo de `context`. Antes de o Orchestrator gerar o snapshot, o endpoint de [Contexto do Run](../learn/context-and-recovery.md#contexto-por-run) retorna HTTP 200 com `available: false` e `reason: "missing"`. Depois de o snapshot estar disponível, a resposta inclui seu checksum. Quando a finalização é concluída, `finalized: true` acompanha o checksum do contexto final.

## 5. Sirva as rotas em TypeScript

[`createOrchestratorFetch`](../reference/orchestrator.md#createOrchestratorFetch) recebe a [`FactoryStore`](../reference/store/store.md#FactoryStore), o ambiente e opções opcionais do tipo [`OrchestratorFetchOptions`](../reference/orchestrator.md#OrchestratorFetchOptions), e devolve um handler `fetch` com as mesmas rotas.

```ts
import { FactoryStore } from "@software-factory/store";
import {
  createOrchestratorFetch,
  type OrchestratorFetchOptions,
} from "@software-factory/orchestrator";

const store = new FactoryStore(
  process.env.FACTORY_DATABASE_URL ?? "postgres:///software_factory?host=/tmp",
);
await store.init();

const options: OrchestratorFetchOptions = {};
const handle = createOrchestratorFetch(store, process.env, options);

const response = await handle(
  new Request("http://127.0.0.1:4310/api/status"),
);
console.log(response.status, await response.json());

await store.close();
```

Salve o exemplo em `apps/orchestrator/http-api-example.ts`, no workspace que declara a dependência do pacote de persistência. Rode `bun run apps/orchestrator/http-api-example.ts` a partir da raiz. O exemplo não configura [Modelo de decisão](../learn/overview.md#modelo-de-decisao). O handler aplica as mesmas regras de acesso do serviço.

## Rotas usadas

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/health` | Confirma o serviço e o banco. |
| `GET` | `/api/status` | Retorna o resumo operacional. |
| `POST` | `/api/projects` | Cadastra ou atualiza o projeto consumidor. |
| `POST` | `/api/runs` | Cria Trigger e Run. |
| `GET` | `/api/runs/:id` | Retorna o detalhe do Run. |
| `GET` | `/api/runs/:id/context` | Retorna o Contexto do Run. |

As rotas são servidas por [`createOrchestratorFetch`](../reference/orchestrator.md#createOrchestratorFetch). Todas as rotas estão em [API HTTP do Orchestrator](../reference/orchestrator.md#rotas-http).

## Resultado completo

```sh
curl -fsS -X POST http://127.0.0.1:4310/api/runs \
  -H 'Content-Type: application/json' \
  -d '{
    "projectId": "exemplo",
    "task": "explore",
    "ticketRef": "MINHA-TASK",
    "modelTier": "economy",
    "prompt": "Descreva o que deve ser investigado."
  }'
curl -fsS http://127.0.0.1:4310/api/runs/RUN_ID
curl -fsS http://127.0.0.1:4310/api/runs/RUN_ID/context
```

Resultado esperado: `POST /api/runs` responde `201` com `id`; `GET /api/runs/:id` mostra o Run; `GET /api/runs/:id/context` mostra `available: false` se o Run ainda não tiver snapshot. Com Runner ativo, consulte de novo: depois da finalização bem-sucedida, a resposta traz `available: true`, `finalized: true` e `checksum`.
