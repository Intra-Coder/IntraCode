<a id="subir-localmente"></a>

# Executar um Run local com Orchestrator, Runner e CLI

Ao final desta página, o Orchestrator responde em `http://127.0.0.1:4310`, o Runner aparece no `status` da CLI e um Run `explore` termina com `succeeded` e a [Limpeza](../learn/context-and-recovery.md#limpeza) remove a worktree.

Este caminho roda do checkout, para desenvolver. Para uso contínuo, siga [Instalar, atualizar e voltar uma versão](../guides/instalar-e-atualizar.md).

## Antes de começar

Pré-requisitos:

- Bun 1.4, Git, `lsof`, PostgreSQL 18 local e OpenCode 2 autenticado.
- Um repositório consumidor com a branch base `dev` publicada em `origin`. Confirme com `git rev-parse refs/remotes/origin/dev` no consumidor.
- As portas `4310` e `4311` livres.

O [Orchestrator](../learn/overview.md#orchestrator) persiste [Runs](../learn/overview.md#run) no PostgreSQL. O [Runner](../learn/overview.md#runner) executa cada [Task](../learn/overview.md#task) no [Harness](../learn/overview.md#harness) OpenCode. A API em loopback e a [Superfície MCP](../learn/delivery.md#superficie-mcp) não autenticam usuários locais. As duas recusam endereços fora do loopback. Use um host e um projeto confiáveis ([ADR 0062](../adr/0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md)).

## 1. Instale dependências e crie o banco

```sh
bun install
createdb software_factory
```

O padrão usa o socket Unix em `/tmp` (`FACTORY_DATABASE_URL=postgres:///software_factory?host=/tmp`). Para outro host, copie `.env.example` para `.env` e ajuste `FACTORY_DATABASE_URL`.

## 2. Suba o Orchestrator

Em um terminal:

```sh
bun run orchestrator:dev
```

Em outro terminal, confirme a saúde e abra o painel:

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

Compile o painel com `bun run web:build` e abra `http://127.0.0.1:4310/`.

## 3. Suba o Runner

Em outro terminal:

```sh
bun run runner:dev
```

O Runner usa `FACTORY_WORKSPACE_ROOT` (padrão `~/.software-factory/runtime`), `FACTORY_RUNNER_ID` (padrão `<hostname>-local`) e a trava local na porta `4311`. Confirme que ele aparece com heartbeat recente:

```sh
bun run sf -- status
```

## 4. Cadastre o projeto consumidor

Troque `--repo-path` e `--remote` pelos dados do repositório consumidor.

```sh
bun run sf -- project add \
  --id exemplo \
  --name Exemplo \
  --repo-path /caminho/para/exemplo \
  --remote https://github.com/acme/exemplo \
  --base-branch dev \
  --autonomy 2 \
  --allowed-models 'opencode-go/deepseek-v4.1-flash-fast#low,opencode-go/deepseek-v4.1-flash#low'
```

## 5. Enfileire e acompanhe um Run

```sh
bun run sf -- run create \
  --project exemplo \
  --task explore \
  --ticket MINHA-TASK \
  --model-tier economy \
  --prompt "Descreva o que deve ser investigado."
```

O comando imprime o identificador do Run. Use esse valor no lugar de `RUN_ID`:

```sh
bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID
```

Confirme o estado `succeeded` e `run.result.cleanup.worktreeRemoved: true` em:

```sh
bun run sf -- run show RUN_ID --json
```

O [Contexto do Run](../learn/context-and-recovery.md#contexto-por-run) finalizado fica disponível em:

```sh
bun run sf -- run context RUN_ID
```

## Resultado completo

Com o Orchestrator e o Runner ativos, o fluxo completo é:

```sh
curl -fsS http://127.0.0.1:4310/health
bun run sf -- status
bun run sf -- project add \
  --id exemplo \
  --name Exemplo \
  --repo-path /caminho/para/exemplo \
  --remote https://github.com/acme/exemplo \
  --base-branch dev \
  --autonomy 2 \
  --allowed-models 'opencode-go/deepseek-v4.1-flash-fast#low,opencode-go/deepseek-v4.1-flash#low'
bun run sf -- run create \
  --project exemplo \
  --task explore \
  --ticket MINHA-TASK \
  --model-tier economy \
  --prompt "Descreva o que deve ser investigado."
bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID --json
```

Resultado esperado: o health responde `"database": "ok"`, `status` mostra o Runner, `run wait` encerra com `succeeded` e `run show --json` mostra `"worktreeRemoved": true` em `run.result.cleanup`.
