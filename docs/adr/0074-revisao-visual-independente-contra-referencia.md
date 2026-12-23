# Revisão visual independente contra referência aprovada e achados estruturados

O ticket #88 transforma a revisão de interface em uma Revisão automatizada executada em Run
novo, independente e somente leitura, vinculada ao commit/base avaliados, que lê as capturas
originais persistidas e a versão aprovada da referência para cada cenário/dispositivo e emite
achados estruturados. O incidente INC-16 mostrou desvios dos protótipos aprovados descobertos
tarde; a revisão visual deve apontar referência/versão, dispositivo, cenário, desvio, severidade
e evidência antes do aceite. Este ADR complementa os ADRs 0030, 0032, 0034, 0035, 0036 e 0037.

## Contrato de revisão visual

`@software-factory/core` expõe o artefato `visual-review` (`version: 1`,
`kind: "visual-review"`) com:

- vínculo exato `sourceRunId`, `baseRef`, `baseCommit` e `evaluatedCommit`;
- `reviewer` como `ReviewIdentity` com papel `reviewer` (identidade do Run de revisão, Runner,
  harness e agente);
- `references`: versões aprovadas usadas por cenário/dispositivo, com `referenceId`,
  `referenceVersion`, `projectId`, `scenario`, `device`, `source`, `sourceKind`, `format`,
  `width`, `height` e `checksum` SHA-256;
- `captures`: capturas originais persistidas vinculadas a `evidenceId`, `runId`, cenário,
  dispositivo, passos, resultado esperado/observado, formato, dimensões reais, bytes, checksum,
  base/commit e à referência (`referenceId`, `referenceVersion`, `referenceChecksum`);
- `checks`: verificações determinísticas `format`, `dimensions`, `checksum` e `binding` por
  captura, com `status` `passed`/`failed`;
- `verdict` (`approved` ou `findings`) e `findings` estruturados com `severity`
  (`critical`, `high`, `medium`, `low`, `info`), `referenceId`, `referenceVersion`,
  `referenceChecksum`, `device`, `scenario`, `deviation` e `evidence`;
- `bindingChecksum`: SHA-256 canônico sobre versão, vínculo, identidade, referências, capturas,
  verificações, veredito e achados.

`createVisualReviewArtifact`, `validateVisualReviewArtifact`, `parseVisualReviewArtifact`,
`validateVisualReviewDecision`, `summarizeVisualReview`, `redactVisualReviewFindings`,
`formatVisualReviewLine` e `formatVisualReviewFindingLine` compõem o contrato público.

A validação determinística não confia na declaração do Harness:

- revalida metadados e bytes persistidos de cada captura original com
  `validateVisualEvidence`/`validateVisualEvidenceAgainstContract`, recusando captura ausente,
  inválida, derivada, resolução reduzida, sem metadados, checksum divergente ou de outro
  commit/base;
- revalida as referências aprovadas usadas contra os bytes originais e exige a versão mais
  recente para cada cenário/dispositivo, recusando `reference-missing`/`reference-mismatch`;
- exige cobertura de todos os cenários obrigatórios do contrato de captura e as quatro
  verificações determinísticas aprovadas por captura (`checks-missing`/`checks-failed`);
- exige independência do revisor contra produtores e corretores do commit avaliado
  (`self-approval`/`identity-not-independent`);
- recusa aprovação com desvio bloqueante (`critical`/`high`), achado malformado ou apontando
  para referência/versão/dispositivo/cenário inexistente; desvios não bloqueantes podem ser
  registrados como advertência.

## Execução em Run novo e independente

Quando um Run de escrita com contrato de captura termina `succeeded` com `code-delivery` e
pacote de contexto, o Orchestrator agenda o Run `automated-review` como antes e cria também o
registro `visual_reviews` vinculado ao Run novo, com estado `scheduled`, base/commit e
`visual-review.scheduled`. O Runner de revisão recebe em `GET /api/runs/:id/review` o
`visualReviewContext` derivado do estado persistido: contrato de captura, capturas originais,
referências aprovadas mais recentes por cenário/dispositivo e referências faltantes. O Runner
busca os bytes originais pelos endpoints existentes (`/visual-evidence/:id/original` e
`/references/:id/original`), confere os checksums, materializa-os fora da worktree em
`runs/<runId>/visual-review/` e inclui no prompt do Harness os arquivos, a versão da referência,
o dispositivo, o cenário e o esquema JSON de saída. A revisão continua em Run novo, com contexto
novo e permissões somente leitura (`read`/`glob`/`grep`).

