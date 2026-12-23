# Piloto de classificação de falha — ticket #41 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `ticket/41-failure-classification` (base `integration/spec-7-distributed-recovery` em
  `3b02cc5`)
- Comando de contrato: `bun run test:pilot` (Orchestrator, Runner e PostgreSQL locais nas portas
  padrão do piloto; OpenCode substituído pelo fixture)
- Resultado: `PASS` — todos os cenários anteriores das specs #1, #2, #3, #4 e #6 e da
  reconciliação distribuída continuam verdes, incluindo a nova cobertura de classificação de falha.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e testes herméticos
  passando, sem exigir PostgreSQL.

## Cobertura adicionada

- Run com estágio de capacidade `pressure` no período termina como `failed` com texto do agente
  alegando regressão funcional: a classificação determinística é `environment`
  (`resource-pressure`), `functionalRegression: false`, `retryable: true`, `fallback.dimension:
  runner`; `run.failure-classified` é emitido sem prompt/segredos e `failureMetrics.environmentFailures`
  aumenta em 1 sem alterar `functionalRegressions`.
- Run com estágio `normal` e texto do agente alegando CPU/memória/rede/cota é classificado como
  `functional` (`verification`), incrementando exatamente uma regressão funcional; o texto do
  agente não aparece nas evidências.
- Eventos estruturados `model.failed` com motivo `quota`, `harness` e `authorization` produzem
  categorias distintas com fallback por causa (`provider`, `model`, sem fallback) e permanecem
  fora de `functionalRegressions`.
- `GET /api/runs/:id`, `GET /api/status` (`failureMetrics`) e a CLI (`run show`, `run show --json`,
  `status`, `status --json`) expõem classificação, evidências e métricas separadas.

## Confirmações de resíduo

- As worktrees descartáveis do piloto permaneceram fora do checkout principal do clone consumidor
  e foram removidas; o checkpoint principal do projeto consumidor ficou intacto (`HEAD` e
  `status --porcelain` antes/depois).
- Os bancos de fixture criados pelo piloto foram removidos no `finally`; bancos legados não foram
  tocados.
- A raiz de runtime temporária do piloto foi removida e nenhum listener permaneceu nas portas
  usadas pelo piloto.
- O checkout principal da sessão em `/Users/dev/projects/software-factory` não foi alterado;
  as mudanças ficaram restritas à worktree `ticket/41-failure-classification`.
