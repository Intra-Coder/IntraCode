# Reserva de recurso compartilhado é exclusiva na admissão, não concede propriedade

Dois Runs não podem ser admitidos ao mesmo tempo sobre o mesmo recurso exclusivo, como uma
migração de banco ou uma porta local (INC-13). O Orchestrator é a autoridade persistente das
reservas, incluindo TTL, renovação por progresso, watchdog no Runner e reconciliação.

## Chaves opacas e escopo

Os requisitos do Run aceitam `sharedResources` opcional: lista de chaves opacas, normalizadas
(minúsculas, sem espaços nas pontas, ordem preservada), deduplicadas e validadas. Chaves vazias,
com espaço ou controle, longas demais, com sintaxe de escopo inválida ou com aparência de segredo
são recusadas com 400 sem ecoar o valor. Como são visíveis na auditoria, as chaves não podem conter
segredos, credenciais ou URLs com tokens. Lista ausente ou vazia mantém o comportamento anterior.

Chaves ligadas a host ou porta incluem a identidade do host (`host:<host>/<recurso>`, por exemplo
`host:dev-host/port:5432`); chaves de projeto incluem o projeto (`project:<projectId>/<recurso>`);
as demais são globais ou opacas (`global:<recurso>`). Chaves com aparência de porta fora de
`host:<host>/...` (como `port:5432` ou `project:x/port:5432`) são recusadas na normalização. Os
helpers de domínio (`hostResourceKey`, `projectResourceKey`, `globalResourceKey`) constroem e
normalizam essas chaves. A IntraCode não interpreta o conteúdo do recurso.

`validateResourceKeysForRun` valida identidades: `POST /api/runs` responde 400 quando uma chave
`project:` não pertence ao `projectId` do Run. No claim, chaves `host:` são validadas contra o host
registrado do Runner atribuído; divergência bloqueia o Run com motivo claro antes de qualquer
aquisição, runtime, worktree ou processo. Se o Runner não tem host registrado/disponível, a
admissão de Run com chave `host:` falha de forma segura (`blocked`, `shared-resource-scope`), sem
tentar adivinhar o host. Dois hosts podem reservar a mesma porta separadamente; o mesmo host e a
mesma porta conflitam.

## Persistência e exclusividade

A tabela `shared_resource_reservations` registra chave, escopo, Run proprietário, Runner, estado
(`active`, `released`, `expired`), `acquired_at`, `expires_at`, `version` (versão de renovação),
`ttl_ms` (TTL resolvido na aquisição) e `released_at`. Um índice único parcial em `resource_key`
para `state = 'active'` garante no máximo uma reserva ativa por chave, mesmo com claims
concorrentes de Runners diferentes. A tabela `runs` registra `progress_seq`, o último número de
sequência de progresso aceito.

A aquisição ocorre em `POST /api/runs/claim` (implementada no store) depois da autorização e antes
de o Runner receber o Run, na mesma transação do claim. Todas as chaves de um Run são adquiridas
com o TTL resolvido por chave; se qualquer chave estiver ocupada por reserva ativa e não expirada
de outro Run, nada é adquirido, o Run candidato termina `blocked` com erro e resultado contendo a
chave e o Run conflitante, e nenhum runtime, worktree ou processo é criado. Reivindicar um Run
pendente ainda `assigned`/`running` só o devolve se todas as reservas declaradas continuarem
ativas e não expiradas; reserva expirada ou ausente é reconciliada e bloqueada devolvendo `null`,
sem readquirir nem ressuscitar a reserva. Se uma chave solicitada já pertence ao próprio Run em
estado expirado/liberado/parcial, o claim reconcilia e bloqueia o proprietário com motivo de
perda de reserva, sem reportar conflito consigo mesmo nem readquirir a chave.

