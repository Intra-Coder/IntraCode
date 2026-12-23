# Central de decisões como leitura persistida, sanitizada e compartilhada

O ticket #90 entrega a central de decisões da spec 0.4: uma leitura operacional única,
persistida pelo Orchestrator, que mostra onde a intervenção humana é necessária sem depender de
conversa do Harness. A central reúne Runs bloqueados, decisões pendentes, revisões, aprovações,
filas por tipo/estado e os cinco estados de aceite, e expõe exatamente a mesma leitura por API,
CLI e dashboard. Este ADR complementa os ADRs 0003, 0005, 0011, 0024, 0029, 0052, 0053 e 0054.

## Leitura, não nova autoridade

A central é uma projeção determinística sobre dados já persistidos pelo Orchestrator:

- `runs` e `run_queues`/`queue_regimes` para bloqueios, filas e regime de prioridade;
- `artifacts` e o pacote de contexto `run-context` verificado por `inspectRunContext`, apenas
  com o resumo (`available`, `version`, `checksum`, `reason`, `finalized`, `executionChecksum`)
  — nunca conteúdo de prompt, conversa ou artefato;
- `run_proofs` e `run_reviews` para evidências, revisões, validade e estados de aceite;
- `operations` para decisões pendentes de confirmação e aprovações decididas, usando o catálogo
  `OPERATION_CATALOG` de `@software-factory/core`.

Nenhuma tabela nova é criada: a fonte continua sendo o estado persistido do Orchestrator, e a
central não executa efeitos nem substitui a camada única de operações dos tickets #91, #93,
#94, #97 e #98. Como as demais leituras do Orchestrator, ela reconcilia sob demanda e
ressincroniza a projeção de filas antes de responder.

## Remetente HTTP e superfícies

- `GET /api/decisions-center?projectId=` (alias `GET /api/decisions?projectId=`) devolve a leitura
  completa, filtrada por projeto quando informado;
- `bun run sf -- decisions [--project ID] [--json]` usa o mesmo endpoint; `--json` imprime a
  mesma resposta e o modo texto resume a mesma leitura;
- o dashboard busca `/api/decisions-center` em `refresh()` e renderiza a central junto do status,
  sem duplicar regras de negócio.

O corpo da resposta contém `generatedAt`, `projectId`, `counts` e as seções:

- `blockedRuns`: cada Run `blocked` com `reason`/`reasonCode`, classificação de falha quando
  houver, `context` verificado, `artifacts`, `evidence` (artefatos, provas e revisão com
  checksum), `proofs`, `review`, `acceptance` e `actions` (`respond-to-blocked`,
  `retry-blocked-run`);
- `pendingDecisions`: Runs bloqueados aguardando resposta/retry e operações com decisão
  `requires-confirmation` do catálogo, com ações humanas disponíveis (`approve-decision`,
  `reject-decision`, `cancel-operation`) e a auditoria da operação;
- `reviews`: revisões persistidas com status, veredito, vínculo base/commit, identidade do
  revisor, achados, verificações e motivos;
- `approvals`: operações que exigem confirmação ou decidem aprovação/rejeição/cancelamento/
  integração/publicação, com status `pending`/`approved`/`rejected`/`cancelled`/`blocked`,
  escolha efetiva separada da recomendação e motivo;
- `queues` e `queueRegimes`: filas persistidas por tipo/estado de Run e regime de pausa de
  Implement;
- `acceptance.states`: os cinco estados distintos (`run-closed`, `delivery-persisted`,
  `delivery-integrated`, `delivery-accepted`, `delivery-published`) com rótulo e
  `implemented`; `acceptance.runs` traz o estado de aceite de cada Run com a lista dos cinco
  estados, sem confundir etapas.

## Sanitização

Toda a resposta passa por `sanitizeOperationValue` com `FACTORY_GITHUB_TOKEN` como segredo
conhecido. O sanitizador redige segredos e credenciais conhecidos em qualquer string e remove
recursivamente chaves de raciocínio privado (`reasoning`, `analysis`, `thoughts`, entre outras)
em artefatos, operações, recomendações, revisões e textos de motivo. Como a central não inclui
conteúdo de artefatos, `prompt` do Run nem conteúdo do pacote de contexto, ela nunca depende de
conversa do Harness nem expõe raciocínio privado.

## Verificação

`bun run check` cobre a API com store hermético (Runs bloqueados com motivo, contexto
verificado, artefatos e evidências; decisões pendentes e aprovações derivadas de `operations`;
revisões; filas e regimes; cinco estados de aceite distintos; filtro por projeto; sanitização
de segredos e raciocínio privado; alias `/api/decisions`), o formatador da CLI e os renderizadores
do dashboard com escape de HTML. `bun run test:pilot` cria um Run bloqueado com artefatos e
contexto persistidos, verifica a leitura da central por API e CLI (mesma estrutura e dados),
filas por tipo/estado, os cinco estados de aceite inclusive uma Entrega aceita existente,
renderização no dashboard e ausência de segredo/raciocínio privado na resposta.

## Limites

A central apenas lê e organiza decisões; executar responder a bloqueio, aprovar/rejeitar/cancelar,
repetir, pausar/retomar, integrar e publicar continua na camada única de operações dos tickets
seguintes. Autenticação multi-usuário, RBAC e MCP pertencem ao ticket #99.
