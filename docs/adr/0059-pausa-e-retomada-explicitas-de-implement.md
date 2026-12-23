# Pausa e retomada explícitas de Implement como operações estruturadas

O ticket #94 da spec 0.4 transforma a pausa e a retomada de Implement em operações humanas
explícitas, persistidas e auditadas, complementando os ADRs 0053 (regime de filas e pausa de
Implement), 0054 (operações estruturadas, autonomia e auditoria) e 0056 (central de decisões).
O controle já existia como política do projeto (`implementationPauseMode`) e era aplicado no
intake e no claim; aqui ele passa a ser acionado pela camada única de operações, com confirmação
estruturada, motivo persistido e visibilidade em API, CLI, central e dashboard.

## Catálogo, política e confirmação

As operações `pause-implementations` e `resume-implementations` já estão no catálogo de
`@software-factory/core` (`OPERATION_CATALOG`) com:

- ator humano e superfície (`api`, `cli`, `mcp`, `web`);
- entrada obrigatória `reason` (e `projectId` opcional no envelope/entrada);
- autonomia mínima nível 2 na natureza `control`, respeitando o teto do projeto e os overrides
  de branch e natureza (`resolveAutonomyLevel`);
- confirmação humana estruturada obrigatória (`requiresConfirmation`), pois a operação altera
  o regime de admissão do projeto;
- efeito pretendido: pausar ou retomar a admissão de Implement e Tasks de escrita equivalentes,
  mantendo Automated review, Rework e Integration validation elegíveis.

Sem confirmação a avaliação retorna `requires-confirmation` e a tentativa é persistida em
`operations` com `decision: "requires-confirmation"` e `operation.recorded`, sem alterar projeto,
política, regime, fila ou qualquer Run. Abaixo do nível 2, ou com branch/natureza proibida, a
operação retorna `blocked` e também é auditada sem efeito. Recomendações de modelo ou
classificador ficam registradas separadas da escolha efetiva e nunca autorizam a pausa ou a
retomada.

## Persistência transacional e motivo

A execução vive em `apps/orchestrator/src/operations.ts` e usa um único método de persistência
do Orchestrator (`applyImplementationPauseOperation`), que na mesma transação PostgreSQL:

1. bloqueia a linha do projeto (`SELECT ... FOR UPDATE`) e atualiza a política do projeto:
   - pausa: `implementationPauseMode: "paused"` e
     `implementationPauseReason: <motivo sanitizado>`;
   - retomada: `implementationPauseMode: "active"` e remoção de
     `implementationPauseReason`;
2. recalcula a projeção persistida de filas/regime (`run_queues`, `queue_regimes`) chamando o
   mesmo `refreshProjectQueueState` do ADR 0053, sem transação separada;
3. grava a auditoria completa em `operations` (ator, entrada sanitizada, políticas,
   alternativas, recomendação, escolha efetiva, resultado com projeto/regime/modo/motivo e
   limpeza) e emite `operation.recorded` com `run_id` nulo;
4. quando o regime muda (`open -> paused` ou `paused -> open`), o refresh emite
   `queue.regime-changed` com `projectId`, `from`, `to`, `threshold`, `mode`, `source: "policy"`,
   fila de revisão/integração, `pausedTasks` e motivo. Repetir a mesma operação no mesmo regime
   não duplica o evento de transição, mas mantém a auditoria da tentativa.

O domínio (`evaluateQueueRegime`) passa a incorporar `implementationPauseReason` no motivo do
regime (`implementation pause explicitly enabled by policy: <motivo>`); a política continua
aceitando projetos sem motivo explícito. O motivo é sanitizado pela camada de operações
(`sanitizeOperationValue`/`redactSensitiveText`, incluindo `FACTORY_GITHUB_TOKEN` e padrões de
credencial) antes de entrar na política, no regime, na auditoria, nos eventos e nas respostas.
Raciocínio privado não é persistido.

Como política, projeção de filas, auditoria e eventos vivem no PostgreSQL, o estado de pausa e o
motivo sobrevivem ao reinício do Orchestrator e são reaplicados nas leituras e na admissão sem
coordenação em memória.

## Admissão, elegibilidade e retomada

