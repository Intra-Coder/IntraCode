# Miniaturas derivadas apenas para navegação

O ticket #85 complementa o [ADR 0070](0070-evidencias-visuais-originais-e-armazenamento-binario.md).
Depois do incidente INC-17, uma imagem reduzida como 286×174 não pode ser confundida com a captura
original de 640×480 nem substituí-la em validação, revisão ou aceite. Uma miniatura é útil para
navegação, mas é sempre um artefato derivado separado do original.

## Contrato derivado

`@software-factory/core` expõe o contrato `VisualEvidenceThumbnailMetadata` (`version: 1`):

- `kind: "thumbnail"`, `role: "derived"`, `original: false` e `derivedFrom` igual ao checksum
  SHA-256 do original;
- `format`, `width`, `height`, `bytes` e `checksum` SHA-256 próprios dos bytes da miniatura;
- limites `VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH = 280` e
  `VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT = 210`, abaixo do mínimo original de 320×240.

`createVisualEvidenceThumbnailMetadata` extrai dimensões, formato, tamanho e checksum dos bytes
reais da miniatura. `validateVisualEvidenceThumbnail` valida estrutura, assinatura/cabeçalho da
imagem, limites de dimensão e bytes, checksum, vínculo `derivedFrom` ao checksum original e
segredos, recusando papel original (`not-derived`), vínculo divergente (`derivation-mismatch`) e
dimensões acima do limite (`dimensions-too-large`).

A distinção é garantida em duas camadas: metadados derivados são recusados como original com
`derivative-not-original`, e os limites da miniatura ficam abaixo do mínimo de 320×240, então
mesmo bytes de miniatura com metadados de papel `original` forjados são recusados com
`dimensions-too-small` (além de `dimensions-mismatch` ou `checksum-mismatch` quando aplicável).
A validação, a revisão e o aceite continuam aceitando apenas evidências `role: "original"`.

## Geração sob demanda e armazenamento

O Orchestrator gera a miniatura sob demanda a partir dos bytes originais persistidos, usando o
pipeline de imagem embutido no runtime (`Bun.Image`) sem novo serviço nem dependência externa. A
imagem é redimensionada para caber em 280×210 sem ampliar, preservando a proporção, e recodificada
como PNG.

A persistência continua no PostgreSQL do Orchestrator, em tabelas separadas das originais:

- `visual_evidence_derivatives` guarda metadados e vínculo ao original (`evidence_id`, `kind`,
  `role`, `derived_from`, formato, dimensões, bytes e checksum), com unicidade por
  `(evidence_id, kind)`;
- `visual_evidence_derivative_bytes` guarda os bytes derivados em `bytea`, com checksum conferido
  pelo PostgreSQL e ligado por `derivative_id`.

A gravação é transacional, confere que os bytes originais ainda correspondem ao checksum
registrado, revalida o contrato derivado, verifica o checksum no banco e é idempotente por
`(evidence_id, kind)`; retry idêntico devolve o mesmo registro e divergência é recusada. O
original não é alterado: `visual_evidence` e `visual_evidence_bytes` permanecem a fonte byte a
byte depois da geração da miniatura. A criação emite o evento `visual-evidence.derived` sem bytes
nem segredos.

## API, CLI, dashboard e auditoria

- `GET /api/runs/:id/visual-evidence/:evidenceId/thumbnail` gera na primeira chamada e devolve os
  bytes da miniatura, persistindo-a para chamadas seguintes e para recuperação sem o Runner
  original. A resposta usa `content-type` da miniatura, `x-content-sha256` próprio,
  `x-visual-evidence-role: derived`, `x-visual-evidence-kind: thumbnail`,
  `x-visual-evidence-original: false`, `x-visual-evidence-derived-from`,
  `x-visual-evidence-width` e `x-visual-evidence-height`. Original ausente devolve 404; falha de
  decodificação/geração devolve 422 sem persistir derivado.
- `GET /api/runs/:id/visual-evidence[/:evidenceId]` e os campos `visualEvidence` de
  detalhe/listagem/status incluem `derivatives` com o metadado derivado (e lista vazia antes da
  primeira geração).
- `GET /api/runs/:id/visual-evidence/:evidenceId/original` continua devolvendo os bytes originais
  byte a byte; `POST /api/runs/:id/visual-evidence` continua recusando metadados derivados e
  bytes reduzidos como captura original.
- A CLI (`run visual-evidence`, `run show` e `--json`) e o dashboard distinguem explicitamente
  `original` de `derivada (não original)`/`miniatura`, mostrando dimensões, checksum e vínculo
  `derivedFrom` próprios da miniatura.

Miniaturas não entram na tabela de evidências originais, em provas de revisão/aceite nem em
auditorias de captura original; são apenas cache derivado de navegação. Referências aprovadas
(#86) e revisão visual (#88) consomem sempre os bytes originais pelo endpoint original.

## Verificação

Testes de domínio em `packages/core` cobrem a criação/validação do contrato derivado, a recusa de
miniatura como original mesmo sem marcas de derivação e a formatação distinta. Testes de API em
`apps/orchestrator` cobrem o endpoint derivado, idempotência, dimensões/checksum próprios,
vínculo ao original, exposição em `derivatives`, recusa da miniatura como captura original e
recuperação do original byte a byte. Testes de CLI e dashboard cobrem os rótulos original ×
derivado. O piloto em PostgreSQL real cobre geração sob demanda, persistência sem o Runner,
evento `visual-evidence.derived` sem segredos, recusa da miniatura como original e recuperação
exata do original depois da miniatura.
