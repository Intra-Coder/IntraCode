# Retenção e Política de retenção

Exports públicos de `@software-factory/core` para [Retenção](../../learn/retention.md#retencao) e [Política de retenção](../../learn/retention.md#politica-de-retencao).

## <a id="RETENTION_ITEM_KINDS"></a>RETENTION_ITEM_KINDS

```ts signature
export declare const RETENTION_ITEM_KINDS: readonly ["artifact", "recovery-copy", "run-result", "recovery-area"];
```

Lista fechada dos quatro tipos de item sujeitos à Retenção: `artifact`, `recovery-copy`, `run-result` e `recovery-area`.

**Learn:** [Retenção](../../learn/retention.md#retencao), [Política de retenção](../../learn/retention.md#politica-de-retencao)

## <a id="RetentionItemKind"></a>RetentionItemKind

```ts signature
export type RetentionItemKind = (typeof RETENTION_ITEM_KINDS)[number];
```

União literal dos tipos de item de retenção derivada de `RETENTION_ITEM_KINDS`.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionPolicy"></a>RetentionPolicy

```ts signature
export interface RetentionPolicy {
  ttlSeconds: Record<RetentionItemKind, number>;
}
```

Política de retenção com `ttlSeconds` por tipo de item (`artifact`, `recovery-copy`, `run-result` e `recovery-area`), em segundos.

**Learn:** [Política de retenção](../../learn/retention.md#politica-de-retencao)

## <a id="DEFAULT_RETENTION_POLICY"></a>DEFAULT_RETENTION_POLICY

```ts signature
export declare const DEFAULT_RETENTION_POLICY: RetentionPolicy;
```

Política de retenção padrão: 30 dias para `artifact`, 14 dias para `recovery-copy`, 30 dias para `run-result` e 7 dias para `recovery-area`.

**Learn:** [Política de retenção](../../learn/retention.md#politica-de-retencao)

## <a id="validateRetentionPolicy"></a>validateRetentionPolicy

```ts signature
export declare function validateRetentionPolicy(policy: Record<string, unknown>): string[];
```

Valida a política do projeto quando ela contém `retention`, exigindo `ttlSeconds` com chaves conhecidas e valores finitos e não negativos. Política sem a chave `retention` é aceita sem erros. Retorna a lista de erros legíveis, sem lançar exceções.

**Learn:** [Política de retenção](../../learn/retention.md#politica-de-retencao)

## <a id="resolveRetentionPolicy"></a>resolveRetentionPolicy

```ts signature
export declare function resolveRetentionPolicy(policy: unknown): RetentionPolicy;
```

Resolve a política efetiva de retenção a partir da política do projeto, partindo dos padrões e aplicando apenas os prazos válidos configurados em `retention.ttlSeconds`. Nunca lança erros.

**Learn:** [Política de retenção](../../learn/retention.md#politica-de-retencao)

## <a id="RetentionExpiry"></a>RetentionExpiry

```ts signature
export interface RetentionExpiry {
  kind: RetentionItemKind;
  ageSeconds: number | null;
  ttlSeconds: number;
  expiresAt: string | null;
  expired: boolean;
}
```

Resultado da expiração de um item: tipo, idade em segundos (ou `null` quando `createdAt` está ausente ou inválido), prazo em segundos, instante de expiração e indicador `expired`.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="retentionItemExpiry"></a>retentionItemExpiry

```ts signature
export declare function retentionItemExpiry(item: {
    kind: RetentionItemKind;
    createdAt?: string | null;
}, policy: Pick<RetentionPolicy, "ttlSeconds">, now?: Date | string): RetentionExpiry;
```

Calcula idade, prazo, `expiresAt` e `expired` de um item de retenção contra a política no instante `now` (padrão: agora). Sem `createdAt` válido a idade e a expiração ficam `null` e `expired` é falso; TTL inválido na política vale zero.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionLifecycle"></a>RetentionLifecycle

```ts signature
export type RetentionLifecycle =
  | "active"
  | "in-review"
  | "in-integration"
  | "accepted"
  | "terminal"
  | "unknown";
```

Ciclo de vida considerado na avaliação de retenção: `active`, `in-review`, `in-integration`, `accepted`, `terminal` ou `unknown`.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionItemFacts"></a>RetentionItemFacts

```ts signature
export interface RetentionItemFacts {
  id: string;
  kind: RetentionItemKind;
  runId: string | null;
  owner: "factory" | "unknown";
  shared?: boolean;
  createdAt?: string | null;
  activeConsumers?: number;
  lifecycle?: RetentionLifecycle;
  deliveryPersisted: boolean;
  changesPresent?: boolean;
  approximateBytes?: number;
  path?: string | null;
}
```

Fatos de um item candidato à avaliação de retenção: identidade, tipo, Run, dono, compartilhamento, criação, consumidores, ciclo de vida, persistência da entrega, alterações locais, bytes aproximados e caminho.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionStatus"></a>RetentionStatus

```ts signature
export type RetentionStatus =
  | "retained"
  | "protected"
  | "expirable"
  | "deferred";
```

Classificação do item de retenção: `retained` dentro do prazo, `protected` quando protegido, `expirable` quando expirou e pode virar candidato de Limpeza, ou `deferred` quando expirou mas falta prova de Limpeza.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionEvaluation"></a>RetentionEvaluation

```ts signature
export interface RetentionEvaluation {
  id: string;
  kind: RetentionItemKind;
  runId: string | null;
  owner: "factory" | "unknown";
  shared: boolean;
  createdAt: string | null;
  approximateBytes: number;
  ageSeconds: number | null;
  ttlSeconds: number;
  expiresAt: string | null;
  expired: boolean;
  lifecycle: RetentionLifecycle;
  protected: boolean;
  protectedReasons: string[];
  cleanupCandidate: boolean;
  cleanupAllowed: boolean;
  cleanupReasons: string[];
  reasons: string[];
  status: RetentionStatus;
  reason: string;
}
```

Avaliação completa de um item de retenção, com prazo, idade, expiração, ciclo de vida, proteção e motivos, candidatura e permissão de Limpeza, bytes aproximados, status e motivo principal.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="evaluateRetentionItem"></a>evaluateRetentionItem

```ts signature
export declare function evaluateRetentionItem(facts: RetentionItemFacts, policy: Pick<RetentionPolicy, "ttlSeconds">, options?: {
    now?: Date | string;
}): RetentionEvaluation;
```

Classifica um item contra a política de retenção no instante informado. Aplica as proteções de dono, recurso compartilhado, ciclo de vida e entrega aceita; quando o prazo expira, só marca o item como candidato de Limpeza (`expirable`) se as provas de propriedade, zero consumidores, entrega persistida e ausência de alterações locais forem atendidas, caso contrário retorna `deferred` com os motivos.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="RetentionPlan"></a>RetentionPlan

```ts signature
export interface RetentionPlan {
  generatedAt: string;
  policy: RetentionPolicy;
  items: RetentionEvaluation[];
  retained: RetentionEvaluation[];
  protected: RetentionEvaluation[];
  expirable: RetentionEvaluation[];
  deferred: RetentionEvaluation[];
  candidates: RetentionEvaluation[];
}
```

Plano de retenção produzido para uma lista de itens: instante de geração, política, avaliações e grupos de itens retidos, protegidos, expiráveis, adiados e candidatos de Limpeza.

**Learn:** [Retenção](../../learn/retention.md#retencao)

## <a id="planRetention"></a>planRetention

```ts signature
export declare function planRetention(items: readonly RetentionItemFacts[], policy: RetentionPolicy, options?: {
    now?: Date | string;
}): RetentionPlan;
```

Avalia uma lista de itens contra a política de retenção no instante informado e agrupa os resultados em `retained`, `protected`, `expirable`, `deferred` e `candidates`, preservando a ordem de entrada.

**Learn:** [Retenção](../../learn/retention.md#retencao)
