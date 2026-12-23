# Oferta com lease e confirmação explícita antes de runtime

O claim atribuía o Run e considerava a Reserva de capacidade efetiva imediatamente, sem confirmação
de início do Runner (INC-10). Um Runner lento ou desconectado podia segurar capacidade sem criar
runtime, e o status `running` era aceito direto do estado atribuído. Este ADR registra a Oferta com
lease de validade limitada e a confirmação explícita como porta de entrada da execução.

## Oferta e lease

A tabela `runner_offers` registra `id`, `run_id`, `runner_id`, `project_id`, `task`, estado
(`offered`, `confirmed`, `expired`, `released`), `lease_ms`, `offered_at`, `expires_at`,
`confirmed_at`, `expired_at` e `released_at`, com índice único parcial de uma Oferta `offered` por
Run. O lease é configurável por `FACTORY_OFFER_TTL_MS` (padrão `10000` ms, constante
`DEFAULT_OFFER_TTL_MS`).

`POST /api/runs/claim` continua escolhendo o Run e o Runner deterministicamente, mas agora cria uma
Oferta e responde `{ run, offer }` (ou `null`). O Run fica `assigned` com `assigned_runner`, sem
`started_at`, e a Oferta recebe `expiresAt = offered_at + lease_ms`. Reivindicar novamente pelo
mesmo Runner enquanto a Oferta está pendente devolve a mesma Oferta, sem nova aquisição nem
eventos duplicados.

`POST /api/offers/:id/confirm` recebe `{ runnerId }`. Na mesma transação, o Orchestrator confere
que a Oferta pertence ao Runner e ao Run, que está `offered` e dentro do lease, revalida capacidade
e saúde sob o lock de admissão, marca a Oferta `confirmed`, ativa a Reserva de capacidade (estado
`pending` → `active`) e marca o Run `running` com `started_at`. A resposta é
`{ run, offer, capacityReservation }`. Confirmações repetidas do mesmo Runner para uma Oferta já
confirmada são idempotentes (`200`), sem duplicar eventos ou reservas. O endpoint de status não
aceita mais `assigned → running`; apenas a confirmação explícita inicia o Run.

O Runner consulta o lease e avalia sua capacidade local antes de confirmar. Só depois da resposta
de confirmação ele cria o diretório de runtime, a worktree e o processo do Harness. Se o processo do
Runner cair antes de confirmar, nenhuma worktree ou processo é criado.

## Expiração e liberação

Ofertas `offered` com `expires_at <= now()` expiram por varredura periódica no Orchestrator
(intervalo limitado pelo lease) e sob demanda nas operações de claim, confirmação, detalhe, listagem
e reconciliação. Expirar uma Oferta:

1. marca a Oferta `expired` e registra `offer.expired`;
2. devolve o Run `assigned` a `queued`, limpando `assigned_runner`/`started_at`, e registra
   `run.requeued`;
3. libera a Reserva de capacidade pendente com evento `capacity.released` e razão
   `offer-expired`;
4. libera reservas de recursos compartilhados do Run com razão `offer-expired`.

Nenhum runtime, worktree ou processo é criado no Runner. Cancelar ou bloquear o Run antes da
confirmação também libera a Oferta (`offer.released`) e a Reserva.

## Reservas de capacidade pendentes e concorrência

`capacity_reservations` passa a admitir os estados `pending`, `active` e `released`: a Oferta cria a
Reserva `pending`; a confirmação a torna `active` (evento `capacity.activated`); a expiração, o
término do Run ou a perda de capacidade a liberam. A admissão desconta Reservas `pending` e
`active`; Reservas `pending` nunca são consideradas refletidas em `activeRuns`, enquanto as
`active` mais antigas continuam sendo descontadas no máximo uma vez conforme a medição.

Claims, confirmações, expirações e reconciliação usam os locks transacionais de recursos
compartilhados e de seleção de capacidade (`capacity-selection`) no PostgreSQL, na mesma ordem.
Assim, claims e confirmações simultâneos disputando a última vaga não ultrapassam o limite do
Runner, o limite do projeto ou as margens. A confirmação revalida a admissão antes de ativar a
Reserva; se a capacidade não estiver mais disponível, devolve `409`, libera a Oferta/Reserva e
devolve o Run à fila.

## API, CLI e eventos

- `GET /api/offers?state=offered|confirmed|expired|released|all&runId=...&runnerId=...` lista
  Ofertas; `GET /api/runs/:id` inclui `offers`, e `/api/status` inclui as Ofertas recentes.
- `GET /api/capacity-reservations` aceita também `state=pending|active|released|all`.
- `bun run sf -- offers [--state ...] [--run RUN_ID] [--runner RUNNER_ID] [--json]` e
  `run show` exibem as Ofertas.
- Eventos: `offer.created`, `offer.confirmed`, `offer.expired`, `offer.released`,
  `capacity.reserved`, `capacity.activated` e `capacity.released`, sem prompts nem segredos.

## Atualização — correções da revisão da spec #6

A confirmação da Oferta revalida atomicamente, sob o lock de admissão, as Reservas de recurso
compartilhado declaradas pelo Run antes de ativar a Reserva de capacidade ou marcar o Run como
`running`. Reserva expirada, ausente ou liberada entre o claim e a confirmação bloqueia o Run
proprietário por reconciliação (`reservation-expired` ou `reservation-missing`), libera Oferta,
Reserva de capacidade e demais reservas ativas e responde `409` sem criar runtime, worktree ou
processo.
