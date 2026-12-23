# Orçamento e capacidade dedicados à manutenção (Retro e Ratchet)

O ticket #52 exige que as Tasks de manutenção — `retro` e `ratchet` — respeitem
orçamento e limites de capacidade dedicados, separados da operação principal.
Quando esses limites estão esgotados ou não configurados, o Run não inicia e o
motivo fica registrado, sem criar Oferta, Reserva de capacidade, runtime,
worktree ou processo, e sem consumir orçamento ou concorrência da operação
principal. API, CLI e dashboard expõem o estado dos limites dedicados e os Runs
bloqueados por eles. Este ADR registra o contrato de domínio, a persistência, a
admissão e as superfícies, sujeito aos ADRs 0003, 0005, 0038, 0040 e 0041.

## Domínio compartilhado

`@software-factory/core` expõe `MAINTENANCE_TASKS` (`retro`, `ratchet`),
`isMaintenanceTask`, `validateMaintenanceLimitsInput`,
`evaluateMaintenanceLimits`, `evaluateMaintenanceAdmission`,
`maintenanceBudgetFacts`, `maintenanceCapacityFacts`,
`buildMaintenanceLimitState` e formatadores de limites/Runs bloqueados para
CLI/API.

- `MaintenanceBudgetFacts` descreve um orçamento dedicado configurado ou não
  (`limitUsd`, `reservedUsd`, `remainingUsd`), no escopo lógico `maintenance`.
- `MaintenanceCapacityFacts` descreve o limite de Runs de manutenção ativos
  simultaneamente (`maxConcurrentRuns`, `activeRuns`, `remainingRuns`).
- `evaluateMaintenanceAdmission` avalia primeiro o orçamento dedicado e depois a
  capacidade dedicada. Budget ausente produz `maintenance-budget-unconfigured`;
  sem saldo produz `maintenance-budget-exhausted`; capacidade ausente produz
  `maintenance-capacity-unconfigured`; com `activeRuns >= maxConcurrentRuns`
  produz `maintenance-capacity-exhausted`. Tasks que não são de manutenção são
  sempre admitidas pelo avaliador (`maintenance: false`). O motivo e a mensagem
  são determinísticos e sanitizados.
- A entrada `POST /api/maintenance/limits` aceita `{ projectId, budgetUsd?,
  maxConcurrentRuns? }`, com valores não negativos, segredos recusados e ao menos
  um dos limites; atualizações parciais preservam o outro limite.

## Persistência

- O orçamento dedicado reutiliza `budgets`, `budget_reservations` e
  `budget_debits` com `scope = 'maintenance'` e `scope_id = projectId` (o
  `project_id` proprietário é o próprio projeto). A restrição de escopo inclui
  `maintenance`, e `GET/POST /api/budgets` continuam aceitando esse escopo.
- `maintenance_capacity_limits (project_id PK, max_concurrent_runs, created_at,
  updated_at)` persiste o limite de concorrência dedicado por projeto. O
  consumo é contado deterministicamente em `runs`: Runs das Tasks `retro` e
  `ratchet` com status `assigned` ou `running` no mesmo projeto ocupam uma vaga
  dedicada. Não há contador local nem chave de Runner.
- A configuração usa o mesmo advisory lock de autoridade de recursos e grava
  `maintenance.configured` com projeto, limite de orçamento, limite anterior,
  reservado, capacidade, capacidade anterior e ativos; quando o orçamento muda
  grava também `budget.configured`. Nenhum segredo, prompt ou raciocínio privado
  entra nos eventos.

## Admissão e isolamento da operação principal

`listApplicableBudgets` e `reserveAttempt` filtram os escopos pela Task:

- Runs de manutenção usam somente o orçamento `maintenance:<projectId>`; nunca
  debitam nem consultam orçamentos `run`, `project` ou `mission` da operação
  principal. Sem orçamento dedicado configurado, `reserveAttempt` falha fechado
  com rejeição de orçamento (motivo `maintenance-budget-exhausted`), sem
  registrar tentativa nem reservar cota.
- Runs das demais Tasks continuam usando apenas `run`, `project` e `mission` e
  ignoram o orçamento dedicado.
