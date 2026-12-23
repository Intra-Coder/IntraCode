# Taxonomia fechada e versionada de causas de Fallback com evidências determinísticas

O PRD exige que o Fallback distinga cota esgotada, modelo indisponível, limite
temporário, falha de API, saturação de Runner, falha de Harness, contexto
insuficiente, resultado inadequado e autorização inválida, trocando apenas a
dimensão necessária e sem contornar política, qualidade, permissões, privacidade
ou orçamento (PRD §7, §10 e §15; INC-18). Sem um contrato fechado, cada camada
(Runner, Orchestrator, CLI) poderia inventar causas, dimensões ou evidências
diferentes, e texto do agente poderia orientar Fallback indevido. Este ADR
registra a taxonomia pública, a classificação por evidências determinísticas e
a auditoria da causa, sujeito aos ADRs 0002, 0003, 0028 e 0029.

## Taxonomia pública, fechada e versionada

O domínio compartilhado (`@software-factory/core`) expõe `FALLBACK_TAXONOMY`
com `FALLBACK_TAXONOMY_VERSION = 1` e as nove causas fechadas
(`FALLBACK_CAUSES`). Cada definição em `FALLBACK_TAXONOMY.causes` declara
`cause`, `description`, `dimensions`, `restrictions` e `fallbackAllowed`.
`validateFallbackTaxonomy` recusa versão inválida, causa desconhecida, causa
faltante/duplicada, dimensão desconhecida, restrição ausente e qualquer
`invalid-authorization` que permita Fallback ou dimensões. `getFallbackCauseDefinition`
retorna `null` para causa fora da lista.

Dimensões mutáveis permitidas: `model`, `provider`, `effort`, `runner` e
`harness`. Restrições não contornáveis declaradas em todas as causas:
`policy`, `quality`, `permissions`, `privacy` e `budget`. Nenhum Fallback pode
trocar uma restrição.

| Causa | Dimensões que o Fallback pode trocar | Fallback |
|---|---|---|
| `quota-exhausted` | `provider`, `model` | permitido |
| `model-unavailable` | `model` | permitido |
| `temporary-limit` | `provider`, `model` | permitido |
| `api-failure` | `provider` | permitido |
| `runner-saturation` | `runner` | permitido |
| `harness-failure` | `model`, `harness` | permitido |
| `insufficient-context` | `model`, `harness` | permitido |
| `inadequate-result` | `effort`, `model` | permitido |
| `invalid-authorization` | nenhuma | proibido; encerra sem Fallback |

Cota esgotada não inclui `runner` porque a cota é compartilhada entre Runners e
máquinas (INC-18); saturação de Runner troca apenas `runner`; resultado
inadequado troca esforço ou modelo dentro da cadeia autorizada. Autorização
inválida nunca inicia Fallback e encerra a tentativa.

## Classificação determinística por evidências

`classifyFallbackCause` recebe fatos estruturados do Harness e do ambiente:

- `harness`: `exitCode`, `timedOut`, `signal`, `finishReason` e `errorEvents`
  com `code`, `status`/`statusCode`, `state`/`name` de saída estruturada do
  Harness;
- `modelFailure`: evento `model.failed` com `reason`, `cause` da taxonomia,
  `code`, `status`, `state` ou resumo de evidência previamente auditado;
- `environment`: estágio de capacidade (`pressure`, `critical`, `emergency`,
  `recovery`), negação de capacidade, saturação, conflito de recurso
  compartilhado, perda de host ou heartbeat;
- `contextReason`, `verification` (verificações/artefatos não confirmados) e
  `authorizationRefused`.

A classificação lê apenas códigos, estados e status conhecidos de listas
fechadas (`FALLBACK_EVIDENCE_CODES`, `SAFE_EVIDENCE_STATES`). `error`,
`agentText`, `report`, `result`, mensagens livres e códigos desconhecidos são
aceitos por compatibilidade e ignorados como evidência; nenhum deles entra no
resumo. Um evento de texto do agente alegando cota, autorização ou limite não
produz essas causas.

