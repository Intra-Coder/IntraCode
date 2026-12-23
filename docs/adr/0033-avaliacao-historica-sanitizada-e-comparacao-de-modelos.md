# Avaliação histórica sanitizada e comparação de modelos/versões

O PRD exige que um Modelo de decisão seja avaliado com casos históricos sanitizados antes de
influenciar execução e que diferentes modelos e versões possam ser comparados sobre o mesmo
conjunto. Este ADR registra o contrato de casos históricos, o versionamento imutável dos conjuntos,
a execução de avaliações e a persistência/comparação de resultados, preservando os contratos dos
[ADRs 0030](0030-contrato-de-modelo-de-decisao-e-definicoes-versionadas.md) e
[0031](0031-adapters-de-modelo-de-decisao-jev-openai-gemini.md) e a autoridade do Orchestrator
([ADR 0003](0003-autoridade.md)).

## Casos históricos sanitizados

Cada caso é construído a partir de um Run terminal real (`succeeded`, `failed`, `blocked`,
`cancelled` ou `expired`) e tem apenas:

- `caseId` e `runId` (identidade do Run de origem);
- `input`: `DecisionModelInput` do ADR 0030 com fatos permitidos de Ticket (`ref`, `title`, `body`,
  `labels`), Run (`id`, `task`, `status`, `priority`, `modelTier`, `requirements`, `baseRef`,
  `baseCommit`) e projeto (`id`, `name`, `baseBranch`, `autonomy`, `allowedModels`,
  `maxAttempts`). O título e o corpo do Ticket derivam de um extrato limitado do texto inicial do
  Run/Issue (nunca o prompt completo) e passam por `sanitizeDecisionModelInput` (redação de
  segredos, limite de 2.000 caracteres no corpo e somente chaves permitidas); `conversation`,
  `messages`, `prompt` completo, `result`, `error`, `secrets`, `credentials` e qualquer campo
  fora da lista são descartados. Os fatos de projeto preferem o `projectSnapshot` imutável
  gravado no Run, recorrendo ao projeto vivo apenas para Runs legados sem snapshot, para que
  mudanças posteriores de nome, branch ou política não alterem o caso, o checksum ou o hash;
  `labels` vazio por padrão;
- `inputChecksum`: SHA-256 canônico (independente da ordem das chaves, compatível com o retorno do
  `jsonb` do PostgreSQL) dos fatos de entrada;
- `outcome`: desfecho real tipado com `status`, `success`, `effectiveModelTier`, `task`,
  `failureCategory`, `failureCause` e `functionalRegression`. A classificação de falha usa apenas
  `failureClassificationFromResult` (categoria, causa e regressão funcional), nunca texto livre de
  erro ou motivo.

`buildHistoricalCaseFromRun` recusa Runs não terminais, tarefas/estágios inválidos e entradas
malformadas. Nenhum segredo ou dado sensível do Run entra no caso; padrões conhecidos são
redigidos e o resultado é revalidado com `validateDecisionModelInput`.

## Conjuntos versionados e imutáveis

Um conjunto é `{ id, title, description, cases }` com casos ordenados por `caseId` em ordem de
code point (não `localeCompare`), hash SHA-256 do payload canônico incluindo `version`, e persistido em `historical_case_sets`
(`UNIQUE (set_id, version)` e `UNIQUE (set_id, hash)`). `planHistoricalCaseSetVersion` segue a
mesma regra das definições: conteúdo idêntico é idempotente (retorna a versão existente), qualquer
mudança cria `latest + 1` preservando as anteriores, a versão explícita precisa ser a próxima
(`latest + 1`, ou `1` quando vazio), e pedir uma versão existente com conteúdo diferente é
conflito `version-conflict` (imutável). A validação de um conjunto preserva todos os motivos de
rejeição do conteúdo em vez de colapsá-los no primeiro. Não existe atualização de conteúdo; os casos e
o hash de uma versão usada nunca mudam.

A API cria o conjunto a partir de `runIds` reais (`POST /api/historical-case-sets`), recusando
Runs inexistentes, não terminais ou duplicados, e expõe listagem/consulta por identificador e
versão (`GET /api/historical-case-sets`, `.../:id`, `.../:id/versions/:version`). A CLI expõe
`historical-case-sets`/`case-sets`, `historical-case-set create --file PATH` e
`historical-case-set show ID`. Eventos `historical-case-set.recorded` guardam apenas `setId`,
`version`, `hash` e `caseCount`, nunca os casos ou textos do Ticket.

