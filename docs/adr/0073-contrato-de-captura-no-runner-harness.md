# Contrato de captura no Runner/Harness e entrega de originais

O ticket #87 fecha a lacuna entre o contrato de evidência visual original
([ADR 0070](0070-evidencias-visuais-originais-e-armazenamento-binario.md)) e
a execução real de interface: um Run de interface precisa declarar quais
cenários são obrigatórios antes do Harness, o Runner precisa coletar as
imagens originais e os metadados da área autorizada do Run e o Orchestrator
precisa recusar captura ausente ou divergente sem confiar em texto do agente.
Este ADR complementa os ADRs 0003, 0025, 0029, 0030 e 0034.

## Contrato de captura

`@software-factory/core` expõe o artefato `visual-capture-contract`
(`version: 1`, `kind: "visual-capture-contract"`) com uma lista não vazia de
cenários obrigatórios; cada cenário declara `scenario`, `device`
(`name`, `viewportWidth`, `viewportHeight`, `pixelRatio` opcional), `steps`
(ao menos um passo) e `expectedResult`. `validateVisualCaptureContract` recusa
campo ausente/inválido, versão desconhecida, cenários vazios, cenário+dispositivo
duplicado e segredos/credenciais sem ecoar conteúdo recusado.

`validateVisualEvidenceAgainstContract` exige que cenário, dispositivo/viewport,
passos e resultado esperado da evidência sejam exatamente os do cenário
contratado; divergência é recusada com `contract-mismatch`.
`evaluateVisualCaptureCoverage` verifica se todas as capturas obrigatórias
foram entregues para o vínculo run/base/commit esperado; ausência é recusada
com `missing-capture` e lista os cenários faltantes.

## Chegada ao Harness e coleta pelo Runner

`POST /api/runs` aceita `captureContract` (ou `visualCaptureContract`), valida
o contrato no Orchestrator e persiste a versão normalizada em
`runs.visual_capture_contract`. O contrato aparece em `visualCaptureContract`
no detalhe/listagem/status do Run.

Quando o contrato existe, o Runner:

- grava `visual-capture-contract.json` na raiz isolada do Run
  (`runs/<runId>`, fora da worktree) e cria a área autorizada
  `runs/<runId>/visual-evidence/`;
- inclui no prompt do Harness e nas variáveis
  `FACTORY_VISUAL_CAPTURE_CONTRACT` e `FACTORY_VISUAL_EVIDENCE_DIR` o contrato,
  cenários, dispositivo/viewport, passos, resultado esperado, caminho do
  manifesto e instruções de formato;
- lê o manifesto `runs/<runId>/visual-evidence/manifest.json`, cujo formato é
  `{ "version": 1, "captures": [{ "file": "<relativo>", "metadata": { ... } }] }`,
  recusando caminhos absolutos, `..`, symlinks, arquivos fora da área, tamanho
  excessivo, segredos e metadados ausentes;
- calcula formato, dimensões reais, tamanho e checksum SHA-256 a partir dos
  bytes lidos, preenche apenas vínculo ausente com o Run/base/commit e preserva
  campos declarados para que divergências e marcas de derivado/miniatura sejam
  recusadas pelo domínio;
- valida cobertura dos cenários e só então entrega os originais ao Orchestrator em um único
  lote atômico `POST /api/runs/:id/visual-evidence/batch` com `runnerId` e `fencingToken`
  ([ADR 0077](0077-entrega-atomica-de-capturas-visuais.md)); o endpoint unitário
  `POST /api/runs/:id/visual-evidence` permanece disponível para clientes diretos.

A coleta falha fechada: captura ausente, cenário obrigatório sem imagem,
resolução reduzida (por exemplo 286×174), metadados faltando, miniatura/derivado
ou vínculo a outro base/commit encerram a entrega como `blocked` com
`result.visualCapture` contendo motivos e cenários faltantes, sem publicar
capturas parciais. A área autorizada não é worktree e não contém segredos.

## Revalidação e cobertura no Orchestrator

O Orchestrator não confia no Runner nem no Harness: cada
`POST /api/runs/:id/visual-evidence` revalida o contrato estruturalmente, o
vínculo com o Run/base/commit resolvido do estado persistido, formato,
dimensões reais, checksum, segredos, derivados e, quando há contrato de
captura, a correspondência exata com um cenário contratado. A gravação
transacional em `visual_evidence`/`visual_evidence_bytes` repete a checagem de
contrato dentro da transação como defesa em profundidade.

A transição para `succeeded` (inclusive `?preflight=1`) exige cobertura
completa dos cenários contratados pelas evidências persistidas e vinculadas à
base/commit; caso contrário responde 422 com `reasons: ["missing-capture"]` e
`missingScenarios`, registra `visual-evidence.rejected` sem segredos e não
altera o Run. A persistência também marca a transição como falha
(`result.reason: "visual-capture-incomplete"`) se a cobertura faltar nesse
ponto, fechando a corrida entre status e evidência.

Detalhe, listagem e `/api/status` anexam `visualCaptureContract` e
`visualCaptureCoverage` (`required`, `covered`, `missingScenarios`, `complete`,
`reasons`) a cada Run com contrato. A CLI (`run show`) exibe cenários,
dispositivo/viewport, passos, resultado esperado e cobertura; o dashboard
mostra o contrato e a cobertura na coluna de evidências visuais, além de
resolução, cenário, dispositivo, checksum e vínculo das evidências aceitas.

## Fora deste ADR

Miniaturas/derivados (#85), referências aprovadas (#86), revisão visual (#88),
gate de aceite (#92) e Rework visual (#96) permanecem em tickets próprios. Este
ADR não altera o formato `visual-evidence` do ADR 0070 nem cria serviço de
captura externo: a captura usa o ambiente autorizado do Runner.

## Verificação

Testes de domínio cobrem validação do contrato, correspondência exata,
cobertura e motivos. Testes do Orchestrator cobrem criação com contrato,
recusa de contrato inválido/segredo, recusa de evidência divergente e recusa de
`succeeded` sem cobertura. Testes do Runner cobrem área autorizada, prompt,
coleta, recusas (ausente, parcial, resolução reduzida, derivado, metadados,
vínculo, segredo, path traversal/symlink) e entrega com fencing. A CLI e o
dashboard cobrem a exibição do contrato e da cobertura. O piloto em PostgreSQL
real cobre o caminho aceito com imagem de fixture entregue por um Runner real e
recuperada sem o Runner, além das recusas de captura ausente/parcial, resolução
reduzida, derivado, metadados faltando, vínculo divergente e divergência de
contrato.
