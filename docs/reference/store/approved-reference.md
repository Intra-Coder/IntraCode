# Referências aprovadas no store

Exports públicos de `@software-factory/store` para [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada).

## <a id="ApprovedReferenceRecord"></a>ApprovedReferenceRecord

```ts signature
export interface ApprovedReferenceRecord extends ApprovedReferenceMetadata {
  id: string;
  referenceVersion: number;
  createdAt: string;
}
```

Registro persistido de Referência aprovada: metadados de imagem e origem, id, `referenceVersion` monotônica por cenário/dispositivo e instante de criação.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceOriginalRecord"></a>ApprovedReferenceOriginalRecord

```ts signature
export interface ApprovedReferenceOriginalRecord {
  record: ApprovedReferenceRecord;
  bytes: Buffer;
}
```

Registro de Referência aprovada junto aos bytes originais (`Buffer`) usados para recuperação e validação.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="ApprovedReferenceListFilter"></a>ApprovedReferenceListFilter

```ts signature
export interface ApprovedReferenceListFilter {
  projectId: string;
  scenario?: string;
  deviceName?: string;
  viewportWidth?: number;
  viewportHeight?: number;
}
```

Filtro de listagem de Referências aprovadas: projeto obrigatório e cenário, nome do dispositivo, largura e altura de viewport opcionais.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)
