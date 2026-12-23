# Modelo de aceite de cinco estados e publicação do veredito no PR/Issue

O ticket #44 fecha o modelo de aceite da Revisão independente: o aceite passa a distinguir cinco
estados do PRD e implementa até **Entrega aceita**, exige verificações determinísticas e Revisão
independente aprovadas sobre o commit e a base atuais, publica o veredito no PR/Issue vinculado ao
commit SHA exato e registra auditoria de produtor, revisor, autor do Rework, commit e evidências.
Este ADR complementa os ADRs 0003, 0005, 0025, 0026, 0029, 0050 e 0051.

## Cinco estados do aceite

`@software-factory/core` expõe `ACCEPTANCE_STATES`, `ACCEPTANCE_STATE_LABELS`,
`ACCEPTANCE_IMPLEMENTED_STATES` e `evaluateAcceptanceState`. Os estados distintos são:

1. `run-closed` — Run encerrado: Run terminal;
2. `delivery-persisted` — Entrega persistida: Run `succeeded` com prova `delivery` persistida;
3. `delivery-integrated` — Entrega integrada: definido, não implementado nesta etapa;
4. `delivery-accepted` — Entrega aceita: verificações determinísticas e Revisão independente
   aprovadas sobre o commit atual;
5. `delivery-published` — Entrega publicada: definido, não implementado nesta etapa.

`delivery-integrated` e `delivery-published` aparecem em `states` com `implemented: false` e
`reason: "not-implemented"`; ficam definidos para a spec de preparação de integração/autonomia.
`state` é o estado alcançado mais alto entre os implementados (`delivery-accepted` quando
aprovado, senão `delivery-persisted` para entrega persistida, senão `run-closed`; nulo antes de o
Run encerrar), com `stateLabel` em português.

### Critério de Entrega aceita

O modo `acceptance` de `evaluateProofReadiness` passa a exigir provas `delivery`, `verification` e
`review`. Uma revisão só é aprovada quando o registro vinculado tem `status = "approved"` e
`verdict = "approved"`; revisão ausente gera `missing-proof` (`missingKinds` inclui `review`),
revisão com achados ou não aprovada gera `review-not-approved`, e prova de review/verificação
obsoleta, de commit divergente ou de base divergente gera `stale-proof` com
`evaluated-commit-mismatch`/`base-advanced`/`base-ref-mismatch`. Prova de review obsoleta ou
revisão com achados exige `rework`; demais recusas exigem `new-execution`. Run não `succeeded` é
recusado com `run-not-succeeded`. O Orchestrator coleta a prova `review` do Run de revisão
vinculado ao Run entregue e aplica a mesma avaliação em `POST /api/runs/:id/acceptance`,
`GET /api/runs/:id/:proofs`, `GET /api/runs/:id`, `GET /api/runs` e `GET /api/status`.

## Publicação do veredito no PR/Issue

`@software-factory/github` expõe `renderReviewComment` e `parseReviewComment`. O comentário tem
marcador `<!-- software-factory:review run=... source=... commit=... -->` e contém veredito,
status, commit avaliado completo, base ref/commit, checksum do diferencial, identidade do revisor,
verificações determinísticas, achados estruturados, evidências checksumadas e link de inspeção;
tentativa de Rework é incluída quando houver. Segredos conhecidos são redigidos e prompt/raciocínio
privado não entram no corpo.

Após um Run `automated-review` terminal válido (`approved` ou `findings`, inclusive bloqueado por
limite de tentativas), o Orchestrator publica o veredito via `publishReviewVerdict`:

- alvo preferencial é o PR publicado do Run de origem quando `run_publications.status =
  "published"` e `commitSha` coincide com o commit avaliado; caso contrário usa o Issue vinculado
  ao Run de origem (`issueRepository`/`issueNumber`); sem alvo ou com PR de commit diferente não
  publica em PR errado;
- a publicação é idempotente por `review_run_id` na tabela `review_publications` (`repository`,
  `target_type`, `target_number`, `pr_url`, `commit_sha`, `verdict`, `status`, `comment_id`,
  `error`, `updated_at`) e pode ser retomada em leitura/consulta do veredito;
- eventos `review.comment_published` e `review.comment_failed` (sanitizados, com chave de
  idempotência) são gravados no Run de revisão e no Run de origem;
- `GET /api/runs/:id/review` e o detalhe do Run expõem `publication` do veredito.

## Auditoria sem segredos nem raciocínio privado

A aceitação constrói um registro de auditoria determinístico (`buildAcceptanceAudit`) com
identidade do produtor (`runId`, `runnerId`, `role: "producer"`, `harness`, `agent`), do revisor
(`reviewer`) e do autor do Rework (`role: "corrector"`), commit avaliado, base, Run de revisão,
veredito, Run de Rework e evidências `{kind, checksum, runId}` das provas e do artefato de
revisão. O registro aparece na resposta de `POST /api/runs/:id/acceptance` e no detalhe/veredito,
e os campos `producer`, `reviewer`, `reworkAuthor`, `commit` e `evidence` são gravados em
`acceptance.granted`/`acceptance.refused` junto de `state`/`stateLabel`. Os eventos de revisão
também incluem `producers`, `producer` e `reworkAuthor` derivados da linhagem. Apenas identidades,
SHAs e checksums entram na auditoria; prompt, conversa e segredos não são copiados.

## API, CLI e dashboard

- `GET /api/runs/:id/proofs`, `POST /api/runs/:id/acceptance`, `GET /api/runs/:id`,
  `GET /api/runs`, `GET /api/status` expõem `acceptance` com `state`, `stateLabel`, `states`,
  `allowed`, `reasons`, `missingKinds`, `staleProofs`, `requiredAction` e, no aceite,
  `audit`; `GET /api/runs` e `recentRuns` incluem `acceptanceEvents` (`acceptance.granted`/
  `acceptance.refused`);
- CLI mostra `Estado de aceite: <rótulo> (<estado>) ...` em `run show` e `run proofs`, o estado
  resumido (`aceite:<rótulo>`) em `runs`/`status` e o estado na saída de `run accept`;
- dashboard adiciona a coluna `Aceite` com o estado, motivo/ação de recusa e os eventos de aceite
  correspondentes.

## Verificação

`bun run check` cobre o modelo de cinco estados e critérios de aceite no domínio, o renderizador
e parser do comentário de veredito no pacote GitHub, a publicação idempotente em PR/Issue com
fallback e sanitização, a API do Orchestrator (aceite com revisão independente/verificação,
recusas por verificação ausente, revisão ausente/não aprovada e prova obsoleta, auditoria de
identidades/commit/evidências sem segredos, estado em listagem/status), o formatador da CLI e a
célula/coluna do dashboard. `bun run test:pilot` cobre Implement→Automated review→achados→Rework→
nova revisão aprovada, publicação do veredito no PR em rascunho vinculado ao commit revisado,
Entrega aceita com auditoria em API/CLI/dashboard e recusa de prova obsoleta quando `origin/dev`
avança.

## Limites

Integração em branch de destino e publicação em ambiente pertencem à spec de preparação de
integração/autonomia; priorização de filas de revisão/integração pertence ao ticket #45.
