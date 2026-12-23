# Métricas versionadas de entrega e fluxo

O PRD §14 exige acompanhar entregas aceitas, tempo até integração, aprovação na
primeira revisão, Runs por entrega e tempo em revisão e integração com
definições determinísticas e versionadas, para que comparações históricas sejam
confiáveis (§14 e §15; ticket #48). Sem uma definição versionada e persistida,
mudar uma fórmula ou um critério de agregação alteraria silenciosamente séries
históricas já calculadas. Este ADR registra as definições v1, o contrato de
versionamento e os critérios de agregação, sujeitos aos
[ADRs 0002](0002-persistencia-antes-do-descarte.md),
[0003](0003-autoridade.md), [0028](0028-classificacao-de-falha-de-ambiente-vs-funcional.md),
[0029](0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md) e
[0037](0037-missao-como-agrupamento-persistido-de-runs.md).

## Definição versionada (`delivery-flow` v1)

O domínio compartilhado (`@software-factory/core`) expõe
`DELIVERY_FLOW_DEFINITION_V1` com `id: "delivery-flow"`, `version: 1`, hash
SHA-256 canônico do conteúdo e versão, título, descrição, fórmulas textuais,
parâmetros fechados e critério de agregação. O conteúdo só admite chaves
conhecidas e parâmetros de listas fechadas:

- `acceptedStates`: `["delivery-accepted", "delivery-published"]` por padrão;
- `timeToIntegrationStart`: `createdAt`, `finishedAt` ou `acceptedAt`
  (`createdAt` na v1);
- `durationAggregate`: `mean` ou `median` (`mean` na v1);
- `durationRoundingDigits` (`0` na v1) e `ratioRoundingDigits` (`4` na v1).

O hash cobre id, versão, título, descrição, as cinco fórmulas, os parâmetros e o
critério de agregação; qualquer mudança de fórmula, parâmetro ou texto muda o
hash. `validateDeliveryFlowMetricDefinitionContent` recusa definição malformada,
estado de aceite desconhecido, agregação inválida, dígitos fora de `0..6`,
chaves inesperadas e conteúdo sensível.

### Fórmulas v1

As métricas são calculadas sobre Runs e revisões normalizados, ignorando Runs
sem identidade, projeto ou timestamp de criação válido e revisões sem veredito
`approved`/`findings` ou timestamp válido. `runs.attempts` (tentativas de modelo
persistidas) soma em `attempts` como contagem; tentativas não alteram as demais
fórmulas.

1. **Entregas aceitas (`acceptedDeliveries`)**: contagem de Runs cujo
   `acceptanceState` pertence a `acceptedStates`. O estado de aceite vem das
   specs anteriores: `acceptance.granted` produz `delivery-accepted`;
   `integration.granted` sem aceite produz `delivery-integrated`; Run
   `succeeded` com prova `delivery` produz `delivery-persisted`; Run terminal
   sem prova produz `run-closed`; Run ativo não tem estado. Entregas
   rejeitadas, parciais, apenas persistidas ou apenas integradas não contam como
   aceitas na v1.
2. **Tempo até integração (`timeToIntegrationMs`)**: para cada Run com
   `integration.granted`, duração em ms entre o início configurado
   (`createdAt` na v1) e o primeiro `integration.granted`; durações negativas
   são excluídas. O valor é a média (ou mediana) arredondada dos valores e fica
   `null` quando não há amostras (`timeToIntegrationSamples` expõe a contagem).
3. **Aprovação na primeira revisão (`firstReviewApprovalRate`)**: para cada Run
   com ao menos uma revisão (`reviews[].reviews` ou eventos
   `review.recorded`/`review.verdict`), ordena as revisões por timestamp e
   `reviewId`; a primeira revisão aprovada conta em `firstReviewApproved`. A taxa
   é `firstReviewApproved / firstReviewReviewed`, arredondada, e `null` quando
   nenhum Run foi revisado.
4. **Runs por entrega (`runsPerAcceptedDelivery`)**: total de Runs no escopo
   (inclusive tentativas, revisões, rework e falhas) dividido por
   `acceptedDeliveries`; `null` quando não há nenhuma entrega aceita.
5. **Tempo em revisão e integração (`timeInReviewAndIntegrationMs`)**: para
   cada Run aceito ou integrado, duração em ms entre a entrega persistida
   (`deliveryPersistedAt`, depois `finishedAt` e `createdAt`) e o fim do ciclo
   (`integration.granted`, ou `acceptance.granted` quando ainda não integrado);
   durações negativas são excluídas. O valor usa o agregador configurado e fica
   `null` sem amostras.

## Critério de agregação

`computeDeliveryFlowMetrics` calcula o resumo global e agrega por Run
(`byRun`), por projeto (`byProject`) e por Missão (`byMission`), ordenando Runs
por `createdAt` e `runId` e projetos/Missões por identificador em ordem de code
point. A agregação é por Run como unidade; um Run sem Missão entra no resumo e
no projeto, mas não em `byMission`. Valores ausentes são excluídos das médias e
das taxas (nunca viram zero); denominador zero produz `null`. O resultado traz
`definition` (id, versão, hash e conteúdo), `scope`, `generatedAt`,
`inputChecksum` SHA-256 canônico da entrada normalizada, `summary`, `byRun`,
`byProject` e `byMission`. A mesma entrada normalizada produz sempre o mesmo
resultado e o mesmo checksum, independente da ordem de entrada.

## Versionamento imutável e snapshots históricos

`planDeliveryFlowMetricDefinitionVersion` segue o contrato das definições de
Modelo de decisão: conteúdo idêntico ao último é idempotente e devolve a versão
existente; conteúdo diferente cria `latest + 1`; versão explícita precisa ser a
próxima (`1` quando vazio) e redefinir uma versão existente com conteúdo
diferente é conflito `version-conflict`.

A tabela `metric_definitions` persiste identidade, versão, hash, conteúdo,
`used_at` e `created_at`, com unicidade por `(definition_id, version)` e
`(definition_id, hash)` e escrita somente por inserção (nunca há update de
conteúdo). A tabela `metric_snapshots` persiste resultados calculados de forma
imutável com identidade da definição (`definition_id`, versão, hash), escopo
(`global`, `run`, `project` ou `mission`), `generated_at`, `input_checksum` e o
resultado completo em `jsonb`. Registrar uma definição nova ou calcular com a
nova versão não altera snapshots anteriores: um snapshot antigo continua
devolvendo versão, hash, escopo e valores originais, e consultas com
`definitionVersion` continuam calculando com a versão pedida. Por padrão, novas
consultas usam a versão mais recente registrada.

A resolução de dados no Orchestrator lê somente fatos estruturados:
`runs` (projeto, Missão, task, ticket, status, timestamps, tentativas e
linhagem), eventos `acceptance.granted`, `integration.granted`,
`review.recorded`/`review.verdict` e a presença de prova `delivery`. Prompt,
`error`, resultado textual, segredos e raciocínio privado nunca entram no
cálculo, nos snapshots ou nos eventos de auditoria.

## API, CLI e dashboard

- `GET /api/metrics` devolve o resultado com a versão e o hash da definição,
  resumo global e agregações por Run/projeto/Missão. Aceita
  `?projectId=`, `?missionId=`, `?runId=` (um escopo por consulta) e
  `?definitionVersion=`; filtro desconhecido retorna `404`, combinação de
  escopos ou versão inválida retorna `400`.
- `POST /api/metrics/snapshots` calcula e persiste um snapshot imutável do
  escopo informado (`runId`, `projectId`, `missionId` ou global) e versão
  opcional; `GET /api/metrics/snapshots` lista snapshots com filtros de escopo,
  versão e limite; `GET /api/metrics/snapshots/:id` consulta um snapshot.
- `POST /api/metric-definitions` valida e registra uma definição (retorna `201`
  quando cria, `200` quando idêntica e `409` em conflito de versão);
  `GET /api/metric-definitions` lista versões. Criação emite
  `metric-definition.recorded` apenas com id, versão e hash; snapshot emite
  `metric-snapshot.recorded` com identidade, escopo, checksum e resumo.
- `GET /api/status` inclui `flowMetrics` com a versão da definição para
  alimentar o dashboard e a CLI.
- CLI: `bun run sf -- metrics [--project ID] [--mission ID] [--run ID]
  [--definition-version N] [--json]` (aliases `flow-metrics` e
  `delivery-metrics`) imprime versão, hash, resumo, projetos, Missões e Runs;
  `status` inclui a linha compacta das métricas com versão e `status --json`
  expõe `flowMetrics`.
- Dashboard: cartões de entregas aceitas, tempo até integração, aprovação na
  primeira revisão, Runs por entrega e tempo em revisão/integração com a versão
  da definição, além da seção `flow-metrics` com hash e recortes por projeto,
  Missão e Run.

## Verificação

`bun run check` cobre o domínio (`packages/core/tests/delivery-metrics.test.ts`)
com fixture de tentativas, estados de aceite, integrações e revisões fora de
ordem, checando os valores literais, agregações por Run/projeto/Missão, checksum
determinístico, validação, versionamento e formatação compartilhada, além do
contrato HTTP do Orchestrator com definições, snapshots e status. O piloto
(`bun run test:pilot`) cria fixture real em PostgreSQL com Runs de dois projetos
e duas Missões, tentativas, aceite/integração/revisão e recusa, consulta a API
por Run/projeto/Missão/global, registra snapshots v1, registra uma definição v2,
confirma que o snapshot v1 permanece imutável e que a v2 usa a nova fórmula,
exercita CLI `metrics`/`status` e o dashboard servido, e verifica ausência de
prompt/erro secretos em respostas, snapshots e eventos.

## Limites

Custo por Entrega aceita (#50), regressões e incidentes de infraestrutura
separados (#49) e a recalibração de estimativas por modelo (#51) são tickets
seguintes da mesma spec e reutilizam o estado de aceite e o versionamento
registrados aqui. As métricas não disparam efeitos, Fallback, integração nem
Limpeza: são somente leitura e advisory.
