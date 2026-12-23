# Priorização por filas persistidas e pausa de Implement com revisão/integração alta

O ticket #45 ataca o INC-12: novas implementações continuavam sendo admitidas enquanto a
fila de revisão/integração crescia, sufocando o escoamento de entregas já produzidas. Este ADR
registra a persistência das filas por tipo/estado, o limiar configurável pela política, a
pausa de Implement com motivo auditável e a exposição em API, CLI e dashboard, complementando
os ADRs 0003, 0005, 0015, 0018, 0029 e 0050.

## Política

O domínio compartilhado (`@software-factory/core`) expõe `validateQueuePriorityPolicy`,
`evaluateQueueRegime`, `resolveReviewQueueThreshold`, `resolveImplementationPauseMode` e
`isTaskBlockedByQueueRegime`, além dos conjuntos:

- `REVIEW_INTEGRATION_QUEUE_TASKS`: `automated-review`, `rework` e
  `integration-validation` — o trabalho que escoa a revisão e a integração;
- `IMPLEMENTATION_PAUSE_TASKS`: `implement` e `ratchet` — novos trabalhos de escrita
  equivalentes a Implement. `rework` não é pausado: ele corrige achados da revisão.

A política do projeto aceita duas chaves planas, validadas em `POST /api/projects` e em
`eligibleModels`:

- `reviewQueueThreshold`: inteiro não negativo; padrão `2`
  (`DEFAULT_REVIEW_QUEUE_THRESHOLD`). A fila de revisão/integração conta Runs ativos
  (`queued`, `assigned`, `running`) das Tasks acima; terminalizados não contam. A pausa de
  Implement ocorre quando a contagem **excede** o limiar (`length > threshold`).
- `implementationPauseMode`: `auto` (padrão), `paused` ou `active`. `paused` pausa
  explicitamente e `active` retoma explicitamente, independentemente do tamanho da fila; é o
  ponto de controle da política para o futuro centro de decisões.

O resultado de `evaluateQueueRegime` é determinístico e contém `regime` (`open`/`paused`),
`implementationPaused`, `threshold`, `mode`, `reviewQueueLength`, `reviewQueueByTask`,
`pausedTasks`, `source` (`threshold`/`policy`) e `reason`. Enquanto a pausa está ativa,
`Automated review`, `Rework`, `Integration validation` e Tasks de leitura continuam elegíveis.

## Persistência e evento de regime

Duas tabelas aditivas persistem o estado:

- `run_queues (project_id, task, status, count, updated_at)` com contagem por tipo de Task e
  estado do Run, recalculada de `runs` na mesma transação das mutações relevantes de criação,
  admissão, transição terminal e reconciliação (a projeção/regime é atualizada antes do commit,
  sem transação separada nem falha silenciosa); `GET /api/queues` e `GET /api/status` também
  ressincronizam a projeção antes de responder.
- `queue_regimes (project_id, regime, implementation_paused, threshold, review_queue_length,
  review_queue_by_task, paused_tasks, source, reason, updated_at)` com o regime vigente,
  limiar, tamanho e motivo. A linha é criada/atualizada na mesma transação.

Toda mudança de regime (`open -> paused` ou `paused -> open`) emite o evento global
`queue.regime-changed` (`run_id` nulo) com `projectId`, `from`, `to`, `threshold`, modo,
`reviewQueueLength`, `reviewQueueByTask`, `pausedTasks`, origem e motivo, sem segredos nem
prompts. A sincronização é serializada por projeto e idempotente: repetir a avaliação no mesmo
regime não duplica o evento.

## Admissão e bloqueio de Implement

O bloqueio ocorre já no intake/admissão — `POST /api/runs`, aceitação de Trigger e
retry/resposta humana — antes de qualquer Oferta, Reserva de capacidade ou runtime: o Run nasce
`blocked` com `result.reason = "implementation-paused"`, `result.queuePriority`, eventos
`queue.implementation-blocked` e `run.blocked` e motivo registrado. `claimNextRun` mantém a
mesma checagem como defesa contra Runs enfileirados antes da mudança de regime. Se a Task está
em `IMPLEMENTATION_PAUSE_TASKS` e o regime está `paused`:

- o Run vira `blocked` sem Reserva de capacidade, Oferta, raiz de runtime, worktree ou
  processo;
- `error` registra `implementation paused: <motivo>` e `result.reason` é
  `implementation-paused`, com `result.queuePriority` contendo regime, limiar, tamanho da
  fila, contagem por Task, tarefas pausadas, origem e motivo; `selection.reasons` repete o
  motivo;
- emite `queue.implementation-blocked` no Run com os mesmos metadados e `run.blocked`; o
  bloqueio de política não é classificado como regressão funcional;
- o claim retorna `null`; o próximo claim admite normalmente Runs de revisão, Rework,
  Integração e leitura. Retry/resposta humana de um Implement continuam sujeitos à mesma
  pausa enquanto o regime permanecer ativo.

O `emergency` de capacidade continua tendo precedência global. A pausa não interfere em
`rework` nem em `automated-review`/`integration-validation`.

## API, CLI e dashboard

- `GET /api/queues?projectId=` devolve `{ queues, regimes }` da projeção persistida;
  `GET /api/status` inclui `queues` e `queueRegimes`;
- `GET /api/events?type=queue.regime-changed` expõe as transições;
- a CLI mostra o regime e as filas em `status`, adiciona `queues [--project ID] [--json]` e
  aceita `--review-queue-threshold` e `--implementation-pause-mode` em `project add`;
- o dashboard mostra o card `Implement pausado`, a tabela `Regime das filas` (projeto,
  regime, pausa, fila/limiar, tarefas pausadas, origem, motivo) e a tabela `Filas por
  tipo/estado`.

## Verificação

`bun run check` cobre validação da política, limiar e contagem apenas de Runs ativos de
revisão/integração, pausa/retomada explícitas, elegibilidade de review/Rework/Integração,
validação em `POST /api/projects`, exposição em `/api/status` e `/api/queues`, formatação da
CLI e renderização/escape do dashboard. `bun run test:pilot` cobre a fila persistida acima do
limiar bloqueando nova Implement com motivo/evento, Rework, Integration validation e Automated
review admitidos durante a pausa, retorno a `open` ao drenar a fila, persistência direta no
PostgreSQL, eventos em API/CLI/dashboard e pausa/retomada explícitas pela política.

## Limites

A central de decisões humana para pausar/retomar por interface e os modelos de decisão
adaptativos pertencem às versões seguintes; aqui a política já oferece o controle explícito.
Integração/publicação automática e Rework ponta a ponta pertencem aos tickets #43/#44.
