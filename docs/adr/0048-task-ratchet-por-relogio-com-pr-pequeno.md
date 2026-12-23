# Task Ratchet por relógio com item de dívida delimitado e PR pequeno

O ticket #57 exige que a Task Ratchet seja disparada por relógio ou política
somente dentro dos limites dedicados de orçamento e capacidade, escolha um item
de dívida delimitado com escopo e evidência registrados e produza um PR pequeno
pelo contrato de entrega normal. Orçamento ou capacidade dedicados esgotados
impedem novo Ratchet com motivo registrado, sem criar runtime nem processo.
Este ADR registra o contrato de domínio, a persistência, o disparo pelo
Orchestrator, a entrega e as superfícies, sujeito aos ADRs 0003, 0013, 0025,
0026, 0038, 0040, 0041, 0045 e 0047.

## Domínio compartilhado

`@software-factory/core` expõe um contrato versionado de Ratchet com:

- `validateRatchetConfigInput` para a configuração dedicada por projeto
  (`projectId`, `enabled?`, `intervalSeconds?`, `maxFiles?`,
  `maxChangedLines?`), com limites fechados e recusa de segredos;
- `validateRatchetDebtItemInput` para itens de dívida delimitados (`key`
  estável, `title`, `description`, `area`, `paths` repo-relativos opcionais,
  `evidence` obrigatória, `priority`, limites próprios opcionais de arquivos e
  linhas), também sem segredos;
- `evaluateRatchetSchedule` para decidir se o relógio está devido
  (`ratchet-due`, `ratchet-not-due`, `ratchet-disabled`,
  `ratchet-unconfigured`) e `selectRatchetDebtItem`, que escolhe
  deterministicamente um único item `open` por prioridade decrescente,
  criação mais antiga e `key`;
- `createRatchetSelectionDocument` (`ratchet-selection` v1), que grava em JSON
  canônico com checksum SHA-256 o item, o escopo efetivo (`area`, `paths`,
  `maxFiles`, `maxChangedLines`), a evidência, a origem (`clock` ou `policy`) e
  o horário do disparo;
- `buildRatchetPrompt`, que delimita a instrução do Harness ao item e ao escopo;
- `evaluateRatchetSmallPr` e `computeRatchetDiffStats`, que contam arquivos e
  linhas alteradas a partir do diferencial unificado e recusam
  `empty-diff`, `too-many-files`, `too-many-lines` e `outside-scope`;
- formatadores para CLI/API (`formatRatchetConfigLine`,
  `formatRatchetDebtItemLine`, `formatRatchetSelectionLine`).

Os limites padrão são 5 arquivos e 200 linhas alteradas, ajustáveis por
configuração e por item; o escopo efetivo de uma seleção é o mínimo entre a
configuração do projeto e o limite do item escolhido.

## Persistência

- `ratchet_configs`: configuração por projeto (`enabled`, `interval_seconds`,
  `max_files`, `max_changed_lines`, `last_triggered_at`, `last_decision`). A
  atualização parcial preserva os demais campos e grava
  `ratchet.configured` sem segredos.
- `ratchet_debt_items`: catálogo por projeto com unicidade em
  `(project_id, item_key)`, evidência e caminhos em `jsonb`, prioridade e
  status `open`/`selected`/`completed`/`deferred`; o cadastro grava
  `ratchet.debt-registered`.
- `ratchet_selections`: histórico auditável por tentativa de disparo, com
  `run_id` opcional, item, status `selected`/`blocked`/`skipped`, motivo,
  origem/horário, escopo, evidência, limites e decisão de admissão. Um disparo
  bloqueado por limite fica registrado sem `run_id`.

A seleção do item, a criação do Run `ratchet`, o artefato, o evento e a
atualização do item/configuração acontecem na mesma transação serializada pelo
lock de autoridade e por um advisory lock por projeto. O artefato
`ratchet-selection` é persistido com checksum SHA-256 e eventos
`run.created`, `run.classified`, `artifact.recorded` e `ratchet.selected` sem
prompt completo, segredos ou raciocínio privado.

## Disparo por relógio ou política e limites dedicados

O Orchestrator executa `runRatchetClockTick` no intervalo configurável
(`FACTORY_RATCHET_TICK_MS`, padrão 30 s), avaliando somente projetos com
configuração habilitada e relógio devido. O endpoint
`POST /api/maintenance/ratchet/tick` executa o mesmo caminho com `now` opcional
para inspeção/teste determinístico; `POST /api/maintenance/ratchet/trigger`
dispara pela política (ou relógio explícito). A avaliação de relógio e a
admissão dedicada são reavaliadas dentro da transação de `triggerRatchet`.

Antes de escolher item ou criar Run, o Orchestrator consulta a admissão
dedicada de manutenção do projeto (ADR 0047):

- orçamento ou capacidade não configurados/esgotados retornam `blocked` com
  `maintenance-budget-unconfigured`, `maintenance-budget-exhausted`,
  `maintenance-capacity-unconfigured` ou `maintenance-capacity-exhausted`;
- a tentativa bloqueada grava `ratchet_selections` com status `blocked`,
  motivo, fatos de orçamento/capacidade e evento `ratchet.blocked`, sem criar
  Run, Oferta, Reserva de capacidade, runtime, worktree ou processo;
