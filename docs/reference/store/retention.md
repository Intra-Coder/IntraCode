# Retenção no store

Exports públicos de `@software-factory/store` para [Retenção](../../learn/retention.md#retencao) e [Política de retenção](../../learn/retention.md#politica-de-retencao).

## <a id="RetentionCleanupRecord"></a>RetentionCleanupRecord

```ts signature
export interface RetentionCleanupRecord {
  id: string;
  itemKind: RetentionItemKind;
  itemId: string;
  projectId: string | null;
  runId: string | null;
  runnerId: string | null;
  reason: string;
  freedBytes: number;
  details: Record<string, unknown>;
  cleanedAt: string;
}
```

Registro persistido de uma Limpeza de retenção: id, tipo e id do item, projeto, Run e Runner opcionais, motivo, bytes liberados, detalhes, instante da limpeza.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionLocalItemRecord"></a>RetentionLocalItemRecord

```ts signature
export interface RetentionLocalItemRecord {
  runnerId: string;
  itemId: string;
  itemKind: RetentionItemKind;
  projectId: string | null;
  runId: string | null;
  owner: "factory" | "unknown";
  shared: boolean;
  status: string;
  expired: boolean;
  protected: boolean;
  approximateBytes: number;
  freedBytes: number;
  ttlSeconds: number | null;
  ageSeconds: number | null;
  createdAt: string | null;
  reasons: string[];
  reportedAt: string;
}
```

Item local de retenção relatado por um Runner: Runner, item, tipo, projeto e Run opcionais, dono, compartilhamento, status, expiração, proteção, bytes aproximados e liberados, TTL, idade, criação, motivos e instante do relato.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionArtifactRecord"></a>RetentionArtifactRecord

```ts signature
export interface RetentionArtifactRecord {
  id: string;
  runId: string;
  projectId: string;
  kind: string;
  checksum: string | null;
  createdAt: string;
  bytes: number;
  verified: boolean;
}
```

Registro de artefato avaliado pela retenção: id, Run, projeto, tipo, checksum opcional, criação, bytes e indicador de verificação.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionGrantEventRecord"></a>RetentionGrantEventRecord

```ts signature
export interface RetentionGrantEventRecord {
  runId: string;
  type: string;
  data: Record<string, unknown>;
  createdAt: string;
}
```

Evento de retenção vinculado a um Run: Run, tipo, dados e instante de criação.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionLocalReportItemInput"></a>RetentionLocalReportItemInput

```ts signature
export interface RetentionLocalReportItemInput {
  itemId: string;
  itemKind: RetentionItemKind;
  projectId?: string | null;
  runId?: string | null;
  owner?: "factory" | "unknown";
  shared?: boolean;
  status: string;
  expired: boolean;
  protected: boolean;
  approximateBytes?: number;
  freedBytes?: number;
  ttlSeconds?: number | null;
  ageSeconds?: number | null;
  createdAt?: string | null;
  reasons?: string[];
  reason?: string | null;
}
```

Entrada de relato local de item de retenção por Runner: identidade e tipo do item, projeto e Run opcionais, dono, compartilhamento, status, expiração, proteção, bytes, TTL, idade, criação, motivos e motivo, com padrões para campos opcionais.

**Learn:** [Retenção](../../learn/retention.md#retencao), [Política de retenção](../../learn/retention.md#politica-de-retencao)
