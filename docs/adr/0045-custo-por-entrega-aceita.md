# Custo por Entrega aceita versionado e agregado

O ticket #50 exige a métrica de custo por **Entrega aceita** combinando o
custo real registrado das tentativas e Runs com o estado de aceite das
entregas, com definição determinística e versionada, agregação por projeto e
**Missão** e exposição em API, CLI e dashboard. Entregas rejeitadas, parciais
ou não aceitas não contam como Entrega aceita, mas seus custos reais não
podem desaparecer do total investido. Este ADR registra a definição v1, o
critério de cálculo e a exposição da métrica, reutilizando o estado de aceite
e o contrato de versionamento do
[ADR 0039](0039-metricas-versionadas-de-entrega-e-fluxo.md), o custo real do
[ADR 0042](0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md) e
a agregação determinística do
[ADR 0043](0043-registro-de-uso-custo-por-tentativa-e-agregacao.md), sob os
ADRs [0003](0003-autoridade.md) e
[0029](0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md).

## Definição versionada (`cost-per-accepted-delivery` v1)

O domínio compartilhado (`@software-factory/core`) expõe
`COST_PER_ACCEPTED_DELIVERY_DEFINITION_V1` com
`id: "cost-per-accepted-delivery"`, `version: 1`, hash SHA-256 canônico do
conteúdo e versão, título, descrição, fórmula textual, parâmetros fechados e
critério de agregação. Assim como `delivery-flow`, o conteúdo só admite chaves
conhecidas e valores de listas fechadas:

- `acceptedStates`: `["delivery-accepted", "delivery-published"]` por padrão;
- `costBasis`: `"recorded-attempt-usage"` — somente custo real persistido em
  `attempt_usage.cost_usd`, nunca estimativas;
- `costScope`: `"all-runs-in-scope"` — o total inclui o custo de todos os Runs
  do escopo, inclusive Runs sem entrega aceita, rejeitados e parciais;
- `missingCost`: `"zero"` — Run sem registro de uso contribui custo zero e
  continua contando como Run;
- `usdRoundingDigits`: `6`.

O hash cobre id, versão, título, descrição, fórmula, parâmetros e agregação;
qualquer mudança de fórmula, parâmetro ou texto muda o hash.
`validateCostPerAcceptedDeliveryDefinitionContent` recusa definição
malformada, estado de aceite desconhecido ou duplicado, base/escopo de custo
diferentes dos fechados, arredondamento fora de `0..6`, chaves inesperadas e
conteúdo sensível. O planejamento de versões
(`planCostPerAcceptedDeliveryDefinitionVersion`) segue o mesmo contrato
imutável: conteúdo idêntico ao último é idempotente, conteúdo diferente cria
`latest + 1` e redefinir versão existente com outro conteúdo é conflito
`version-conflict`.

### Fórmula v1

A entrada normalizada são Runs com identidade, projeto, criação válida e
`acceptanceState` (o mesmo estado de aceite das specs anteriores:
`acceptance.granted` produz `delivery-accepted`; `integration.granted` sem
aceite produz `delivery-integrated`; Run `succeeded` com prova `delivery`
produz `delivery-persisted`; Run terminal sem prova produz `run-closed`;
rejeitado ou parcial não pertence a `acceptedStates`) mais registros de uso
`{ runId, attempt, costUsd }`.

1. **Custo do Run**: soma de `costUsd` de todas as tentativas válidas do Run.
   Tentativas em **Fallback** (a tentativa falha e a seguinte bem-sucedida)
   somam no custo do Run; tentativas duplicadas por `(runId, attempt)` são
   desempatadas deterministicamente e registros malformados ou de Runs
   desconhecidos são ignorados.
2. **Total registrado (`totalCostUsd`)**: soma do custo de todos os Runs no
   escopo, inclusive Runs sem entrega aceita, rejeitados e parciais.
3. **Entregas aceitas (`acceptedDeliveries`)**: contagem de Runs cujo
   `acceptanceState` pertence a `acceptedStates`; rejeitados, parciais, apenas
   persistidos, integrados sem aceite ou encerrados não contam.
4. **Runs sem entrega aceita (`runsWithoutAcceptedDelivery`)**:
   `runs - acceptedDeliveries`, tornado explícito no resumo e em cada recorte.
5. **Custo por Entrega aceita (`costPerAcceptedDeliveryUsd`)**:
   `totalCostUsd / acceptedDeliveries` arredondado por `usdRoundingDigits`;
   fica `null` quando não há Entrega aceita (denominador zero nunca vira zero
   nem custo infinito).

