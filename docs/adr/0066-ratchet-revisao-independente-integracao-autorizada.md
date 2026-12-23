# Ratchet atravessa revisão independente e integração autorizada em dev

O ticket #58 fecha o fluxo de manutenção da spec 0.5: o PR pequeno produzido
pela Task Ratchet atravessa Automated review, Revisão independente e
Integration validation pelos mesmos contratos do restante do produto, e só é
integrado em `dev` pela operação `authorize-integration` com autonomia efetiva
nível 3 ou superior, confirmação humana estruturada e evidências atuais de
revisão aprovada e validação. Abaixo do nível 3 a integração não acontece e o
impedimento fica registrado na auditoria. Este ADR complementa os ADRs 0003,
0013, 0025, 0026, 0029, 0047, 0048, 0050, 0054, 0055, 0057 e 0063.

## Reutilização dos contratos normais

A Task Ratchet continua sendo uma Task de escrita normal (`WRITE_TASKS`
inclui `ratchet`): o Run produz `code-delivery` vinculado ao commit/base
exatos, publica o PR pequeno pelo publicador isolado e, ao terminar
`succeeded`, agenda Automated review como um Run novo com contexto derivado do
pacote de contexto e das evidências persistidas (`ensureReviewScheduled`). A
revisão executa com permissões somente leitura, valida identidade
independente contra produtores/corretores (incluindo Runs `ratchet` anteriores
do mesmo commit) e grava o contrato `review`, a prova `review` e os eventos
`review.scheduled`/`review.recorded`/`review.approved`/`review.rejected`.

Somente uma revisão aprovada agenda Integration validation
(`ensureIntegrationValidationScheduled`), que registra a composição contra a
base observada, grava a prova `validation` atual e mantém o vínculo
`baseRef`/`baseCommit`/`evaluatedCommit`. O PR do Ratchet não possui caminho
privilegiado nem gate alternativo: usa a operação estruturada
`authorize-integration` do ADR 0057, com confirmação humana, execução em
workspace isolado, merge `--no-ff`, push verificado, registro em
`run_integrations` e transição para Entrega integrada.

## Evidência de revisão aprovada no gate de integração

`evaluateProofReadiness` aceita `requireReviewProof: true` no modo
`integration` para Runs de escrita. Nesse modo, além das provas `delivery`,
`verification` e `validation`, o gate exige a prova `review` atual vinculada
ao commit/base avaliados e a fatos de revisão `approved`/`approved` para o
mesmo commit. Revisão ausente ou prova ausente resulta em `missing-proof`
(ação `new-execution`), revisão com achados resulta em `review-not-approved`
(ação `rework`) e prova obsoleta ou de commit/base divergente resulta em
`stale-proof`. Os endpoints de integração, `GET /api/runs/:id/proofs`,
`GET /api/runs/:id/integration`, detalhe/listagem de Runs e `GET /api/status`
calculam a mesma decisão com `linkedReview` e as provas da revisão.

A auditoria da operação e os eventos de integração incluem `reviewRunId`,
`reviewStatus`, `reviewVerdict`, `validationRunId`, o resumo sanitizado da
revisão e o commit integrado (`integration.granted`/`integration.recorded`,
`operation.recorded`). Tudo passa por `buildOperationAudit` e
`sanitizeOperationValue`: segredos conhecidos são redigidos e raciocínio
privado de recomendação/modelo não entra na auditoria, nos eventos nem nas
respostas.

## Níveis inferiores não contornam revisão

Em nível 0, 1 ou 2 (ou com override de branch/natureza que reduza a autonomia
efetiva), `authorize-integration` continua bloqueada pela política de
autonomia nível 3. Quando a revisão aprovada e a validação atual existem, a
operação bloqueada registra `prepared: true`, `integrated: false`,
`requiredAutonomy: 3`, `effectiveAutonomy` e os `reviewRunId`/`validationRunId`
na auditoria e em `integration.refused`, sem gravar `run_integrations`, sem
emitir `integration.granted` e sem tocar no remoto. A revisão independente
continua obrigatória mesmo que o projeto esteja abaixo do nível 3.

Quando o projeto consumidor é a própria IntraCode, a política de automanutenção
do ADR 0063 continua exigindo aprovação humana explícita além da revisão
independente; este ticket não altera esse portão.

## Verificação

- **Domínio (`packages/core`)**: `packages/core/tests/proofs.test.ts` cobre a
  exigência de prova/fatos de revisão aprovada no modo integração (ausente,
  achados, obsoleta e válida). `packages/core/tests/ratchet.test.ts` cobre a
  Task Ratchet atravessando o gate de integração: evidência atual aceita em
  nível 3, bloqueio em nível 2 por autonomia insuficiente (`requiredAutonomy:
  3`, `effectiveAutonomy: 2`) e bloqueio em nível 3 sem revisão aprovada atua.
- **Orchestrator**: `apps/orchestrator/src/integration.test.ts` cobre o
  candidato `ratchet` recusado em nível 2 com impedimento auditado, recusado
  em nível 3 sem prova de revisão ou com achados, e integrado em nível 3 com
  merge no remote, `run_integrations`, evento `integration.granted` e auditoria
  sanitizada (`reviewRunId`, `validationRunId`, segredos e raciocínio privado
  ausentes). `bun run check` permanece verde.
- **Piloto (`bun run test:pilot`, `apps/runner/src/pilot-ratchet.ts`)**: o PR
  pequeno real do Ratchet atravessa Automated review aprovada, Integration
  validation `valid`, recusa em nível 2 com `prepared: true` e operação
  bloqueada, e integração autorizada em nível 3 mesclando o commit em `dev` no
  remoto dedicado; a linha em `run_integrations`, os eventos de revisão,
  validação, autorização e integração e a auditoria persistem sem segredos nem
  raciocínio privado, o checkout principal permanece intacto e as provas
  anteriores são invalidadas pelo avanço da base.

## Limites

A promoção `dev`→`main` continua sempre recusada pela IntraCode e a publicação
em ambiente autorizado permanece nível 4 (ADR 0061). O fluxo de achados de
revisão do Ratchet reutiliza o contrato de Rework do ADR 0051; nenhum bypass
de revisão ou de autorização é introduzido para reduzir dívida.
