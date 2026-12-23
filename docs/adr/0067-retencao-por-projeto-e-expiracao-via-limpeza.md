# Retenção por projeto e expiração via Limpeza idempotente

Artefatos persistidos, cópias de recuperação, resultados de Runs antigos e áreas de recuperação
podiam se acumular indefinidamente, sem prazo por projeto, sem preservar entregas em revisão ou
em integração e sem uma Limpeza auditável que registrasse motivo e espaço liberado. O ticket #46
fecha essa lacuna sem contornar as provas dos ADRs 0002, 0003, 0005, 0007, 0009, 0012, 0021 e
0029. A decisão complementa o modelo de aceite do [ADR 0052](0052-modelo-aceite-cinco-estados-e-publicacao-veredito.md)
e convive com a priorização de filas e pausa de Implement do
[ADR 0053](0053-priorizacao-de-filas-e-pausa-de-implement.md).

## Política de retenção por projeto

`@software-factory/core` expõe `RETENTION_ITEM_KINDS`, `DEFAULT_RETENTION_POLICY`,
`validateRetentionPolicy`, `resolveRetentionPolicy`, `retentionItemExpiry`,
`evaluateRetentionItem` e `planRetention`. A política vive em `project.policy.retention`:

```json
{
  "retention": {
    "ttlSeconds": {
      "artifact": 2592000,
      "recovery-copy": 1209600,
      "run-result": 2592000,
      "recovery-area": 604800
    }
  }
}
```

Os quatro prazos são configuráveis por projeto (parcialmente, com merge nos padrões) e
validados no cadastro (`POST /api/projects`): valor negativo, não numérico, chave desconhecida
ou estrutura inválida retornam `400` sem gravar o projeto. A CLI aceita
`--artifact-ttl-seconds`, `--recovery-copy-ttl-seconds`, `--run-result-ttl-seconds` e
`--recovery-area-ttl-seconds`.

## Proteção e candidatos de Limpeza

Cada item é classificado pela idade contra o prazo do seu tipo (`artifact`, `recovery-copy`,
`run-result`, `recovery-area`) e pelo ciclo de vida da entrega:

- **Run ativo (`active`)**: protegido;
- **em revisão (`in-review`)**: Run com Revisão automatizada agendada/em execução ou Rework
  agendado/em execução, incluindo origem e Run de revisão/Rework;
- **em integração (`in-integration`)**: projeto com Run `integration-validation` ativo ou entrega
  com `integration.granted` ainda sem aceite;
- **aceita (`accepted`)**: protegida até o prazo configurado após o estado terminal aplicável;
- **terminal (`terminal`)**: retida até o prazo e depois elegível a candidato;
- **desconhecida (`unknown`)**: protegida.

A expiração **apenas gera candidatos**. A remoção continua passando pelas mesmas provas de
Limpeza: propriedade `factory`, identidade de Run, zero consumidores ativos, persistência
(entrega verificada, sem alterações não persistidas), nunca recurso compartilhado ou de
propriedade desconhecida. `evaluateCleanup` e `evaluateRetentionItem` compartilham os guardas de
`cleanupGuardReasons`. Itens expirados sem prova de persistência, com consumidor ativo ou com
identidade/checksum divergente ficam `deferred`; protegidos e desconhecidos não são removidos.

## Limpeza, persistência e idempotência

O Orchestrator é a autoridade:

- `retention_cleanups` registra cada remoção por `(item_kind, item_id)` com `project_id`,
  `run_id`, `runner_id`, `reason`, `freed_bytes`, `details` e `cleaned_at` (índice único por
  tipo/item);
- `retention_local_items` guarda o último relato de itens locais por Runner para observabilidade,
  substituído a cada relato;
- artefatos elegíveis têm `content` limpo (o registro, checksum e metadados permanecem), e
  resultados de Runs antigos elegíveis têm `runs.result` limpo; ambos calculam `freed_bytes`;
- `POST /api/retention/cleanup` executa um ciclo sob demanda e o timer periódico do Orchestrator
  repete o ciclo; `retention.cleaned` e `retention.expired` usam chaves de idempotência
  determinísticas por tipo/item. Repetir o ciclo sem novos itens retorna `cleaned: []`,
  `freedBytes: 0` e `expired: 0`, sem duplicar remoções, registros ou eventos.

No Runner, `sweepRecoveryRetention` varre `<runtimeRoot>/recovery/<runId>` a cada
`FACTORY_RETENTION_INTERVAL_MS` (padrão: intervalo de limpeza). Cópias válidas têm marcador
`.factory-recovery.json`, caminho canônico dentro da área de recuperação, checksum/arquivos
verificados, consumidores `lsof` e contexto de ciclo de vida/persistência consultado no
Orchestrator (`GET /api/retention`). Cópias elegíveis são removidas e relatadas em
`POST /api/retention/report` com motivo e `freedBytes`; áreas de recuperação vazias e expiradas
são removidas depois das cópias. Cópias protegidas, sem entrega persistida, com consumidor
ativo, checksum divergente, symlink ou entradas desconhecidas são preservadas e relatadas como
`protected`/`deferred`/`preserved`; o Runner nunca remove recurso de projeto/Run desconhecido.

## API, CLI e eventos

- `GET /api/retention[?projectId=]` devolve `projects` com `policy.ttlSeconds`, `items`
  (`retained`, `protected`, `expirable`, `deferred`, `preserved`, `cleaned`) com prazo, idade,
  expiração, motivos, bytes e `source`/`runnerId`, `runs` com ciclo de vida e persistência,
  `cleanups` e `summary` por tipo;
- `POST /api/retention/cleanup` executa a Limpeza de artefatos/resultados do Orchestrator e
  emite `retention.expired`/`retention.cleaned`;
- `POST /api/retention/report` valida e grava itens/limpezas locais do Runner, deduplicando
  por item e sem caminhos absolutos/segredos;
- `bun run sf -- retention [--project ID] [--json]` mostra prazos, itens retidos/protegidos/
  expiráveis/adiados e limpezas; `retention cleanup [--project ID] [--json]` executa o ciclo.

## Verificação

`bun run check` cobre política, prazos, proteção aceita/em revisão/em integração, candidatos com
propriedade/consumidores/persistência, recurso compartilhado/desconhecido, API/CLI e relatos
locais idempotentes. `bun run test:pilot` cria projeto com prazos configuráveis, evidencia
artefatos e resultados expiráveis e protegidos, executa ciclos repetidos sem duplicação, limpa
cópia/área de recuperação elegíveis no Runner preservando cópia protegida, sem entrega persistida
e entrada desconhecida, e confere API/CLI/eventos.
