# Arquitetura

## Componentes

A CLI, o painel e os clientes MCP falam com o Orchestrator por HTTP, e ele guarda o estado no
PostgreSQL. Cada Runner consulta a fila, mede o host e executa um Run por vez. O
[ADR 0005](adr/0005-piloto-seguro.md) define autorização, recuperação e descarte. O
[plano](implementation-plan.md) lista o que foi entregue em cada etapa.

```text
   Painel | CLI | MCP                  GitHub Issues/PRs
          |                                    |
+---------v------------------------------------v----------------+
|                         Orchestrator                          |
|  API HTTP | política de admissão | fila | operações | eventos |
+---------+--------------------+-------------------+------------+
          |                    |                   |
          |              PostgreSQL        Broker do Cofre
          |                                (outro processo)
+---------v-----------------------------------------------------+
|              Runners: pessoal, dedicado, temporário           |
|  métricas | inventário | Harness | verificação | limpeza      |
+---------+-----------------------------------------------------+
          |
+---------v-----------------------------------------------------+
|              Worktrees isoladas e artefatos                   |
|  Sandbox / banco próprio / cache / processo com id do Run     |
+---------------------------------------------------------------+
```

| Diretório | Responsabilidade |
| --- | --- |
| `apps/orchestrator` | API HTTP, admissão, operações, consulta ao GitHub e painel compilado |
| `apps/runner` | Execução dos Runs, medição do host, recuperação e limpeza |
| `apps/cli`, `apps/web`, `apps/mcp` | Superfícies: linha de comando, painel e MCP |
| `apps/vault` | Broker do Cofre |
| `apps/browse`, `apps/integrations` | Ferramentas que o Harness recebe por MCP: navegador e integrações |
| `packages/core` | Regras de domínio, sem E/S |
| `packages/store` | Persistência no PostgreSQL |
| `packages/decisions`, `packages/github` | Adaptadores de Modelo de decisão e do GitHub |
| `packages/browse`, `packages/integrations`, `packages/vault` | Navegador, catálogo de serviços e cifra do Cofre |
| `packages/access`, `packages/tool-server` | Cliente autenticado e protocolo MCP comum |

Dentro do Orchestrator, do store e do piloto, cada domínio tem seu módulo: uma rota nova entra no
arquivo do domínio em `apps/orchestrator/src/routes`
([ADR 0079](adr/0079-modulos-por-dominio.md)).

A entrada de Issues do GitHub vive na borda do Orchestrator atrás de um contrato de adapter
substituível por fixture (`@software-factory/github`), com polling e identidade estável de Trigger
([ADR 0022](adr/0022-triggers-github.md)). A Task Decompose persiste recortes
verificáveis e, conforme a política do projeto, os publica como comentário estruturado ou
sub-Issues vinculadas ao Issue e aos Runs Implement ([ADR 0023](adr/0023-decomposicao-recortes.md)).
Runs bloqueados vinculados a Issue comentam motivo e link de inspeção, e respostas humanas
(comentário no Issue ou API/CLI) criam novo Trigger e novo Run com linhagem explícita
([ADR 0024](adr/0024-bloqueio-resposta-humana.md)).

## Fluxo de uma missão com código

1. O Orchestrator recebe um Ticket ou pedido de Task.
2. Regras classificam o trabalho; modelos de decisão podem recomendar dimensões adicionais.
3. Dependências e recursos compartilhados são verificados.
4. O Orchestrator oferece o Run ao Runner elegível com lease limitado; o Runner confirma a Oferta
   antes de reservar de forma efetiva disco, memória e CPU.
5. Depois da confirmação, o Runner cria uma worktree exclusiva, registra o grupo de processos e
   inicia o Harness. Oferta não confirmada expira sem runtime nem processo.
6. Ao terminar, artefatos são copiados para local persistente e verificados.
7. Se houver código, verificar o commit remoto e toda alteração adicional. Uma cópia de recuperação
   só permite descarte se uma restauração comprovar a preservação integral.
8. A limpeza remove worktree, processos, caches e bancos exclusivos.
9. Uma revisão independente é enfileirada.

## Persistência

PostgreSQL é a fonte de verdade do estado de coordenação. As tabelas são pequenas e guardam detalhes em `jsonb`:

- `projects`: repositório, branch base, política, inclusive filtros/preferências de Runner e
  concorrência por projeto, configuração GitHub (`github`), versão de Modelo de decisão
  em Modo de observação (`decision_observation`) e versão avaliada explicitamente ativada
  (`decision_activation`), fora da política validada
  ([ADR 0034](adr/0034-modo-de-observacao-e-historico-auditavel.md),
  [ADR 0035](adr/0035-ativacao-explicita-de-versao-avaliada-e-recomendacao-na-politica.md));
- `missions`: identidade, projeto proprietário, nome e escopo (`scope`) para agrupar Runs que
  contribuem para o mesmo resultado sob limites comuns
  ([ADR 0037](adr/0037-missao-como-agrupamento-persistido-de-runs.md));
- `budgets`, `budget_reservations` e `budget_debits`: orçamento em USD por Run, projeto e Missão
  compartilhado entre Runners, reserva atômica debitada na mesma transação de `reserveAttempt` que
  verifica esgotamento, registra a tentativa e grava `budget.checked`/`budget.reserved`, com
  bloqueio `budget-exhausted`/`budget-insufficient` antes de novo processo e eventos
  `budget.blocked`/`budget.configured` sem segredos
  ([ADR 0040](adr/0040-orcamento-por-run-projeto-missao-com-reserva-atomica.md)); a reserva é
  conciliada com o custo real reportado em `budget_reservations` (`actual_cost_usd`, `settled_usd`,
  `capped_usd`, `reconciliation_status`, `reconciled_at`), debitando no máximo o limite e gravando
  `budget.reconciled` sem segredos
  ([ADR 0042](adr/0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md));
- `attempt_usage`: custo, tokens, duração, spec, resultado e causa por tentativa associados a Run,
  projeto e Missão, gravados de forma sanitizada e idempotente por `(run_id, attempt)` com evento
  `usage.recorded`, alimentando a agregação determinística `aggregateAttemptUsage` por
  Run/projeto/Missão (incluindo tentativas em Fallback no custo do Run), API/CLI/painel e a
  recalibração determinística de estimativas por projeto/Task/modelo em seleção e orçamento
  ([ADR 0042](adr/0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md),
  [ADR 0043](adr/0043-registro-de-uso-custo-por-tentativa-e-agregacao.md));
- `quotas`, `quota_reservations` e `quota_debits`: cota de provedor compartilhada entre Runners e
  máquinas, indexada por provedor, conta, modelo e janela (`quota_window`), com reinício
  determinístico de janela UTC, verificação e débito de orçamento e cota na mesma transação de
  `reserveAttempt`, bloqueio `quota-exhausted` antes de novo processo ou escolha de alternativa
  autorizada sem repetir o provedor esgotado, consumo em API/CLI e eventos
  `quota.configured`/`quota.checked`/`quota.reserved`/`quota.blocked` sem segredos
  ([ADR 0041](adr/0041-cotas-compartilhadas-por-provedor-conta-modelo-janela.md));
- `budgets` com escopo `maintenance` por projeto e `maintenance_capacity_limits` por projeto
  dedicam orçamento e concorrência às Tasks `retro` e `ratchet` separados da operação principal;
  `claimNextRun` e `permit` bloqueiam a manutenção esgotada ou não configurada com
  `maintenance-budget-exhausted`/`maintenance-budget-insufficient`/`maintenance-capacity-exhausted`
  e eventos `maintenance.configured`/`maintenance.blocked` sem segredos, sem criar Oferta, Reserva,
  runtime, worktree ou processo, e `GET /api/maintenance`, `GET /api/status`, CLI `maintenance` e o
  painel expõem limites, estado de admissão e Runs bloqueados
  ([ADR 0047](adr/0047-orcamento-e-capacidade-dedicados-a-manutencao.md));
- `ratchet_configs`, `ratchet_debt_items` e `ratchet_selections`: relógio e
  limites de PR pequeno por projeto, catálogo de itens de dívida delimitados e
  histórico auditável de seleções/disparos (inclusive bloqueados por limite ou
  sem item), com escopo, evidência, decisão de admissão, vínculo ao Run e à
  publicação/PR; o artefato checksumado `ratchet-selection` registra o contrato
  da seleção e o Orchestrator grava `ratchet.configured`,
  `ratchet.debt-registered`, `ratchet.selected`, `ratchet.blocked`,
  `ratchet.skipped` e `run.created`/`run.classified` sem segredos
  ([ADR 0048](adr/0048-task-ratchet-por-relogio-com-pr-pequeno.md));
- `access_tokens`: hash, dono (Runner ou operador), superfície, validade, revogação e rotação de cada
  credencial; o valor do token nunca é gravado
  ([ADR 0080](adr/0080-acesso-autenticado-pela-tailnet.md));
- `specs` e `spec_turns`: Spec, versão aprovada, Issue e Missão, com uma linha por mensagem que
  guarda a resposta e o documento daquela versão ([ADR 0085](adr/0085-spec-por-conversa.md));
- `work_dependencies` e `work_completions`: arestas de bloqueio entre recortes, Issues e Runs e
  declarações de conclusão; elegibilidade e caminho crítico são calculados no claim
  ([ADR 0081](adr/0081-grafo-de-trabalho-na-fila.md));
- `ci_experiments`: medição inicial, hipótese, medição final e veredito de cada Experimento de CI
  ([ADR 0090](adr/0090-experimento-de-ci.md));
- `run_integration_intents`: intenção de integrar, gravada antes do efeito, com o workspace temporário
  a limpar depois de uma queda;
- `runners`: identidade, tipo, perfil, capacidades, margens, última medição, saúde, portão de
  reconciliação, manifestos locais reportados (`manifest_reports`, `manifest_reported_at`),
  estágio de capacidade, detalhes/valores da última avaliação e verificação de recuperação
  ([ADR 0018](adr/0018-estagios-de-capacidade-emergencia-e-recuperacao.md),
  [ADR 0021](adr/0021-reconciliacao-distribuida-idempotente.md));