O Harness responde com o JSON de revisão contendo também `visual` (veredito e achados). O
Runner finaliza o artefato `visual-review`, valida estrutura/checks/checksum de vínculo,
redige segredos dos achados e persiste o artefato junto de `review`; desvios visuais bloqueantes
também viram achados da revisão de código para impedir aprovação incoerente. A entrega só é
aceita com ambos os artefatos verificados.

## Persistência e validação no Orchestrator

A tabela `visual_reviews` guarda `review_run_id`/`source_run_id`, projeto, estado
(`scheduled`, `approved`, `findings`, `invalid`, `environment-failure`, `failed`), base/commit,
identidade do revisor, referências usadas, capturas, verificações, veredito, achados,
checksums de vínculo/artefato, motivos de recusa e falha. Na transação de `succeeded` do Run
`automated-review`, `validateStoredVisualReviewForRun` carrega os bytes originais de
`visual_evidence_bytes` e `approved_reference_bytes`, resolve a versão vigente de cada
referência, reavalia independência com os produtores/corretores e valida o artefato com
`validateVisualReviewArtifact`. Revisão visual inválida nunca vira aprovação: o Run fecha
`failed` com `result.reason = "review-invalid"`, `visual_reviews.status = "invalid"`, motivos
em `reviewRejection` e evento `visual-review.rejected`. Falha de ambiente no Run de revisão
marca `visual_reviews.status = "environment-failure"` sem achado funcional.

Eventos `visual-review.scheduled`, `visual-review.recorded`, `visual-review.approved`,
`visual-review.findings`, `visual-review.rejected`, `visual-review.environment_failed` e
`visual-review.failed` são idempotentes e carregam apenas identificadores, vínculo, referências,
capturas, verificações e achados redigidos — nunca bytes, prompt ou segredos.

## API, CLI e dashboard

- `GET /api/runs/:id/visual-review` devolve o registro de revisão visual por Run de revisão ou
  Run de origem.
- `GET /api/runs/:id/review` inclui `visualReview` e `visualReviewContext`; detalhe, listagem e
  `/api/status` anexam `visualReview` a cada Run.
- `GET /api/runs/:id/artifacts/visual-review` devolve o artefato verificado.
- A CLI adiciona `run visual-review RUN_ID [--json]` e exibe a seção `Revisão visual:` em
  `run show`, com veredito, referências/versões, dispositivos/viewports, cenários, resolução,
  checksum, vínculo base/commit, verificações e achados.
- O dashboard mostra a coluna `Revisão visual` e detalha veredito, referência/versão,
  dispositivo, cenário, resolução, checksum, vínculo e achados, além de resumir a revisão visual
  na coluna `Revisão`.

## Verificação

`bun run check` cobre o contrato de domínio (aprovação, cobertura, verificações determinísticas,
referência/versão, achados estruturados, independência, recusas de captura ausente/inválida/
reduzida/derivada/outro commit, redação e formatação), o Runner (contexto, materialização e
checksums dos originais, prompt, parsing do JSON combinado, finalização/validação do artefato e
redação), a API do Orchestrator, a CLI e o dashboard. `bun run test:pilot` cobre aprovação de
interface em Run de revisão novo e independente com recuperação dos originais e referências,
além de desvio visual apontando referência/versão, dispositivo, cenário, severidade e evidência.

## Limites

Gate de aceite e obsolescência por mudança de base/commit/referência pertencem ao ticket #92;
Rework visual com novas capturas e nova revisão pertencem ao ticket #96. Comparação pixel a
pixel universal, OCR e modelos de visão generativos continuam fora de escopo.
