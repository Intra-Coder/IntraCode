# Piloto de aceite de cinco estados e publicação do veredito — ticket #44 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `ticket/44-five-state-acceptance` (base `integration/spec-8-independent-review` em `2a03ca6`)
- Comando de contrato:
  `FACTORY_PILOT_PORT=41133 FACTORY_PILOT_LOCK_PORT=41134 bun run test:pilot`
  (Orchestrator, Runners, PostgreSQL, remoto Git e fixture GitHub locais; OpenCode substituído
  pelo fixture; sem rede externa nem credenciais reais)
- Resultado: `PASS` — todos os cenários anteriores das specs #1/#2/#3/#4/#5/#6/#7 e dos tickets
  #42/#43 continuam verdes, incluindo o novo fluxo de aceite e publicação do veredito.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 532 testes
  passando (70 arquivos).

## Cobertura adicionada

- **Cinco estados do aceite**: `evaluateAcceptanceState` distingue Run encerrado
  (`run-closed`), Entrega persistida (`delivery-persisted`), Entrega integrada
  (`delivery-integrated`), Entrega aceita (`delivery-accepted`) e Entrega publicada
  (`delivery-published`), com `stateLabel` em português e `states` ordenados; integração e
  publicação aparecem definidas com `implemented: false`/`reason: "not-implemented"`, e o
  modelo implementa até Entrega aceita.
- **Entrega aceita**: exige provas `delivery`, `verification` e `review` atuais com Revisão
  independente aprovada sobre o commit e a base atuais. Verificação ausente gera
  `missing-proof` (`missingKinds` inclui `verification`); revisão ausente gera `missing-proof`
  (`review`); revisão com achados/não aprovada gera `review-not-approved` com ação `rework`;
  prova obsoleta ou divergente de base/commit gera `stale-proof` (`base-advanced`,
  `base-ref-mismatch`, `evaluated-commit-mismatch`) e exige `rework`/`new-execution`. Run não
  `succeeded` é recusado com `run-not-succeeded`.
- **Publicação do veredito no PR/Issue**: `renderReviewComment`/`parseReviewComment` geram e
  validam o comentário com marcador
  `<!-- software-factory:review run=... source=... commit=... -->`, veredito, commit SHA exato,
  base ref/commit, checksum do diferencial, revisor, verificações determinísticas, achados
  estruturados, evidências checksumadas e link de inspeção. O Orchestrator publica de forma
  idempotente na tabela `review_publications`, prefere o PR publicado cujo `commitSha` coincide
  com o commit avaliado, usa o Issue vinculado como fallback, registra
  `review.comment_published`/`review.comment_failed` no Run de revisão e no Run de origem e
  expõe `publication` em `GET /api/runs/:id/review`; retries não duplicam comentário.
- **Auditoria sem segredos**: `acceptance.granted`/`acceptance.refused` carregam
  `state`/`stateLabel`, `producer`, `reviewer`, `reworkAuthor`, `commit`, `evidence` e `audit`
  (identidades, commit/base, Run de revisão/Rework e checksums das provas/artefato de revisão);
  `review.recorded` inclui `producers`, `producer` e `reworkAuthor`; `rework.completed` inclui
  `reworkAuthor` (`role: "corrector"`), commit e evidências. Prompt, conversa e token do GitHub
  não aparecem nos eventos/artefatos.
- **API, CLI e dashboard**: `GET /api/runs/:id/proofs`, `POST /api/runs/:id/acceptance`,
  `GET /api/runs/:id`, `GET /api/runs` e `GET /api/status` mostram `acceptance` com estado,
  estados, motivos, ação e auditoria; listagem/status incluem `acceptanceEvents`. CLI mostra
  `Estado de aceite: ...` em `run show`/`run proofs`, `aceite:<rótulo>` em `runs`/`status` e o
  estado em `run accept`; dashboard tem a coluna `Aceite` com estado, motivos/ação e eventos de
  aceite.
- **Piloto #44**: após Implement→Automated review (achados)→Rework→nova Automated review
  aprovada sobre o novo commit, o veredito aprovado é publicado uma vez no PR em rascunho
  existente com referência ao `reworkCommit` exato; `POST /api/runs/:id/acceptance` concede
  Entrega aceita com auditoria do produtor (`cycleRoot`), autor do Rework (`reworkRunId`) e
  revisor independente (`nextReview.reviewRunId`), commit e evidências; CLI e dashboard mostram
  estado `Entrega aceita` e `acceptance.granted`; ao avançar `origin/dev`, as provas do Run de
  Rework e a prova `review` ficam `stale` com `proof.invalidated`, o aceite antigo é recusado
  com `stale-proof` e ação `rework`, `acceptance.refused` é registrado e CLI/API mostram
  `Entrega persistida`.

## Confirmações de resíduo

- O checkout principal do clone consumidor (`fixtureRepo`) e o clone de revisão permaneceram
  intactos; worktrees descartáveis de revisão/Rework foram removidas fora do checkout principal.
- O banco temporário e a raiz de runtime do piloto foram removidos no `finally`; nenhum
  processo do piloto permaneceu ativo; o checkout principal da sessão em
  `/Users/dev/projects/software-factory` não foi alterado.