Todas as transações que alteram autoridade de reserva (claim/aquisição, renovação, reconciliação,
status de Run, reserva de tentativa e artefatos) adquirem primeiro a mesma trava consultiva
`shared-resource:reconcile`, seguida das linhas de Run e reserva em ordem estável. Isso elimina
deadlocks entre reconciliação e atualização de status. Se a aquisição expira uma reserva vencida
de outro Run, ela reconcilia e bloqueia o proprietário antigo na mesma transação, liberando suas
demais chaves ativas e registrando eventos, antes de conceder a chave ao novo Run; a tomada não
depende do próximo ciclo periódico.

## Política de TTL e escopo

O TTL vem da política do projeto e pode ser ajustado por escopo (`host`, `project`, `global`):

- `policy.sharedResourceTtlMs`: inteiro seguro em milissegundos, entre `MIN_RESOURCE_TTL_MS`
  (1 000) e `MAX_RESOURCE_TTL_MS` (86 400 000); ausente usa `DEFAULT_RESOURCE_TTL_MS` (600 000);
- `policy.sharedResourceTtlByScopeMs`: objeto opcional `{ host?: number, project?: number, global?:
  number }` com os mesmos limites; o override do escopo vence o padrão do projeto e ausência ou
  valor inválido cai para o padrão do projeto e, por fim, para o default.

O TTL precisa cobrir a etapa silenciosa mais longa do Harness: `opencode run --format json` emite
`step_start` no início da etapa e só emite o texto quando a parte termina (o raciocínio não é
emitido sem `--thinking`), então uma etapa longa do modelo não gera progresso. O default de 10 min
acompanha o `FACTORY_OPENCODE_TIMEOUT_MS` padrão, para que o TTL não interrompa uma etapa que o
timeout do Harness ainda permitiria. TTL menor acelera a tomada após queda do Runner ao custo de
abortar etapas mais longas que ele.

`validateResourceTtlPolicy` recusa chaves de escopo desconhecidas e valores inválidos;
`POST /api/projects` responde 400 nesses casos. `eligibleModels` valida as mesmas chaves (política
inválida não autoriza modelos) e ainda rejeita chaves desconhecidas. `resolveResourceTtlMs(policy,
scope)` resolve o valor com fallback seguro. A CLI expõe `--resource-ttl-ms` e
`--host-resource-ttl-ms`, `--project-resource-ttl-ms` e `--global-resource-ttl-ms` em
`project add`.

## Renovação condicionada a progresso

A reserva só é renovada com confirmação de progresso do Run, nunca pela mera existência do
processo, por `activeRuns` ou por heartbeat sem progresso. O contrato canônico é
`POST /api/runs/:id/progress` com `{ runnerId, progress: { kind, seq, phase? } }`, onde `kind` é
`harness-output`, `harness-step` ou `run-event` e `seq` é um inteiro positivo monotônico por Run.
O campo `runs.progress_seq` é exposto como `progressSeq` no Run e na resposta do permit; o Runner
continua a sequência a partir desse valor. O endpoint recusa com 409 e não renova quando `seq` é
igual ou inferior ao último aceito (replay/duplicado) ou quando a reserva perdeu autoridade.

Fontes confirmadas de progresso:

- o Runner emite `harness-output` para saída textual, `harness-step` para linhas JSONL de
  ferramenta/etapa do Harness e `run-event` para transições de execução (running, tentativa de
  modelo, falha de modelo);
- `POST /api/runs/:id/events` aceita eventos de execução relevantes (`model.failed`,
  `model.attempt`, `phase.changed`) e confirma progresso com sequência gerada pelo servidor,
  devolvendo `progressSeq` para o Runner ressincronizar;
- o corpo de `POST /api/runners/heartbeat` pode carregar opcionalmente
  `progress: { runId, kind, seq, phase? }`; somente essa confirmação explícita com sequência nova
  renova, usando o `id` do snapshot como Runner. Heartbeat comum não altera reservas.

