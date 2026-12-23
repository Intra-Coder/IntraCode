# Entrega atômica de capturas visuais em lote

O [ADR 0073](0073-contrato-de-captura-no-runner-harness.md) exige que a coleta falhe fechada
“sem publicar capturas parciais”. A entrega sequencial por
`POST /api/runs/:id/visual-evidence` deixava capturas já aceitas persistidas quando uma
captura posterior era recusada, contrariando esse contrato. Este ADR complementa os
ADRs 0002, 0003, 0034 e 0037.

## Decisão

O Orchestrator passa a expor `POST /api/runs/:id/visual-evidence/batch`, recebido pelo
Runner com `runnerId`, `fencingToken` e `captures` (lista não vazia de
`{ metadata, contentBase64 }`). O endpoint:

- aplica a mesma autoridade de escrita e fencing do endpoint unitário;
- valida estrutura, bytes, checksum, dimensões, segredos, vínculo base/commit, contrato de
  captura e regras determinísticas de cada captura antes de persistir qualquer uma;
- persiste todas as capturas e seus eventos `visual-evidence.recorded`/`validated` em uma
  única transação no `FactoryStore` (`recordVisualEvidenceBatch`), com idempotência por
  identidade de captura;
- em qualquer recusa, não persiste captura alguma, registra `visual-evidence.rejected` com
  motivos ordenados sem segredos e responde `422` (ou `409` para autoridade/fencing), de modo
  que o Runner encerra o Run como `blocked` com `result.visualCapture`.

O endpoint unitário `POST /api/runs/:id/visual-evidence` continua existindo para clientes
diretos e delega à mesma transação com uma captura. O Runner passa a usar sempre o endpoint
de lote.

## Verificação

Testes do Runner cobrem a entrega em uma única requisição de lote e a recusa determinística
sem persistir capturas parciais. Testes do Orchestrator cobrem o lote aceito, a recusa total
quando a segunda captura diverge do contrato (sem persistir a primeira) e a delegação do
endpoint unitário. O piloto em PostgreSQL real cobre a entrega pelo Runner real e a
recuperação dos originais sem o Runner.
