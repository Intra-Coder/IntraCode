# Contrato de proposta Retro sanitizada a partir de PRs integrados

O ticket #55 exige que a Task Retro seja disparada por uma amostra
configurável de PRs integrados ou por um período definido, dentro dos limites
dedicados de manutenção, consumindo somente estado estruturado, métricas e
evidências persistidas — nunca conversa do Harness — e produzindo uma proposta
sanitizada e pendente de decisão humana, sem criar Trigger nem Run
automaticamente. Este ADR registra o contrato de domínio, a persistência, a
admissão e as superfícies da proposta Retro, sujeito aos
[ADRs 0003](0003-autoridade.md),
[0029](0029-provas-vinculadas-a-base-e-invalidacao-por-avanco.md),
[0039](0039-metricas-versionadas-de-entrega-e-fluxo.md),
[0043](0043-registro-de-uso-custo-por-tentativa-e-agregacao.md),
[0045](0045-custo-por-entrega-aceita.md) e
[0047](0047-orcamento-e-capacidade-dedicados-a-manutencao.md). A decisão
humana sobre a proposta (aceitar, rejeitar ou arquivar) pertence ao ticket #56;
esta fatia garante a proposta pendente e sua exibição na central de decisões,
API, CLI e dashboard.

## Domínio compartilhado (`@software-factory/core`)

`packages/core/lib/retro-proposals.ts` expõe o contrato versionado
(`RETRO_PROPOSAL_CONTRACT_VERSION = 1`) com:

- `validateRetroTriggerConfig(input, knownSecrets?)`: aceita
  `{ kind: "sample", sampleSize? }` (amostra configurável, padrão
  `RETRO_DEFAULT_SAMPLE_SIZE = 5`, inteiro entre `1` e
  `RETRO_MAX_SAMPLE_SIZE = 50`) ou
  `{ kind: "period", since, until }` (timestamps ISO válidos, `since <= until`).
  Chaves extras, valores inválidos e segredos conhecidos são recusados sem ecoar
  o conteúdo sensível.
- `selectRetroDeliveries({ deliveries, trigger })`: filtragem determinística
  das entregas com `integration.granted`; em amostra escolhe as `sampleSize`
  mais recentes por `integratedAt` (desempate por `runId` em code point), em
  período filtra `since <= integratedAt <= until`; a saída é ordenada por
  `integratedAt` e `runId`, independente da ordem de entrada. `eligibleCount`
  reporta o total elegível.
- `buildRetroProposal(input)`: consome entregas integradas estruturadas
  (publicação/PR, estado de aceite, tentativas e custo/tokens agregados,
  provas e artefatos com checksums), métricas persistidas em escopos
  `project`/`global`/`sample` e os fatos da admissão de manutenção. Devolve
  `{ ok: true, proposal }` ou falha explícita (`invalid-trigger`, `no-samples`,
  `invalid-input`, `sensitive-content`).
- `validateRetroProposal(proposal, knownSecrets?)`: valida campos obrigatórios,
  `requiresHumanDecision: true`, `authorizesEffect: false`, ausência de chaves
  de raciocínio privado/conversa/prompt/erro e ausência de segredos.
- Formatadores `formatRetroProposalLine`,
  `formatRetroProposalLines` e `formatRetroProposalDetail` compartilhados pela
  CLI e pelo status.

### Campos da proposta

`RetroProposalDraft` contém, obrigatoriamente e de forma sanitizada:

- `contractVersion: 1`, `projectId`, `trigger` e `origin`;
- `problem`: problema determinístico derivado da amostra (por exemplo,
  retrabalho por tentativas falhas ou custo por entrega aceita observado);
- `evidence`: lista de itens estruturados `integrated-delivery`, `proof` e
  `artifact`, com identificadores, PR, estado de aceite, custo/tentativas,
  validade e checksums — nunca conteúdo de artefato ou texto do agente;
- `hypothesis`: hipótese curta e determinística vinculada à Task dominante da
  amostra;
- `expectedMetric`: referência à definição versionada
  (`definitionId`, `definitionVersion`, `definitionHash`), chave da métrica
  (`costPerAcceptedDeliveryUsd` na v1), `baseline`, `target` (10% de redução
  quando há baseline positivo), unidade e descrição. O baseline usa a métrica
  persistida de `cost-per-accepted-delivery` no projeto quando disponível e,
  na ausência dela, o resumo da amostra;
