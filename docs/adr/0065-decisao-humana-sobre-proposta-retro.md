# Decisão humana sobre proposta Retro

O ticket #56 completa o ciclo da Task Retro definido no
[ADR 0049](0049-contrato-de-proposta-retro.md): propostas pendentes podem ser
aceitas, rejeitadas ou arquivadas com motivo por uma única operação
estruturada, compartilhada por API, central de decisões, CLI e MCP. Somente o
aceite humano explícito materializa trabalho ligado à proposta; rejeição e
arquivamento registram o motivo e removem a proposta da fila de pendências. A
auditoria guarda entrada, ator, políticas, decisão e resultado sem segredos nem
raciocínio privado. Este ADR complementa os ADRs
[0003](0003-autoridade.md),
[0049](0049-contrato-de-proposta-retro.md),
[0054](0054-operacoes-estruturadas-autonomia-e-auditoria.md),
[0056](0056-central-de-decisoes.md),
[0058](0058-decisoes-humanas-operacoes-e-auditoria.md),
[0060](0060-comandos-em-linguagem-natural-como-operacoes-estruturadas.md),
[0062](0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md) e
[0064](0064-proibicao-trigger-recursivo-automanutencao.md).

## Operação estruturada única

`@software-factory/core` adiciona ao catálogo a operação
`decide-retro-proposal` ("Decidir proposta Retro"):

- ator humano obrigatório, com superfície `api`, `cli`, `mcp` ou `web`;
- entrada obrigatória `proposalId`, `decision` (`accept`, `reject` ou
  `archive`) e `reason` não vazio; `decision` é validado contra o conjunto
  fechado `RETRO_PROPOSAL_DECISION_ACTIONS`;
- `minimumAutonomy: 2`, natureza `control`, sem confirmação estruturada
  adicional (a própria decisão humana explícita é a confirmação), não
  irreversível; autonomia inferior bloqueia e audita sem efeito;
- `recommendation` permanece apenas no envelope, separada da escolha efetiva
  (`accept-retro-proposal`, `reject-retro-proposal` ou
  `archive-retro-proposal`), e nunca altera a decisão nem autoriza efeito.

O domínio em `packages/core/lib/retro-proposals.ts` expõe
`RETRO_PROPOSAL_DECISION_ACTIONS`, `RETRO_PROPOSAL_DECISION_STATUS`,
`validateRetroProposalDecisionInput` e `evaluateRetroProposalDecision`. A
avaliação pura exige proposta com `status: "pending"`,
`requiresHumanDecision: true` e `authorizesEffect: false`; proposta já decidida
retorna `proposal-not-pending`, proposta adulterada para autorizar efeito
retorna `invalid-proposal` e o motivo é redigido por `redactSensitiveText`.
Somente `accept` produz `RetroProposalAcceptedWork` determinístico: Task vinda
de `suggestedScope.tasks` validada contra `TASK_KINDS` (fallback `implement`),
`ticketRef`/`decisionId` `retro-proposal:<id>`, rótulo
`retro-proposal-accepted` e prompt sanitizado com problema, hipótese, métrica
esperada, custo estimado, escopo, contagem de evidências e checksum da
proposta. `reject` e `archive` devolvem `materializedWork: false` e `work: null`.
Qualquer `recommendation` recebida é ignorada pela decisão de domínio.

## Persistência transacional

`retro_proposals` ganha a coluna `decision jsonb` (com `ALTER TABLE ... ADD
COLUMN IF NOT EXISTS` para bancos existentes). O registro persistido contém
`proposalId`, `choice`, `status` (`accepted`/`rejected`/`archived`), `reason`
sanitizado, `actor`, `operationId`, `decidedAt`, `materializedWork`,
`triggerId` e `runId`; `status` e `decided_at` já existentes acompanham a
decisão.

`FactoryStore.applyRetroProposalDecision` executa tudo na mesma transação com
lock `FOR UPDATE` da proposta:

- proposta inexistente retorna `retro-proposal-not-found`; proposta fora de
  `pending` retorna `retro-proposal-not-pending` e gera operação bloqueada
  auditada sem novo efeito;
- **accept**: cria Trigger `manual` com valor `retro-proposal-accepted`,
  identidade estável `retro-proposal:<id>`, origem `human-decision` /
  `retro-proposal-accepted` com `operationId` e
  `decisionId: retro-proposal:<id>`, linhagem calculada por
  `evaluateTriggerRecursion`/`buildRunLineage` (marcando automanutenção quando
  o projeto é a própria IntraCode, sem permitir derivação recursiva) e Run
  vinculado (`ticket_ref: retro-proposal:<id>`, `trigger_id`, `origin` e
  `lineage`), classificado e sujeito ao regime de pausa de Implement; grava
  eventos `trigger.accepted`, `run.created`, `run.classified` e
  `retro.proposal-decided`, atualiza a proposta e insere a operação com
  `triggerId`/`runId` e evento `operation.recorded`;
