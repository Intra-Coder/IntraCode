# Revisão automatizada em Run novo, identidade independente e vínculo exato

O ticket #42 transforma Automated review em uma Task executada em um Run novo, sem reutilizar a
sessão do Harness nem a conversa de produção, sem permissão de escrita sobre o código revisado e
vinculada ao commit exato, base, diferencial, verificações determinísticas e evidências. A revisão
produz aprovação ou achados estruturados; a identidade do revisor é auditável e o domínio rejeita
autoaprovação. Este ADR complementa os ADRs 0003, 0005, 0025, 0028 e 0029.

## Identidade de revisão e independência

`@software-factory/core` expõe `ReviewIdentity` com `runId`, `runnerId`, `role`, `harness` e
`agent`, e `validateReviewIdentity` recusa identidades incompletas. Papéis são `producer`,
`corrector` e `reviewer`. `evaluateReviewIndependence` rejeita aprovação (`self-approval`) quando o
revisor coincide com qualquer identidade que produziu ou corrigiu o commit avaliado: mesmo Run de
origem ou mesma tupla Runner + harness + agente. O Orchestrator deriva os produtores e corretores
das evidências persistidas (`code-delivery`, linhagem de Rework e Runs do projeto cujo contrato
aponta para o mesmo commit avaliado) e reavalia a independência no momento de aceitar a revisão.

## Contrato de revisão

O artefato `review` (JSON versionado `version: 1`) contém:

- `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit`, `diff` e `diffChecksum`;
- `checks`: verificações determinísticas executadas pelo Runner (`source: "runner"`), com
  `name`, `command`, `status`, `exitCode`, `timedOut`, `outputChecksum` SHA-256 e `durationMs`;
- `evidence`: checksums SHA-256 e bytes das evidências obrigatórias `diff`, `report`,
  `run-summary`, `source-context` (pacote de contexto do Run de origem) e `source-delivery`
  (`code-delivery` do Run de origem);
- `reviewer`: identidade de revisão com papel `reviewer`;
- `verdict` (`approved` ou `findings`) e `findings` estruturados com `severity`
  (`critical`, `high`, `medium`, `low`, `info`), `file`, `line`, `description` e `evidence`;
- `bindingChecksum`: SHA-256 canônico sobre versão, origem, base, commit, diferencial,
  verificações, evidências, identidade e veredito/achados.

`createReviewArtifact`, `validateReviewArtifact`, `parseReviewArtifact`, `summarizeReview` e
`validateReviewDecision` compõem o contrato público. Aprovação exige `findings` vazio e todas as
verificações determinísticas obrigatórias aprovadas, sem timeout e com checksum; declaração
textual do Harness nunca comprova verificação. Achados exigem os campos estruturados. Revisão sem
vínculo exato (`missing-binding`), com commit/base/diferencial divergente, checksum adulterado,
verificação ausente/reprovada ou evidência faltante/corrompida é inválida.

## Novo Run, contexto novo e permissões somente leitura

Quando um Run de escrita (`implement`/`rework`) termina `succeeded` com contrato `code-delivery`
válido e pacote de contexto disponível, o Orchestrator agenda Automated review como um Run novo e
idempotente (um vínculo por Run de origem), emitindo `review.scheduled`. O prompt do novo Run é
derivado do pacote de contexto do Run de origem e dos checksums da entrega e do contexto, sem
herdar sessão ou conversa do Harness. O Runner de revisão busca o vínculo em
`GET /api/runs/:id/review`, materializa uma worktree descartável no commit avaliado (buscando o
commit do remoto quando necessário) e executa com as permissões de Task de leitura — apenas
`read`/`glob`/`grep`, sem `edit`/`write`. O Runner reexecuta as verificações determinísticas
obrigatórias da política na worktree revisada, confere que elas não alteraram o código, monta o
artefato `review` com evidências checksumadas e o persiste como artefato verificado.

## Persistência e validação no Orchestrator

A tabela `run_reviews` guarda o vínculo `review_run_id`/`source_run_id`, estado
(`scheduled`, `approved`, `findings`, `invalid`, `environment-failure`, `failed`), binding de
base/commit/diferencial, checksums do contexto e da entrega de origem, identidade do revisor,
veredito, achados, verificações, evidências, checksum do artefato e motivos de recusa. No
`status succeeded` de um Run `automated-review`, o Orchestrator valida na mesma transação:

- vínculo da revisão ao Run de origem, ao contrato `code-delivery` e ao pacote de contexto
  persistidos, com checksums coincidentes;
- contrato de revisão estrutural e `bindingChecksum`;
- checks determinísticos aprovados para aprovação;
- evidências `report`/`run-summary` do próprio Run e `source-context`/`source-delivery` do Run de
  origem com checksums verificados;
- independência do revisor contra todos os produtores/corretores conhecidos;
- resumo `result.review` coincidente com o artefato.

Aprovação ou achados válidos atualizam `run_reviews`, emitem `review.recorded` (e
`review.approved` na aprovação) no Run de revisão e no Run de origem. Revisão inválida nunca é
aceita como `succeeded`: o Run fecha `failed` com `result.reason = "review-invalid"`, motivos em
`result.reviewRejection`, `run_reviews.status = "invalid"` e evento `review.rejected`, sem prova
`review`. Uma falha de ambiente no Run de revisão é classificada como ambiente pelo ADR 0028,
marca `run_reviews.status = "environment-failure"`, preserva `findings` vazio e emite
`review.environment_failed` — nunca vira achado funcional.

## Provas, eventos, API, CLI e dashboard

As provas `review` do ADR 0029 passam a usar a base e o commit avaliado do artefato de revisão
(com evidência do próprio artefato), continuando vinculadas à base observada do projeto e
invalidáveis por avanço de base. Eventos `review.scheduled`, `review.recorded`,
`review.approved`, `review.rejected`, `review.environment_failed` e
`review.scheduling_failed` não carregam segredos nem prompt completo.

- `GET /api/runs/:id/review` e `GET /api/runs/:id` expõem o registro de revisão, identidade e
  vínculo; `GET /api/runs` e `recentRuns` de `GET /api/status` anexam `review`;
- `GET /api/runs/:id/artifacts/review` devolve o artefato verificado;
- a CLI mostra `Revisão:` em `run show`, adiciona `run review RUN_ID [--json]` e o estado em
  `runs`/`status`;
- o dashboard mostra a coluna `Revisão` com veredito/estado, identidade do revisor, commit/base,
  verificações, achados, motivos e falha de ambiente.

## Verificação

`bun run check` cobre identidade e independência (produtor, corretor, revisor), contrato de
revisão (vínculo exato, diferencial, checks determinísticos, achados estruturados, aprovação sem
checks válidos, evidências ausentes/divergentes, checksum de vínculo), permissões somente leitura e
finalização/validação de artefato no Runner, API de revisão, formatação da CLI e dashboard.
`bun run test:pilot` cobre Implement→Automated review→aprovação em Runs reais com contexto novo e
worktree removida, além de recusas de autoaprovação, commit divergente e verificação ausente, e
falha de ambiente reportada como ambiente sem achado funcional.

## Limites

Rework a partir de achados, limite de tentativas e novo ciclo foram implementados no ticket #43
([ADR 0051](0051-rework-a-partir-de-achados-delimitados.md)); modelo de cinco estados de aceite
e publicação do veredito no PR/Issue pertencem ao ticket #44; priorização de filas de
revisão/integração pertence ao ticket #45.
