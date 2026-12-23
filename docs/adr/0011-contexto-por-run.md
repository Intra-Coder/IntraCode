# O contexto de cada Run é um pacote versionado, verificável e finalizado na transição terminal

Depois de um bloqueio, falha ou nova execução, reconstruir o estado a partir da conversa do
harness espalha fatos e permite vazamento de segredos ou raciocínio privado. O Orchestrator
monta, a partir do estado persistido, um pacote de contexto mínimo por Run, verificável por
checksum e recuperável sem o Runner original. A retomada lê fatos delimitados; não reconstitui
conversa nem reutiliza sessão do harness como fonte de verdade.

## Formato versionado

O esquema vive em `@software-factory/core` (`lib/context.ts`, exportado pelo entry point). A
versão atual é `version: 1`, `kind: "run-context"`, com chaves fixas:

- `run`: identidade, Task, ticket, prompt original e `createdAt` persistido;
- `project`: identidade, branch base e resumo da política (`autonomy`, `allowedModels`,
  `maxAttempts`), sem copiar chaves desconhecidas ou segredos da política;
- `base`: referência e commit base (`commit` é `null` para Run que nunca iniciou, como bloqueio por
  capacidade);
- `requirements`: disco, memória, CPU e `sharedResources` normalizados (deduplicados e ordenados);
- `attempts`: resumo por tentativa (`attempt`, `model`, `effort`, `outcome`, `fallbackReason`),
  sem stdout, stderr, transcrição nem raciocínio;
- `artifacts`: apenas artefatos verificados (`kind`, `path`, `checksum` SHA-256), excluindo o
  próprio `run-context`;
- `delivery`: estado, prova booleana de Entrega e artefatos obrigatórios (`report` e
  `run-summary`);
- `cleanup`: estado, `worktreeRemoved`, motivos e campos reservados (`resourcesRemoved`,
  `resourcesPreserved`, `recoveryReferences`) preenchidos por padrão sem depender das tabelas de
  Limpeza ou recursos compartilhados;
- `recovery`: referências verificáveis, incluindo os artefatos persistidos e espaço para
  descritores de área de recuperação;
- `previousRun`: `null` ou resumo verificável do Run anterior (identidade, tipo de linhagem,
  status, versão/checksum do contexto anterior, commit base, estados de Entrega/Limpeza e
  checksums dos artefatos verificados), nunca o contexto completo recursivo;
- `truncated`: `{ fields: [...] }` explícito quando campos resumíveis foram cortados.

A serialização canônica é JSON compacto com ordem fixa de chaves, arrays deduplicados e ordenados
por código de ponto e sem campos voláteis. O checksum é o SHA-256 hexadecimal minúsculo dos bytes
UTF-8 exatos do conteúdo serializado. A montagem lê apenas campos permitidos; campos extras de
entrada são ignorados.

## Limite, truncamento e conteúdo proibido

O limite de tamanho padrão é 65.536 bytes e pode ser configurado por
`FACTORY_RUN_CONTEXT_MAX_BYTES` (inteiro positivo). Quando o pacote excede o limite, o truncamento
explícito ocorre apenas em `recovery.references`, `previousRun.artifactChecksums` e `attempts`,
nesta ordem, registrando `truncated.fields`. Identidade, prompt, base, requisitos, artefatos,
prova de Entrega e estado de Limpeza nunca são truncados; se os campos de prova ainda excederem o
limite, o empacotamento falha com `too-large`.

A construção e a validação rejeitam, sem ecoar valores, chaves proibidas (`reasoning`,
`chainOfThought`, `transcript`, `messages`, `env`, `secrets`, `authorization`, `apiKey`, `token`,
`password`, `sessionId`, `stdout`, `stderr` etc.) e padrões de segredo (chaves privadas PEM,
`Bearer`, chaves de API conhecidas, atribuições de segredo e credenciais em URL). A validação falha
fechada em campos desconhecidos ou malformados. Para não falhar um Run depois do claim, a mesma
varredura roda na entrada: `POST /api/runs` (`ticketRef`, `prompt`, `sharedResources`) e
`POST /api/runs/:id/respond` (`response`) respondem `400` com `reason: "forbidden-content"` e
`details` com os caminhos dos campos, sem ecoar valores, e nenhum Run é criado.

## Persistência, evento e finalização

O Orchestrator persiste o pacote como artefato `run-context` na tabela `artifacts` do PostgreSQL,
com conteúdo e checksum SHA-256 conferidos também em SQL. O pacote tem duas fases auditáveis:

- na transição para `running`, antes de o Harness iniciar, é gravado o **snapshot de execução**
  (o contexto que orienta a execução) e emitido `context.packaged` com `version`, `checksum`,
  `artifactId` e `bytes`, sem conteúdo nem segredos;