O resultado (`FallbackClassification`) contém `taxonomyVersion`, `cause`,
`fallbackAllowed`, `allowedDimensions`, `restrictions`, `evidence` (fonte,
código, status/estado e timestamp quando houver), `evidenceSummary` sanitizado
e `classifiedAt`. A precedência determinística é: autorização inválida >
saturação de Runner > falha de API > modelo indisponível > cota esgotada >
limite temporário > contexto insuficiente > falha de Harness > resultado
inadequado. Sem nenhuma evidência reconhecida a classificação de Fallback é
nula; a classificação de falha do Run (#41) continua sempre fechada e associa a
causa de Fallback correspondente (`fallbackTaxonomy`) sem alterar
`category`/`cause`/`fallback` legados do ADR 0028.

Os códigos de status HTTP e tokens estruturados do Harness são extraídos pelo
Runner de `type: "error"` do JSONL e do stderr do Harness; o texto do agente
(`type: "text"`/reasoning) não é usado como evidência. O timeout do processo, o
código de saída e o sinal entram como evidência de Harness.

## Auditoria sem segredos no Runner e no Orchestrator

O Runner classifica a falha de cada tentativa com `classifyFallbackCause` e
publica `model.failed` com `model`, `reason` legado (para compatibilidade com o
contexto/classificação #41) e `fallbackAuditFields`: `fallbackCause`,
`taxonomyVersion`, `fallbackAllowed`, `allowedDimensions`, `restrictions`,
`evidenceSummary` e `fallbackEvidence`. Em `invalid-authorization` (ou
`fallbackAllowed: false`) o Runner encerra o laço sem pedir novo permit.

O Orchestrator é a autoridade de auditoria: ao aceitar `model.failed`, normaliza
o evento para manter apenas `model` no formato estrito, `reason` restrito ao
enum legado e os campos de auditoria reclassificados por
`classifyFallbackCause` a partir de evidências fechadas (`fallbackEvidence`,
`code`, `status`, `state`, fatos de ambiente fechados e tokens legados
conhecidos), descartando causa afirmada sem evidência correspondente,
texto/raciocínio privado e segredos enviados pelo cliente. Na transição terminal de falha, o Orchestrator
calcula a classificação determinística completa, persiste `runs.result.failure`
(incluindo `fallbackTaxonomy`) e emite `run.failure-classified` com os campos de
Fallback no topo do evento (`fallbackCause`, `taxonomyVersion`,
`fallbackAllowed`, `allowedDimensions`, `restrictions`, `evidenceSummary`,
`fallbackEvidence`) além de `classification`. Eventos e resultados não contêm
prompt, texto do agente, stderr bruto, segredos nem raciocínio privado.

`fallbackAuditFields` é o contrato único usado pelo Runner, pelo Orchestrator e
pelo evento de auditoria, garantindo os mesmos nomes em todos os seams.

## API, CLI e dashboard

- `GET /api/fallback-taxonomy` devolve a taxonomia pública fechada e versionada;
- `GET /api/runs/:id` expõe `failure.fallbackTaxonomy` e o resumo `fallback`;
  `GET /api/runs` e `GET /api/status` expõem `failure.fallbackTaxonomy` por Run;
- `GET /api/events?type=run.failure-classified` e
  `GET /api/events?type=model.failed` consultam as causas auditadas;
- `bun run sf -- fallback taxonomy [--json]` (alias `taxonomy`) exibe a
  taxonomia; `run show RUN_ID [--json]` mostra a causa de Fallback auditada,
  versão, dimensões, restrições e resumo de evidência; `runs` e `status`
  mostram `[categoria/causa→fallbackCause]`;
- o dashboard mostra a causa de Fallback na coluna `Falha` da tabela de Runs.

## Verificação

`bun run check` cobre a taxonomia fechada/versionada (nove causas, dimensões
permitidas e restrições não contornáveis em todas), a classificação
hermética de todas as causas por evidências estruturadas, precedência,
autorização sem Fallback, rejeição de texto do agente/códigos desconhecidos,
`fallbackTaxonomy` na classificação de falha #41 (incluindo compatibilidade com
resultados legados), enriquecimento auditado de `model.failed`, endpoint da
taxonomia, resumo/API e renderização no dashboard. `bun run test:pilot` cobre a
taxonomia via API/CLI, falha real de Runner por timeout auditada com causa
`harness-failure`, falha real de autorização (`403`) classificada como
`invalid-authorization` sem Fallback e sem segundo `model.attempt`, eventos
`model.failed`/`run.failure-classified` com causa/versão/evidência, além das
causas de ambiente, cota, harness, autorização e resultado inadequado já
exercitadas no piloto.

## Limites

A execução de Fallback trocando apenas dimensões permitidas, a reserva de
orçamento/cotas compartilhadas e o bloqueio sem alternativa pertencem aos
tickets #78, #79 e #81; esta fatia entrega o contrato fechado de causas e a
auditoria determinística que esses fluxos consomem.
