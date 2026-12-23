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

Opções de `createOrchestratorFetch` para injetar dependências sem alterar as rotas. `observeBase` substitui a observação da base do projeto (por padrão lê Git); `decisionModelAdapter`, `decisionModelAdapterError`, `decisionObservationRuntime`, `decisionModelAdapters` e `fixtureDecisionSelect` controlam a resolução, a seleção e o Modo de observação de Modelos de decisão; `evaluationClock` fornece relógio em milissegundos para avaliações; `knownSecrets` adiciona segredos a redigir; `executeIntegration` substitui o executor da operação de integração.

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

## Rotas HTTP do painel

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
| `GET` | `/api/specs/SPEC_ID` | Uma Spec com os Recortes da versão atual. |
| `GET` | `/api/catalog` | Operações disponíveis com campos, autonomia mínima e exigência de confirmação. |
| `GET` | `/api/stream` | Eventos por SSE; aceita `after`, `runId` e `projectId`. |
| `GET` | `/api/runs/:id/diff` | Diff da entrega, do repositório do projeto ou do PR, com segredos redigidos. |
| `GET` | `/api/runs/:id/pr-feedback` | Comentários e revisões do PR, como conteúdo não confiável. |
| `GET` | `/api/dispatcher` | A conversa com o [Despachante](../learn/dispatcher.md#despachante), da mais antiga à mais nova, e se há máquina para responder. Aceita `limit` e `projectId`. |
| `POST` | `/api/dispatcher/messages` | Envia `projectId`, `message` e `actor`; responde `201` com a mensagem, ou `503` sem máquina disponível. |
| `POST` | `/api/dispatcher/commands/:id` | Responde a um comando que espera, com `decision` (`authorize` ou `discard`) e `actor`. Respondido antes, `409`; pelo MCP, `403`. |
| `GET` | `/api/choices` | As [Escolhas](../learn/dispatcher.md#escolha) dos agentes, da mais nova à mais antiga. Aceita `projectId`. |

## Rotas HTTP de evidência visual, referências e retenção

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
| `GET` | `/api/runs/:id/artifacts/visual-review` | Retorna o artefato `visual-review`. |
| `GET` | `/api/retention` | Retorna política, itens e limpezas, com filtro `projectId`. |
| `POST` | `/api/retention/cleanup` | Executa a limpeza por retenção. |
| `POST` | `/api/retention/report` | Recebe o relato de itens locais de um Runner. |
