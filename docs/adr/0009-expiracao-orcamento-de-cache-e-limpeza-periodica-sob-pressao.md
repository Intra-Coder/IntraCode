# Expiração por tipo, orçamento de cache e Limpeza periódica ou sob pressão

O fim do Run já liberava os recursos próprios depois das provas de propriedade,
consumidores e Entrega persistida, mas caches e outros recursos adiados podiam ficar
pendentes indefinidamente, sem TTL por tipo, orçamento de cache ou retomada periódica.
Este ADR registra a política de expiração, o orçamento de cache e os gatilhos de Limpeza
do ticket #17, sempre sujeitos às provas dos ADRs 0002, 0003, 0006, 0007 e 0008.

## Política (`CleanupPolicy` no core)

O domínio compartilhado expõe `CleanupPolicy`, `DEFAULT_CLEANUP_POLICY`,
`resourceExpiry`, `evaluateCleanupEligibility` e `evaluateCacheBudget` pelo entry point
público de `@software-factory/core`. A avaliação de descarte existente
(`evaluateCleanup(candidate, proof)`) permanece retrocompatível e aceita um terceiro
argumento opcional com `trigger`, `policy`, `now` e `cacheExcess`.

- **TTL por tipo (`ttlSeconds`)**: padrões worktree 24h, temp-dir 24h, cache 7 dias,
  database 24h, process 1h, browser 24h e local-service 24h. O TTL é configurável no
  Runner por `FACTORY_TTL_WORKTREE_SECONDS`, `FACTORY_TTL_TEMP_DIR_SECONDS`,
  `FACTORY_TTL_CACHE_SECONDS`, `FACTORY_TTL_DATABASE_SECONDS`,
  `FACTORY_TTL_PROCESS_SECONDS`, `FACTORY_TTL_BROWSER_SECONDS` e
  `FACTORY_TTL_LOCAL_SERVICE_SECONDS`. Valor ausente ou inválido usa o padrão.
- **Orçamento de cache por Runner/projeto**: `cacheBudgetBytes` (padrão 1 GiB,
  `FACTORY_CACHE_BUDGET_MB`) e overrides por projeto em `cacheBudgetBytesByProject`
  (`FACTORY_CACHE_BUDGETS_MB='{"projeto":512}'`). O orçamento do projeto substitui o do
  Runner para aquele projeto; sem override, vale o orçamento do Runner.
  `evaluateCacheBudget` agrupa caches próprios existentes por projeto, soma bytes
  aproximados e seleciona do mais antigo para o mais novo até voltar ao orçamento.
- **Pressão de disco**: `diskPressureFreeMb` (padrão 8 GiB,
  `FACTORY_CLEANUP_DISK_PRESSURE_MB`) além dos estágios de capacidade `pressure`,
  `critical` e `emergency`.
- **Intervalo periódico**: `FACTORY_CLEANUP_INTERVAL_MS` (padrão 60 s) controla a
  varredura periódica na reconciliação. A varredura sob pressão é limitada por
  `min(intervalo, 5 s)`.

Expirar ou exceder o orçamento **apenas torna o recurso elegível**. A decisão final
continua exigindo `owner: "factory"`, identidade de Run, zero consumidores ativos
(inclusive inspeção conclusiva), identidade de processo válida quando aplicável e
Entrega persistida (`artifactPersisted && !changesPresent`). Recurso expirado com
propriedade desconhecida, consumidor ativo, inspeção inconclusiva, alterações locais ou
sem artefato verificado continua adiado ou preservado; trabalho não persistido vai para
a área de recuperação e bloqueia o descarte. Recursos desconhecidos nunca são avaliados
para remoção.

## Gatilhos de Limpeza

- **Fim do Run (`trigger: "run-end"`)**: `finish` continua liberando os recursos do
  próprio Run imediatamente após a Entrega persistida, sem atraso de TTL, com as mesmas
  provas. Caches do Run que termina também são removidos fora de uso e após a Entrega,
  liberando orçamento.
- **Periódico (`trigger: "periodic"`)**: a reconciliação do Runner varre, a cada
  intervalo, manifestos válidos e sincronizados com limpeza pendente (sem `cleanup` ou
  com desfecho `deferred`). Manifestos não sincronizados continuam retomados por
  `finish`/`failRun`. Na varredura periódica, o recurso só é elegível se expirou pelo TTL
  do seu tipo ou, para `cache`, se está no excedente do orçamento. Cache dentro do
  orçamento e não expirado adia com motivo explícito e aparece como pendência.
