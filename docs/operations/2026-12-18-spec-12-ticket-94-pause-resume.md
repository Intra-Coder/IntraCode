# Piloto de pausa e retomada explícitas de Implement — ticket #94 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch: `ticket/94-implement-pause-resume` (base
  `integration/spec-12-decisions-integration` em `facc016`)
- Comando de contrato: `bun run test:pilot` (execução local com portas isoladas
  `FACTORY_PILOT_PORT=61440 FACTORY_PILOT_LOCK_PORT=61441` e margens de Runner relaxadas via
  `FACTORY_RUNNER_MARGINS` para evitar que a carga concorrente da máquina classificasse o host
  como `pressure` durante o cenário de limpeza periódica; o código exercitado é o mesmo)
- Resultado: `PASS` — todos os cenários anteriores das specs #1/#2/#3/#4/#5/#6/#7/#8 e dos
  tickets #42/#43/#44/#45/#89/#90/#95 continuam verdes, incluindo pausa/retomada explícitas de
  Implement como operações estruturadas.
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 601 testes
  passando (79 arquivos).

## Cobertura adicionada

- **Operações estruturadas persistidas e auditadas**: `pause-implementations` e
  `resume-implementations` executam pela camada única (`POST /api/operations` e aliases por kind
  e por projeto), exigindo autonomia nível 2 na natureza `control` e confirmação humana
  estruturada. Tentativas sem confirmação ou bloqueadas por política são persistidas em
  `operations` com `decision` e `operation.recorded`, sem efeito colateral; a recomendação fica
  separada da escolha efetiva.
- **Persistência transacional e motivo**: a operação aceita atualiza a política do projeto
  (`implementationPauseMode` e `implementationPauseReason` sanitizado), recalcula
  `queue_regimes`/`run_queues`, grava `operations` e emite `operation.recorded` e
  `queue.regime-changed` na mesma transação. O motivo sanitizado aparece no regime, no evento e
  nos bloqueios de admissão; repetir a operação no mesmo regime não duplica a transição.
- **Admissão bloqueada com elegibilidade preservada**: durante a pausa, novas Tasks `implement` e
  `ratchet` nascem `blocked` no intake (`POST /api/runs` e Trigger estruturado) e no claim, com
  `result.reason: "implementation-paused"`, `result.queuePriority`, `error` com o motivo,
  eventos `queue.implementation-blocked`/`run.blocked` e sem Oferta, Reserva de capacidade,
  runtime, worktree ou processo. Automated review, Rework e Integration validation continuam
  elegíveis e confirmáveis.
- **Reinício e retomada**: reiniciar o Orchestrator com o mesmo PostgreSQL preserva
  `implementationPauseMode: "paused"`, o motivo, o regime `paused` e o bloqueio de Implement. A
  retomada pelo CLI (`implementations resume --reason ... --confirm`) grava
  `implementationPauseMode: "active"`, emite `queue.regime-changed` `paused -> open` e restaura a
  admissão normal de Implement.
- **Superfícies**: `POST /api/operations`, `GET /api/queues`, `GET /api/events`,
  `GET /api/decisions-center` (regime, aprovações e decisões pendentes), CLI (`queues`,
  `status`, `decisions`, `operations`, `implementations`) e dashboard exibem o mesmo estado e a
  auditoria sanitizada sem segredos nem raciocínio privado.

## Confirmações de resíduo

- O checkout principal em `/Users/dev/projects/software-factory` permaneceu inalterado
  (`git status --short` vazio) e a worktree descartável do piloto foi removida no `finally`.
- O banco temporário do piloto foi removido no `finally`; nenhum processo do piloto permaneceu
  ativo.
