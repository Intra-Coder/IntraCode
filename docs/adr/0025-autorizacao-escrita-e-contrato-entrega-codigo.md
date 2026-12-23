# Autorização de Task de escrita e contrato de entrega de código

O ticket #23 criou a prova de restauração de código e um gate de escrita que ainda recusava
Tasks de escrita incondicionalmente no piloto 0.1.1. O ticket #29 libera a admissão de
Implement e Rework no piloto 0.2 somente quando todas as condições passam e define o contrato
de entrega de código que vincula commit, base, diferencial, verificações determinísticas e
evidências. Este ADR complementa os ADRs 0003, 0005, 0012 e 0013.

## Gate de autorização de escrita

`evaluateTaskAuthorization` passa a separar cinco verificações independentes:

- `policy`: autonomia mínima da Task e teto 4;
- `branch`: o piloto local continua permitindo apenas `dev`;
- `changeNature`: Task de leitura ou de escrita; `policy.allowedChangeNatures`, quando
  presente, precisa incluir a natureza da Task;
- `restoration`: Tasks de leitura não exigem prova; Tasks de escrita exigem prova de
  restauração `verified` do commit base registrado;
- `resources`: chaves declaradas em `requirements.sharedResources` exigem reservas ativas
  do próprio Run para todas as chaves; qualquer chave ausente, expirada, liberada ou de
  outro Run bloqueia a admissão.

`authorized` só é verdadeiro quando as cinco verificações passam. O Orchestrator reavalia o
gate no claim e no permit; a prova de restauração persistida em `runs.result.restoration` é
reidratada e reavaliada, e sobrevive às transições de execução do Runner. Quando a recusa
ocorre para Task de escrita, o Orchestrator registra `write.refused` com as cinco
verificações separadas, o resumo seguro da prova e as chaves de recurso pendentes, sem
prompt, conteúdo de arquivo ou segredos. A recusa por reserva em conflito também registra o
evento e termina o Run `blocked` com motivo, sem criar raiz de runtime, worktree ou processo.
O piloto 0.1.1 deixa de recusar escrita incondicionalmente; a versão do piloto no evento é
`0.2.0`.

## Contrato de entrega de código

O domínio compartilhado (`@software-factory/core`) expõe `createCodeDeliveryContract`,
`validateCodeDelivery`, `parseCodeDeliveryArtifact` e `summarizeCodeDelivery`. O artefato
`code-delivery` (JSON versionado `version: 1`) contém:

- `runId`, `task` (Task de escrita), `baseSha` e `commitSha` (SHAs Git de 40 hex);
- `diff` unificado sanitizado e `diffChecksum` (SHA-256 do diferencial persistido);
- `checks`: verificações determinísticas executadas pelo Runner, cada uma com `name`,
  `command`, `source: "runner"`, `status`, `exitCode`, `timedOut`, `outputChecksum` e
  `durationMs`. Entradas sem `source: "runner"` ou com declaração textual do Harness são
  recusadas com o motivo `harness-declaration`; nenhum texto do Harness comprova verificação;
- `evidence`: entradas `kind`/`checksum`/`bytes` com SHA-256, incluindo `diff`, `report` e
  `run-summary`; evidência `diff` precisa coincidir com `diffChecksum`;
- `bindingChecksum`: SHA-256 canônico sobre versão, Run, Task, base, commit, checksum do
  diferencial, verificações e evidências. Qualquer alteração de commit, base, diff, check ou
  evidência diverge e invalida o contrato. O checksum do artefato persistido no PostgreSQL
  protege adicionalmente o conteúdo exato.

A validação exige ao menos uma verificação determinística aprovada, todas com
`exitCode === 0` e sem timeout, Task de escrita, commit diferente da base e evidências
consistentes. `summarizeCodeDelivery` produz a projeção segura para `run.result` e eventos,
sem o texto do diferencial.

## Runner, persistência e sanitização

Em Tasks de escrita, o Runner mantém as mesmas fases de confirmação de atribuição, reservas,
contexto e permissões restritas à worktree, acrescidas apenas das ferramentas de edição. O
Harness altera arquivos na worktree; o Runner:

1. cria o commit das alterações aprovadas na worktree (ou usa o commit que o Harness deixou
   no HEAD), recusa ausência de alterações e obtém o diferencial `base..commit`;
2. executa verificações determinísticas da política `policy.verificationCommands` (ou
   `git diff --check` como padrão), capturando código de saída e checksum da saída sem
   persistir a saída bruta;
3. sanitiza diferencial, relatório, resumo, comandos e metadados contra segredos conhecidos
   do ambiente e padrões de credencial;
4. grava os artefatos `report`, `run-summary` e `code-delivery` com checksum SHA-256, envia
   ao Orchestrator e relê cada um para conferir o checksum armazenado; o `finish` valida o
   contrato, o commit real da worktree e os checksums das evidências antes de aceitar a
   entrega;
5. como o commit ainda não foi publicado, a limpeza segura continua preservando a worktree e
   o bundle de commits na área de recuperação; o Run termina `blocked` por preservação, com
   `result.codeDelivery` e o artefato `code-delivery` verificáveis. O publicador isolado que
   envia o branch e libera a worktree depois do push verificado pertence ao ticket #30.

O Orchestrator só aceita `succeeded` para Implement, Rework ou Ratchet quando o artefato
`code-delivery` existe, tem conteúdo/checksum válidos, vincula a Task, a base persistida do
Run, as evidências `report`/`run-summary` e o resumo `result.codeDelivery` reportado pelo
Runner. Artefatos são rejeitados no endpoint se contiverem segredo conhecido ou padrão de
credencial; eventos do Runner e resultados de status passam pela mesma sanitização.

## Verificação

`bun run check` cobre o contrato de entrega de código (vínculo exato, adulteração de commit,
base, diff, checks e evidências, declaração textual do Harness recusada, verificação
determinística obrigatória), o gate com cinco verificações (incluindo reservas por Run,
natureza da alteração e recusa de escrita sem prova), o commit real em worktree Git e a
sanitização de artefatos no Runner. `bun run test:pilot` cobre recusa de escrita por
autonomia, branch, restauração e reserva sem runtime/worktree/processo, o caminho autorizado
com commit registrado na worktree e evidências verificadas por checksum, o artefato
`code-delivery` aceito no Orchestrator e a recusa de sucesso sem ele, além de credenciais
fora de eventos e artefatos.
