# Registro de uso/custo por tentativa, agregação determinística e exposição no dashboard

O ticket #47 exige que o contrato de uso/custo por tentativa e a agregação
determinística por Run, projeto e Missão vivam no domínio compartilhado, que o
Orchestrator persista apenas campos estruturados permitidos associados a
tentativa, Run, projeto e Missão, e que uso e custo por tentativa e os
agregados por Run, projeto e Missão fiquem visíveis em API, CLI e dashboard sem
segredos, prompts ou cadeia de raciocínio privada. Este ADR estende o
[ADR 0042](0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md) sem
criar nova tabela nem alterar a conciliação de orçamento ou a recalibração de
estimativas, respeitando os ADRs 0003, 0036, 0038 e 0040.

## Contrato de domínio

`@software-factory/core` mantém `AttemptUsageReport`/`AttemptUsageSample` como
contrato por tentativa e acrescenta `aggregateAttemptUsage(records)`:

- a agregação é determinística e independente da ordem de entrada; grupos e
  tentativas são ordenados por identificadores estáveis (`runId`, `projectId`,
  `missionId`, `attempt`);
- `overall` resume todas as tentativas válidas; `byRun` traz `runId`,
  `projectId`, `missionId`, `task` e o resumo do Run; `byProject` traz
  `projectId`, `runCount` e o resumo do projeto; `byMission` traz `missionId`,
  `projectId` e o resumo da Missão, excluindo registros sem Missão;
- o custo do Run soma todas as suas tentativas, inclusive tentativas falhas
  que dispararam Fallback e a tentativa seguinte bem-sucedida, além de tokens,
  duração e contagem por resultado;
- registros incompletos (sem `runId` ou `projectId`) são ignorados e não
  inventam grupos; a saída é versionada por `ATTEMPT_USAGE_VERSION`.

`parseAttemptUsageReport` continua aceitando apenas os campos estruturados
permitidos no relatório e em `tokens`, rejeitando campos extras, valores
inválidos e segredos/padrões sensíveis. `harness` precisa ser um identificador
estruturado e `provider`/`model` têm limites de tamanho, impedindo que texto
livre ou prompt atravesse campos nominais do contrato.

## Persistência e sanitização

`attempt_usage` permanece com uma linha por `(run_id, attempt)` associada a
Run, projeto, Missão, Task, Runner, spec, tokens, custo, duração, resultado e
causa de Fallback. `POST /api/runs/:id/usage` aceita somente o envelope
`{ runnerId, fencingToken?, usage }` e o relatório estruturado; campos extras
no envelope ou no relatório retornam `400`. Eventos `usage.recorded`,
`budget.reconciled` e respostas da API carregam apenas os campos permitidos,
sem prompt, raciocínio privado ou segredos.

## API, CLI e dashboard

- `GET /api/usage` mantém `records` e `summary` e acrescenta `aggregates`
  (`version`, `overall`, `byRun`, `byProject`, `byMission`) para o escopo
  filtrado; `GET`/`POST /api/runs/:id/usage` também expõem `aggregates`;
  `GET /api/runs/:id` e `GET /api/missions/:id` expõem `usageAggregates`.
- `GET /api/status` acrescenta `usage`, `usageSummary`, `usageAggregates` e
  `recentRuns[].usageSummary`, alimentando o dashboard sem expor prompts nos
  dados de uso.
- A CLI `usage [--run|--project|--mission|--task|--spec] [--json]` imprime os
  agregados por Run, projeto e Missão; `--json` inclui `aggregates`. `run show`,
  `run usage`, `mission show` e `usage --run|--project|--mission` continuam
  mostrando tentativas e totais do escopo.
- O dashboard local exibe cartões de custo total, tentativas e tokens, coluna
  de uso/custo por Run na tabela de Runs e tabelas de uso/custo por tentativa,
  Run, projeto e Missão, com escape HTML e tolerância a dados ausentes ou
  malformados.

## Verificação e limites

Testes de domínio em `@software-factory/core` cobrem agregação determinística
por Run/projeto/Missão com tentativas em Fallback, independência de ordem,
registros incompletos e rejeição de campos não estruturados. Testes do
Orchestrator cobrem agregação exposta em `/api/usage` e `/api/status`,
persistência associada a tentativa/Run/projeto/Missão, rejeição de envelope
com campo extra e ausência de segredos/prompts nas respostas de uso e eventos.
Testes do dashboard cobrem formatação, tabelas por tentativa/Run/projeto/Missão
e escape HTML. O piloto cobre Fallback com múltiplas tentativas somadas no Run,
agregados por projeto e Missão em API/CLI/dashboard e sanitização dos dados.
Métricas de fluxo/custo por Entrega aceita, Retro e Ratchet permanecem nos
tickets seguintes da spec #13.
