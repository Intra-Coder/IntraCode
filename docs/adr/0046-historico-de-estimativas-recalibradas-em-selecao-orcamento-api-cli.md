# Histórico de estimativas recalibradas em seleção, orçamento, API e CLI

O ticket #51 exige que as estimativas de custo e duração por projeto, Task e
modelo sejam recalibradas deterministicamente com o consumo real registrado,
alimentem seleção de Fallback e orçamento sem autorizar execução fora da
política, e que as decisões de seleção e orçamento exponham a estimativa usada
e o histórico que a justificou. A API e a CLI também devem mostrar as
estimativas vigentes por projeto, Task e modelo com sua origem. Este ADR
estende os [ADRs 0042](0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md)
e [0043](0043-registro-de-uso-custo-por-tentativa-e-agregacao.md) sem alterar a
fórmula determinística, a janela de histórico, a autoridade do Orchestrator
(ADR 0003) ou os filtros de política da seleção (ADR 0038), sujeito aos ADRs
0019, 0036, 0040 e 0041.

## Estimativa e histórico na seleção

`SelectionEstimate` (`@software-factory/core`) mantém `costUsd`, `durationMs`,
`source` (`observed`, `catalog` ou `unknown`) e `sampleCount`, e passa a expor
`history`: as amostras observadas que justificaram a mediana, em ordem
decrescente de `observedAt` com desempate determinístico por identificador,
limitadas à mesma janela `SELECTION_COST_HISTORY_WINDOW` (5). Cada entrada
carrega `id`, `runId`, `attempt`, `missionId`, `spec`, `harness`, `provider`,
`model`, `effort`, `costUsd`, `durationMs`, `outcome`, `failureCause` e
`observedAt`.

`SelectionCostObservation` aceita esses metadados opcionais; o Orchestrator
converte cada linha de `attempt_usage` do projeto e Task com `runId`, `attempt`,
`missionId`, `outcome` e `failureCause`. `selectExecution` continua aplicando
primeiro todos os filtros de política, privacidade, permissões, qualidade,
autonomia, Runner, orçamento, cota e tentativas; a recalibração apenas estima
custo e duração de candidatos já elegíveis e nunca inclui variante fora de
`allowedModels` ou provedor/modelo proibido. Alternativas rejeitadas por custo,
cota ou tentativa expõem a estimativa correspondente com seu histórico.

A decisão persistida em `runs.selection.decision`, o evento `selection.decided`,
`GET /api/runs/:id`, `GET /api/runs/:id/selection`, `run show` e
`run selection` passam a mostrar origem, contagem de amostras e histórico usado.
O `permit` subsequente de Fallback (com as specs já tentadas em `attempted`)
recalcula a estimativa com os novos registros de uso gravados antes da nova
solicitação e escolhe apenas alternativas autorizadas pela política.

## Decisão de orçamento e persistência

`evaluateAttemptBudgetReservation` aceita `estimate` opcional e devolve a mesma
estimativa (com histórico) em `AttemptBudgetDecision`. A reserva continua
usando o `costUsd` da estimativa escolhida (ou `maxAttemptCostUsd`/restante
quando ausente) e mantém a verificação atômica do limite em todos os escopos.

- `budget_reservations` ganha a coluna `jsonb` `estimate` com a estimativa e o
  histórico que definiram `amount_usd`; a coluna é adicionada por
  `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` para bancos existentes.
- `budget.checked`, `budget.reserved` e `budget.blocked` incluem `estimate`
  quando a decisão foi motivada por uma estimativa, inclusive no bloqueio por
  seleção sem alternativa elegível por orçamento (`budget-insufficient`).
- `GET /api/budgets/:scope/:id` e `GET /api/runs/:id` expõem a reserva com
  `estimate`; `budget show` e `run show` imprimem a estimativa e o histórico
  sanitizados.

A estimativa recalibrada continua sendo apenas um fato de decisão: ela não
altera política, autonomia, permissões, qualidade, privacidade, cotas ou o
teto de débito, e o bloqueio por orçamento continua encerrando o Run sem nova
tentativa ou processo.

## API e CLI de estimativas vigentes

`GET /api/estimates?projectId=...&task=...&spec=...` permanece determinística e
passa a listar, quando `task` é omitida, todas as Tasks canônicas
(`TASK_KINDS`) por projeto e modelo permitido/observado, com `source: "history"`
e histórico das amostras usadas ou `source: "none"` com `sampleCount: 0` quando
não há consumo real. A CLI `estimates --project ID [--task] [--spec] [--json]`
mostra a mesma visão, com origem, amostras e linhas de histórico por Run e
tentativa. Nenhum desses registros contém prompt, raciocínio privado ou
segredos.

## Verificação e limites

Testes de domínio cobrem a recalibração que muda após novo consumo real, o
histórico exposto na decisão de seleção, a passagem da estimativa pela decisão
de orçamento e a permanência dos filtros de política. Testes HTTP do
Orchestrator cobrem seleção, eventos, reserva e respostas de orçamento com
histórico, listagem de estimativas por projeto/Task/modelo sem filtro de Task e
bloqueio sem reserva quando a estimativa recalibrada excede o restante. O
piloto com PostgreSQL, API/CLI e Harness fixture cobre mudança de estimativa
após consumo real, uso da nova estimativa na seleção de Fallback e no
orçamento, histórico persistido na reserva e exposição em API/CLI. Treinamento
de modelos e faturamento externo permanecem fora de escopo.
