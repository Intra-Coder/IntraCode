# Modo de observação e histórico auditável

O [ADR 0030](0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md) define o
contrato do Modelo de decisão e as definições versionadas, e o
[ADR 0031](0031-adapters-de-modelo-de-decisao-jev-openai-gemini.md) define os adapters
substituíveis. Este ADR registra o Modo de observação (#62): uma versão de Modelo de
decisão é configurada por projeto para acompanhar Runs sem influenciar seleção,
autorização, execução nem Limpeza, com histórico auditável, concordância, custo,
latência, falhas e degradação determinística. O Orchestrator continua sendo a única
autoridade conforme os [ADRs 0001](0001-orquestracao-persistente.md),
[0003](0003-autoridade.md) e [0005](0005-piloto-seguro.md).

## Configuração por projeto

A configuração vive em `projects.decision_observation` (`jsonb`) com apenas
`definitionId` e `definitionVersion`; não entra em `projects.policy`, que continua
estritamente validada pelas regras de seleção, autorização e limpeza existentes.
`parseDecisionObservationConfig` valida identificador e versão positiva sem ecoar
conteúdo sensível. A configuração é exposta por API (`GET`/`POST`/`DELETE
/api/projects/:id/decision-observation`) e CLI (`decision-observation
configure|show|disable`), exige que a versão exista em `decision_definitions` e
registra os eventos `decision-observation.configured` e `decision-observation.disabled`
sem segredos. Cada Run grava a definição, versão e hash usados no próprio registro de
observação, de modo que mudanças posteriores de configuração não reescrevem o
histórico.

## Execução em paralelo sem efeito

No início de um Run de projeto com observação configurada, o Orchestrator cria um
registro `pending` com o snapshot sanitizado de entrada, política aplicável,
alternativas, escolha determinística efetiva e identidade de definição/modelo, e dispara
a avaliação do adapter em segundo plano. A resposta de criação do Run e o fluxo
determinístico não aguardam o modelo: classificação, `modelTier`, seleção de Runner,
autorização, execução e Limpeza permanecem exatamente os do caminho determinístico. O
registro de observação carrega `advisoryOnly: true` e `authorizesEffect: false`; a
recomendação nunca autoriza efeito.

O histórico separa explicitamente:

- `input`: fatos permitidos de Ticket/Run/projeto via `sanitizeDecisionModelInput`
  (segredos redigidos — inclusive `knownSecrets` do ambiente e da configuração do Orchestrator —,
  texto do ticket derivado/limitado a 2.000 caracteres, sem conversa, prompt completo ou
  credenciais), com `inputChecksum` SHA-256;
- `policy`: modo `observation`, marcadores `observationOnly`, `authorizesEffect:
  false`, `influencesSelection: false`, definição/versão/hash e fatos de política
  (`autonomy`, `allowedModels`, `maxAttempts`);
- `alternatives`: alternativas discretas da versão da definição usada;
- `recommendation`: saída validada com alternativa, confiança, justificativa curta,
  definição/versão/hash e modelo/versão, ou `null` em degradação;
- `effectiveChoice`: escolha determinística (tier/esforço, motivos e resumo da
  seleção de Runner) que foi realmente aplicada;
- `outcome`: resultado real do Run (status, sucesso, `finishedAt`, falha classificada, erro
  sanitizado e, quando aplicável, tier/esforço efetivos realmente usados);
- `cleanup`: Limpeza derivada do resultado/eventos (`state`, `worktreeRemoved`,
  remoções, preservações e referências de recuperação);
- `failure`, `latencyMs`, `cost` e `agreement`.

Segredos conhecidos do ambiente, padrões de segredo e chaves de raciocínio privado
são redigidos ou recusados pela mesma validação do contrato de decisão. Eventos
`decision-observation.recorded|recommended|fallback|outcome` carregam apenas resumo e
referências sanitizadas, sem entrada completa nem justificativa.

## Concordância, custo, latência e falhas

`evaluateDecisionObservationAgreement` só materializa concordância após o resultado
real existir. O resultado real é mapeado para uma alternativa discreta primeiro pelo
status do Run (`succeeded`, `failed`, `blocked`, ...) e depois pelos fatos efetivos do
resultado real quando a definição pergunta sobre tier/esforço (`effectiveModelTier` e
`effectiveEffort` registrados em `outcome`, com `basis: "outcome-tier"`). A escolha
determinística efetiva (`effective-choice`) é apenas fallback explícito e documentado
para registros/resultados legados sem esses fatos; não é a métrica principal. Se a
definição não mapeia nenhuma alternativa, o registro marca
`comparable: false`/`basis: "unmapped"` em vez de inventar concordância; fallback sem
recomendação registra `basis: "no-recommendation"`.

A latência é medida em milissegundos ao redor da chamada ao adapter e a avaliação em
segundo plano tem timeout próprio no Orchestrator
(`FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS`, padrão 30 s), degradando para
`fallback` com motivo `timeout` mesmo com adapters que não respeitam prazo. O custo é
registrado quando o adapter informa `cost` (`{ amount, currency }`, normalizado por
`normalizeDecisionModelCost`) ou `costPerCallUsd`, ou quando configurado
`FACTORY_DECISION_MODEL_COST_PER_CALL_USD` (os adapters Jev, OpenAI Decisions e Gemini
Decisions expõem `cost`/`costPerCallUsd` configurados); fica `null` e contabilizado como
não reportado quando indisponível. A Limpeza usa o evento de limpeza mais recente
(ordem do store, `created_at DESC, id DESC`) apenas quando `result.cleanup` está ausente. `summarizeDecisionObservationMetrics` agrega totais,
recomendações/fallbacks/pendentes, falhas por motivo, taxa de concordância, latência
(amostras, média, máxima), custo por moeda e recortes por definição e por modelo.

## Persistência, API e CLI

A tabela `decision_observations` guarda um registro por Run (`UNIQUE (run_id)`), com
colunas para definição/versão/hash, modelo, entrada, checksum, política, alternativas,
recomendação, falha, escolha efetiva, resultado, limpeza, concordância, latência, custo
e timestamps. O registro nasce `pending` e recebe a avaliação (`recommended` ou
`fallback`) e o fechamento de resultado/Limpeza/concordância de forma idempotente; o
histórico não é editado para reescrever recomendação ou resultado.

- `GET /api/runs/:id/decision-observation` consulta o registro do Run (e o detalhe do
  Run inclui `decisionObservation`);
- `GET /api/decision-observations` lista com filtros `projectId`, `runId`,
  `definitionId`, `modelId`, `status` e `limit`;
- `GET /api/decision-observations/metrics` devolve as métricas agregadas com os mesmos
  filtros de projeto/definição/modelo;
- CLI: `decision-observation configure|show|disable`, `decision-observations [--project
  ID] [--run ID] [--definition ID] [--model ID] [--status ...] [--json]`,
  `decision-observation metrics [--project ID] [--definition ID] [--model ID]
  [--json]`, e `run show` exibe o registro do Run.

## Fallback determinístico

Modelo indisponível (adapter não configurado ou configuração inválida), timeout,
`unavailable`, `api-error` ou `invalid-response` (incluindo alternativa desconhecida,
limiar violado, segredo ou raciocínio privado) degradam para `fallback` com o motivo
normalizado sanitizado, sem lançar erro para o fluxo do Run. O registro mantém a
escolha determinística efetiva e o Run segue normalmente; a IntraCode continua operando
sem IA generativa. Para fixture, o Orchestrator aceita
`FACTORY_DECISION_MODEL_FIXTURE_*` (alternativa, confiança, justificativa, atraso,
custo e gatilhos de falha por referência de ticket) apenas para testes herméticos e
piloto, sem rede externa.

## Verificação

`bun run check` cobre o contrato de domínio (configuração, builders de entrada/política,
escolha efetiva, resultado, limpeza, concordância contra resultado real, métricas, custo e
adapter fixture), a API do Orchestrator com adapter fixture, adapter HTTP real e sem adapter
(fallback), timeout do Orchestrator, timeout/indisponibilidade/invalidez, sanitização com
`knownSecrets`, recusa de raciocínio privado e ausência de efeito no Run. `bun run test:pilot` configura
a observação por projeto via CLI/API, executa um Run real com Runner e modelo fixture,
comprova paridade com o caminho determinístico, consulta o histórico auditável por
API/CLI, verifica concordância/custo/latência, exercita fallback de timeout com Run
concluído, resposta inválida e indisponibilidade, e confirma ausência de segredos ou
raciocínio privado no banco e nos eventos.

## Limites

A avaliação com conjuntos de casos históricos sanitizados e comparação lado a lado de
modelos/versões pertence ao ticket #63; a ativação explícita de uma versão avaliada para
influenciar seleção dentro da política pertence ao ticket #65. Este ADR fixa apenas o
Modo de observação sem efeito e seu histórico.
