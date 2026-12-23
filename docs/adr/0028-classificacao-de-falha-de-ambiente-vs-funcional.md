# Classificação determinística de falha de ambiente versus funcional

Uma falha sob pressão de CPU, memória, disco, rede, perda de host ou Runner
saturado vinha sendo tratada como regressão funcional (INC-15), e o texto
produzido pelo agente podia orientar a leitura da falha. O ticket #41 exige
distinguir ao menos ambiente, cota, harness, autorização e funcional com
evidências determinísticas do período do Run, separar regressões funcionais nas
métricas e expor a classificação em resultado, eventos, API e CLI. Este ADR
registra a decisão, sujeita aos ADRs 0002, 0003, 0018, 0020 e 0021.

## Decisão e categorias

`classifyRunFailure` (domínio público em `@software-factory/core`) decide a
partir de fatos estruturados do período do Run:

- **environment**: pressão de recurso (`pressure`, `critical`, `emergency`,
  `recovery`), perda de host (`host.lost`, `recovery`), perda de heartbeat
  (`runner.reconciliation-required` com `heartbeat-stale` ou lacuna de
  heartbeat), Runner saturado/capacidade (`capacity`, `emergency`,
  `capacity.denied`, expiração de Oferta ou Reserva de capacidade,
  `capacity-reservation-expired`/`missing`, `offer-*`), conflito de recurso
  compartilhado ou rede (`model.failed` com motivo estruturado `unavailable`);
- **quota**: `model.failed` com motivo estruturado `quota`, bloqueios de
  orçamento (`budget-exhausted`/`budget-insufficient`, `budget.blocked`),
  cota (`quota-exhausted`, `quota.blocked`) ou Fallback bloqueado por causa de
  cota; ausência de artefatos em bloqueios pré-execução não injeta evidência de
  verificação nem regressão funcional;
- **harness**: `model.failed` com motivo `harness`/`timeout`, ou falha de
  empacotamento/contexto (`context.packaging_failed`, `contextReason` que não
  seja `unauthorized`);
- **authorization**: eventos `write.refused`/`authorization.refused`,
  `model.failed` com motivo `authorization`, resultado com
  `reason: "authorization"`/`"shared-resource-scope"` ou `contextReason:
  "unauthorized"`; também inclui bloqueios de política com causa `policy`
  (`reason: "implementation-paused"`/`"rework-limit-exhausted"` e bloqueios de
  reatribuição por limite atingido), que não geram retry nem fallback
  automático;
- **functional**: quando não há evidência determinística das categorias
  anteriores; inclui resultado de verificação não confirmado (artefatos
  obrigatórios não verificados no PostgreSQL, `artifact.verified` com
  `verified: false` ou verificações reprovadas). Bloqueios de reatribuição
  usam o conjunto fechado de `result.reassignment.reason`: trabalho local não
  persistido/perda de detentor e `run-changed` como ambiente `host-loss`,
  conflito de recurso compartilhado como ambiente `shared-resource`, ausência
  de Runner elegível como ambiente `runner-saturated`, contexto indisponível
  como harness `context` (salvo `unauthorized`, que é autorização) e limite de
  reatribuições como política.

A precedência é: autorização (incluindo política) > ambiente > cota > harness >
funcional. Assim uma falha durante `pressure`/`critical`/`emergency`/`recovery`,
perda de host ou rede indisponível é ambiente mesmo que o texto do agente ou um
evento de modelo mencione cota, harness ou teste funcional.

## Evidência determinística, nunca texto do agente

A classificação lê somente campos estruturados e códigos conhecidos: estágio de
capacidade do Runner (incluindo `stage_updated_at` dentro do período do Run) e
eventos `capacity.stage-changed` do período, eventos persistidos do Run e do
Runner no período, `result.reason`/`result.reconciliation.reason`/
`result.reassignment.reason`/`result.contextReason` de listas fechadas e o
resultado de verificação calculado no Orchestrator. Eventos do Run e estágios
posteriores ao fim do período (por exemplo, pressão observada somente na
reconciliação tardia) não entram como evidência. A classificação fornecida por
um Runner em `result.failure` é ignorada; somente a classificação persistida
pelo Orchestrator é reaproveitada em leituras. `error`, `result.error`,
`agentText`, `report`, prompt e mensagens livres são ignorados como evidência e
nunca aparecem em `evidence`. Motivos desconhecidos também são ignorados.
Cada classificação carrega `category`, `cause`, `functionalRegression`,
`retryable`, `fallback`, `evidence` (fonte, tipo, valor e timestamp quando
disponível) e `classifiedAt`, sem segredos.

## Orientação de retry e fallback por causa

- ambiente de recurso/capacidade/perda de host/heartbeat/saturação: `retryable:
  true`, `fallback.dimension: "runner"`;
- ambiente de rede: `retryable: true`, `fallback.dimension: "provider"`;
- cota: `retryable: true`, `fallback.dimension: "provider"`;
- harness/timeout: `retryable: true`, `fallback.dimension: "model"`; contexto
  corrompido/ausente: sem retry nem fallback automático;
- autorização e funcional: `retryable: false`, `fallback: null`.

O contrato de retry por linhagem continua exigindo Run bloqueado; a classificação
orienta a causa e a dimensão de fallback sem criar novo seam de execução.

## Persistência, eventos e métricas

O Orchestrator é a autoridade: toda transição terminal de falha (`failed` ou
`blocked`), inclusive reconciliação, expiração de Reserva/Oferta, conflito,
bloqueio de autorização e falha de contexto, calcula a classificação na mesma
transação, grava `runs.result.failure`, inclui o resultado classificado no
evento `run.<status>` e emite `run.failure-classified` com chave de
idempotência `failure-classified:<runId>`. A classificação persistida é
reaproveitada em releituras e reconciliações posteriores, sem duplicar eventos.

`summarizeFailureMetrics` agrega as classificações persistidas por categoria,
causa e retry; `environmentFailures` e `functionalRegressions` são contadores
separados. Falha de ambiente não incrementa `functionalRegressions`.

## API, CLI e dashboard

- `GET /api/runs/:id` expõe `failure` no topo, em `run.failure` e em
  `run.result.failure`; `GET /api/runs` e `recentRuns` de `GET /api/status`
  anexam `failure` a cada Run;
- `GET /api/status` expõe `failureMetrics` (`total`, `byCategory`, `byCause`,
  `environmentFailures`, `functionalRegressions`, `retryable`);
- `GET /api/events?type=run.failure-classified` consulta as decisões de
  classificação;
- `bun run sf -- run show RUN_ID [--json]` mostra `failure` e `evidence`;
  `status [--json]` mostra a linha `Falhas: total=... · ambiente=... · ... ·
  regressões funcionais=... · retryáveis=...` e a categoria nos Runs recentes;
- o dashboard exibe cartões de falhas de ambiente e regressões funcionais e a
  categoria na tabela de Runs.

## Piloto

O piloto provoca uma falha real de Run com estágio `pressure` no período e
texto do agente alegando regressão funcional: a classificação é `environment`
(`resource-pressure`), `functionalRegression: false`, com `fallback` para
`runner`, e as regressões funcionais não mudam. Em seguida, um Run com estágio
`normal` e texto do agente alegando pressão de CPU/memória/rede é classificado
como `functional` (`verification`), incrementando exatamente uma regressão
funcional. Cota, harness e autorização são exercitados por eventos estruturados
e também ficam fora de `functionalRegressions`; API, CLI e métricas são
conferidas.
