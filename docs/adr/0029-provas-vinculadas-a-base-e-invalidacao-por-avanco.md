# Provas vinculadas à base e ao commit, e invalidação por avanço da base

O INC-14 registrava evidências presas a uma base anterior: uma entrega ou verificação
feita sobre `origin/dev` antigo continuava parecendo válida depois que a composição
mudava. Este ADR registra o contrato de prova vinculado à base e ao commit exatos, a
observação da base do projeto pelo Orchestrator e a invalidação determinística de provas
obsoletas, sempre sujeita aos ADRs 0002, 0003, 0005 e 0021.

## Contrato de prova

O domínio compartilhado (`@software-factory/core`) expõe um contrato de prova para
quatro tipos: `delivery`, `verification`, `review` e `validation`. Toda prova registra:

- `baseRef`: ref da base do projeto, por exemplo `refs/remotes/origin/dev`;
- `baseCommit`: SHA Git de 40 hex da base usada na composição;
- `evaluatedCommit`: SHA Git de 40 hex do commit efetivamente avaliado (ou da base,
  quando a execução não produz um commit novo).

`validateProofBinding` recusa prova sem Run, tipo desconhecido, ref vazia/malformada ou
SHA inválido. `compareProofToBase` compara ref e commit da prova com a base atual do
projeto e devolve os motivos ordenados `base-advanced` e `base-ref-mismatch`.
`evaluateProofReadiness` avalia a prontidão para `acceptance` ou `integration`:

- `acceptance` exige provas `delivery`, `verification` e `review` atuais, com
  Revisão independente aprovada sobre o commit atual, conforme o
  [ADR 0052](0052-modelo-aceite-cinco-estados-e-publicacao-veredito.md);
- `integration` exige `delivery`, `verification` e `validation`;
- qualquer prova persistida como obsoleta ou divergente da base atual bloqueia, com
  motivos `stale-proof`/`missing-proof`/`base-unobserved`;
- prova de commit avaliado diferente do commit esperado recebe
  `evaluated-commit-mismatch`;
- prova obsoleta de `review` exige `rework`; as demais provas obsoletas ou ausentes
  exigem `new-execution`.

O contrato cobre revisão e validação desde já; o piloto desta fatia exercita as provas
de entrega, verificação e revisão independente, e o mesmo vínculo/invalidação vale
também para as revisões produzidas em 8.1, conforme o ADR 0052.

## Persistência e criação determinística

A tabela `run_proofs` guarda por Run e tipo (`UNIQUE (run_id, kind)`): `base_ref`,
`base_commit`, `evaluated_commit`, evidências `{kind, checksum}` dos artefatos
verificados (`report`, `run-summary`, `code-delivery`, `decomposition`), `validity`
(`current` ou `stale`), `stale_reason`, `stale_details`, `invalidated_at`,
`invalidated_by_commit` e timestamps.

Quando um Run termina `succeeded` (em `updateRunStatus`, `completeTerminalRun` ou na
reconciliação de manifestos que verifica a entrega persistida), o Orchestrator cria as
provas na mesma transação. Todo Run com entrega persistida recebe `delivery` e
`verification`; Runs `automated-review` recebem também `review` e Runs
`integration-validation` recebem também `validation`. Em Tasks de escrita, o contrato
`code-delivery` persistido fornece `baseSha`/`commitSha` autoritativos; nos demais
casos o commit avaliado é o commit registrado no resultado ou a própria base. Prova sem
base conhecida não é inventada, e aceite/integração a recusam como ausente.

Cada prova criada emite `proof.recorded` com metadados fixos e chave de idempotência,
sem prompt, conteúdo de artefato ou segredos. Se a base observada já tiver avançado no
momento do registro, a prova nasce `stale` com motivo e evento `proof.invalidated`.

## Observação da base e invalidação

