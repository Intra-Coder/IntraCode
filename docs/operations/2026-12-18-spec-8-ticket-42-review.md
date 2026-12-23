# Piloto de Automated review — ticket #42 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `ticket/42-automated-review` (base `integration/spec-8-independent-review` em `8dc22f1`)
- Comando de contrato:
  `FACTORY_PILOT_PORT=36310 FACTORY_PILOT_LOCK_PORT=36311 bun run test:pilot`
  (Orchestrator, Runner e PostgreSQL locais; OpenCode substituído pelo fixture)
- Resultado: `PASS` — todos os cenários anteriores das specs #1/#2/#3/#4/#5/#6,
  reconciliação distribuída, provas, reatribuição e classificação de falha continuam verdes,
  incluindo o novo fluxo de revisão automatizada.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 501 testes
  passando (63 arquivos), sem exigir PostgreSQL.

## Cobertura adicionada

- Implement (seed com artefatos `report`, `run-summary` e `code-delivery` verificados)
  termina `succeeded` e agenda Automated review de forma idempotente em Run novo
  (`review.scheduled`) com prompt derivado do pacote de contexto e dos checksums da entrega e do
  contexto de origem.
- O Runner dedicado de revisão (`capabilities.tasks = ["automated-review"]`) reivindica o Run,
  materializa worktree descartável no commit avaliado, executa somente leitura, reexecuta a
  verificação determinística obrigatória (`test -f implemented.txt`), gera o artefato `review`
  vinculado a base ref/commit, commit avaliado, diferencial e evidências checksumadas e termina
  `succeeded`.
- A revisão fica `approved` com identidade de revisão (Run, Runner, papel `reviewer`,
  harness e agente/modelo), base/commit avaliado/diferencial/checks/evidências, evento
  `review.recorded` e `review.approved`, prova `review` `current` vinculada à base e ao commit
  avaliado e worktree removida; o pacote de contexto do Run de revisão tem checksum novo e
  diferente do contexto de origem.
- Eventos, `GET /api/runs/:id/review` (por Run de revisão ou de origem), `GET /api/runs/:id`,
  `GET /api/runs`, `GET /api/status`, `GET /api/runs/:id/artifacts/review`, CLI
  (`run show`, `run show --json`, `run review [--json]`), `runs`/`status` e dashboard
  (`renderRunsTable`/`renderReviewCell`) expõem revisão, identidade e vínculo.
- Autoaprovação: artefato de revisão cuja identidade de revisor coincide com o produtor
  (Runner/agente/harness) é rejeitado na transação de `succeeded`, fecha o Run como `failed` com
  `result.reason = "review-invalid"` e motivo `self-approval`, grava `run_reviews.status = "invalid"`
  e evento `review.rejected`, sem prova `review`.
- Commit divergente: artefato com `evaluatedCommit` diferente do vínculo da revisão é recusado com
  `evaluated-commit-mismatch`; verificação obrigatória ausente é recusada com `checks-missing`.
- Falha de ambiente durante a revisão (estágio de pressão no período) é classificada como
  `environment`, marca `run_reviews.status = "environment-failure"` com `findings` vazio e evento
  `review.environment_failed`, sem artefato `review` nem achado funcional.

## Confirmações de resíduo

- O checkout principal do clone consumidor (`fixtureRepo`) permaneceu intacto (`HEAD` e
  `git status --porcelain` antes/depois iguais).
- A worktree descartável do Run de revisão foi removida fora do checkout principal.
- Bancos temporários e raiz de runtime do piloto foram removidos no `finally`; nenhum listener
  permaneceu nas portas usadas pelo piloto.
- O checkout principal da sessão em `/Users/dev/projects/software-factory` não foi alterado;
  as mudanças ficaram restritas à worktree `ticket/42-automated-review`.
