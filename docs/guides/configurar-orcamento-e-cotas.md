# Configurar Orçamento e Cotas

Você define Orçamentos por Run, projeto e Missão e Cotas compartilhadas por provedor, conta, modelo e janela. Ao final, consulta o Registro de uso por tentativa, a Agregação de uso e o Custo por Entrega aceita.

## Antes de começar

- O projeto consumidor está cadastrado e há Runs de referência para consultar. Veja [Configurar o projeto consumidor](configurar-projeto-consumidor.md), [Run](../learn/overview.md#run) e [Missão](../learn/cost-and-metrics.md#missao).
- Você entende [Orçamento](../learn/cost-and-metrics.md#orcamento), [Cota](../learn/cost-and-metrics.md#cota), [Registro de uso por tentativa](../learn/cost-and-metrics.md#registro-de-uso-por-tentativa), [Agregação de uso](../learn/cost-and-metrics.md#agregacao-de-uso) e [Custo por Entrega aceita](../learn/cost-and-metrics.md#custo-por-entrega-aceita).
- A CLI fala com o Orchestrator em `http://127.0.0.1:4310` por padrão. Ajuste `FACTORY_ORCHESTRATOR_URL` se necessário.

## Passos

### 1. Crie uma Missão para agrupar os Runs

A Missão liga Runs do mesmo projeto sob um escopo comum. Ela é opcional, mas permite consultar uso e custo agrupados.

```sh
bun run sf -- mission create \
  --id entrega-dezembro \
  --name "Entrega de dezembro" \
  --project exemplo \
  --scope '{"goal":"reduzir custo por entrega aceita"}' \
  --json
```

Consulte [`mission create`](../reference/cli.md#mission-create). O identificador `entrega-dezembro` é usado nos passos seguintes.

### 2. Defina os Orçamentos

O Orçamento é compartilhado no Orchestrator e verificado antes de cada tentativa. Os escopos são `run`, `project`, `mission` e `maintenance`; veja [`BudgetScope`](../reference/core/budgets-quotas.md#BudgetScope). Os valores são em USD.

```sh
bun run sf -- budget set --scope project --id exemplo --limit-usd 50 --json
bun run sf -- budget set --scope mission --id entrega-dezembro --limit-usd 20 --json

bun run sf -- budget set --scope run --id RUN_ID --limit-usd 5 --json

bun run sf -- budget show project exemplo
bun run sf -- budget show mission entrega-dezembro
bun run sf -- budgets --project exemplo
```

Substitua `RUN_ID` por um Run existente do projeto. Configure os Orçamentos de projeto e Missão antes de criar o Run; o Orçamento do Run exige um Run existente e pode ser definido logo após `run create`, enquanto o Run está na fila. A verificação e a reserva acontecem antes de cada tentativa, então não há garantia de que o limite do Run seja aplicado antes do primeiro claim do Runner; `run create` não tem flag de Orçamento. `budget show` lista as reservas de consumo conciliadas com o custo real; `budgets` lista os Orçamentos configurados. O escopo `maintenance` tem fluxo próprio em [Operar Retro e Ratchet](operar-retro-e-ratchet.md).

### 3. Defina Cotas compartilhadas

A Cota compartilha unidades de tentativa entre Runners e máquinas. As janelas são `hour`, `day`, `week` e `month`, em UTC; veja [`QuotaWindow`](../reference/core/budgets-quotas.md#QuotaWindow). Conta e modelo ausentes viram o curinga `*`.

```sh
bun run sf -- quota set \
  --provider opencode-go \
  --account local \
  --model deepseek-v4.1-flash \
  --window day \
  --limit-units 100 \
  --json

bun run sf -- quota set \
  --provider opencode-go \
  --window hour \
  --limit-units 20 \
  --json

bun run sf -- quota show opencode-go local deepseek-v4.1-flash day
bun run sf -- quotas --provider opencode-go
```

`quota show` recebe `PROVIDER ACCOUNT MODEL WINDOW`; use `'*'` entre aspas quando consultar um curinga. Uma tentativa consome uma unidade de cada Cota aplicável. Sem alternativa autorizada, o Run fica `blocked` com `quota-exhausted` sem iniciar novo processo.

### 4. Execute um Run e consulte o consumo

Vincule um Run à Missão e acompanhe o consumo.

```sh
bun run sf -- run create \
  --project exemplo \
  --mission entrega-dezembro \
  --task implement \
  --ticket FIN-1 \
  --model-tier standard \
  --prompt "Implemente o ajuste descrito no ticket."

bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID
bun run sf -- run usage RUN_ID
```

`run show` mostra os Orçamentos aplicáveis, as reservas de consumo, as tentativas e o consumo de Cotas do Run. `run usage` mostra o Registro de uso por tentativa e o total do Run. Quando um Orçamento ou Cota bloqueia o Run, confira o motivo em `run show`; ajuste o limite ou a política e crie uma nova execução com `run retry` ou `run respond`, que preservam o Run bloqueado na linhagem. Veja [Retry](../learn/context-and-recovery.md#retry) e [Resposta humana](../learn/context-and-recovery.md#resposta-humana).

### 5. Consulte uso, estimativas e métricas

```sh
bun run sf -- usage --project exemplo --mission entrega-dezembro --json
bun run sf -- estimates --project exemplo
bun run sf -- metrics --project exemplo
bun run sf -- reliability-metrics --project exemplo
bun run sf -- cost-metrics --project exemplo
bun run sf -- status
```

- `usage` agrega tentativas e custo por Run, projeto e Missão.
- `estimates` mostra as estimativas recalibradas por projeto, Task e modelo.
- `metrics --definition delivery-flow` mostra as métricas de entrega e fluxo; veja [Métricas de entrega e confiabilidade](../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade) e [`DeliveryFlowMetricsResult`](../reference/core/metrics.md#DeliveryFlowMetricsResult).
- `metrics --definition reliability` (alias `reliability-metrics`) separa regressões funcionais de incidentes de infraestrutura; o contrato de saída está em [`ReliabilityMetricsResult`](../reference/core/metrics.md#ReliabilityMetricsResult). Veja [`metrics`](../reference/cli.md#metrics).
- `cost-metrics` calcula o custo por Entrega aceita e fica nulo quando não há entrega aceita; o resultado segue [`CostPerAcceptedDeliveryMetricsResult`](../reference/core/usage-cost.md#CostPerAcceptedDeliveryMetricsResult).

## Resultado completo

```sh
bun run sf -- mission create \
  --id entrega-dezembro \
  --name "Entrega de dezembro" \
  --project exemplo \
  --scope '{"goal":"reduzir custo por entrega aceita"}' \
  --json

bun run sf -- budget set --scope project --id exemplo --limit-usd 50 --json
bun run sf -- budget set --scope mission --id entrega-dezembro --limit-usd 20 --json

bun run sf -- quota set \
  --provider opencode-go \
  --account local \
  --model deepseek-v4.1-flash \
  --window day \
  --limit-units 100 \
  --json

bun run sf -- run create \
  --project exemplo \
  --mission entrega-dezembro \
  --task implement \
  --ticket FIN-1 \
  --model-tier standard \
  --prompt "Implemente o ajuste descrito no ticket."

# Copie o RUN_ID retornado e defina o limite do Run antes do primeiro claim do Runner.
bun run sf -- budget set --scope run --id RUN_ID --limit-usd 5 --json

bun run sf -- run wait RUN_ID
bun run sf -- run show RUN_ID
bun run sf -- run usage RUN_ID --json
bun run sf -- budget show project exemplo --json
bun run sf -- quota show opencode-go local deepseek-v4.1-flash day --json
bun run sf -- usage --project exemplo --mission entrega-dezembro --json
bun run sf -- estimates --project exemplo --json
bun run sf -- metrics --project exemplo --json
bun run sf -- cost-metrics --project exemplo --json
```

<details>
<summary>Ver formato de um Orçamento e de uma Cota</summary>

`budget show project exemplo --json` devolve um objeto com limite, reservado e restante:

```json
{
  "scope": "project",
  "scopeId": "exemplo",
  "projectId": "exemplo",
  "limitUsd": 50,
  "reservedUsd": 0.12,
  "remainingUsd": 49.88,
  "createdAt": "2026-12-19T12:00:00.000Z",
  "updatedAt": "2026-12-19T12:05:00.000Z"
}
```

`quota show opencode-go local deepseek-v4.1-flash day --json` devolve limite, usado, restante e a janela vigente:

```json
{
  "provider": "opencode-go",
  "account": "local",
  "model": "deepseek-v4.1-flash",
  "window": "day",
  "limitUnits": 100,
  "usedUnits": 3,
  "remainingUnits": 97,
  "windowStartedAt": "2026-12-19T00:00:00.000Z",
  "windowResetsAt": "2026-12-20T00:00:00.000Z"
}
```

</details>
