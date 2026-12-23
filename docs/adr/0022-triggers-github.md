# Issues do GitHub entram por polling atrás de um adapter substituível

O Orchestrator recebe Issues por polling através do contrato `GitHubAdapter`
(`@software-factory/github`). O adapter HTTP lê a API do GitHub a partir de
`FACTORY_GITHUB_API_URL` com credencial apenas em `FACTORY_GITHUB_TOKEN`; no piloto e nos testes o mesmo
contrato aponta para um servidor fixture em loopback, sem rede externa. O polling de fundo só é ativado
por `FACTORY_GITHUB_POLL_MS`; `POST /api/github/poll` e `sf github poll` executam o mesmo caminho sob
demanda.

## Política do projeto

Cada projeto guarda em `projects.github` o repositório, os rótulos e comandos permitidos e o
mapeamento de cada token para uma Task. `policy.autonomy` continua sendo a política de autonomia do
projeto e é aplicada na admissão do Run, não duplicada na configuração do GitHub. Rótulos e comandos
fora das listas permitidas, sem mapeamento válido ou em Issue fechada são ignorados e geram evento
`trigger.ignored` com o motivo, sem criar Trigger nem Run.

## Identidade e deduplicação

Cada evento observado tem identidade estável `repositorio#numero:evento:digest`, onde o digest SHA-256
resume o estado observado da Issue e o rótulo/comando correspondente. A tabela `triggers` guarda a
identidade única, Issue (número e identificador estável), autor, rótulo/comando, Task e vínculo com o
Run. A aceitação de um Trigger insere o Trigger, cria o Run e registra os eventos `trigger.accepted` e
`run.created` na mesma transação; reprocessar a mesma identidade não cria outro Run e registra
`trigger.deduplicated` apontando para o Trigger e Run existentes. Eventos não guardam corpo da Issue,
tokens, headers nem credenciais.

## Vínculo Issue→Run

`runs` guarda `trigger_id`, `issue_number`, `issue_id`, `issue_repository` e `issue_author` (nulos para
Runs criados pela CLI). A API expõe `/api/triggers`, `/api/events`, o Trigger no detalhe do Run e os
campos da Issue em `/api/runs` e `/api/status`; a CLI mostra Issue e Trigger em `runs`, `run show`,
`triggers` e `status`; o dashboard mostra Triggers, eventos de Trigger e a coluna Issue na tabela de
Runs. `requeue` preserva o vínculo com a Issue. Comentários gerados pela própria IntraCode usam o
marcador `<!-- software-factory:` e não alteram o digest nem originam comandos, conforme
[ADR 0023](0023-decomposicao-recortes.md). Respostas humanas a bloqueios entram como
`event_type=response` e criam Trigger e Run com linhagem `human-response`; os campos de Issue do
Trigger podem ser nulos nesse caso, conforme
[ADR 0024](0024-bloqueio-resposta-humana.md).

## Autorização de autores

Comando, no corpo da Issue ou em comentário, e resposta humana consomem capacidade e orçamento e levam
texto ao prompt. Por isso só são aceitos de autores autorizados:

- com `projects.github.authorizedAuthors` preenchido, apenas os logins listados, inclusive sem permissão
  no repositório;
- sem a lista, apenas logins com permissão `write` ou `admin` confirmada em
  `GET /repos/{owner}/{repo}/collaborators/{login}/permission`.

Permissão não confirmada (erro, resposta desconhecida ou adapter sem a consulta) recusa. A recusa gera
`trigger.ignored` com `author not authorized` ou `author permission unconfirmed`, sem Trigger nem Run, e
não esconde o mesmo comando enviado por um autor autorizado. A consulta é repetida a cada polling: uma
falha temporária não descarta o comando.

Rótulos não passam por essa consulta porque aplicá-los já exige permissão de triagem no GitHub. Não use
um rótulo permitido em template de Issue: o GitHub o aplicaria em nome de qualquer autor.

## Texto autorizado

Um comando ou rótulo autoriza o título e o corpo que a Issue tinha naquele momento. Quem abriu a Issue
continua podendo editá-la, então a identidade, que resume o estado atual, não basta. Valem duas regras:

- **Mudança posterior recusa.** Se o título ou o corpo mudou no mesmo segundo do comando ou depois, e quem
  mudou não é autor autorizado, o Trigger é recusado com `issue changed after the command by unauthorized
  author` (ou `after the label`). Uma nova ação autorizada libera o texto novo. Comando no corpo conta
  desde a abertura da Issue.
- **Cada ação inicia um único Run.** `triggers.acted_at` guarda o momento do comando ou rótulo. Edição de
  autor autorizado, rótulo novo ou reabertura não repetem uma ação já consumida; o polling registra
  `trigger.deduplicated`. Triggers antigos, sem `acted_at`, contam pela data de criação, e a atualização
  não repete comandos já executados.

A API REST não informa quem editou o corpo nem quando. O adapter lê esse histórico por GraphQL
(`lastEditedAt`, `editor`, eventos de título e de rótulo), com até 50 Issues por consulta e só para as que
têm comando ou rótulo aceito. O GraphQL exige `FACTORY_GITHUB_TOKEN`. Sem resposta, o Trigger é recusado
com `issue history unconfirmed` e tentado de novo no próximo polling.

Alternativa recusada: guardar o texto do momento do comando. O polling só vê o texto atual, e uma edição
entre o comando e a leitura já o teria trocado.
