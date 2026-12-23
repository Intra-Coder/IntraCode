# Custo real por tentativa, conciliação do orçamento e recalibração de estimativas

O ticket #82 exige que o reporte do Harness associe custo, tokens e duração
reais de cada tentativa ao Run, ao projeto e à Missão; que a reserva de
orçamento seja conciliada com o consumo real sem permitir nova tentativa ou
débito além do limite; e que estimativas determinísticas por projeto, Task e
modelo sejam recalibradas e alimentem seleção e orçamento. Este ADR registra o
contrato de domínio, a persistência, a transação de conciliação, a
recalibração e a exposição em API/CLI, sujeito aos ADRs 0003, 0005, 0019, 0036,
0038 e 0040.

## Contrato de domínio

`@software-factory/core` expõe `AttemptUsageReport` (versão 1) e
`parseAttemptUsageReport`:

- campos permitidos no topo: `version`, `attempt`, `spec`, `harness`,
  `provider`, `model`, `effort`, `tokens`, `costUsd`, `durationMs`, `outcome`,
  `failureCause` e `reportedAt`; qualquer outro campo é recusado, impedindo que
  prompt, raciocínio privado ou payload livre atravesse a fronteira;
- `attempt` é inteiro positivo; `spec` tem o formato obrigatório
  `provider/model#effort` (com esforço `low`, `medium` ou `high` e modelo
  aninhado permitido, como `openrouter/anthropic/claude#high`) e deve ser
  coerente com `provider`, `model` e `effort`;
- `tokens` usa apenas `input`, `output`, `reasoning`, `cacheRead`, `cacheWrite`
  e `total`, inteiros não negativos; `total` ausente é a soma dos componentes;
  `normalizeHarnessTokens` converte o formato do Harness (`cache.read/write` e
  aliases) para esse contrato, descartando campos desconhecidos;
- `costUsd` é finito, não negativo e arredondado a 6 casas, ou `null` quando o
  Harness não informou custo (a tentativa continua registrada com tokens,
  duração, resultado e causa, e a reserva é marcada como `no-usage` sem
  debitar além do limite); `durationMs` é finito, não negativo e arredondado a
  3 casas; `outcome` é fechado em `succeeded`, `failed`, `blocked` e
  `cancelled`; `failureCause` opcional pertence à taxonomia de Fallback;
  `reportedAt` opcional é ISO;
- o relatório validado é recusado se contiver segredos conhecidos/padrões
  sensíveis.

`summarizeAttemptUsage` agrega determinísticamente tentativas em contagem por
resultado, custo, duração, tokens e primeiro/último horário de reporte.

`recalibrateUsageEstimate` recalibra custo, duração e tokens para
`projectId`/`task`/`spec` usando a mediana das últimas `USAGE_HISTORY_WINDOW`
(5) amostras válidas do mesmo projeto, Task e modelo, ordenadas por
`reportedAt` decrescente com desempate por `runId` e `attempt` decrescentes. A
saída expõe `source` (`history` ou `none`), `sampleCount`, `costUsd`,
`durationMs`, `tokens` e o histórico usado com Run, tentativa, Missão, custo,
duração, tokens, resultado, causa e horário. `selectExecution` usa a mesma
mediana determinística para as observações de custo/duração por candidato.

`evaluateAttemptBudgetReconciliation` é a função pura de conciliação: recebe o
valor reservado, o custo real reportado (ou ausência), resultado/causa e os
escopos debitados com limite e reservado atuais. Calcula o valor liquidado
como `min(custo real, capacidade disponível em todos os escopos)`, sendo a
capacidade de cada escopo `limite - (reservado - valor reservado da
tentativa)`; o excedente não debitado vira `cappedUsd`. O reservado de cada
escopo passa a `reservado - valor reservado + liquidado`, limitado a
`[0, limite]`, de modo que nunca ultrapassa o limite nem em falha de Harness.
Sem custo real reportado, a reserva é mantida intacta.

## Persistência

- `attempt_usage`: uma linha por tentativa (`UNIQUE (run_id, attempt)`), com
  `run_id`, `project_id`, `mission_id`, `task`, `attempt`, `runner_id`,
  `harness`, `provider`, `model`, `effort`, `spec`, tokens decompostos
  (`input_tokens`, `output_tokens`, `reasoning_tokens`, `cache_read_tokens`,
  `cache_write_tokens`, `total_tokens`), `cost_usd`, `duration_ms`, `outcome`,
  `failure_cause`, `reported_at` e `created_at`. Os índices cobrem Run/tentativa,
  histórico por projeto/Task/modelo e Missão.
- `budget_reservations` ganha `actual_cost_usd`, `settled_usd`, `capped_usd`,
  `reconciliation_status` (`reserved`, `reconciled`, `capped`, `no-usage`) e
  `reconciled_at`. `budget_debits` continua registrando os escopos debitados na
  reserva original.