## Avaliação e comparação

`evaluateHistoricalCaseSet(adapter, { definition, caseSet, knownSecrets, costPerCallUsd, now })`
executa a definição versionada persistida (`id`, `version`, `hash`) sobre cada caso do conjunto
persistido (`id`, `version`, `hash`) via `evaluateDecisionModel`, preservando a validação de saída,
a entrada sanitizada e a natureza advisory da recomendação. Por caso registra:

- identidade do caso, `runId`, `inputChecksum` e `outcome` real;
- `outcomeAlternative`: primeiro entre `outcome.status` e `outcome.effectiveModelTier` presente nas
  alternativas da definição (ou `null` quando não comparável);
- `status` (`recommended` ou `failed`), alternativa recomendada/rótulo/confiança/justificativa
  curta validada, ou a falha normalizada (`reason`, `retryable`, `status`, `outputReasons`,
  mensagem sanitizada);
- `agreed` (booleano quando há recomendação e desfecho representável, `null` caso contrário),
  `latencyMs` medido ao redor da chamada ao adapter e `costUsd` por chamada quando reportado pelo
  adapter (`adapter.costPerCallUsd`) ou configurado em
  `FACTORY_DECISION_MODEL_COST_PER_CALL_USD`.

O resumo registra totais de casos recomendados/falhos, `failuresByReason`, concordância
(`comparableCases`, `agreedCases`, `agreementRate`), latência (`totalMs`, `averageMs`, `maxMs`) e
custo (`measuredCases`, `totalUsd`, `averageUsd`). Resultados são persistidos de forma imutável em
`decision_evaluations` com identidade de definição, conjunto, modelo e métricas; o evento
`decision-evaluation.recorded` guarda apenas identidades, resumo e marcadores advisory
(`advisoryOnly: true`, `authorizesEffect: false`) — nunca entrada, justificativa ou segredo.
Avaliar marca a definição como usada, mas nunca altera Runs, seleção, autorização, execução ou
Limpeza.

O Orchestrator resolve o adapter pela configuração/ambiente do contrato do ADR 0031; uma avaliação
pode opcionalmente informar `model` (`{ id, version }`) para reutilizar o provedor configurado com
outra identidade/versão de modelo. Para `fixture` e `jev` (cujo contrato envia `model` com
`id` e `version` no corpo), a identidade/versão informada é propagada de fato; para
`openai-decisions` e `gemini-decisions`, que endereçam o provedor apenas pelo id do modelo, mudar
a versão é recusado com `unsupported-model-version` (é preciso configurar outro adapter), enquanto
um id diferente é enviado na requisição e realmente executado. Para o provedor `fixture`, o
Orchestrator usa uma seleção determinística (hash de modelo, definição e Run) para permitir
reprodução e comparação sem rede;
testes herméticos podem injetar adapters ou seletor via `createOrchestratorFetch`. A autenticação
continua apenas no ambiente do adapter.

A API expõe `POST /api/decision-evaluations`, `GET /api/decision-evaluations` (filtros por
conjunto, definição e modelo), `GET /api/decision-evaluations/:id` e
`GET /api/decision-evaluations/compare?caseSetId=...&caseSetVersion=...`, que devolve lado a lado
concordância, custo, latência e falhas de todas as avaliações do mesmo conjunto. A CLI expõe
`decision-evaluations`, `decision-evaluation run --set ID --definition ID [--model ID@VERSION]`,
`decision-evaluation show EVALUATION_ID` e `decision-evaluation compare --set ID`.

## Verificação

`bun run check` cobre construção sanitizada de casos, versionamento/imutabilidade/hash do conjunto,
avaliação com adapter fixture para múltiplos modelos e versões sobre o mesmo conjunto,
reprodutibilidade, concordância/custo/latência/falhas, ausência de segredos e formatação CLI.
`bun run test:pilot` cobre persistência real em PostgreSQL com Runs reais do piloto, criação e
consulta de conjuntos via API/CLI, conflito de versão, redação de segredo, avaliação de múltiplos
modelos e versões de definição sobre o mesmo conjunto, reprodução, falhas explícitas, comparação
via API/CLI, ausência de segredos em linhas/eventos/respostas e manutenção dos Runs.

## Limites

O Modo de observação (#62) e a ativação explícita de versão avaliada (#65) pertencem aos tickets
seguintes. O custo desta fatia é o custo por chamada declarado no adapter/ambiente, não a
contabilização detalhada de tokens de cada provedor.