- sem item `open` elegível, o disparo retorna `skipped` com
  `ratchet-no-debt-item`, registrado em `ratchet_selections` e evento
  `ratchet.skipped`, sem criar Run;
- relógio não devido retorna `skipped` com `ratchet-not-due` sem criar Run nem
  registrar nova tentativa.

O Run criado nasce `queued` e continua sujeito à admissão de `claimNextRun` e
`permit` do ADR 0047, que bloqueiam com os mesmos motivos se o saldo ou a
capacidade mudarem antes da execução. A operação principal continua com seus
próprios orçamento e concorrência.

## Entrega em PR pequeno e auditoria

A Ratchet é uma Task de escrita normal (`taskChangeNature("ratchet") ===
"write"`, autonomia mínima 1): passa pelo gate de autorização, worktree
isolada, `code-delivery` com checks determinísticos, publicador isolado e PR em
rascunho vinculado ao Run e ao commit exato (ADRs 0025 e 0026). O prompt do Run
recebe somente o item, escopo e evidência validados.

O limite do PR pequeno é verificado em três camadas:

1. no Runner, antes de montar/entregar o artefato de código e novamente antes
   de publicar (`evaluateRatchetSmallPr` sobre o diferencial);
2. no Orchestrator, em `POST /api/runs/:id/publication`, que recupera o
   `code-delivery` persistido e recusa o vínculo com `409` e motivo
   determinístico quando o diferencial excede arquivos/linhas ou sai dos
   caminhos do escopo;
3. na persistência do status `succeeded`, que rejeita o mesmo diferencial
   contra o escopo da seleção (ou da configuração do projeto).

Assim, um Ratchet que exceda o escopo não abre PR nem é marcado como sucesso.
O PR resultante é o PR normal do Run (`factory/run/<runId>`), com marcador,
commit/base, diferencial sanitizado, verificações e links de evidência; a
seleção, escopo e evidência ficam vinculados ao Run pelo artefato
`ratchet-selection`, pela tabela de seleções e pelos eventos auditáveis.

## API, CLI e dashboard

- API:
  - `POST /api/maintenance/ratchet/config` e
    `GET /api/maintenance/ratchet/config/:projectId`;
  - `POST/GET /api/maintenance/ratchet/debt-items`;
  - `POST /api/maintenance/ratchet/trigger` e
    `POST /api/maintenance/ratchet/tick`;
  - `GET /api/maintenance/ratchet` (configurações, itens e seleções com Run e
    publicação/PR);
  - `GET /api/maintenance` e `GET /api/maintenance/limits/:projectId` incluem
    `ratchet`; `GET /api/status` inclui `maintenance.ratchet`;
  - `GET /api/runs/:id` e `GET /api/runs/:id/ratchet` expõem a seleção;
    `GET /api/runs/:id/artifacts/ratchet-selection` recupera o documento
    checksumado.
- CLI:
  - `ratchet configure --project ID [--enable|--disable]
    [--interval-seconds N] [--max-files N] [--max-changed-lines N] [--json]`;
  - `ratchet debt add --project ID --key K --title T --description D --area A
    --evidence E1[,E2] [--paths P1[,P2]] [--priority N] [--max-files N]
    [--max-changed-lines N] [--json]`;
  - `ratchet debt-items [--project ID] [--status STATUS] [--json]`;
  - `ratchet trigger --project ID [--source policy|clock] [--now ISO]
    [--json]` e `ratchet tick [--project ID] [--now ISO] [--json]`;
  - `ratchet [--project ID] [--json]` mostra configurações, itens, seleções e
    PRs; `run show`, `maintenance`, `maintenance show` e `status` incluem a
    seleção, o PR e os limites.
- Dashboard: a seção `Manutenção` inclui `Ratchet` com configurações e limites
  de PR pequeno, itens de dívida e tabela de seleções com estado, motivo,
  escopo, evidência, Run e link do PR, com escape HTML; os cartões resumem
  seleções e PRs Ratchet.

## Verificação e limites

Testes de domínio (`packages/core/tests/ratchet.test.ts`) cobrem validação sem
segredos, agenda determinística, seleção de um item delimitado, estatísticas e
recusa de PR grande/fora do escopo, documento checksumado e formatação.
Testes do Orchestrator (`apps/orchestrator/src/ratchet.test.ts`) cobrem
configuração, itens, overview/status/manutenção, disparo por política/relógio,
bloqueio com motivo, validação de pequenez na publicação e detalhe do Run. O
dashboard tem teste próprio de renderização/escape. O piloto
(`bun run test:pilot`, `apps/runner/src/pilot-ratchet.ts`) exercita contra
PostgreSQL real, CLI, API e dashboard: relógio real criando a seleção dentro
dos limites dedicados, artefato de escopo/evidência, PR pequeno real em
rascunho via Runner e publicação normais, recusa de mudança grande sem PR,
bloqueio por orçamento dedicado esgotado e por capacidade dedicada esgotada
sem Run/Oferta/Reserva/runtime, e ausência de segredos nas superfícies.

A Revisão independente, o fluxo Automated review e a integração autorizada em
`dev` do PR do Ratchet foram entregues pelo ticket #58 no
[ADR 0066](0066-ratchet-revisao-independente-integracao-autorizada.md) e
reutilizam o Run, o contrato `code-delivery` e a publicação criados aqui.
