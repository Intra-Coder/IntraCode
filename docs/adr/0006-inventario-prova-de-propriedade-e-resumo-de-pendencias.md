# Inventário lista recursos próprios e desconhecidos; só a prova de propriedade autoriza remoção

O primeiro smoke encontrou bancos de teste antigos sem vínculo com um Run. O Runner também
ainda não registrava no manifesto tudo o que criava, e o operador não via, por Runner, quais
recursos continuavam pendentes. Este ADR registra o contrato de inventário, a prova de propriedade
por tipo e o novo resumo enviado no heartbeat.

## Manifesto de ownership

O manifesto `ownership.json` continua `version: 1`. O campo opcional `resources` registra recursos
criados ou observados para o Run, cada um com `kind`, `createdAt` e `proof`; manifestos v1 sem
`resources` continuam aceitos. O inventário deriva deles apenas os recursos já conhecidos pelos
campos `worktreePath`, `runRoot/tmp` e `process`, quando existirem.

A prova de propriedade depende do tipo do recurso:

- **worktree, temp-dir, cache (`run-path`)**: `proof` guarda `runId` e `relativePath`. O caminho
  registrado precisa ser exatamente o caminho derivado da raiz de runtime do Run, estar dentro
  dela, existir, não ser symlink e ter `realpath` igual ao próprio caminho.
- **processo (`process`)**: `proof` guarda a identidade capturada na criação (`pid`, `pgid`,
  `startedAt`, `command`), nunca uma busca por nome. Identidade incompleta vira recurso desconhecido;
  PID divergente ou reutilizado não comprova propriedade.
- **banco temporário (`database`)**: `proof` guarda `runId`, nome do banco e marcador de
  proveniência (`postgres-marker` ou `run-binding`). Prefixo de nome nunca é prova; prova
  incompleta aparece como desconhecida.
- **navegador e serviço local (`process-and-path`)**: exigem a identidade de grupo de processos e o
  diretório de runtime comprovados pela mesma validação de caminho.

## Inventário local e recursos desconhecidos

O inventário local lê os manifestos válidos sob a raiz de runtime e lista os recursos existentes em
duas coleções distintas: `owned` (propriedade da IntraCode comprovada) e `unknown` (propriedade não
comprovada). Manifesto ausente, adulterado ou inválido, diretório de Run que é symlink, recurso que
é symlink, caminho fora da raiz de runtime e entradas não registradas no manifesto entram somente em
`unknown`, com o motivo.

Recursos desconhecidos ou compartilhados são apenas listados. Nesta fatia nenhuma remoção nova é
introduzida e operações de remoção continuam exigindo `owner: "factory"`; `unknown` nunca é
convertido em remoção.

## Resumo de pendências no heartbeat

O heartbeat inclui `pendingResources`, agregado por `kind`, com quantidade, quantidade de próprios e
desconhecidos, bytes aproximados e idade do recurso mais antigo em segundos, além dos totais e de
`generatedAt`. O resumo é cacheado no heartbeat e reavaliado na reconciliação do Runner, além de quando a
assinatura dos manifestos e dos arquivos aninhados muda; a releitura do catálogo PostgreSQL é
limitada por uma janela de cache para não executar `psql` a cada poll.

O Orchestrator valida e normaliza o resumo defensivamente (Runners antigos sem o campo continuam
aceitos) e o persiste junto às métricas do Runner em `runners.metrics`. `/api/runners` e
`/api/status` expõem `metrics.stage` e `metrics.pendingResources`; o dashboard e o comando
`bun run sf -- status` mostram o estágio de capacidade e os recursos pendentes por Runner. O JSON
cru do status continua disponível em `bun run sf -- status --json`.

## Atualização — correções da revisão da spec #1

- `readManifest` valida o esquema completo do manifesto (`cleanup`, `resources`, `deliveryProof`,
  `artifacts`, `process`, `outcome` e fases). Manifesto com estrutura malformada ou adulterada vira
  entrada desconhecida somente para listagem e não chega a limpeza, varredura ou retomada.
- O inventário inclui áreas de `recovery/` como recursos próprios pendentes, com motivo de
  preservação e checksum/registro validados, em vez de ignorá-las. Recursos de `process-and-path`
  com processo divergente ou diretório remanescente aparecem como desconhecidos/próprios
  pendentes, nunca ocultos.
- A estimativa de bytes é limitada à raiz de runtime, ignora symlinks e tem teto de entradas e
  profundidade; caminhos fora da raiz não são percorridos.
- Caches, diretórios temporários, worktree, processos/descendentes, navegador/serviço local e
  bancos contratados/marcados são registrados pelo Runner de produção; o Harness recebe
  `TMPDIR`/`XDG_CACHE_HOME` no diretório do Run.
- O resumo é atualizado com `refresh` forçado na reconciliação e `refreshIfChanged` no heartbeat;
  a assinatura inclui arquivos aninhados e manifestos.