O Orchestrator observa a base do projeto sem alterar o checkout principal do consumidor:
para remotos configurados usa `git ls-remote <gitRemote> refs/heads/<baseBranch>`; para
fixtures locais (`gitRemote: "local"`) lê `refs/remotes/origin/<baseBranch>` no clone do
projeto. A observação acontece nas operações relevantes de reconciliação, no ciclo
periódico (`FACTORY_RECONCILE_MS`) e sob demanda em
`POST /api/projects/:id/base/check`; operações de aceite e integração forçam a
observação antes de decidir. Leituras usam um cache curto configurável por
`FACTORY_BASE_CHECK_CACHE_MS` (padrão 1000 ms).

`FactoryStore.observeProjectBase` persiste `projects.base_ref`, `base_commit` e
`base_observed_at` e, quando a base muda, invalida na mesma transação todas as provas
`current` do projeto cuja ref ou commit divirja da base observada. Cada prova recebe
`validity: "stale"`, motivo (`base-advanced` ou `base-ref-mismatch`), detalhes da base
anterior/atual e `invalidated_by_commit`, emitindo `proof.invalidated` no Run da prova.
A mudança de base também emite `project.base-advanced` como evento global; a
identidade idempotente inclui a observação anterior, então transições distintas
como A→B→A→B emitem eventos próprios. Repetir a mesma observação é idempotente:
não duplica transições, eventos nem invalidações.

## Aceite, integração e nova execução

`POST /api/runs/:id/acceptance` e `POST /api/runs/:id/integration` exigem Run
`succeeded`, base observada e provas atuais conforme o modo. A observação forçada
da base do projeto é fail-closed nessas decisões: se a observação falhar ou não
retornar commit, a decisão responde `409` com `base-unobserved`/erro de
observação, sem reutilizar a base em cache e sem registrar concessão. Quando permitidos,
respondem `200` com a decisão e registram `acceptance.granted`/`integration.granted`.
Quando recusados, respondem `409` com `accepted: false`, `reasons`, `missingKinds`,
`staleProofs` (tipo, motivos, base e commit avaliado), `requiredAction`
(`new-execution` ou `rework`) e `error`, além do evento
`acceptance.refused`/`integration.refused` com os mesmos motivos, sem duplicação em
tentativas repetidas. Uma prova obsoleta nunca é aceita silenciosamente: a entrega
antiga continua recusada e exige nova execução ou Rework sobre a base atual.

## API, CLI e dashboard

- `GET /api/runs/:id/proofs` devolve a base observada, as provas do Run e as decisões
  de `acceptance` e `integration`;
- `GET /api/projects/:id/proofs` lista as provas do projeto;
- `GET /api/runs/:id` inclui `proofs`, `acceptance` e `integration`;
- `GET /api/runs` inclui `proofs` por Run; `GET /api/status` inclui `proofs` em
  `recentRuns`;
- a CLI mostra estado de validade e motivo em `run show`, `run proofs RUN_ID`,
  `run accept RUN_ID`, `run integrate RUN_ID`, `runs` e `status`;
- o dashboard mostra a coluna `Provas` na tabela de Runs com validade e motivo da
  obsolescência.

## Verificação

`bun run check` cobre o contrato de prova (vínculo dos quatro tipos, comparação de
ref/commit, prontidão de aceite/integração, prova de revisão obsoleta exigindo Rework,
prova avaliada em commit divergente), a API do Orchestrator com base observada e
invalidação idempotente, o formatador da CLI e a renderização de validade/motivo no
dashboard. `bun run test:pilot` cobre Run real com provas `delivery`/`verification`
vinculadas à base e ao commit, avanço de `origin/dev` invalidando as provas com motivo e
eventos `project.base-advanced`/`proof.invalidated`, recusa de aceite antigo com
`acceptance.refused`, repetição idempotente de observação/recusa, exposição em
API/CLI/dashboard e novo Run sobre a base avançada com provas atuais e aceite permitido.

## Limites

A execução de Tasks de revisão independente e validação de integração ponta a ponta é
da etapa seguinte; esta decisão garante o contrato e a invalidação automática para os
tipos `review` e `validation`. Retenção e classificação de falha de ambiente pertencem
aos tickets #41 e #46.
