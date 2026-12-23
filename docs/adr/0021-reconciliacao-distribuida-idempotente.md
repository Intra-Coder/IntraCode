# Reconciliação distribuída idempotente entre Orchestrator e Runners

Com múltiplos Runners, queda de host e reconexão intermitente, o estado
persistido no PostgreSQL precisa convergir sem `sucesso` ou `Limpeza` falsos.
Antes desta decisão, ofertas, leases e Reservas de capacidade já expiravam de
forma isolada, mas o Runner não relatava seus manifestos ao Orchestrator e não
havia ciclo de reconciliação auditável nem estado consultável por API/CLI.
Este ADR registra a reconciliação distribuída do ticket #38, sempre sujeita aos
ADRs 0002, 0003, 0012, 0016, 0017 e 0020.

## Autoridade e relato de fatos locais

O Orchestrator permanece a autoridade persistente: transições de status,
entrega e limpeza continuam decididas no PostgreSQL. O Runner apenas relata
fatos locais delimitados:

- reconcilia seus manifestos válidos ao iniciar ou reconectar, usando o mesmo
  `reconcileRunner`/`reconcileHostLoss`;
- envia `POST /api/runners/:id/reconcile` com `{ manifests: [...] }` antes de
  qualquer novo claim, quando o relato muda ou quando o heartbeat indica
  `reconciliationRequired`.

Cada relato contém somente metadados fixos: `runId`, `phase` (todas as fases
existentes: `allocated`, `running`, `delivered`, `cleanup-deferred`, `cleaned`,
`failed`), `synced`, `fencingToken`, `outcomeStatus`, `runtimeAvailable`,
`worktreePresent`, `deliveryPersisted`, `recoveryChecksum` e `updatedAt`.
Prompts, conteúdo de artefatos, caminhos, identidades de processo e campos
desconhecidos são descartados na validação (`normalizeManifestReports`) antes de
persistir ou emitir eventos.

O relato é gravado por Runner em `runners.manifest_reports` e
`runners.manifest_reported_at`. Um relato aceito limpa
`runners.reconciliation_required`, preenche `reconciled_at` e registra
`runner.reconciled` quando havia portão pendente. Assim o Runner que retorna
relata manifestos e reconcilia Runs órfãos antes de nova carga; sem o relato, a
seleção continua excluindo o Runner (heartbeat vencido ou portão pendente).

## Regras determinísticas do plano de reconciliação

`planManifestReconciliation` (domínio público em `@software-factory/core`)
decide cada Run ativo a partir do estado persistido:

- relatos de outro Runner, de token de fencing anterior ou de Run já terminal
  são ignorados, sem transições nem eventos;
- `allocated`/`running` sem Entrega persistida fecham como `failed` com motivo
  (`runtime-absent` quando o runtime local não existe), preservando o que
  houver sem inventar artefato ou Limpeza;
- `delivered`/`cleanup-deferred` sem os dois artefatos obrigatórios verificados
  no PostgreSQL fecham como `failed` ou `blocked` com
  `delivery-not-persisted`; o relato local `deliveryPersisted` nunca é prova;
- `cleaned` com alegação local de sucesso sem os dois artefatos verificados no
  Orchestrator fecha como `failed` (`unverified-success`), impedindo sucesso
  falso; quando o Orchestrator verifica os dois artefatos, pode concluir
  `succeeded` (`verified-delivery`) sem emitir `cleanup.completed` inventado;
- `failed`/`blocked` locais fecham com `local-failure`, mantendo o motivo.

Toda transição reconciliada grava `result.reason: "reconciliation"`,
`result.reconciled: true` e `result.reconciliation` com fase, token, fatos
locais e `persistedDelivery`, além de `run.<status>` e `run.reconciled` sem
segredos. Reservas de capacidade e de recursos compartilhados são liberadas com
`reason: "reconciled"`. A ausência de runtime local nunca é tratada como prova
de Limpeza: o Orchestrator não remove worktree nem emite `cleanup.completed`;
o Runner preserva o runtime para inspeção/recuperação.

## Ofertas, leases e Reservas

`planOfferReconciliation` cobre os estados de oferta/lease para Runs ativos na
época de fencing vigente: oferta ausente em Run `running` (ou com histórico de
oferta), expirada, liberada, não confirmada em Run `running` ou de outro Runner
bloqueiam o Run com `result.reconciliation` e evento `run.reconciled`
(`offer-missing`, `offer-expired`, `offer-released`, `offer-unconfirmed`,
`offer-holder-mismatch`). Run `assigned` legado sem histórico de oferta e com
Reserva de capacidade pendente continua tolerado para compatibilidade dos
fixtures manuais.

O ciclo do Orchestrator (`FactoryStore.reconcile`) executa sob os locks
transacionais já existentes, na ordem: expiração de ofertas, reconciliação de
recursos compartilhados, reconciliação de ofertas/leases, reconciliação de
Reservas de capacidade. Ele roda periodicamente conforme
`FACTORY_RECONCILE_MS` e sob demanda em operações relevantes: claim, status,
permit, artefato, detalhe/listagem de Runs, status geral, listagens de reservas
e API de reconciliação.

## Idempotência e eventos de ciclo

Transições usam guardas SQL por estado/token e chaves de idempotência
determinísticas; `runner.manifests-reported` e `reconciliation.completed` de
relatos usam assinatura SHA-256 do relato canônico. O ciclo do Orchestrator só
grava `reconciliation.completed` quando há transição efetiva naquele ciclo,
serializado pelos locks de autoridade, portanto ciclos repetidos sem mudança
não duplicam eventos nem transições. Os eventos de ciclo carregam apenas
`trigger`, contagens e ids de Runs (`blockedRuns`, `reconciledRuns`,
`offerBlockedRuns`), sem prompts, caminhos ou segredos.

## API e CLI

- `GET /api/reconciliation` executa a reconciliação sob demanda e devolve
  `lastCycle`, `runners` (presente/ausente, saúde, portão, manifestos
  reportados), `activeRuns` (holder e estado `active|awaiting-reconciliation|
  orphaned` com motivos), `orphanedRuns` e `pending` (contagens por estado de
  oferta, Reserva de capacidade, recurso compartilhado e fases de manifesto).
- `POST /api/runners/:id/reconcile` valida e aplica o relato de manifestos.
- `GET /api/status` inclui `reconciliation`; `GET /api/runs/:id` inclui
  `reconciliation` do Run (holder, Runner, relatos, estado e motivos);
  `GET /api/runners` expõe `manifestReports` e `manifestReportedAt`.
- `bun run sf -- reconciliation [--json]` mostra o estado da reconciliação;
  `status`, `runners` e `run show` exibem a reconciliação e os manifestos
  reportados.

## Limites

Reatribuição de Run órfão a outro Runner com preservação de trabalho pertence
ao ticket #39; invalidação de provas por avanço de base ao #40; classificação
de falha de ambiente ao #41 e retenção ao #46. Este ADR garante o relato, a
reconciliação idempotente, a ausência de sucesso/Limpeza falsos e a exposição
do estado.
