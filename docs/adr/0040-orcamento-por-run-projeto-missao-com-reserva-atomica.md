# Orçamento por Run, projeto e Missão com reserva atômica

O ticket #78 exige que orçamento seja estado compartilhado persistido no
Orchestrator entre Runners, verificado antes de cada tentativa na mesma
transação que debita a reserva e registra a tentativa, e que orçamento
esgotado bloqueie o Run sem iniciar processo. Este ADR registra as tabelas, a
transação de reserva, o contrato HTTP/CLI e a auditoria, sujeito aos ADRs 0003,
0005, 0036, 0037 e 0038.

## Persistência

O orçamento vive no PostgreSQL do Orchestrator, nunca em estado local de
Runner:

- `budgets`: uma linha por `(scope, scope_id)` com `project_id`, `limit_usd`,
  `reserved_usd`, `created_at` e `updated_at`. `scope` é fechado em `run`,
  `project` e `mission`; o escopo é resolvido para o projeto proprietário na
  configuração (`run` usa o projeto do Run, `project` exige projeto existente e
  `mission` exige Missão existente). `limit_usd` é em USD, finito e não
  negativo; `reserved_usd` nunca ultrapassa `limit_usd` e o limite não pode ser
  reduzido abaixo do reservado.
- `budget_reservations`: uma linha por tentativa debitada, com `run_id`,
  `project_id`, `mission_id`, `attempt`, `runner_id`, `spec`, `amount_usd` e
  `created_at`.
- `budget_debits`: uma linha por escopo debitado na reserva
  (`reservation_id`, `scope`, `scope_id`, `amount_usd`, `remaining_before_usd`,
  `remaining_after_usd`), o que permite inspecionar consumo por escopo mesmo
  quando um Run aplica orçamento de Run, projeto e Missão ao mesmo tempo.

A configuração grava `budget.configured` com escopo, identificador, projeto,
limite, limite anterior e reservado; nenhum segredo entra no registro.

## Reserva transacional antes de cada tentativa

A reserva acontece dentro de `reserveAttempt`, na mesma transação que
acrescenta a spec em `runs.attempts`, persiste a seleção e grava
`model.attempt`/`selection.decided`. A transação:

1. serializa a autoridade de recursos e o livro de orçamento com o mesmo
   advisory lock de transação usado pela configuração e pela reserva, e trava
   o Run e as linhas de `budgets` aplicáveis (`scope='run'` do Run,
   `scope='project'` do projeto e `scope='mission'` da Missão do Run, quando
   houver);
2. avalia o orçamento restante em todos os escopos aplicáveis com
   `evaluateAttemptBudgetReservation` (`@software-factory/core`): escopo sem
   saldo esgota; o valor da reserva é a estimativa de custo da escolha, ou
   `policy.maxAttemptCostUsd` quando a estimativa é desconhecida, ou todo o
   restante como reserva conservadora;
3. se algum escopo estiver esgotado ou não cobrir o valor, não altera a
   tentativa nem debita orçamento, registra `budget.checked` com o resultado e
   devolve rejeição de orçamento ao chamador;
4. se todos os escopos comportam a reserva, soma o mesmo valor em
   `reserved_usd` de cada escopo aplicável, grava a reserva e os débitos por
   escopo, e registra `budget.checked` e `budget.reserved`. Só então a
   tentativa e os eventos de seleção/modelo são confirmados no commit.

Como a checagem, o débito e o registro da tentativa compartilham a mesma
transação e o mesmo advisory lock, duas tentativas simultâneas disputando a
última unidade não ultrapassam o limite: apenas uma reserva avança e a outra
recebe rejeição de orçamento. A reserva é debitada antes do processo do
Harness; falha do Harness não acumula débito adicional e a próxima tentativa
reavalia o saldo, então nenhuma falha autoriza débito além do limite. A
conciliação com custo real e tokens reportados pertence ao ticket #82, que
reutiliza `budget_reservations`/`budget_debits`.

## Bloqueio sem novo processo

Antes de qualquer processo, o `permit` do Runner consulta os orçamentos
aplicáveis:

- na confirmação em duas fases (`confirm: true`), orçamento já esgotado
  bloqueia o Run antes de o Runner iniciar runtime, worktree ou `opencode
  models`;
- na decisão de seleção, os orçamentos aplicáveis viram fatos
  (`exhausted`, `remainingUsd`) para `selectExecution`, de modo que alternativas
  acima do restante são rejeitadas com motivo;
- quando a seleção não tem alternativa por orçamento ou a transação de reserva
  rejeita por orçamento, o Orchestrator persiste a decisão, bloqueia o Run via
  `updateRunStatus` (`status: blocked`, `error` com motivo sanitizado,
  `result.reason: budget-exhausted | budget-insufficient` e detalhe dos
  escopos), grava `budget.blocked`, finaliza o contexto terminal e publica o
  bloqueio quando aplicável;
- o `permit` responde `{ blocked: true, reason, error, budget, selection? }`
  em HTTP 200; o Runner reconhece a resposta bloqueada e encerra sem iniciar
  novo processo do Harness. O bloqueio é terminal; resposta humana posterior
  cria nova execução com identidade própria.

Eventos de auditoria (`budget.configured`, `budget.checked`, `budget.reserved`
e `budget.blocked`) carregam apenas escopo, identificador, valores, spec,
motivo e resultado, nunca prompt, raciocínio ou segredos.

## Contrato HTTP e CLI

- `POST /api/budgets` recebe `{ scope, scopeId, limitUsd }`, valida e faz
  upsert retornando o orçamento com `limitUsd`, `reservedUsd` e
  `remainingUsd` (`201`; entrada inválida `400`, escopo inexistente `404`,
  limite abaixo do reservado `409`).
- `GET /api/budgets` lista orçamentos com filtros `scope`/`scopeId` (ou `id`),
  `projectId`, `missionId` ou `runId`; com `runId`, retorna somente os escopos
  aplicáveis ao Run (Run, projeto e Missão), na ordem Run/projeto/Missão.
- `GET /api/budgets/:scope/:scopeId` retorna o orçamento e suas reservas de
  consumo (`reservations` com tentativa, Run, spec, valor e débitos por
  escopo).
- `GET /api/runs/:id` expõe `budgets` e `budgetReservations` do Run.
- CLI: `budget set --scope run|project|mission --id ID --limit-usd N [--json]`,
  `budgets [--scope S] [--id ID] [--run RUN] [--project ID] [--mission ID]
  [--json]`, `budget show SCOPE ID [--json]`; `run show` imprime orçamentos
  aplicáveis e consumo de orçamento.

## Verificação e limites

Testes de domínio em `@software-factory/core` cobrem validação, fatos de
seleção, resolução do valor de reserva e recusa por esgotamento ou
insuficiência. Testes HTTP do Orchestrator cobrem configuração/inspeção por
API, dados para seleção, débito por tentativa, bloqueio e ausência de débito
sem processo. O piloto real com PostgreSQL, API/CLI e Runner fixture cobre
orçamentos por Run/projeto/Missão, débito e consumo visíveis, esgotamento
bloqueando sem novo processo, duas requisições simultâneas disputando a última
unidade (apenas uma avança) e falha de Harness sem débito além do limite.
Cotas compartilhadas por provedor/conta/modelo/janela (#79), custo real (#82) e
execução do Fallback por causa (#81) pertencem aos tickets seguintes.