A gravação (`recordAttemptUsage` no store) acontece em transação que trava a
autoridade de recursos, o Run, a reserva da tentativa e apenas os orçamentos
efetivamente debitados por aquela reserva. Ela valida que o Run está ativo,
com Runner e fencing token coerentes, que a tentativa existe em
`runs.attempts` e que a spec coincide com a tentativa reservada; a inserção é
idempotente por `(run_id, attempt)` (primeira escrita vence). Na mesma
transação:

1. insere `attempt_usage` e, se houver reserva ainda não conciliada, aplica
   `evaluateAttemptBudgetReconciliation` aos escopos debitados;
2. atualiza `budgets.reserved_usd` de cada escopo para o novo valor dentro do
   limite, atualiza a reserva com real/liquidado/limitado/status e grava
   `budget.reconciled` com valores, escopos, resultado e causa, sem prompt ou
   segredos;
3. grava `usage.recorded` com identificadores, spec, tokens, custo, duração,
   resultado e referência à reserva, sempre sanitizado.

Assim, a próxima tentativa relê o reservado já conciliado antes de nova reserva
atômica: consumo maior reduz o restante e pode bloquear; consumo menor libera
apenas a diferença real; custo real acima do limite é registrado em
`attempt_usage` e `actual_cost_usd`, mas o débito é limitado ao teto e o
excedente aparece em `capped_usd`.

## Seleção, orçamento e recalibração

No `permit`, o Orchestrator carrega o histórico de `attempt_usage` do projeto e
Task, converte cada registro em `SelectionCostObservation` e passa a
`selectExecution`; a estimativa escolhida (`observed`, com `sampleCount`) passa
a ser o valor estimado do orçamento na reserva da tentativa. `GET
/api/estimates?projectId=...&task=...&spec=...` recalibra por projeto/Task/modelo
com `recalibrateUsageEstimate`, incluindo as variantes de `allowedModels` do
projeto e as observadas, com o histórico que justificou cada valor.

## Contrato HTTP e CLI

- `POST /api/runs/:id/usage` recebe `{ runnerId, fencingToken?, usage }`,
  valida o relatório, exige Run ativo/Runner/fencing e responde `201
  { status: "recorded", usage, summary, budgetReservation, reconciliation }`
  (duplicado responde `200` com `status: "duplicate"`; relatório inválido ou
  com segredo `400`; tentativa/spec divergente ou autoridade inativa `409`).
- `GET /api/runs/:id/usage` e `GET /api/usage?runId=...|projectId=...|missionId=...`
  retornam registros e resumo agregado; `GET /api/runs/:id` expõe `usage` e
  `usageSummary`; `GET /api/missions/:id` expõe `usage` e `usageSummary`;
  `GET /api/budgets/:scope/:id` expõe a reserva com `actualCostUsd`,
  `settledUsd`, `cappedUsd`, `reconciliationStatus` e `reconciledAt`.
- `GET /api/estimates?projectId=...&task=...&spec=...` retorna estimativas
  vigentes por projeto/Task/modelo com origem, amostras e histórico.
- CLI: `run show` imprime uso, custo e tokens por tentativa e totais do Run;
  `run usage RUN_ID [--json]`; `usage [--run|--project|--mission] [--task]
  [--spec] [--json]`; `estimates --project ID [--task] [--spec] [--json]`;
  `mission show` mostra o agregado da Missão; `budget show` mostra o custo real
  conciliado e o excedente limitado das reservas.

## Verificação e limites

Testes de domínio em `@software-factory/core` cobrem contrato/sanitização,
normalização de tokens, agregação, recalibração determinística (janela,
mediana, empates, filtros), uso da mediana na seleção e conciliação de
orçamento (reembolso, débito adicional, teto e ausência de uso). Testes HTTP
no Orchestrator cobrem reporte sanitizado/idempotente, agregação por
tentativa/Run/projeto/Missão, estimativas por projeto/Task/modelo, uso da
estimativa recalibrada na seleção e reserva, conciliação e bloqueio sem nova
tentativa acima do limite. O piloto com PostgreSQL, API/CLI e Harness fixture
cobre Fallback com dois relatórios somados no Run, associação a projeto e
Missão, eventos sem segredos, recalibração alimentando a seleção/orçamento do
Run seguinte e falha de Harness com custo acima do limite sem débito além do
limite nem novo processo. Cotas compartilhadas (#79), execução do Fallback por
causa (#81), agregação/dashboard ampliados (#47) e o histórico das estimativas
recalibradas em seleção/orçamento/API/CLI (#51, ADR 0046) estendem estes
contratos reutilizando `attempt_usage`, `recalibrateUsageEstimate` e os
endpoints acima.
