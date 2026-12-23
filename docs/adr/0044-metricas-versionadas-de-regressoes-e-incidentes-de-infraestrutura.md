# Métricas versionadas de regressões e incidentes de infraestrutura

O PRD §14 exige acompanhar regressões e incidentes de infraestrutura como
métricas distintas, e o ticket #49 determina que a classificação de falha
ambiente versus funcional das specs anteriores (`#41`/ADR 0028) decida se uma
falha conta como regressão funcional ou como incidente de infraestrutura. Sem
uma definição versionada e separada, uma falha de ambiente poderia distorcer a
leitura de regressões funcionais e séries históricas já calculadas mudariam
silenciosamente. Este ADR registra a definição `reliability` v1, reutilizando o
versionamento de métricas do [ADR 0039](0039-metricas-versionadas-de-entrega-e-fluxo.md)
e sujeito aos [ADRs 0003](0003-autoridade.md),
[0028](0028-classificacao-de-falha-de-ambiente-vs-funcional.md) e
[0037](0037-missao-como-agrupamento-persistido-de-runs.md).

## Definição versionada (`reliability` v1)

O domínio compartilhado (`@software-factory/core`) expõe
`RELIABILITY_DEFINITION_V1` com `id: "reliability"`, `version: 1`, hash
SHA-256 canônico do conteúdo e versão, título, descrição, fórmulas textuais,
parâmetros fechados e critério de agregação. O conteúdo só admite chaves
conhecidas:

- `functionalCategories`: subconjunto não vazio e sem duplicatas de
  `FAILURE_CATEGORIES` (`["functional"]` na v1);
- `infrastructureCategories`: subconjunto não vazio, sem duplicatas e disjunto
  das categorias funcionais (`["environment"]` na v1);
- `aggregation`: escopos `["run", "project", "mission"]`, unidade `run` e
  ordenação `timestamp-asc-then-id-asc`.

O hash cobre id, versão, título, descrição, fórmulas, parâmetros e agregação;
qualquer mudança de categoria, fórmula ou texto gera nova versão.
`validateReliabilityMetricDefinitionContent` recusa definição malformada,
categoria desconhecida, lista vazia, sobreposição entre categorias funcionais e
de infraestrutura, chaves inesperadas e conteúdo sensível.
`reliabilityInputChecksum` calcula o SHA-256 canônico da entrada normalizada.

## Fórmulas v1

As métricas são calculadas sobre Runs normalizados (com `runId`, `projectId` e
`createdAt` válidos, ordenados por `createdAt` e `runId`, sem duplicar
`runId`). Cada Run pode carregar uma classificação de falha persistida em
`runs.result.failure`, lida pelo Orchestrator com
`failureClassificationFromResult` das specs anteriores; apenas `category` e
`cause` estruturadas entram no cálculo. Runs sem classificação válida contam em
`runs`, mas não em `failures`. Texto do agente, `error`, `result.error`, prompt,
segredos e raciocínio privado nunca entram no cálculo.

1. **Regressões funcionais (`functionalRegressions`)**: contagem de Runs cuja
   categoria da classificação pertence a `functionalCategories` (v1:
   `functional`, equivalente a `functionalRegression: true`). Uma falha de
   categoria `environment` nunca incrementa este contador, mesmo que um campo
   booleano de entrada esteja inconsistente.
2. **Incidentes de infraestrutura (`infrastructureIncidents`)**: contagem de
   Runs cuja categoria pertence a `infrastructureCategories` (v1:
   `environment`, cobrindo pressão de recurso, perda de host/heartbeat, rede e
   Runner saturado).
3. **Outras falhas (`otherFailures`)**: `failures - functionalRegressions -
   infrastructureIncidents`, separando cota, harness e autorização de ambos os
   contadores principais. `byCategory` detalha as cinco categorias e
   `byCause` agrega causas ordenadas por code point.

## Critério de agregação

`computeReliabilityMetrics` calcula o resumo global e agrega por Run
(`byRun`), projeto (`byProject`) e Missão (`byMission`), ordenando projetos e
Missões por identificador em ordem de code point. Um Run sem Missão entra no
resumo e no projeto, mas não em `byMission`. O resultado traz `definition` (id,
versão, hash e conteúdo), `scope`, `generatedAt`, `inputChecksum`, `summary`,
`byRun`, `byProject` e `byMission`. A mesma entrada normalizada produz sempre o
mesmo resultado e o mesmo checksum, independente da ordem de entrada.

## Versionamento imutável, snapshots e definições

