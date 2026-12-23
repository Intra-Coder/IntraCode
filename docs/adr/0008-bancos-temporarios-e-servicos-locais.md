# Bancos temporários e serviços locais: proveniência, adapter e encerramento por identidade

O primeiro smoke encontrou bancos de teste antigos sem vínculo com um Run, e o Runner ainda
não removia bancos temporários nem encerrava navegadores ou serviços locais registrados no manifesto.
Este ADR registra o contrato de proveniência de bancos, o adapter local do PostgreSQL e as regras
para encerrar navegador ou serviço local com a mesma garantia contra reutilização de PID do ADR 0007.

## Prova de propriedade de banco temporário

O manifesto `ownership.json` continua `version: 1`. Um recurso `database` registra `proof` com
`type: "database"`, `runId`, `database`, `provenance` (`postgres-marker` ou `run-binding`) e
`marker`. O nome do banco ou prefixo de nome nunca comprova propriedade.

- **`postgres-marker`**: o `marker` canônico é `run:<runId>` e precisa estar gravado no próprio
  PostgreSQL como comentário do banco (`COMMENT ON DATABASE ... IS 'run:<runId>'`). O adapter relê
  o comentário pelo catálogo (`pg_database`/`shobj_description`) e compara com o marcador do
  manifesto e com o `runId` do manifesto.
- **`run-binding`**: o `marker` canônico é o papel `sf_run_<runId sem hífens>`. O papel precisa ser
  o dono do banco (`pg_database.datdba`/`pg_get_userbyid`); o adapter compara o dono vivo com o
  marcador e com o `runId` do manifesto. Um papel ou registro explícito equivalente pode ser usado
  pelo mesmo contrato, nunca por prefixo de nome.

O manifesto sozinho não basta quando há adapter disponível: a limpeza exige a prova viva no
PostgreSQL. Bancos marcados com `run:<runId>` ou pertencentes ao papel do Run observados no catálogo
são registrados no manifesto antes da avaliação de limpeza; um manifesto ausente, inválido ou com
marcador divergente nunca comprova propriedade.

## Adapter local e inventário

O Runner expõe uma fronteira `DatabaseAdapter` com quatro operações síncronas e injetáveis:

- `catalog()` lista, pelo catálogo PostgreSQL, os bancos não-template da instância, excluindo os
  bancos de sistema (`postgres`, `template0`, `template1`) e o banco de controle da conexão
  (`current_database()`), com dono, marcador e contagem de sessões ativas em `pg_stat_activity`;
- `inspect(database)` consulta existência, dono, marcador e sessões ativas de um banco pelo nome
  exato;
- `provision({ database, runId, provenance })` cria o banco temporário do Run e grava o marcador
  canônico `run:<runId>` (ou cria o papel `sf_run_<runId>` e o banco com esse dono no modo
  `run-binding`), recusando bancos protegidos e nomes inválidos;
- `remove(database)` executa `DROP DATABASE "<identificador>"` somente com o identificador exato,
  sem `WITH (FORCE)` e sem padrão/prefixo. Banco já ausente é sucesso idempotente; erro de sessão
  ativa ou outro erro retorna falha para adiar a limpeza. Bancos de sistema são recusados.

A implementação local usa o CLI `psql` com `FACTORY_DATABASE_URL` (`FACTORY_PSQL` e
`FACTORY_DATABASE_TIMEOUT_MS` opcionais). A string de conexão nunca vai em `argv`: é convertida
em variáveis `PG*` do ambiente do processo, e falhas têm senha/URL redigidas antes de virar
motivo. O Runner contrata o banco do Run quando `FACTORY_PROVISION_RUN_DATABASE=1`, registra a
prova no manifesto e exporta `FACTORY_RUN_DATABASE` ao Harness. Sem `FACTORY_DATABASE_URL`, o adapter fica indisponível:
recursos de banco no manifesto são adiados e a inspeção de catálogo não ocorre. Os testes
herméticos usam um adapter fake (ou um `psql` substituível); o piloto usa o PostgreSQL local e o
adapter real. Nenhum requisito novo entra em `bun run check`.