- na transição terminal, o Orchestrator reconstrói deterministicamente o contexto a partir do
  estado persistido final (tentativas com motivo de fallback, artefatos verificados, prova de
  Entrega, estado de Limpeza e referências de recuperação) e finaliza o mesmo artefato uma única
  vez, emitindo `context.finalized` com `version`, `checksum`, `previousChecksum`, `artifactId` e
  `bytes`, sem conteúdo nem segredos. A finalização é idempotente: uma segunda chamada não altera o
  artefato nem duplica o evento.

O checksum do snapshot de execução permanece registrado em `context.packaged` e como
`previousChecksum` em `context.finalized`, preservando qual contexto orientou a execução. O Runner
continua guardando a cópia local desse snapshot. Runs que já nascem terminais (por exemplo,
bloqueados por capacidade ou política) gravam diretamente o contexto terminal com
`context.packaged`, sem `context.finalized`.

Bloqueios feitos pelas reservas de recursos compartilhados ([ADR 0010](0010-reservas-recursos-compartilhados.md))
não passam pelo endpoint de status do Runner. São eles o claim recusado por política, escopo ou
conflito e a reconciliação ou renovação que perde a autoridade. Nesses casos, o Orchestrator
empacota o contexto terminal dos Runs que essas operações bloquearam, como em qualquer outra
transição terminal, inclusive os Runs bloqueados pela reconciliação embutida no claim ou nas
listagens de reservas (recursos compartilhados e capacidade). O claim notifica esses bloqueios
só depois de confirmar a transação e liberar a conexão do banco. Por isso, `run retry` e
`run respond` também funcionam para esses Runs. O bloqueio é gravado antes do empacotamento; se o
Orchestrator reiniciar ou o empacotamento falhar nesse intervalo, o retry e a resposta humana
completam o empacotamento pendente antes de decidir, e só em dois casos: Run que
nunca executou (sem commit base) sem artefato nem evento de ciclo de vida, que recebe o contexto
terminal; e snapshot de execução nunca finalizado, que é finalizado depois de conferido contra os
fatos do empacotamento. Qualquer outro estado indisponível continua respondendo `409`. A
transição terminal do Runner usa a mesma trava e a mesma checagem de autoridade das reservas, e
libera as reservas na mesma transação que finaliza o contexto.

Depois de persistido, um artefato `run-context` nunca é recriado ou substituído fora da única
finalização terminal determinística. Se o artefato tiver sido removido ou corrompido, ou divergir
do histórico (`context.packaged`/`context.finalized`), a finalização falha de forma segura e
registra `context.packaging_failed` com motivo seguro (`missing`, `corrupt`, `invalid`,
`forbidden-content`, `unsupported-version`, `divergent`, `too-large` etc.), sem recriar o
artefato nem apagar o histórico. O Runner não pode gravar `run-context` pelo endpoint genérico de
artefatos. O pacote não substitui `report` nem `run-summary`; a regra de sucesso continua exigindo
os dois artefatos verificados.

Os fatos imutáveis de projeto (nome, branch base e política resumida) e de base são congelados em
colunas próprias do Run na criação e na transição para `running`; a montagem e a conferência usam
esse snapshot persistido, não a linha mutável de `projects`. O histórico de ciclo de vida é
conferido incondicionalmente: o checksum atual precisa coincidir com `context.finalized` quando
existe e `previousChecksum` precisa encadear o checksum de `context.packaged`; eventos ausentes ou
malformados e artefato pré-existente sem evento consistente falham como `divergent`. O evento de
`context.packaged`/`context.finalized` só é gravado pelo Orchestrator; o endpoint genérico de
eventos do Runner aceita apenas tipos emitidos pelo Runner (`model.failed`, `decomposition.invalid`,
`cleanup.completed`, `cleanup.blocked`, `cleanup.deferred`, `host.lost`, `recovery.preserved`,
`artifact.verified`, `restoration.verified` e `run.reconciled`). Eventos de execução exigem
`runnerId` do Runner atribuído e Run `assigned`/`running` (fora disso, `409`); eventos de limpeza
são idempotentes e aceitos após a transição terminal sem alimentar o contexto. Como o contexto
terminal é reconstruído a partir desses eventos, um evento tardio de execução não pode torná-lo
`divergent`.

As transições terminais são efetivadas na mesma transação que persiste ou finaliza o contexto
quando ele está disponível; em `succeeded`, falha de preparação ou finalização falha o Run de
forma segura (`context packaging failed`) em vez de deixar sucesso falso, e nos demais desfechos
registra `context.packaging_failed` e mantém o encerramento seguro. O limite de tamanho usado é
persistido nos metadados do artefato; valor
inválido de `FACTORY_RUN_CONTEXT_MAX_BYTES` falha fechado em vez de cair silenciosamente no
padrão. Antes de remover a worktree por sucesso, o Runner consulta o preflight terminal do
Orchestrator (`POST /api/runs/:id/status?preflight=1`) com o resultado proposto; falha de
finalização preserva a worktree e encerra o Run como `failed` com motivo seguro. Quando o
Orchestrator já está terminal, o manifesto do Runner preserva o desfecho autoritativo e registra
`contextFailure` para inspeção, sem reescrever silenciosamente o estado local como falha.

