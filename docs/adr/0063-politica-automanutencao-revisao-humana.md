# Política de automanutenção: revisão humana obrigatória

O ticket #53 implementa a política de automanutenção da spec 0.5: mudanças na
própria IntraCode são identificadas pelo projeto consumidor e pela política de
automanutenção, exigem aprovação humana explícita antes de qualquer integração e
mantêm a Revisão independente obrigatória. A aprovação humana nunca substitui a
revisão independente, e a auditoria registra origem, decisão humana e resultado
sem segredos nem raciocínio privado. Este ADR complementa os ADRs 0003, 0013,
0025, 0034 e 0036; a proibição de Trigger recursivo de automanutenção é tratada
no ticket #54.

## Identificação pelo projeto consumidor e pela política

`@software-factory/core` expõe o contrato versionado
(`SELF_MAINTENANCE_POLICY_VERSION = 1`):

- `resolveSelfMaintenancePolicy(policy)` normaliza a seção
  `policy.selfMaintenance` do projeto consumidor. Ela pode ser `true` (marca o
  projeto como a própria IntraCode), ou um objeto `{ enabled?, repositories? }`.
  `repositories` adiciona identidades do repositório da IntraCode; por padrão
  `Intra-Coder/IntraCode` e o nome `software-factory` são sempre
  reconhecidos. `enabled: false` não desliga a proteção de identidades
  reconhecidas.
- `validateSelfMaintenancePolicy(policy)` recusa formato inválido e qualquer
  tentativa de desligar regras estruturais: `requireHumanApproval` e
  `prohibitRecursiveTriggers` só podem ser `true`, e `version` deve ser `1`.
  A política é validada no cadastro de projeto (`POST /api/projects` e CLI
  `project add --self-maintenance` / `--self-maintenance-repo`).
- `identifySelfMaintenanceChange({ project, task, runId, baseRef, baseCommit,
  evaluatedCommit })` compara as identidades do projeto consumidor (`gitRemote`,
  `repoPath`, `name`, `id`) com os repositórios da IntraCode e com
  `selfMaintenance.enabled`. A Task é registrada apenas em `origin.task` e nunca
  participa da decisão: qualquer Task que produza uma mudança no repositório da
  IntraCode é identificada como automanutenção.
- O `origin` auditável contém `projectId`, `repository` sanitizado, `task`,
  `runId`, `baseRef`, `baseCommit`, `evaluatedCommit`, `matchedBy`
  (`policy-enabled`, `policy-repository` ou `factory-repository`) e
  `policyVersion`. Credenciais e segredos conhecidos são redigidos.

O estado de automanutenção de um Run é derivado do estado persistido, sem nova
tabela: projeto, Run, revisão vinculada, provas, publicação e registros
`operations` do tipo `approve-decision`/`reject-decision`.

## Aprovação humana explícita e Revisão independente obrigatória

`evaluateSelfMaintenanceGate` recebe o projeto consumidor, o Run, o commit
entregue, os fatos da Revisão independente e as decisões humanas persistidas.
Para mudanças na IntraCode, o gate exige as duas condições:

1. **Aprovação humana explícita**: uma operação `approve-decision` aceita, com
   ator humano identificado e motivo, vinculada à decisão determinística
   `self-maintenance:<runId>:<evaluatedCommit>`. O `decisionId` e o
   `evaluatedCommit` vinculam aprovação, Run e commit exatos; um novo commit
   exige nova aprovação. `reject-decision` aceita registra rejeição com motivo e
   bloqueia a integração (`human-approval-rejected`). Quando há mais de uma
   decisão aceita para a mesma `decisionId`, prevalece a mais recente por
   `createdAt`/`operationId`. Recomendações de modelo/classificador são apenas
   auditoria e nunca autorizam efeito (ADR 0003).
2. **Revisão independente aprovada**: `status: "approved"` e
   `verdict: "approved"`, com `evaluatedCommit` igual ao commit avaliado e prova
   `review` atual na base observada (`proofCurrent`). Ausência, veredito de
   achados, commit divergente ou prova obsoleta recusam a integração com
   `independent-review-required`; aprovação humana não substitui a Revisão
   independente.

