# Evidência visual original validada e armazenamento binário no Orchestrator

O ticket #84 introduz o contrato de evidência visual original e deixa de tratar
artefatos apenas como texto. O incidente INC-17 mostrou que uma captura em
286×174 perdeu definição e foi apresentada como prova; a declaração textual de
um agente não pode substituir a verificação dos bytes nem o vínculo à versão
avaliada. Este ADR complementa os ADRs 0002, 0003, 0005, 0025, 0029 e 0030.

## Contrato de captura original

`@software-factory/core` expõe o artefato `visual-evidence` (`version: 1`) com:

- vínculo exato `runId`, `baseRef`, `baseCommit` e `evaluatedCommit`;
- `scenario`, `steps` (ao menos um passo), `expectedResult` e `observedResult`;
- `device`: `name`, `viewportWidth`, `viewportHeight` e `pixelRatio` opcional;
- `format` (`image/png` ou `image/jpeg`), `width`, `height`, `bytes` e
  `checksum` SHA-256 dos bytes originais;
- `role: "original"`.

`createVisualEvidenceMetadata` calcula formato, dimensões reais, tamanho e
checksum a partir dos bytes; `validateVisualEvidence` valida
deterministicamente sem confiar na declaração do agente:

- lê assinatura e cabeçalho da imagem (PNG IHDR e JPEG SOF) para obter formato e
  dimensões reais;
- exige todos os metadados e recusa campos ausentes, vazios ou inválidos;
- recusa tipo fora de `image/png`/`image/jpeg`, tamanho acima de 10 MiB,
  dimensões declaradas divergentes das reais e imagens menores que 320×240
  (miniaturas como 286×174);
- compara `bytes` e `checksum` com os bytes reais;
- recusa `role` diferente de `original` e qualquer marca de derivação
  (`derivedFrom`, `derivativeOf`) como `derivative-not-original`;
- compara o vínculo com a base e o commit esperados e recusa metadados com
  segredos/credenciais (padrões conhecidos e token do ambiente);
- devolve apenas motivos ordenados de recusa, sem ecoar o conteúdo recusado.

Miniaturas e derivados futuros (ticket #85) são artefatos separados e nunca
elegíveis como original. Referências aprovadas (#86), revisão visual (#88),
gate de aceite (#92) e Rework (#96) ficam fora deste ADR; o contrato de captura
no Runner/Harness e a entrega de originais foram registrados no
[ADR 0073](0073-contrato-de-captura-no-runner-harness.md). Este ticket
estabelece o contrato, a validação e a persistência do original.

## Validação e autoridade no Orchestrator

`POST /api/runs/:id/visual-evidence` exige `runnerId`, `fencingToken`,
`metadata` e `contentBase64`. O Orchestrator aplica a mesma autoridade de
escrita dos artefatos (Run ativo, Runner atribuído, fencing token, reservas de
recurso compartilhado e Reserva de capacidade vigentes) e resolve o vínculo
esperado a partir do estado persistido do Run: base ref/commit do snapshot ou
resultado e commit avaliado do resultado ou do artefato `code-delivery`
validado. Vínculo indisponível é recusa determinística (`binding-mismatch`).
Falhas de validação retornam 422 com `reasons` e não persistem bytes. Recusas
de autoridade retornam 409/400 com o mesmo contrato de fencing dos artefatos.

## Armazenamento binário fora da worktree

A persistência fica no PostgreSQL do Orchestrator, fora da worktree e sem
depender de arquivos do Runner:

- `visual_evidence` guarda os metadados (colunas consultáveis de cenário,
  dispositivo, formato, dimensões, checksum e vínculo + `metadata jsonb`);
- `visual_evidence_bytes` guarda os bytes originais em `bytea` e o checksum em
  tabela separada, ligada por `evidence_id`;
- a gravação é transacional, com autoridade validada no banco, checksum
  conferido pelo PostgreSQL e identidade idempotente por
  `(run_id, checksum, scenario, device_name, viewport_width, viewport_height)`;
  retry idêntico devolve o mesmo registro e conflito divergente é recusado;
- a leitura do original só devolve bytes quando o tamanho e o checksum
  conferem com os metadados e o contrato estrutural é revalidado.

PostgreSQL foi escolhido em vez de arquivos locais do Runner porque já é a
fonte de verdade do Orchestrator, participa da mesma transação de metadados e
eventos e sobrevive à perda do host ou da worktree. O limite de 10 MiB por
captura limita o crescimento; o custo de backup cresce com o número de
evidências, aceito no piloto. O upload usa JSON base64 para manter a regra de
clientes JSON locais; a leitura do original devolve bytes binários com
`content-type` real e cabeçalho `x-content-sha256`.

## API, auditoria, CLI e dashboard

- `POST /api/runs/:id/visual-evidence` persiste e devolve o registro (sem
  embutir os bytes).
- `GET /api/runs/:id/visual-evidence` lista metadados; `GET
  /api/runs/:id/visual-evidence/:evidenceId` devolve um registro; `GET
  /api/runs/:id/visual-evidence/:evidenceId/original` devolve os bytes
  originais byte a byte com o checksum no cabeçalho.
- `GET /api/runs/:id`, `GET /api/runs` e `GET /api/status` anexam
  `visualEvidence` a cada Run.
- Eventos `visual-evidence.recorded` e `visual-evidence.validated` são gravados
  na mesma transação da evidência; recusas gravam `visual-evidence.rejected`.
  Eventos carregam apenas identificadores, motivos e resumo validado
  (cenário, dispositivo, formato, dimensões, checksum e vínculo), nunca bytes
  originais, metadados recusados ou segredos.
- A CLI lista as evidências em `run show` e em `run visual-evidence RUN_ID
  [--json]`; o dashboard exibe a coluna `Evidências visuais` com resolução,
  cenário, dispositivo, checksum e vínculo base/commit.

## Verificação

Testes de domínio em `packages/core` cobrem o contrato, dimensões reais de PNG
e JPEG, limites, checksum, vínculo, derivação e segredos. Testes de API em
`apps/orchestrator` cobrem o caminho aceito, as recusas, o conteúdo binário e
a recuperação após o Runner sumir; testes de CLI e dashboard cobrem a
listagem. O piloto em PostgreSQL real cobre upload aceito e idempotente,
recusas sem persistência, eventos sem segredos, perda do Runner processual e
recuperação byte a byte, além da exposição em API, CLI e dashboard.