O empacotamento inicial acontece depois da transição para `running`, antes de responder ao Runner:
o harness só pode iniciar depois de o contexto estar persistido. Se o empacotamento falhar nessa
transição, o Run vai para `failed` com erro seguro e o Runner preserva o runtime. Runs que
terminam sem contexto prévio tentam o empacotamento na transição terminal. Runs enfileirados ou
atribuídos ainda sem pacote expõem `available: false` com motivo `missing`.

## Linhagem de retry e resposta humana

Uma migração aditiva adiciona `runs.previous_run_id` e `runs.lineage_kind` (`retry` ou
`human-response`). `POST /api/runs/:id/requeue` e `POST /api/runs/:id/respond` inserem um novo Run
com UUID próprio, status `queued`, `previous_run_id` apontando para o Run bloqueado e
`lineage_kind` correspondente; o Run bloqueado não é alterado. O retry emite `run.retry` e a
resposta humana emite `run.responded`, ambos com `{ previousRunId, kind }`, sem duplicar a
resposta. A resposta humana é anexada ao prompt do novo Run. O contexto do sucessor inclui o
resumo `previousRun` com o checksum do contexto anterior.

A deduplicação vale só enquanto o sucessor está ativo (`queued`, `assigned` ou `running`), garantida
pelo índice único parcial `runs_lineage_active_successor`: repetir o pedido devolve o mesmo
sucessor, e uma resposta humana com texto diferente nesse intervalo responde `409` em vez de ser
descartada. Depois que o sucessor termina (por exemplo, `failed` por quota), um novo retry ou uma
nova resposta cria outro Run a partir do Run bloqueado.

Os dois fluxos exigem que o Run bloqueado tenha contexto disponível e válido; caso contrário
respondem `409` com o motivo, sem criar outro Run. O Runner continua sem reutilizar sessão ou
transcrição do harness.

## API e CLI

- `GET /api/runs/:id/context` retorna `{ runId, available, version?, checksum?, content?,
  context?, reason?, finalized?, executionChecksum? }`. Quando disponível, `content` é o texto
  exato armazenado, `checksum` é o do conteúdo atual, `context` é o objeto validado, `finalized`
  indica se o contexto terminal foi finalizado e `executionChecksum` é o checksum do snapshot de
  execução registrado em `context.packaged`. Quando indisponível, `reason` é `missing`, `corrupt`,
  `invalid`, `forbidden-content`, `unsupported-version` ou `divergent`, e o conteúdo não é exposto
  como autorizado.
- `GET /api/runs/:id` inclui o resumo `context` (disponibilidade, versão, checksum, motivo,
  `finalized` e `executionChecksum`) e o Run traz `previousRunId` e `lineageKind`.
- Pedidos de Runner a `GET /api/runs/:id/context` e `GET /api/runs/:id/artifacts/run-context`
  identificam-se com `?runnerId=...`; o Orchestrator só entrega o contexto quando o `runnerId`
  coincide com o Runner responsável pelo Run (`assignedRunner`) e responde `403` sem conteúdo para
  qualquer outro Runner. Leituras de operador sem `runnerId` continuam permitidas para inspeção
  local.
- `GET /api/runs/:id/artifacts/run-context` usa a mesma validação completa do contexto (não apenas
  o checksum SQL) e retorna conteúdo e checksum somente quando o contexto está disponível; caso
  contrário `404`.
- `bun run sf -- run context RUN_ID [--json]` imprime disponibilidade, versão, checksum,
  `finalized`, checksum de execução e o JSON legível completo; sai com código diferente de zero
  quando indisponível. `run show` mostra o resumo do contexto e a linhagem. `bun run sf -- run
  respond RUN_ID --response TEXT` (ou `--response-file`) cria o Run de resposta humana.

A disponibilidade é conferida uncondicionalmente contra o estado persistido: serialização canônica
exata (`serializeRunContext(validado) === content`), identidade do Run, projeto, Task, ticket,
prompt, base e commit (para Run que nunca iniciou, a referência deriva da branch base do projeto e
o commit precisa ser `null`), requisitos e `sharedResources`, e fatos resumidos do Run anterior
precisam coincidir; divergência resulta em `divergent`. Runs com `previousRunId` também exigem que
o contexto do Run anterior continue disponível na conferência completa do estado persistido;
ausência, corrupção, adulteração, divergência ou versão desconhecida do anterior tornam o
sucessor indisponível como `divergent`. Em Runs terminais, o conteúdo também é
conferido contra a reconstrução determinística completa a partir do estado persistido final, de
modo que adulterar Entrega, Limpeza, artefatos, requisitos ou `previousRun` mesmo com checksum
recalculado resulta em `divergent`. O checksum atual também precisa coincidir com o último evento
de ciclo de vida (`context.packaged` ou `context.finalized`).

