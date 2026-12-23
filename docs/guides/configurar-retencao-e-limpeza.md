# Configurar retenção, Limpeza e Recuperação

Você define a Política de retenção do projeto, os TTLs, o Orçamento de cache e a varredura de Limpeza do Runner. Ao final, confere as provas de limpeza no Run, as pendências preservadas e a verificação de Recuperação do Runner.

## Antes de começar

- O Orchestrator e o Runner estão no ar, e o projeto consumidor está cadastrado. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md) e o [quick start local](../quick-starts/local.md).
- Você entende [Retenção](../learn/retention.md#retencao) e [Política de retenção](../learn/retention.md#politica-de-retencao).
- Você entende [Limpeza](../learn/context-and-recovery.md#limpeza), [Expiração](../learn/context-and-recovery.md#expiracao) e [Orçamento de cache](../learn/context-and-recovery.md#orcamento-de-cache).
- Você entende [Recuperação](../learn/context-and-recovery.md#recuperacao), [Prova de restauração de código](../learn/context-and-recovery.md#prova-de-restauracao-de-codigo), [Prova](../learn/context-and-recovery.md#prova) e [Estágio de capacidade](../learn/capacity.md#estagio-de-capacidade).
- A Limpeza só remove recursos com propriedade da IntraCode comprovada, zero consumidores e Entrega persistida. Expiração e excesso de cache apenas tornam o recurso elegível.

## Passos

### 1. Configure TTLs, orçamento de cache e varredura no Runner

O Runner lê as variáveis de limpeza ao iniciar. Ajuste os valores em `.env` ou no ambiente do processo e reinicie `bun run runner:dev`. Veja os padrões em [Ambiente e configuração](../reference/environment.md).

```sh
export FACTORY_TTL_WORKTREE_SECONDS=86400
export FACTORY_TTL_TEMP_DIR_SECONDS=86400
export FACTORY_TTL_CACHE_SECONDS=604800
export FACTORY_TTL_DATABASE_SECONDS=86400
export FACTORY_TTL_PROCESS_SECONDS=3600
export FACTORY_TTL_BROWSER_SECONDS=86400
export FACTORY_TTL_LOCAL_SERVICE_SECONDS=86400

export FACTORY_CACHE_BUDGET_MB=1024
export FACTORY_CACHE_BUDGETS_MB='{"exemplo":512}'
export FACTORY_CLEANUP_INTERVAL_MS=60000
export FACTORY_CLEANUP_DISK_PRESSURE_MB=8192
```

- `FACTORY_TTL_*_SECONDS` define o TTL por tipo de recurso. Valor ausente ou inválido usa o padrão.
- `FACTORY_CACHE_BUDGET_MB` define o orçamento de cache por Runner; `FACTORY_CACHE_BUDGETS_MB` sobrescreve por projeto.
- `FACTORY_CLEANUP_INTERVAL_MS` define o intervalo da varredura periódica.
- `FACTORY_CLEANUP_DISK_PRESSURE_MB` define o limiar de disco livre para a varredura sob pressão.

Em outro terminal, reinicie o Runner:

```sh
bun run runner:dev
```

### 2. Monitore pendências e Orçamento de cache

```sh
bun run sf -- status
bun run sf -- runners --json
bun run sf -- reconciliation
```

`status` e `runners` mostram, por Runner, o Estágio de capacidade, o resumo de `Pendências` por tipo e o Orçamento de cache com uso e excesso. O formato do resumo segue [`CacheBudgetEvaluation`](../reference/core/types.md#CacheBudgetEvaluation). `reconciliation` mostra manifestos reportados, Runs ativos ou órfãos e pendências por fase.

Cache excedente e recurso expirado aparecem como pendência até poderem ser limpos com as mesmas provas. Recurso desconhecido, consumidor ativo, inspeção inconclusiva ou alteração local adiam ou preservam o recurso.

### 3. Confira as provas de limpeza de um Run

A Limpeza ao fim do Run grava o desfecho em `result.cleanup` e nos eventos `cleanup.*`. Não existe comando de CLI para forçar a remoção; o Runner executa a limpeza ao fim do Run, na varredura periódica e sob pressão de disco.

```sh
bun run sf -- run show RUN_ID
bun run sf -- run show RUN_ID --json
bun run sf -- run context RUN_ID --json
```

Confira em `result.cleanup` o `outcome`, `worktreeRemoved`, `freedBytes`, `removed`, `preserved` e `deferred`. Trabalho não persistido vai para a cópia de recuperação fora do checkout principal e aparece como pendência própria; ele não é descartado até uma restauração comprovada. Veja [Recuperação](../learn/context-and-recovery.md#recuperacao) e [Prova de restauração de código](../learn/context-and-recovery.md#prova-de-restauracao-de-codigo).

### 4. Verifique a Recuperação do Runner

Um Runner em `recovery` só volta a `normal` com verificação explícita, aceita quando o estágio anterior é `recovery` e as métricas e dependências atuais produziriam `normal`. Um Runner com heartbeat vencido e estágio travado em `emergency` ou `recovery` aceita reset explícito.

```sh
bun run sf -- runners
bun run sf -- runner verify-recovery RUNNER_ID \
  --verified-by operador \
  --note "dependências e métricas verificadas" \
  --json

bun run sf -- runner reset-stage RUNNER_ID \
  --reset-by operador \
  --note "heartbeat vencido com estágio obsoleto" \
  --json
```

`verify-recovery` e `reset-stage` respondem `409` quando a condição não se aplica. O reset de estágio não torna o Runner elegível: ele precisa de heartbeat fresco e reconciliação concluída. Consulte [`runner verify-recovery`](../reference/cli.md#runner-verify-recovery), [`runner reset-stage`](../reference/cli.md#runner-reset-stage) e [`reconciliation`](../reference/cli.md#reconciliation).

### 5. Defina a Política de retenção do projeto

Os prazos entram no cadastro do projeto, em segundos. Repetir o cadastro substitui a política inteira. Envie junto os demais flags que o projeto já usa.

```sh
bun run sf -- project add --id exemplo --name Exemplo \
  --repo-path /caminho/para/exemplo \
  --remote https://github.com/acme/exemplo \
  --allowed-models opencode-go/deepseek-v4.1-flash#low \
  --artifact-ttl-seconds 2592000 \
  --recovery-copy-ttl-seconds 1209600 \
  --run-result-ttl-seconds 2592000 \
  --recovery-area-ttl-seconds 604800
```

### 6. Confira e execute a limpeza por retenção

Liste os itens antes de executar. A remoção não pode ser desfeita.

```sh
bun run sf -- retention --project exemplo
bun run sf -- retention cleanup --project exemplo
```

A saída separa itens limpos, adiados e protegidos, com motivo e bytes liberados. Consulte [`retention`](../reference/cli.md#retention) e [`retention cleanup`](../reference/cli.md#retention-cleanup). No Runner, [`FACTORY_RETENTION_INTERVAL_MS`](../reference/environment.md#FACTORY_RETENTION_INTERVAL_MS) define o intervalo da varredura local.

## Resultado completo

```sh
# Exporte no terminal do Runner e reinicie o processo.
export FACTORY_TTL_WORKTREE_SECONDS=86400
export FACTORY_TTL_TEMP_DIR_SECONDS=86400
export FACTORY_TTL_CACHE_SECONDS=604800
export FACTORY_TTL_DATABASE_SECONDS=86400
export FACTORY_TTL_PROCESS_SECONDS=3600
export FACTORY_TTL_BROWSER_SECONDS=86400
export FACTORY_TTL_LOCAL_SERVICE_SECONDS=86400
export FACTORY_CACHE_BUDGET_MB=1024
export FACTORY_CACHE_BUDGETS_MB='{"exemplo":512}'
export FACTORY_CLEANUP_INTERVAL_MS=60000
export FACTORY_CLEANUP_DISK_PRESSURE_MB=8192
# Em seguida, reinicie o Runner: bun run runner:dev

bun run sf -- status
bun run sf -- runners --json
bun run sf -- reconciliation

bun run sf -- run show RUN_ID --json
bun run sf -- run context RUN_ID --json

# Quando o Runner estiver em recovery com métricas e dependências normais:
bun run sf -- runner verify-recovery RUNNER_ID \
  --verified-by operador \
  --note "dependências e métricas verificadas" \
  --json

bun run sf -- runners

bun run sf -- retention --project exemplo
bun run sf -- retention cleanup --project exemplo
```

<details>
<summary>Ver o que conferir na saída de status</summary>

```text
Runner Máquina local [dev-local] · perfil local-dev (personal) · saúde healthy · estágio normal · concorrência efetiva 2 · ...
  Pendências: 2 (2 próprios, 0 desconhecidos) · 1536 MiB · mais antigo 120s
    cache: 1 (1 próprios, 0 desconhecidos) · 512 MiB · mais antigo 120s
    worktree: 1 (1 próprios, 0 desconhecidos) · 1024 MiB · mais antigo 60s
  Cache: 768 MiB de 512 MiB de orçamento · excedente 256 MiB (1)
  Reservas de capacidade: 0 em aberto (pendentes/ativas)
```

O texto exato varia com o estado do host. O que importa é o estágio, as pendências por tipo, o orçamento de cache e a ausência de erros de reconciliação.

</details>