- `runs`: estado, task, requisitos, seleção determinística de Runner e decisão de seleção de
  Harness/provedor/modelo/esforço com alternativas ordenadas e rejeitadas com motivo
  ([ADR 0038](adr/0038-selecao-deterministica-de-execucao-e-alternativas.md)), resultado (com
  `result.failure` classificado de forma determinística em ambiente, cota, harness, autorização ou
  funcional a partir do período do Run, incluindo `fallbackTaxonomy` com causa fechada e versionada,
  dimensões permitidas, restrições não contornáveis e resumo de evidência), linhagem
  (`previous_run_id`, `lineage_kind`), origem e cadeia sanitizadas (`origin`, `lineage`, incluindo
  Runs derivados de decisões humanas e automação), histórico de reatribuições de detentor
  (`reassignments`), `fencing_token` monotônico por Run, vínculo opcional com Missão (`mission_id`,
  herdado no Retry/resposta humana, recusado quando a Missão não existe ou é de outro projeto),
  contrato de captura visual (`visual_capture_contract`) e vínculo com Trigger/Issue/recorte de
  origem
  ([ADR 0036](adr/0036-taxonomia-fallback-versionada.md),
  [ADR 0037](adr/0037-missao-como-agrupamento-persistido-de-runs.md));
- `triggers`: identidade estável do evento observado, Issue, autor, rótulo/comando, vínculo com Run
  e origem/linhagem sanitizadas (`origin`, `lineage`) para Triggers manuais, GitHub, de decisão
  humana e de automação ([ADR 0064](adr/0064-proibicao-trigger-recursivo-automanutencao.md));
- `operations`: auditoria de operações estruturadas com ator, entrada, decisão de política,
  políticas, alternativas, recomendação, escolha efetiva, resultado e limpeza sanitizados, sem
  segredos nem raciocínio privado, vinculados opcionalmente a Trigger e Run
  ([ADR 0054](adr/0054-operacoes-estruturadas-autonomia-e-auditoria.md));
- `blocked_comment_publications`: comentário de bloqueio publicado no Issue (ou falha sanitizada) por Run, ver [ADR 0024](adr/0024-bloqueio-resposta-humana.md);
- `decomposition_slices` e `decomposition_publications`: recortes, dependências, critérios de
  prontidão, sub-Issues e estado de publicação de cada Decompose ([ADR 0023](adr/0023-decomposicao-recortes.md));
- `events`: registros de auditoria, sem proteção contra edição direta no banco, inclusive
  `fencing.rejected`, `model.failed`, `run.failure-classified`, `run.reconciled`,
  `budget.checked`, `budget.reserved`, `budget.reconciled`, `budget.blocked`,
  `usage.recorded`, `quota.configured`, `quota.checked`, `quota.reserved`,
  `quota.blocked`, `selection.decided` e `fallback.blocked` sem segredos;
  `model.failed` e `run.failure-classified` carregam `fallbackCause`, `taxonomyVersion`,
  `fallbackAllowed`, `allowedDimensions`, `restrictions` e o resumo de evidência sanitizado;
- `run_publications`: vínculo branch/Run/commit/PR preparado antes do push e reconciliado pelo publicador isolado, com `branch_owner_run_id` para o branch/PR da linhagem de Rework e eventos `publish.*`, ver [ADR 0026](adr/0026-publicador-isolado-branch-e-pr-rascunho.md) e [ADR 0051](adr/0051-rework-a-partir-de-achados-delimitados.md);
- `run_reworks`: decisão de Rework por Run de revisão (`review_run_id` único), vínculo `source_run_id`/`rework_run_id`, estado (`scheduled`/`completed`/`blocked`/`failed`/`exhausted`), tentativa/limite, base/commit avaliado, achados delimitados, `branch_owner_run_id` e `commit_sha`, ver [ADR 0051](adr/0051-rework-a-partir-de-achados-delimitados.md);
- `run_validations`: Task Integration validation disparada por candidato aprovado ou avanço de `dev`, vínculo `validation_run_id`/`source_run_id`/`review_run_id`, estado (`scheduled`/`valid`/`conflict`/`invalid`/`environment-failure`/`failed`), `base_ref`/`base_commit`/`evaluated_commit`, base da revisão, gatilho, arquivos em conflito, árvore composta, evidências checksumadas e motivo/recusa, ver [ADR 0055](adr/0055-task-integration-validation-e-composicao.md);
- `run_integrations`: transição persistida para Entrega integrada (uma linha por Run), com `branch`, `base_ref`/`base_commit`, `evaluated_commit`/`integrated_commit`, `already_integrated`, `validation_run_id`, `operation_id`, ator, status `integrated` e limpeza auditada, ver [ADR 0057](adr/0057-integracao-em-dev-publicacao-e-autonomia.md);
- `run_environment_publications`: transição persistida para Entrega publicada (uma linha por Run), com `environment`, `base_ref`/`base_commit`, `evaluated_commit`, `operation_id`, ator, status `published`, provas aplicáveis (`proof_ids`), evidências checksumadas, limpeza e `created_at`, ver [ADR 0061](adr/0061-publicacao-em-ambiente-autorizado-e-entrega-publicada.md);
- `artifacts`: conteúdo textual e checksum para novas entregas, inclusive o pacote de contexto
  `run-context` versionado, o contrato `code-delivery` de Tasks de escrita e o contrato `review`
  de revisão automatizada; referências locais nas antigas;
- `visual_evidence` e `visual_evidence_bytes`: contrato `visual-evidence` original com
  dispositivo/viewport, cenário, passos, resultado esperado/observado, formato, dimensões reais,
  checksum SHA-256 e vínculo exato a base/commit em metadados separados dos bytes originais
  (`bytea`), validados deterministicamente pelo Orchestrator e recuperáveis sem o Runner original
  ([ADR 0070](adr/0070-evidencias-visuais-originais-e-armazenamento-binario.md));
- `visual_evidence_derivatives` e `visual_evidence_derivative_bytes`: miniaturas derivadas de
  navegação geradas sob demanda, com `role: "derived"`, `original: false`, vínculo `derivedFrom`
  ao checksum original, dimensões/checksum próprios e bytes separados do original
  ([ADR 0071](adr/0071-miniaturas-derivadas-apenas-para-navegacao.md));
- `approved_references` e `approved_reference_bytes`: referências aprovadas (protótipo/design
  system) versionadas e imutáveis por projeto, cenário e dispositivo/viewport com origem
  (`source`) e tipo de origem (`prototype`/`design-system`), formato, dimensões, checksum SHA-256
  e bytes originais em tabela separada (`bytea`), recuperáveis sem o Runner original
  ([ADR 0072](adr/0072-referencia-aprovada-versionada.md));
- `run_reviews`: vínculo `review_run_id`/`source_run_id`, estado
  (`scheduled`/`approved`/`findings`/`invalid`/`environment-failure`/`failed`), base/commit
  avaliado/diferencial, checksums do contexto e da entrega de origem, identidade do revisor,
  veredito, achados, verificações, evidências, checksum do artefato e motivos de recusa
  ([ADR 0050](adr/0050-revisao-automatizada-em-run-novo-e-vinculada-ao-commit.md));
- `visual_reviews`: revisão visual independente por Run de revisão/origem com estado
  (`scheduled`/`approved`/`findings`/`invalid`/`environment-failure`/`failed`), vínculo
  base/commit, identidade do revisor, referências/versões usadas, capturas originais,
  verificações determinísticas, veredito, achados estruturados, checksum de vínculo/artefato,
  motivos de recusa e falha, além de validade (`current`/`stale`), motivo,
  detalhes da obsolescência, data de invalidação e commit de invalidação quando causada por
  base/commit ou Rework (na troca de referência o commit fica nulo e a referência é registrada
  em `stale_details`)
  ([ADR 0074](adr/0074-revisao-visual-independente-contra-referencia.md),
  [ADR 0075](adr/0075-gate-de-aceite-e-obsolescencia-da-revisao-visual.md));
- `review_publications`: publicação idempotente do veredito de Automated review no PR/Issue vinculado ao commit avaliado (`target_type`, `target_number`, `commit_sha`, `verdict`, `status`, `comment_id`, `error`), ver [ADR 0052](adr/0052-modelo-aceite-cinco-estados-e-publicacao-veredito.md);
- `run_proofs`: provas de entrega, verificação, revisão e validação vinculadas a `base_ref`,
  `base_commit` e `evaluated_commit`, com estado de validade (`current`/`stale`), motivo e
  detalhes da obsolescência, evidências checksumadas e invalidação por avanço da base do
  projeto; `projects` registra a base observada (`base_ref`, `base_commit`, `base_observed_at`)
  ([ADR 0029](adr/0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md));
- `decision_definitions`: definições versionadas de Modelo de decisão (pergunta fechada,
  alternativas discretas, limiares, versão e hash SHA-256) com histórico imutável por
  `(definition_id, version)` e `used_at` para a primeira utilização
  ([ADR 0030](adr/0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md));
- `decision_observations`: um registro auditável por Run em Modo de observação, com
  entrada sanitizada e checksum, política aplicável, alternativas, recomendação,
  escolha determinística efetiva, resultado real, Limpeza, concordância, latência,
  custo, falha e definição/versão/hash/modelo, sem segredos nem raciocínio privado
  ([ADR 0034](adr/0034-modo-de-observacao-e-historico-auditavel.md));
- `historical_case_sets`: conjuntos versionados e imutáveis de casos históricos sanitizados
  extraídos de Runs terminais reais, com fatos permitidos de Ticket/Run/projeto, desfecho real,
  `inputChecksum` canônico e hash SHA-256 por `(set_id, version)`
  ([ADR 0033](adr/0033-avaliacao-historica-sanitizada-e-comparacao-de-modelos.md));
- `decision_evaluations`: avaliações imutáveis de uma versão de Modelo de decisão sobre um
  conjunto histórico, com identidade de definição/conjunto/modelo, recomendações e falhas por
  caso, desfecho real, concordância, custo, latência e resumo comparável
  ([ADR 0033](adr/0033-avaliacao-historica-sanitizada-e-comparacao-de-modelos.md));
