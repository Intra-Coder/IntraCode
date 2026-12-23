# Referência aprovada

Exports públicos de `@software-factory/core` para [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada).

## <a id="APPROVED_REFERENCE_ARTIFACT_KIND"></a>APPROVED_REFERENCE_ARTIFACT_KIND

```ts signature
export declare const APPROVED_REFERENCE_ARTIFACT_KIND: "approved-reference";
```

Tipo canônico do artefato de Referência aprovada: `"approved-reference"`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_VERSION"></a>APPROVED_REFERENCE_VERSION

```ts signature
export declare const APPROVED_REFERENCE_VERSION: 1;
```

Versão do contrato de Referência aprovada: `1`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_SOURCE_KINDS"></a>APPROVED_REFERENCE_SOURCE_KINDS

```ts signature
export declare const APPROVED_REFERENCE_SOURCE_KINDS: readonly ["prototype", "design-system"];
```

Lista fechada das origens de Referência aprovada: `prototype` e `design-system`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceSourceKind"></a>ApprovedReferenceSourceKind

```ts signature
export type ApprovedReferenceSourceKind =
  (typeof APPROVED_REFERENCE_SOURCE_KINDS)[number];
```

União literal das origens de Referência aprovada derivada de `APPROVED_REFERENCE_SOURCE_KINDS`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_ALLOWED_FORMATS"></a>APPROVED_REFERENCE_ALLOWED_FORMATS

```ts signature
export declare const APPROVED_REFERENCE_ALLOWED_FORMATS: readonly ["image/png", "image/jpeg"];
```

Formatos de imagem aceitos para Referência aprovada: `image/png` e `image/jpeg`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceFormat"></a>ApprovedReferenceFormat

```ts signature
export type ApprovedReferenceFormat = VisualEvidenceFormat;
```

Formato de imagem da Referência aprovada, igual ao formato de Evidência visual (`image/png` ou `image/jpeg`).

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_MAX_BYTES"></a>APPROVED_REFERENCE_MAX_BYTES

```ts signature
export declare const APPROVED_REFERENCE_MAX_BYTES: number;
```

Limite padrão de bytes da imagem de Referência aprovada: 10 MiB (10485760 bytes).

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_MIN_WIDTH"></a>APPROVED_REFERENCE_MIN_WIDTH

```ts signature
export declare const APPROVED_REFERENCE_MIN_WIDTH: 320;
```

Largura mínima em pixels da imagem de Referência aprovada: 320.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_MIN_HEIGHT"></a>APPROVED_REFERENCE_MIN_HEIGHT

```ts signature
export declare const APPROVED_REFERENCE_MIN_HEIGHT: 240;
```

Altura mínima em pixels da imagem de Referência aprovada: 240.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="APPROVED_REFERENCE_REFUSAL_REASONS"></a>APPROVED_REFERENCE_REFUSAL_REASONS

```ts signature
export declare const APPROVED_REFERENCE_REFUSAL_REASONS: readonly ["missing-metadata", "missing-field", "missing-image", "invalid-field", "unsupported-format", "format-mismatch", "invalid-image", "size-exceeded", "size-mismatch", "dimensions-mismatch", "dimensions-too-small", "checksum-mismatch", "project-mismatch", "secret-detected"];
```

Lista ordenada e fechada de motivos de recusa na validação de Referência aprovada: metadados ou imagem ausentes, campos inválidos ou faltantes, formato não suportado ou divergente, imagem inválida, tamanho ou dimensões divergentes ou insuficientes, checksum divergente, projeto divergente e segredo detectado.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceRefusalReason"></a>ApprovedReferenceRefusalReason

```ts signature
export type ApprovedReferenceRefusalReason =
  (typeof APPROVED_REFERENCE_REFUSAL_REASONS)[number];
```

União literal dos motivos de recusa de Referência aprovada derivada de `APPROVED_REFERENCE_REFUSAL_REASONS`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceDevice"></a>ApprovedReferenceDevice

```ts signature
export interface ApprovedReferenceDevice {
  name: string;
  viewportWidth: number;
  viewportHeight: number;
  pixelRatio?: number;
}
```

Dispositivo e viewport da Referência aprovada: `name`, `viewportWidth`, `viewportHeight` e `pixelRatio` opcional.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceMetadata"></a>ApprovedReferenceMetadata

