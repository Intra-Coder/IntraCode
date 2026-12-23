# Publicador isolado envia branch próprio e abre PR em rascunho idempotente

O ticket #29 persistiu o contrato `code-delivery` e o commit local na worktree, mas mantinha a
worktree bloqueada porque o commit ainda não havia sido publicado. O ticket #30 adiciona o
publicador isolado do Runner, restrito à worktree do Run, que envia um branch próprio, verifica o
commit remoto contra o commit persistido e abre ou atualiza um PR em rascunho vinculado ao commit
exato. Este ADR complementa os ADRs 0002, 0003, 0005, 0012 e 0025.

## Branch próprio e política

O domínio compartilhado (`@software-factory/core`) expõe `runPublicationBranch`,
`isRunOwnedBranch` e `evaluatePublicationPolicy`. O branch de publicação é determinístico e
próprio do Run: `factory/run/<runId>`. A política recusa a branch base, `main`, a promoção
`dev`→`main`, branch compartilhada ou nome inválido, SHAs inválidos e commit igual à base. Force
push só é permitido quando `policy.allowForcePush === true` e apenas no branch próprio do Run;
o envio usa `--force-with-lease` com o SHA remoto observado. Nunca há push direto em `main` nem
promoção de `dev` para `main`.

## Persistência e API

A tabela `run_publications` guarda o vínculo por Run: `repository`, `branch`, `base_branch`,
`base_sha`, `commit_sha`, `status` (`prepared`, `pushed`, `published`, `failed`), `remote_commit_sha`,
`pr_number`, `pr_url`, `force_push`, `reason`, `error` e timestamps. Há índice único parcial por
`(repository, branch)`. O vínculo `prepared` é gravado antes do push; a transição para `pushed`
exige `remoteCommitSha === commitSha` e a transição para `published` exige push verificado e
`prNumber`/`prUrl`. O Orchestrator revalida branch, política, Task de escrita, Runner atribuído e
repositório configurado do projeto, e recusa regressão de estado ou alteração do vínculo
branch/Run/commit.

A API expõe `GET/POST /api/runs/RUN_ID/publication`, inclui `publication` no detalhe do Run, na
listagem `/api/runs` e em `recentRuns` de `/api/status`. A CLI mostra branch, commit e PR em
`run show`, `runs` e `status`; o dashboard mostra a coluna Branch/commit/PR na tabela de Runs,
preservando Issue→Run→branch→commit→PR.

Eventos auditáveis com chave de idempotência registram `publish.push_verified`,
`publish.pr_created` e `publish.failed`; erros, campos de publicação e eventos são sanitizados
contra `FACTORY_GITHUB_TOKEN` e padrões de credencial. O token permanece apenas no ambiente do
Runner/Orchestrator, nunca em eventos, artefatos, banco ou corpo do PR.

## Publicador no Runner

`apps/runner/src/publish.ts` (`publishRunDelivery`) roda no Runner e só aceita a worktree do Run
(`runs/<runId>/worktree`) com HEAD igual ao `code-delivery` persistido e status limpo. Antes do
push, persiste o vínculo `prepared`. Em seguida envia explicitamente `HEAD:refs/heads/<branch>`,
confere `git ls-remote` contra o commit persistido, registra `pushed` e abre ou atualiza um PR em
rascunho via adapter GitHub (`findPullRequestByHead`, `createPullRequest` com `draft: true`,
`updatePullRequest`). O corpo do PR é renderizado por `renderDraftPullRequest`
(`@software-factory/github`) com marcador
`<!-- software-factory:draft-pr run=... commit=... binding=... -->`, resumo, commit/base exatos,
diferencial sanitizado, verificações determinísticas e links de evidências do Orchestrator com
checksums.

O fluxo é idempotente em retry, crash e perda de resposta: o branch é estável por Run, o vínculo é
lido antes de agir, uma resposta perdida na criação do PR é reconciliada buscando o PR existente
pelo branch antes de atualizar, e um crash após o push retoma o vínculo `prepared`/`pushed`
verificando o commit remoto e criando um único PR. Falhas registram `publish.failed`, preservam a
worktree e bloqueiam o Run sem descartar o commit local.

## Limpeza após publicação

Com o push verificado, o provedor de entrega registra `commitPersisted: true` e
`changesPresent: false`. A limpeza só remove a worktree quando o status está limpo, o commit local
coincide com o `code-delivery` persistido e a publicação foi verificada; commit local ainda não
publicado continua bloqueando o descarte e preservando a worktree e o bundle de recuperação. A
re-verificação periódica confere o artefato `code-delivery` contra o HEAD antes de autorizar a
limpeza.

## Verificação

`bun run check` cobre a política de branch/promoção/force push no domínio, o renderizador de PR em
rascunho e o adapter HTTP de PRs, a API de publicação do Orchestrator (prepared antes do push,
verificação remota, transições, eventos idempotentes e sanitização) e os testes de segurança do
Runner com worktree e remoto Git locais (push do branch próprio, verificação do commit remoto,
recuperação de resposta perdida, retry após falha de PR, crash após push, recusa de main/promoção e
redação de credenciais). `bun run test:pilot` exercita commit, push do branch próprio, verificação
remota, PR em rascunho com evidências, resposta perdida, crash após push e preservação de
`dev`/`main` contra Orchestrator, Runner, PostgreSQL, remoto Git local e fixture GitHub reais.