- `metric_definitions` e `metric_snapshots`: definições determinísticas e versionadas das
  métricas de entrega e fluxo (`delivery-flow` v1: entregas aceitas, tempo até integração,
  aprovação na primeira revisão, Runs por entrega e tempo em revisão e integração) e das
  métricas de regressões e incidentes de infraestrutura (`reliability` v1:
  `functionalRegressions` e `infrastructureIncidents` separados pela classificação de falha
  ambiente versus funcional, mais `otherFailures`/`byCategory`/`byCause`), com hash SHA-256,
  escrita somente por inserção, registro genérico por `definition_id` e snapshots imutáveis por
  versão, escopo (`run`/`project`/`mission`/global), checksum de entrada e resultado, sem
  segredos ([ADR 0039](adr/0039-metricas-versionadas-de-entrega-e-fluxo.md),
  [ADR 0044](adr/0044-metricas-versionadas-de-regressoes-e-incidentes-de-infraestrutura.md));
- `run_queues` e `queue_regimes`: filas persistidas por projeto/tipo/estado e regime de
  prioridade (`open`/`paused`), limiar de revisão/integração, fila contada, tarefas pausadas e
  motivo; a priorização pausa `implement`/`ratchet` na admissão acima do limiar mantendo
  Automated review, Rework e Integration validation elegíveis, emite `queue.regime-changed` e
  `queue.implementation-blocked`, e é exposta em API, CLI e painel
  ([ADR 0053](adr/0053-priorizacao-de-filas-e-pausa-de-implement.md));
- `runs.progress_seq`: sequência monotônica de progresso confirmado usada na renovação de reservas;
- `fencing_token`: época monotônica por Run gravada também em Ofertas, Reservas de capacidade e
  reservas compartilhadas; toda escrita de status, artefato, evento, permit e progresso exige o
  token vigente e tokens antigos são rejeitados com `fencing.rejected` sem segredos
  ([ADR 0020](adr/0020-fencing-monotonico-por-run.md));
- `shared_resource_reservations`: reservas exclusivas de recursos compartilhados por Run, com
  índice único parcial para reservas ativas, TTL por política/escopo, versão de renovação por
  progresso e reconciliação idempotente ([ADR 0010](adr/0010-reservas-recursos-compartilhados.md));
- `capacity_reservations`: Reservas de capacidade por Run/Runner, descontadas na admissão e
  liberadas quando o Run termina; ficam `pending` durante a Oferta e viram `active` após a
  confirmação explícita, com `expires_at`, `ttl_ms`, `version` e `expired_at`; a política
  `capacityReservationTtlMs` define o TTL, só progresso confirmado renova, e a expiração ou
  reconciliação bloqueia o Run proprietário preservando o trabalho e libera a capacidade
  ([ADR 0015](adr/0015-selecao-deterministica-e-reservas-de-capacidade.md),
  [ADR 0016](adr/0016-oferta-e-confirmacao-do-runner.md),
  [ADR 0017](adr/0017-reserva-capacidade-ttl-renovacao-e-reconciliacao.md));
- `runner_offers`: Ofertas de Run a Runner elegível com lease de validade limitada, estados
  `offered`, `confirmed`, `expired` e `released`, e eventos de oferta, confirmação e expiração
  ([ADR 0016](adr/0016-oferta-e-confirmacao-do-runner.md));
- `capacity_observations`: consumo real de disco, memória e CPU observado nos Runs encerrados por
  projeto e Task, usado para recalibrar deterministicamente a estimativa de admissão sem afrouxar
  as margens da política ([ADR 0019](adr/0019-recalibracao-estimativas-por-consumo-real.md));
- `retention_cleanups` e `retention_local_items`: limpezas de retenção idempotentes por
  `(item_kind, item_id)` com motivo/espaço liberado, e último relato de itens locais de
  recuperação por Runner, sem caminhos absolutos ou segredos
  ([ADR 0067](adr/0067-retencao-por-projeto-e-expiracao-via-limpeza.md)).

A classificação de falha é determinística e feita pelo Orchestrator na transição terminal de
falha (`failed`/`blocked`): usa estágio de capacidade do período, perda de host/heartbeat, eventos
estruturados de infraestrutura/modelo/autorização e resultado de verificações, nunca texto do
agente; grava `result.failure`, emite `run.failure-classified` (idempotente), separa
`environmentFailures` de `functionalRegressions` em `failureMetrics` e é exposta em API, CLI e
painel ([ADR 0028](adr/0028-classificacao-de-falha-de-ambiente-vs-funcional.md)). A mesma
transição associa `fallbackTaxonomy`: uma taxonomia pública, fechada e versionada com nove causas
(`quota-exhausted`, `model-unavailable`, `temporary-limit`, `api-failure`, `runner-saturation`,
`harness-failure`, `insufficient-context`, `inadequate-result`, `invalid-authorization`), dimensões
que o Fallback pode trocar (`model`, `provider`, `effort`, `runner`, `harness`) e restrições que não
podem ser contornadas (`policy`, `quality`, `permissions`, `privacy`, `budget`). A classificação usa
códigos, estados, status, timeout e reportes estruturados do Harness/ambiente, nunca texto do
agente; `invalid-authorization` encerra sem Fallback. O Runner registra a causa/versão/evidência no
evento `model.failed` e o Orchestrator normaliza e reclassifica a auditoria em `model.failed` e
`run.failure-classified` sem segredos nem raciocínio privado; `GET /api/fallback-taxonomy` e
`bun run sf -- fallback taxonomy` expõem a taxonomia ([ADR 0036](adr/0036-taxonomia-fallback-versionada.md)).

O Orchestrator reconcilia reservas de recursos compartilhados e de capacidade, ofertas/leases e
manifestos reportados pelos Runners sob demanda nas operações relevantes (claim, status, permit,
artefato, detalhe/listagem, status geral e API de reconciliação) e periodicamente conforme
`FACTORY_RECONCILE_MS`. O Runner reconcilia seus manifestos ao iniciar ou reconectar, relata fatos
locais por `POST /api/runners/:id/reconcile` antes de nova carga e o Orchestrator fecha Runs
interrompidos sem Entrega persistida como `failed`/`blocked` com motivo, sem sucesso ou Limpeza
falsos; API e CLI expõem o estado da reconciliação (`GET /api/reconciliation`,
`bun run sf -- reconciliation`) e eventos `reconciliation.completed`/`runner.manifests-reported`
registram cada ciclo relevante de forma idempotente
([ADR 0021](adr/0021-reconciliacao-distribuida-idempotente.md)). A reserva vencida não
autoriza status, artefatos ou permits do Run proprietário; o Orchestrator nunca remove worktree ou
artefatos ao reconciliar, e a capacidade expirada fica imediatamente disponível para outro Run.
O Orchestrator também observa a base de cada projeto (`origin/dev` ou a branch configurada) e,
quando ela avança, marca como `stale` as provas vinculadas à composição anterior com motivo e
eventos `proof.invalidated`/`project.base-advanced`; `POST /api/runs/:id/acceptance` e
`/integration` exigem provas atuais e recusam provas obsoletas com `new-execution` ou `rework`,
enquanto API, CLI e painel expõem validade e motivo
([ADR 0029](adr/0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md)). O
permit tem duas fases: o Runner confirma atribuição e reservas antes de executar qualquer processo.
Em uma primeira escrita, ele apresenta a Prova de base limpa entre as duas fases
([ADR 0078](adr/0078-prova-de-base-limpa.md)). O Runner também mantém um watchdog que encerra o grupo de processos quando o menor `expiresAt` entre reservas de
recursos compartilhados e Reserva de capacidade vence sem renovação confirmada. Heartbeat, API,
CLI e painel expõem Reservas de capacidade pendentes por Runner; API e CLI expõem também o
`holder` vigente e o `fencing_token` de Ofertas, Reservas e Runs, rejeitando escritas de detentor
expirado com eventos `fencing.rejected` sem segredos
([ADR 0018](adr/0018-estagios-de-capacidade-emergencia-e-recuperacao.md),
[ADR 0017](adr/0017-reserva-capacidade-ttl-renovacao-e-reconciliacao.md),
[ADR 0020](adr/0020-fencing-monotonico-por-run.md)).

Quando a política do projeto habilita `reassignment`, a reconciliação pode
reatribuir um Run cujo detentor foi perdido para outro Runner elegível usando o
pacote de contexto persistido e as provas reconciliadas, emitindo nova época de
`fencing_token`, Oferta e Reserva de capacidade; se houver trabalho não
persistido, contexto indisponível, limite de reatribuições ou nenhum Runner
elegível, o Run bloqueia para recuperação preservando o runtime local. O
detentor antigo continua fenced e suas escritas são rejeitadas com
`fencing.rejected`; API e CLI expõem a linhagem em `runs.reassignments`, eventos
`run.reassigned`/`run.reassignment_blocked` e na seção de reatribuições de
`run show` ([ADR 0027](adr/0027-reatribuicao-de-run-orfao-com-preservacao.md)).

O Runner mantém um inventário local próprio para provar o que criou, mesmo após perder contato
com o Orchestrator. O manifesto `ownership.json` registra a referência checksumada da cópia de
recuperação fora do checkout principal; a perda do host é reconciliada sem sucesso nem Limpeza
falsos e o PostgreSQL continua sendo a fonte de recuperação dos artefatos
([ADR 0012](adr/0012-perda-do-host-reconciliacao-e-copia-de-recuperacao.md)). A restauração de
código só produz prova verificada quando reproduz o commit base e o conteúdo/checksum
registrados; o gate de autorização separa política/autonomia, branch, natureza da alteração e
prova de restauração. No piloto 0.2, Implement e Rework passam a ser admitidos somente quando
autonomia, branch, natureza da alteração, restauração verificada e reservas de recurso
compartilhado permitem; o Runner materializa o commit aprovado na worktree, executa verificações
determinísticas e persiste o artefato `code-delivery` com evidências checksumadas e vínculo ao
commit/base exatos
([ADR 0025](adr/0025-autorizacao-escrita-e-contrato-entrega-codigo.md)). O publicador isolado
do Runner envia um branch próprio `factory/run/<runId>`, verifica o commit remoto contra o commit
persistido, persiste o vínculo em `run_publications` antes do push e abre ou atualiza um PR em
rascunho com resumo, diferencial, verificações e links de evidências vinculados ao commit exato,
de forma idempotente após retry, crash ou perda de resposta; force push só é permitido no branch
próprio do Run quando `policy.allowForcePush` permite, e `dev` nunca é promovida para `main`.
Commit local publicado e verificado libera a limpeza da worktree; commit local ainda não publicado
continua bloqueando o descarte e preservando a worktree
([ADR 0026](adr/0026-publicador-isolado-branch-e-pr-rascunho.md)). O gate de restauração e
autorização de escrita permanece descrito em
[ADR 0013](adr/0013-prova-de-restauracao-e-gate-de-autorizacao-escrita.md).

