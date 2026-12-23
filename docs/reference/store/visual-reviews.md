# Revisões visuais no store

Exports públicos de `@software-factory/store` para [Revisão visual](../../learn/visual-evidence.md#revisao-visual) e [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual).

## <a id="RunVisualReviewStatus"></a>RunVisualReviewStatus

```ts signature
export type RunVisualReviewStatus =
  | "scheduled"
  | "approved"
  | "findings"
  | "invalid"
  | "environment-failure"
  | "failed";
```

Estados persistidos de uma Revisão visual: `scheduled`, `approved`, `findings`, `invalid`, `environment-failure` e `failed`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="RunVisualReviewRecord"></a>RunVisualReviewRecord

```ts signature
export interface RunVisualReviewRecord {
  id: string;
  reviewRunId: string;
  sourceRunId: string;
  projectId: string;
  status: RunVisualReviewStatus;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity | null;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: "approved" | "findings" | null;
  findings: VisualReviewFinding[];
  bindingChecksum: string | null;
  artifactChecksum: string | null;
  rejectionReasons: string[];
  failure: Record<string, unknown> | null;
  validity: VisualReviewValidityState;
  staleReason: VisualReviewStaleReason | null;
  staleDetails: Record<string, unknown>;
  invalidatedAt: string | null;
  invalidatedByCommit: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Registro persistido de Revisão visual de um Run: execução e Run fonte, projeto, status, vínculo, identidade do revisor, referências, capturas, verificações, veredito, achados, checksums, motivos de recusa, falha, validade e motivo de obsolescência, dados de invalidação e timestamps.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual), [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="StoredVisualReviewValidation"></a>StoredVisualReviewValidation

```ts signature
export type StoredVisualReviewValidation =
  | StoredVisualReviewSuccess
  | StoredVisualReviewFailure;
```

Resultado da validação de uma Revisão visual armazenada: sucesso com registro, artefato, resumo, checksum e produtores, ou falha com registro opcional, motivos, erro, checksum, revisor e produtores.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="validateStoredVisualReviewForRun"></a>validateStoredVisualReviewForRun

```ts signature
type __PoolClient = Parameters<typeof import("@software-factory/store").validateStoredVisualReviewForRun>[0];
type __VisualSourceRow = Parameters<typeof import("@software-factory/store").validateStoredVisualReviewForRun>[1];
export declare function validateStoredVisualReviewForRun(client: __PoolClient, runRow: __VisualSourceRow, sourceRow: __VisualSourceRow, result: unknown, input: {
  producers: ReviewIdentity[];
  expectedReviewer: Partial<Pick<ReviewIdentity, "runId" | "runnerId" | "harness" | "agent">>;
}): Promise<StoredVisualReviewValidation>;
```

Valida, dentro de uma transação, a Revisão visual armazenada para um Run de revisão e seu Run fonte: lê o registro e o artefato persistido, revalida o JSON contra contrato de captura, capturas e referências originais do projeto, aplica vínculo esperado, produtores e revisor esperado, compara o resumo presente no resultado do Run e verifica coerência de Run/base/commit e checksums. Retorna sucesso com registro, artefato, resumo, checksum e produtores, ou falha com motivos ordenados, erro, checksum, revisor e produtores; erros de banco podem propagar.

<details>
<summary>Detalhe: validateStoredVisualReviewForRun</summary>

A falha por registro ou artefato ausente retorna motivo `missing`; divergências de vínculo, identidade, independência, contrato, referências, capturas e checksum são reportadas na ordem canônica de `VISUAL_REVIEW_REFUSAL_REASONS`.

</details>

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)