- `estimatedCostUsd`: mediana do custo real registrado por entrega da amostra,
  arredondada a 6 casas; zero quando não há uso registrado;
- `suggestedScope`: resumo, Tasks sugeridas (a Task dominante da amostra,
  validada contra `TASK_KINDS`), `maxRuns: 1` e `estimatedDeliveries: 1`;
- `metrics`: referências versionadas das métricas persistidas consumidas
  (`definitionId`, `version`, `hash`, escopo e valores numéricos permitidos);
- `artifacts`: checksums SHA-256 canônicos de `proposal`, `evidence` e
  `metrics`, com contagem de itens; `inputChecksum` é o checksum do artefato
  `proposal`;
- `requiresHumanDecision: true` e `authorizesEffect: false`.

`origin` audita `source: "task-retro"`, versão do contrato, `projectId`,
gatilho avaliado, `requestedBy` (opcional, limitado e redigido), `generatedAt`,
`selectedRunIds`, `selectedPrs` (run, repositório, número/URL do PR e commit),
referências de métricas e os fatos da admissão de manutenção (`allowed`,
`reason`, orçamento e capacidade dedicados).

### Sanitização e determinismo

Todos os textos são redigidos por `redactSensitiveText` com os segredos
conhecidos do Orchestrator (`FACTORY_GITHUB_TOKEN`, chaves de modelos de
decisão e `knownSecrets` injetados). A validação recursiva recusa chaves de
prompt, erro, conversa, saída bruta e cadeia de raciocínio privada. O
construtor só lê propriedades permitidas das entregas; campos extras como
`prompt`, `error` ou `reasoning` são ignorados. A ordenação de entregas,
provas, artefatos, causas e referências de métricas é canônica, de modo que a
mesma entrada produz o mesmo checksum independentemente da ordem recebida.

## Persistência e coleta de fatos

- `projects.retro_config` (`jsonb`) persiste o gatilho padrão configurado por
  projeto; a coluna é adicionada por `ALTER TABLE ... ADD COLUMN IF NOT EXISTS`
  para bancos existentes.
- `retro_proposals` persiste `id`, `project_id`, `contract_version`, `status`
  (`pending` na criação), `input_checksum`, `payload` (`jsonb` com o contrato
  completo da proposta) e timestamps; índices por projeto/status e status.
  Não há vínculo com `runs`, `triggers` ou `artifacts` de Run: gerar a proposta
  não cria Trigger nem Run e não reserva orçamento nem capacidade.
- `loadRetroIntegratedDeliveriesFromPool` seleciona apenas fatos estruturados
  e persistidos: Runs do projeto com evento `integration.granted` (primeiro
  timestamp), evento opcional `acceptance.granted`, publicação
  (`repository`, `branch`, `commit_sha`, `pr_number`, `pr_url`), provas
  (`kind`, `validity`, `evaluated_commit`, evidências `{kind, checksum}`),
  artefatos (`kind`, `checksum`) e agregados de `attempt_usage` por Run
  (`attempts`, `succeeded`, `failed`, `cost_usd`, `duration_ms`,
  `total_tokens`, `failure_cause`). `prompt`, `error`, conteúdo de artefatos,
  mensagens, `stderr`/`stdout` e raciocínio privado nunca são consultados.
- O Orchestrator complementa a evidência com as definições e resumos
  persistidos das métricas `cost-per-accepted-delivery`, `delivery-flow` e
  `reliability` no escopo do projeto quando disponíveis.
- A gravação da proposta e do evento `retro.proposal-recorded` ocorre na mesma
  transação. O evento carrega apenas identidade, status, contrato, gatilho,
  checksum, Runs/PRs selecionados, referências de métricas e artefatos, com
  `requiresHumanDecision: true` e `authorizesEffect: false`.

## Disparo e admissão de manutenção

A configuração por projeto é exposta por `GET/POST/DELETE
/api/projects/:id/retro-config` (alias `PUT` para atualização) e CLI
`retro configure PROJECT_ID (--sample N | --since ISO --until ISO)`. A
configuração grava `retro.configured` sem segredos.

