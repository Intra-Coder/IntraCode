# Evidências visuais no store

Exports públicos de `@software-factory/store` para [Evidência visual](../../learn/visual-evidence.md#evidencia-visual) e [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada).

## <a id="VisualEvidenceRecord"></a>VisualEvidenceRecord

```ts signature
export interface VisualEvidenceRecord extends VisualEvidenceMetadata {
  id: string;
  projectId: string;
  createdAt: string;
  derivatives?: VisualEvidenceDerivativeRecord[];
}
```

Registro persistido de Evidência visual original: metadados validados, id, projeto, instante de criação e derivados opcionais.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceOriginalRecord"></a>VisualEvidenceOriginalRecord

```ts signature
export interface VisualEvidenceOriginalRecord {
  record: VisualEvidenceRecord;
  bytes: Buffer;
}
```

Registro de Evidência visual original junto aos bytes originais (`Buffer`) para leitura e validação.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualEvidenceDerivativeRecord"></a>VisualEvidenceDerivativeRecord

```ts signature
export interface VisualEvidenceDerivativeRecord
  extends VisualEvidenceThumbnailMetadata {
  id: string;
  evidenceId: string;
  runId: string;
  projectId: string;
  createdAt: string;
}
```

Registro persistido de derivado de Evidência visual (miniatura): metadados derivados, id, evidência de origem, Run, projeto e instante de criação.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)

## <a id="VisualEvidenceDerivativeContent"></a>VisualEvidenceDerivativeContent

```ts signature
export interface VisualEvidenceDerivativeContent {
  record: VisualEvidenceDerivativeRecord;
  bytes: Buffer;
}
```

Registro de derivado junto aos bytes (`Buffer`) da miniatura gerada sob demanda.

**Learn:** [Miniatura derivada](../../learn/visual-evidence.md#miniatura-derivada)
