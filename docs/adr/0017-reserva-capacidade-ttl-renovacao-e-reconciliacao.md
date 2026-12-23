# Reserva de capacidade tem TTL, renovação por progresso e reconciliação

A Reserva de capacidade era liberada apenas no término do Run ou na expiração da Oferta. Depois
da confirmação, um processo silencioso ou um Runner desconectado mantinha a capacidade ocupada
indefinidamente e continuava autorizando escrita, artefatos e transições de status sem progresso
confiável (INC-11). Este ADR registra o TTL persistido, a renovação condicionada a progresso
confirmado, a perda de autoridade após a expiração e a reconciliação que fecha o Run proprietário
preservando o trabalho e liberando a capacidade para outro Run.

## Política de TTL

`policy.capacityReservationTtlMs` é um inteiro seguro em milissegundos entre
`MIN_CAPACITY_RESERVATION_TTL_MS` (1 000) e `MAX_CAPACITY_RESERVATION_TTL_MS` (86 400 000);
ausente ou inválido usa `DEFAULT_CAPACITY_RESERVATION_TTL_MS` (60 000). `POST /api/projects`
responde 400 para valores inválidos e `eligibleModels` rejeita política inválida. A CLI expõe
`--capacity-reservation-ttl-ms` em `project add`.

## Persistência e ciclo de vida

`capacity_reservations` passa a guardar `expires_at`, `ttl_ms`, `version` e `expired_at`, além
dos estados `pending`, `active`, `expired` e `released`. A Oferta cria a Reserva `pending` com o
TTL da política; a confirmação explícita a ativa (`active`), reinicia `expires_at` com o TTL
corrente e fixa `version = 1`; a expiração da Oferta libera a Reserva `pending` com
`capacity.released` (`reason: "offer-expired"`). Cancelar, bloquear ou encerrar um Run libera suas
Reservas `pending`/`active` com `capacity.released`.

## Renovação condicionada a progresso

A Reserva `active` só é renovada com progresso confirmado do Run, pelas mesmas fontes do ADR 0010:
`POST /api/runs/:id/progress` com sequência monotônica nova, progresso explícito no heartbeat
(`progress: { runId, kind, seq }`) e eventos de execução confirmados pelo servidor. Renovar
estende `expires_at` por `now() + ttl_ms`, incrementa `version` e registra `capacity.renewed`
(`reservationId`, `runId`, `runnerId`, `reason`, `expiresAt`, `version`, `ttlMs`). Heartbeat comum,
`activeRuns`, processo vivo ou saída sem progresso confirmado não renovam a Reserva. A resposta de
progresso expõe `capacityReservation` e o menor `expiresAt` entre Reservas de capacidade e de
recursos compartilhados.

## Reserva expirada perde autoridade

Depois da expiração, a Reserva não autoriza transição de status, artefato, tentativa de modelo,
permit nem renovação de progresso; essas operações respondem 4xx sem alterar o estado, exceto
pela reconciliação. A exceção transitória é bloquear, falhar, cancelar ou expirar um Run ainda
`assigned` com Reserva `pending` válida (pré-confirmação, por exemplo recusa local do Runner), que
não inicia execução. O Runner monitora o menor `expiresAt` entre Reservas de recursos
compartilhados e a Reserva de capacidade; ao vencer sem renovação confirmada, encerra o grupo de
processos, preserva a worktree e registra a falha sem limpeza.

## Reconciliação

A reconciliação roda sob demanda nas operações relevantes (claim, status, artefato, permit,
listagem de reservas e detalhe do Run) e periodicamente com `FACTORY_RECONCILE_MS`. Em transação
serializada:

1. marca Reservas `pending`/`active` com `expires_at <= now()` como `expired`, preenche
   `expired_at` e registra `capacity.expired` uma única vez por transição (`reason: "ttl-elapsed"`);
2. encontra Runs `assigned`/`running` sem Reserva autorizadora (ativa e não expirada; `pending`
   válida só autoriza Run `assigned`) e os fecha como `blocked`, com resultado
   `capacity-reservation-expired` ou `capacity-reservation-missing`, erro contendo que o Run foi
   reconciliado preservando o trabalho, `capacity.reconciled` (`action: "blocked"`) e `run.blocked`;
   libera as demais Reservas de capacidade e de recursos compartilhados e a Oferta do Run;
3. libera Reservas `pending`/`active` de Runs terminais com `capacity.released`
   (`reason: "run-terminal"`) e `capacity.reconciled` (`action: "released"`).

Liberação, expiração e reconciliação repetidas são idempotentes e não duplicam eventos. A
reconciliação nunca remove worktree, artefatos ou processos do Runner; o Manifesto local preserva
o trabalho e o `delivery.finish` aceita o encerramento remoto sem sobrescrever o status. A
capacidade expirada ou reconciliada deixa de contar na admissão imediatamente, permitindo que
outro Run use a vaga.

## Heartbeat, API, CLI e dashboard

- `GET /api/runners`, `GET /api/status` e a resposta de `POST /api/runners/heartbeat` incluem por
  Runner `capacityReservations` (Reservas `pending`/`active` ainda válidas, com `expiresAt`,
  `version` e `ttlMs`) e `pendingCapacityReservations` (contagem dessas Reservas pendentes);
- `GET /api/capacity-reservations?state=pending|active|expired|released|all&runId=...&runnerId=...`
  e `GET /api/runs/:id` (`capacityReservations`) expõem as Reservas;
- `bun run sf -- capacity-reservations [--state ...] [--run RUN_ID] [--runner RUNNER_ID] [--json]`
  lista as Reservas; `runners`, `status` e `run show` mostram as Reservas pendentes por Runner/Run;
- o dashboard exibe Reservas pendentes por Runner no quadro de Runners;
- eventos: `capacity.reserved`, `capacity.activated`, `capacity.renewed`, `capacity.expired`,
  `capacity.reconciled`, `capacity.released`, `capacity.denied`, sem prompts nem segredos.

## Limite de autoridade

`version` registra renovações para auditoria; o fencing por época que impede escritores antigos
após recuperação distribuída permanece na spec própria de recuperação distribuída (7.1). TTL,
renovação e reconciliação apenas encerram a autoridade de execução/admissão do Run proprietário e
preservam o trabalho para recuperação.

## Atualização — correções da revisão da spec #6

`capacityReservations` exposto por heartbeat, `/api/runners`, `/api/status` e CLI contém somente
Reservas `pending`/`active` ainda não expiradas; `pendingCapacityReservations` conta essas Reservas
em aberto, e linhas históricas `released`/`expired` não são reportadas. O detalhe do Run reconcilia
antes de ler e devolve o estado fresco pós-reconciliação, usado também na inspeção de contexto.
Eventos de progresso de execução (`model.failed`, `model.attempt`, `phase.changed`) em Run ativo
exigem `runnerId` do Runner atribuído e são persistidos na mesma transação da renovação; quando a
autoridade está inativa ou expirada, a rota responde `4xx` sem persistir evento e sem avançar
`runs.progress_seq`, que só é atualizado após todas as verificações de autoridade e renovações.