O disparo ocorre por `POST /api/projects/:id/retro` (ou `POST
/api/retro-proposals` com `projectId`) e pela CLI `retro trigger PROJECT_ID`,
aceitando gatilho salvo ou sobrescrito na requisição. Antes de ler a amostra ou
criar a proposta, o Orchestrator avalia os limites dedicados de manutenção da
Task `retro` com `loadMaintenanceAdmission` (mesmo contrato do
[ADR 0047](0047-orcamento-e-capacidade-dedicados-a-manutencao.md)). Se o
orçamento ou a capacidade dedicados estiverem não configurados ou esgotados,
responde `409` com `{ blocked: true, reason, error, maintenance }`, grava
`retro.blocked` sanitizado e não cria proposta, Trigger, Run, oferta ou
reserva. Orçamento e concorrência da operação principal não são consultados
nem consumidos. Amostra sem PRs integrados retorna `409` com
`no integrated PRs matched the retro trigger` sem criar proposta.

## API, CLI, central de decisões e dashboard

- `GET /api/retro-proposals?projectId=&status=&limit=` lista propostas;
  `GET /api/retro-proposals/:id` consulta uma proposta; `GET
  /api/projects/:id/retro-proposals` alias por projeto. Status inválido ou
  limite inválido retornam `400`; projeto ou proposta inexistente retorna
  `404`.
- `GET /api/decisions-center` (alias `GET /api/decisions`) expõe a central de
  decisões desta fatia com `{ generatedAt, projectId, counts: {
  pendingProposals, pendingDecisions }, pendingDecisions, retroProposals }`.
  Cada pendência tem `kind: "retro-proposal"`, `source: "retro"`, `runId: null`,
  `proposalId`, `title` igual ao problema, `status: "pending"`, ações
  declaradas `accept`/`reject`/`archive` (a operação estruturada é do ticket
  #56) e os campos de métrica/custo/escopo da proposta; `retroProposals` traz a
  proposta completa, incluindo origem, evidências e artefatos.
- `GET /api/status` inclui `retroProposals` com as propostas pendentes.
- CLI: `retro configure`, `retro trigger`, `retro proposals`, `retro show`,
  `decisions` e `status` (texto e `--json`) exibem a proposta pendente, sua
  origem, evidências, artefatos e o motivo de bloqueio de manutenção.
- Dashboard: a seção `Central de decisões · Propostas Retro`
  (`#retro-proposals`) mostra problema, hipótese, métrica esperada, custo
  estimado, escopo sugerido, origem (gatilho, solicitante, Runs e PRs),
  evidências, artefatos e referências de métricas, com escape HTML e
  tolerância a dados ausentes ou malformados; os cartões incluem a contagem de
  propostas pendentes.

A proposta permanece pendente e advisory: nenhuma recomendação, conteúdo de
proposta ou evento autoriza efeito. A operação humana explícita de
aceite/rejeição/arquivamento foi entregue pelo ticket #56
([ADR 0065](0065-decisao-humana-sobre-proposta-retro.md)): somente o aceite
humano materializa trabalho ou Trigger vinculado à proposta; rejeição e
arquivamento registram motivo e mantêm a fila limpa.

## Verificação e limites

`bun run check` cobre: validação de gatilhos de amostra/período e rejeição de
segredos; seleção determinística por amostra e período; construção da proposta
com problema, evidência, hipótese, métrica esperada, custo estimado, escopo,
origem, artefatos e checksum determinístico; redação de segredos e recusa de
raciocínio privado/campos proibidos; API de configuração, disparo, listagem,
detalhe, central de decisões e status; bloqueio por orçamento/capacidade
dedicados ou não configurados sem proposta/Run/Trigger; ausência de criação de
Run ou Trigger; formatação CLI; e renderização/escape/tolerância do dashboard.
O piloto (`bun run test:pilot`, `apps/runner/src/pilot-retro.ts`) cria fixtures
reais de PRs integrados em PostgreSQL com uso, provas, artefatos e segredos em
prompt/erro, configura amostra pela CLI, dispara a proposta pela CLI, confirma
status `pending`, origem, evidência, artefatos, ausência de segredos, contagem
inalterada de Runs/Triggers, exposição em API/central/CLI/status/dashboard e
recusa por limite de manutenção não configurado sem nova proposta, Run ou
Trigger.

Fora de escopo desta fatia: operação estruturada de aceite/rejeição/arquivamento
(#56), Task Ratchet e seu PR (#57/#58), disparo periódico automático por
relógio, uso de conversa ou raciocínio do Harness, treinamento de modelos e
backfill ilimitado.