A renovação é transacional e atômica: exige que o Run continue atribuído ao Runner e ativo e que
todas as chaves declaradas tenham reserva `active` com `expires_at > now()`; nesse caso estende
`expires_at` por `now() + ttl_ms`, incrementa `version` e registra `resource.renewed` por linha
atualizada. Se qualquer chave declarada estiver expirada, liberada ou ausente, ou se a atualização
não afetar exatamente as chaves declaradas, nenhuma reserva é ressuscitada: linhas vencidas viram
`expired` com `resource.expired`, o Run é encerrado `blocked` com motivo de reconciliação, as
demais reservas ativas são liberadas e o endpoint responde 409. O domínio puro expõe
`evaluateReservationRenewal` e `canRenewReservation`.

O Runner mantém um watchdog de autoridade com o prazo mais curto entre as reservas confirmadas
no permit; cada renovação confirmada atualiza o prazo. Reservas devolvidas pelo permit, pela
listagem e pela renovação trazem `expiresInMs`, a validade restante calculada com o relógio do
banco; o Runner fixa o prazo local como o instante de envio do pedido mais `expiresInMs`, que nunca
cai depois da expiração no banco e não depende de os relógios do Runner e do banco concordarem.
`expiresAt` absoluto continua como fallback, e a confirmação do permit aceita a reserva quando
`state` é `active` e `expiresInMs > 0`. Se o prazo vencer sem renovação, o Runner
aborta/termina o grupo de processos do Harness, preserva a worktree e finaliza o manifesto como
`failed` sem sucesso nem limpeza. Rejeições 403/404/409 de progresso também encerram a execução
como perda de autoridade ou atribuição inativa, com mensagem compartilhada que não assume sempre
expiração. O `delivery.finish` só adota Run terminal remoto sem sobrescrever status quando
o Run declarou recursos compartilhados ou perdeu reserva por reconciliação; Runs com
`sharedResources` vazio preservam o comportamento anterior. Trabalho não persistido continua
preservado. Se a entrega já estava persistida e só a limpeza estava adiada por consumidores ativos,
o Runner continua tentando a limpeza sob a prova de entrega (ADR 0002) antes de marcar o manifesto
sincronizado; o status reconciliado no Orchestrator não muda.

## Reserva expirada perde autoridade

Depois da expiração, a reserva não autoriza mais o Run proprietário. As transições de status, o
envio de artefatos e os pedidos de permit verificam no SQL/transação do store que todas as chaves
declaradas possuem reserva ativa e não expirada; sem isso, respondem 4xx com erro claro e não
alteram o estado, exceto pela reconciliação. Runs sem recursos compartilhados mantêm o
comportamento anterior. Quando um Run adquire e perde a autoridade, a reconciliação fecha o Run
como `blocked`/`failed` preservando o trabalho; um Run nunca reconciliado não pode voltar a
executar por renovação tardia.

## Reconciliação periódica e sob demanda

A reconciliação roda sob demanda em operações relevantes do Orchestrator (claim, permit, status,
upload de artefato e listagem de reservas) e periodicamente no ciclo do serviço com
`FACTORY_RECONCILE_MS` (padrão 30 000 ms). Em uma transação serializada:

1. marca reservas `active` com `expires_at <= now()` como `expired` e registra `resource.expired`
   uma única vez por transição;
2. encontra Runs ainda `assigned`/`running` com recursos declarados cujas reservas perderam
   autoridade — incluindo Runs sem nenhuma linha de reserva (por exemplo queda entre claim e
   aquisição ou linhas removidas) — fecha-os como `blocked` com `result.reason`
   `reservation-expired` ou `reservation-missing`, erro contendo as chaves ordenadas, registra
   `run.blocked` e `resource.reconciled` (`action: "blocked"`), e libera as demais reservas ativas
   do Run com `resource.released` (`reason: "reconciled"`);
3. libera reservas ativas de Runs já terminais (`succeeded`, `blocked`, `failed`, `cancelled`,
   `expired`) com `resource.released` (`reason: "run-terminal"`) e `resource.reconciled`
   (`action: "released"`), uma vez por transição.

