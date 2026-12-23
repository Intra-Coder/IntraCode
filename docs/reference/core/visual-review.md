# Revisão visual

Exports públicos de `@software-factory/core` para [Revisão visual](../../learn/visual-evidence.md#revisao-visual), [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual) e [Rework visual](../../learn/visual-evidence.md#rework-visual).

## <a id="VISUAL_REVIEW_ARTIFACT_KIND"></a>VISUAL_REVIEW_ARTIFACT_KIND

```ts signature
export declare const VISUAL_REVIEW_ARTIFACT_KIND: "visual-review";
```

Tipo canônico do artefato de Revisão visual: `"visual-review"`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VISUAL_REVIEW_VERSION"></a>VISUAL_REVIEW_VERSION

```ts signature
export declare const VISUAL_REVIEW_VERSION: 1;
```

Versão do artefato de Revisão visual: `1`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VISUAL_REVIEW_VALIDITY_STATES"></a>VISUAL_REVIEW_VALIDITY_STATES

```ts signature
export declare const VISUAL_REVIEW_VALIDITY_STATES: readonly ["current", "stale"];
```

Estados de validade de uma Revisão visual: `current` e `stale`.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewValidityState"></a>VisualReviewValidityState

```ts signature
export type VisualReviewValidityState =
  (typeof VISUAL_REVIEW_VALIDITY_STATES)[number];
```

União literal dos estados de validade derivada de `VISUAL_REVIEW_VALIDITY_STATES`.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VISUAL_REVIEW_STALE_REASONS"></a>VISUAL_REVIEW_STALE_REASONS

```ts signature
export declare const VISUAL_REVIEW_STALE_REASONS: readonly ["base-advanced", "base-ref-mismatch", "evaluated-commit-mismatch", "reference-version-changed"];
```

Motivos ordenados de obsolescência: `base-advanced`, `base-ref-mismatch`, `evaluated-commit-mismatch` e `reference-version-changed`.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewStaleReason"></a>VisualReviewStaleReason

```ts signature
export type VisualReviewStaleReason =
  (typeof VISUAL_REVIEW_STALE_REASONS)[number];
```

União literal dos motivos de obsolescência derivada de `VISUAL_REVIEW_STALE_REASONS`.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VISUAL_REVIEW_REQUIRED_CHECKS"></a>VISUAL_REVIEW_REQUIRED_CHECKS

```ts signature
export declare const VISUAL_REVIEW_REQUIRED_CHECKS: readonly ["format", "dimensions", "checksum", "binding"];
```

Verificações determinísticas obrigatórias por captura: `format`, `dimensions`, `checksum` e `binding`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewCheckKind"></a>VisualReviewCheckKind

```ts signature
export type VisualReviewCheckKind =
  (typeof VISUAL_REVIEW_REQUIRED_CHECKS)[number];
```

União literal das verificações obrigatórias derivada de `VISUAL_REVIEW_REQUIRED_CHECKS`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VISUAL_REVIEW_BLOCKING_SEVERITIES"></a>VISUAL_REVIEW_BLOCKING_SEVERITIES

```ts signature
export declare const VISUAL_REVIEW_BLOCKING_SEVERITIES: readonly ["critical", "high"];
```

Severidades que bloqueiam aprovação de uma Revisão visual: `critical` e `high`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VISUAL_REVIEW_REFUSAL_REASONS"></a>VISUAL_REVIEW_REFUSAL_REASONS

```ts signature
export declare const VISUAL_REVIEW_REFUSAL_REASONS: readonly ["missing", "invalid", "missing-binding", "binding-mismatch", "evaluated-commit-mismatch", "base-mismatch", "identity-invalid", "reviewer-run-mismatch", "reviewer-identity-mismatch", "identity-not-independent", "self-approval", "reference-missing", "reference-mismatch", "missing-capture", "invalid-capture", "coverage-incomplete", "missing-metadata", "missing-field", "invalid-field", "missing-image", "invalid-image", "derivative-not-original", "unsupported-format", "format-mismatch", "contract-mismatch", "size-exceeded", "size-mismatch", "dimensions-mismatch", "dimensions-too-small", "checksum-mismatch", "checks-missing", "checks-failed", "checks-mismatch", "findings-missing", "findings-invalid", "blocking-finding", "binding-checksum-mismatch", "secret-detected"];
```

Lista fechada e ordenada dos motivos de recusa de Revisão visual e decisão visual: estrutura ou vínculo ausente/inválido, divergência de base, commit avaliado ou checksum, identidade de revisor inválida, não independente ou autoaprovação, referência ou captura ausente/inválida/divergente, cobertura incompleta, problemas de imagem ou derivado, verificações ausentes/falhas/divergentes, achados ausentes/inválidos ou bloqueantes e segredo detectado.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewRefusalReason"></a>VisualReviewRefusalReason

```ts signature
export type VisualReviewRefusalReason =
  (typeof VISUAL_REVIEW_REFUSAL_REASONS)[number];
```

União literal dos motivos de recusa derivada de `VISUAL_REVIEW_REFUSAL_REASONS`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewReference"></a>VisualReviewReference

```ts signature
export interface VisualReviewReference {
  referenceId: string;
  referenceVersion: number;
  projectId: string;
  scenario: string;
  device: VisualEvidenceDevice;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  format: ApprovedReferenceFormat;
  width: number;
  height: number;
  checksum: string;
}
```

Referência usada pela Revisão visual: identidade, versão e projeto da Referência aprovada, cenário, dispositivo, origem, tipo de origem, formato, dimensões e checksum.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="VisualReviewCapture"></a>VisualReviewCapture

```ts signature
export interface VisualReviewCapture {
  evidenceId: string;
  runId: string;
  scenario: string;
  device: VisualEvidenceDevice;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  referenceId: string;
  referenceVersion: number;
  referenceChecksum: string;
}
```

Captura original examinada pela Revisão visual: identidade da Evidência visual e do Run, cenário, dispositivo, passos, resultados esperado e observado, formato, dimensões, bytes e checksum, vínculo de base/commit e referência/versão/checksum usados.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualReviewCheck"></a>VisualReviewCheck

```ts signature
export interface VisualReviewCheck {
  kind: VisualReviewCheckKind;
  scenario: string;
  device: VisualEvidenceDevice;
  checksum: string;
  status: "passed" | "failed";
  detail: string;
}
```

Verificação determinística da Revisão visual para um cenário/dispositivo e checksum de captura: tipo, cenário, dispositivo, checksum, status `passed` ou `failed` e detalhe.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewFinding"></a>VisualReviewFinding

```ts signature
export interface VisualReviewFinding {
  severity: ReviewSeverity;
  referenceId: string;
  referenceVersion: number;
  referenceChecksum?: string;
  device: VisualEvidenceDevice;
  scenario: string;
  deviation: string;
  evidence: string;
}
```

Achado da Revisão visual: severidade, referência/versão/checksum opcional, dispositivo, cenário, desvio observado e evidência textual.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewDecision"></a>VisualReviewDecision

```ts signature
export interface VisualReviewDecision {
  verdict: ReviewVerdict;
  findings: VisualReviewFinding[];
}
```

Decisão visual validada com veredito `approved` ou `findings` e a lista de achados visuais.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewArtifact"></a>VisualReviewArtifact

```ts signature
export interface VisualReviewArtifact {
  version: 1;
  kind: "visual-review";
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findings: VisualReviewFinding[];
  bindingChecksum: string;
}
```

Artefato de Revisão visual v1 vinculado ao Run fonte, base, commit avaliado, identidade do revisor, referências, capturas originais, verificações, veredito, achados e checksum canônico de vínculo.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewInput"></a>VisualReviewInput

```ts signature
export interface VisualReviewInput {
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findings?: VisualReviewFinding[];
}
```

Entrada de criação da Revisão visual: vínculo do Run e commits, identidade do revisor, referências, capturas, verificações, veredito e achados opcionais.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewSummary"></a>VisualReviewSummary

```ts signature
export interface VisualReviewSummary {
  version: 1;
  kind: "visual-review";
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reviewer: ReviewIdentity;
  references: VisualReviewReference[];
  captures: VisualReviewCapture[];
  checks: VisualReviewCheck[];
  verdict: ReviewVerdict;
  findingsCount: number;
  findings: VisualReviewFinding[];
  bindingChecksum: string;
}
```

Resumo da Revisão visual com metadados do artefato, contagem de achados, achados, veredito e checksum de vínculo.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewExpectedBinding"></a>VisualReviewExpectedBinding

```ts signature
export interface VisualReviewExpectedBinding {
  sourceRunId?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
}
```

Vínculo esperado opcional do artefato de Revisão visual: Run fonte, ref e commit de base e commit avaliado.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewExpectedReference"></a>VisualReviewExpectedReference

```ts signature
export interface VisualReviewExpectedReference extends VisualReviewReference {
  bytes?: Uint8Array;
}
```

Referência esperada pela validação, acrescentando os bytes originais opcionais aos metadados de `VisualReviewReference`.

**Learn:** [Referência aprovada](../../learn/visual-evidence.md#referencia-aprovada)

## <a id="VisualReviewPersistedEvidence"></a>VisualReviewPersistedEvidence

```ts signature
export interface VisualReviewPersistedEvidence {
  id: string;
  metadata: VisualEvidenceMetadata;
  bytes?: Uint8Array;
}
```

Evidência visual persistida consultada na validação: identificador, metadados normalizados e bytes originais opcionais.

**Learn:** [Evidência visual](../../learn/visual-evidence.md#evidencia-visual)

## <a id="VisualReviewValidationContext"></a>VisualReviewValidationContext

```ts signature
export interface VisualReviewValidationContext {
  expectedBinding?: VisualReviewExpectedBinding;
  projectId?: string | null;
  captureContract?: VisualCaptureContract;
  expectedReferences?: readonly VisualReviewExpectedReference[];
  persistedEvidence?: readonly VisualReviewPersistedEvidence[];
  producers?: readonly ReviewIdentity[];
  expectedReviewer?: Partial<
    Pick<ReviewIdentity, "runId" | "runnerId" | "harness" | "agent">
  >;
  requiredChecks?: readonly VisualReviewCheckKind[];
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Contexto de validação de Revisão visual: vínculo esperado, projeto, Contrato de captura, referências e evidências persistidas esperadas, produtores, revisor esperado, verificações obrigatórias e segredos conhecidos.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewValidation"></a>VisualReviewValidation

```ts signature
export type VisualReviewValidation =
  | {
      ok: true;
      review: VisualReviewArtifact;
      summary: VisualReviewSummary;
    }
  | {
      ok: false;
      reasons: VisualReviewRefusalReason[];
      error: string;
    };
```

Resultado da validação de Revisão visual: artefato normalizado e resumo quando válido, ou motivos ordenados e mensagem de erro quando recusado.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewDecisionValidation"></a>VisualReviewDecisionValidation

```ts signature
export type VisualReviewDecisionValidation =
  | { ok: true; decision: VisualReviewDecision }
  | {
      ok: false;
      reasons: VisualReviewRefusalReason[];
      error: string;
    };
```

Resultado da validação de decisão visual: decisão normalizada quando válida ou motivos ordenados e erro quando recusada.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="isBlockingVisualReviewFinding"></a>isBlockingVisualReviewFinding

```ts signature
export declare function isBlockingVisualReviewFinding(finding: Pick<VisualReviewFinding, "severity">): boolean;
```

Retorna `true` quando a severidade do achado está em `VISUAL_REVIEW_BLOCKING_SEVERITIES` (`critical` ou `high`).

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="redactVisualReviewFindings"></a>redactVisualReviewFindings

```ts signature
export declare function redactVisualReviewFindings(findings: readonly VisualReviewFinding[], knownSecrets?: readonly (string | null | undefined)[]): VisualReviewFinding[];
```

Retorna novos achados com `deviation` e `evidence` redigidos contra os segredos conhecidos, sem alterar os objetos originais.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="visualFindingsToReviewFindings"></a>visualFindingsToReviewFindings

```ts signature
export declare function visualFindingsToReviewFindings(findings: readonly VisualReviewFinding[]): ReviewFinding[];
```

Converte achados visuais em achados de revisão com `file: "visual:<cenário>"`, `line: null`, descrição contendo desvio, referência/versão, dispositivo/viewport e cenário, e evidência.

**Learn:** [Rework visual](../../learn/visual-evidence.md#rework-visual)

## <a id="mergeVisualFindingsIntoReviewDecision"></a>mergeVisualFindingsIntoReviewDecision

```ts signature
export declare function mergeVisualFindingsIntoReviewDecision(input: {
    verdict: ReviewVerdict;
    findings: readonly ReviewFinding[];
    visualFindings: readonly VisualReviewFinding[];
}): {
    verdict: ReviewVerdict;
    findings: ReviewFinding[];
};
```

Combina achados de código e achados visuais convertidos, removendo duplicatas pela chave completa e preservando a ordem; qualquer achado visual força o veredito `findings`, mesmo que a revisão de código tenha aprovado.

**Learn:** [Rework visual](../../learn/visual-evidence.md#rework-visual)

## <a id="validateVisualReviewDecision"></a>validateVisualReviewDecision

```ts signature
export declare function validateVisualReviewDecision(raw: unknown): VisualReviewDecisionValidation;
```

Valida uma decisão visual bruta: veredito `approved` ou `findings` e achados com referência, dispositivo, cenário, desvio e evidência válidos. Recusa `approved` com achado bloqueante (`blocking-finding`) e `findings` sem achados (`findings-missing`). Nunca lança erros.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="visualReviewBindingChecksum"></a>visualReviewBindingChecksum

```ts signature
export declare function visualReviewBindingChecksum(review: Omit<VisualReviewArtifact, "bindingChecksum">): string;
```

Calcula o SHA-256 do JSON canônico do artefato de Revisão visual sem `bindingChecksum`, cobrindo vínculo, revisor, referências, capturas, verificações, veredito e achados.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="validateVisualReviewArtifact"></a>validateVisualReviewArtifact

```ts signature
export declare function validateVisualReviewArtifact(raw: unknown, context?: VisualReviewValidationContext): VisualReviewValidation;
```

Valida deterministicamente um artefato de Revisão visual: estrutura e versão, vínculo com Run/base/commits, identidade e papel `reviewer`, independência contra produtores e revisor esperado, referências e versões atuais contra bytes quando fornecidos, capturas originais e correspondência com evidências persistidas, cobertura completa do Contrato de captura, quatro verificações determinísticas aprovadas, coerência entre veredito e achados (sem achado bloqueante em `approved`), ausência de segredos e checksum de vínculo. Retorna artefato normalizado e resumo ou motivos ordenados e erro, sem lançar exceções.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="summarizeVisualReview"></a>summarizeVisualReview

```ts signature
export declare function summarizeVisualReview(review: VisualReviewArtifact): VisualReviewSummary;
```

Projeta uma Revisão visual em resumo com cópias defensivas de dispositivo, passos, referências, capturas, verificações, achados, veredito, contagem de achados e checksum de vínculo.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="createVisualReviewArtifact"></a>createVisualReviewArtifact

```ts signature
export declare function createVisualReviewArtifact(input: VisualReviewInput): VisualReviewArtifact;
```

Monta o artefato de Revisão visual normalizando referências, capturas, verificações e achados, calcula o checksum de vínculo e valida o resultado. Lança `Error` quando a validação recusa o artefato.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="parseVisualReviewArtifact"></a>parseVisualReviewArtifact

```ts signature
export declare function parseVisualReviewArtifact(content: string, context?: VisualReviewValidationContext): VisualReviewValidation;
```

Faz `JSON.parse` do conteúdo e valida o artefato com o contexto informado. Conteúdo que não é JSON ou não é objeto retorna `invalid` sem lançar exceções.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="VisualReviewValidityFacts"></a>VisualReviewValidityFacts

```ts signature
export interface VisualReviewValidityFacts {
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity?: VisualReviewValidityState;
  staleReason?: VisualReviewStaleReason | null;
  references?: readonly VisualReviewReference[];
}
```

Fatos de validade de uma Revisão visual: ref e commit de base, commit avaliado, estado de validade e motivo de obsolescência opcionais e referências usadas.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewReferenceChange"></a>VisualReviewReferenceChange

```ts signature
export interface VisualReviewReferenceChange {
  scenario: string;
  device: VisualEvidenceDevice;
  previousReferenceId: string;
  previousReferenceVersion: number;
  previousChecksum: string;
  currentReferenceId: string;
  currentReferenceVersion: number;
  currentChecksum: string;
}
```

Mudança detectada entre a versão de referência usada pela revisão e a versão vigente para um cenário/dispositivo, com identificadores, versões e checksums anteriores e atuais.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewMissingReference"></a>VisualReviewMissingReference

```ts signature
export interface VisualReviewMissingReference {
  scenario: string;
  device: VisualEvidenceDevice;
}
```

Referência usada pela revisão que não existe mais para o cenário/dispositivo na base atual, identificada por cenário e dispositivo.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewValidityDecision"></a>VisualReviewValidityDecision

```ts signature
export interface VisualReviewValidityDecision {
  validity: VisualReviewValidityState;
  stale: boolean;
  reasons: VisualReviewStaleReason[];
  staleReason: VisualReviewStaleReason | null;
  proofBase: { ref: string; commit: string };
  currentBase: { ref: string; commit: string } | null;
  expectedEvaluatedCommit: string | null;
  referenceChanges: VisualReviewReferenceChange[];
  missingReferences: VisualReviewMissingReference[];
}
```

Decisão de validade da Revisão visual: estado `current` ou `stale`, motivos ordenados e principal, prova e base atual, commit avaliado esperado, mudanças e referências ausentes.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="evaluateVisualReviewValidity"></a>evaluateVisualReviewValidity

```ts signature
export declare function evaluateVisualReviewValidity(input: {
    visualReview: VisualReviewValidityFacts;
    currentBase: CurrentProjectBase | null;
    expectedEvaluatedCommit?: string | null;
    currentReferences?: readonly VisualReviewReference[];
}): VisualReviewValidityDecision;
```

Compara a Revisão visual com a base atual, o commit avaliado esperado e as referências vigentes. Marca `stale` quando a base avançou, a ref/commit de base mudou, o commit avaliado divergiu ou alguma referência teve nova versão; devolve estado, motivos ordenados, mudanças e referências ausentes sem lançar erros.

**Learn:** [Obsolescência da revisão visual](../../learn/visual-evidence.md#obsolescencia-da-revisao-visual)

## <a id="VisualReviewLineView"></a>VisualReviewLineView

```ts signature
export interface VisualReviewLineView {
  status?: unknown;
  verdict?: unknown;
  evaluatedCommit?: unknown;
  baseRef?: unknown;
  baseCommit?: unknown;
  reviewer?: unknown;
  references?: unknown;
  captures?: unknown;
  checks?: unknown;
  findings?: unknown;
  rejectionReasons?: unknown;
  validity?: unknown;
  staleReason?: unknown;
}
```

Visão parcial e tolerante de uma Revisão visual ou registro de revisão para formatação de linhas; todos os campos são opcionais.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="formatVisualReviewFindingLine"></a>formatVisualReviewFindingLine

```ts signature
export declare function formatVisualReviewFindingLine(finding: unknown): string;
```

Formata um achado visual em linha com severidade, referência/versão, dispositivo, cenário, desvio e evidência, usando `—` ou `?` para ausentes.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)

## <a id="formatVisualReviewLine"></a>formatVisualReviewLine

```ts signature
export declare function formatVisualReviewLine(review?: VisualReviewLineView | null): string;
```

Formata uma Revisão visual ou registro de revisão em linha com veredito/status, validade e motivo, commit avaliado, base, revisor, contagens de referências, capturas, verificações aprovadas, achados e motivos de recusa; `null` retorna `Revisão visual: —`.

**Learn:** [Revisão visual](../../learn/visual-evidence.md#revisao-visual)