O domínio compartilhado define a decisão determinística de seleção
(`selectExecution`, [ADR 0038](adr/0038-selecao-deterministica-de-execucao-e-alternativas.md)):
filtra o catálogo do Harness pela política antes de qualquer decisão, aplica filtros de privacidade,
permissões, qualidade, autonomia, disponibilidade, Runner/capacidade e fatos opcionais de
orçamento/cota, escolhe esforço a partir da classificação multidimensional e do custo observado,
estima custo/prazo e devolve escolha, alternativas ordenadas e rejeitadas com motivo. Modelos de
decisão ativos apenas enriquecem a recomendação dentro da política; regras determinísticas bastam
sem modelo ativo. O `permit` do Orchestrator aplica a decisão, persiste
`runs.selection.decision`, grava `selection.decided` e não reserva tentativa quando não há
alternativa elegível; os orçamentos aplicáveis ao Run (Run, projeto e Missão) alimentam os fatos de
orçamento da seleção e as cotas compartilhadas por provedor/conta/modelo/janela alimentam a seleção
com alternativas autorizadas; a reserva transacional verifica orçamento e cota em todos os escopos
antes de debitar ambos e registrar a tentativa, bloqueando o Run sem novo processo (`blocked` com
`budget-exhausted`/`budget-insufficient` ou `quota-exhausted`) quando esgotado
([ADR 0040](adr/0040-orcamento-por-run-projeto-missao-com-reserva-atomica.md),
[ADR 0041](adr/0041-cotas-compartilhadas-por-provedor-conta-modelo-janela.md));
`GET /api/runs/:id`, `GET /api/runs/:id/selection`, `GET /api/budgets`,
`GET /api/budgets/:scope/:scopeId`, `GET /api/quotas`,
`GET /api/quotas/:provider/:account/:model/:window`, `run show`, `run selection`, `quota set`,
`quotas` e `quota show` explicam a decisão, os orçamentos, as cotas e o consumo.
Quando um `model.failed` normalizado indica a causa da tentativa falha, o `permit`
aplica `selectExecution` com as dimensões permitidas pela taxonomia (travando as
demais, sem repetir provedor em `quota-exhausted` e sem Fallback para
`invalid-authorization`) e persiste `fallback` na decisão; sem alternativa elegível
o Run termina `blocked` com impedimento, evento `fallback.blocked`, sem reservar
tentativa nem iniciar novo processo
([ADR 0068](adr/0068-fallback-por-causa-dimensoes-permitidas-e-bloqueio.md)).
Para `runner-saturation`, o `permit` escolhe deterministicamente outro Runner elegível
(`selectRunnerFallbackExecution`: heartbeat saudável, capacidade, reconciliação e política,
excluindo o anterior), transfere o Run ativo em transação com nova época de fencing, mantém
`model`, `esforço`, Task, política e o histórico de `attempts`, libera Oferta/Reservas antigas
e cria nova Oferta pendente que o novo Runner precisa confirmar antes de qualquer runtime;
sem alternativa elegível o Run termina `blocked` com impedimento e sem novo processo, e o
detentor antigo para sem iniciar processo e tem escritas/eventos fenced rejeitados
([ADR 0069](adr/0069-fallback-saturacao-runner-transfere-run-ativo-com-oferta.md)). O Runner reporta
custo, tokens e duração reais por tentativa em `POST /api/runs/:id/usage`; o Orchestrator
persiste em `attempt_usage`, concilia a reserva com o consumo real sem ultrapassar o limite,
recalibra estimativas por projeto/Task/modelo usadas na seleção e no orçamento e expõe
`GET /api/usage` com `aggregates` determinísticos por Run/projeto/Missão, `GET /api/estimates`
com estimativas vigentes por projeto/Task/modelo e origem, `run usage`, `usage`, `estimates`, os
agregados em Run/Missão e no painel (`GET /api/status` com `usage`, `usageSummary` e
`usageAggregates`, tabelas por tentativa, Run, projeto e Missão), sem segredos, prompts ou
raciocínio privado. A decisão de seleção e a reserva de orçamento expõem a estimativa usada e o
histórico que a justificou (`estimate.history` na decisão, na reserva e nos eventos
`budget.checked`/`budget.reserved`/`budget.blocked`), visíveis em API e CLI
([ADR 0042](adr/0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md),
[ADR 0043](adr/0043-registro-de-uso-custo-por-tentativa-e-agregacao.md),
[ADR 0046](adr/0046-historico-de-estimativas-recalibradas-em-selecao-orcamento-api-cli.md)).

O domínio compartilhado define o contrato próprio de Modelo de decisão: entrada
sanitizada com apenas fatos permitidos de Ticket, Run e projeto (sem segredos, credenciais
nem conversa completa), pergunta fechada com alternativas discretas, limiares, definição
versionada por identificador/versão/hash SHA-256 e saída estruturada com alternativa
recomendada, confiança, justificativa curta, versão da definição e modelo/versão. A
recomendação validada é sempre advisory (`authorizesEffect: false`) e nunca autoriza
efeito: o Orchestrator permanece a autoridade conforme o
[ADR 0003](adr/0003-autoridade.md). Definições são persistidas em
`decision_definitions`, imutáveis após uso e append-only — mudança cria nova versão —
e cadastradas/consultadas por API e CLI; um adapter fixture em `@software-factory/core`
exercita o contrato em testes herméticos. Os adapters Jev, OpenAI Decisions e Gemini
Decisions vivem em `@software-factory/decisions`, implementam o mesmo contrato e são
selecionados por configuração/ambiente sem alterar o Orchestrator: reaplicam a entrada
sanitizada, mantêm credenciais apenas no ambiente em cabeçalhos HTTP, propagam definição
(identificador/versão/hash) e modelo/versão e classificam `timeout`, `unavailable`,
`api-error` e `invalid-response` como falhas explícitas que permitem degradação para
regras determinísticas ([ADR 0030](adr/0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md),
[ADR 0031](adr/0031-adapters-de-modelo-de-decisao-jev-openai-gemini.md)).

O Modo de observação configura por projeto uma versão de definição em
`projects.decision_observation` (API `GET`/`POST`/`DELETE
/api/projects/:id/decision-observation` e CLI `decision-observation configure|show|disable`).
Cada Run desse projeto recebe um registro `decision_observations` com entrada sanitizada,
política aplicável, alternativas, recomendação advisory, escolha determinística efetiva,
resultado real, Limpeza, concordância, custo, latência e falha; a avaliação roda em
paralelo ao fluxo determinístico e nunca altera seleção, autorização, execução ou
Limpeza. Falha, timeout, resposta inválida ou indisponibilidade degradam para regras
determinísticas registrando o motivo; API e CLI consultam registros e métricas
(`GET /api/decision-observations`, `/metrics`, `/api/runs/:id/decision-observation`,
`decision-observations`, `decision-observation metrics` e `run show`)
([ADR 0034](adr/0034-modo-de-observacao-e-historico-auditavel.md)).
O operador forma conjuntos de casos históricos sanitizados a partir de Runs terminais reais
(`POST /api/historical-case-sets` e CLI `historical-case-set`), com fatos permitidos de
Ticket/Run/projeto, desfecho real classificado, segredos redigidos e hash/versão imutáveis em
`historical_case_sets`. Avaliações executam uma versão de definição e um modelo sobre um conjunto
versionado (`POST /api/decision-evaluations` e CLI `decision-evaluation`), persistem por caso a
alternativa recomendada ou a falha explícita, o desfecho real, concordância, custo por chamada e
latência, e expõem resumo e comparação lado a lado entre modelos/versões do mesmo conjunto
(`GET /api/decision-evaluations/compare` e CLI `decision-evaluation compare`). Entradas, respostas,
eventos e linhas persistidas não contêm segredos, conversa nem raciocínio privado; avaliações são
sempre advisory (`authorizesEffect: false`) e não alteram Runs
([ADR 0033](adr/0033-avaliacao-historica-sanitizada-e-comparacao-de-modelos.md)).
A ativação explícita de uma versão avaliada vive em `projects.decision_activation` e é exposta por
`POST`/`GET`/`DELETE /api/projects/:id/decision-activation` e CLI
`decision-activation activate|show|disable`: exige decisão humana (`decidedBy`) referenciando
avaliação registrada e versão/hash/modelo coincidentes, recusa e audita ativação sem avaliação ou
divergente. Com a versão ativa, a recomendação é aplicada na criação de Runs por todos os caminhos (API,
Trigger GitHub, Retry e Resposta humana) e só altera tier/esforço dentro de
`policy.allowedModels`, sem rebaixar a classificação determinística; regras determinísticas
(tier explícito, dimensões, autonomia, permissões, autorização de escrita, provas e Limpeza)
prevalecem, e falha, timeout, indisponibilidade, resposta inválida ou recomendação fora da
política degradam para determinístico com motivo registrado sem interromper o Run. O histórico `decision_observations` passa a registrar
`mode: "active"` com `influencesSelection: true`, `authorizesEffect: false`, snapshot da ativação,
recomendação, escolha efetiva (`source: "decision-model"` ou `"deterministic"`), resultado e
Limpeza, sem segredos nem raciocínio privado
([ADR 0035](adr/0035-ativacao-explicita-de-versao-avaliada-e-recomendacao-na-politica.md)).

