# Classificação multidimensional determinística

O Classificador em `@software-factory/core` passa a caracterizar o trabalho do Ticket nas dez
dimensões exigidas pelo PRD: complexidade, escopo, risco, ambiguidade, especialização, contexto,
ferramentas, recursos, verificabilidade e reversibilidade. Cada dimensão devolve um nível tipado
(`low`, `medium` ou `high`) e motivos legíveis em português, determinísticos e estáveis para a mesma
entrada.

## Contrato

`classifyTicket` preserva os campos e consumidores existentes (`complexity`, `risk`, `ambiguity`,
`resources`, `reasons` e `recommendedModelTier`) e acrescenta:

- `dimensions`: as dez dimensões com `{ level, reasons[] }`;
- `recommendedEffort`: `low`, `medium` ou `high`, derivado deterministicamente das dimensões;
- `recommendation`: `{ modelTier, effort, source: "deterministic", reasons[] }`.

Os motivos são construídos apenas com rótulos, níveis e indicadores fixos em português; nunca
repetem o prompt, o corpo do Ticket ou segredos. A mesma entrada produz sempre a mesma saída, sem
depender de relógio, ordem de iteração ou estado externo.

## Recomendação e precedência

A recomendação de tier e esforço é determinística e considera as dimensões que elevam o esforço:
risco, complexidade, ambiguidade, escopo, especialização, contexto, ferramentas, recursos,
reversibilidade baixa e baixa verificabilidade quando já há dimensão exigente. O tier e o esforço
resultantes são `economy`/`low` sem dimensões exigentes, `standard`/`medium` para dimensões médias e
`premium`/`high` quando há dimensão alta ou reversibilidade baixa.

`resolveClassificationRecommendation` registra qualquer recomendação de Modelo de decisão recebida,
mas mantém a recomendação determinística como efetiva. Quando o modelo diverge, a resolução marca
`overridden: true` e explica em português que regras determinísticas prevalecem. Os níveis das
dimensões também não são alterados por recomendação de modelo; a ativação dentro da política, com
avaliação registrada, pertence às fatias próprias de Modelo de decisão.

## Persistência, API e CLI

`runs.classification` (`jsonb`) guarda a classificação do Run e `FactoryStore.createRun` calcula a
classificação quando o chamador não a fornece. A criação do Run grava `run.classified` com a
classificação e o tier usado, além de incluir a classificação em `run.created`; os fluxos de
Trigger GitHub e Resposta humana também persistem e registram a classificação, sem prompt nem
segredos nos eventos. Quando o cliente não informa `modelTier`, a criação usa a recomendação
determinística; um `modelTier` explícito do operador continua sendo respeitado para compatibilidade.

`GET /api/runs` e `GET /api/runs/:id` expõem `classification` no Run e no detalhe; `GET /api/status`
inclui a classificação nos Runs recentes. A CLI imprime dimensões, níveis, motivos e recomendação
em `run show` e `run create` (e no JSON), usando o formatador compartilhado em `@software-factory/core`.

## Verificação

`bun run check` cobre as dez dimensões, a estabilidade dos motivos em português, a recomendação
determinística de tier e esforço, a precedência sobre recomendações de modelo, a compatibilidade
dos campos legados, a API do Orchestrator e o formato da CLI. `bun run test:pilot` cria Runs reais,
confirma a classificação persistida em `runs.classification`, os eventos `run.classified` e
`run.created`, a seleção determinística de tier sem override, a exposição em API/CLI e a ausência
do prompt nos eventos.