Cada Run também reporta `attempts` (tentativas com custo real registrado),
`totalCostUsd` e `costPerAcceptedDeliveryUsd` (custo do Run quando aceito e
`null` quando não aceito).

## Agregação determinística

`computeCostPerAcceptedDeliveryMetrics` produz resumo global e recortes por
Run (`byRun`), projeto (`byProject`) e **Missão** (`byMission`). Runs são
ordenados por `createdAt` e `runId`; projetos e Missões por identificador em
ordem de code point. Um Run sem Missão entra no resumo e no projeto, mas não
em `byMission`. O resultado traz `definition` (id, versão, hash e conteúdo),
`scope`, `generatedAt`, `inputChecksum` SHA-256 canônico da entrada
normalizada, `summary`, `byRun`, `byProject` e `byMission`; a mesma entrada
produz sempre o mesmo resultado e o mesmo checksum, independente da ordem de
entrada.

## Resolução de dados e sanitização

O Orchestrator lê somente fatos estruturados: os Runs com estado de aceite
resolvido pelo mesmo loader de `delivery-flow` (eventos `acceptance.granted` e
`integration.granted`, presença de prova `delivery`, status terminal) e as
linhas de `attempt_usage` (`run_id`, `attempt`, `cost_usd`) dos Runs do
escopo. `prompt`, `error`, raciocínio privado, tokens e segredos nunca entram
no cálculo, na resposta, no checksum ou nos logs. Não há nova tabela nem
mudança na persistência de uso: a métrica é derivada de forma somente leitura
e advisory, sem autorizar efeitos, Fallback, integração ou **Limpeza**.

## API, CLI e dashboard

- `GET /api/metrics/cost-per-accepted-delivery` devolve o resultado com
  `definition` (id, versão e hash), resumo global e agregações por
  Run/projeto/Missão. Aceita `?projectId=`, `?missionId=`, `?runId=` (um escopo
  por consulta) e `?definitionVersion=`; filtro desconhecido retorna `404`,
  combinação de escopos ou versão inválida retorna `400` e versão não
  registrada retorna `404`.
- `GET /api/status` inclui `costMetrics` com a versão da definição e os
  recortes por projeto e Missão.
- CLI: `bun run sf -- cost-metrics [--project ID] [--mission ID] [--run ID]
  [--definition-version N] [--json]` (aliases `cost-per-accepted-delivery` e
  `accepted-delivery-cost`) imprime versão, hash, resumo, projetos, Missões e
  Runs; `status` inclui a linha compacta do custo por Entrega aceita com a
  versão e `status --json` expõe `costMetrics`.
- Dashboard: cartões de custo por Entrega aceita e custo registrado com a
  versão da definição, além da seção `cost-metrics` com hash, resumo e
  recortes por projeto, Missão e Run, com escape HTML e tolerância a dados
  ausentes ou malformados.

## Verificação

`bun run check` cobre o domínio
(`packages/core/tests/cost-per-accepted-delivery.test.ts`) com fixtures de
**Fallback** (duas tentativas somadas no Run aceito), entrega rejeitada,
entrega parcial integrada sem aceite, entrega aceita em outro projeto, Run
aceito sem Missão, ausência de entrega aceita (custo por entrega `null`),
determinismo/checksum, validação, versionamento e formatação. Testes do
Orchestrator (`apps/orchestrator/src/cost-metrics.test.ts` e
`apps/orchestrator/src/cost-dashboard.test.ts`) cobrem o contrato HTTP, a
exposição em `/api/status`, sanitização e o dashboard. O piloto
(`bun run test:pilot`, `apps/runner/src/pilot-cost-metrics.ts`) cria fixture
real em PostgreSQL com Fallback em Run aceito, Run rejeitado e Run parcial
integrado sem aceite, consulta a API por Run/projeto/Missão/global, exercita
`cost-metrics`/`status` na CLI e o dashboard servido, e verifica ausência de
prompt/erro secretos nas respostas e na renderização.

## Limites

A v1 usa apenas custo real registrado em `attempt_usage`; estimativas de
seleção/orçamento não entram na métrica. Entregas publicadas contam como
aceitas conforme `acceptedStates`, mas o estado `delivery-published` só é
produzido quando as specs anteriores o registrarem; não há backfill de
histórico anterior à telemetria de custo. Snapshots históricos e registro HTTP
de novas versões desta definição permanecem opcionais até um ticket que os
exija; a v1 e o planejamento imutável de versões já ficam disponíveis no
domínio.
