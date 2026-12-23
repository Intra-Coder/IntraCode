# Cadastro de Runner declara perfil e limitações; heartbeat vencido sai da seleção sem apagar histórico

O piloto registrava o Runner apenas como efeito colateral do primeiro heartbeat, sem perfil,
capacidades, margens ou limitações de medição. Com múltiplos Runners na 0.2, ausência de um sinal
não pode ser confundida com capacidade saudável e um Runner com heartbeat vencido não pode receber
novos Runs. Este ADR registra o contrato de cadastro, o heartbeat ampliado, a política de ausência
de sinal e a saúde calculada pelo Orchestrator.

## Cadastro

`POST /api/runners` recebe `RunnerRegistration`:

- identidade e localização: `id`, `name`, `host`, `workspaceRoot`;
- `kind`: `personal`, `dedicated` ou `temporary`;
- `profile`: perfil declarado da máquina (por exemplo, `external-ci`);
- `capabilities.tasks`: lista não vazia de Tasks que o Runner aceita executar;
- `measurementLimits`: lista de sinais que o Runner declara não medir;
- `margins`: política de capacidade do Runner (`minFreeDiskMb`, `minFreeMemoryMb`,
  `maxLoadPerCpu`, `maxConcurrentRuns`, `diskReserveMb`, `memoryReserveMb`), com os campos omitidos
  preenchidos por `DEFAULT_CAPACITY_POLICY`.

O cadastro é persistido nas colunas `profile`, `capabilities`, `measurement_limits` e `margins` da
tabela `runners`; `last_seen` passa a aceitar `NULL` para distinguir um Runner cadastrado que nunca
enviou heartbeat. Reenviar o cadastro atualiza somente os campos declarados e preserva
`metrics`/`last_seen`. A criação gera o evento `runner.registered` sem segredos.

O processo do Runner se cadastra antes do primeiro heartbeat usando `FACTORY_RUNNER_KIND`,
`FACTORY_RUNNER_PROFILE`, `FACTORY_RUNNER_TASKS`, `FACTORY_RUNNER_UNMEASURED_SIGNALS` e, quando
presente, `FACTORY_RUNNER_MARGINS` (JSON). O cadastro também é a origem das margens aplicadas na
admissão local e no estágio calculado pelo Runner.

Para compatibilidade com Runners antigos, um heartbeat de identidade desconhecida ainda cria o
registro com perfil `default`, todas as Tasks e margens padrão. O heartbeat posterior atualiza
`name`, `host`, `workspace_root`, `metrics` e `last_seen`, mas não sobrescreve os campos declarados
no cadastro.

## Heartbeat ampliado e sinais declarados

`POST /api/runners/heartbeat` recebe identidade e `workspaceRoot`, `measuredAt` em timestamp ISO,
`activeRuns`, `stage`, `pending`, `pendingResources` e as métricas disponíveis. Além de CPU, carga,
memória, swap e disco, o contrato admite:

- `cpuUsagePercent` (0–100) e `memoryPressure` (`normal`, `warning`, `critical`);
- `swapTotalMb` e `diskTrendMbPerHour` (variação do disco livre por hora);
- `networkRxBytes` e `networkTxBytes`;
- `power` (`source`: `ac`, `battery` ou `unknown`; bateria opcional);
- `temperatureCelsius`, `dependencies` (`name`, `status`, `detail`) e `activeProcesses`;
- `unmeasuredSignals`: sinais canônicos que o Runner declara não medir neste heartbeat.

Os sinais canônicos são `cpu`, `load`, `memory`, `memoryPressure`, `swap`, `disk`, `diskTrend`,
`network`, `power`, `temperature`, `dependencies` e `processes`. Valores opcionais ausentes ou
malformados são descartados sem fabricar medições; uma lista `unmeasuredSignals` com sinal
desconhecido é rejeitada com 400.

A política de admissão exige os sinais `cpu`, `load`, `memory` e `disk`. Se qualquer um deles
estiver declarado como não medido ou ausente da medição, `evaluateCapacity` recusa a admissão com o
motivo `signal not measured: <sinal>` e estágio `critical`; a ausência nunca é tratada como
capacidade infinita. `evaluateCapacity` expõe `unavailableSignals`, combinando declarações do
cadastro/heartbeat e sinais ausentes. Sinais opcionais ausentes aparecem como indisponíveis nas
limitações exibidas, mas não viram valores padrão otimistas.

## Saúde de heartbeat e exclusão da seleção

O Orchestrator calcula a saúde a partir de `last_seen` (horário de recebimento do heartbeat), do
horário atual e de `FACTORY_HEARTBEAT_TTL_MS` (padrão `15000` ms, constante
`DEFAULT_HEARTBEAT_TTL_MS`). `evaluateHeartbeatHealth` retorna `status` (`healthy` quando a idade é
menor ou igual ao TTL, `stale` caso contrário), `ageMs` e `ttlMs`. Runner sem heartbeat válido tem
`status: stale` e `ageMs: null`.

`GET /api/runners`, `GET /api/status` e a resposta do cadastro/heartbeat expõem `health` junto ao
cadastro e às últimas métricas. `POST /api/runs/claim` retorna `null` para Runner desconhecido ou
com heartbeat vencido, excluindo-o da seleção sem remover o registro, as métricas ou o histórico de
eventos. O histórico permanece consultável; a reconciliação distribuída e a seleção entre múltiplos
Runners são definidas nas specs seguintes.

## API, CLI e dashboard

API e `bun run sf -- status`/`runners` mostram `kind`, `profile`, `capabilities`,
`measurementLimits`, `margins`, estágio, métricas, limitações efetivas (declaradas no cadastro e
`unmeasuredSignals` do heartbeat) e `health`. `bun run sf -- runner register` cadastra um Runner. O
dashboard exibe perfil, saúde, estágio e limitações por Runner.
