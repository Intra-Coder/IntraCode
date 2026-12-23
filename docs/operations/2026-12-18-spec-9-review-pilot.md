# Piloto da revisão da spec #9 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch de correção: `fix/spec-9-code-review` (base `integration/spec-9-classification` em
  `f2407f3`)
- Comando de contrato: `bun run test:pilot` (Orchestrator, Runner e PostgreSQL locais em portas
  isoladas livres `35640`/`35641` na verificação final, via
  `FACTORY_PILOT_PORT`/`FACTORY_PILOT_LOCK_PORT`; OpenCode substituído pelo fixture)
- Resultado: `PASS` — todos os cenários anteriores das specs #1–#8 e da spec #9 continuam
  verdes, incluindo classificação multidimensional, definições versionadas, adapters,
  Modo de observação, avaliação histórica, comparação de modelos/versões e ativação explícita.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 609 testes
  herméticos passando, sem exigir PostgreSQL.

## Cobertura adicionada pela revisão

- Recomendação ativa aplicada de forma consistente na criação de Runs por API, Trigger GitHub,
  Retry e Resposta humana, com histórico `decision_observations` e auditoria
  `decision-activation.*` para todos os caminhos.
- Classificação e tier determinísticos recomputados em Retry/Resposta humana gravados de forma
  coerente no Run e nos eventos `run.classified`/`run.created`.
- `knownSecrets` do ambiente/configuração propagados a cadastro de definição, validação de
  saída, parsing de ativação/observação e runtime de observação, incluindo segredos fora dos
  padrões embutidos.
- Concordância em Modo de observação medida contra o resultado real (`outcome.status` e
  `outcome.effectiveModelTier`/`outcome.effectiveEffort`, base `outcome-tier`), mantendo
  `effective-choice` apenas como fallback documentado.
- Custo por chamada configurado (`cost`/`costPerCallUsd`, `FACTORY_DECISION_MODEL_COST_PER_CALL_USD`)
  reportado pelos adapters HTTP reais e persistido em observação e ativação.
- Adapters HTTP reais rejeitam respostas sem identidade de definição/modelo em vez de sintetizar
  campos; preço/custo configurado é exposto no contrato do adapter.
- Precedência determinística na ativação: recomendação não pode rebaixar a classificação
  determinística (risco alto/irreversível) e continua limitada a `allowedModels`.
- Timeout do Orchestrator para avaliação em segundo plano no Modo de observação
  (`FACTORY_DECISION_MODEL_OBSERVATION_TIMEOUT_MS`) com fallback determinístico registrado.
- Evento de limpeza mais recente selecionado quando `result.cleanup` está ausente.
- Casos históricos usam o `projectSnapshot` imutável do Run e ordenação canônica por code point;
  validação de conjunto preserva todos os motivos de rejeição; versões explícitas não pulam a
  primeira versão; labels duplicados em alternativas são rejeitados.
- Comparação de versões de modelo em provedores HTTP propaga `id`/`version` onde o contrato
  suporta (fixture/Jev) e recusa com `unsupported-model-version` onde só o id é endereçável
  (OpenAI Decisions/Gemini Decisions).
- Classificador não confunde substrings de `ui` em `build`/`guide` com ferramenta de navegador.

## Confirmações de resíduo

- As worktrees descartáveis de cada Run foram criadas fora do checkout principal do clone
  consumidor e removidas ao final; o piloto confirmou o checkout principal do fixture intacto.
- Os bancos de fixture criados pelo piloto foram removidos no `finally`; bancos legados não
  foram tocados.
- A raiz de runtime temporária do piloto foi removida e nenhum listener permaneceu nas portas
  usadas pelo piloto.
- O checkout principal da sessão em `/Users/dev/projects/software-factory` não foi alterado;
  as mudanças ficaram restritas à worktree `review-fixes`.