A pausa explícita reutiliza o regime do ADR 0053: com `regime: "paused"` e `source: "policy"`,
novas Tasks em `IMPLEMENTATION_PAUSE_TASKS` (`implement`, `ratchet`) nascem `blocked` já no
intake (`POST /api/runs`, aceitação de Trigger estruturado/GitHub, retry/resposta humana) e são
rechecadas no `claimNextRun`, com `result.reason: "implementation-paused"`, `result.queuePriority`
(regime, modo, origem, motivo e tarefas pausadas), `error` iniciando por `implementation paused:`,
eventos `queue.implementation-blocked` e `run.blocked`, sem Oferta, Reserva de capacidade,
runtime, worktree ou processo. O bloqueio de política não é classificado como regressão
funcional.

Automated review, Rework, Integration validation e Tasks de leitura continuam elegíveis durante a
pausa. A retomada grava `implementationPauseMode: "active"`, que reabre a admissão normal
independentemente do tamanho da fila (comportamento do ADR 0053) e emite a transição
`paused -> open`; o próximo Implement admitido volta a enfileirar normalmente. A política
continua podendo ser reconfigurada por `POST /api/projects` (validação inclui
`implementationPauseMode` e `implementationPauseReason`).

## API, CLI, central e dashboard

As superfícies são adaptadores finos sobre a mesma camada:

- `POST /api/operations` aceita o envelope de operação estruturada
  (`kind: "pause-implementations" | "resume-implementations"`, `projectId`, `actor`, `input.reason`,
  `confirmation`, `recommendation`, `branch` opcional); `POST /api/operations/:kind` é alias que
  força o `kind` pelo caminho, e `POST /api/projects/:id/pause-implementations`,
  `POST /api/projects/:id/resume-implementations` e
  `POST /api/projects/:id/implementations/pause|resume` são aliases com projeto no caminho.
  `POST /api/operations` com `kind: "create-trigger"` delega à operação já existente. Respostas:
  `200` aceita, `428` exige confirmação, `403` bloqueada por política, `400` entrada/ator
  inválidos ou kind não executável, `404` projeto inexistente; todas as tentativas com projeto
  conhecido deixam auditoria em `operations`.
- A CLI adiciona `bun run sf -- implementations pause|resume --project ID --reason TEXT
  [--confirmed-by NAME | --confirm] [--author NAME] [--branch BRANCH] [--json]` (aliases
  `pause-implementations`/`resume-implementations`), usando o mesmo endpoint e registrando
  `actor.surface: "cli"`; `queues`, `status`, `decisions` e `operations` mostram regime, motivo,
  aprovação e trilha de auditoria.
- A central de decisões (`GET /api/decisions-center`, alias `GET /api/decisions`, CLI `decisions`
  e dashboard) já expõe `queueRegimes` e `approvals`/`pendingDecisions` derivados de `operations`;
  com a operação executável, a pausa e a retomada aceitas aparecem como aprovações com motivo e
  escolha efetiva, tentativas sem confirmação aparecem como decisões pendentes e o regime
  persistido exibe origem `policy` e o motivo humano sanitizado.
- Eventos `queue.regime-changed` e `operation.recorded` ficam consultáveis em `GET /api/events`,
  e o dashboard renderiza o regime/motivo e as aprovações sem duplicar regras de negócio.

## Verificação

`bun run check` cobre: validação de `implementationPauseReason` e motivo do regime no domínio;
`POST /api/operations` e alias por kind com confirmação obrigatória, autonomia nível 2,
recomendação separada, sanitização de segredo/raciocínio privado, persistência de auditoria de
tentativas bloqueadas/exigindo confirmação e ausência de efeitos; estado de sucesso da pausa e
retomada com resposta de regime; exposição da operação e do motivo na central de decisões.

`bun run test:pilot` cobre contra PostgreSQL real e superfícies: tentativa sem confirmação
auditada sem efeito; pausa aceita por `POST /api/operations` com auditoria sanitizada, política e
`queue_regimes` persistidos, eventos `queue.regime-changed`/`operation.recorded`, central, CLI
(`queues`, `decisions`, `operations`, `status`); bloqueio de Implement por `POST /api/runs` e
Trigger estruturado com motivo sanitizado e sem Oferta/Reserva/runtime; Rework, Automated review
e Integration validation elegíveis e confirmáveis; reinício do Orchestrator com o mesmo
PostgreSQL preservando pausa, motivo, regime e bloqueio; retomada pelo CLI com confirmação
restaurando `open`, política `active` e admissão normal de Implement.

## Limites

O ticket #94 entrega a execução das operações de pausa e retomada e a propagação do motivo; a
interpretação de comandos em linguagem natural, aprovação/rejeição/cancelamento genéricas e
autorização de integração/publicação pertencem aos tickets #91, #93, #97 e #98. O backend MCP e a
evolução de autenticação pertencem ao ticket #99.