- **Pressão de disco (`trigger: "disk-pressure"`)**: quando o snapshot indica estágio de
  pressão ou `freeDiskMb <= diskPressureFreeMb`, a mesma varredura roda com o mesmo
  critério de elegibilidade e as mesmas provas; pressa não contorna TTL, propriedade,
  consumidores ou persistência.

O registro de limpeza no manifesto (`cleanup`) recebe o campo opcional `trigger`
(`run-end`, `periodic` ou `disk-pressure`). O manifesto continua `version: 1` e manifestos
anteriores sem `trigger` seguem aceitos. O campo também aparece em `result.cleanup` do
Run e nos eventos `cleanup.*`, com deduplicação pela assinatura já existente.

## Cache excedente como pendência

O resumo de inventário no heartbeat ganha o campo opcional `cacheBudget` com
`totalBytes`, `budgetBytes`, `excessBytes`, `overBudget` e `excessCount`. Caches próprios
selecionados como excedentes recebem o motivo `cache exceeds budget` e continuam nas
listas e contagens de pendências até que consumidores fechem e a Entrega persistida
permita a remoção. O Orchestrator valida o campo defensivamente (Runners antigos sem ele
continuam aceitos), persiste em `runners.metrics` e `/api/runners`, `/api/status`, o
dashboard e `bun run sf -- status` mostram orçamento, uso e excedente de cache, além de
estágio de capacidade e pendências atualizados após cada limpeza.

O tracker de inventário do Runner é cacheado: reavalia o resumo quando a assinatura dos
manifestos muda ou na reconciliação, em vez de reler o catálogo PostgreSQL a cada poll.
A varredura periódica/sob pressão não relê o catálogo de bancos para descobrir bancos
novos; essa observação continua no fim/falha do Run. Bancos desconhecidos do cluster
(como os `exemplo_test_*` legados) seguem apenas listados e agregados no resumo por
tipo, nunca tocados.

## Crash, reinício e idempotência

Depois de crash ou reinício, a reconciliação:

1. retoma manifestos válidos não sincronizados (`allocated`/`running` viram `failed` com
   preservação; `delivered`/`cleanup-deferred` repetem `finish`);
2. executa a varredura periódica/sob pressão sobre manifestos válidos sincronizados com
   limpeza pendente;
3. preserva desfechos terminais (`removed`, `preserved`, `absent`), trata recurso já
   ausente como no-op, mantém a assinatura de evento para não duplicar eventos e não
   altera manifestos inválidos nem recursos desconhecidos.

Um crash no meio da limpeza pode deixar um recurso já removido sem desfecho terminal;
na retomada ele vira `absent` sem nova remoção. Desfechos já gravados não são reavaliados
nem duplicados.

## Testes e operação

`bun run check` permanece hermético: o core testa TTL por tipo, expiração sem prova,
orçamento/excedente e elegibilidade; o Runner testa varredura periódica e sob pressão,
cache excedente pendente, retomada de manifesto parcial e o gatilho periódico com relógio
injetado, sem timers que segurem o processo. `bun run test:pilot` usa PostgreSQL local e
cobre expiração, orçamento de cache com excedente visível em API/CLI/dashboard, limpeza
periódica, limpeza sob pressão, retomada idempotente após reinício e banco/recurso
desconhecido intacto.

## Fora desta fatia

Locks de recursos compartilhados com TTL, operação distribuída com múltiplos Runners,
leases e aprendizado histórico de orçamento continuam fora de 0.1.1.

## Atualização — correções da revisão da spec #1

- A varredura periódica e sob pressão reverifica a Entrega persistida (artefatos obrigatórios,
  caminhos canônicos, checksums e ausência de alterações locais) em vez de confiar apenas em
  `manifest.deliveryProof`; manifesto/artefato adulterado resulta em adiamento sem remoção.
- O tracker de inventário aceita cache opcional do catálogo PostgreSQL por janela de tempo; a
  reconciliação força `refresh()` (manifestos/arquivos/recovery) e o heartbeat usa
  `refreshIfChanged()`. A assinatura cobre arquivos aninhados, recovery e manifestos; a
  reconciliação em produção limita a releitura do catálogo para não spawnar `psql` a cada poll.
- Eventos de limpeza têm chave de idempotência persistida pelo Orchestrator, eliminando duplicação
  na janela de crash entre o POST e a gravação de `cleanupEventSignature`.
- `result.cleanup`, manifesto e eventos continuam com um único desfecho por recurso; o resumo de
  pendências agora inclui cópias de recuperação como próprias pendentes e resíduos de serviço
  local como pendências visíveis.
