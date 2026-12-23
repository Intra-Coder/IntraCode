# Cotas compartilhadas por provedor, conta, modelo e janela

O ticket #79 exige que cotas de provedor sejam estado compartilhado no
Orchestrator, indexadas por provedor, conta, modelo e janela — nunca por
Runner —, com reinício determinístico de janela, verificadas e debitadas na
mesma transação de reserva de tentativa do orçamento, visíveis em API/CLI e
reconhecidas por qualquer Runner/máquina sem repetir o provedor esgotado. Este
ADR registra o índice, a transação, o contrato HTTP/CLI e a auditoria, sujeito
aos ADRs 0003, 0005, 0036, 0038 e 0040.

## Persistência e índice

A cota vive no PostgreSQL do Orchestrator, sem coluna ou chave de Runner:

- `quotas`: uma linha por `(provider, account, model, quota_window)`, com
  `limit_units`, `used_units`, `window_started_at`, `window_resets_at`,
  `created_at` e `updated_at`. `quota_window` é a coluna persistida (o nome
  `window` é reservado no PostgreSQL) e corresponde ao campo público `window`;
  os valores fechados são `hour`, `day`, `week` e `month`.
- `provider` é obrigatório; `account` e `model` aceitam `*` como curinga e
  normalizam vazio/ausente para `*`. O campo `model` guarda o nome do modelo
  (sem provedor nem esforço). A conta específica só deixa de casar com um
  candidato quando o catálogo declara outra conta; quando o catálogo não
  declara conta, a cota específica casa de forma conservadora, como já ocorre
  nos fatos de seleção do ADR 0038.
- `quota_reservations`: uma linha por tentativa debitada, com `run_id`,
  `project_id`, `mission_id`, `attempt`, `runner_id` (apenas auditoria do
  chamador), `spec`, `units` e `created_at`.
- `quota_debits`: uma linha por cota debitada na reserva (`reservation_id`,
  `provider`, `account`, `model`, `quota_window`, `units`,
  `used_before_units`, `used_after_units`, `window_started_at`,
  `window_resets_at`), permitindo auditar consumo mesmo quando mais de uma
  cota casa com o mesmo spec (por exemplo modelo específico e curinga).

A configuração faz upsert e grava `quota.configured` com provedor, conta,
modelo, janela, limite, limite anterior, usado e limites da janela; nenhum
segredo ou prompt entra no registro. O limite não pode ficar abaixo do usado
na janela vigente (`409`) e a entrada inválida ou contendo segredo conhecido é
recusada (`400`).

## Reinício determinístico de janela

`quotaWindowBounds(window, now)` (`@software-factory/core`) calcula fronteiras
fixas em UTC a partir do relógio: `hour` no início da hora, `day` às 00:00,
`week` às segundas-feiras 00:00 e `month` no primeiro dia do mês. Toda leitura,
configuração e reserva avalia a janela vigente para `now`: quando
`window_started_at` persistido diverge do início calculado, o usado é tratado
como zero e a reserva grava a nova janela com `used_units` debitado a partir de
zero. O reinício é portanto função determinística do tempo, não de estado local
do Runner, de contador em memória nem de troca de máquina.

## Reserva transacional de orçamento e cota

`reserveAttempt` continua sendo a única porta de admissão de tentativa e
mantém o advisory lock de autoridade e a transação única:

1. trava o Run, as linhas de `budgets` aplicáveis e as linhas de `quotas` que
   casam com provedor/modelo/conta do spec escolhido (`FOR UPDATE`);
2. avalia orçamento (`evaluateAttemptBudgetReservation`) e cota
   (`evaluateAttemptQuotaReservation`) antes de qualquer débito; cada cota
   casada precisa ter ao menos uma unidade livre (`units = 1` por tentativa);
3. registra `budget.checked` e `quota.checked` com o resultado da avaliação;
4. se o orçamento rejeitar, confirma apenas a auditoria da checagem e devolve
   rejeição `budget` sem debitar orçamento, cota nem registrar tentativa; se a
   cota rejeitar (mesmo com orçamento suficiente), confirma apenas a auditoria
   e devolve rejeição `quota` sem debitar orçamento, cota nem registrar
   tentativa;
