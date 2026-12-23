# API HTTP do Orchestrator

Exports públicos de `@software-factory/orchestrator` para criar o handler HTTP do Orchestrator e configurar suas dependências injetáveis.

## <a id="OrchestratorFetchOptions"></a>OrchestratorFetchOptions

```ts signature
export interface OrchestratorFetchOptions {
  observeBase?: ProjectBaseObserver;
  decisionModelAdapter?: DecisionModelAdapter | null;
  decisionModelAdapterError?: string | null;
  decisionObservationRuntime?: DecisionObservationRuntime;
  decisionModelAdapters?: DecisionModelAdapter[];
  fixtureDecisionSelect?: (
    request: DecisionModelRequest,
    model: DecisionModelReference,
  ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
  evaluationClock?: () => number;
  /** Deterministic wall clock for quota/selection paths in tests. */
  clock?: () => Date;
  knownSecrets?: readonly (string | null | undefined)[];
  executeIntegration?: IntegrationExecutor;
  /** The installed env files; without them, settings are only read. */
  factorySettings?: FactorySettings;
}
```

Opções de `createOrchestratorFetch` para injetar dependências sem alterar as rotas. `observeBase` substitui a observação da base do projeto (por padrão lê Git); `decisionModelAdapter`, `decisionModelAdapterError`, `decisionObservationRuntime`, `decisionModelAdapters` e `fixtureDecisionSelect` controlam a resolução, a seleção e o Modo de observação de Modelos de decisão; `evaluationClock` fornece relógio em milissegundos para avaliações e `clock`, o relógio de cotas e seleção; `knownSecrets` adiciona segredos a redigir; `executeIntegration` substitui o executor da operação de integração; `factorySettings` aponta os arquivos de ambiente instalados, sem os quais as configurações são somente leitura.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator), [Modo de observação](../learn/decisions.md#modo-de-observacao), [Base do projeto](../learn/context-and-recovery.md#base-do-projeto)

## <a id="createOrchestratorFetch"></a>createOrchestratorFetch

```ts signature
export declare function createOrchestratorFetch(
  store: FactoryStore,
  env?: Record<string, string | undefined>,
  options?: OrchestratorFetchOptions,
): (request: Request) => Promise<Response>;
```

Cria a função `fetch` que atende a API HTTP do Orchestrator sobre o `FactoryStore` informado, incluindo o painel, operações estruturadas, Central de decisões, manutenção, Retro, Ratchet, artefatos, eventos e polling do GitHub. Usa `env` (padrão `process.env`) para segredos, tokens, TTLs e configuração de Modelo de decisão, e `options` para injetar observação de base, adaptadores e executor de integração. Retorna `(request: Request) => Promise<Response>`; entradas inválidas, conflitos, restrições de política ou operações indisponíveis geram respostas 400, 403, 404, 409, 422 ou 501 conforme a rota, e exceções inesperadas viram resposta 500, sem propagar exceções para fora do handler.

**Learn:** [Orchestrator](../learn/overview.md#orchestrator), [Operação estruturada](../learn/delivery.md#operacao-estruturada), [Central de decisões](../learn/delivery.md#central-de-decisoes)

## Regras das requisições

- O `Host` precisa ser de loopback ou estar em [`FACTORY_ALLOWED_HOSTS`](environment.md#FACTORY_ALLOWED_HOSTS); o endereço de [`FACTORY_BIND_HOST`](environment.md#FACTORY_BIND_HOST) também vale.
- Todo `POST` precisa de `Content-Type: application/json`. Um cabeçalho `Origin`, quando enviado, precisa ter o mesmo host da requisição. O que foge destas duas regras recebe `403` com `local JSON clients only`.
- Em loopback puro não há autenticação. Com o Orchestrator exposto, ou com [`FACTORY_AUTH=required`](environment.md#FACTORY_AUTH), toda rota exige `Authorization: Bearer`, menos `GET /health` e a página do painel. Sem credencial válida, a resposta é `401`.
- Um token de Runner só alcança as rotas da execução dele e responde por um único `runnerId`; o resto recebe `403`. Um token de operador alcança todas, e a identidade dele substitui o `actor` declarado.

O passo a passo para expor o serviço está em [Expor o Orchestrator na Tailnet](../guides/expor-na-tailnet.md).

## Rotas HTTP

`:id` é um segmento do caminho. A coluna **Efeito** cita os filtros da query que cada leitura aceita.

### Estado e acesso

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/health` | Serviço, release e banco. |
| `GET` | `/api/status` | Resumo operacional. |
| `GET` | `/api/queues` | Filas por projeto e [Regime de fila](../learn/queues-and-maintenance.md#regime-de-fila). Aceita `projectId`. |
| `GET` | `/api/reconciliation` | Reconcilia e devolve o estado: Runners, Runs órfãos e pendências. |
| `GET` | `/api/events` | Eventos registrados. Aceita `type`, `types` (separados por vírgula), `runId`, `runnerId` e `limit`. |
| `GET` | `/api/fallback-taxonomy` | Taxonomia de causas de Fallback. |
| `GET` | `/api/decisions-center`, `/api/decisions` | [Central de decisões](../learn/delivery.md#central-de-decisoes). Aceita `projectId`. |
| `POST` | `/api/decisions-center/actions`, `/api/decisions/actions` | Executa uma ação da Central. |
| `GET` | `/api/access/self` | Identidade da credencial usada e sua validade. |
| `GET` | `/api/access/tokens` | Tokens emitidos, sem o valor. Só existe com autenticação. |
| `POST` | `/api/access/rotate` | Troca o próprio token e responde `201`. Só existe com autenticação. |

### Projetos e configurações

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/projects` | Lista, ou cadastra e atualiza um projeto. |
| `GET`, `POST` | `/api/missions` | Lista ou cria [Missões](../learn/cost-and-metrics.md#missao). Aceita `projectId`. |
| `GET` | `/api/missions/:id` | Uma Missão. |
| `GET` | `/api/projects/:id/proofs` | [Provas](../learn/context-and-recovery.md#prova) do projeto e a base observada. |
| `POST` | `/api/projects/:id/base/check` | Observa a base agora e invalida as provas que ela ultrapassou. |
| `GET` | `/api/projects/:id/work-graph` | Grafo de trabalho do projeto. |
| `GET` | `/api/projects/:id/variables` | [Variáveis do projeto](../learn/vault.md#variavel-do-projeto): nomes, valores legíveis e o que o `.env.example` espera. |
| `POST` | `/api/projects/:id/pause-implementations`, `/api/projects/:id/implementations/pause` | Pausa a admissão de implementações. |
| `POST` | `/api/projects/:id/resume-implementations`, `/api/projects/:id/implementations/resume` | Retoma a admissão. |
| `POST` | `/api/projects/:id/promotion`, `/api/projects/:id/promote-dev-to-main` | Sempre recusada: a promoção é humana. |
| `GET`, `POST`, `DELETE` | `/api/projects/:id/decision-observation` | Lê, ativa ou desliga o [Modo de observação](../learn/decisions.md#modo-de-observacao). |
| `GET`, `POST`, `DELETE` | `/api/projects/:id/decision-activation` | Lê, ativa ou desliga o Modelo de decisão do projeto. |
| `GET`, `POST` | `/api/factory/settings` | Lê ou muda uma configuração da IntraCode, com `name`, `value` (texto ou `null`) e `actor`. |

### Pedidos e operações

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/triggers` | Lista ou cria [Triggers](../learn/overview.md#trigger). Aceita `projectId`. |
| `GET`, `POST` | `/api/operations` | Lista a trilha ou executa uma [Operação estruturada](../learn/delivery.md#operacao-estruturada). Aceita `projectId`, `kind` e `limit`. |
| `GET` | `/api/operations/:id` | Um registro da trilha. |
| `POST` | `/api/operations/KIND` | Executa a operação sem `kind` no corpo. `KIND` é `pause-implementations`, `resume-implementations`, `authorize-integration`, `authorize-publication`, `promote-dev-to-main` ou `decide-retro-proposal`. |
| `POST` | `/api/commands` | Interpreta um [Comando em linguagem natural](../learn/delivery.md#comando-em-linguagem-natural). |
| `GET` | `/api/slices`, `/api/slices/:id` | Recortes publicados. A lista aceita `projectId`, `runId`, `repository`, `issueNumber` e `limit`. |
| `POST` | `/api/github/poll` | Consulta o GitHub agora. Aceita `projectId` no corpo. |

### Runs

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/runs` | Lista ou cria [Runs](../learn/overview.md#run). Aceita `missionId`, `limit` e, para um Runner, `assignedRunner` com `active=true`. |
| `GET` | `/api/runs/:id` | Detalhe com eventos, artefatos e aceite. |
| `GET` | `/api/runs/:id/context` | [Contexto do Run](../learn/context-and-recovery.md#contexto-por-run). |
| `GET` | `/api/runs/:id/checkpoint` | Resultado verificado do [Run anterior](../learn/context-and-recovery.md#run-anterior). |
| `GET` | `/api/runs/:id/lineage` | Linhagem do Run. |
| `GET` | `/api/runs/:id/selection` | Motivos da [Seleção de Runner](../learn/capacity.md#selecao-de-runner). |
| `GET` | `/api/runs/:id/decomposition` | Recortes de um Run Decompose. |
| `POST` | `/api/runs/:id/decomposition/publish` | Publica os Recortes no GitHub. |
| `GET` | `/api/runs/:id/artifacts/NOME` | Um artefato: `report`, `run-summary`, `decomposition`, `code-delivery`, `review`, `visual-review`, `integration-validation`, `run-context` ou `ratchet-selection`. |
| `POST` | `/api/runs/:id/requeue` | Cria um novo Run a partir de um bloqueado. |
| `POST` | `/api/runs/:id/respond` | Registra a [Resposta humana](../learn/context-and-recovery.md#resposta-humana) e cria outro Run. |

### Entrega

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/runs/:id/publication` | Lê a publicação do código ou a registra pelo Runner. |
| `GET` | `/api/runs/:id/proofs` | Provas do Run. |
| `GET` | `/api/runs/:id/review`, `/api/runs/:id/rework`, `/api/runs/:id/validation` | Revisão automatizada, Rework e Integração validada ligados ao Run. |
| `POST` | `/api/runs/:id/acceptance` | Avalia o aceite contra a base atual e o registra. |
| `GET`, `POST` | `/api/runs/:id/integration` | Lê ou autoriza a integração. |
| `GET`, `POST` | `/api/runs/:id/environment-publication` | Lê ou autoriza a publicação em um ambiente. |
| `POST` | `/api/runs/:id/promotion`, `/api/runs/:id/promote-dev-to-main` | Sempre recusada: a promoção é humana. |
| `GET` | `/api/runs/:id/self-maintenance` | Estado da [Automanutenção](../learn/delivery.md#automanutencao). |
| `POST` | `/api/runs/:id/self-maintenance/approval` | Decide com `decision`; os sufixos `/approve` e `/reject` já dizem a decisão. |
| `GET` | `/api/runs/:id/ratchet` | Dívida delimitada de um Run Ratchet. |

### Runners e execução

O Runner usa as rotas `POST` desta tabela, menos as de recuperação. As que mudam um Run exigem `runnerId` e o [Fencing token](../learn/capacity.md#fencing-token) atual.

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/runners` | Lista ou cadastra [Runners](../learn/overview.md#runner). |
| `POST` | `/api/runners/heartbeat` | Recebe o heartbeat e as medições. |
| `POST` | `/api/runners/:id/reconcile` | Recebe os manifestos locais depois de uma queda. |
| `POST` | `/api/runners/:id/recovery/verify`, `/api/runners/:id/recovery/reset` | Uma pessoa confirma a recuperação do Runner ou reinicia um estágio vencido. |
| `POST` | `/api/runs/claim` | Pede trabalho; responde com uma [Oferta](../learn/capacity.md#oferta) quando há. |
| `POST` | `/api/offers/:id/confirm` | Confirma a Oferta antes de executar. |
| `POST` | `/api/runs/:id/progress` | Relata progresso e renova as reservas. |
| `POST` | `/api/runs/:id/clean-base` | Pede a [Prova de base limpa](../learn/context-and-recovery.md#prova-de-base-limpa). |
| `POST` | `/api/runs/:id/permit` | Confere autorização e reservas e entrega o modelo da tentativa. Sem permissão, responde `null`. |
| `POST` | `/api/runs/:id/events`, `/api/runs/:id/artifacts` | Registra um evento ou um artefato. |
| `POST` | `/api/runs/:id/status` | Muda o estado. Com `preflight=1`, só confere se o Contexto final pode ser gravado. |
| `GET`, `POST` | `/api/runs/:id/usage` | Lê ou registra o [uso por tentativa](../learn/cost-and-metrics.md#registro-de-uso-por-tentativa). |
| `GET` | `/api/offers`, `/api/capacity-reservations` | Ofertas e Reservas de capacidade. Aceitam `state`, `runId` e `runnerId`. |
| `GET` | `/api/reservations` | Reservas de recursos compartilhados. Aceita `state` e `runId`. |

### Limites e uso

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/budgets` | Lista ou define [Orçamentos](../learn/cost-and-metrics.md#orcamento). Aceita `scope` com `scopeId`, `runId`, `projectId` ou `missionId`. |
| `GET` | `/api/budgets/:scope/:scopeId` | Um Orçamento. |
| `GET`, `POST` | `/api/quotas` | Lista ou define [Cotas](../learn/cost-and-metrics.md#cota). Aceita `provider`, `account`, `model` e `window`. |
| `GET` | `/api/quotas/:provider/:account/:model/:window` | Uma Cota. |
| `GET` | `/api/usage` | Uso agregado. Aceita `runId`, `projectId`, `missionId`, `task`, `spec` e `limit`. |
| `GET` | `/api/estimates` | [Estimativas](../learn/capacity.md#estimativas-e-recalibracao). Exige `projectId`; aceita `task` e `spec`. |

### Manutenção e Retro

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/maintenance`, `/api/maintenance/limits` | Lê ou define os limites de manutenção. Aceita `projectId`. |
| `GET` | `/api/maintenance/limits/:projectId` | Limites de um projeto. |
| `POST` | `/api/maintenance/ratchet/config` | Define a configuração de [Ratchet](../learn/queues-and-maintenance.md#task-ratchet). |
| `GET` | `/api/maintenance/ratchet/config/:projectId` | Configuração de um projeto. |
| `GET`, `POST` | `/api/maintenance/ratchet/debt-items` | Lista ou registra [Itens de dívida](../learn/queues-and-maintenance.md#item-de-divida-delimitado). Aceita `projectId` e `status`. |
| `POST` | `/api/maintenance/ratchet/trigger`, `/api/maintenance/ratchet/tick` | Dispara o Ratchet de um projeto ou avalia os que venceram. |
| `GET` | `/api/maintenance/ratchet` | Disparos. Aceita `projectId` e `limit`. |
| `GET`, `POST`, `PUT`, `DELETE` | `/api/projects/:id/retro-config` | Lê, define ou remove o gatilho da Retro. |
| `POST` | `/api/projects/:id/retro`, `/api/retro-proposals` | Gera uma [Proposta Retro](../learn/queues-and-maintenance.md#proposta-retro). A segunda exige `projectId`. |
| `GET` | `/api/retro-proposals`, `/api/projects/:id/retro-proposals` | Propostas. Aceitam `status`; a primeira, também `projectId` e `limit`. |
| `GET` | `/api/retro-proposals/:id` | Uma proposta. |
| `POST` | `/api/retro-proposals/:id/decision` | Aceita, rejeita ou arquiva a proposta. |

### Métricas

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/api/metrics` | [Métricas](../learn/cost-and-metrics.md#metricas-de-entrega-e-reliabilidade) por definição. Aceita `definitionId` (padrão `delivery-flow`), `definitionVersion`, `runId`, `projectId` e `missionId`. |
| `GET` | `/api/metrics/cost-per-accepted-delivery` | [Custo por Entrega aceita](../learn/cost-and-metrics.md#custo-por-entrega-aceita). Aceita `definitionVersion`, `runId`, `projectId` e `missionId`. |
| `GET`, `POST` | `/api/metrics/snapshots` | Lista ou grava medições. |
| `GET` | `/api/metrics/snapshots/:id` | Uma medição. |
| `GET`, `POST` | `/api/metric-definitions` | Lista ou versiona definições. Aceita `definitionId`, `latest` e `limit`. |

### Modelos de decisão

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET`, `POST` | `/api/decision-definitions` | Lista ou versiona [definições de decisão](../learn/decisions.md). Aceita `definitionId`, `latest` e `limit`. |
| `GET` | `/api/decision-definitions/:id`, `/api/decision-definitions/:id/versions/:version` | Uma definição ou uma versão dela. |
| `POST` | `/api/decision-definitions/:id/versions/:version/validate` | Confere uma resposta contra a definição. |
| `GET`, `POST` | `/api/historical-case-sets` | Lista ou cria conjuntos de casos históricos. |
| `GET` | `/api/historical-case-sets/:id`, `/api/historical-case-sets/:id/versions/:version` | Um conjunto ou uma versão dele. |
| `GET`, `POST` | `/api/decision-evaluations` | Lista ou executa avaliações. Aceita `caseSetId`, `caseSetVersion`, `definitionId`, `definitionVersion`, `modelId`, `modelVersion` e `limit`. |
| `GET` | `/api/decision-evaluations/compare`, `/api/decision-evaluations/:id` | Compara avaliações ou lê uma. |
| `GET` | `/api/decision-observations` | Observações. Aceita `projectId`, `runId`, `definitionId`, `modelId`, `status` e `limit`. |
| `GET` | `/api/decision-observations/metrics` | Concordância e falhas das observações. |
| `GET` | `/api/runs/:id/decision-observation` | Observação de um Run. |

### Cofre

Nenhuma destas rotas devolve o valor de um segredo.

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/api/vault` | Chave pública, tipos, integrações e segredos cadastrados. Aceita `projectId`. |
| `GET` | `/api/vault/uses` | Usos permitidos e recusados. Aceita `projectId` e `runId`. |
| `POST` | `/api/vault/secrets` | Guarda um valor já selado. Pelo MCP, `403`; sem Broker, `503`. |
| `POST` | `/api/vault/rekey` | Sela de novo, com a chave atual, os valores antigos. |
| `GET` | `/api/runs/:id/integrations` | Ações que o Runner pode oferecer àquele Run. Exige `runnerId`. |
| `POST` | `/api/runs/:id/integration-calls` | Executa uma ação de [Integração](../learn/vault.md#integracao) pelo Broker. |
| `POST` | `/api/runs/:id/secret-releases` | Entrega um valor selado ao navegador ou aos processos do Run. |

### QA

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/api/qa`, `/api/qa/:id` | [Avaliações de QA](../learn/qa.md#avaliacao-de-qa) ou uma delas, com o veredito do momento. A lista aceita `projectId`. |
| `GET` | `/api/qa/files/:runId/:nome` | Um arquivo de evidência. |
| `GET`, `POST` | `/api/runs/:id/qa` | O Runner lê o que avaliar e envia o relato. |

### Painel

O [Painel](../adr/0084-painel-web.md) usa a mesma API das outras superfícies. Estas rotas existem para ele e servem a qualquer cliente.

| Método | Caminho | Efeito |
| --- | --- | --- |
| `GET` | `/` | Página do painel; 503 com instrução quando `bun run web:build` não foi executado. |
| `GET` | `/api/skills` | Runs, sucessos e aceites de cada versão de skill. Aceita `projectId`. |
| `GET` | `/api/ci/experiments` | Experimentos de CI com as medições e o veredito. Aceita `projectId`. |
| `GET` | `/api/ci/report` | Tempos e estabilidade de um workflow do GitHub Actions. Exige `projectId` e `workflow`; aceita `branch`. |
| `GET` | `/api/costs` | Relatório de custo. Aceita `by` (`project`, `mission`, `task`, `model`, `runner` ou `day`), `projectId`, `missionId`, `task`, `runnerId`, `model`, `from` e `to`. |
| `GET` | `/api/prices` | Catálogo de preços, do mais novo ao mais antigo. |
| `POST` | `/api/prices` | Inclui um preço de modelo ou uma assinatura. Preço existente responde `409`. |
| `GET` | `/api/specs` | Specs mais recentes, com as mensagens e versões; aceita `projectId`. |
| `GET` | `/api/specs/:id` | Uma Spec com os Recortes da versão atual. |
| `GET` | `/api/catalog` | Operações disponíveis com campos, autonomia mínima e exigência de confirmação. |
| `GET` | `/api/stream` | Eventos por SSE; aceita `after`, `runId` e `projectId`. |
| `GET` | `/api/runs/:id/diff` | Diff da entrega, do repositório do projeto ou do PR, com segredos redigidos. |
| `GET` | `/api/runs/:id/pr-feedback` | Comentários e revisões do PR, como conteúdo não confiável. |
| `GET` | `/api/dispatcher` | A conversa com o [Despachante](../learn/dispatcher.md#despachante), da mais antiga à mais nova, e se há máquina para responder. Aceita `limit` e `projectId`. |
| `POST` | `/api/dispatcher/messages` | Envia `projectId`, `message` e `actor`; responde `201` com a mensagem, ou `503` sem máquina disponível. |
| `POST` | `/api/dispatcher/commands/:id` | Responde a um comando que espera, com `decision` (`authorize` ou `discard`) e `actor`. Respondido antes, `409`; pelo MCP, `403`. |
| `GET` | `/api/choices` | As [Escolhas](../learn/dispatcher.md#escolha) dos agentes, da mais nova à mais antiga. Aceita `projectId`. |

### Evidência visual, referências e retenção

A tabela lista as rotas de [Referência aprovada](../learn/visual-evidence.md#referencia-aprovada), [Evidência visual](../learn/visual-evidence.md#evidencia-visual), [Revisão visual](../learn/visual-evidence.md#revisao-visual) e [Retenção](../learn/retention.md#retencao). `POST /api/runs` aceita o campo `captureContract` com o [Contrato de captura](../learn/visual-evidence.md#contrato-de-captura).

| Método | Caminho | Efeito |
| --- | --- | --- |
| `POST` | `/api/projects/:projectId/references` | Registra uma versão de Referência aprovada com `metadata` e `contentBase64`. |
| `GET` | `/api/projects/:projectId/references` | Lista Referências aprovadas, com filtros de cenário, dispositivo e viewport. |
| `GET` | `/api/projects/:projectId/references/:referenceId` | Retorna uma versão. |
| `GET` | `/api/projects/:projectId/references/:referenceId/original` | Retorna os bytes originais. |
| `POST` | `/api/runs/:id/visual-evidence` | Grava uma captura; exige `runnerId` e `fencingToken`. |
| `POST` | `/api/runs/:id/visual-evidence/batch` | Grava um lote de capturas, tudo ou nada. |
| `GET` | `/api/runs/:id/visual-evidence` | Lista as capturas do Run. |
| `GET` | `/api/runs/:id/visual-evidence/:evidenceId` | Retorna os metadados de uma captura. |
| `GET` | `/api/runs/:id/visual-evidence/:evidenceId/original` | Retorna os bytes originais com `x-content-sha256`. |
| `GET` | `/api/runs/:id/visual-evidence/:evidenceId/thumbnail` | Retorna a Miniatura derivada. |
| `GET` | `/api/runs/:id/visual-review` | Retorna o registro da Revisão visual. |
| `GET` | `/api/retention` | Retorna política, itens e limpezas, com filtro `projectId`. |
| `POST` | `/api/retention/cleanup` | Executa a limpeza por retenção. |
| `POST` | `/api/retention/report` | Recebe o relato de itens locais de um Runner. |
