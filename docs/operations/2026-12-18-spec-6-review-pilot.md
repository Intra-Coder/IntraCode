# Piloto da revisão da spec #6 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch de correção: `fix/spec-6-code-review` (base `integration/spec-6-multi-runners` em `7e30b2e`)
- Comando de contrato: `bun run test:pilot` (Orchestrator, Runner e PostgreSQL locais; portas
  `15310` e `15311` nesta execução isolada; OpenCode substituído pelo fixture)
- Resultado: `PASS` — todos os cenários anteriores da spec #1, #2, #3, #4 e #6 continuam verdes,
  incluindo a confirmação explícita de Ofertas, TTL e renovação por progresso de Reservas de
  capacidade e de recursos compartilhados, estágios de capacidade, `emergency`/`recovery` e
  recalibração de estimativas.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e testes herméticos
  passando, sem exigir PostgreSQL.

## Cobertura adicionada pela revisão

- Recusa de eventos de execução sem identidade do Runner atribuído, em Run não confirmado e com
  Reserva de capacidade expirada, sem persistir evento nem avançar `progressSeq`.
- Heartbeats, API e CLI não contam Reservas `released`/`expired` históricas como pendentes.
- Detalhe do Run devolve o estado já reconciliado na primeira leitura após expiração.
- Runner real reporta `postgresql` saudável entre as dependências quando configurado.
- Runner stale em `emergency` não bloqueia a fila global; reset explícito do latch stale é
  registrado em evento.
- Heartbeat preserva os metadados da última verificação de recuperação em `stage_details`.
- Confirmação de Oferta com TTL de reserva compartilhada menor que o lease da Oferta é recusada
  com `409`, sem runtime, worktree ou processo, bloqueando o Run com motivo de reconciliação;
  reserva ausente entre claim e confirmação também é recusada.
- CLI e dashboard exibem os sinais ampliados e toleram resumo de pendências malformado.

## Confirmações de resíduo

- As worktrees descartáveis de cada Run foram criadas fora do checkout principal do clone
  consumidor e removidas ao final; o piloto confirmou `git worktree list --porcelain` sem os
  caminhos das worktrees e `git status --porcelain` vazio no checkout principal do fixture.
- O checkout principal do fixture permaneceu intacto (`HEAD` e status antes/depois coincidiram).
- O checkout principal da sessão em `/Users/dev/projects/software-factory` não foi alterado
  por esta implementação; todas as mudanças ocorreram na worktree de revisão.
- Os bancos de fixture criados pelo piloto foram removidos no `finally`; bancos legados reais
  `exemplo_test_*` não foram tocados.
- A raiz de runtime temporária do piloto foi removida ao final e nenhum listener permaneceu nas
  portas usadas pelo piloto.
