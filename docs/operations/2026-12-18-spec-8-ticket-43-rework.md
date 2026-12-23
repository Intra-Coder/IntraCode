# Piloto de Rework e novo ciclo de revisão — ticket #43 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `ticket/43-rework-cycle` (base `integration/spec-8-independent-review` em `4cb5999`)
- Comando de contrato:
  `FACTORY_PILOT_PORT=49620 FACTORY_PILOT_LOCK_PORT=49621 bun run test:pilot`
  (Orchestrator, Runners, PostgreSQL, remoto Git e fixture GitHub locais; OpenCode substituído
  pelo fixture; sem rede externa nem credenciais reais)
- Resultado: `PASS` — todos os cenários anteriores das specs #1/#2/#3/#4/#5/#6/#7 e do
  ticket #42 continuam verdes, incluindo o novo ciclo Implement→Automated review→achados→
  Rework→novo commit/evidências→PR em rascunho atualizado→nova Automated review aprovada e o
  limite de tentativas esgotado com bloqueio para decisão humana.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 516 testes
  passando (66 arquivos), sem exigir PostgreSQL.

## Cobertura adicionada

- Implement (seed com `report`, `run-summary`, `code-delivery` e prova de restauração
  verificada da base) termina `succeeded` e agenda Automated review; a revisão roda em Run
  novo com worktree descartável no commit exato e devolve `findings` estruturados com
  arquivo/localização, severidade, descrição e evidência.
- Os achados delimitados geram uma Task Rework em Run novo (`lineageKind = "rework"`,
  `previousRunId` = Run revisado) com o `baseRef`/`baseCommit`/`evaluatedCommit` exatos, os
  achados estruturados e `run_reworks.status = "scheduled"`; o prompt e o processo rodam em
  worktree isolada de um Runner dedicado (`cycle-runner`), fora do checkout principal.
- O Rework cria um novo commit sobre o commit revisado mantendo o contrato `code-delivery`
  vinculado à base original (`baseSha`/`commitSha`/diferencial/checks/evidências), publica
  no branch da linhagem `factory/run/<implementRunId>` e atualiza o mesmo PR em rascunho
  existente (mesmo `prNumber`, novo corpo com novo commit, diferencial, verificações, links
  de evidências do Run de Rework e tentativa `1/2`); o commit remoto verificado coincide com
  o novo commit e `dev`/`main` permanecem intactos.
- O Rework termina `succeeded` com evento `rework.completed`, `run_reworks.status =
  "completed"` e `commitSha`; uma nova Automated review roda em Run novo (`reviewRunId`
  diferente do anterior e do Rework) com identidade de revisor independente, base original e
  commit avaliado igual ao novo commit; a revisão fica `approved`, com verificações
  determinísticas aprovadas, evidências checksumadas, prova `review` `current` e worktree
  removida.
- Tentativa de limite: com `maxReworkAttempts = 1` no projeto, a segunda revisão com
  `findings` encerra o Run de revisão como `blocked` com
  `result.reason = "rework-limit-exhausted"` e `result.rework = { status: "exhausted",
  attempt: 1, maxAttempts: 1 }`, mantém `run_reviews.status = "findings"`, grava
  `run_reworks.status = "exhausted"` sem `rework_run_id`, emite `rework.exhausted` e não cria
  novo Rework nem espera dentro do Run. API, CLI e dashboard mostram o estado bloqueado, a
  tentativa esgotada e a linhagem.
- Linhagem auditável achado→Rework→commit→revisão exposta em `GET /api/runs/:id/rework`,
  `GET /api/runs/:id/lineage`, `GET /api/runs/:id`, `GET /api/runs`, `GET /api/status`,
  `GET /api/runs/:id/review`, CLI (`run show`, `run rework`, `run lineage`, `runs`,
  `status`) e dashboard (`renderRunsTable`/`renderLineageCell`).

## Confirmações de resíduo

- O checkout principal do clone consumidor (`fixtureRepo`) permaneceu intacto (`HEAD` e
  `git status --porcelain` antes/depois iguais); o clone de revisão/rework não foi alterado
  no checkout principal.
- As worktrees descartáveis de revisão e Rework foram removidas fora do checkout principal;
  o banco temporário e a raiz de runtime do piloto foram removidos no `finally`.
- O checkout principal da sessão em `/Users/dev/projects/software-factory` não foi
  alterado; as mudanças ficaram restritas à worktree `ticket/43-rework-cycle`.
