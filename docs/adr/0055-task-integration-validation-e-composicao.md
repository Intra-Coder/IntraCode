# Task Integration validation, composição isolada e evidência vinculada à base

O ticket #95 implementa a Task Integration validation prevista no PRD §9 e na spec #12:
um candidato aprovado é validado contra a base atual em worktree isolada quando a revisão é
aprovada ou quando `dev` avança. Qualquer conflito ou divergência invalida a evidência anterior e
exige nova validação ou Rework. Este ADR complementa os ADRs 0002, 0003, 0005, 0025, 0029, 0050,
0051 e 0052.

## Contrato de validação

`@software-factory/core` expõe `createIntegrationValidationArtifact`,
`validateIntegrationValidationArtifact`, `parseIntegrationValidationArtifact`,
`summarizeIntegrationValidation` e `integrationValidationBindingChecksum`. O artefato
`integration-validation` (versão 1) registra:

- `validationRunId`, `sourceRunId` e `reviewRunId` opcional;
- `baseRef`, `baseCommit` (base atual observada) e `evaluatedCommit` (commit aprovado);
- `sourceBaseRef`/`sourceBaseCommit` da revisão que aprovou o commit;
- `verdict` (`valid` ou `conflict`), `conflictFiles`, `composedTree` (árvore do merge limpo) e
  `alreadyIntegrated`;
- evidências checksumadas `report` e `run-summary` e `bindingChecksum` canônico.

Artefato sem vínculo exato, com veredito conflitante sem arquivos em conflito (ou vice-versa),
com evidência ausente/corrompida ou checksum adulterado é recusado. Arquivos em conflito são
caminhos relativos seguros, únicos e ordenados.

## Disparo e execução isolada

O Orchestrator agenda um Run `integration-validation` (tabela `run_validations`) quando:

- uma Automated review termina `approved` (`trigger: "approved-candidate"`): a validação
  vincula o commit aprovado à base atual observada do projeto;
- a base do projeto avança (`trigger: "base-advanced"`): a observação da base invalida as
  provas atuais (ADR 0029) e agenda nova validação para candidatos com revisão aprovada.

O agendamento é idempotente por `sourceRunId` + `baseRef`/`baseCommit`/`evaluatedCommit`:
validações ativas ou terminais `valid`/`conflict` para a mesma composição não são duplicadas.
Falhas, validações inválidas ou base avançada criam nova validação. Eventos
`validation.scheduled` (com gatilho e vínculo) são registrados no Run de validação, no Run de
origem e no Run de revisão, sem prompt, conteúdo de artefato ou segredos.

O Runner executa a Task sem invocar o Harness: cria a worktree descartável no commit base exato,
confere que os commits existem, testa a composição com um merge não commitado dentro da worktree
e restaura a worktree limpa. Conflitos são lidos do índice (`git diff --diff-filter=U`); merge
limpo registra a árvore composta; commit já ancestral da base é marcado `alreadyIntegrated`.
Nenhum comando é executado no checkout principal do consumidor.

## Evidência, conflito e invalidação

No término `succeeded`, o Orchestrator valida o artefato e as evidências persistidas na mesma
transação da transição e atualiza `run_validations` (`valid` ou `conflict`). As provas
`delivery`/`verification` do Run de validação são registradas; a prova `validation` só é criada
quando o veredito é `valid`. Conflito registra evidência consultável (`conflictFiles`,
`composedTree: null`, checksums), emite `validation.recorded`/`validation.conflict` com
`requiredAction: "rework"` e não produz prova `validation` atual.

`evaluateProofReadiness` no modo `integration` aceita fatos de validação: validação `conflict`
ou inválida/falha gera `validation-not-valid` e exige `rework`; validação de base ou commit
divergente gera `stale-proof` (`base-advanced`/`base-ref-mismatch`/`evaluated-commit-mismatch`) e
exige `new-execution` (nova validação). A observação de avanço da base continua invalidando as
provas anteriores com `proof.invalidated` e `project.base-advanced`. A operação de integração
autorizada em `dev` e a nível 3+ permanece no ticket #97; aqui o gate apenas comprova composição
atual e recusa conflito/divergência.

## API, CLI e central

- `GET /api/runs/:id/validation` devolve a validação da fonte ou do Run de validação;
- `GET /api/runs/:id/proofs`, `GET /api/runs/:id`, `GET /api/runs`, `GET /api/status` e
  `POST /api/runs/:id/integration` expõem `validation` e a decisão de integração com
  `validation-not-valid`/`rework`;
- a CLI mostra `Validação: ...` em `run show`, `run proofs` e no novo `run validation RUN_ID`;
- o dashboard adiciona a coluna `Validação` com veredito, base, commit avaliado, gatilho,
  arquivos em conflito e ação `rework`.

## Verificação

`bun run check` cobre o contrato de validação no domínio, a recusa de integração com
`validation-not-valid`/`rework`, o agendamento por candidato aprovado e por avanço da base, a
execução da composição limpa e conflitante em worktree isolada, a validação do artefato
armazenado e a renderização em CLI/dashboard. `bun run test:pilot` cobre Implement→Automated
review→Integration validation `valid` com prova e integração permitida, avanço de `dev`
invalidando a prova e agendando nova validação, segundo avanço de `dev` com conflito detectado
em worktree isolada, recusa de integração com `validation-not-valid` e `rework`, e ausência de
segredos/prompt nos eventos e artefatos.

## Limites

A execução autorizada de integração em `dev` (nível 3+), a recusa de promoção `dev`→`main` e a
transição persistida para Entrega integrada foram entregues pelo ticket #97 no
[ADR 0057](0057-integracao-em-dev-publicacao-e-autonomia.md). A central de decisões completa e as
demais operações humanas auditáveis pertencem aos tickets #89–#99.