O inventário com adapter relê o catálogo: um `database` do manifesto cujo banco some do catálogo
aparece ausente; marcador/dono divergente vira recurso desconhecido; todo banco do catálogo não
reivindicado por manifesto algum — incluindo os `exemplo_test_*` legados — é listado somente em
`unknown`, com motivo de propriedade não comprovada. Recursos desconhecidos nunca entram em
remoção. Sem adapter, o inventário mantém a classificação pelo manifesto e a limpeza adia o banco.

## Regras de limpeza de banco

Antes de remover um banco, a limpeza exige, nesta ordem:

1. prova de manifesto válida (`runId` igual ao do manifesto, nome igual ao identificador, marcador e
   proveniência completos);
2. adapter disponível e inspeção conclusiva;
3. banco existente; ausente vira `absent` sem nova remoção;
4. proveniência viva confirmada pelo marcador ou papel do Run;
5. contagem de sessões ativas em `pg_stat_activity` igual a zero; contagem ausente, negativa ou
   inconclusiva adia;
6. prova de Entrega persistida pela política de limpeza (`evaluateCleanup`);
7. remoção pelo identificador provado do banco.

Conexão ativa, inspeção inconclusiva, adapter indisponível, divergência de proveniência ou erro na
remoção resultam em `deferred` e o Run não é marcado como limpo. Desfechos terminais (`removed`,
`absent`) são mantidos em repetições, sem nova remoção. A ordenação de limpeza não usa prefixo de
nome em nenhum momento.

## Navegador e serviço local

Recursos `browser` e `local-service` usam a prova `process-and-path`:

- o diretório de runtime em `relativePath` precisa ser exatamente o caminho declarado dentro da
  raiz do Run, existir, ser diretório, não ser symlink e ter `realpath` igual ao próprio caminho;
- a identidade de processo capturada na criação precisa ter `pid`, `pgid`, `startedAt` e comando
  válidos e corresponder ao processo vivo pela mesma comparação do ADR 0007 (`processMatches`), sem
  busca por nome e recusando PID reutilizado;
- líder morto com grupo vivo ou identidade divergente nunca recebem sinal e adiam a limpeza;
- somente com diretório e identidade comprovados e Entrega persistida o grupo é encerrado por
  `terminateOwnedProcess` (`SIGTERM`, e `SIGKILL` apenas se a identidade ainda corresponder);
  processo já ausente vira `absent`. O diretório do recurso permanece; se for descartável, precisa
  estar registrado no seu próprio recurso de caminho/temp-dir/cache.

## Fora desta fatia

TTL/expiração por tipo, orçamento de cache, limpeza periódica na reconciliação e limpeza sob
pressão de disco continuam para a fatia seguinte, sujeitos às mesmas provas de propriedade,
consumidores e persistência.

## Atualização — ticket #17

Esses gatilhos e a política de expiração/orçamento foram entregues com o contrato do
[ADR 0009](0009-expiracao-orcamento-de-cache-e-limpeza-periodica-sob-pressao.md), mantendo a
proveniência de banco e o encerramento por identidade definidos aqui.

## Atualização — correções da revisão da spec #1

- Falha de `catalog()` é inconclusiva: bancos declarados no manifesto não viram próprios sem a
  prova viva do catálogo e aparecem como desconhecidos com motivo `database catalog inconclusive`;
  adapter não configurado continua mantendo a classificação pelo manifesto e adiando a limpeza.
- Serviço local/navegador cujo processo e diretório de runtime desapareceram vira `absent`; se o
  processo existe sem o diretório, a limpeza continua adiada. Diretório remanescente após o
  término do processo aparece como pendência própria no inventário, e processo com identidade
  divergente aparece como desconhecido.
- O provisionamento é usado pelo piloto para criar o banco do Run via adapter real e remover
  somente o identificador provado; o banco legado `exemplo_test_*` permanece listado como
  desconhecido e intacto.
