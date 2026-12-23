# Missões, custo e métricas

## <a id="missao"></a>Missão

Runs relacionados ao mesmo resultado ficam espalhados. Sem agrupamento, não há limite comum de escopo nem de custo. Uma **Missão** é o conjunto de Runs que contribuem para o mesmo resultado sob limites comuns de escopo e orçamento.

A Missão tem identidade, projeto, nome e escopo JSON. O vínculo do Run com a Missão é opcional e restrito ao mesmo projeto. Retry e Resposta humana propagam a Missão do Run bloqueado; o Retry pode trocar ou limpar o vínculo quando informado. Runs sem Missão continuam válidos e entram no resumo e no projeto, mas não em recortes por Missão. A API pública expõe [`validateMissionInput`](../reference/core/missions-lineage.md#validateMissionInput).

```json
{
  "id": "mission-alpha",
  "projectId": "exemplo",
  "name": "Fechar relatório mensal",
  "scope": {
    "ticketRefs": ["ABC-10", "ABC-11"]
  }
}
```

A Missão agrupa Runs para o [Orçamento](#orcamento), a [Agregação de uso](#agregacao-de-uso), o [Custo por Entrega aceita](#custo-por-entrega-aceita) e as [Métricas de entrega e confiabilidade](#metricas-de-entrega-e-reliabilidade).

## <a id="orcamento"></a>Orçamento

Cada Runner local controlar saldo em memória permite gasto duplicado e estouro depois de reinício. Um **Orçamento** é o limite em USD compartilhado no Orchestrator para um Run, projeto ou Missão.

O Orçamento é verificado e debitado por reserva atômica antes de cada tentativa. Esgotado, bloqueia o Run sem iniciar novo processo. Os escopos são `run`, `project`, `mission` e `maintenance`. A reserva feita antes da tentativa é conciliada com o custo real reportado; o débito é limitado ao limite e o excedente não passa. Tentativas em Fallback somam no custo. A verificação e o débito compartilham a mesma transação da tentativa e da [Cota](#cota). A API pública expõe [`evaluateAttemptBudgetReservation`](../reference/core/budgets-quotas.md#evaluateAttemptBudgetReservation) e [`validateBudgetInput`](../reference/core/budgets-quotas.md#validateBudgetInput).

```ts
import { evaluateAttemptBudgetReservation } from "@software-factory/core";

const decision = evaluateAttemptBudgetReservation({
  budgets: [
    { scope: "project", scopeId: "exemplo", limitUsd: 10, reservedUsd: 8 },
  ],
  estimatedCostUsd: 1.5,
});
console.log(decision.allowed, decision.reason, decision.remainingUsd);
```

<details>
<summary>Detalhe: escopos e conciliação do Orçamento</summary>

O valor reservado usa a estimativa de custo quando existe, senão o teto por tentativa da política, senão o saldo restante. Se qualquer escopo aplicável estiver esgotado, a decisão é `exhausted`; se o saldo não cobrir o valor, é `insufficient`. A reserva é conciliada com o custo real em `budget_reservations` e gera `budget.reconciled`. Eventos `budget.checked`, `budget.reserved`, `budget.reconciled` e `budget.blocked` não guardam segredos. O escopo `maintenance` é dedicado a Retro e Ratchet e não consome o orçamento principal.

</details>

O Orçamento trabalha junto com a [Cota](#cota) na mesma reserva transacional. Ele limita dinheiro; a Cota limita tentativas por provedor. Para configurar, veja o [guia de orçamento e cotas](../guides/configurar-orcamento-e-cotas.md).

## <a id="cota"></a>Cota

Cotas de provedor são compartilhadas entre máquinas. Uma cota local no Runner deixa duas máquinas estourarem a mesma conta. Uma **Cota** é o limite de unidades de tentativa por provedor, conta, modelo e janela, compartilhado no Orchestrator entre Runners e máquinas.

A Cota tem reinício determinístico de janela em UTC. As janelas são `hour`, `day`, `week` e `month`; conta e modelo aceitam o curinga `*`. A verificação e o débito ocorrem na mesma reserva transacional do Orçamento antes de cada tentativa. Esgotada, a Cota bloqueia o Run com impedimento ou encaminha a alternativa autorizada sem repetir o provedor. A API pública expõe [`evaluateAttemptQuotaReservation`](../reference/core/budgets-quotas.md#evaluateAttemptQuotaReservation) e [`quotaWindowBounds`](../reference/core/budgets-quotas.md#quotaWindowBounds).

```json
{
  "provider": "opencode-go",
  "account": "*",
  "model": "deepseek-v4.1-flash",
  "window": "day",
  "limitUnits": 100,
  "usedUnits": 100,
  "remainingUnits": 0,
  "sufficient": false
}
```

<details>
<summary>Detalhe: correspondência e janela da Cota</summary>

A Cota de provedor, conta e modelo combina com a tentativa quando provedor, modelo e conta coincidem; o curinga aceita qualquer valor. A janela semanal começa na segunda-feira UTC; a mensal começa no dia 1 UTC. Quando o instante atual pertence a outra janela, o uso anterior é zerado de forma determinística. Cada tentativa debita uma unidade ([`QUOTA_ATTEMPT_UNITS`](../reference/core/budgets-quotas.md#QUOTA_ATTEMPT_UNITS)). A resposta de bloqueio traz o impedimento e as alternativas autorizadas pela política.

</details>

A Cota completa o [Orçamento](#orcamento) e alimenta o [Registro de uso por tentativa](#registro-de-uso-por-tentativa). O Fallback não repete o provedor esgotado.

## <a id="registro-de-uso-por-tentativa"></a>Registro de uso por tentativa

Sem custo real por tentativa, o custo do Run e da Missão fica invisível e o Fallback parece gratuito. Um **Registro de uso por tentativa** é o relato estruturado e sanitizado do Harness com provedor, modelo, esforço, tokens, custo reportado, duração e resultado de uma tentativa.

O Orchestrator persiste o registro associado à tentativa, ao Run, ao projeto e à Missão. Apenas campos permitidos atravessam a fronteira do Harness. Tokens são normalizados nos campos `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite` e `total`. O registro é idempotente por Run e tentativa e gera o evento `usage.recorded`. Prompt, conversa, erro livre e segredos ficam fora. A API pública expõe [`normalizeHarnessTokens`](../reference/core/usage-cost.md#normalizeHarnessTokens) e [`parseAttemptUsageReport`](../reference/core/usage-cost.md#parseAttemptUsageReport).

```json
{
  "version": 1,
  "attempt": 1,
  "spec": "opencode-go/deepseek-v4.1-flash#low",
  "harness": "opencode",
  "provider": "opencode-go",
  "model": "deepseek-v4.1-flash",
  "effort": "low",
  "tokens": {
    "input": 1200,
    "output": 300,
    "reasoning": 0,
    "cacheRead": 0,
    "cacheWrite": 0,
    "total": 1500
  },
  "costUsd": 0.0125,
  "durationMs": 4200,
  "outcome": "succeeded",
  "failureCause": null,
  "reportedAt": "2026-12-19T12:00:00.000Z"
}
```

<details>
<summary>Detalhe: normalização de tokens e custo</summary>

O Harness pode reportar tokens em formatos diferentes; a normalização aceita os nomes canônicos e os aliases usuais, descarta campos desconhecidos e soma o total. O custo é arredondado a seis casas decimais ([`roundUsageUsd`](../reference/core/usage-cost.md#roundUsageUsd)). O custo reportado ausente ou não utilizável fica nulo no registro e é descartado da mediana de custo da estimativa; a estimativa de uso por projeto, Task e modelo usa a mediana do histórico das últimas cinco amostras e as tentativas em Fallback contam no custo do Run.

</details>

O Registro de uso por tentativa é a matéria-prima da [Agregação de uso](#agregacao-de-uso). Ele alimenta a conciliação do [Orçamento](#orcamento).

## <a id="agregacao-de-uso"></a>Agregação de uso

Somar só a última tentativa ou montar totais ad hoc esconde o custo do Fallback e varia com a ordem dos dados. A **Agregação de uso** é a soma determinística e versionada de registros de uso por Run, projeto e Missão.

A agregação inclui tentativas em Fallback no custo do Run e ordena grupos e tentativas por identificadores estáveis. O resultado traz o total geral e recortes por Run, projeto e Missão, com contagem de tentativas, sucessos, falhas, bloqueios, cancelamentos, custo, duração e tokens. A mesma entrada produz o mesmo resultado independente da ordem. A API pública expõe [`aggregateAttemptUsage`](../reference/core/usage-cost.md#aggregateAttemptUsage).

```ts
import { aggregateAttemptUsage, zeroAttemptTokens } from "@software-factory/core";

const aggregation = aggregateAttemptUsage([
  {
    runId: "run-1",
    attempt: 1,
    projectId: "exemplo",
    missionId: "mission-alpha",
    task: "implement",
    spec: "opencode-go/deepseek-v4.1-flash#low",
    harness: "opencode",
    provider: "opencode-go",
    model: "deepseek-v4.1-flash",
    effort: "low",
    tokens: zeroAttemptTokens(),
    costUsd: 0.0125,
    durationMs: 4200,
    outcome: "succeeded",
    failureCause: null,
    reportedAt: "2026-12-19T12:00:00.000Z",
  },
]);
console.log(aggregation.byRun[0]?.costUsd, aggregation.overall.attempts);
```

A Agregação de uso é exposta em API, CLI e painel. Ela alimenta o [Custo por Entrega aceita](#custo-por-entrega-aceita) e as [Métricas de entrega e confiabilidade](#metricas-de-entrega-e-reliabilidade).

## <a id="origem-do-custo"></a>Origem do custo

O Harness informa `0` tanto para um modelo gratuito quanto para um pago por assinatura ou sem preço conhecido. Por isso o **Modelo de custo** dá a cada tentativa uma única origem de valor:

- **Real:** o Harness informou uma cobrança.
- **Estimado:** tokens multiplicados pelo preço vigente no catálogo.
- **Rateado:** a parte da tentativa na mensalidade do provedor.
- **Sem custo conhecido:** falta preço. A despesa mostrada é um mínimo.

A despesa soma os três primeiros. O **equivalente em API** e o **custo marginal** aparecem ao lado e nunca entram na soma.

Cadastre preços com `price set` ou importe os do OpenCode:

```sh
opencode models --verbose | bun run sf -- price import
```

Veja o resultado em Custos no painel ou com `bun run sf -- costs --by model`. A regra completa está no [ADR 0086](../adr/0086-modelo-de-custo.md).

## <a id="custo-por-entrega-aceita"></a>Custo por Entrega aceita

Medir custo por Run iniciado premia quem inicia mais trabalho e esconde Runs rejeitados e tentativas em Fallback. O **Custo por Entrega aceita** é a métrica determinística e versionada que divide o custo real registrado das tentativas e Runs no escopo pelo número de entregas aceitas.

O numerador inclui tentativas em Fallback e Runs sem entrega aceita, rejeitados ou parciais. O denominador conta apenas Runs com estado de aceite aceito. O resultado é nulo quando não há entrega aceita e nunca vira zero nem infinito. A definição `cost-per-accepted-delivery` v1 fixa a base de custo no uso real registrado, o escopo em todos os Runs do recorte e o arredondamento em seis casas. A métrica agrega por Run, projeto e Missão. A API pública expõe [`computeCostPerAcceptedDeliveryMetrics`](../reference/core/usage-cost.md#computeCostPerAcceptedDeliveryMetrics).

```json
{
  "definition": {
    "id": "cost-per-accepted-delivery",
    "version": 1
  },
  "summary": {
    "runs": 5,
    "acceptedDeliveries": 2,
    "runsWithoutAcceptedDelivery": 3,
    "attempts": 8,
    "totalCostUsd": 3.42,
    "costPerAcceptedDeliveryUsd": 1.71
  }
}
```

<details>
<summary>Detalhe: definição versionada e nulo</summary>

A definição é imutável depois de usada. Mudança de fórmula, parâmetro ou texto cria nova versão; redefinir uma versão existente com outro conteúdo é conflito. Snapshot histórico guarda a versão, o hash, o escopo, o checksum da entrada e o resultado. Sem Entrega aceita, `costPerAcceptedDeliveryUsd` é `null` e o total investido continua visível em `totalCostUsd`. Runs sem Missão não entram no recorte por Missão.

</details>

O Custo por Entrega aceita depende da [Agregação de uso](#agregacao-de-uso) e do estado de aceite da [Entrega aceita](delivery.md#entrega-aceita). Ele responde quanto custa cada entrega que de fato foi aceita.

## <a id="metricas-de-entrega-e-reliabilidade"></a>Métricas de entrega e confiabilidade

Sem definições versionadas, mudar uma fórmula altera séries históricas já calculadas. Sem separar falha de ambiente de falha funcional, incidentes de infraestrutura ainda distorcem a qualidade. As **Métricas de entrega e confiabilidade** são definições determinísticas e versionadas calculadas a partir do estado persistido.

A definição `delivery-flow` v1 mede entregas aceitas, tempo até integração, aprovação na primeira revisão, Runs por entrega aceita e tempo em revisão e integração. A definição `reliability` v1 mede regressões funcionais e incidentes de infraestrutura separados pela classificação de Falha de ambiente e Falha funcional, mais outras falhas por categoria e causa. As duas agregam por Run, projeto e Missão, excluem valores ausentes das médias e usam `null` quando o denominador é zero. A mesma entrada normalizada produz o mesmo checksum. A API pública expõe [`computeDeliveryFlowMetrics`](../reference/core/metrics.md#computeDeliveryFlowMetrics) e [`computeReliabilityMetrics`](../reference/core/metrics.md#computeReliabilityMetrics).

```json
{
  "deliveryFlow": {
    "acceptedDeliveries": 2,
    "timeToIntegrationMs": 5400000,
    "firstReviewApprovalRate": 0.5,
    "runsPerAcceptedDelivery": 2.5,
    "timeInReviewAndIntegrationMs": 1800000
  },
  "reliability": {
    "functionalRegressions": 1,
    "infrastructureIncidents": 2,
    "otherFailures": 1
  }
}
```

<details>
<summary>Detalhe: fórmulas e snapshots das métricas</summary>

`delivery-flow` conta como entrega aceita o estado `delivery-accepted` ou `delivery-published`. O tempo até integração vai do `createdAt` do Run ao primeiro `integration.granted`. A aprovação na primeira revisão considera a primeira revisão por timestamp e identificador. Runs por entrega divide todos os Runs do recorte pelas entregas aceitas. O tempo em revisão e integração vai da entrega persistida ao fim do ciclo. `reliability` usa `functional` como categoria funcional e `environment` como categoria de infraestrutura. Falha de ambiente nunca incrementa `functionalRegressions`. Definições e snapshots são imutáveis e versionados; mudar fórmula ou parâmetro cria nova versão sem alterar snapshots anteriores. Prompts, erros e segredos nunca entram no cálculo nem nos eventos.

</details>

As Métricas de entrega e confiabilidade fecham o ciclo de custo e qualidade. Elas aparecem na [Central de decisões](delivery.md#central-de-decisoes), na API, na CLI e no painel. Para configurar e consultar, veja o [guia de orçamento e cotas](../guides/configurar-orcamento-e-cotas.md) e o [próximo tema](queues-and-maintenance.md#triggers-github).

## <a id="experimento-de-ci"></a>Experimento de CI

Uma pipeline pode ficar mais rápida porque trabalha melhor ou porque testa menos. O **Experimento de CI** separa os dois casos: mede, muda uma coisa, mede de novo e compara.

A métrica é uma só por experimento: relógio (`wallSeconds`), máquina (`runnerSeconds`), fila (`queueSeconds`) ou preparo (`setupSeconds`). A mudança é aceita quando a mediana cai de forma clara e nenhum check, teste ou custo piora em troca. Recusada, ela vira um Run que desfaz o commit. A função é [`evaluateCiExperiment`](../reference/core/ci-experiments.md#evaluateCiExperiment); os limites estão no [ADR 0090](../adr/0090-experimento-de-ci.md).

Sem GitHub Actions, meça na própria máquina e envie o arquivo:

```sh
bun run sf -- ci measure --command "bun run check" > antes.json
bun run sf -- ci open --project factory --pipeline check --metric wallSeconds \
  --hypothesis "rodar os testes em paralelo" --samples-file antes.json
```

Depois da mudança, meça outra vez e feche com `ci close`, informando o commit.
