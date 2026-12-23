# Implementação por etapas

## Objetivo do corte de 17/12/2026

Colocar a primeira vertente real da IntraCode rodando em um projeto consumidor: Orchestrator persistente, Runner local
com métricas reais, admissão por capacidade, Explore em worktree isolada com OpenCode, artefato
verificável e limpeza segura.

## Executado neste corte

- [x] Domínio: classificação determinística, seleção por tier, cadeia de fallback, admissão por lote e
  política de limpeza (`packages/core`).
- [x] Persistência PostgreSQL para projetos, Runners, Runs, eventos e artefatos (`packages/store`).
- [x] Orchestrator HTTP, health check do banco e dashboard local (`apps/orchestrator`).
- [x] Runner com CPU, carga, memória, swap e disco reais; heartbeat; polling; worktree destacada;
  OpenCode com `--standalone`, modelo e esforço; timeout; fallback; entrega com checksum.
- [x] Piloto de leitura: entrega textual recuperável pelo PostgreSQL, retomada por manifesto e
  remoção sem força da worktree intacta. Alterações ficam no local para recuperação manual.
- [x] CLI para cadastro, criação, inspeção, espera e repetição de Run bloqueado (`apps/cli`).
- [x] Reservas atômicas de recursos compartilhados na admissão ([ADR 0010](adr/0010-reservas-recursos-compartilhados.md)): chaves opacas
  normalizadas com escopo de host/projeto validado, tabela
  `shared_resource_reservations` com exclusividade ativa, TTL por política/escopo, renovação
  apenas por progresso confirmado (`harness-output`, `harness-step`, `run-event`, evento de
  execução ou progresso explícito no heartbeat), permit em duas fases antes de qualquer processo,
  watchdog de autoridade no Runner, perda de autoridade após expiração e reconciliação periódica e
  sob demanda idempotente preservando o trabalho, com API/CLI de reservas e eventos `resource.*`
  sem segredos.
- [x] Execução real de `Explore` no projeto consumidor, registrada em
  [2026-12-17-primeiro-smoke.md](operations/2026-12-17-primeiro-smoke.md).

## Correções do piloto

- `bun run check`: cobre decisão de acesso, pressão de memória, timeout, consumidor ativo,
  alterações, commit local, corrupção e perda da resposta de sincronização.
- `bun run test:pilot`: requer Git, `lsof`, `psql`, PostgreSQL local com permissão de criar banco e
  portas 14310, 14311 e 14312 livres. Cria banco e clone temporários; substitui apenas o OpenCode.
  Confirma bloqueio, retry com identidade nova, resposta humana, heartbeat ativo, timeout, fallback,
  403, reinício, reservas compartilhadas com escopo de host/projeto, permit em duas fases sem
  processo antes da confirmação, conflito com Runner real, TTL por política/escopo, renovação por
  progresso (heartbeat explícito, evento de execução e passos do Harness), watchdog que interrompe
  Harness silencioso na expiração, preservação de trabalho sujo, reconciliação de Runs sem linhas
  de reserva, tomada imediata após expiração antes do ciclo periódico, concorrência sem duplicar
  eventos, liberação idempotente e eventos sem segredos; expiração por TTL, orçamento de cache com
  excedente pendente, limpeza periódica e sob pressão, retomada idempotente da limpeza após
  reinício, limpeza idempotente com recuperação (inclusive bundle de commits locais e área de
  recovery visível como pendência própria), recursos de produção (cache, temporários, descendente
  de serviço local, banco contratado pelo adapter), banco próprio removido, conexão ativa adiando
  a limpeza, banco desconhecido listado e intacto, manifesto/recovery/desconhecidos verificados e
  estágio/pendências reais atualizados em API/CLI/dashboard (cliente extraído e exercitado com os
  dados atuais), pacote de contexto recuperável/verificável com finalização terminal e evento
  `context.finalized`, falha segura de empacotamento sem recriação de artefato removido/corrompido,
  adulteração/remoção do artefato sem sucesso falso e reinício com cópia local preservada;
  integração GitHub (Triggers de Issues), Decompose com sub-Issues/comentário, bloqueio comentado
  com resposta humana, autorização de Tasks de escrita, contrato `code-delivery`, publicador
  isolado com branch próprio/push verificado/PR em rascunho, limpeza após publicação e
  sanitização de segredos em eventos e artefatos.
  Evidência registrada em
  [2026-12-18-spec-1-piloto-inventario-limpeza.md](operations/2026-12-18-spec-1-piloto-inventario-limpeza.md).
- [Contrato de operação](adr/0005-piloto-seguro.md): restrições do piloto e retomada.

## Contexto por Run (0.1.1)

- [x] Esquema versionado, serialização determinística, checksum SHA-256, limite configurável,
  truncamento explícito de campos resumíveis e rejeição de segredos/raciocínio privado
  (`packages/core`).
- [x] Persistência versionada como artefato `run-context` no Orchestrator (snapshot de execução em
  `context.packaged` e finalização única terminal em `context.finalized`), API
  `GET /api/runs/:id/context`, CLI `run context` e falha segura para contexto
  ausente/corrompido/divergente ou de versão desconhecida, sem recriar artefato removido.
- [x] Linhagem explícita (`previous_run_id`/`lineage_kind`) para retry e resposta humana sem alterar
  o Run bloqueado; [ADR 0011](adr/0011-contexto-por-run.md).
- [x] Bloqueio vinculado a Issue comenta motivo e link de inspeção; resposta humana por
  comentário no Issue ou API/CLI cria Trigger deduplicado e novo Run `human-response`;
  [ADR 0024](adr/0024-bloqueio-resposta-humana.md).
- [x] Cópia do contexto no Runner fora da worktree e retomada/reconciliação a partir do contexto
  persistido.

## Restante de 0.1.1, ainda sobre o projeto consumidor

Resultado utilizável: a IntraCode deixa de acumular recursos que ela própria criou e preserva contexto
suficiente para retomada sem reconstruir conversa.

- [x] inventariar caches, diretórios temporários, bancos de teste e processos por identidade de Run;
- [x] implementar expiração e limpeza idempotente desses recursos, sempre depois da prova de persistência;
- [x] acrescentar locks por recurso compartilhado (por exemplo, migrações e portas) com TTL e reconciliação;
- [x] empacotar contexto mínimo por Run para retomada sem reconstruir conversa (persistência,
  API/CLI, linhagem, cópia no Runner fora da worktree e retomada/reconciliação pelo contexto
  persistido);
- [x] testar perda do host e restauração de código antes de autorizar escrita.

