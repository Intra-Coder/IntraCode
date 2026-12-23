# Evidências visuais

Exports públicos de `@software-factory/core` para [Evidência visual](../../learn/visual-evidence.md#evidencia-visual) e [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada).

## <a id="VISUAL_EVIDENCE_ARTIFACT_KIND"></a>VISUAL_EVIDENCE_ARTIFACT_KIND

```ts signature
export declare const VISUAL_EVIDENCE_ARTIFACT_KIND: "visual-evidence";
```

Tipo canônico do artefato de captura original: `"visual-evidence"`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_VERSION"></a>VISUAL_EVIDENCE_VERSION

```ts signature
export declare const VISUAL_EVIDENCE_VERSION: 1;
```

Versão do contrato de Evidência visual: `1`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_ALLOWED_FORMATS"></a>VISUAL_EVIDENCE_ALLOWED_FORMATS

```ts signature
export declare const VISUAL_EVIDENCE_ALLOWED_FORMATS: readonly ["image/png", "image/jpeg"];
```

Formatos de imagem aceitos como Evidência visual original: `image/png` e `image/jpeg`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceFormat"></a>VisualEvidenceFormat

```ts signature
export type VisualEvidenceFormat =
  (typeof VISUAL_EVIDENCE_ALLOWED_FORMATS)[number];
```

União literal dos formatos aceitos de Evidência visual, derivada de `VISUAL_EVIDENCE_ALLOWED_FORMATS`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_MAX_BYTES"></a>VISUAL_EVIDENCE_MAX_BYTES

```ts signature
export declare const VISUAL_EVIDENCE_MAX_BYTES: number;
```

Limite padrão em bytes da imagem original: 10 MiB (10485760 bytes).

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_MIN_WIDTH"></a>VISUAL_EVIDENCE_MIN_WIDTH

```ts signature
export declare const VISUAL_EVIDENCE_MIN_WIDTH: 320;
```

Largura mínima em pixels da captura original: 320.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_MIN_HEIGHT"></a>VISUAL_EVIDENCE_MIN_HEIGHT

```ts signature
export declare const VISUAL_EVIDENCE_MIN_HEIGHT: 240;
```

Altura mínima em pixels da captura original: 240.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VISUAL_EVIDENCE_THUMBNAIL_KIND"></a>VISUAL_EVIDENCE_THUMBNAIL_KIND

```ts signature
export declare const VISUAL_EVIDENCE_THUMBNAIL_KIND: "thumbnail";
```

Tipo canônico do artefato derivado de miniatura: `"thumbnail"`.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH"></a>VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH

```ts signature
export declare const VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH: 280;
```

Largura máxima em pixels de uma miniatura derivada: 280.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT"></a>VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT

```ts signature
export declare const VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT: 210;
```

Altura máxima em pixels de uma miniatura derivada: 210.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VISUAL_EVIDENCE_THUMBNAIL_MAX_BYTES"></a>VISUAL_EVIDENCE_THUMBNAIL_MAX_BYTES

```ts signature
export declare const VISUAL_EVIDENCE_THUMBNAIL_MAX_BYTES: number;
```

Limite padrão em bytes de uma miniatura derivada: 2 MiB (2097152 bytes).

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VISUAL_EVIDENCE_REFUSAL_REASONS"></a>VISUAL_EVIDENCE_REFUSAL_REASONS

```ts signature
export declare const VISUAL_EVIDENCE_REFUSAL_REASONS: readonly ["missing-metadata", "missing-field", "missing-image", "invalid-field", "derivative-not-original", "unsupported-format", "format-mismatch", "invalid-image", "size-exceeded", "size-mismatch", "dimensions-mismatch", "dimensions-too-small", "dimensions-too-large", "checksum-mismatch", "binding-mismatch", "contract-mismatch", "missing-capture", "secret-detected", "not-derived", "derivation-mismatch"];
```

Lista fechada e ordenada dos motivos de recusa da Evidência visual e da Miniatura derivada: metadados, campos e imagem ausentes ou inválidos, derivado apresentado como original, formato não suportado ou divergente, tamanho e dimensões divergentes ou fora dos limites, checksum divergente, vínculo ou contrato divergente, captura ausente, segredo detectado e derivação inválida.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceRefusalReason"></a>VisualEvidenceRefusalReason

```ts signature
export type VisualEvidenceRefusalReason =
  (typeof VISUAL_EVIDENCE_REFUSAL_REASONS)[number];
```

União literal dos motivos de recusa de Evidência visual derivada de `VISUAL_EVIDENCE_REFUSAL_REASONS`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceDevice"></a>VisualEvidenceDevice

```ts signature
export interface VisualEvidenceDevice {
  name: string;
  viewportWidth: number;
  viewportHeight: number;
  pixelRatio?: number;
}
```

Dispositivo e viewport da captura: `name`, `viewportWidth`, `viewportHeight` e `pixelRatio` opcional.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceBinding"></a>VisualEvidenceBinding

```ts signature
export interface VisualEvidenceBinding {
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}
```

Vínculo esperado da captura: `runId`, `baseRef`, `baseCommit` e `evaluatedCommit`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceMetadata"></a>VisualEvidenceMetadata

```ts signature
export interface VisualEvidenceMetadata {
  version: 1;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
}
```

Metadados da Evidência visual original: versão, vínculo do Run e da base, cenário, passos, resultado esperado e observado, dispositivo, formato, dimensões reais, bytes, checksum SHA-256 e papel `original`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceInput"></a>VisualEvidenceInput

```ts signature
export interface VisualEvidenceInput {
  bytes: Uint8Array;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
}
```

Entrada de criação de Evidência visual: bytes originais, identidade e vínculo do Run, cenário e passos, resultados esperado e observado e dispositivo.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceValidationOptions"></a>VisualEvidenceValidationOptions

```ts signature
export interface VisualEvidenceValidationOptions {
  expected?: VisualEvidenceBinding | null;
  maxBytes?: number;
  minWidth?: number;
  minHeight?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções opcionais de validação de Evidência visual: vínculo esperado, tamanho máximo, dimensões mínimas e segredos conhecidos.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceValidation"></a>VisualEvidenceValidation

```ts signature
export type VisualEvidenceValidation =
  | {
      ok: true;
      metadata: VisualEvidenceMetadata;
      summary: VisualEvidenceSummary;
    }
  | { ok: false; reasons: VisualEvidenceRefusalReason[]; error: string };
```

Resultado da validação de Evidência visual: metadados normalizados e resumo quando válida, ou motivos ordenados e mensagem de erro quando recusada.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceSummary"></a>VisualEvidenceSummary

```ts signature
export interface VisualEvidenceSummary {
  version: 1;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
}
```

Resumo da Evidência visual validada com versão, vínculo, cenário e passos, resultados, dispositivo, formato, dimensões, bytes, checksum e papel `original`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="visualEvidenceChecksum"></a>visualEvidenceChecksum

```ts signature
export declare function visualEvidenceChecksum(bytes: Uint8Array): string;
```

Calcula o checksum SHA-256 em hexadecimal dos bytes da imagem.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="inspectImageBytes"></a>inspectImageBytes

```ts signature
export declare function inspectImageBytes(bytes: unknown): ImageInspection;
```

Lê assinatura e cabeçalho dos bytes informados para reconhecer PNG ou JPEG e obter dimensões reais, sem decodificar a imagem inteira. Retorna `{ ok: true, format, width, height }` ou `{ ok: false, error }` com mensagem genérica, sem lançar erros.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="ImageInspection"></a>ImageInspection

```ts signature
export type ImageInspection =
  | {
      ok: true;
      format: VisualEvidenceFormat;
      width: number;
      height: number;
    }
  | { ok: false; error: string };
```

Resultado de `inspectImageBytes`: formato e dimensões reais reconhecidos, ou erro de inspeção.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="createVisualEvidenceMetadata"></a>createVisualEvidenceMetadata

```ts signature
export declare function createVisualEvidenceMetadata(input: VisualEvidenceInput): VisualEvidenceMetadata;
```

Cria metadados de Evidência visual original a partir dos bytes e dos fatos do Run, inspecionando formato e dimensões reais e calculando tamanho e checksum SHA-256. Lança `Error` quando os bytes são inválidos, o formato não é permitido ou as dimensões ficam abaixo do mínimo de 320×240.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceDeviceRefusalReason"></a>VisualEvidenceDeviceRefusalReason

```ts signature
export type VisualEvidenceDeviceRefusalReason =
  | "missing-field"
  | "invalid-field";
```

Motivo de recusa de dispositivo: `missing-field` ou `invalid-field`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceDeviceNormalization"></a>VisualEvidenceDeviceNormalization

```ts signature
export interface VisualEvidenceDeviceNormalization {
  device: VisualEvidenceDevice | null;
  reasons: VisualEvidenceDeviceRefusalReason[];
}
```

Resultado da normalização de dispositivo: dispositivo válido ou `null`, com os motivos de recusa.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="normalizeVisualEvidenceDevice"></a>normalizeVisualEvidenceDevice

```ts signature
export declare function normalizeVisualEvidenceDevice(raw: unknown): VisualEvidenceDeviceNormalization;
```

Valida e normaliza `name`, `viewportWidth`, `viewportHeight` e `pixelRatio` opcional, exigindo nome não vazio e dimensões inteiras positivas. Nunca lança erros; retorna `device` e motivos `missing-field`/`invalid-field`.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="visualEvidenceDeviceMatches"></a>visualEvidenceDeviceMatches

```ts signature
export declare function visualEvidenceDeviceMatches(expected: VisualEvidenceDevice, actual: VisualEvidenceDevice): boolean;
```

Compara dois dispositivos normalizados por nome, largura, altura e `pixelRatio` (padrão 1), retornando `true` quando representam o mesmo viewport.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="summarizeVisualEvidence"></a>summarizeVisualEvidence

```ts signature
export declare function summarizeVisualEvidence(metadata: VisualEvidenceMetadata): VisualEvidenceSummary;
```

Projeta os metadados validados em um resumo copiando passos, dispositivo e demais campos públicos da Evidência visual.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="validateVisualEvidence"></a>validateVisualEvidence

```ts signature
export declare function validateVisualEvidence(input: {
    metadata?: unknown;
    bytes?: unknown;
}, options?: VisualEvidenceValidationOptions): VisualEvidenceValidation;
```

Valida deterministicamente metadados e bytes de Evidência visual: exige metadados e imagem presentes, campos preenchidos, versão 1, papel `original` sem marcas de derivado, formato suportado, bytes e checksum coerentes, dimensões reais iguais às declaradas e acima do mínimo, limite de tamanho, vínculo esperado e ausência de segredos. Devolve apenas motivos ordenados e mensagem de erro, sem ecoar o conteúdo recusado, e nunca lança exceções.

<details>
<summary>Detalhe: validateVisualEvidence</summary>

Motivos: `missing-metadata`, `missing-field`, `missing-image`, `invalid-field`, `derivative-not-original`, `unsupported-format`, `format-mismatch`, `invalid-image`, `size-exceeded`, `size-mismatch`, `dimensions-mismatch`, `dimensions-too-small`, `dimensions-too-large`, `checksum-mismatch`, `binding-mismatch`, `contract-mismatch`, `missing-capture`, `secret-detected`, `not-derived`, `derivation-mismatch`.

</details>

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceThumbnailMetadata"></a>VisualEvidenceThumbnailMetadata

```ts signature
export interface VisualEvidenceThumbnailMetadata {
  version: 1;
  kind: "thumbnail";
  role: "derived";
  original: false;
  derivedFrom: string;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
}
```

Metadados da Miniatura derivada: versão 1, `kind: "thumbnail"`, `role: "derived"`, `original: false`, `derivedFrom` com o checksum do original, formato, dimensões, bytes e checksum próprios.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceThumbnailInput"></a>VisualEvidenceThumbnailInput

```ts signature
export interface VisualEvidenceThumbnailInput {
  bytes: Uint8Array;
  originalChecksum: string;
}
```

Entrada de criação de Miniatura derivada: bytes da miniatura e checksum SHA-256 do original.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceThumbnailExpected"></a>VisualEvidenceThumbnailExpected

```ts signature
export interface VisualEvidenceThumbnailExpected {
  derivedFrom?: string;
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
}
```

Valores esperados opcionais para validação de Miniatura derivada: checksum do original e limites de largura, altura e bytes.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceThumbnailValidationOptions"></a>VisualEvidenceThumbnailValidationOptions

```ts signature
export interface VisualEvidenceThumbnailValidationOptions {
  expected?: VisualEvidenceThumbnailExpected | null;
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções de validação de Miniatura derivada: expectativas opcionais, limites de dimensão e bytes e segredos conhecidos.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceThumbnailValidation"></a>VisualEvidenceThumbnailValidation

```ts signature
export type VisualEvidenceThumbnailValidation =
  | { ok: true; metadata: VisualEvidenceThumbnailMetadata }
  | { ok: false; reasons: VisualEvidenceRefusalReason[]; error: string };
```

Resultado da validação de Miniatura derivada: metadados normalizados quando válida ou motivos ordenados e erro quando recusada.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="createVisualEvidenceThumbnailMetadata"></a>createVisualEvidenceThumbnailMetadata

```ts signature
export declare function createVisualEvidenceThumbnailMetadata(input: VisualEvidenceThumbnailInput): VisualEvidenceThumbnailMetadata;
```

Cria metadados de Miniatura derivada a partir dos bytes e do checksum do original, inspecionando formato e dimensões reais e calculando checksum e tamanho. Lança `Error` quando bytes estão ausentes, a imagem é inválida ou o formato não é suportado.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="validateVisualEvidenceThumbnail"></a>validateVisualEvidenceThumbnail

```ts signature
export declare function validateVisualEvidenceThumbnail(input: {
    metadata?: unknown;
    bytes?: unknown;
}, options?: VisualEvidenceThumbnailValidationOptions): VisualEvidenceThumbnailValidation;
```

Valida metadados e bytes de Miniatura derivada: exige `kind: "thumbnail"`, papel derivado, `original: false`, `derivedFrom` no formato SHA-256, dimensões dentro dos limites de 280×210, bytes dentro de 2 MiB, formato suportado, checksum e tamanho coerentes, `derivedFrom` esperado e ausência de segredos. Retorna apenas motivos ordenados, sem lançar erros.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceLineView"></a>VisualEvidenceLineView

```ts signature
export interface VisualEvidenceLineView {
  id?: string;
  width?: unknown;
  height?: unknown;
  scenario?: unknown;
  device?: unknown;
  format?: unknown;
  bytes?: unknown;
  checksum?: unknown;
  baseRef?: unknown;
  baseCommit?: unknown;
  evaluatedCommit?: unknown;
  role?: unknown;
  kind?: unknown;
  original?: unknown;
  derivedFrom?: unknown;
  derivatives?: unknown;
}
```

Visão parcial e tolerante usada para formatar linhas de Evidência visual original ou derivada; todos os campos são opcionais.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="formatVisualEvidenceLine"></a>formatVisualEvidenceLine

```ts signature
export declare function formatVisualEvidenceLine(evidence: VisualEvidenceLineView): string;
```

Formata uma Evidência visual em uma linha legível com papel, dimensões, formato, cenário, dispositivo/viewport, checksum, base e commit avaliado, usando `?` ou `—` para valores ausentes.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="formatVisualEvidenceDerivativeLine"></a>formatVisualEvidenceDerivativeLine

```ts signature
export declare function formatVisualEvidenceDerivativeLine(evidence: VisualEvidenceLineView): string;
```

Formata uma Miniatura derivada ou derivado em uma linha que destaca `derivada (não original)`, tipo, dimensões, formato, checksum e checksum do original.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)
