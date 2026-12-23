# Decisões humanas pela camada única de operações e auditoria sanitizada

O ticket #91 entrega as operações humanas da spec 0.4: responder a um Run bloqueado,
aprovar/rejeitar uma decisão pendente, cancelar uma operação pendente e repetir um Run bloqueado
pela mesma camada estruturada de operações, disponíveis pela central de decisões, API e CLI. Este
ADR complementa os ADRs 0002, 0003, 0005, 0024, 0054 e 0056.

## Uma camada única para todas as superfícies

O Orchestrator expõe `executeOperation` em `apps/orchestrator/src/operations.ts`, que resolve o
envelope estruturado (`kind`, `actor`, `input`, `projectId`, `branch`, `changeNature`,
`confirmation`, `recommendation`) e aplica o catálogo e a política de `@software-factory/core`
antes de qualquer efeito. A API, a central de decisões, a CLI e (no ticket #99) o MCP são
adaptadores finos sobre essa mesma entrada:

- `POST /api/operations` executa qualquer operação do catálogo com superfície padrão `api`;
- `POST /api/decisions-center/actions` (alias `POST /api/decisions/actions`) é a ação da central,
  com superfície padrão `web`;
- `POST /api/runs/:id/respond` e `POST /api/runs/:id/requeue` continuam como aliases de
  `respond-to-blocked` e `retry-blocked-run`, sem regra própria, e devolvem o Run sucessor;
- a CLI (`run respond`, `run retry`, `decision approve`, `decision reject`, `operation cancel`)
  envia o mesmo envelope estruturado com `actor.surface = "cli"`.

Nenhuma superfície concede autonomia, aceita texto livre como resposta ou contorna a confirmação
estruturada. Operações bloqueadas ou que exigem confirmação também são persistidas com decisão e
motivo, sem efeito colateral.

## Responder a bloqueio: motivo e conteúdo estruturado

`respond-to-blocked` exige `runId`, `reason` e `content` como objeto JSON não vazio
(`input.structured: ["content"]` no catálogo). Texto livre é recusado na validação do domínio.
O Run bloqueado precisa existir, estar `blocked` e ter pacote de contexto verificável. A operação:

- calcula a política com a Task do Run e o branch do snapshot do Run (fallback no branch atual do
  projeto), podendo bloquear por autonomia, branch, natureza ou input;
- cria um Trigger `response` / `human-response` e um novo Run `queued` com
  `previous_run_id` e `lineage_kind = "human-response"`, anexando ao prompt o conteúdo
  estruturado `{ reason, content }` sanitizado — a IntraCode nunca interpreta ou executa o texto
  como comando;
- preserva integralmente o Run bloqueado (status, resultado, artefatos, eventos e contexto);
- deduplica respostas repetidas pela identidade estável do Trigger, calculada sobre o Run anterior
  e o payload estruturado canônico; a repetição retorna `200` com o mesmo Run/Trigger e registra
  a operação como `deduplicate-human-response` (`201` ao criar).

O Trigger, o Run sucessor e a auditoria da operação são gravados na mesma transação
(`acceptHumanResponse` com `operation`), com evento `operation.recorded` no Run sucessor.

## Repetir bloqueio, aprovar/rejeitar e cancelar

- `retry-blocked-run` exige `runId`, valida contexto e política da Task/branch do Run bloqueado e
  cria um novo Run com `previous_run_id` e `lineage_kind = "retry"` na mesma transação da
  auditoria; repetições retornam o sucessor existente e registram `deduplicate-retry`.
- `approve-decision` e `reject-decision` exigem `decisionId` e `reason`. O alvo deve ser uma
  operação pendente (`decision = requires-confirmation`) ainda não resolvida; `operation:<id>` e
  o id direto são aceitos. A operação registra `result.choice = approved|rejected`,
  `targetOperationId` e a escolha efetiva (`approve-decision`/`reject-decision`), separada de
  qualquer `recommendation` de modelo, que nunca autoriza nem altera a decisão. Aprovar uma
  operação pendente executa o alvo pela mesma camada de operações com confirmação estruturada
  `{ confirmed: true, by: actor.id }` e só persiste a resolução `approved` quando o alvo é aceito;
  se o alvo for bloqueado, a tentativa de aprovação fica `blocked` e o alvo continua pendente.
  Rejeitar mantém o alvo intacto como registro histórico.
- `cancel-operation` exige `operationId` e `reason` e mantém a confirmação estruturada do
  catálogo (`requiresConfirmation: true`, `irreversible: true`): sem confirmação retorna `428` e
  persiste auditoria pendente. Com confirmação, registra `result.cancelled = true` e
  `targetOperationId` sem aplicar o efeito da operação alvo, que permanece intacta como registro
  histórico.
- A central deriva a resolução das operações `approve-decision`, `reject-decision` e
  `cancel-operation` aceitas: a operação alvo sai de `pendingDecisions` e aparece em
  `approvals` com status `approved`, `rejected` ou `cancelled`. A resolução é consultada por
  alvo em índice próprio (independente do limite de 500 operações da página) e gravada
  atomicamente com lock do alvo, sem duplicar resoluções concorrentes.

Toda decisão continua passando por autonomia por projeto/branch/natureza (`control`: aprovar
exige nível 2; rejeitar/cancelar exigem nível 1), valida `reason` e persiste a auditoria
sanitizada. A promoção `dev`→`main` e as operações de integração/publicação continuam nos
tickets #97/#98.

## Auditoria sem segredos

Todas as operações novas usam `buildOperationAudit`/`sanitizeOperationValue` com
`FACTORY_GITHUB_TOKEN` como segredo conhecido: removem chaves de raciocínio privado, redigem
credenciais em `reason`, `content`, `recommendation` e resultados, e persistem a linha em
`operations` mais o evento `operation.recorded`. A auditoria mantém entrada, ator, políticas,
alternativas, recomendação, escolha efetiva, resultado e limpeza, sem segredos nem raciocínio
privado; a central relê a mesma linha sanitizada.

## Verificação

`bun run check` cobre o contrato de `respond-to-blocked` (motivo, conteúdo estruturado, recusa de
texto livre), aprovação/rejeição/cancelamento com motivo, escolha efetiva distinta de
recomendação, validação de autonomia e os testes herméticos de API/central: resposta por API e
pela central com deduplicação, Run bloqueado inalterado, linhagem/contexto, retry estruturado,
resolução de decisões pendentes, cancelamento com confirmação e sanitização de segredos.

`bun run test:pilot` cobre contra PostgreSQL real: resposta a bloqueio por HTTP e pela central
(deduplicação), resposta por CLI, retry estruturado com linhagem, aprovação/rejeição/cancelamento
com auditoria sanitizada, ausência de segredos em `operations` e `events`, resolução na central
e paridade da lista `operations` entre API e CLI.

## Limites

Pausar/retomar implementações (#94), integração autorizada em `dev` (#97), publicação nível 4
(#98), comandos em linguagem natural (#93) e MCP (#99) reutilizam esta camada e foram entregues
nos tickets seguintes (ADRs 0059–0062); o catálogo atual não mantém operações `not-implemented`.
Respostas humanas capturadas por comentário no Issue continuam pelo intake GitHub do ADR 0024.
