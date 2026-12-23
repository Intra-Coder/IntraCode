# Piloto de filas persistidas e pausa de Implement — ticket #45 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `fix/spec-8-code-review` (base `integration/spec-8-independent-review` em `702f6ec`)
- Comando de contrato:
  `FACTORY_PILOT_PORT=48123 FACTORY_PILOT_LOCK_PORT=48124 bun run test:pilot`
  (Orchestrator, Runners, PostgreSQL, remoto Git e fixture GitHub locais; OpenCode substituído
  pelo fixture; sem rede externa nem credenciais reais)
- Resultado: `PASS` — todos os cenários anteriores das specs #1/#2/#3/#4/#5/#6/#7 e dos tickets
  #42/#43/#44 continuam verdes, incluindo filas persistidas, pausa de Implement no intake/claim e
  priorização de revisão/Rework/integração.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 551 testes
  passando (72 arquivos).

## Cobertura adicionada

- **Filas persistidas e regime**: `run_queues` e `queue_regimes` são recalculados de `runs` na
  mesma transação das mutações relevantes (criação, admissão, transição terminal e
  reconciliação), sem transação separada nem falha silenciosa; cada mudança de regime emite
  `queue.regime-changed` atomicamente. `GET /api/queues`, `GET /api/status`, CLI (`queues`,
  `status`) e dashboard expõem fila/limiar/regime/motivo.
- **Pausa de Implement na admissão**: quando a fila ativa de Automated review, Rework e
  Integration validation excede `reviewQueueThreshold` (ou `implementationPauseMode` é
  `paused`), novas Tasks `implement`/`ratchet` nascem `blocked` já em `POST /api/runs`,
  aceitação de Trigger e retry/resposta humana, com `result.reason:
  "implementation-paused"`, `result.queuePriority`, eventos `queue.implementation-blocked` e
  `run.blocked`, sem Oferta, Reserva de capacidade, runtime ou worktree. `claimNextRun` mantém a
  checagem como defesa e também registra a mesma classificação/evento; o bloqueio de política é
  classificado como não funcional (`cause: "policy"`, `functionalRegression: false`).
- **Revisão/Rework elegíveis durante a pausa**: Automated review, Rework e Integration
  validation continuam sendo admitidos enquanto Implement está pausado; Rework drena achados.
- **Piloto #45**: cria fila de revisão/integração acima do limiar (threshold 1), observa
  `queue.regime-changed`, projeção persistida no PostgreSQL, API/CLI/dashboard; nova Implement é
  bloqueada no intake com motivo e evento; Rework, Integration validation e Automated review
  continuam elegíveis; drenar a fila reabre o regime com novo evento; `implementationPauseMode`
  explícito `paused`/`active` pausa e retoma independentemente do limiar.

## Confirmações de resíduo

- O checkout principal do clone consumidor permaneceu intacto; worktrees descartáveis foram
  removidas fora do checkout principal.
- O banco temporário e a raiz de runtime do piloto foram removidos no `finally`; nenhum
  processo do piloto permaneceu ativo; o checkout principal da sessão em
  `/Users/dev/projects/software-factory` não foi alterado.