5. se ambos permitem, debita todos os escopos de orçamento e todas as cotas
   casadas, insere `budget_reservations`/`budget_debits` e
   `quota_reservations`/`quota_debits`, grava `budget.reserved` e
   `quota.reserved`, e só então acrescenta a tentativa em `runs.attempts` com
   `model.attempt` e `selection.decided` no mesmo commit.

Como as linhas de cota são travadas e a checagem/débito/registro da tentativa
compartilham a transação, tentativas simultâneas de Runners diferentes
disputando a última unidade são serializadas: apenas uma reserva avança e a
outra recebe rejeição de cota. Falha do Harness não debita além do limite.

## Seleção de alternativa e bloqueio sem novo processo

O `permit` carrega as cotas atuais para os fatos `SelectionQuotaFacts` de
`selectExecution`: candidatos de provedor/modelo/conta em cota esgotada são
rejeitados com fonte `quota` e motivo legível, e a seleção escolhe a próxima
alternativa autorizada pela política — sem repetir o provedor esgotado. Sem
alternativa elegível, ou quando a transação de reserva rejeita por cota, o
Orchestrator bloqueia o Run via `updateRunStatus` (`status: blocked`, `error`
sanitizado, `result.reason: quota-exhausted` e detalhe `quota` com as cotas
avaliadas), grava `quota.checked`/`quota.blocked`, finaliza o contexto terminal
e publica o bloqueio quando aplicável.

Na confirmação em duas fases (`confirm: true`), o Orchestrator verifica se
todos os `allowedModels` da política estão cobertos por cotas esgotadas na
janela vigente (`evaluatePolicyQuotaAvailability`): nesse caso bloqueia o Run
antes de runtime, worktree, `opencode models` ou processo do Harness. Se houver
algum modelo autorizado disponível, a confirmação prossegue e a seleção no
`permit` escolhe entre as alternativas autorizadas. O orçamento esgotado
continua tendo precedência de bloqueio quando ambos estão esgotados.

Eventos (`quota.configured`, `quota.checked`, `quota.reserved`,
`quota.blocked`) carregam provedor, conta, modelo, janela, unidades, limites,
janela e resultado, nunca prompt, raciocínio ou segredos.

## Contrato HTTP e CLI

- `POST /api/quotas` recebe `{ provider, account?, model?, window, limitUnits }`
  (curingas `*` por omissão), valida e faz upsert retornando a cota com
  `limitUnits`, `usedUnits`, `remainingUnits`, `windowStartedAt` e
  `windowResetsAt` (`201`; inválido `400`; limite abaixo do usado `409`).
- `GET /api/quotas` lista cotas com filtros `provider`, `account`, `model` e
  `window`; `GET /api/quotas/:provider/:account/:model/:window` retorna a cota
  e seu consumo (`reservations` com tentativa, Run, spec, unidades e `debits`).
- `GET /api/runs/:id` expõe `quotaReservations` do Run.
- CLI: `quota set --provider P [--account A] [--model M] --window
  hour|day|week|month --limit-units N [--json]`, `quotas [--provider P]
  [--account A] [--model M] [--window W] [--json]`, `quota show PROVIDER
  ACCOUNT MODEL WINDOW [--json]`; `run show` imprime o consumo de cotas do Run.

## Verificação e limites

Testes de domínio em `@software-factory/core` cobrem validação, fronteiras
determinísticas de janela e reinício, casamento por provedor/conta/modelo/janela
com curingas, débito de unidade, recusa por esgotamento, fatos de seleção,
disponibilidade da política e formatação. Testes HTTP do Orchestrator cobrem
configuração/inspeção, débito conjunto com orçamento, rejeição por orçamento sem
debitar cota, alternativa autorizada, bloqueio com `quota-exhausted` na
seleção e na confirmação e eventos sem segredos. O piloto real com PostgreSQL,
API/CLI e dois Runners cobre cota compartilhada entre máquinas com alternativa
e bloqueio sem repetir o provedor, reinício de janela, concorrência pela última
unidade (apenas uma reserva avança) e bloqueio na confirmação sem tentativa,
reserva ou processo, sem segredos nos eventos.

A execução do Fallback por causa trocando apenas dimensões permitidas (#81) e a
conciliação com custo/tokens reais reportados pelo Harness (#82) pertencem aos
tickets seguintes; esta fatia fornece o estado compartilhado e a reserva
transacional que eles consomem.
