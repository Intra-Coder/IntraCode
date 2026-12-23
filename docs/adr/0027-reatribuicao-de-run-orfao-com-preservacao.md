# Reatribuição de Run órfão usa contexto persistido, nova época de fencing e preserva trabalho local

Quando um Runner perde o contato ou o lease fica sem autoridade, o Run ativo
precisava de um destino determinístico. Antes desta decisão, a reconciliação
bloqueava o Run ou o mantinha órfão até o Runner retornar, mesmo quando outro
Runner elegível poderia continuar o trabalho a partir do pacote de contexto
persistido. Este ADR registra a política e o contrato de reatribuição do ticket
#39, sempre sujeitos aos ADRs 0002, 0003, 0011, 0012, 0016, 0017, 0020 e 0021.

## Política

A reatribuição é opt-in por projeto em `policy.reassignment`, validada em
`@software-factory/core` (`validateReassignmentPolicy`):

```json
{ "reassignment": { "enabled": true, "maxReassignments": 2 } }
```

O padrão é desabilitado (`enabled: false`, sem limite). `maxReassignments` é
um inteiro positivo opcional; atingir o limite bloqueia o Run para recuperação.
A política não altera a seleção normal de Runners nem o formato do contexto.

## Decisão determinística

`evaluateOrphanReassignment` (domínio público em `@software-factory/core`)
decide a partir do estado persistido e de fatos reconciliados:

- Run `assigned`/`running` cujo detentor foi perdido por Runner ausente/removido
  ou por perda de autoridade de Oferta, Reserva de capacidade ou recurso
  compartilhado;
- política de reatribuição habilitada e limite não atingido;
- pacote de contexto persistido disponível e íntegro (`run-context` canônico,
  checksum SQL e SHA-256 conferidos, `context.packaged` consistente, sem
  `context.finalized`, identidade, base e fatos do Run coincidentes);
- ausência de prova reconciliada de trabalho não persistido no relato de
  manifesto do detentor atual (worktree presente, cópia de recuperação, desfecho
  local, fase além de `allocated`/`running` ou alegação local de entrega sem
  prova persistida no Orchestrator).

`manifestReportShowsUnpersistedWork` concentra essa leitura dos fatos locais.
Ausência de relato não é tratada como prova de trabalho nem de Limpeza; a
decisão usa apenas o que o Runner relatou e o Orchestrator reconciliou, nunca o
runtime local do Runner antigo. Entrega já persistida no Orchestrator não é
reassinalada e segue o caminho de reconciliação existente.

Quando há trabalho não persistido, contexto indisponível, limite atingido ou
nenhum outro Runner elegível, o Run bloqueia para recuperação preservando o
runtime relatado (o Orchestrator nunca remove worktree nem artefatos). O
resultado registra `reason: "reassignment-blocked"` e
`reassignment: { reason, runnerId, fencingToken, contextReason? }`; emitem
`run.blocked`, `run.reassignment_blocked` e `run.reconciled`. Um relato de
manifesto de detentor atual com trabalho não persistido em projeto com a
política habilitada também bloqueia por esse caminho em vez de encerrar como
falha genérica.

## Reatribuição, nova época e oferta ao novo detentor

A reatribuição escolhe o novo Runner pela mesma seleção determinística já usada
no claim (política de perfis/kinds, capacidade, estágio, heartbeat saudável e
portão de reconciliação), excluindo explicitamente o Runner antigo. O Run
recebe uma nova época monotônica (`fencing_token = anterior + 1`), volta ao
estado `assigned` com o novo detentor, tem `attempts` reiniciado para que o
novo detentor possa pedir permit sem herdar tentativas locais, mantém o pacote
de contexto/snapshot e ganha uma nova Oferta com Reserva de capacidade
`pending`; reservas compartilhadas são readquiridas para o novo Runner. A
Oferta antiga (`offered`/`confirmed`) e as reservas antigas são liberadas com
motivo `reassigned`.

A linhagem fica persistida em `runs.reassignments` (`jsonb` array) e exposta em
`GET /api/runs`, `GET /api/runs/:id` (em `run.reassignments` e no campo de
topo `reassignments`), com entradas `{ at, fromRunnerId, toRunnerId,
fromFencingToken, toFencingToken, reason, contextChecksum, trigger }`. O evento
`run.reassigned` carrega a mesma linhagem sem prompt, conteúdo ou segredos; o
evento de ciclo `reconciliation.completed` inclui `reassignedRuns` e
`reassignmentBlockedRuns`.

## Fencing do detentor antigo

Como a época é monotônica, qualquer escrita do detentor antigo (status,
artefato, evento, permit ou progresso) apresenta token menor que o vigente e é
rejeitada com `409` (`stale-token`) e evento `fencing.rejected` com o Runner
vigente e o token atual. O progresso também confere o token antes de declarar
um Run inativo, mantendo a rejeição auditável mesmo depois do encerramento. Um
Runner antigo que retornar com manifesto local não sobrescreve o Run: o
`finish` detecta a atribuição transferida, marca o manifesto local como
preservado para recuperação e não emite status, artefatos ou eventos ao
Orchestrator.

## API, CLI e auditoria

`bun run sf -- run show RUN_ID` exibe a seção `Reatribuições (N)` com origem,
destino, tokens, motivo, checksum do contexto e gatilho; o modo `--json` expõe
a linhagem. `project add` aceita `--reassign-orphan-runs` e
`--max-reassignments N`. Eventos auditáveis: `run.reassigned`,
`run.reassignment_blocked`, `run.reconciled`, `fencing.rejected` e
`reconciliation.completed`.

## Limites

Invalidação de provas por avanço de base pertence ao ticket #40; classificação
de falha de ambiente ao #41; retenção ao #46. A reatribuição não copia nem
remove o runtime local do Runner antigo, que permanece preservado para
inspeção/recuperação.
