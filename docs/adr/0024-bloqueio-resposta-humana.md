# Bloqueio é comentado no Issue e a resposta humana cria novo Trigger e Run

Um Run bloqueado termina; ele nunca é retomado. Quando o Run tem vínculo
Issue↔Run (`issue_repository` e `issue_number`), o Orchestrator publica no
Issue de origem um comentário com o motivo do bloqueio e o link de inspeção,
sem alterar o estado do Run para esperar resposta.

## Comentário de bloqueio

O comentário começa com o marcador
`<!-- software-factory:blocked run=<run-id> task=<task> -->`; o marcador é
ignorado na extração de comandos e no digest de identidade dos Triggers, como
os demais comentários `<!-- software-factory:`. O motivo vem de `runs.error`
(ou de `result.reason`) e o link de inspeção é
`FACTORY_ORCHESTRATOR_URL/api/runs/<run-id>` (padrão
`http://127.0.0.1:4310/api/runs/<run-id>`). Motivo, comentário e eventos são
sanitizados contra `FACTORY_GITHUB_TOKEN` e padrões de credencial antes de
serem gravados ou publicados.

A publicação acontece nas transições para `blocked` (status reportado pelo
Runner e recusa de admissão no claim) e é persistida em
`blocked_comment_publications` (`published`/`failed`, `comment_id`, `error`).
Repetir a transição ou já haver `published` não cria outro comentário. A falha
de publicação não falha a transição do Run: registra `blocked.comment_failed`
com motivo sanitizado; o sucesso registra `blocked.comment_published` com
`runId`, `repository`, `issueNumber` e `commentId`.

## Resposta humana

Duas entradas criam a resposta humana:

- `POST /api/runs/:id/respond` (e `bun run sf -- run respond`), que exige Run
  bloqueado e contexto persistido disponível; desde o ADR 0058 esta rota é um alias da operação
  estruturada `respond-to-blocked`, que exige motivo e conteúdo estruturado (`reason` e
  `content` JSON) e registra auditoria sanitizada em `operations`;
- um comentário humano no Issue depois do comentário de bloqueio mais
  recente, capturado pelo polling do GitHub. Comentários anteriores ao
  marcador ou comandos (`/...`) não são respostas.

Nos dois casos, a resposta gera um Trigger com `event_type = response` e
`trigger_value = human-response`, e um novo Run em `queued` com
`previous_run_id` apontando para o Run bloqueado e `lineage_kind =
human-response`. O prompt do novo Run anexa `Human response:` com a resposta
sanitizada; o Run bloqueado permanece intacto (status, resultado, artefatos,
eventos e contexto). O pacote de contexto do sucessor segue o formato de
linhagem do [ADR 0011](0011-contexto-por-run.md).

A identidade do Trigger de resposta é estável:
`repositorio#numero:response:digest` para Runs vinculados a Issue e
`run:<previousRunId>:response:digest` para Runs sem Issue. O digest é o
SHA-256 de `previousRunId` e da resposta normalizada (fim de linha e espaços
externos), então respostas repetidas — o mesmo comentário reprocessado, dois
comentários com o mesmo texto ou uma segunda chamada igual a `/respond` — são
deduplicadas, registram `trigger.deduplicated` e retornam o Run sucessor
existente sem duplicar Runs. `POST /respond` responde `201` ao criar e `200`
ao deduplicar; contexto indisponível continua respondendo `409`. Respostas
capturadas pelo polling com contexto indisponível ou Run não bloqueado geram
`trigger.ignored`, sem Trigger nem Run.

Os campos de Issue em `triggers` aceitam `NULL` para que respostas humanas a
Runs criados pela CLI também gerem Trigger auditável. Respostas e eventos não
guardam o corpo da resposta; artefatos com token/credencial conhecidos são
recusados na ingestão e o empacotamento de contexto continua validando
conteúdo proibido.