- No `claimNextRun`, antes de selecionar Runner, criar Oferta ou Reserva de
  capacidade, Runs `retro`/`ratchet` avaliam o estado dedicado do projeto. Se
  bloqueados, o Run passa a `blocked` com `result.reason` igual a
  `maintenance-budget-exhausted`, `maintenance-capacity-exhausted`,
  `maintenance-budget-unconfigured` ou `maintenance-capacity-unconfigured`,
  `result.maintenance` com os fatos avaliados, `error` sanitizado e eventos
  `maintenance.blocked`/`run.blocked`; nenhuma Oferta, Reserva de capacidade,
  runtime, worktree ou processo é criado e o claim retorna `null`.
- No `permit` (confirmação em duas fases e seleção de tentativa), o Orchestrator
  reavalia a admissão dedicada antes de qualquer processo; um Run de manutenção
  já atribuído é bloqueado com o mesmo motivo, evento `maintenance.blocked` e
  resposta `{ blocked: true, reason, error, maintenance }` (o Runner reconhece
  `blocked` e não cria runtime). Rejeição de reserva por orçamento dedicado ou
  seleção sem alternativa por orçamento dedicado mapeiam para
  `maintenance-budget-exhausted` ou `maintenance-budget-insufficient` com o
  detalhe do orçamento dedicado.
- A concorrência principal do projeto (`maxConcurrentRuns`) ignora Runs/Reservas
  de manutenção ao avaliar Runs principais, e Runs de manutenção não são
  limitados pela concorrência principal; o limite dedicado é a única cota
  lógica de concorrência de manutenção. Limites físicos de host (disco, memória,
  CPU, heartbeat e estágio de capacidade) continuam valendo para segurança do
  Runner. Assim, esgotar a manutenção não bloqueia a operação principal e
  esgotar orçamento/concorrência principal não bloqueia a manutenção.
- Cotas de provedor continuam compartilhadas por provedor/conta/modelo/janela e
  só são verificadas/debitadas na reserva da tentativa depois que a admissão de
  manutenção passou; um Run bloqueado por limite dedicado não consome cota.

## Contrato HTTP, CLI e dashboard

- `GET /api/maintenance` (alias `GET /api/maintenance/limits`, filtro
  `?projectId=`) retorna `{ limits, blockedRuns, generatedAt }`, com
  `limits[]` contendo `projectId`, `budget`, `capacity`, `allowed`, `reason` e
  `message`, e `blockedRuns[]` listando Runs de manutenção bloqueados por
  motivo `maintenance-*` (id, projeto, Task, ticket, motivo, erro, resultado,
  datas).
- `GET /api/maintenance/limits/:projectId` retorna o estado dedicado do projeto
  com seus Runs bloqueados; `POST /api/maintenance/limits` cria/atualiza os
  limites retornando o estado (`201`; entrada inválida `400`, projeto
  inexistente `404`, limite abaixo do reservado `409`).
- `GET /api/status` inclui `maintenance` com os mesmos limites e Runs
  bloqueados.
- A CLI adiciona `bun run sf -- maintenance set --project ID [--budget-usd N]
  [--max-concurrent N] [--json]`, `maintenance [--project ID] [--json]` e
  `maintenance show PROJECT_ID [--json]`; `status` e `run show` também exibem
  limites/motivo de manutenção.
- O dashboard local mostra a seção `Manutenção` com orçamento dedicado
  (limite/reservado/restante), capacidade dedicada (ativos/limite/restante),
  estado de admissão e motivo, e a tabela de Runs bloqueados por limite de
  manutenção, com escape HTML e tolerância a dados ausentes.

## Verificação e limites

Testes de domínio cobrem classificação das Tasks, validação de limites sem
segredos, fatos de orçamento/capacidade, admissão dentro do limite, recusa por
orçamento/capacidade esgotados ou não configurados e formatação. Testes do
Orchestrator cobrem configuração/inspeção por API/status, bloqueio no permit por
orçamento e capacidade com evento e sem tentativa, isolamento de orçamento
principal/manutenção e de concorrência principal, e Runs bloqueados na
visão de manutenção. Testes do dashboard cobrem renderização/escape. O piloto
(`bun run test:pilot`) cobre contra PostgreSQL real e CLI/API/status: limites
dedicados persistidos, Retro admitido dentro do limite por Runner real sem
consumir orçamento principal, Ratchet bloqueado por capacidade dedicada esgotada
sem Oferta/Reserva/runtime, Retro bloqueado por orçamento dedicado esgotado sem
Oferta/Reserva/runtime, operação principal ainda admitida em ambos os cenários e
eventos/visões sem segredos.

A política de automanutenção, a Task Retro e a Task Ratchet em si pertencem aos
tickets #53–#58; esta fatia fornece os limites dedicados, a admissão e as
superfícies que elas consomem.
