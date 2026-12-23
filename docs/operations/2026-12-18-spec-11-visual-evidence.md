# Evidências visuais, revisão visual e gate de aceite — spec #11 — 18/12/2026

## Resultado

- Data: 18/12/2026
- Branch de correções: `fix/spec-11-code-review` (base `integration/spec-11-visual-evidence` em `3e400d1`)
- Verificação hermética: `bun run check` — typecheck, fronteiras de pacotes e 660 testes
  passando (90 arquivos; 5388 asserções).
- Comandos de contrato do piloto (portas livres verificadas):
  - `FACTORY_PILOT_PORT=61740 FACTORY_PILOT_LOCK_PORT=61741 bun run test:pilot`
  - `FACTORY_PILOT_PORT=61742 FACTORY_PILOT_LOCK_PORT=61743 bun run test:pilot`
  - `FACTORY_PILOT_PORT=61744 FACTORY_PILOT_LOCK_PORT=61745 bun run test:pilot`
  - `FACTORY_PILOT_PORT=61746 FACTORY_PILOT_LOCK_PORT=61747 bun run test:pilot`
  (Orchestrator, Runners, PostgreSQL, remoto Git e fixture GitHub locais; OpenCode substituído
  pelo fixture; sem rede externa nem credenciais reais).
- Resultado do piloto nesta branch: as duas primeiras tentativas falharam em
  `visual review approval` (`pilot-visual-review.ts:594`) porque o Run `automated-review`
  enfileirado do projeto `fixture-visual-capture` (`allowedRunnerProfiles: ["capture-profile"]`,
  sem Runner elegível para `automated-review`) ficava na cabeça global da fila em
  `claimNextRun`. A isolação do piloto foi corrigida em `apps/runner/src/pilot-visual.ts`:
  após as asserções do projeto de captura, os `run_reviews` são finalizados (`approved`), os
  `visual_reviews` enfileirados são removidos e os Runs de review ativos são cancelados; uma
  leitura posterior de `GET /api/runs/:id` não recria o Run (verificado em harness focado com
  PostgreSQL/Orchestrator reais: `1|0|approved` após `ensureReviewScheduled`).
- As tentativas seguintes falharam antes da revisão visual em esperas TTL pré-existentes sob
  carga, sem relação com estas correções: `pilot.integration.ts:5356` e `pilot.integration.ts:5216`,
  ambas com `[runner] POST /api/runs/.../status failed (409): shared resource reservation
  expired; run reconciled`. O piloto de integração final da spec está registrado na seção de
  fechamento abaixo.

## Cobertura da spec #11

- **#84 Evidência visual original**: contrato `visual-evidence` com formato, dimensões reais,
  checksum SHA-256, vínculo base/commit, validação determinística no Orchestrator, persistência
  separada de metadados e bytes (`visual_evidence`/`visual_evidence_bytes`), recuperação byte a
  byte sem o Runner, eventos sanitizados, API/CLI/dashboard e ADR 0070.
- **#85 Miniatura derivada**: geração sob demanda em endpoint próprio, marcada `derived`/não
  original, vínculo `derivedFrom`, dimensões/checksum próprios e recusa como captura original
  (ADR 0071).
- **#86 Referência aprovada**: contrato `approved-reference` versionado e imutável por projeto,
  cenário e dispositivo/viewport, bytes originais recuperáveis, API/CLI e eventos sanitizados
  (ADR 0072).
- **#87 Contrato de captura**: `visual-capture-contract` aceito em `POST /api/runs`, área
  autorizada no Runner, contrato/prompt/variáveis para o Harness, coleta fechada com recusa de
  captura ausente/parcial/reduzida/derivada/metadados ausentes/vínculo divergente e entrega em
  lote atômico ao Orchestrator (ADR 0073, ADR 0077).
- **#88 Revisão visual independente**: Run novo somente leitura, contexto materializado das
  capturas e referências originais, fail-closed em falha de leitura, verificação determinística
  de bytes/formato/dimensões/checksum/vínculo/independência, achados estruturados e exposição
  em API/CLI/dashboard (ADR 0074).
- **#92 Gate de aceite e obsolescência**: revisão visual `current` aprovada obrigatória para
  Runs com contrato de captura, validação completa de bytes de referências e capturas,
  invalidação por base/commit/referência com motivo/detalhes/evento e recusa `acceptance.refused`
  (ADR 0075).
- **#96 Rework visual**: achados visuais viram achados delimitados de Rework, herdam o contrato
  de captura, produzem novo commit/capturas e nova revisão visual independente, marcando
  revisões anteriores como `stale` (`evaluated-commit-mismatch`) com linhagem auditável
  (ADR 0076).

## Confirmações de resíduo

- O checkout principal em `/Users/dev/projects/software-factory` não foi alterado
  (`git status` no checkout principal permaneceu limpo na branch existente).
- Worktrees descartáveis do piloto são criadas fora do checkout principal e removidas ao final
  do cenário; o `finally` do piloto encerrou os processos auxiliares, removeu o diretório
  temporário do piloto e os bancos temporários nas duas tentativas.
- O piloto de integração final da spec está registrado na seção de fechamento abaixo.

## Fechamento — piloto final (verificação sequencial)

- **Commit/tip verificado**: `48ecec8` em `integration/spec-11-visual-evidence`
  (inclui todas as entregas da spec #11, correções de code review e estabilização final de
  TTL/buffer).
- **Comando**: `FACTORY_PILOT_PORT=61810 FACTORY_PILOT_LOCK_PORT=61811 bun run test:pilot`
  (portas isoladas; host sem outros pilotos concorrentes).
- **Resultado**: **PASS** — exit 0, resumo completo de PASS, duração ~270s, incluindo todos os
  cenários de evidência visual, revisão visual, rework e aceite.
- **Limpeza e resíduo**: nenhum processo remanescente de Runner ou Orchestrator e nenhuma porta
  em escuta; worktree/root temporário do piloto removido; worktree de integração limpo; checkout
  principal intacto em `spec/3-run-context` no commit `1a1ce1c`.

As tentativas anteriores registradas acima permanecem como histórico de falhas; o fechamento
acima é o PASS final da spec #11.
