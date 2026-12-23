# Seleção determinística de Runner e admissão descontam Reservas de capacidade

O claim deixava o primeiro Runner que pollasse escolher qualquer Run da fila; capacidade, perfil e
Task não participavam da decisão e Runs já atribuídos não reservavam capacidade para os demais.
Este ADR registra o contrato de seleção, a fórmula de admissão, a persistência das Reservas de
capacidade e o portão de reconciliação para Runners que retornam de ausência.

## Política de seleção do projeto

`policy` aceita, além da autonomia, modelos e TTL já existentes:

- `allowedRunnerKinds`: lista opcional de `personal`, `dedicated` ou `temporary`;
- `allowedRunnerProfiles`: lista opcional de perfis permitidos;
- `preferredRunnerProfiles`: lista opcional e ordenada de perfis preferidos (preferência, não
  filtro);
- `maxConcurrentRuns`: inteiro positivo de Runs simultâneos por projeto (padrão `4`,
  `DEFAULT_PROJECT_MAX_CONCURRENT_RUNS`).

`validateSelectionPolicy` recusa campos inválidos; `POST /api/projects` responde 400 e
`eligibleModels` também rejeita política inválida. A CLI expõe os flags correspondentes em
`project add`.

## Seleção determinística

Para o Run `queued` de maior prioridade (`priority DESC, created_at ASC`), o Orchestrator avalia
todos os Runners cadastrados em ordem de `id`, sem apagar histórico:

1. **Compatibilidade e política:** `capabilities.tasks` contém a Task; `kind` e `profile` respeitam
   os filtros do projeto; o perfil escolhe a adequação via posição em `preferredRunnerProfiles`.
2. **Saúde e reconciliação:** o heartbeat está dentro de `FACTORY_HEARTBEAT_TTL_MS` e o Runner não
   tem `reconciliationRequired`.
3. **Admissão de capacidade:** a fórmula abaixo precisa permitir o pedido, inclusive a
   concorrência por projeto e a concorrência máxima do Runner.
4. **Ranking entre elegíveis:** menor posição de perfil preferido, maior folga de capacidade
   (`headroom`: mínimo entre disco, memória, CPU e slots de concorrência restantes normalizados
   pelas margens), heartbeat mais recente e, por fim, `id` crescente.

O resultado (`selectRunnerForRun`) lista todas as avaliações com elegibilidade, motivos, folga e
avaliação de capacidade; é persistido em `runs.selection` e registrado no evento
`runner.selected`. O endpoint `POST /api/runs/claim` só entrega o Run ao Runner selecionado; os
demais recebem `null` e o Run permanece na fila. Se ao menos um Runner saudável, compatível e
permitido falhar por capacidade de host (disco, memória, CPU, sinal ausente ou entrada inválida)
e nenhum for elegível, o Run termina `blocked` com `result.reason: "capacity"`, seleção registrada e
evento `capacity.denied`, sem criar raiz de runtime, worktree ou processo. Recusa apenas por
concorrência do projeto mantém o Run `queued`.

## Fórmula de admissão e Reservas de capacidade

A admissão parte da capacidade medida e disponível do Runner (`freeDiskMb`,
`availableMemoryMb`, `load1`, `activeRuns`), que já reflete o consumo atual. Sobre ela soma:

```text
disponível = utilizável − consumo atual − reservas pendentes − margem
```

As margens são `diskReserveMb`, `minFreeDiskMb`, `memoryReserveMb`, `minFreeMemoryMb` e
`maxLoadPerCpu`. As **Reservas de capacidade pendentes** são as Reservas ativas do Runner ainda
não refletidas em `activeRuns` (as mais antigas até `activeRuns` são consideradas refletidas na
medição para não descontar duas vezes); cada uma desconta `diskMb`, `memoryMb` e `cpuCores`
ponderados e conta para `maxConcurrentRuns`. `projectActiveRuns` conta Reservas ativas do mesmo
projeto em todos os Runners.

A tabela `capacity_reservations` guarda `id`, `run_id`, `runner_id`, `project_id`, `task`,
`disk_mb`, `memory_mb`, `cpu_cores`, estado (`active`, `released`), `acquired_at` e `released_at`,
com índice único parcial de uma reserva ativa por Run. A atribuição ao Runner selecionado e a
inserção da Reserva ocorrem na mesma transação, serializada por advisory lock global de seleção,
para que claims concorrentes não ultrapassem o limite. A Reserva é liberada quando o Run se
torna terminal (`blocked`, `succeeded`, `failed`, `cancelled`, `expired`), na reconciliação de
recursos compartilhados e ao perder o claim, com evento `capacity.released` e razão. Cancelar ou
bloquear um Run antes de executar também libera a Reserva.

`GET /api/capacity-reservations?state=active|released|all&runId=...&runnerId=...` e
`GET /api/runs/:id` (campo `capacityReservations`) expõem as Reservas; `/api/status` inclui
`capacityReservations` e `pendingCapacityReservations` por Runner. Eventos: `capacity.reserved`,
`capacity.released`, `capacity.denied`, `runner.selected` (sem prompts nem segredos).

## Ordem da fila

O claim percorre os Runs `queued` em `priority DESC, created_at ASC` e oferece o primeiro que cabe
no Runner solicitante. Um Run sem Runner elegível mantém seu lugar e não segura os seguintes; um
Run para o qual outro Runner foi selecionado fica para o claim desse Runner. Runs do mesmo projeto,
Task e requisitos compartilham o veredito dentro do mesmo claim.

O impedimento fica em `selection` (`waiting.reason = "no-eligible-runner"` e `reasons`) e gera
`queue.no-eligible-runner` somente quando o motivo muda, desconsiderando valores medidos. Um Run
grande pode ser ultrapassado repetidamente por Runs menores; a prioridade decide apenas entre os
que cabem.

## Retorno de ausência

O heartbeat aceita `reconciled: true` quando o Runner concluiu a reconciliação local dos seus
manifestos. Ao receber heartbeat de um Runner cujo `last_seen` anterior já venceu o TTL, o
Orchestrator marca `reconciliation_required` (evento `runner.reconciliation-required`) e mantém o
Runner fora da seleção até um heartbeat com `reconciled: true` (evento `runner.reconciled`). Um
Runner novo, sem heartbeat anterior, não precisa reconciliar. O cadastro, as métricas e o
histórico permanecem consultáveis; `/api/runners` expõe `reconciliationRequired` e `reconciledAt`.
O processo do Runner apenas envia `reconciled: true` depois que `reconcile()` local termina.

## Recursos compartilhados, API e CLI

As chaves de recurso compartilhado continuam globais e opacas: `host:<host>/port:<porta>` é a
mesma chave para todos os Runners do host, então dois Runs em Runners distintos no mesmo host
conflitam e o candidato é bloqueado sem runtime. O conflito é decidido na aquisição transacional
já existente, independentemente de qual Runner foi selecionado.

`GET /api/runs`, `GET /api/runs/:id` e `/api/status` expõem `selection`; a CLI mostra a seleção em
`run show` (texto e `--json`), incluindo o motivo quando não houve Runner elegível. O dashboard
continua mostrando Runners, estágio, saúde e Runs; estágios de capacidade e Reservas pendentes por
Runner evoluem nas specs seguintes.