```ts signature
export interface ApprovedReferenceMetadata {
  version: 1;
  projectId: string;
  scenario: string;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  device: ApprovedReferenceDevice;
  format: ApprovedReferenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
}
```

Metadados completos da Referência aprovada: versão, projeto, cenário, origem e tipo de origem, dispositivo/viewport, formato, dimensões reais, bytes e checksum SHA-256.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceInput"></a>ApprovedReferenceInput

```ts signature
export interface ApprovedReferenceInput {
  bytes: Uint8Array;
  projectId: string;
  scenario: string;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  device: ApprovedReferenceDevice;
}
```

Entrada de criação de Referência aprovada: bytes originais, projeto, cenário, origem, tipo de origem e dispositivo/viewport.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceValidationOptions"></a>ApprovedReferenceValidationOptions

```ts signature
export interface ApprovedReferenceValidationOptions {
  expectedProjectId?: string | null;
  maxBytes?: number;
  minWidth?: number;
  minHeight?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções opcionais de validação de Referência aprovada: projeto esperado, tamanho máximo, dimensões mínimas e segredos conhecidos.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceValidation"></a>ApprovedReferenceValidation

```ts signature
export type ApprovedReferenceValidation =
  | { ok: true; metadata: ApprovedReferenceMetadata }
  | {
      ok: false;
      reasons: ApprovedReferenceRefusalReason[];
      error: string;
    };
```

Resultado da validação de Referência aprovada: metadados normalizados quando válida ou motivos ordenados e mensagem de erro quando recusada.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="createApprovedReferenceMetadata"></a>createApprovedReferenceMetadata

```ts signature
export declare function createApprovedReferenceMetadata(input: ApprovedReferenceInput): ApprovedReferenceMetadata;
```

Cria metadados de Referência aprovada a partir dos bytes originais, inspecionando o formato e as dimensões reais para calcular tamanho e checksum SHA-256. Lança erro quando os bytes estão ausentes, a imagem é inválida ou o formato não é permitido.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="validateApprovedReference"></a>validateApprovedReference

```ts signature
export declare function validateApprovedReference(input: {
    metadata?: unknown;
    bytes?: unknown;
}, options?: ApprovedReferenceValidationOptions): ApprovedReferenceValidation;
```

Valida deterministicamente metadados e bytes de Referência aprovada: exige campos completos e válidos, inspeciona a assinatura e o cabeçalho da imagem, compara formato, dimensões, tamanho e checksum, aplica os limites configuráveis, recusa segredos e projeto divergente. Devolve apenas motivos ordenados e mensagem de erro, sem ecoar o conteúdo recusado, e nunca lança exceções.

<details>
<summary>Detalhe: validateApprovedReference</summary>

Ordem canônica dos motivos em `APPROVED_REFERENCE_REFUSAL_REASONS`: `missing-metadata`, `missing-field`, `missing-image`, `invalid-field`, `unsupported-format`, `format-mismatch`, `invalid-image`, `size-exceeded`, `size-mismatch`, `dimensions-mismatch`, `dimensions-too-small`, `checksum-mismatch`, `project-mismatch`, `secret-detected`. Metadados declarados de imagem derivada ou reduzida são recusados pelas mesmas regras de dimensão e formato.

</details>

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceLineView"></a>ApprovedReferenceLineView

```ts signature
export interface ApprovedReferenceLineView {
  id?: string;
  referenceVersion?: unknown;
  projectId?: unknown;
  scenario?: unknown;
  source?: unknown;
  sourceKind?: unknown;
  device?: unknown;
  format?: unknown;
  width?: unknown;
  height?: unknown;
  bytes?: unknown;
  checksum?: unknown;
}
```

Visão parcial e tolerante de uma Referência aprovada usada para formatar uma linha legível; todos os campos são opcionais e desconhecidos.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="formatApprovedReferenceLine"></a>formatApprovedReferenceLine

```ts signature
export declare function formatApprovedReferenceLine(reference: ApprovedReferenceLineView): string;
```

Formata uma Referência aprovada em uma linha de texto com versão, projeto, cenário, origem, dispositivo/viewport, dimensões, formato, bytes e checksum, usando `—` ou `?` para valores ausentes.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)
