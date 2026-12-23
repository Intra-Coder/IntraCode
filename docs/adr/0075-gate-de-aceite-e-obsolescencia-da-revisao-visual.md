# Gate de aceite e obsolescência da revisão visual por base, commit ou referência

O ticket #92 fecha o gate de aceite de entregas de interface: a Aceitação não pode mais
confiar apenas nas provas de entrega, verificação e revisão de código. Ela exige uma
**Revisão visual** atual, aprovada, com cobertura dos cenários obrigatórios do contrato
de captura, capturas originais válidas e referências aprovadas vigentes. Também torna a
revisão visual obsoleta quando a base/commit do projeto ou a versão da referência
aprovada mudam, seguindo a invalidação por base do ADR 0029. Este ADR complementa os
ADRs 0029, 0032, 0034, 0036, 0037 e 0038.

## Domínio: validade e gate de aceite

`@software-factory/core` expõe:

- `VISUAL_REVIEW_VALIDITY_STATES` (`current`, `stale`) e
  `VISUAL_REVIEW_STALE_REASONS` (`base-advanced`, `base-ref-mismatch`,
  `evaluated-commit-mismatch`, `reference-version-changed`);
- `evaluateVisualReviewValidity`: compara a revisão visual persistida com a base atual
  do projeto, o commit avaliado esperado e as versões vigentes das referências
  aprovadas por cenário/dispositivo; devolve validade, motivos ordenados, motivo
  principal, mudanças de referência (`previous*`/`current*`) e referências ausentes;
- `evaluateVisualReviewAcceptance`: revalida deterministicamente a revisão visual contra
  o contrato de captura, os bytes/metadados originais persistidos, as verificações
  `format`/`dimensions`/`checksum`/`binding`, o vínculo base/commit e a versão vigente
  da referência. Devolve `allowed`, `reasons` (`missing-visual-review`,
  `visual-review-not-approved`, `visual-review-stale`,
  `visual-review-captures-invalid`, `visual-review-coverage-incomplete`,
  `visual-review-reference-mismatch`), `issues` detalhados (`missing-capture`,
  `missing-image`, `dimensions-too-small`, `dimensions-mismatch`, `checksum-mismatch`,
  `binding-mismatch`, `derivative-not-original`, `missing-field`, `contract-mismatch`,
  `checks-missing`, `checks-failed`, `reference-missing`, `stale:*`), `missingScenarios`,
  `validity`, `staleReason`, `staleReasons` e `requiredAction` (`rework` para revisão
  obsoleta ou com achados; `new-execution` para revisão ausente/inválida).

`evaluateAcceptanceState` só aplica o gate visual a entregas de interface — Runs com
contrato de captura (`visualCaptureContract`) — preservando o critério anterior para
entregas sem interface. Entrega aceita com interface exige, além das provas `delivery`,
`verification` e `review`, um gate visual permitido; recusa visual nunca autoriza
aceite, mantendo o estado em `delivery-persisted`. O campo `visualReview` da decisão
expõe o gate para API, CLI e dashboard, e eventos de aceite carregam o resumo sem
segredos.

## Persistência e invalidação

A tabela `visual_reviews` passa a guardar `validity` (`current`/`stale`),
`stale_reason`, `stale_details`, `invalidated_at` e `invalidated_by_commit`, preservando
o veredito e os achados originais para auditoria. `invalidated_by_commit` registra o commit
que causou a invalidação apenas quando ela decorre de avanço/divergência da base do projeto
ou de Rework; na invalidação por nova versão de referência o campo permanece nulo e a causa
fica explícita em `stale_details` (`invalidatedByReferenceId`, `invalidatedByReferenceVersion`,
`referenceChanges`) e no evento `visual-review.invalidated`.

- **Base/commit do projeto**: `observeProjectBaseInTransaction` invalida, na mesma
  transação e de forma idempotente, revisões visuais `current` cuja `base_ref` ou
  `base_commit` divirja da base observada, com motivo `base-advanced` ou
  `base-ref-mismatch`, detalhes da base anterior/atual e evento
  `visual-review.invalidated` nos Runs de origem e de revisão. A invalidação de provas
  (`proof.invalidated`/`project.base-advanced`) continua acontecendo junto.
- **Referência aprovada**: `recordApprovedReference`, ao criar uma nova versão para
  projeto/cenário/dispositivo, marca como `stale` com motivo `reference-version-changed`
  as revisões visuais `current` finalizadas (`approved`/`findings`) que usaram versão
  anterior daquela referência, registrando `previousReference*`/`currentReference*` e
  evento `visual-review.invalidated`. Retries idênticos continuam idempotentes e não
  invalidam.
- No aceite, o Orchestrator também compara dinamicamente a revisão com a base e as
  referências vigentes, de modo que uma transição ainda não observada nunca autoriza
  aceite.

Revisão visual obsoleta não some nem é reescrita: permanece recuperável e auditável,
mas exige nova execução ou Rework (#96) que produza novas capturas vinculadas ao novo
commit/base e nova revisão visual independente.

## API, CLI e dashboard

- `GET /api/runs/:id/visual-review`, detalhe/listagem/status incluem `validity`,
  `staleReason`, `staleDetails`, `invalidatedAt` e `invalidatedByCommit`; o gate aparece
  em `acceptance.visualReview` em `GET /api/runs/:id/proofs`, `POST
  /api/runs/:id/acceptance`, detalhe, listagem e `GET /api/status`.
- `POST /api/runs/:id/acceptance` recusa com `409`, `accepted: false`, razões visuais e
  `requiredAction`, emitindo `acceptance.refused` com o resumo do gate visual.
- A CLI mostra validade e motivo na linha da revisão visual (`run visual-review`,
  `run show`) e o resumo visual no estado de aceite (`run show`, `run proofs`,
  `run accept`); erros de aceite incluem o motivo da obsolescência.
- O dashboard mostra `validade`/`motivo` na coluna `Revisão visual` e o resumo
  `revisão visual current`/`stale (<motivo>)`/`ausente` na coluna `Aceite`.

## Verificação

`bun run check` cobre o contrato de domínio (validade por base, commit e referência;
gate visual com aceite aprovado, revisão ausente/não aprovada/obsoleta, captura
ausente/inválida/reduzida/sem metadados/derivada/de outro commit, verificações falhas,
referência ausente e integração aos cinco estados), a API do Orchestrator com contexto
visual e eventos, a formatação da CLI e as células do dashboard. `bun run test:pilot`
cobre aceite de interface com revisão visual aprovada e capturas originais, registro
de nova versão de referência marcando a revisão visual antiga como obsoleta com evento
e recusa do aceite antigo, avanço da base do projeto invalidando prova e revisão
visual com evento e recusa do aceite antigo, e exposição em API/CLI/dashboard.

## Limites

Rework visual com novas capturas e nova revisão pertence ao ticket #96. Integração,
publicação e decisão humana permanecem fora desta fatia. Este ADR não altera a captura
no Runner/Harness (ADR 0073) nem o contrato de referência aprovada (ADR 0072).
