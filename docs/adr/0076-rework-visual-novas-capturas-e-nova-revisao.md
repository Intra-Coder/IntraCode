# Rework de interface com novas capturas e nova revisão visual

O ticket #96 fecha o ciclo de correção visual: achados visuais delimitados de uma Revisão
visual geram uma Task Rework em Run novo que recebe o contrato de captura, produz novas
capturas originais vinculadas ao novo commit/base e dispara uma nova Revisão visual
independente em Run novo, com nova identidade de revisor e referência aprovada vigente. As
capturas e revisões anteriores permanecem auditáveis, mas ficam obsoletas e não autorizam
aceite. Este ADR complementa os ADRs 0029, 0031, 0032, 0034, 0037, 0038 e 0039.

## Domínio: achados visuais viram achados delimitados de Rework

`@software-factory/core` expõe `visualFindingsToReviewFindings` e
`mergeVisualFindingsIntoReviewDecision`:

- cada achado visual (`severity`, `referenceId`, `referenceVersion`, `device`, `scenario`,
  `deviation` e `evidence`) vira um `ReviewFinding` com `file: "visual:<cenário>"`, `line:
  null` e descrição que carrega referência/versão, dispositivo/viewport, cenário, desvio e
  evidência;
- a mesclagem preserva achados de código existentes, evita duplicatas e transforma o
  veredito em `findings` quando há achado visual, mesmo que a revisão de código tenha sido
  aprovada.

O Runner usa o mesmo mapeamento ao combinar a decisão visual com o artefato `review`; o
Orchestrator reaplica a mesclagem em `prepareReworkDecision`, de modo que achados visuais
delimitados sempre geram Rework (ou esgotam o limite configurado) sem depender de texto do
Harness.

## Rework de interface e novo vínculo de captura

Na transação de agendamento do Rework, o novo Run copia `runs.visual_capture_contract` do
Run de origem (e retries/respostas humanas de Rework preservam o contrato). O Runner já
prepara a área autorizada `visual-evidence/`, entrega o contrato ao Harness e coleta
originais e metadados; o novo commit produzido pelo Rework é o `evaluatedCommit` das novas
capturas, mantendo `baseRef`/`baseCommit` da revisão.

A resolução determinística do vínculo de evidência visual (`resolveRunVisualEvidenceBinding`
e `resolveVisualEvidenceBinding`) passa a preferir o commit validado do artefato
`code-delivery` ao `result.commitSha` do período de execução. Isso garante que, durante o
Rework, capturas e cobertura sejam validadas contra o novo commit e não contra o commit
revisado que iniciou o Rework.

## Nova revisão independente e obsolescência das provas anteriores

Quando o Rework termina `succeeded`, o Orchestrator atualiza `run_reworks` com o novo commit
e agenda a nova Revisão automatizada em Run novo pelo fluxo idempotente existente. Como o
Run de Rework carrega o contrato de captura, um novo registro `visual_reviews` é criado
(`scheduled`) e a revisão visual usa as novas capturas persistidas, a identidade de revisor
do novo Run e a versão mais recente da referência aprovada por cenário/dispositivo.

Na mesma transação de conclusão do Rework, as revisões visuais anteriores ainda `current`
do Run de origem são marcadas `stale` com motivo `evaluated-commit-mismatch`, detalhes da
mudança (`previousEvaluatedCommit`, `currentEvaluatedCommit`, `reworkRunId`),
`invalidated_at`/`invalidated_by_commit` e evento idempotente `visual-review.invalidated` nos
Runs de revisão e de origem. Veredito, achados, referências e capturas anteriores permanecem
íntegros e recuperáveis para auditoria, mas o gate de aceite as recusa e o aceite só é
concedido ao novo commit com a nova revisão visual `current` aprovada e as novas capturas
originais.

## Linhagem em API, CLI e dashboard

`lineageForRun` passa a carregar revisões visuais e evidências visuais no contexto de
linhagem:

- o passo `review` inclui `visualReview` (status, veredito, validade/motivo, referências,
  capturas e achados);
- o passo `rework` inclui `captures` produzidas pelo Run de Rework e o
  `visualCaptureContract` herdado;
- cada captura nova vira um passo `kind: "capture"` com `evidenceId`, cenário, dispositivo,
  formato, dimensões, checksum, vínculo base/commit e `role: "original"`.

`GET /api/runs/:id/lineage`, detalhe/listagem/status e `GET /api/runs/:id/rework` expõem a
sequência achado → Rework → nova captura → nova revisão; a CLI (`run lineage`, `run show`)
exibe a mesma sequência com validade, motivo, referências, capturas e checksums; o dashboard
(`Linhagem`) renderiza os mesmos passos. Eventos continuam sem segredos.

## Verificação

`bun run check` cobre o mapeamento e a mesclagem de achados visuais, o vínculo de captura de
Rework contra o novo commit, a linhagem visual em API/CLI/dashboard e a formatação da CLI.
`bun run test:pilot` cobre Implement → Revisão visual com desvio → Rework real com contrato
de captura e novas capturas originais → nova Revisão visual independente aprovada com
referência vigente → aceite do novo commit, além de confirmar que capturas e revisão
anteriores permanecem auditáveis, marcadas `stale` por `evaluated-commit-mismatch`, e não
autorizam aceite.

## Limites

Integração/publicação em produção, decisão humana e comparação pixel a pixel universal
permanecem fora desta fatia. Este ADR não altera o contrato de captura (ADR 0073), o
contrato de referência aprovada (ADR 0072) nem o formato `visual-review` (ADR 0074).