A **Task Ratchet** é disparada por relógio (`FACTORY_RATCHET_TICK_MS`, padrão
30 s) ou política dentro dos limites dedicados de manutenção: o Orchestrator
escolhe deterministicamente um item de dívida delimitado, grava seleção,
escopo, evidência e artefato `ratchet-selection` e cria o Run `ratchet`; quando
orçamento ou capacidade dedicados estão esgotados/não configurados ou não há
item, registra motivo e evento sem criar Run, Oferta, Reserva, runtime ou
processo. O Runner executa a mudança delimitada pelo contrato normal de
autorização e `code-delivery`, e Runner, publicação e persistência recusam
diferenciais acima do limite de arquivos/linhas ou fora dos caminhos do escopo;
o PR pequeno segue o mesmo publicador isolado dos demais Runs e fica vinculado
ao Run, commit e evidências. API (`/api/maintenance/ratchet*`,
`/api/runs/:id/ratchet`, `/api/maintenance` e `/api/status`), CLI (`ratchet`,
`run show`, `maintenance` e `status`) e painel acompanham configuração,
itens, seleções, limites e PR ([ADR 0048](adr/0048-task-ratchet-por-relogio-com-pr-pequeno.md)).
O PR pequeno do Ratchet atravessa Automated review em Run novo com identidade
independente, Integration validation a partir da revisão aprovada e integração
em `dev` somente pela operação `authorize-integration` nível 3+ com prova de
revisão aprovada atual e validação atual; abaixo do nível 3 a operação prepara
ou bloqueia com impedimento auditado, sem efeito no remoto. A auditoria da
autorização e da integração registra `reviewRunId`, `reviewVerdict`,
`validationRunId`, commits e limpeza sem segredos nem raciocínio privado
([ADR 0066](adr/0066-ratchet-revisao-independente-integracao-autorizada.md)).

O domínio compartilhado calcula métricas determinísticas de entrega e fluxo a
partir do estado de aceite das specs anteriores, das tentativas e das revisões
persistidas, versionadas por `delivery-flow` v1 e agregadas por Run, projeto e
Missão. `GET /api/metrics`, `POST /api/metrics/snapshots`,
`GET /api/metrics/snapshots` e `/api/metric-definitions` expõem consulta,
versionamento imutável e snapshots históricos; `GET /api/status` inclui
`flowMetrics`, a CLI expõe `metrics`/`status` e o painel mostra cartões e
recortes com a versão da definição. Mudanças de definição criam nova versão sem
alterar snapshots já calculados, e prompts, erros e segredos nunca entram no
cálculo nem nos eventos ([ADR 0039](adr/0039-metricas-versionadas-de-entrega-e-fluxo.md)).
A classificação de falha ambiente versus funcional alimenta a definição
versionada `reliability` v1: `GET /api/metrics?definitionId=reliability` e
`GET /api/status` (`reliabilityMetrics`) expõem `functionalRegressions` e
`infrastructureIncidents` separados e agregados por Run, projeto e Missão; a
CLI expõe `reliability-metrics`/`metrics --definition reliability`/`status` e o
painel mostra cartões e a seção `reliability-metrics` com a versão da
definição. Falha de ambiente nunca incrementa regressão funcional, e prompts,
erros e segredos ficam fora do cálculo e dos eventos
([ADR 0044](adr/0044-metricas-versionadas-de-regressoes-e-incidentes-de-infraestrutura.md)).

O custo por **Entrega aceita** combina, de forma determinística e versionada
(`cost-per-accepted-delivery` v1), o custo real registrado em `attempt_usage`
de todos os Runs do escopo — inclusive tentativas em **Fallback** e Runs sem
entrega aceita, rejeitados ou parciais — com o estado de aceite das entregas:
só Runs com estado aceito entram no denominador, e o resultado é nulo quando
não há entrega aceita. A métrica agrega por Run, projeto e **Missão**,
expõe a versão e o hash da definição e é calculada somente a partir de fatos
estruturados de Runs, eventos de aceite/integração e `attempt_usage`, sem
prompts, erros ou segredos. `GET /api/metrics/cost-per-accepted-delivery`,
`GET /api/status` (`costMetrics`), a CLI (`cost-metrics` e `status`) e o
painel (cartões e seção `cost-metrics`) expõem a métrica com a versão da
definição ([ADR 0045](adr/0045-custo-por-entrega-aceita.md)). `GET /api/costs`, `costs` na CLI e a
página Custos do painel separam despesa real, estimada e rateada com o catálogo `price_catalog`
([ADR 0086](adr/0086-modelo-de-custo.md)). A
primeira escolha de modelo usa o custo por Entrega aceita quando há amostra
([ADR 0087](adr/0087-selecao-por-custo-de-entrega.md)).

A Task Retro é disparada por amostra configurável de PRs integrados
(`projects.retro_config`) ou período definido, dentro dos limites dedicados de
manutenção (`getMaintenanceAdmission` para a Task `retro`), e produz uma
proposta sanitizada e versionada com problema, evidência, hipótese, métrica
esperada, custo estimado, escopo sugerido, origem auditada e artefatos
checksumados, persistida em `retro_proposals` com status `pending` sem criar
Trigger nem Run. A coleta usa somente estado estruturado, métricas e
evidências persistidas (entregas com `integration.granted`, publicação/PR,
provas, checksums de artefatos, agregados de `attempt_usage` e resumos de
métricas), nunca prompt, erro ou conversa do Harness. A proposta é exposta em
`POST/GET/DELETE /api/projects/:id/retro-config`,
`POST /api/projects/:id/retro` (alias `POST /api/retro-proposals`),
`GET /api/retro-proposals`, `GET /api/retro-proposals/:id`,
`GET /api/decisions-center` (alias `/api/decisions`), `GET /api/status`
(`retroProposals`), na CLI (`retro configure|trigger|proposals|show`,
`decisions`, `status`) e no painel (`#retro-proposals`); limites dedicados
esgotados ou não configurados bloqueiam com `retro.blocked` sem proposta, Run
nem Trigger ([ADR 0049](adr/0049-contrato-de-proposta-retro.md)). A decisão
humana sobre a proposta é a operação estruturada única
`decide-retro-proposal` (entrada `proposalId`, `decision`
`accept`/`reject`/`archive` e `reason`, autonomia nível 2 `control`,
`recommendation` apenas advisory), compartilhada por API
(`POST /api/operations`, `/api/operations/decide-retro-proposal` e alias
`POST /api/retro-proposals/:id/decision`), central
(`POST /api/decisions-center/actions`), CLI (`retro accept|reject|archive`) e
MCP (`decide_retro_proposal`). Somente o aceite humano explícito materializa,
na mesma transação, um Trigger `manual` (`retro-proposal-accepted`, origem
`human-decision`/`retro-proposal-accepted`, `decisionId: retro-proposal:<id>`,
identidade `retro-proposal:<id>`) e um Run vinculados à proposta; rejeição e
arquivamento gravam status e motivo em `retro_proposals.decision`, removem a
proposta da fila pendente e não criam Trigger nem Run. A auditoria em
`operations` e os eventos `operation.recorded`/`retro.proposal-decided`
guardam entrada, ator, políticas, decisão e resultado sem segredos nem
raciocínio privado; tentativas bloqueadas ou repetidas são auditadas sem
efeito ([ADR 0065](adr/0065-decisao-humana-sobre-proposta-retro.md)).

As filas por tipo/estado de Run são persistidas em `run_queues` e o regime de cada projeto em
`queue_regimes`, recalculados de forma transacional a partir de `runs` e da política
`reviewQueueThreshold`/`implementationPauseMode`. Quando a fila ativa de Automated review,
Rework e Integration validation excede o limiar, novas Tasks `implement` e `ratchet` são
bloqueadas já no intake (criação de Run, Trigger, retry/resposta humana) e rechecadas no claim,
com `result.reason: "implementation-paused"`, `result.queuePriority`, evento
`queue.implementation-blocked` e motivo registrado, sem Reserva de capacidade nem runtime;
Automated review, Rework, Integration validation e leitura continuam elegíveis. Cada
transição de regime emite `queue.regime-changed`; `GET /api/queues`, `GET /api/status` (`queues`
e `queueRegimes`), a CLI (`status`, `queues`) e o painel (regime e filas) expõem o estado
([ADR 0053](adr/0053-priorizacao-de-filas-e-pausa-de-implement.md)). A pausa e a retomada
explícitas são operações estruturadas confirmadas na camada única (`POST /api/operations` e
`POST /api/operations/:kind`, CLI `implementations pause|resume`) que atualizam
`implementationPauseMode`/`implementationPauseReason` na política do projeto, recalculam
`queue_regimes` e gravam a auditoria e os eventos `queue.regime-changed`/`operation.recorded` na
mesma transação; o motivo sanitizado persiste no regime e nos bloqueios de admissão, sobrevive a
reinício e aparece na central, API e CLI ([ADR 0059](adr/0059-pausa-e-retomada-explicitas-de-implement.md)).

A camada única de operações do Orchestrator (`apps/orchestrator/src/operations.ts`) expõe o
catálogo estruturado de `@software-factory/core` com autonomia por projeto, branch e natureza da
alteração (níveis 0–4), decisões `accepted`/`blocked`/`requires-confirmation` e auditoria
sanitizada persistida em `operations` com evento `operation.recorded`. Recomendações de modelo ou
classificador são registradas separadas da escolha efetiva e nunca autorizam efeitos; operações
irreversíveis ou que alteram autonomia/integração/publicação exigem confirmação humana
estruturada, integração exige nível 3+, publicação exige nível 4 e a promoção `dev`→`main` é
sempre recusada. A primeira operação executável, **Criar Trigger**, atravessa domínio,
persistência e Orchestrator por `POST /api/triggers` (e CLI `trigger create`), grava Trigger, Run
e auditoria na mesma transação, deduplica por identidade e lista a trilha em
`GET /api/operations` e CLI `operations`; `POST /api/operations` (e `POST /api/operations/:kind`)
expõe o envelope genérico e executa também **Pausar/Retomar implementações** com confirmação
estruturada, nível 2, motivo sanitizado persistido e transição de regime auditada
([ADR 0054](adr/0054-operacoes-estruturadas-autonomia-e-auditoria.md),
[ADR 0059](adr/0059-pausa-e-retomada-explicitas-de-implement.md)).