## Compatibilidade e falha segura

`SUPPORTED_RUN_CONTEXT_VERSIONS` declara as versões conhecidas (`[1]`). Apenas a versão 1 é
conhecida e suportada atualmente; não há tabela de normalização entre versões. Um contexto com
versão desconhecida ou futura retorna `unsupported-version` na API e no endpoint de artefato,
erro não zero na CLI e `409` em retry/resposta. Contexto ausente, corrompido, não canônico,
divergente ou de versão desconhecida nunca é reconstruído heuristicamente a partir de conversa,
arquivos ou transcrições, e não autoriza retomada.

## Cópia local e retomada no Runner

Depois da transição para `running` (que empacota o contexto) e antes de qualquer tentativa do
Harness, o Runner busca `GET /api/runs/:id/context?runnerId=<seu id>`, valida disponibilidade, versão suportada,
esquema, checksum SHA-256, identidade (Run, projeto, Task, ticket, prompt) e base (ref e commit)
contra o manifesto, e grava uma cópia atômica em `runs/<runId>/context.json`, fora da worktree,
com modo `0600` e sem seguir symlink nem escrever fora da raiz de runtime. O manifesto de
ownership (`version: 1`) ganha os campos aditivos opcionais
`context: { version, checksum, path, source: "orchestrator" }` e
`contextFacts: { baseRef, task, ticketRef, prompt }`; o caminho precisa ser exatamente
`runs/<runId>/context.json`, dentro do `runRoot` e fora da worktree. Manifestos antigos sem o campo
continuam legíveis, mas não são retomados como sucesso. A retomada e a reconciliação revalidam
Task, ticket, prompt e branch base contra `contextFacts` persistidos no manifesto, além de Run,
projeto e commit. O prompt e o resumo da execução usam os fatos estruturados do contexto
persistido; nenhuma sessão, transcrição, conversa ou saída bruta do Harness é reutilizada ou
reconstruída. A reconciliação de um Run `running` interrompido sempre encerra como falha preservando
o workspace (fail-safe do ADR 0005); o prompt do Harness usa apenas os fatos delimitados de
`context.run` porque tentativas e artefatos ainda não existem no início da execução.

A reconciliação e a retomada relêem o manifesto e validam a cópia local contra o checksum do
manifesto e uma leitura fresca do Orchestrator; a cópia local não é fonte independente de verdade.
Enquanto o Run está ativo, o conteúdo e o checksum do Orchestrator precisam ser idênticos aos da
cópia local. Depois da finalização terminal, o conteúdo final difere legitimamente do snapshot de
execução: a cópia local continua sendo o snapshot de execução e só é aceita quando o envelope
autorizado do Orchestrator indica `finalized: true` com `executionChecksum` igual ao checksum do
manifesto e da cópia local. Qualquer outra divergência é rejeitada. Antes de postar qualquer
status/resultado — inclusive quando o manifesto já carrega `outcome` — o Runner valida o contexto;
manifestos antigos sem referência de contexto nunca reconciliam para sucesso.

Uma falha transitória ao buscar o contexto no Orchestrator (`unavailable`: rede ou erro 5xx) não
reescreve o desfecho local nem a entrega preparada, nem registra falha de contexto em um Run
`running` interrompido; a reconciliação lança o erro e tenta de novo na próxima passada. Na
reconciliação de um Run `running` interrompido, um contexto que o Orchestrator já finalizou (Run
encerrado enquanto o Runner estava parado) é aceito quando o checksum de execução coincide com a
cópia local; o Run falha preservando o workspace sem motivo de contexto falso.

Contexto ausente, corrompido, adulterado, divergente ou de versão desconhecida não inicia o
Harness, não marca sucesso e não remove a worktree: o Run termina `failed` com motivo seguro
(`context <reason>`), o manifesto fica `synced`, e runtime, worktree e cópia são preservados.
`running` interrompido continua encerrando como falha preservando o workspace; `delivered` e
`cleanup-deferred` só sincronizam artefatos e limpam depois da validação. A reconciliação é
idempotente inclusive para eventos: reenviar artefato idêntico (por exemplo, após queda entre os
dois uploads) não duplica `artifact.recorded`. A remoção da worktree preserva `runs/<runId>/`
(manifesto, evidências e `context.json`), que permanece verificável contra o checksum de execução
registrado no histórico. Retry e resposta humana continuam em Runs novos com contexto e linhagem
próprios.