As definições `delivery-flow` e `reliability` compartilham o registro genérico
de métricas (`metric_definitions` e `metric_snapshots`). O registro despacha
validação, hash e planejamento de versão pelo `id` da definição
(`validateMetricDefinitionContent`, `parseMetricDefinitionRegistration`,
`buildMetricDefinition`, `metricDefinitionHash` e
`planMetricDefinitionVersion`), mantendo inalterado o contrato de
`delivery-flow` v1. Cada versão registrada é imutável e somente inserida; o
Orchestrator semeia a v1 de cada definição embutida quando ausente.

`metric_definitions` e `metric_snapshots` não mudam de esquema. Snapshots de
`reliability` guardam identidade da definição (id, versão, hash), escopo
(`global`, `run`, `project` ou `mission`), `generated_at`, `input_checksum` e o
resultado completo. Registrar uma definição v2 ou calcular com ela não altera
snapshots v1; consultas com `definitionVersion` continuam calculando com a
versão pedida e, por padrão, usam a versão mais recente registrada. Eventos
`metric-definition.recorded` e `metric-snapshot.recorded` permanecem
sanitizados, apenas com identidade, escopo, checksum e resumo.

## API, CLI e dashboard

- `GET /api/metrics?definitionId=reliability` devolve a definição `reliability`
  com resumo e agregações por Run/projeto/Missão; `definitionId` é opcional e
  default `delivery-flow`, então consultas existentes não mudam. `?projectId=`,
  `?missionId=`, `?runId=` e `?definitionVersion=` continuam valendo; definição
  desconhecida retorna `400`, escopo desconhecido `404` e combinação de escopos
  `400`.
- `POST /api/metrics/snapshots` aceita `definitionId` opcional além do escopo e
  `definitionVersion`; `GET /api/metrics/snapshots` e `GET
  /api/metric-definitions` aceitam `?definitionId=`. `POST
  /api/metric-definitions` valida pelo `id` do conteúdo e registra `reliability`
  v2 quando o conteúdo muda.
- `GET /api/status` inclui `reliabilityMetrics` com a versão e o hash da
  definição, somando-se ao `failureMetrics` não versionado e ao `flowMetrics`.
  Os valores `functionalRegressions` e `infrastructureIncidents` aparecem
  separados.
- CLI: `bun run sf -- reliability-metrics [--project ID] [--mission ID]
  [--run ID] [--definition-version N] [--json]` (alias `failure-metrics`) e
  `metrics --definition reliability` imprimem os dois valores e os recortes;
  `status` inclui a linha compacta com a versão e `status --json` expõe
  `reliabilityMetrics`.
- Dashboard: cartões `Regressões funcionais (reliability vN)` e `Incidentes de
  infraestrutura (reliability vN)` e a seção `reliability-metrics` com versão,
  hash, valores separados e recortes por projeto, Missão e Run, com escape HTML
  e tolerância a dados ausentes ou malformados.

## Verificação

`bun run check` cobre o domínio
(`packages/core/tests/reliability-metrics.test.ts` e
`packages/core/tests/metric-definitions.test.ts`) com fixtures de falha de
ambiente, falha funcional, cota, harness, autorização e Run sem falha,
checando valores literais, ausência de distorção por infraestrutura,
agregações por Run/projeto/Missão, checksum determinístico, validação,
versionamento, registro genérico e formatação compartilhada; o contrato HTTP
do Orchestrator (`apps/orchestrator/src/reliability-metrics.test.ts`) cobre
`/api/metrics?definitionId=reliability`, `/api/status`, definições, snapshots e
erros de escopo/versão; `apps/orchestrator/src/reliability-dashboard.test.ts`
cobre cartões, seção, escape e tolerância a dados inválidos. O piloto
(`bun run test:pilot`) provoca falha de ambiente e falha funcional reais via
API no mesmo projeto/Missão, confirma que a falha de ambiente incrementa apenas
incidentes de infraestrutura e que a regressão funcional não é distorcida,
verifica cota/harness/autorização em `otherFailures`, registra snapshots v1 e
uma definição v2, confirma imutabilidade do snapshot v1, exercita CLI
`reliability-metrics`/`status` e o dashboard servido, e verifica ausência de
prompt/erro secretos.

## Limites

As métricas são somente leitura e advisory: não disparam Fallback, retry,
integração nem Limpeza. Custo por Entrega aceita (#50), recalibração de
estimativas por modelo (#51), tarefas Retro/Ratchet e orçamento/capacidade
dedicados à manutenção (#52) permanecem nos tickets seguintes da spec #13.
