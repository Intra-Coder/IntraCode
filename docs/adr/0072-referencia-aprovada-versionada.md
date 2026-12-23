# Referência aprovada versionada por projeto, cenário e dispositivo

O ticket #86 registra referências aprovadas (protótipos e telas de design
system) como artefatos versionados e imutáveis. O incidente INC-16 mostrou
desvios de protótipos aprovados descobertos tarde; uma revisão visual só é
confiável se comparar a captura com a versão exata da referência aprovada para
o projeto, o cenário e o dispositivo/viewport. Este ADR complementa os ADRs
0002, 0003, 0030 e 0034.

## Contrato de referência aprovada

`@software-factory/core` expõe o artefato `approved-reference` (`version: 1`)
com:

- identidade declarada: `projectId`, `scenario`, `source` (origem, por exemplo
  URL do protótipo ou caminho do design system), `sourceKind`
  (`prototype` ou `design-system`) e `device` (`name`, `viewportWidth`,
  `viewportHeight` e `pixelRatio` opcional);
- conteúdo verificado: `format` (`image/png` ou `image/jpeg`), `width`,
  `height`, `bytes` e `checksum` SHA-256 dos bytes originais.

`createApprovedReferenceMetadata` calcula formato, dimensões reais, tamanho e
checksum a partir dos bytes. `validateApprovedReference` valida
deterministicamente sem confiar na declaração do operador:

- exige todos os metadados e recusa ausentes, vazios ou inválidos;
- recusa tipo fora de `image/png`/`image/jpeg`, tamanho acima de 10 MiB,
  dimensões declaradas divergentes das reais, formato divergente, imagem
  corrompida ou menor que 320×240;
- compara `bytes` e `checksum` com os bytes reais;
- compara `projectId` com o projeto da rota e recusa divergência;
- recusa metadados com segredos/credenciais (padrões conhecidos e token do
  ambiente) sem ecoar o conteúdo recusado;
- devolve apenas motivos ordenados de recusa.

## Versionamento e imutabilidade

A identidade de uma sequência de versões é
`(projectId, scenario, device.name, viewportWidth, viewportHeight)`.
`referenceVersion` é atribuído pelo Orchestrator como inteiro monotônico
começando em 1 para cada identidade:

- um retry idêntico (mesmos metadados e mesmos bytes/checksum) é idempotente e
  devolve o mesmo `id` e `referenceVersion`, sem novo evento;
- metadados ou bytes diferentes criam uma nova versão `N+1` e preservam todas
  as anteriores, inclusive seus bytes;
- não existe operação de atualização ou remoção de versão; o PostgreSQL rejeita
  `UPDATE`/`DELETE` em `approved_references` e `approved_reference_bytes` por
  trigger;
- cada versão tem `id` próprio e pode ser referenciada por revisões futuras
  pelo par `id`/`referenceVersion` e pelo `checksum` exato.

## Armazenamento fora da worktree

A persistência fica no PostgreSQL do Orchestrator, fora da worktree e sem
depender do Runner:

- `approved_references` guarda metadados e colunas consultáveis (`project_id`,
  `scenario`, `device_name`, `viewport_width`, `viewport_height`,
  `reference_version`, `source`, `source_kind`, `format`, `width`, `height`,
  `bytes`, `checksum`, `metadata jsonb`);
- `approved_reference_bytes` guarda os bytes originais em `bytea` e o checksum
  em tabela separada, ligada por `reference_id`;
- a gravação é transacional com advisory lock por identidade de versão e
  verificação de checksum pelo PostgreSQL; índice único protege
  `(project, scenario, device, viewport, reference_version)`;
- a leitura do original só devolve bytes quando tamanho e checksum conferem com
  os metadados e o contrato estrutural é revalidado.

A referência não depende de Runner, worktree ou arquivo local: sobrevive à
perda do host e é recuperável byte a byte pela API/CLI usando apenas o banco do
Orchestrator.

## API, auditoria e CLI

- `POST /api/projects/:projectId/references` recebe `metadata` e
  `contentBase64`, valida projeto/bytes/metadados/segredos e devolve 201 com o
  registro (sem embutir os bytes); recusas retornam 422 com `reasons` e evento
  `approved-reference.rejected`.
- `GET /api/projects/:projectId/references` lista as versões do projeto com
  filtros opcionais `scenario`, `device`, `viewportWidth` e `viewportHeight`.
- `GET /api/projects/:projectId/references/:referenceId` devolve metadados;
  `GET /api/projects/:projectId/references/:referenceId/original` devolve os
  bytes originais com `content-type` real e cabeçalho `x-content-sha256`.
- Eventos `approved-reference.recorded` e `approved-reference.rejected` são
  gravados sem bytes originais nem segredos.
- A CLI expõe `references` (listagem), `reference add` (cadastro a partir de
  arquivo com opcionais `--checksum`, `--width`, `--height`, `--format`
  declarados e verificados pelo Orchestrator), `reference show` e
  `reference original ... --output PATH` (recuperação byte a byte).

Miniaturas e outras derivações continuam fora deste contrato. A comparação
visual que consome a referência versionada e registra a versão usada fica nos
tickets seguintes da spec #11.

## Verificação

Testes de domínio em `packages/core` cobrem o contrato, dimensões reais,
limites, checksum, formato, projeto, segredos e formatação. Testes de API em
`apps/orchestrator` cobrem registro, idempotência, versionamento, listagem,
filtros, recusas sem persistência e conteúdo binário. Testes de CLI em
`apps/cli` cobrem cadastro, versionamento, listagem, recusa de checksum e
dimensões inválidos e recuperação byte a byte. O piloto em PostgreSQL real cobre
versionamento imutável, bloqueio de mutação no banco, eventos sem segredos e
recuperação sem o Runner original.