Já entregue nesta etapa (`0.1.1`): inventário e prova de propriedade por identidade de Run (#14),
limpeza idempotente de worktree, diretórios, caches e processos com recuperação e admissão sem
resíduo (#15), adapter local de bancos temporários com proveniência PostgreSQL, verificação de
sessões ativas e encerramento de navegador/serviço local por identidade e diretório de runtime (#16,
[ADR 0008](adr/0008-bancos-temporarios-e-servicos-locais.md)), expiração/TTL por tipo, orçamento
de cache por Runner/projeto, limpeza periódica na reconciliação e limpeza sob pressão de disco com
retomada após crash/reinício (#17,
[ADR 0009](adr/0009-expiracao-orcamento-de-cache-e-limpeza-periodica-sob-pressao.md)), locks por
recurso compartilhado com TTL e reconciliação junto das reservas compartilhadas
([ADR 0010](adr/0010-reservas-recursos-compartilhados.md) e
[ADR 0017](adr/0017-reserva-capacidade-ttl-renovacao-e-reconciliacao.md)), e contexto por Run com
persistência versionada, linhagem e retomada pelo contexto persistido (#20, #21, #25,
[ADR 0011](adr/0011-contexto-por-run.md)), e a queda do Orchestrator com reidratação pelo
PostgreSQL, perda do host do Runner sem sucesso/Limpeza falsos, cópia de recuperação checksumada
no manifesto e artefatos persistidos recuperáveis pela API (#22,
[ADR 0012](adr/0012-perda-do-host-reconciliacao-e-copia-de-recuperacao.md)), e a prova de
restauração de código com gate de autorização de escrita que separa política/autonomia,
branch, natureza da alteração e restauração verificada, mantendo a recusa incondicional de
escrita do piloto 0.1.1 (#23,
[ADR 0013](adr/0013-prova-de-restauracao-e-gate-de-autorizacao-escrita.md)), e locks por recurso
compartilhado com TTL, renovação por progresso e reconciliação (#18, #19,
[ADR 0010](adr/0010-reservas-recursos-compartilhados.md)).

## Integração GitHub e entrega em rascunho (0.2)

- [x] Entrada de Issues do GitHub em Triggers deduplicados e vinculados a Runs (#26,
  [ADR 0022](adr/0022-triggers-github.md)).
- [x] Decompose com recortes verificáveis, vínculo a sub-Issues e comentário estruturado (#27,
  [ADR 0023](adr/0023-decomposicao-recortes.md)).
- [x] Bloqueio comentado no Issue e resposta humana como novo Trigger/Run (#28,
  [ADR 0024](adr/0024-bloqueio-resposta-humana.md)).
- [x] Autorização de Task de escrita com cinco verificações (autonomia, branch, natureza,
  restauração e reservas), contrato de entrega de código com vínculo exato e commit/evidências
  persistidos pelo Runner com sanitização (#29,
  [ADR 0025](adr/0025-autorizacao-escrita-e-contrato-entrega-codigo.md)).
- [x] Publicador isolado com branch próprio, push verificado e PR em rascunho idempotente (#30,
  [ADR 0026](adr/0026-publicador-isolado-branch-e-pr-rascunho.md)).

Critério de encerramento:

- testes de inventário e limpeza cobrem recursos próprios, desconhecidos e com consumidor ativo;
- um Run bloqueado por capacidade não cria worktree nem processo;
- um Run interrompido no meio é reconciliado sem perder trabalho não persistido;
- o dashboard mostra estágio de capacidade e Runs recentes.

## 0.2 — operação distribuída (concluído)

- [x] Seleção determinística de Runner e admissão com Reservas de capacidade: filtros de Task,
  política, perfil, heartbeat e reconciliação; fórmula com consumo atual, Reservas pendentes,
  margens e concorrência por projeto; prioridade entre Tasks; conflito de porta por host entre
  múltiplos Runners; piloto com dois Runners reais, raízes de runtime e portas de lock distintas,
  remoto Git local e seleção visível em API/CLI
  ([ADR 0015](adr/0015-selecao-deterministica-e-reservas-de-capacidade.md));
- [x] Oferta e confirmação do Runner antes de qualquer runtime: Oferta com lease limitado, Reserva
  `pending` até confirmação explícita, expiração sem worktree/processo liberando a fila, Run só
  `running` após confirmação, eventos `offer.*`, API/CLI de Ofertas e concorrência de claims e
  confirmações serializada no Orchestrator
  ([ADR 0016](adr/0016-oferta-e-confirmacao-do-runner.md));
- [x] Recalibração determinística das estimativas de admissão por projeto e Task com o consumo
  real observado nos Runs encerrados, exposta na decisão de admissão com o histórico que a
  justificou, mantendo as margens da política
  ([ADR 0019](adr/0019-recalibracao-estimativas-por-consumo-real.md));
- [x] Estágios de capacidade (`normal`, `attention`, `pressure`, `critical`, `emergency`,
  `recovery`) calculados deterministicamente no Orchestrator a partir de métricas, margens e saúde
  de dependências; concorrência efetiva e margens ajustadas por estágio; transições auditáveis com
  motivo e valores; `emergency` bloqueia novas Tasks (inclusive falha de dependência como
  `postgresql` em recuperação); `recovery` exige verificação; estágio, concorrência efetiva e
  Reservas de capacidade por Runner visíveis em API, CLI e dashboard; piloto cobrindo pressão,
  emergência e recuperação
  ([ADR 0018](adr/0018-estagios-de-capacidade-emergencia-e-recuperacao.md));
- [x] Reserva de capacidade com TTL persistido da política (`capacityReservationTtlMs`), renovação
  apenas por progresso confirmado, perda de autoridade após expiração para status, artefatos,
  permits e execução, reconciliação bloqueando o Run proprietário e liberando a capacidade para
  outro Run, e Reservas pendentes visíveis em heartbeat, API, CLI e dashboard
  ([ADR 0017](adr/0017-reserva-capacidade-ttl-renovacao-e-reconciliacao.md));
- [x] Fencing monotônico por Run: `fencing_token` em Ofertas, leases, Reservas de capacidade e
  reservas de recursos compartilhados; escritas de status, artefato, evento, permit e progresso
  exigem o token vigente do detentor atual, rejeições geram `fencing.rejected` sem segredos, API e
  CLI expõem o detentor e o desempate concorrente fica no PostgreSQL
  ([ADR 0020](adr/0020-fencing-monotonico-por-run.md));
- [x] Reconciliação distribuída idempotente entre Orchestrator e Runners: Runner reconcilia ao
  iniciar/reconectar e relata manifestos locais sem prompts/caminhos/conteúdo; Runner ausente sai
  da seleção e o retorno relata manifestos e reconcilia Runs órfãos antes de nova carga; Run
  interrompido sem Entrega persistida fecha como `failed`/`blocked` com motivo sem sucesso ou
  Limpeza falsos; ausência de runtime local não é prova de Limpeza; ciclo cobre fases de manifesto
  e ofertas/leases/reservas, é idempotente e emite `reconciliation.completed` sem duplicar
  transições/eventos; API/CLI expõem o estado da reconciliação; piloto cobre queda/reinício e
  reconciliação ([ADR 0021](adr/0021-reconciliacao-distribuida-idempotente.md));
- [x] Provas de entrega, verificação, revisão e validação vinculadas a base ref, commit base e
  commit avaliado; Orchestrator monitora a base do projeto e invalida provas antigas com motivo e
  eventos `proof.invalidated`/`project.base-advanced`; aceite e integração exigem provas atuais
  (prova obsoleta exige `new-execution` ou `rework`), e API/CLI/dashboard mostram validade e
  motivo; piloto avança `origin/dev`, invalida prova e recusa aceite antigo
  ([ADR 0029](adr/0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md)).
- [x] Reatribuição de Run órfão a outro Runner com preservação de trabalho: política opt-in
  `reassignment.enabled`/`maxReassignments`, decisão determinística pelo contexto persistido e
  provas reconciliadas, nova época de fencing, Oferta e Reserva de capacidade para o novo
  detentor, bloqueio para recuperação quando há trabalho não persistido/contexto indisponível/sem
  Runner elegível, rejeição de escritas antigas com `fencing.rejected`, linhagem em
  `runs.reassignments` e eventos `run.reassigned`/`run.reassignment_blocked` em API/CLI e piloto
  com dois Runners reais ([ADR 0027](adr/0027-reatribuicao-de-run-orfao-com-preservacao.md));
- [x] Revisão automatizada em Run novo, independente e vinculada ao commit exato: identidade de
  revisão (Run de origem, Runner, papel e agente/harness) com rejeição de autoaprovação por
  produtor/corretor, contrato `review` com base/commit/diferencial/verificações determinísticas
  checksumadas/evidências e achados estruturados, permissões somente leitura no Runner, validação
  transacional e `run_reviews` no Orchestrator, falha de ambiente sem achado funcional, provas
  `review` vinculadas ao commit, eventos/API/CLI/dashboard e piloto Implement→Automated
  review→aprovação com recusas de autoaprovação/commit divergente/verificação ausente
  ([ADR 0050](adr/0050-revisao-automatizada-em-run-novo-e-vinculada-ao-commit.md));
- [x] Rework a partir de achados delimitados e novo ciclo de revisão: achados estruturados
  de Automated review geram Task Rework em Run novo com commit/base exatos e achados em
  worktree isolada; Rework produz novo commit/evidências, publicador atualiza o mesmo PR em
  rascunho no branch da linhagem e nova Automated review roda em Run novo com revisor
  independente; limite configurável `maxReworkAttempts` encerra o ciclo `blocked` para
  decisão humana sem esperar no Run; linhagem achado→Rework→commit→revisão em API, CLI e
  dashboard; piloto cobre o ciclo completo e o limite atingido
  ([ADR 0051](adr/0051-rework-a-partir-de-achados-delimitados.md));
- [x] Modelo de aceite de cinco estados (Run encerrado, Entrega persistida, Entrega integrada,
  Entrega aceita, Entrega publicada) implementado até Entrega aceita com provas `delivery`,
  `verification` e Revisão independente aprovada sobre o commit atual, recusa de prova obsoleta
  ou verificação/revisão ausente, publicação idempotente do veredito no PR/Issue vinculado ao
  commit SHA exato, auditoria de identidades do produtor/revisor/autor do Rework com commit e
  evidências sem segredos, e estado de aceite/eventos em API, CLI e dashboard
  ([ADR 0052](adr/0052-modelo-aceite-cinco-estados-e-publicacao-veredito.md));
- [x] Classificação determinística de falha de ambiente versus funcional: ambiente (pressão de
  recurso, perda de host/heartbeat, rede, Runner saturado), cota, harness, autorização e
  funcional a partir de evidências do período do Run (nunca texto do agente); falha de ambiente
  não incrementa regressões funcionais e orienta retry/fallback por causa; `result.failure`,
  evento idempotente `run.failure-classified`, métricas separadas em `/api/status`, API/CLI e
  dashboard; piloto provoca falha sob pressão e mantém regressão funcional separada
  ([ADR 0028](adr/0028-classificacao-de-falha-de-ambiente-vs-funcional.md)).
- [x] Priorização por filas persistidas e pausa de Implement: `run_queues` por tipo/estado e
  `queue_regimes` com limiar `reviewQueueThreshold` (padrão 2) e
  `implementationPauseMode` (`auto`/`paused`/`active`) na política; fila ativa de Automated
  review/Rework/Integration validation acima do limiar bloqueia `implement`/`ratchet` na
  admissão com `result.reason: "implementation-paused"`, motivo, evento
  `queue.implementation-blocked` e sem runtime, mantendo review/Rework/Integração elegíveis;
  transição de regime emite `queue.regime-changed` e aparece em `/api/queues`, `/api/status`,
  CLI (`status`, `queues`) e dashboard; piloto com fila acima do limiar bloqueia nova Implement,
  admite review/Rework/Integração e registra o motivo
  ([ADR 0053](adr/0053-priorizacao-de-filas-e-pausa-de-implement.md));
- [x] Retenção por projeto e expiração via Limpeza idempotente: política
  `policy.retention.ttlSeconds` para artefatos persistidos, cópias de recuperação, resultados
  de Runs antigos e áreas de recuperação; proteção de entregas aceitas, em revisão e em
  integração até o estado terminal e o prazo; expiração gera candidatos avaliados pelas mesmas
  provas de propriedade, zero consumidores e persistência, nunca removendo recurso
  compartilhado ou desconhecido; limpeza idempotente com motivo e espaço liberado, eventos
  `retention.expired`/`retention.cleaned`, API/CLI com prazos e itens retidos/protegidos/
  expiráveis e piloto limpando apenas artefatos/cópias/áreas elegíveis preservando os
  protegidos e repetindo ciclos sem efeito duplicado
  ([ADR 0067](adr/0067-retencao-por-projeto-e-expiracao-via-limpeza.md));
- [x] Task Integration validation (#95) disparada por candidato aprovado ou avanço de `dev`,
  validando a composição em worktree isolada com evidência `integration-validation` vinculada a
  `baseRef`/`baseCommit`/`evaluatedCommit`, conflito invalidando a prova anterior e exigindo
  Rework/nova validação (`validation-not-valid`), exposta em API, CLI (`run validation`) e
  dashboard, sem segredos nem raciocínio privado
  ([ADR 0055](adr/0055-task-integration-validation-e-composicao.md)).

## 0.4 — central de decisões, autonomia e integração (concluído)

- [x] Operações estruturadas com contrato e catálogo no domínio compartilhado, autonomia por
  projeto/branch/natureza em níveis 0–4, decisões aceita/bloqueada/exige confirmação,
  recomendação separada da escolha efetiva, auditoria sanitizada persistida em `operations` e
  evento `operation.recorded`, e criação de Trigger ponta a ponta por API/CLI com deduplicação
  ([ADR 0054](adr/0054-operacoes-estruturadas-autonomia-e-auditoria.md)).
- [x] Central de decisões como leitura persistida e sanitizada do Orchestrator em
  `GET /api/decisions-center` (alias `GET /api/decisions`), CLI `decisions` e dashboard: Runs
  bloqueados com motivo, contexto verificado, artefatos e evidências; decisões pendentes e
  aprovações derivadas de `operations`; revisões; filas por tipo/estado; os cinco estados de
  aceite distintos; filtro por projeto; piloto com contexto/evidências, filas, aceite e
  paridade API/CLI/dashboard ([ADR 0056](adr/0056-central-de-decisoes.md)).
- [x] Integração autorizada em `dev` como operação estruturada `authorize-integration` com
  entrada, ator, políticas, alternativas, recomendação separada, escolha efetiva, resultado e
  auditoria sanitizada; autonomia efetiva nível 3+ por projeto/branch/natureza `integration`,
  confirmação humana estruturada e evidência de Integration validation atual (ausente, obsoleta
  ou conflitante recusada); nível 2 ou inferior prepara/registra impedimento sem integrar;
  execução em workspace temporário isolado fora do checkout principal, merge `--no-ff` na branch
  autorizada, push verificado no remoto e limpeza auditada; registro persistido em
  `run_integrations` e transição para Entrega integrada visível em API, CLI, dashboard e central;
  promoção `dev`→`main` sempre recusada pela IntraCode mesmo em nível 4; piloto cobre recusa em
  nível 2, autorização em nível 3 com evidência, recusa de promoção e checkout intacto
  ([ADR 0057](adr/0057-integracao-em-dev-publicacao-e-autonomia.md)).
- [x] Decisões humanas pela camada única de operações em central, API e CLI: resposta a bloqueio
  com motivo e conteúdo estruturado criando Trigger/Run `human-response` vinculados ao Run
  anterior e ao contexto, Run bloqueado inalterado e deduplicação de respostas repetidas; retry
  estruturado com linhagem; aprovação/rejeição de decisão pendente e cancelamento de operação
  pendente com motivo, escolha efetiva separada de recomendação, resolução na central e auditoria
  sanitizada sem segredos; piloto com resposta HTTP/CLI e aprovação/rejeição/cancelamento
  ([ADR 0058](adr/0058-decisoes-humanas-operacoes-e-auditoria.md)).
- [x] Pausa e retomada explícitas de Implement como operações estruturadas persistidas e
  auditadas (`POST /api/operations` e CLI `implementations pause|resume`), com confirmação
  humana obrigatória, autonomia nível 2, motivo sanitizado persistido na política/regime,
  bloqueio de `implement`/`ratchet` na admissão mantendo Automated review, Rework e Integration
  validation elegíveis, estado sobrevivendo a reinício e transição visível em central, API e CLI
  ([ADR 0059](adr/0059-pausa-e-retomada-explicitas-de-implement.md)).
- [x] Publicação em ambiente autorizado como operação estruturada `authorize-publication` (#98):
  autonomia efetiva nível 4 na natureza `publication`, ambiente permitido por
  `allowedEnvironments` (padrão `staging`), confirmação humana estruturada, prova aplicável da
  entrega aceita (provas atuais de entrega, verificação e revisão independente aprovada), recusa
  auditada abaixo do nível 4 e de ambiente não autorizado, persistência em
  `run_environment_publications` com provas checksumadas e operação sanitizada, transição para
  Entrega publicada distinta do aceite, exposição em central, API e CLI (`run publish`) e
  deduplicação idempotente
  ([ADR 0061](adr/0061-publicacao-em-ambiente-autorizado-e-entrega-publicada.md)).
- [x] Comandos em linguagem natural interpretados como operações estruturadas propostas e
  auditadas sem efeito fora da política (`interpretNaturalLanguageCommand`,
  `POST /api/commands`, `POST /api/decisions-center/actions`, CLI `command` e dashboard),
  com política e autonomia avaliadas antes de qualquer efeito, confirmação humana estruturada
  para operações irreversíveis ou de controle/integração/publicação, recomendação separada da
  escolha efetiva, rejeição/cancelamento registrados sem alterar estado operacional e auditoria
  sanitizada sem segredos nem raciocínio privado
  ([ADR 0060](adr/0060-comandos-em-linguagem-natural-como-operacoes-estruturadas.md)).
- [x] Superfície MCP fina (`apps/mcp`, stdio JSON-RPC 2.0) expondo o catálogo completo de
  operações, comandos em linguagem natural, leitura da central e da trilha de operações sobre a
  mesma camada única, com `actor.surface` forçado a `mcp`, restrição a loopback do piloto,
  paridade API/CLI/MCP de estado, decisão de política e auditoria sanitizada, bloqueio de
  confirmação/autonomia/validação de integração/promoção `dev`→`main`, piloto com fixture MCP
  em resposta a bloqueio, linguagem natural, pausa/retomada, integração e publicação, e ADR do
  contrato MCP e evolução de autenticação
  ([ADR 0062](adr/0062-mcp-operacoes-paridade-e-evolucao-de-autenticacao.md)).

## 0.3 — classificação, Modelos de decisão, fallback e missões (concluído)

- [x] Contrato de Modelo de decisão no domínio compartilhado: entrada sanitizada com fatos
  permitidos de Ticket/Run/projeto (sem segredos, credenciais nem conversa completa), pergunta
  fechada com alternativas discretas, limiares, definição versionada por identificador, versão
  e hash SHA-256, saída estruturada com alternativa recomendada, confiança, justificativa curta,
  versão da definição e modelo/versão, validação contra a definição e recomendação sempre
  advisory (`authorizesEffect: false`); definições persistidas em `decision_definitions`,
  imutáveis após uso e append-only (mudança gera nova versão), cadastradas e consultadas por
  API (`/api/decision-definitions`) e CLI (`decision-definition`/`decision-definitions`), com
  adapter fixture para testes herméticos e validação de saída em API; piloto comprova
  versionamento, imutabilidade, ausência de segredos e recomendação sem efeito (#60,
  [ADR 0030](adr/0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md));
- [x] Adapters Jev, OpenAI Decisions e Gemini Decisions sobre o contrato único em
  `@software-factory/decisions`, selecionáveis e trocáveis por configuração/ambiente sem alterar
  o Orchestrator; reaplicam a entrada sanitizada, propagam definição (identificador/versão/hash)
  e identificação/versão do modelo, respeitam timeout e classificam `timeout`, `unavailable`,
  `api-error` e `invalid-response` como falhas explícitas para degradação determinística, com
  credenciais apenas no ambiente/cabeçalhos HTTP e testes de contrato com stubs locais e o
  adapter fixture sem rede externa nem credenciais reais (#61,
  [ADR 0031](adr/0031-adapters-de-modelo-de-decisao-jev-openai-gemini.md));
- [x] Modo de observação por projeto: versão de definição configurada por
  `GET`/`POST`/`DELETE /api/projects/:id/decision-observation` e CLI
  `decision-observation configure|show|disable`, avaliação em paralelo ao fluxo
  determinístico sem alterar seleção/autorização/execução/Limpeza, histórico auditável
  em `decision_observations` (entrada sanitizada, política, alternativas,
  recomendação advisory, escolha efetiva, resultado real e Limpeza, com definição e
  modelo), concordância, custo, latência e falhas em API/CLI, fallback determinístico
  para timeout/resposta inválida/indisponibilidade e operação sem IA generativa; piloto
  com modelo fixture comprova paridade determinística, auditoria e fallback (#62,
  [ADR 0034](adr/0034-modo-de-observacao-e-historico-auditavel.md)).
- [x] Avaliação histórica sanitizada e comparação de modelos/versões: conjuntos de casos formados
  a partir de Runs terminais reais, apenas com fatos permitidos de Ticket/Run/projeto e desfecho
  real, `inputChecksum` canônico, segredos redigidos, versionados por identificador/hash,
  persistidos e imutáveis em `historical_case_sets`; avaliações por definição/modelo/conjunto em
  `decision_evaluations` com alternativa recomendada ou falha, desfecho real, concordância, custo,
  latência e resumo, múltiplos modelos e versões comparados lado a lado via API/CLI; eventos e
  registros sem segredos e Runs inalterados (#63,
  [ADR 0033](adr/0033-avaliacao-historica-sanitizada-e-comparacao-de-modelos.md));
- [x] Ativação explícita de versão avaliada e recomendação dentro da política: decisão humana
  registrada por API/CLI referenciando avaliação registrada e versão/hash/modelo da definição,
  recusa e auditoria de ativação sem avaliação ou divergente, aplicação da recomendação somente
  dentro de `allowedModels` com precedência determinística e preservação de autonomia,
  autorização e Limpeza, fallback determinístico com motivo para falha/timeout/resposta
  inválida/indisponibilidade/fora da política e histórico auditável sem segredos nem raciocínio
  privado; piloto cobre ativação condicionada à avaliação, mudança de seleção, recusa de
  contornar restrições e fallback (#65,
  [ADR 0035](adr/0035-ativacao-explicita-de-versao-avaliada-e-recomendacao-na-politica.md));
- [x] Taxonomia fechada e versionada de causas de Fallback (`quota-exhausted`,
  `model-unavailable`, `temporary-limit`, `api-failure`, `runner-saturation`,
  `harness-failure`, `insufficient-context`, `inadequate-result`,
  `invalid-authorization`) com dimensões permitidas e restrições não contornáveis
  (`policy`, `quality`, `permissions`, `privacy`, `budget`); classificação
  determinística por códigos/estados/status/timeout/reportes estruturados do
  Harness e do ambiente, ignorando texto do agente; autorização inválida encerra sem
  Fallback; Runner e Orchestrator auditam causa, versão e resumo de evidência em
  `model.failed`/`run.failure-classified`, expostos em API (`GET /api/fallback-taxonomy`,
  `failure.fallbackTaxonomy`, `fallback`), CLI (`fallback taxonomy`, `run show`) e
  dashboard; piloto cobre taxonomia e falhas reais auditadas (timeout e `403`)
  ([ADR 0036](adr/0036-taxonomia-fallback-versionada.md)).
- [x] Missão como agrupamento persistido de Runs para orçamento e custo: identidade, projeto,
  nome e escopo persistidos no Orchestrator, API/CLI de criação, listagem e inspeção, vínculo
  opcional de Run na criação e no Retry (herdado no Retry e na resposta humana, recusado quando a
  Missão é inexistente ou de outro projeto), listagem de Runs por Missão e eventos auditáveis
  `mission.created`/`run.mission-linked` sem segredos, preservando o comportamento de Runs sem
  Missão (#76, [ADR 0037](adr/0037-missao-como-agrupamento-persistido-de-runs.md));
- [x] Seleção determinística de Harness, provedor, modelo, esforço e alternativas no domínio
  compartilhado: filtros de política, privacidade, permissões, qualidade, autonomia, capacidade,
  disponibilidade e fatos opcionais de orçamento/cota; catálogo do Harness filtrado antes da
  decisão e nunca escolha de variante fora de `allowedModels` ou provedor/modelo proibido; esforço
  escolhido pela classificação multidimensional e custo observado; estimativa de custo/prazo,
  escolha, alternativas ordenadas e rejeitadas com motivo; recomendação de Modelo de decisão
  ativo somente dentro da política com precedência determinística; `permit` do Orchestrator
  aplicando a decisão sem iniciar processo quando não há alternativa elegível; persistência em
  `runs.selection.decision`, evento `selection.decided`, API/CLI (`GET /api/runs/:id/selection`,
  `run selection`, `run show`) e piloto com um Runner (#77,
  [ADR 0038](adr/0038-selecao-deterministica-de-execucao-e-alternativas.md));
- [x] Orçamento por Run, projeto e Missão compartilhado no Orchestrator com reserva atômica antes de
  cada tentativa: tabelas `budgets`/`budget_reservations`/`budget_debits`, verificação do restante
  em todos os escopos, débito da reserva e registro da tentativa na mesma transação de
  `reserveAttempt`, bloqueio `budget-exhausted`/`budget-insufficient` antes de novo processo,
  concorrência pela última unidade sem ultrapassar o limite, falha de Harness sem débito além do
  limite, API/CLI de configuração, inspeção e consumo, eventos `budget.configured`,
  `budget.checked`, `budget.reserved` e `budget.blocked` sem segredos e piloto com PostgreSQL real
  cobrindo esgotamento, reserva concorrente e bloqueio (#78,
  [ADR 0040](adr/0040-orcamento-por-run-projeto-missao-com-reserva-atomica.md));
- [x] Cotas de provedor compartilhadas por provedor, conta, modelo e janela no Orchestrator, nunca
  por Runner, com reinício determinístico de janela UTC; tabelas
  `quotas`/`quota_reservations`/`quota_debits`, verificação e débito de orçamento e cota na mesma
  transação de `reserveAttempt`, seleção de alternativa autorizada sem repetir provedor esgotado,
  bloqueio `quota-exhausted` sem novo processo (inclusive na confirmação) e concorrência pela
  última unidade; API/CLI de configuração, inspeção e consumo, eventos
  `quota.configured`/`quota.checked`/`quota.reserved`/`quota.blocked` sem segredos e piloto com
  dois Runners contra o mesmo Orchestrator/PostgreSQL cobrindo esgotamento compartilhado,
  reinício de janela, alternativa, bloqueio e concorrência (#79,
  [ADR 0041](adr/0041-cotas-compartilhadas-por-provedor-conta-modelo-janela.md));
- [x] Fallback por causa classificada trocando apenas dimensões permitidas:
  `selectExecution` aceita a causa e a tentativa anterior, trava dimensões fora
  de `allowedDimensions`, não repete provedor em `quota-exhausted`, encerra sem
  Fallback em `invalid-authorization` e nunca contorna política, qualidade,
  permissões, privacidade ou orçamento; o `permit` deriva a causa do último
  `model.failed` normalizado, audita causa/alternativas/escolha/resultado em
  `selection.decided` e `fallback.blocked`, bloqueia o Run sem reserva nem novo
  processo quando não há alternativa elegível e expõe API/CLI sem segredos;
  piloto cobre todas as causas, modelo proibido nunca escolhido e bloqueio
  limpo em Runner real sem novo processo (#81,
  [ADR 0068](adr/0068-fallback-por-causa-dimensoes-permitidas-e-bloqueio.md)).
- [x] Custo, tokens e duração reais por tentativa com conciliação e recalibração de estimativas:
  contrato sanitizado `AttemptUsageReport` e normalização de tokens no domínio, tabela
  `attempt_usage` associada a tentativa/Run/projeto/Missão, conciliação transacional da reserva
  com custo real limitada ao orçamento mesmo em falha de Harness, estimativas determinísticas por
  projeto/Task/modelo recalibradas por mediana e usadas em seleção/orçamento, API/CLI por
  tentativa/Run/projeto/Missão (`/api/runs/:id/usage`, `/api/usage`, `/api/estimates`, `run
  usage`, `usage`, `estimates`), eventos `usage.recorded`/`budget.reconciled` sem segredos e piloto
  fixture com Fallback somando custo/tokens e bloqueio sem processo quando o custo excede o limite
  (#82, [ADR 0042](adr/0042-custo-real-reconciliacao-e-recalibracao-de-estimativas.md));
- [x] Saturação de Runner troca apenas o Runner elegível: seleção determinística de outro Runner
  com heartbeat saudável, capacidade, reconciliação e política preservando modelo, esforço, Task e
  política; transferência transacional do Run ativo com nova época de fencing, Oferta pendente
  confirmada antes de qualquer runtime, Reservas antigas liberadas e histórico de tentativas
  preservado; bloqueio limpo sem Oferta, tentativa ou processo quando não há alternativa; detentor
  antigo para sem novo processo e eventos de limpeza fenced não repetem indefinidamente; API, CLI e
  auditoria mostram causa, alternativas, escolha e resultado sem segredos; piloto com dois Runners
  reais, identidades/raízes distintas e remoto Git local (#83,
  [ADR 0069](adr/0069-fallback-saturacao-runner-transfere-run-ativo-com-oferta.md)).
- [x] Registro de uso/custo por tentativa com agregação determinística por Run, projeto e Missão:
  contrato estruturado sanitizado com validação de identificadores e limites no domínio,
  `aggregateAttemptUsage` somando tentativas em Fallback no custo do Run, envelope de reporte
  restrito a campos permitidos, `aggregates` em `/api/usage` e nos endpoints de Run/Missão,
  `usage`/`usageSummary`/`usageAggregates` em `/api/status`, agregados por Run/projeto/Missão na
  CLI e tabelas por tentativa/Run/projeto/Missão no dashboard, com testes de domínio,
  Orchestrator/dashboard e piloto para Fallback múltiplo, agregação e sanitização
  (#47, [ADR 0043](adr/0043-registro-de-uso-custo-por-tentativa-e-agregacao.md));
- [x] Histórico de estimativas recalibradas em seleção, orçamento, API e CLI: histórico das
  amostras que justificaram custo/duração por projeto/Task/modelo exposto na decisão de seleção,
  alternativas rejeitadas, reserva de orçamento e eventos `budget.*`, coluna `estimate` em
  `budget_reservations`, API/CLI de estimativas vigentes por Task/modelo com origem e histórico,
  bloqueio sem processo fora da política e piloto cobrindo mudança de estimativa após consumo
  real e efeito em Fallback/orçamento (#51,
  [ADR 0046](adr/0046-historico-de-estimativas-recalibradas-em-selecao-orcamento-api-cli.md)).

## 0.5 — aprendizado histórico, custos e automanutenção (concluído)

- [x] Métricas determinísticas e versionadas de entrega e fluxo (`delivery-flow` v1):
  entregas aceitas, tempo até integração, aprovação na primeira revisão, Runs por entrega e
  tempo em revisão e integração, calculadas a partir do estado de aceite, tentativas e
  revisões persistidas, agregadas por Run, projeto e Missão, com definições imutáveis,
  snapshots históricos, API (`/api/metrics`, `/api/metric-definitions`,
  `/api/metrics/snapshots`, `/api/status`), CLI (`metrics`/`status`) e dashboard com versão
  ([ADR 0039](adr/0039-metricas-versionadas-de-entrega-e-fluxo.md), #48);
- [x] Métricas versionadas de regressões e incidentes de infraestrutura
  (`reliability` v1): `functionalRegressions` e `infrastructureIncidents`
  calculados a partir da classificação de falha ambiente versus funcional
  persistida, com falha de ambiente fora de regressão funcional, `otherFailures`
  e detalhamento de categorias/causas, agregação por Run/projeto/Missão,
  registro genérico de definições e snapshots imutáveis, API
  (`/api/metrics?definitionId=reliability`, `/api/status.reliabilityMetrics`,
  definições e snapshots), CLI (`reliability-metrics`, `metrics --definition
  reliability`, `status`) e dashboard com versão
  ([ADR 0044](adr/0044-metricas-versionadas-de-regressoes-e-incidentes-de-infraestrutura.md),
  #49).
- [x] Custo por **Entrega aceita** determinístico e versionado
  (`cost-per-accepted-delivery` v1): custo real registrado em `attempt_usage`
  de todos os Runs do escopo (incluindo tentativas em Fallback e Runs sem
  entrega aceita, rejeitados ou parciais) dividido pelas entregas aceitas,
  nulo sem entrega aceita, agregado por Run, projeto e Missão com versão/hash,
  API (`/api/metrics/cost-per-accepted-delivery`, `/api/status` `costMetrics`),
  CLI (`cost-metrics`/`status`) e dashboard (cartões e seção `cost-metrics`),
  com testes de domínio e piloto para Fallback, entrega rejeitada/parcial e
  entrega aceita
  ([ADR 0045](adr/0045-custo-por-entrega-aceita.md), #50);
- [x] Orçamento e capacidade dedicados à manutenção: escopo `maintenance` no orçamento por
  projeto e `maintenance_capacity_limits`, admissão de `retro`/`ratchet` apenas dentro dos
  limites dedicados, bloqueio no `claim`/`permit` com motivo registrado e eventos
  `maintenance.configured`/`maintenance.blocked` sem criar Oferta, Reserva de capacidade,
  runtime, worktree ou processo, isolamento de orçamento e concorrência da operação principal,
  API (`/api/maintenance`, `/api/maintenance/limits`, `/api/status`), CLI
  (`maintenance set|show|list`, `status`) e dashboard com limites, estado de admissão e Runs
  bloqueados ([ADR 0047](adr/0047-orcamento-e-capacidade-dedicados-a-manutencao.md), #52);
- [x] Task Ratchet por relógio ou política dentro dos limites dedicados de manutenção: configuração
  de intervalo e PR pequeno, catálogo de itens de dívida delimitados com evidência e escopo,
  seleção determinística gravada em `ratchet_selections` e artefato checksumado
  `ratchet-selection`, disparo por relógio (`FACTORY_RATCHET_TICK_MS`) e política, bloqueio
  registrado por orçamento/capacidade dedicados esgotados sem Run/Oferta/Reserva/runtime/processo,
  PR pequeno pelo contrato normal `code-delivery`/publicação com recusa de mudança grande ou fora
  do escopo, API (`/api/maintenance/ratchet*`, `/api/runs/:id/ratchet`, `/api/maintenance`,
  `/api/status`), CLI (`ratchet`, `run show`, `maintenance`, `status`) e dashboard
  ([ADR 0048](adr/0048-task-ratchet-por-relogio-com-pr-pequeno.md), #57);
- [x] PR do Ratchet atravessando Automated review, Revisão independente e integração
  autorizada em `dev` (#58): o Run `ratchet` agenda Automated review em Run novo com
  identidade independente e Integration validation a partir da revisão aprovada; a
  integração em `dev` exige autonomia nível 3+ e provas atuais de revisão aprovada e
  validação, registra impedimento (`prepared`, sem `run_integrations`, sem
  `integration.granted` e sem tocar no remoto) abaixo do nível 3 e audita revisão,
  autorização e integração (`reviewRunId`, `reviewVerdict`, `validationRunId`,
  `integratedCommit`, limpeza) sem segredos nem raciocínio privado; testes de domínio e
  piloto cobrem integração no nível 3 e recusa em nível inferior
  ([ADR 0066](adr/0066-ratchet-revisao-independente-integracao-autorizada.md), #58);
- [x] Proposta Retro sanitizada a partir de amostra configurável de PRs
  integrados ou período definido, dentro dos limites dedicados de manutenção,
  consumindo estado estruturado, métricas e evidências persistidas (nunca
  conversa do Harness): proposta versionada com problema, evidência, hipótese,
  métrica esperada, custo estimado, escopo sugerido, origem auditada e
  artefatos checksumados persistida em `retro_proposals` com status `pending`
  sem criar Trigger nem Run, bloqueio por limites dedicados com
  `retro.blocked` sem proposta, API/CLI/central de decisões/status/dashboard
  exibindo a proposta pendente sem segredos nem raciocínio privado
  ([ADR 0049](adr/0049-contrato-de-proposta-retro.md), #55);
- [x] Decisão humana sobre proposta Retro: operação estruturada única
  `decide-retro-proposal` (`proposalId`, `decision accept|reject|archive`,
  `reason`) com autonomia nível 2 de controle, compartilhada por API, central
  de decisões, CLI (`retro accept|reject|archive`) e MCP
  (`decide_retro_proposal`); somente o aceite humano explícito materializa
  Trigger e Run vinculados em transação, rejeição/arquivamento registram motivo
  e removem da fila pendente, recomendação e conteúdo da proposta nunca
  autorizam efeito, e auditoria/eventos `operation.recorded`/
  `retro.proposal-decided` ficam sem segredos nem raciocínio privado
  ([ADR 0065](adr/0065-decisao-humana-sobre-proposta-retro.md), #56).

## 0.5 — automanutenção (concluído)

- [x] Política de automanutenção (#53): identificação de mudanças na própria
  IntraCode pelo projeto consumidor e `policy.selfMaintenance` independentemente
  da Task; aprovação humana explícita vinculada ao Run/commit além da Revisão
  independente obrigatória; integração recusada sem aprovação; operações
  `approve-decision`/`reject-decision`, auditoria sanitizada de origem/decisão/
  resultado; pendência e estado em central de decisões, API, CLI (`run
  self-maintenance`, `run self-maintenance-approve|reject`, `decisions`) e
  dashboard; piloto cobrindo recusa e autorização
  ([ADR 0063](adr/0063-politica-automanutencao-revisao-humana.md)).
- [x] Proibição de Trigger recursivo de automanutenção (#54): origem e linhagem
  sanitizadas de Triggers e Runs para manual, GitHub, decisão humana e automação;
  recusa de novo Trigger de automanutenção derivado de Run que mudou a própria
  IntraCode ou de cadeia recursiva com motivo `recursive-self-maintenance-trigger`,
  operação bloqueada, evento `trigger.rejected`, resposta/retry recusados e ausência
  de Run/runtime; exposição em API, CLI e dashboard; piloto cobrindo tentativa
  recursiva rejeitada e ausência de novo Run
  ([ADR 0064](adr/0064-proibicao-trigger-recursivo-automanutencao.md)).

## 0.4 — evidências visuais originais (concluído)

- [x] Contrato de evidência visual original com formato, dimensões reais, checksum SHA-256,
  vínculo base/commit, recusa de derivado/miniatura e armazenamento binário no PostgreSQL
  recuperável sem o Runner; API/CLI/dashboard e piloto cobrem o caminho aceito e recusas
  (#84, [ADR 0070](adr/0070-evidencias-visuais-originais-e-armazenamento-binario.md));
- [x] Contrato de captura de interface (`visual-capture-contract`) com cenários obrigatórios,
  dispositivo/viewport, passos e resultado esperado entregue ao Harness no Run; Runner coleta
  originais e metadados da área autorizada e entrega ao Orchestrator, que revalida formato,
  dimensões, checksum, vínculo e cobertura recusando captura ausente, reduzida, sem metadados,
  derivada, de outro commit/base ou divergente do contrato; API/CLI/dashboard expõem contrato,
  cobertura e evidência aceita; piloto cobre aceite com fixture e recusas (#87,
  [ADR 0073](adr/0073-contrato-de-captura-no-runner-harness.md)).
- [x] Revisão visual independente contra referência aprovada em Run novo, somente leitura, com
  identidade independente, comparação dos originais persistidos com a versão vigente por
  cenário/dispositivo, verificações determinísticas de formato/dimensões/checksum/vínculo,
  achados estruturados (referência/versão, dispositivo, cenário, desvio, severidade e
  evidência), recusa de captura ausente/inválida/reduzida/de outro commit e exposição em
  API/CLI/dashboard; piloto cobre aprovação e desvio (#88,
  [ADR 0074](adr/0074-revisao-visual-independente-contra-referencia.md)).
- [x] Gate de aceite de interface exigindo Revisão visual atual aprovada com cenários
  obrigatórios cobertos, capturas originais válidas e referências vigentes; recusa de captura
  ausente/inválida/reduzida/sem metadados/derivada/de outro commit/base e de revisão
  obsoleta; avanço de base/commit ou nova versão de referência aprovada marca a revisão
  visual como `stale` com motivo, detalhes e evento `visual-review.invalidated`; revisão
  obsoleta exige nova execução ou Rework e não autoriza aceite; API/CLI/dashboard expõem
  validade, motivo e estado de aceite; piloto cobre aceite, nova referência e avanço de base
  com recusa do aceite antigo (#92,
  [ADR 0075](adr/0075-gate-de-aceite-e-obsolescencia-da-revisao-visual.md));
- [x] Rework de interface a partir de achados visuais delimitados com contrato de captura
  herdado, novas capturas originais vinculadas ao novo commit/base, nova Revisão visual
  independente em Run novo com nova identidade e referência vigente, revisões/capturas
  anteriores auditáveis e `stale` (`evaluated-commit-mismatch`) sem autorizar aceite, e
  linhagem achado → Rework → nova captura → nova revisão em API/CLI/dashboard; piloto cobre
  Implement → desvio visual → Rework → novas capturas → nova revisão/aceite (#96,
  [ADR 0076](adr/0076-rework-visual-novas-capturas-e-nova-revisao.md)).

## Depois da 0.5 (concluído)

Entregas de dezembro de 2026. A evidência de cada cenário está em
[Cenários A–P](operations/2026-12-23-cenarios-a-p.md); o que ainda depende de máquinas, contas ou
modelos reais está no fim daquela página.

Fundação e operação:

- [x] Prova de base limpa antes da primeira escrita ([ADR 0078](adr/0078-prova-de-base-limpa.md));
- [x] Orchestrator, store e piloto divididos em módulos por domínio ([ADR 0079](adr/0079-modulos-por-dominio.md));
- [x] Acesso autenticado por token ou Tailscale Serve, com exposição só pela Tailnet ([ADR 0080](adr/0080-acesso-autenticado-pela-tailnet.md));
- [x] Harness e verificação em Sandbox descartável ([ADR 0088](adr/0088-sandbox-por-comando.md));
- [x] Releases instaladas à parte do checkout, com rollback, e limites da automanutenção ([ADR 0093](adr/0093-releases-instaladas-e-automanutencao.md));

Planejamento e execução:

- [x] Dependências entre recortes, Issues e Runs aplicadas na fila ([ADR 0081](adr/0081-grafo-de-trabalho-na-fila.md));
- [x] Perfis de agente e contexto em camadas com orçamento ([ADR 0082](adr/0082-perfis-de-agente-e-orcamento-de-contexto.md));
- [x] Cancelar, redirecionar e pedir correção como Operações ([ADR 0083](adr/0083-controle-de-run-por-operacao.md));
- [x] Painel web em `apps/web` ([ADR 0084](adr/0084-painel-web.md));
- [x] Spec construída em conversa, publicada e despachada por versão ([ADR 0085](adr/0085-spec-por-conversa.md));
- [x] Navegador do Run limitado às origens do projeto ([ADR 0089](adr/0089-navegador-com-escopo.md));
- [x] Skills do projeto, versionadas e lidas da base revisada ([ADR 0091](adr/0091-skills-do-projeto.md));

Custo e melhoria:

- [x] Origem de cada valor de custo, catálogo de preços e rateio de assinaturas ([ADR 0086](adr/0086-modelo-de-custo.md));
- [x] Seleção de modelo pelo custo da Entrega aceita ([ADR 0087](adr/0087-selecao-por-custo-de-entrega.md));
- [x] Otimização de CI como experimento medido ([ADR 0090](adr/0090-experimento-de-ci.md));
- [x] Retro a partir da causa que se repete ([ADR 0092](adr/0092-retro-pela-causa-repetida.md));

Segredos, QA e conversa:

- [x] Cofre selado, com Broker em processo separado ([ADR 0094](adr/0094-cofre-e-broker.md));
- [x] Catálogo de integrações pela API oficial, com ações fechadas ([ADR 0098](adr/0098-catalogo-de-integracoes.md));
- [x] Variáveis do projeto, contas de teste e configurações pelo painel ([ADR 0099](adr/0099-variaveis-do-projeto-e-configuracoes.md));
- [x] QA por intenção, com veredito do sistema ([ADR 0095](adr/0095-qa-por-intencao.md));
- [x] Despachante que responde e propõe Operações ([ADR 0096](adr/0096-despachante.md));
- [x] Lista das escolhas que os agentes fizeram sem esperar ([ADR 0097](adr/0097-escolhas-dos-agentes.md)).

O nome IntraCode veio no [ADR 0100](adr/0100-nome-intracode.md).

## Critério de encerramento do corte atual

- [x] `bun run check` verde;
- [x] Orchestrator respondendo em `http://127.0.0.1:4310/health` com banco acessível;
- [x] Runner local com heartbeat e métricas reais;
- [x] projeto consumidor cadastrado;
- [x] um Run `Explore` real concluído com artefato persistido e checksum;
- [x] worktree temporária removida e recurso registrado como limpo;
- [x] checkout principal do projeto consumidor inalterado.
