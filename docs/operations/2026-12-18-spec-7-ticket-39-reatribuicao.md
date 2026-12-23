# Piloto do ticket #39 — reatribuição de Run órfão

## Resultado

- Data: 18/12/2026
- Branch: `ticket/39-orphan-run-reassignment` (base `integration/spec-7-distributed-recovery` em `3b02cc5`)
- Comando de contrato: `FACTORY_PILOT_PORT=18310 FACTORY_PILOT_LOCK_PORT=18311 bun run test:pilot`
  (Orchestrator, Runner e PostgreSQL locais; OpenCode substituído pelo fixture)
- Resultado: `PASS` — todos os cenários anteriores das specs #1, #2, #3, #4 e #6 e dos tickets
  #37 e #38 continuam verdes, incluindo o novo cenário de reatribuição.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 371 testes passando
  (43 arquivos), sem exigir PostgreSQL.

## Cobertura adicionada

- Dois Runners reais em raízes de runtime e portas de lock distintas: o detentor `reassign-a` é
  morto com `SIGKILL` durante um Run `running` com contexto persistido; após o heartbeat expirar,
  o Orchestrator reatribui o mesmo Run ao Runner elegível `reassign-b` (excluindo o antigo), com
  nova época de `fencingToken`, Oferta e Reserva de capacidade.
- O novo detentor confirma a Oferta e retoma pelo pacote de contexto persistido (snapshot
  verificado contra o Orchestrator), concluindo o Run sem sucesso nem Limpeza falsos.
- Escritas do detentor antigo em status, artefato, progresso, permit e evento recebem `409`
  (`stale-token`) com evento `fencing.rejected` contendo o Runner e token vigentes, sem secrets.
- API (`GET /api/runs/:id`), CLI (`run show` e `run show --json`) e eventos
  `run.reassigned`/`reconciliation.completed` mostram a linhagem da reatribuição.
- Trabalho não persistido relatado pelo detentor antigo (`worktreePresent`/`runtimeAvailable`)
  bloqueia o Run para recuperação (`reason: "reassignment-blocked"`,
  `reassignment.reason: "unpersisted-work"`, evento `run.reassignment_blocked`), sem reatribuir
  nem remover o arquivo local do runtime antigo.
- Run sem pacote de contexto persistido também bloqueia para recuperação com
  `reassignment.reason: "context-unavailable"` em vez de transferir.

## Confirmações de resíduo

- As worktrees descartáveis de cada Run foram criadas fora do checkout principal do clone
  consumidor; o runtime local do Runner antigo morto foi preservado para inspeção e o restante
  removido no `finally` do piloto.
- O checkout principal do fixture permaneceu intacto (`HEAD` e `git status --porcelain` antes e
  depois coincidiram).
- Nenhum listener permaneceu nas portas usadas pelo piloto; os bancos de fixture criados foram
  removidos no `finally`.
- A worktree de implementação fica fora do checkout principal de `/Users/dev/projects/software-factory`,
  que permaneceu inalterado.