O gate devolve `required`, `allowed`, `reasons`
(`human-approval-required`, `human-approval-rejected`,
`independent-review-required`), `requiredAction` (`human-approval`,
`new-execution` ou `rework`), `decisionId`, `origin`, `humanApproval`
(`pending`/`approved`/`rejected`, ator, operação, motivo e data) e
`independentReview` (status, veredito, vínculo e motivo). Projetos consumidores
comuns retornam `required: false`, `status: "not-required"` e não são afetados.

## Integração recusada, auditoria e superfícies

`POST /api/runs/:id/integration` combina o gate de provas existente com o gate
de automanutenção. Se o Run é uma mudança da IntraCode sem aprovação humana (ou sem
Revisão independente aprovada), a resposta é `409` com `allowed: false`,
`requiredAction` e `selfMaintenance`, os eventos `integration.refused` incluem
origem, decisão humana e motivo sanitizados, e `integration.granted` só ocorre
quando os dois portões passam. A auditoria registra também:

- operação estruturada persistida em `operations` (`kind: "approve-decision"` ou
  `"reject-decision"`) com `input.decisionId`, `input.reason`,
  `input.runId`, `input.evaluatedCommit`, `result.origin`, `result.choice`,
  `result.approved`/`result.rejected` e `result.status`;
- evento `operation.recorded` e evento `self-maintenance.decision` com origem,
  decisão humana e resultado;
- sanitização por `buildOperationAudit`/`sanitizeOperationValue`: segredos
  conhecidos e credenciais são redigidos, e campos de raciocínio privado são
  removidos recursivamente; `validateOperationAudit` valida o registro.

Superfícies compartilhadas:

- **API**: `GET /api/runs/:id/self-maintenance` lê o estado completo;
  `POST /api/runs/:id/self-maintenance/approval` (aliases `/approve` e
  `/reject`) registra a decisão humana estruturada, valida ator/motivo,
  autonomia pelo catálogo (`approve-decision` exige nível 2; `reject-decision`
  nível 1) e devolve a operação auditada; `GET /api/runs/:id` e
  `GET /api/runs/:id/proofs` incluem `selfMaintenance`; a central expõe a seção
  `selfMaintenance` e a pendência em `pendingDecisions` com tipo
  `self-maintenance-approval`.
- **CLI**: `run self-maintenance RUN_ID [--json]` consulta o estado;
  `run self-maintenance-approve|reject RUN_ID --author NOME --reason TEXTO
  [--commit SHA] [--json]` registra a decisão humana;
  `run show` imprime o estado; `decisions` resume a pendência e o estado da
  aprovação; `project add` aceita `--self-maintenance` e
  `--self-maintenance-repo`.
- **Dashboard**: a central de decisões ganhou a seção
  `Automanutenção da IntraCode` (`#self-maintenance`) com decisão, origem,
  Revisão independente, aprovação humana, status e ações, sanando HTML.

## Verificação

`bun run check` cobre: identificação independente da Task para todas as Tasks e
por repositório/política, validação da política e regras obrigatórias,
recusa sem aprovação mesmo com Revisão independente aprovada, recusa sem
Revisão independente mesmo com aprovação humana, autorização com ambos,
rejeição e decisão mais recente, vínculo por `decisionId`/commit, sanitização de
segredos e raciocínio privado, API/CLI/dashboard e central de decisões com a
pendência e o estado da aprovação. `bun run test:pilot` cria um candidato aprovado
em projeto da própria IntraCode: sem aprovação humana a integração é recusada
(`human-approval-required`) e aparece pendente na central, CLI e dashboard; a
aprovação humana via CLI persiste operação/evento sanitizados e a integração é
autorizada; um segundo candidato com aprovação humana mas sem Revisão
independente aprovada continua recusado (`independent-review-required`).

## Limites

A recusa de Trigger recursivo de automação pertence ao ticket #54. Propostas
Retro/Ratchet, custos e métricas pertencem aos tickets #47–#58. A publicação
(#98) e autenticação/RBAC/MCP (#99) permanecem fora deste ADR. O projeto
consumidor continua sempre sujeito aos demais portões de prova, autonomia,
branch e natureza.
