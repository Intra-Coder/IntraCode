# Decompose persiste recortes verificáveis e os vincula a Issues e Runs

A Task Decompose roda pelo fluxo real de Trigger configurado. O Run recebe o
Issue amplo no prompt (`título`, `corpo` e vínculo `repositorio#numero`) e o
Runner exige do Harness um bloco JSON com `slices`. O contrato de domínio em
`@software-factory/core` valida o plano: recortes não vazios, `key` único e
estável, título e descrição, dependências por `key` conhecidas e sem ciclo, e ao
menos um critério de prontidão por recorte.

## Artefato e persistência

O Runner grava o artefato `decomposition` (JSON versionado
`{version:1, issue?, slices:[{key,title,description,dependencies,readinessCriteria}]}`)
junto dos artefatos usuais `report` e `run-summary`. O checksum SHA-256 segue o
mesmo protocolo de entrega: o Runner relê o conteúdo do PostgreSQL, e o
Orchestrator só aceita `succeeded` de um Run `decompose` com o artefato
`decomposition` íntegro. O artefato bruto pode ser recuperado em
`GET /api/runs/RUN_ID/artifacts/decomposition`.

Na mesma transação que encerra o Run `decompose` como `succeeded`, o Store
interpreta o artefato e persiste cada recorte em `decomposition_slices`
(`run_id` de origem, Issue, `key`, dependências, critérios de prontidão, Issue
criada e vínculo). Saída de Harness inválida registra `decomposition.invalid` e
encerra o Run como `failed`, sem recortes persistidos.

## Publicação no GitHub

`projects.github.publishDecomposition` aceita `none` (padrão), `comment` ou
`sub-issues`. Com `comment`, o Orchestrator publica um comentário estruturado no
Issue de origem; com `sub-issues`, cria uma sub-Issue por recorte, com
`Part of`, dependências e critérios de prontidão, e a vincula à Issue de origem.
Cada recorte guarda a Issue criada e o instante do vínculo, permitindo retomar
uma publicação parcial sem duplicar sub-Issues; o estado fica em
`decomposition_publications`. Falhas registram `decomposition.publish_failed` e
podem ser repetidas por `POST /api/runs/RUN_ID/decomposition/publish`.
Credenciais continuam apenas no ambiente; eventos e artefatos não guardam token.

Comentários gerados pela IntraCode começam com `<!-- software-factory:` e são
ignorados no digest de identidade do Trigger e na extração de comandos. Sem
isso, a publicação do próprio comentário de decomposição mudaria o estado
observado e criaria um novo Run em laço.

## Vínculo Issue→Run→recorte

`runs.slice_id` referencia o recorte correspondente. Um Run criado por
`POST /api/runs` ou `sf run create --slice` guarda o vínculo explicitamente; um
Trigger observado em uma sub-Issue registrada como recorte resolve o vínculo
automaticamente no aceite do Trigger. O claim entrega o recorte ao Runner, que
o inclui no contexto do prompt de Implement.

A API expõe o vínculo e o artefato em `GET /api/slices`,
`GET /api/slices/SLICE_ID`, `GET /api/runs/RUN_ID/decomposition` e no detalhe
`GET /api/runs/RUN_ID` (`slice` e `decomposition`). A CLI expõe `sf slices`,
`sf decomposition show RUN_ID`, `sf decomposition publish RUN_ID` e mostra o
recorte em `sf run show RUN_ID` e `sf runs`. O dashboard mostra a coluna
Recorte na tabela de Runs.

O piloto cobre Decompose a partir de um Issue amplo com publicação em
sub-Issues, Trigger de Implement na sub-Issue vinculado ao recorte, publicação
em comentário estruturado sem retrigger e decomposição inválida recusada.
