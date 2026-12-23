# Rework a partir de achados delimitados e novo ciclo de revisão

O ticket #43 fecha o ciclo de revisão independente iniciado no ADR 0050: achados delimitados
de uma Automated review geram uma Task Rework em Run novo, com o commit/base exatos e os
achados estruturados, executada em worktree isolada. O Rework produz um novo commit e
evidências, dispara uma nova Automated review em Run novo com identidade de revisor
independente e o publicador atualiza o PR em rascunho da linhagem. O ciclo tem limite
configurável de tentativas e, ao esgotar, termina `blocked` para decisão humana sem esperar
dentro do Run. Este ADR complementa os ADRs 0003, 0005, 0013, 0025, 0026, 0029 e 0050.

## Contrato de Rework e limite de tentativas

O domínio compartilhado (`@software-factory/core`) expõe `buildReworkRequest`,
`validateReworkRequest`, `decideRework`, `resolveReworkAttemptLimit` e
`validateReworkPolicy`. Um Rework exige:

- vínculo a `reviewRunId`, `sourceRunId`, `baseRef`, `baseCommit` e `evaluatedCommit`
  (o commit revisado a corrigir), com SHAs Git de 40 hex e base diferente do commit;
- achados estruturados não vazios (severidade, arquivo/localização, descrição e evidência)
  idênticos aos do artefato `review` que produziu o veredito `findings`;
- `attempt` positivo dentro de `maxAttempts`;
- `branchOwnerRunId` válido, que identifica o Run raiz da linhagem dono do branch/PR.

A política do projeto aceita `maxReworkAttempts` inteiro positivo (padrão 2), validado na
admissão do projeto e exposto por `resolveReworkAttemptLimit`. `decideRework` devolve `none`
para aprovação, `schedule` com a próxima tentativa quando o veredito é `findings` e ainda há
limite, e `exhausted` quando a próxima tentativa ultrapassaria o limite.

## Agendamento atômico, persistência e bloqueio no limite

A tabela `run_reworks` guarda uma decisão por Run de revisão (`review_run_id` único):
`source_run_id`, `rework_run_id` (nulo quando esgotado), `project_id`, `status`
(`scheduled`, `completed`, `blocked`, `failed`, `exhausted`), `attempt`, `max_attempts`,
`base_ref`, `base_commit`, `evaluated_commit`, `findings`, `branch_owner_run_id`,
`commit_sha` e timestamps.

Na mesma transação que valida uma Automated review `succeeded`, o Orchestrator:
- aprovação: não cria Rework;
- `findings` com tentativa disponível: cria o Run `rework` `queued` (linhagem
  `previous_run_id` = Run revisado, `lineage_kind = "rework"`) com prompt derivado dos
  achados delimitados e do vínculo exato, copia a prova de restauração verificada da mesma
  base quando existir na linhagem e grava `run_reworks.status = "scheduled"`, emitindo
  `rework.scheduled` no novo Run, na revisão e na origem;
- `findings` no limite: mantém o Run de revisão válido como `findings` em `run_reviews`, mas
  fecha o Run de revisão como `blocked` com `result.reason = "rework-limit-exhausted"` e
  `result.rework = { status: "exhausted", attempt, maxAttempts }`, grava
  `run_reworks.status = "exhausted"` sem `rework_run_id` e emite `rework.exhausted` — nenhum
  novo Run é criado e não há espera dentro do Run.

O Rework executa em worktree isolada criado no `evaluatedCommit` revisado; o contrato
`code-delivery` mantém `baseSha` na base exata da revisão e o diferencial `base..novo
commit`, exigindo alteração real além do commit revisado. Ao terminar `succeeded`, o Run de
Rework atualiza `run_reworks.status = "completed"` com `commit_sha` e emite
`rework.completed` (falha ou bloqueio atualizam o estado e emitem eventos correspondentes).
O Orchestrator agenda então uma nova Automated review pelo mesmo fluxo idempotente do
ADR 0050, em Run novo e com identidade de revisor independente de produtor e corretor.

## Publicação no PR em rascunho da linhagem

`evaluatePublicationPolicy` aceita `branchOwnerRunId` (padrão: o próprio Run) e exige o
branch próprio do Run raiz da linhagem. `run_publications` ganha `branch_owner_run_id` e o
índice único por `(repository, branch)` é substituído por validação de linhagem: apenas um
Run `rework` vinculado em `run_reworks` pode publicar no branch do seu `branchOwnerRunId`,
e branches de linhagens distintas continuam em conflito. O publicador do Rework envia o
novo commit no branch raiz (fast-forward sobre o commit anterior), atualiza o mesmo PR em
rascunho encontrado pelo head e reescreve o corpo com o novo commit, diferencial,
verificações, links de evidências do novo Run e a tentativa de Rework. A verificação de
persistência para limpeza aceita o branch próprio da linhagem.

## Linhagem auditável em API, CLI e dashboard

- `GET /api/runs/:id/rework` devolve o registro de Rework da revisão, do Run de Rework ou
  da origem (com publicação e linhagem); `GET /api/runs/:id/lineage` devolve os passos
  ordenados `review` (achados/veredito/identidade) → `rework` (tentativa/limite/commit/
  publicação) → próxima `review` e o uso do limite (`used`/`max`/`exhausted`);
- `GET /api/runs/:id`, `GET /api/runs`, `GET /api/status` (recentRuns) e
  `GET /api/runs/:id/review` incluem `rework` e `lineage`;
- a CLI mostra `Rework:` e `Linhagem:` em `run show`, expõe `run rework RUN_ID [--json]` e
  `run lineage RUN_ID [--json]` e resume a linhagem em `runs`/`status`;
- o dashboard adiciona a coluna `Linhagem` com revisão/achados → Rework/tentativa/commit/PR
  → revisão.
- o comando `project add` aceita `--max-rework-attempts N` e `POST /api/projects` valida a
  política `maxReworkAttempts`.

## Verificação

`bun run check` cobre o contrato de Rework (vínculo exato, achados delimitados, limite
configurável, decisão schedule/none/exhausted), publicação no branch da linhagem, render do
PR de Rework, publicação integrada do Orchestrator, API de rework/linhagem, formatação da
CLI e renderização no dashboard. `bun run test:pilot` cobre Implement→Automated
review→achados→Rework em worktree isolada→novo commit/evidências→publicação no PR em
rascunho existente→nova Automated review aprovada, além do limite de tentativas atingido
terminando `blocked` para decisão humana sem criar novo Rework.