Liberação repetida, reserva já liberada/ausente ou reconciliação repetida são no-op sem erro nem
evento duplicado. A reconciliação do Orchestrator nunca remove worktree, artefatos ou processos do
Runner; o Runner reconcilia o próprio manifesto na retomada e preserva o trabalho não persistido
conforme o ADR 0005. O planejamento puro fica em `planResourceReconciliation`.

## Permit, API, CLI e eventos

- `POST /api/runs` aceita `requirements.sharedResources`; entradas inválidas ou chave `project:`
  de outro projeto retornam 400.
- `POST /api/runs/:id/permit` tem duas fases. Com `{ runnerId, confirm: true }` confirma projeto,
  atribuição e reservas ativas e responde `{ project, reservations, progressSeq }`, sem reservar
  tentativa nem catálogo de modelos. O Runner valida que todas as chaves declaradas aparecem nas
  reservas ativas e não expiradas do próprio Run; somente depois disso executa `opencode models` e
  pede o permit de tentativa `{ runnerId, available, attempted }`, que responde
  `{ project, candidate, reservations, progressSeq }`. Sem confirmação, o Run termina `blocked`
  sem raiz de runtime, worktree ou processo. O permit de tentativa vem depois da transição para
  `running` e da cópia local do contexto ([ADR 0011](0011-contexto-por-run.md)). O watchdog começa
  com o prazo da confirmação. Se esse permit for recusado (403/404/409) ou não confirmar as
  reservas, o Runner trata o caso como perda de autoridade: o Run falha e a worktree fica
  preservada.
- `POST /api/runs/:id/progress` renova reservas somente com progresso confirmado e sequência nova,
  devolvendo reservas renovadas, `expiresAt`, `expiresInMs`, `version` e `progressSeq`;
  expiração, inatividade ou sequência obsoleta retornam 409.
- `GET /api/reservations?state=active|expired|released|all&runId=...` lista reservas (padrão
  `all`, incluindo ativas e expiradas/liberadas recentes) com chave, escopo, Run, Runner, estado,
  timestamps, versão, `releasedAt` e `expiresInMs` (0 quando não ativa).
- `GET /api/status` mantém o resumo anterior (Runners, projetos, Runs); não projeta reservas nem
  contagens pendentes a partir de amostra limitada, e o dashboard não ganha tabela de reservas.
- A CLI aceita `run create --resources KEY[,KEY]` (também o alias `--shared-resource KEY[,KEY]`) e
  oferece `reservations [--state active|expired|released|all] [--run RUN_ID] [--json]` (alias
  `resources`).
- Eventos gerados pelo servidor, sem prompts, ambiente, tokens ou segredos: `resource.acquired`
  (`key`, `reservationId`, `runId`, `runnerId`, `scope`, `acquiredAt`, `expiresAt`, `version`,
  `ttlMs`); `resource.conflict` (`key`, `runId`, `runnerId`, `conflictingRunId`,
  `conflictingExpiresAt`, `reason: "occupied"`); `resource.renewed` (`key`, `reservationId`,
  `runId`, `runnerId`, `reason`, `expiresAt`, `version`); `resource.expired` (`key`,
  `reservationId`, `runId`, `runnerId`, `reason`, `expiredAt`); `resource.released` (`key`,
  `reservationId`, `runId`, `runnerId`, `reason`, `releasedAt`, `version`); `resource.reconciled`
  (`runId`, `runnerId`, `keys`, `action`, `reason`). O endpoint genérico de eventos recusa tipos
  `resource.*`.

## Limite de autoridade

Uma reserva de recurso compartilhado governa apenas a concorrência de admissão. Ela não autoriza
criar, alterar, remover ou encerrar o recurso subjacente nem concede propriedade para a Limpeza;
bancos, diretórios, portas e processos compartilhados continuam exigindo propriedade comprovada,
ausência de consumidores e entrega persistida conforme os ADRs 0002 e 0005. TTL, renovação e
reconciliação também não autorizam escrita nem descarte: apenas encerram a autoridade de admissão
do Run proprietário e preservam o trabalho para recuperação.
