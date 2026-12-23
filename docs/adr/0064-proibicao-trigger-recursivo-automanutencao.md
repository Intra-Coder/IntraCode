# Proibição de Trigger recursivo de automanutenção

O ticket #54 completa a política de automanutenção da spec 0.5: o
Orchestrator registra origem e linhagem de Triggers e Runs (manuais,
de decisão humana e de automação) e recusa qualquer novo Trigger de
automanutenção derivado de um Run que alterou a própria IntraCode ou de uma
cadeia que já contém automanutenção. A recusa é auditável, sem segredos nem
raciocínio privado, e não cria Run nem runtime. Este ADR complementa os ADRs
0003, 0034, 0036 e 0063.

## Contrato de origem e linhagem

`@software-factory/core` passa a expor o contrato versionado
(`TRIGGER_LINEAGE_VERSION = 1`):

- `TriggerOrigin` registra `kind` (`github`, `manual`, `human-decision` ou
  `automation`), `source` (por exemplo `manual-create`,
  `blocked-run-response`, `automated-review-schedule`, `rework-schedule` ou
  `integration-validation-schedule`), ator/superfície, `operationId`,
  `decisionId`, Run/Trigger de origem, repositório, Task e a marca
  `selfMaintenance`. Textos são sanitizados por `redactSensitiveText`.
- `TriggerLineage` registra a cadeia ordenada de nós `trigger` e `run`, com
  `rootTriggerId`, `rootRunId`, `parentTriggerId`, `parentRunId`, Run/Trigger
  de origem, profundidade, `selfMaintenance` e `selfMaintenanceRunIds`.
- `buildTriggerOrigin`, `buildTriggerLineage` e `buildRunLineage` normalizam e
  redigem a origem/linhagem de triggers e Runs, incluindo Runs derivados de
  decisões humanas (resposta a bloqueio, retry) e de automação (revisão
  automatizada, Rework, validação de integração e disparos diretos).
- `evaluateTriggerRecursion` avalia um Trigger pretendido contra o projeto
  consumidor e a linhagem do Run/Trigger de origem. A identificação de
  automanutenção continua sendo pela identidade do projeto e
  `policy.selfMaintenance`, independente da Task (ADR 0063).

## Regra de recusa e auditoria

Um Trigger é recusado com motivo determinístico
`recursive-self-maintenance-trigger` quando o projeto de destino é a própria
IntraCode (por identidade de repositório ou política) e o Run/Trigger de origem
é uma mudança da IntraCode ou pertence a uma linhagem que já contém Run de
automanutenção. A regra vale para Triggers derivados de decisões humanas e de
automação:

- `POST /api/triggers` (e CLI `trigger create`) recusa com `403` e operação
  `create-trigger` bloqueada, cujo check `prohibition` registra o motivo, a
  origem e a linhagem; nenhum Trigger, Run ou runtime é criado. O evento
  `trigger.rejected` é gravado no Run de origem (ou sem Run quando manual) com
  `origin`, `lineage`, `reason` e `result.runId: null`/`runtimeCreated: false`.
- `POST /api/runs/:id/respond` e `POST /api/runs/:id/requeue` recusam com
  `409`, registram `trigger.rejected` no Run de origem e não criam novo Run,
  Trigger ou runtime. Respostas derivadas de Run comum continuam aceitas e
  persistem origem/linhagem `human-decision`.
- O intake GitHub de resposta humana aplica a mesma regra e devolve
  `ignored` com o motivo, sem criar Trigger nem Run.
- Movimento novo da IntraCode continua possível por Trigger manual **sem** Run
  de origem (trabalho novo não é derivação recursiva). Revisão automatizada,
  Rework e validação de integração do mesmo ciclo não são Triggers novos de
  automanutenção e continuam sendo agendados como hoje.

A persistência usa `triggers.origin`/`triggers.lineage` e
`runs.origin`/`runs.lineage` (`jsonb`), preenchidos em todas as rotas de
criação: Trigger manual/estruturado, evento GitHub, resposta humana, retry,
Run direto, revisão automatizada, Rework e validação de integração. `GET
/api/triggers`, o detalhe/listagem/status de Runs, `GET /api/status`,
`GET /api/operations/:id`, CLI `triggers` e dashboard expõem a origem, a
linhagem e os eventos `trigger.rejected`. Segredos conhecidos e chaves de
raciocínio privado são removidos pela sanitização de operações e eventos
(`sanitizeOperationValue`, `validateOperationAudit`).

## Verificação

`bun run check` cobre: origem/linhagem sanitizadas para manual, decisão humana
e automação; marcação de Runs da IntraCode como automanutenção; recusa de Trigger
derivado de Run de mudança da IntraCode e de cadeia recursiva; permissão de
trabalho manual novo e de derivação em projeto consumidor; persistência e
auditoria da recusa sem Run/Trigger/runtime; recusa de resposta humana e retry
em Run da IntraCode; ausência de segredos e raciocínio privado. `bun run
test:pilot` cobre tentativa recursiva recusada em projeto da própria IntraCode
sem novo Run/Trigger, origem/linhagem persistidas no Run de origem, Trigger
manual novo registrado com linhagem de automanutenção e segunda derivação
recusada como cadeia recursiva, com paridade API/CLI/dashboard.

## Limites

Propostas Retro/Ratchet, custos e métricas pertencem aos tickets #47–#58. A
integração autorizada em `dev` permanece no ticket #97; publicação e
autenticação/RBAC/MCP ficam fora deste ADR. Um Trigger manual novo para a
IntraCode continua sujeito à aprovação humana explícita e à Revisão independente
obrigatórias do ADR 0063 antes de qualquer integração.
