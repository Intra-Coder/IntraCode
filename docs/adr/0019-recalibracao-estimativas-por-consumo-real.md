# Recalibração de estimativas de admissão por consumo real de projeto e Task

O Run declarava `requirements` fixos e a admissão não usava o consumo efetivamente observado
nos Runs encerrados. Este ADR registra como o Runner reporta o consumo real, como o Orchestrator
persiste o histórico, como as estimativas são recalibradas de forma determinística e como a
decisão de admissão expõe a estimativa usada e o histórico que a justificou.

## Consumo observado no Runner

O Runner mede o consumo real durante a execução e o envia em `POST /api/runs/:id/status` no campo
opcional `consumption` (`diskMb`, `memoryMb`, `cpuCores` e, opcionalmente, `measuredAt` ISO).
Valores negativos, não finitos ou timestamps inválidos são rejeitados com 400. O campo é
registrado somente quando o Run transita de `assigned`/`running` para um estado terminal.

No piloto local, o Runner mede:

- **disco**: pico do tamanho do diretório de runtime do Run (`worktree`, `tmp`, evidências e
  manifesto) durante a execução, incluindo arquivos temporários removidos antes do término;
- **memória**: pico de RSS somado do grupo de processos do Run;
- **CPU**: tempo de CPU somado do grupo de processos dividido pelo tempo decorrido, em núcleos
  médios ocupados.

A medição é feita por amostragem enquanto o grupo de processos está ativo; Runs que não chegaram
a observar um processo não produzem amostra (`consumption` ausente). A execução local do Runner
usa a mesma estimativa recalibrada persistida em `runs.selection.estimate.estimated`, para que a
checagem local de admissão não contrarie o Orchestrator.

## Persistência e auditoria

A tabela `capacity_observations` guarda uma linha por Run terminal com amostra:

- `run_id` (chave primária, referência a `runs`), `project_id`, `task`, `runner_id`;
- `disk_mb`, `memory_mb`, `cpu_cores`;
- `observed_at` (horário de registro no Orchestrator) e `measured_at` opcional.

A inserção ocorre na mesma transação da transição terminal, é idempotente por `run_id` e gera o
evento `capacity.observed` com os valores observados, a solicitação declarada e os horários. O
histórico não é apagado quando o Run ou o Runner deixam de existir na seleção. `GET /api/runs/:id`
expõe `consumption` quando existe amostra.

## Fórmula determinística

`recalibrateCapacityEstimate` (`@software-factory/core`) resolve a estimativa de admissão de um
Run para o par `projectId`/`task`:

1. considera somente amostras válidas do mesmo projeto e da mesma Task;
2. ordena por `observedAt` decrescente e desempata por `runId` decrescente, usando as
   `ESTIMATE_HISTORY_WINDOW` (5) amostras mais recentes;
3. para cada dimensão (`diskMb`, `memoryMb`, `cpuCores`), calcula a razão `observed / requested`
   de cada amostra e usa a mediana (média dos dois valores centrais em janela par);
4. a estimativa é `requested × fator`, arredondada a três casas e limitada inferiormente a
   `MIN_RECALIBRATED_REQUEST` (0.001), para manter a admissão válida mesmo com consumo observado
   zero;
5. sem histórico válido, a estimativa é a própria solicitação com fatores `1`.

O resultado expõe `requested`, `estimated`, `factors`, `sampleCount`, `source` (`request` ou
`history`) e `history` com as amostras usadas (`runId`, `requested`, `observed`, `observedAt`).
O mesmo histórico produz sempre a mesma estimativa e a mesma decisão.

As margens da política (`diskReserveMb`, `minFreeDiskMb`, `memoryReserveMb`,
`minFreeMemoryMb`, `maxLoadPerCpu`, `maxConcurrentRuns`) não são recalibradas nem flexibilizadas:
`evaluateCapacity` continua subtraindo-as e aplicando os mesmos limites de concorrência. A
recalibração altera apenas o termo de demanda da fórmula; mesmo com fator menor que 1, a admissão
não ultrapassa as margens de segurança da política.

## Decisão de admissão, API e CLI

`selectRunnerForRun` recebe o histórico do projeto/Task e devolve `estimate` junto às avaliações.
O Orchestrator persiste `estimate` em `runs.selection` (Run bloqueado por capacidade também),
registra a estimativa nos eventos `runner.selected` e `capacity.denied`, e reserva a capacidade
com os valores de `estimate.estimated`. `GET /api/runs/:id`, `GET /api/runs` e `run show` mostram a
estimativa usada, os fatores, a origem e os Runs do histórico; a CLI também imprime uma linha
`estimate:`. Valores de `requirements` do Run permanecem a solicitação declarada para auditoria.