A operação `authorize-publication` publica em ambiente autorizado somente com autonomia efetiva
nível 4 na natureza `publication`, ambiente permitido por `allowedEnvironments` (padrão
`staging`), confirmação humana estruturada e prova aplicável da entrega aceita (provas
`delivery`, `verification` e revisão independente aprovada atuais contra a base observada).
Níveis inferiores, ambiente não autorizado e prova ausente/obsoleta são bloqueados com auditoria
sanitizada; a operação aceita persiste `run_environment_publications` com provas checksumadas,
transita para Entrega publicada e é idempotente na repetição, exposta em `GET`/`POST
/api/runs/:id/environment-publication`, `POST /api/operations`, CLI (`run publish`, `run show`,
`run proofs`, `decisions`) e central/painel
([ADR 0061](adr/0061-publicacao-em-ambiente-autorizado-e-entrega-publicada.md)).
A operação `authorize-integration` integra em `dev` somente com autonomia efetiva nível 3+ no
contexto de projeto/branch/natureza `integration`, confirmação humana estruturada, prova
`validation` atual para o commit aprovado contra a base observada e, para Runs de escrita como
`implement`, `rework` e `ratchet`, prova `review` independente aprovada atual; níveis 0–2 apenas preparam a
composição e registram o impedimento como operação bloqueada, sem efeito. A execução usa clone
temporário `--shared --no-checkout` fora do checkout principal do projeto, confere a base exata,
faz merge `--no-ff` do commit aprovado, envia a branch ao remoto sem force push, verifica o topo
remoto, remove o workspace e registra `cleanup` na auditoria. A transação grava `run_integrations`,
`operations` e eventos `integration.granted`/`integration.recorded`/`operation.recorded` sem
segredos nem raciocínio privado, e a observação da base avança invalidando provas anteriores. A
promoção `dev`→`main` (`promote-dev-to-main` e `branch: "main"`) é sempre bloqueada pela IntraCode,
mesmo em nível 4 com confirmação, e `main` permanece humana. API
(`POST/GET /api/runs/:id/integration`, aliases `POST /api/runs/:id/promotion` e
`POST /api/projects/:id/promotion`, e `POST /api/operations` com `kind`
`authorize-integration`/`promote-dev-to-main`), CLI
(`run integrate`, `run promote`, `run show`, `run proofs`, `decisions`, `operations`) e a central
expõem a decisão, a auditoria, o registro persistido e o estado `delivery-integrated`
([ADR 0057](adr/0057-integracao-em-dev-publicacao-e-autonomia.md)). A central de decisões é
uma leitura determinística e sanitizada das tabelas persistidas — sem nova tabela nem conversa do
Harness — exposta em `GET /api/decisions-center` (alias `GET /api/decisions`), na CLI
`decisions` e no painel: reúne Runs bloqueados com motivo, pacote de contexto verificado,
artefatos e evidências, decisões pendentes e aprovações derivadas de `operations`, revisões,
filas por tipo/estado e os cinco estados de aceite distintos
([ADR 0056](adr/0056-central-de-decisoes.md)).

As decisões humanas executam pela mesma camada única (`executeOperation`) em
`POST /api/operations`, `POST /api/decisions-center/actions` (superfície `web`), nos aliases
`POST /api/runs/:id/respond` e `/requeue` e na CLI (`run respond`, `run retry`, `decision
approve|reject`, `operation cancel`): responder a bloqueio exige motivo e conteúdo estruturado,
cria Trigger/Run `human-response` vinculados ao Run anterior e ao contexto sem alterar o Run
bloqueado, recusa texto livre e deduplica respostas repetidas; retry cria sucessor com linhagem
`retry`; aprovar/rejeitar decisão e cancelar operação pendente exigem motivo, usam a operação
alvo pendente, registram escolha efetiva separada de recomendação, resolvem a decisão na central
e produzem auditoria sanitizada em `operations`/`operation.recorded`
([ADR 0058](adr/0058-decisoes-humanas-operacoes-e-auditoria.md)).

O Runner executa o Harness e a verificação por um `SandboxAdapter`
(`apps/runner/src/sandbox.ts`): no host ou em um contêiner Docker por comando, com a worktree
montada. Autoridade, credenciais, Git e entrega ficam no Runner
([ADR 0088](adr/0088-sandbox-por-comando.md)).

O projeto com `policy.browse` dá ao Run um navegador: `apps/browse` expõe `packages/browse` ao Harness
por MCP, com todo o tráfego limitado às origens do projeto
([ADR 0089](adr/0089-navegador-com-escopo.md)). `packages/tool-server` guarda o protocolo comum a
`apps/mcp`, `apps/browse` e `apps/integrations`.

O **Cofre** separa decidir de abrir ([ADR 0094](adr/0094-cofre-e-broker.md)). A CLI sela o valor com a
chave pública; o Orchestrator guarda o valor selado (`vault_secrets`), confere a Concessão
(`vault_grants`) e grava cada uso (`vault_uses`); o Broker (`apps/vault`), em outro processo e atrás de
um socket local, tem a chave privada e faz a chamada. As regras de uso ficam em
`packages/core/lib/secret-use.ts`, a cifra em `packages/vault` e o catálogo de serviços, com ações
fechadas, em `packages/integrations` ([ADR 0098](adr/0098-catalogo-de-integracoes.md)).
Pessoas usam `GET /api/vault`, `GET /api/vault/uses`, `POST /api/vault/secrets` e
`POST /api/vault/rekey`; conceder, revogar e apagar são Operações. O Runner abre, para cada Run com
Concessão, um socket próprio em `/tmp/sf-run-*`, que some com o Run. `apps/integrations` e `apps/browse`
pedem por ele, e o Runner repassa com a autoridade do Run a `GET /api/runs/:id/integrations`,
`POST /api/runs/:id/integration-calls` e `POST /api/runs/:id/secret-releases`. Os processos do agente não
recebem endereço nem credencial do Orchestrator.

As **Variáveis do projeto** legíveis ficam em `project_variables` e as secretas, no Cofre
([ADR 0099](adr/0099-variaveis-do-projeto-e-configuracoes.md)). O Runner as pede com a ação `process` e as
entrega só à aplicação, à auditoria e à verificação; `apps/browse` as busca em `/environment` no socket do
Run. Pessoas usam `GET /api/projects/:id/variables` e as Operações `set-variable` e `remove-variable`.

As **Configurações da IntraCode** são os arquivos de ambiente dos serviços instalados.
`GET|POST /api/factory/settings` os lê e grava, dentro da lista de
`apps/orchestrator/src/factory-settings.ts`, e registra quem mudou o quê em `factory_setting_changes`, sem
o valor.

O **QA** julga o que foi entregue pelo que uma pessoa consegue fazer
([ADR 0095](adr/0095-qa-por-intencao.md)). Uma Avaliação (`qa_assessments`) cria um Run da Task `qa` por
execução (`qa_executions`). O Runner lê o que fazer em `GET /api/runs/:id/qa`, prepara a worktree no
commit avaliado, roda a auditoria sem agente e abre a jornada para o Harness, com `apps/browse` e
`packages/browse`. O relatório e os arquivos (`qa_files`) voltam por `POST /api/runs/:id/qa`, com
fencing. O veredito sai de `packages/core/lib/qa-verdict.ts`. Pessoas leem `GET /api/qa`,
`GET /api/qa/:id` e `GET /api/qa/files/:runId/:nome`; começar, confirmar, relatar e parar são Operações.
`qa_regressions` guarda os caminhos que as auditorias repetem.

O **Despachante** responde a uma pessoa com um Run por mensagem
([ADR 0096](adr/0096-despachante.md)). `dispatcher_turns` guarda a mensagem, o retrato da IntraCode daquele
momento e a resposta; `dispatcher_commands`, os comandos e quem respondeu a cada um. O Runner entrega a
resposta no artefato `run-summary`, e `packages/core/lib/dispatcher.ts` a confere contra o retrato.
Os comandos passam pela camada de Operações. Pessoas usam `GET /api/dispatcher`,
`POST /api/dispatcher/messages` e `POST /api/dispatcher/commands/:id`. Um Runner não alcança essas rotas.

As **Escolhas** ([ADR 0097](adr/0097-escolhas-dos-agentes.md)) chegam pelo mesmo artefato, ficam em
`agent_choices` e são lidas em `GET /api/choices`; respondê-las é a Operação `review-choice`.
Os eventos `dispatcher.answered`, `dispatcher.command`, `choices.recorded`, `choices.refused` e
`choice.reviewed` são do Run e saem por `GET /api/stream`.

A **Spec** é construída em conversa: cada mensagem cria um Run `decompose` somente leitura, e uma
pessoa aprova a versão que leu. `discuss-spec`, `publish-spec` e `dispatch-spec` são Operações
([ADR 0085](adr/0085-spec-por-conversa.md)). A ordem dos Runs despachados vem do **grafo de trabalho**:
um recorte bloqueado não é ofertado, e recortes com caminhos em comum não andam ao mesmo tempo
([ADR 0081](adr/0081-grafo-de-trabalho-na-fila.md)).

O Runner entrega ao Harness um **Perfil de agente** versionado e um contexto em camadas, com orçamento
de tokens. Regras e contrato nunca são cortados; evidência que não cabe vira páginas em arquivo
([ADR 0082](adr/0082-perfis-de-agente-e-orcamento-de-contexto.md)). As **skills** do projeto são lidas do
commit base, só quando `policy.skills` as libera, e ficam registradas com versão e checksum
([ADR 0091](adr/0091-skills-do-projeto.md)).

A **Retro** parte da causa que se repete em pelo menos três Runs distintos
([ADR 0092](adr/0092-retro-pela-causa-repetida.md)). Uma mudança de CI passa por um **Experimento de
CI**, medido antes e depois; a que é recusada gera um Run que a desfaz
([ADR 0090](adr/0090-experimento-de-ci.md)).