- **reject** e **archive**: atualizam a proposta com status e motivo, gravam
  `retro.proposal-decided` e a auditoria da operação sem criar Trigger ou Run.

A mesma operação também não pode ser reaplicada após resolvida: a tentativa
retorna `409` com operação bloqueada auditada (`effectiveChoice: "blocked"`),
recomendação preservada apenas como auditoria e nenhum Trigger/Run adicional.
Propostas resolvidas saem automaticamente de `GET /api/retro-proposals?status=
pending` (e do filtro padrão da fila pendente), da central de decisões, de
`GET /api/status` (`retroProposals`) e do dashboard, continuando consultáveis
por status e em `GET /api/retro-proposals/:id`, `retro show` e na lista de
operações.

## Superfícies e auditoria

- **API**: `POST /api/operations` e `POST /api/operations/decide-retro-proposal`
  executam a operação; `POST /api/decisions-center/actions` (alias
  `/api/decisions/actions`) usa a mesma camada com superfície padrão `web`; o
  alias `POST /api/retro-proposals/:id/decision` aceita `{ decision, reason,
  actor?, recommendation? }` e delega à mesma operação sem regra própria.
- **CLI**: `bun run sf -- retro accept|reject|archive PROPOSAL_ID --reason
  TEXT [--author NAME] [--recommendation JSON] [--json]` envia o envelope
  estruturado com `actor.surface: "cli"`; `retro show` imprime a linha de
  decisão humana com escolha, motivo, materialização e vínculos quando houver.
- **MCP**: a ferramenta `decide_retro_proposal` é derivada do catálogo e
  encaminha para `POST /api/operations` com `actor.surface` forçado a `mcp`,
  sem política ou efeito próprios.
- **Central/dashboard**: as pendências `retro-proposal` mantêm as ações
  `accept`/`reject`/`archive` e o dashboard expõe botões para a mesma operação,
  enviando `proposalId` e `decision` sanitizados pela ação da central.

Toda tentativa com projeto conhecido passa por `evaluateOperationPolicy`,
`buildOperationAudit` e `sanitizeOperationValue`: entrada (`proposalId`,
`decision`, `reason`), ator, políticas aplicáveis, alternativas, recomendação,
escolha efetiva, resultado e limpeza são persistidos em `operations` com evento
`operation.recorded`. Segredos conhecidos (`FACTORY_GITHUB_TOKEN` e padrões de
credencial) são redigidos e chaves de raciocínio privado são removidas em
entrada, recomendação, resultado e eventos `retro.proposal-decided`.

## Verificação e limites

`bun run check` cobre: validação de entrada da decisão e rejeição de escolha
inválida, motivo vazio e ator ausente; proposta pendente exigindo decisão
humana e sem autorização de efeito; aceite gerando especificação de trabalho
vinculada e sanitizada; rejeição/arquivamento com motivo e sem trabalho;
proposta não pendente ou adulterada recusada; política de autonomia nível 2 e
`control`; recomendação separada e nunca autorizadora; operação pela API,
central e alias, remoção da fila pendente, repetição bloqueada e auditoria
sanitizada validada por `validateOperationAudit`; roteamento da ferramenta MCP
e ações do dashboard com escape e botões por proposta.

`bun run test:pilot` (`apps/runner/src/pilot-retro-decision.ts`) exercita
PostgreSQL, Orchestrator, CLI e MCP reais: proposta pendente sem Trigger/Run;
rejeição pela CLI com motivo redigido; arquivamento pela central removendo da
fila; aceite pela API materializando Trigger e Run vinculados (origem
`human-decision`, `decisionId`, `operationId`, prompt sanitizado, eventos e
auditoria); rejeição pelo MCP com superfície forçada; recomendação `accept`
bloqueada por autonomia baixa sem efeito e proposta ainda pendente; repetição
de decisão bloqueada; exposição em detalhe/lista/status/central/CLI e ausência
de segredos e raciocínio privado em `operations` e `events`.

Fora de escopo: aprovar Ratchet (ticket #58), automação de decisão ou
automerge de propostas, uso de recomendação de modelo como autorização,
reabertura de proposta decidida e treinamento/backfill de modelos.