Uma **release** é um commit instalado à parte do checkout, com ativação conferida e volta para a
anterior. A automanutenção exige Orçamento próprio e nunca roda do checkout em uso
([ADR 0093](adr/0093-releases-instaladas-e-automanutencao.md)).

A superfície MCP (`apps/mcp`) é um adaptador stdio JSON-RPC 2.0 fino sobre a mesma camada única:
expõe uma ferramenta por operação do catálogo (mais `natural_language_command`,
`get_decisions_center`, `list_operations` e `get_operation`) e encaminha operações para
`POST /api/operations` e comandos para `POST /api/commands`, forçando `actor.surface = "mcp"` e
sem política, confirmação ou efeito próprios. O Orchestrator recusa `Host` fora da lista permitida,
`Origin` de outro host e POST não JSON; fora do loopback, toda requisição precisa de token ou identidade do
Tailscale Serve ([ADR 0080](adr/0080-acesso-autenticado-pela-tailnet.md));
paridade API/CLI/MCP cobre estado, decisão de política e auditoria sanitizada, incluindo
confirmação, autonomia, validação de integração, publicação nível 4 e recusa permanente de
promoção `dev`→`main`. O contrato MCP e a evolução de autenticação estão no
[ADR 0062](adr/0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md).

Comandos humanos em linguagem natural são interpretados deterministicamente no domínio
(`interpretNaturalLanguageCommand` de `@software-factory/core`) como uma operação estruturada
proposta, com campos extraídos, sem executar efeitos; o Orchestrator (`executeNaturalLanguageCommandOperation`)
delega à mesma `executeOperation` com `input.command` sanitizado, avaliando política e autonomia
por projeto/branch/natureza antes de qualquer efeito, exigindo confirmação humana estruturada para
operações irreversíveis ou de controle/integração/publicação e registrando recomendação separada da
escolha efetiva. `POST /api/commands`, `POST /api/decisions-center/actions` e a CLI
`command "TEXTO" --project ID` usam o mesmo contrato; o painel envia o mesmo corpo e propostas
pendentes aparecem na central; auditoria sanitizada em `operations`/`operation.recorded` inclui
entrada, políticas, alternativas, recomendação, escolha efetiva e resultado, sem segredos nem
raciocínio privado ([ADR 0060](adr/0060-comandos-em-linguagem-natural-como-operacoes-estruturadas.md)).

A política de automanutenção identifica mudanças na própria IntraCode pelo projeto
consumidor e pela seção `policy.selfMaintenance` (repositórios da IntraCode também
são reconhecidos por identidade, independentemente da Task). Runs de mudança da
IntraCode só são integrados com Revisão independente aprovada e aprovação humana
explícita vinculada a `self-maintenance:<runId>:<evaluatedCommit>`; sem
aprovação, `POST /api/runs/:id/integration` responde `409` com
`human-approval-required`/`human-approval-rejected`, sem substituir a revisão
(`independent-review-required`). A decisão humana é uma operação
`approve-decision`/`reject-decision` persistida em `operations` com origem,
decisão e resultado sanitizados (`operation.recorded` e
`self-maintenance.decision`), exposta em `GET /api/runs/:id/self-maintenance`,
`POST /api/runs/:id/self-maintenance/approval`, `run self-maintenance`,
`run self-maintenance-approve|reject`, central de decisões (`selfMaintenance` e
pendência `self-maintenance-approval`) e painel (`#self-maintenance`)
([ADR 0063](adr/0063-politica-automanutencao-revisao-humana.md)).

O Orchestrator registra `origin` e `lineage` sanitizados de Triggers e Runs em
todas as origens (manual, GitHub, decisão humana e automação: revisão, Rework,
validação e criação direta), incluindo a cadeia de nós trigger/run e
`selfMaintenanceRunIds`. Um novo Trigger de automanutenção derivado de Run que
mudou a própria IntraCode ou de cadeia recursiva é recusado com motivo
`recursive-self-maintenance-trigger` e auditoria (`operation` bloqueada em
`POST /api/triggers`, evento `trigger.rejected` com origem, linhagem, motivo e
resultado sem segredos), sem criar Run nem runtime; `POST /api/runs/:id/respond`
e `/requeue` e o intake GitHub de resposta aplicam a mesma proibição. Trabalho
manual novo na IntraCode continua permitido, e GET `/api/triggers`, detalhe/listagem
de Runs, `/api/status`, CLI `triggers` e painel expõem origem, linhagem e a
recusa
([ADR 0064](adr/0064-proibicao-trigger-recursivo-automanutencao.md)).

Automated review roda como Run novo, somente leitura, agendado de forma idempotente a partir de um
Run de escrita `succeeded` com `code-delivery` e contexto persistidos. O novo Run recebe contexto
derivado do pacote de contexto e das evidências de origem, sem reutilizar sessão do Harness, e o
Runner materializa worktree descartável no commit avaliado sem permissão de escrita. O contrato
`review` vincula Run de origem, base ref/commit, commit avaliado, diferencial, verificações
determinísticas do Runner com resultado/checksum e evidências checksumadas (`diff`, `report`,
`run-summary`, `source-context`, `source-delivery`), com identidade de revisão (Run de origem,
Runner, papel e agente/harness), veredito e achados estruturados (severidade,
arquivo/localização, descrição e evidência). O domínio rejeita autoaprovação quando o revisor
coincide com quem produziu ou corrigiu o commit avaliado; vínculo ausente, commit divergente,
verificação ausente/reprovada ou evidência faltante tornam a revisão inválida. O Orchestrator
valida na transação de `succeeded`, grava `run_reviews` e provas `review` vinculadas à base/commit
do artefato, e expõe revisão, identidade e vínculo em eventos (`review.scheduled`,
`review.recorded`, `review.approved`, `review.rejected`, `review.environment_failed`),
`GET /api/runs/:id/review`, API/CLI e painel. Falha de ambiente no Run de revisão é reportada
como ambiente, sem achado funcional ([ADR 0050](adr/0050-revisao-automatizada-em-run-novo-e-vinculada-ao-commit.md)).

Achados delimitados de uma revisão criam uma Task Rework em Run novo na mesma transação, com o
`baseRef`/`baseCommit`/`evaluatedCommit` exatos e os achados estruturados. O Rework executa em
worktree isolada partindo do commit revisado, mantém o contrato `code-delivery` vinculado à base
original, produz novo commit/evidências e o publicador atualiza o mesmo PR em rascunho no branch
da linhagem (`branch_owner_run_id`). O Rework `succeeded` dispara nova Automated review em Run
novo com identidade de revisor independente. A política `maxReworkAttempts` (padrão 2) controla o
limite de tentativas; ao esgotar, o Run de revisão termina `blocked` com
`result.reason = "rework-limit-exhausted"` e registro `run_reworks.status = "exhausted"` sem criar
novo Run nem esperar dentro do Run. Eventos `rework.scheduled`, `rework.completed`,
`rework.exhausted` e `rework.failed`/`rework.blocked`, endpoints `GET /api/runs/:id/rework` e
`GET /api/runs/:id/lineage`, campos `rework`/`lineage` em detalhe/listagem/status/revisão, CLI
(`run show`, `run rework`, `run lineage`) e coluna `Linhagem` do painel auditam
achado→Rework→commit→revisão
([ADR 0051](adr/0051-rework-a-partir-de-achados-delimitados.md)).

O modelo de aceite distingue cinco estados — Run encerrado (`run-closed`), Entrega persistida
(`delivery-persisted`), Entrega integrada (`delivery-integrated`), Entrega aceita
(`delivery-accepted`) e Entrega publicada (`delivery-published`) — todos implementados.
`@software-factory/core` expõe `evaluateAcceptanceState`; Entrega integrada exige Run
`succeeded`, Entrega persistida e registro `run_integrations` com status `integrated` para o
commit esperado, Entrega aceita exige provas `delivery`, `verification` e `review` atuais com
Revisão independente aprovada sobre o commit atual, e Entrega publicada exige registro
`run_environment_publications` com status `published` para o commit esperado; verificação
ausente (`missing-proof`), revisão ausente/não aprovada (`review-not-approved`) ou prova
obsoleta/divergente (`stale-proof`) são recusadas com `acceptance.refused`. O veredito de revisão é publicado de forma idempotente em
`review_publications` e comentado no PR publicado ou Issue vinculados ao commit SHA exato via
`renderReviewComment`/`parseReviewComment`, com eventos `review.comment_published`/
`review.comment_failed` sem segredos. A auditoria do aceite registra identidade do produtor, do
revisor e do autor do Rework, commit e evidências checksumadas; API, CLI e painel expõem
`acceptance` (`state`, `stateLabel`, `states`), eventos de aceite e a coluna `Aceite`
([ADR 0052](adr/0052-modelo-aceite-cinco-estados-e-publicacao-veredito.md)).

A Task Integration validation valida a composição entre o commit aprovado e a base atual quando
a Revisão automatizada aprova o candidato ou quando `dev` avança, em worktree isolada, sem
invocar o Harness. O Orchestrator persiste `run_validations` e agenda o Run de forma idempotente
(eventos `validation.scheduled`), o Runner testa o merge sem commit e restaura a worktree limpa,
e o artefato checksumado `integration-validation` registra `baseRef`, `baseCommit`,
`evaluatedCommit`, base da revisão, veredito `valid`/`conflict`, arquivos em conflito e árvore
composta. Prova `validation` só é criada para composição `valid`; conflito registra evidência
consultável e emite `validation.recorded`/`validation.conflict` com `requiredAction: "rework"` e
`validation-not-valid` no gate de integração, enquanto divergência de base/commit gera
`stale-proof` e exige nova validação. Avanço da base invalida provas anteriores com
`proof.invalidated`/`project.base-advanced` e dispara nova validação; `GET /api/runs/:id/validation`,
API/CLI (`run validation`) e painel (coluna `Validação`) expõem a evidência sem segredos nem
raciocínio privado ([ADR 0055](adr/0055-task-integration-validation-e-composicao.md)).

A retenção é configurada por projeto em `policy.retention.ttlSeconds` para artefatos persistidos
(`artifact`), cópias de recuperação (`recovery-copy`), resultados de Runs antigos (`run-result`) e
áreas de recuperação (`recovery-area`). Entregas aceitas, em revisão ou em integração ficam
protegidas até o estado terminal aplicável e o prazo; a expiração só gera candidatos de Limpeza
avaliados pelas mesmas provas de propriedade, zero consumidores e persistência, nunca removendo
recurso compartilhado ou desconhecido. O Orchestrator limpa conteúdo de artefatos e resultados
antigos elegíveis sob demanda e periodicamente, e o Runner limpa cópias/áreas de recuperação
elegíveis relatando itens e limpezas; registros e eventos `retention.expired`/`retention.cleaned`
são idempotentes com motivo e espaço liberado, visíveis em `GET /api/retention` e
`bun run sf -- retention` ([ADR 0067](adr/0067-retencao-por-projeto-e-expiracao-via-limpeza.md)).

Evidências visuais originais de interface seguem o contrato `visual-evidence`
([ADR 0070](adr/0070-evidencias-visuais-originais-e-armazenamento-binario.md)): o Orchestrator
valida bytes e metadados deterministicamente (tipo, tamanho, dimensões reais extraídas da imagem,
checksum, vínculo à base/commit, segredos e recusa de miniatura/derivado como original) em
`POST /api/runs/:id/visual-evidence`, persiste metadados e bytes separados no PostgreSQL fora da
worktree e expõe listagem, metadados e conteúdo original byte a byte em
`GET /api/runs/:id/visual-evidence[/:evidenceId[/original]]`, além de anexar `visualEvidence` em
detalhe/listagem/status. Miniaturas são derivadas apenas para navegação
([ADR 0071](adr/0071-miniaturas-derivadas-apenas-para-navegacao.md)): geradas sob demanda em
`GET /api/runs/:id/visual-evidence/:evidenceId/thumbnail` com `role: "derived"`, `original: false`,
dimensões/checksum próprios e vínculo `derivedFrom` ao checksum original, persistidas em
`visual_evidence_derivatives`/`visual_evidence_derivative_bytes` sem alterar o original, expostas
em `derivatives` nos metadados e recusadas como captura original. Eventos
`visual-evidence.recorded`/`validated`/`rejected`/`derived` auditam criação, validação, recusa e
derivação sem segredos; CLI (`run visual-evidence`, `run show`) e painel distinguem `original`
de `derivada (não original)`/`miniatura` e listam resolução, cenário, dispositivo, checksum e
vínculo.

O contrato de captura `visual-capture-contract` ([ADR 0073](adr/0073-contrato-de-captura-no-runner-harness.md))
é aceito em `POST /api/runs` (`captureContract`), persistido em
`runs.visual_capture_contract` e exposto em `visualCaptureContract`; cenários obrigatórios
declaram dispositivo/viewport, passos e resultado esperado. No Run, o Runner grava o contrato em
`runs/<runId>/visual-capture-contract.json`, cria a área autorizada
`runs/<runId>/visual-evidence/` fora da worktree e entrega ao Harness caminho, variáveis
`FACTORY_VISUAL_CAPTURE_CONTRACT`/`FACTORY_VISUAL_EVIDENCE_DIR` e instruções no prompt. O Harness
grava imagens originais e o manifesto `manifest.json`; o Runner lê apenas dessa área (recusando
symlink, caminho externo, tamanho excessivo, segredos, metadados ausentes, derivados e vínculo
divergente), valida cobertura e envia os originais em lote atômico pelo endpoint de evidência
com fencing ([ADR 0077](adr/0077-entrega-atomica-de-capturas-visuais.md)); falha de qualquer
captura desfaz o lote inteiro e nenhuma captura parcial fica persistida. O Orchestrator revalida
correspondência exata ao cenário contratado e recusa `succeeded` enquanto a
cobertura estiver incompleta (`missing-capture`), expondo `visualCaptureContract` e
`visualCaptureCoverage` em API, CLI (`run show`) e painel. O piloto cobre o aceite com imagem
de fixture recuperada sem o Runner e as recusas de captura ausente/parcial, resolução reduzida,
derivado, metadados faltando, vínculo divergente e divergência de contrato.

Referências aprovadas (protótipos/design system) seguem o contrato
`approved-reference` ([ADR 0072](adr/0072-referencia-aprovada-versionada.md)): são cadastradas
por projeto, cenário e dispositivo/viewport com origem e tipo de origem, validadas
deterministicamente contra os bytes reais (formato, dimensões, tamanho, checksum SHA-256 e
segredos) em `POST /api/projects/:projectId/references`, versionadas de forma monotônica e
idempotente (`referenceVersion`) e imutáveis no PostgreSQL (metadados em `approved_references` e
bytes originais em `approved_reference_bytes`, com bloqueio de mutação). Retries idênticos
devolvem a mesma versão; novos bytes ou metadados criam nova versão preservando as anteriores. A
API (`GET /api/projects/:projectId/references[/:referenceId[/original]]`) e a CLI (`references`,
`reference add`, `reference show`, `reference original --output`) listam e recuperam cada versão
byte a byte sem o Runner original; eventos `approved-reference.recorded`/`rejected` auditam a
criação sem segredos.

Revisão visual independente de interface segue o contrato `visual-review`
([ADR 0074](adr/0074-revisao-visual-independente-contra-referencia.md)): quando um Run de
escrita com `visual-capture-contract` termina `succeeded`, o Orchestrator agenda
`automated-review` em Run novo e também `visual_reviews` (`scheduled`). O Runner materializa as
capturas originais e as referências aprovadas mais recentes por cenário/dispositivo fora da
worktree, inclui versão/referência/dispositivo/cenário no prompt somente leitura e produz o
artefato `visual-review` com verificações determinísticas de formato, dimensões, checksum e
vínculo, veredito e achados estruturados (`referenceId`, `referenceVersion`, `device`,
`scenario`, `deviation`, `severity`, `evidence`). O Orchestrator revalida bytes originais,
referências, contrato, cobertura, checks, vínculo exato e independência do revisor na transação
de `succeeded`, recusando aprovação com captura ausente/inválida/de outro commit, referência
ausente/divergente, verificação faltante/reprovada ou desvio bloqueante. `GET
/api/runs/:id/visual-review`, `GET /api/runs/:id/review` (`visualReview` e
`visualReviewContext`), detalhe/listagem/status, CLI (`run visual-review`, `run show`) e painel
(`Revisão visual`) expõem veredito, referências/versões, resolução, cenário, dispositivo,
checksum, vínculo, validade, motivo da obsolescência e achados; eventos
`visual-review.*` auditam sem segredos.

O gate de aceite de interface e a obsolescência da revisão visual seguem o
[ADR 0075](adr/0075-gate-de-aceite-e-obsolescencia-da-revisao-visual.md):
`@software-factory/core` expõe `evaluateVisualReviewValidity` e
`evaluateVisualReviewAcceptance`; `evaluateAcceptanceState` exige, para Runs com
contrato de captura, revisão visual `current` aprovada, cenários obrigatórios cobertos,
capturas originais válidas (bytes/metadados, dimensões, formato, checksum, vínculo e
verificações determinísticas) e referências aprovadas vigentes com bytes originais
revalidados na verificação completa; listagem/status usam um resumo por metadados sem reler
binários. Captura ausente,
inválida, reduzida, sem metadados, derivada, de outro commit/base ou revisão obsoleta
bloqueia o aceite com `acceptance.refused`. A observação da base do projeto marca
`visual_reviews` divergentes como `stale` (`base-advanced`/`base-ref-mismatch`) e o
cadastro de nova versão de referência aprovada marca revisões finalizadas que usavam a
versão anterior como `stale` (`reference-version-changed`), ambos com detalhes,
`invalidated_at`, evento idempotente `visual-review.invalidated` nos Runs de origem e de
revisão e `invalidated_by_commit` quando a invalidação decorre de base/commit ou Rework
(na troca de referência o commit fica nulo e a referência é registrada em `stale_details`).
Revisão obsoleta exige
nova execução ou Rework e nunca autoriza aceite; API, CLI e painel expõem
validade, motivo e estado de aceite.

Rework de interface ([ADR 0076](adr/0076-rework-visual-novas-capturas-e-nova-revisao.md))
fecha o ciclo de correção visual: achados visuais delimitados são mapeados para achados de
Rework (`visualFindingsToReviewFindings`/`mergeVisualFindingsIntoReviewDecision`), o novo Run
`rework` herda `visual_capture_contract`, coleta novas capturas originais vinculadas ao novo
commit produzido e, ao terminar `succeeded`, marca as revisões visuais anteriores do Run de
origem como `stale` (`evaluated-commit-mismatch`, evento `visual-review.invalidated`) e
agenda nova Revisão automatizada em Run novo com nova identidade e referência vigente. A
validação de capturas do Rework usa o commit do artefato `code-delivery` como vínculo
avaliado. A linhagem expõe `visualReview` nos passos de revisão, `captures` e contrato no
passo de Rework e passos `capture` com evidência, cenário, dispositivo, dimensões, checksum
e vínculo em API/CLI/painel; capturas e revisões anteriores permanecem auditáveis, mas
não autorizam aceite.

O painel ([ADR 0084](adr/0084-painel-web.md)) vive em `apps/web`, é servido pelo Orchestrator como
arquivos estáticos e só usa a API. Cancelar, redirecionar e pedir correção de um Run são Operações
estruturadas ([ADR 0083](adr/0083-controle-de-run-por-operacao.md)).

## Requisitos de segurança

- Nenhum Runner recebe permissão além da política do projeto.
- Credenciais dos serviços da IntraCode ficam no ambiente de cada processo; segredos dos projetos ficam
  selados no Cofre, e só o Broker os abre ([ADR 0094](adr/0094-cofre-e-broker.md)). Nenhum deles aparece
  em eventos ou artefatos.
- A limpeza exige identidade local comprovada; nome de arquivo ou porta não basta.
- A reserva de recurso compartilhado só governa admissão: não autoriza criar, alterar ou remover o
  recurso subjacente nem concede propriedade para Limpeza.
- O Orchestrator nunca executa comandos diretamente no checkout principal do projeto consumidor.
