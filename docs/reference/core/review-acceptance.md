# Revisão, aceite e Rework

## <a id="ACCEPTANCE_IMPLEMENTED_STATES"></a>ACCEPTANCE_IMPLEMENTED_STATES

```ts signature
export declare const ACCEPTANCE_IMPLEMENTED_STATES: readonly ("run-closed" | "delivery-persisted" | "delivery-integrated" | "delivery-accepted" | "delivery-published")[];
```

Estados do Modelo de aceite implementados atualmente, na ordem: `run-closed`, `delivery-persisted`, `delivery-integrated`, `delivery-accepted` e `delivery-published`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="ACCEPTANCE_STATES"></a>ACCEPTANCE_STATES

```ts signature
export declare const ACCEPTANCE_STATES: readonly ["run-closed", "delivery-persisted", "delivery-integrated", "delivery-accepted", "delivery-published"];
```

Os cinco estados ordenados do Modelo de aceite: `run-closed`, `delivery-persisted`, `delivery-integrated`, `delivery-accepted` e `delivery-published`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="ACCEPTANCE_STATE_LABELS"></a>ACCEPTANCE_STATE_LABELS

```ts signature
export declare const ACCEPTANCE_STATE_LABELS: Record<"run-closed" | "delivery-persisted" | "delivery-integrated" | "delivery-accepted" | "delivery-published", string>;
```

Rótulos em português dos estados do Modelo de aceite: `Run encerrado`, `Entrega persistida`, `Entrega integrada`, `Entrega aceita` e `Entrega publicada`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="evaluateAcceptanceState"></a>evaluateAcceptanceState

```ts signature
export declare function evaluateAcceptanceState(input: {
    runStatus: string;
    proofs: readonly ProofReadinessProof[];
    currentBase: CurrentProjectBase | null;
    expectedEvaluatedCommit?: string | null;
    review?: ProofReviewFacts | null;
    integration?: AcceptanceIntegrationFacts | null;
    environmentPublication?: AcceptancePublicationFacts | null;
    sourceRunId?: string | null;
    captureContract?: VisualCaptureContract | null;
    visualReview?: VisualReviewAcceptanceFacts | null;
    currentReferences?: readonly VisualReviewExpectedReference[];
    persistedEvidence?: readonly VisualReviewPersistedEvidence[];
    knownSecrets?: readonly (string | null | undefined)[];
    verificationMode?: "full" | "metadata";
}): AcceptanceDecision;
```

Avalia o Modelo de aceite de um Run. Verifica a prontidão das Provas atuais contra a base do projeto e o commit esperado, no modo `acceptance`; exige Run `succeeded` para Entrega persistida, identificada por prova `delivery`, e para o aceite. Classifica Entrega integrada quando o Run terminou `succeeded`, há prova `delivery` e há integração `integrated` com `evaluatedCommit` não vazio e compatível com o commit esperado; classifica Entrega publicada quando o Run terminou `succeeded`, há prova `delivery` e há publicação `published` com `evaluatedCommit` não vazio e compatível. Retorna `AcceptanceDecision` com o veredito de prontidão, `allowed`, `reasons`, `requiredAction`, `error`, o estado atual e a lista dos cinco estados com `achieved`, `implemented` e `reason`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="AcceptanceDecision"></a>AcceptanceDecision

```ts signature
export interface AcceptanceDecision
  extends Omit<ProofReadinessDecision, "reasons"> {
  reasons: AcceptanceReason[];
  state: AcceptanceState | null;
  stateLabel: string | null;
  states: AcceptanceStateEntry[];
  review: ProofReviewFacts | null;
  integration: AcceptanceIntegrationFacts | null;
  environmentPublication: AcceptancePublicationFacts | null;
  visualReview: VisualReviewAcceptanceGate | null;
}
```

Resultado da avaliação do Modelo de aceite: estende o veredito de prontidão de Provas com `state`, `stateLabel`, a lista `states` e os fatos de `review`, `integration` e `environmentPublication`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="AcceptanceIntegrationFacts"></a>AcceptanceIntegrationFacts

```ts signature
export interface AcceptanceIntegrationFacts {
  status?: string | null;
  branch?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  evaluatedCommit?: string | null;
  integratedCommit?: string | null;
}
```

Fatos de integração considerados no Modelo de aceite: `status`, `branch`, `baseRef`, `baseCommit`, `evaluatedCommit` e `integratedCommit`.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="AcceptancePublicationFacts"></a>AcceptancePublicationFacts

```ts signature
export interface AcceptancePublicationFacts {
  status?: string | null;
  environment?: string | null;
  evaluatedCommit?: string | null;
  operationId?: string | null;
}
```

Fatos de publicação em ambiente considerados no Modelo de aceite: `status`, `environment`, `evaluatedCommit` e `operationId`.

**Learn:** [Entrega publicada](../../learn/delivery.md#entrega-publicada)

## <a id="AcceptanceState"></a>AcceptanceState

```ts signature
export type AcceptanceState = (typeof ACCEPTANCE_STATES)[number];
```

Estado do Modelo de aceite: `run-closed`, `delivery-persisted`, `delivery-integrated`, `delivery-accepted` ou `delivery-published`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="AcceptanceStateEntry"></a>AcceptanceStateEntry

```ts signature
export interface AcceptanceStateEntry {
  state: AcceptanceState;
  label: string;
  achieved: boolean;
  implemented: boolean;
  reason: string | null;
}
```

Entrada da lista de estados do Modelo de aceite: `state`, `label` em português, `achieved`, `implemented` e `reason` quando não alcançado ou `null`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="REVIEW_ARTIFACT_KIND"></a>REVIEW_ARTIFACT_KIND

```ts signature
export declare const REVIEW_ARTIFACT_KIND: "review";
```

Tipo do artefato do Contrato de revisão: `"review"`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="REVIEW_REFUSAL_REASONS"></a>REVIEW_REFUSAL_REASONS

```ts signature
export declare const REVIEW_REFUSAL_REASONS: readonly ["missing", "invalid", "missing-binding", "binding-mismatch", "evaluated-commit-mismatch", "base-mismatch", "diff-mismatch", "diff-corrupt", "checks-missing", "checks-mismatch", "checks-failed", "harness-declaration", "findings-missing", "findings-invalid", "findings-present-on-approval", "evidence-missing", "evidence-corrupt", "identity-invalid", "reviewer-run-mismatch", "reviewer-identity-mismatch", "identity-not-independent", "self-approval", "binding-checksum-mismatch", "reference-missing", "reference-mismatch", "missing-capture", "invalid-capture", "coverage-incomplete", "missing-metadata", "missing-field", "invalid-field", "missing-image", "invalid-image", "derivative-not-original", "unsupported-format", "format-mismatch", "contract-mismatch", "size-exceeded", "size-mismatch", "dimensions-mismatch", "dimensions-too-small", "checksum-mismatch", "blocking-finding", "secret-detected"];
```

Razões de recusa na validação do Contrato de revisão, na ordem canônica: `missing`, `invalid`, `missing-binding`, `binding-mismatch`, `evaluated-commit-mismatch`, `base-mismatch`, `diff-mismatch`, `diff-corrupt`, `checks-missing`, `checks-mismatch`, `checks-failed`, `harness-declaration`, `findings-missing`, `findings-invalid`, `findings-present-on-approval`, `evidence-missing`, `evidence-corrupt`, `identity-invalid`, `reviewer-run-mismatch`, `reviewer-identity-mismatch`, `identity-not-independent`, `self-approval` e `binding-checksum-mismatch`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="REVIEW_REQUIRED_EVIDENCE"></a>REVIEW_REQUIRED_EVIDENCE

```ts signature
export declare const REVIEW_REQUIRED_EVIDENCE: readonly ["diff", "report", "run-summary", "source-context", "source-delivery"];
```

Evidências obrigatórias do Contrato de revisão: `diff`, `report`, `run-summary`, `source-context` e `source-delivery`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="REVIEW_ROLES"></a>REVIEW_ROLES

```ts signature
export declare const REVIEW_ROLES: readonly ["producer", "corrector", "reviewer"];
```

Papéis da Identidade de revisão: `producer`, `corrector` e `reviewer`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="DEFAULT_REVIEW_HARNESS"></a>DEFAULT_REVIEW_HARNESS

```ts signature
export declare const DEFAULT_REVIEW_HARNESS: "opencode";
```

Harness padrão da Revisão automatizada quando o resultado do Run não informa outro: `"opencode"`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="REVIEW_SEVERITIES"></a>REVIEW_SEVERITIES

```ts signature
export declare const REVIEW_SEVERITIES: readonly ["critical", "high", "medium", "low", "info"];
```

Severidades de achado de revisão: `critical`, `high`, `medium`, `low` e `info`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="REVIEW_VERDICTS"></a>REVIEW_VERDICTS

```ts signature
export declare const REVIEW_VERDICTS: readonly ["approved", "findings"];
```

Vereditos do Contrato de revisão: `approved` e `findings`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="REVIEW_VERSION"></a>REVIEW_VERSION

```ts signature
export declare const REVIEW_VERSION: 1;
```

Versão do Contrato de revisão: `1`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="createReviewArtifact"></a>createReviewArtifact

```ts signature
export declare function createReviewArtifact(input: ReviewInput): ReviewArtifact;
```

Cria um Contrato de revisão a partir de `ReviewInput`: calcula o checksum SHA-256 do diferencial, presume `findings` vazio quando omitido, calcula o checksum de vínculo, valida o artefato e lança `Error` com a mensagem de validação quando inválido. Retorna o artefato validado.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="deriveReviewIdentity"></a>deriveReviewIdentity

```ts signature
export declare function deriveReviewIdentity(input: { runId: string; runnerId?: unknown; role: ReviewRole; attempts?: unknown; result?: unknown; summaryModel?: string | null }): ReviewIdentity;
```

Deriva a Identidade de revisão de um Run. Usa `runId` e `role`; `runnerId` assume `"unknown"` quando ausente ou vazio. O agente vem da última tentativa em `attempts`, depois de `result.model`, `result.review.reviewer.agent` e `summaryModel`, com `"unknown"` como padrão. O Harness vem de `result.harness`, com o padrão `"opencode"`. Retorna `ReviewIdentity`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="evaluateReviewIndependence"></a>evaluateReviewIndependence

```ts signature
export declare function evaluateReviewIndependence(input: { reviewer: ReviewIdentity; producers: readonly ReviewIdentity[] }): ReviewIndependenceDecision;
```

Avalia se o revisor é independente das identidades produtoras. Ignora produtores com papel `reviewer`; registra conflito `match: "run"` quando o Run de origem coincide e conflito `match: "actor"` quando `runnerId`, `harness` e `agent` coincidem. Retorna `ReviewIndependenceDecision` com `independent`, `conflicts` e `reason` `self-approval` ou `null`.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="parseReviewArtifact"></a>parseReviewArtifact

```ts signature
export declare function parseReviewArtifact(content: string, context?: ReviewValidationContext): ReviewValidation;
```

Lê o conteúdo JSON de um artefato `review` e o valida com o contexto opcional. JSON inválido retorna `{ ok: false, reasons: ["invalid"], error }`; caso contrário retorna o resultado da validação.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="redactReviewDecision"></a>redactReviewDecision

```ts signature
export declare function redactReviewDecision(decision: ReviewDecision, knownSecrets?: readonly (string | null | undefined)[]): ReviewDecision;
```

Redige os achados de uma decisão de revisão com os segredos conhecidos, preservando o veredito. Retorna `ReviewDecision` com achados redigidos.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="redactReviewFindings"></a>redactReviewFindings

```ts signature
export declare function redactReviewFindings(findings: readonly ReviewFinding[], knownSecrets?: readonly (string | null | undefined)[]): ReviewFinding[];
```

Redige `file`, `description` e `evidence` de cada achado com os segredos conhecidos, preservando severidade e linha. Retorna novos objetos `ReviewFinding`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="reviewBindingChecksum"></a>reviewBindingChecksum

```ts signature
export declare function reviewBindingChecksum(review: Omit<ReviewArtifact, "bindingChecksum">): string;
```

Calcula o checksum SHA-256 canônico do vínculo do Contrato de revisão, excluindo `bindingChecksum`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="summarizeReview"></a>summarizeReview

```ts signature
export declare function summarizeReview(review: ReviewArtifact): ReviewSummary;
```

Resume um Contrato de revisão em `ReviewSummary`, incluindo `diffChecksum`, cópias de checks, evidências e achados, identidade do revisor, veredito, `findingsCount` e `bindingChecksum`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="validateReviewArtifact"></a>validateReviewArtifact

```ts signature
export declare function validateReviewArtifact(raw: unknown, context?: ReviewValidationContext): ReviewValidation;
```

Valida um Contrato de revisão desconhecido. Exige versão 1, `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit` e `diffChecksum` válidos, diferencial não vazio com checksum correspondente, identidade de revisor válida com papel `reviewer`, decisão coerente com o veredito, ao menos um check do Runner sem declaração do Harness, evidências obrigatórias únicas com checksum SHA-256 e `diff` igual ao `diffChecksum`, e `bindingChecksum` canônico. Com contexto, compara `expectedBinding`, exige `requiredChecks` por nome e comando, compara `expectedReviewer`, rejeita revisor coincidente com `producers` e confere `persistedEvidence` por tipo. Retorna `{ ok: true, review, summary }` ou `{ ok: false, reasons, error }`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="validateReviewDecision"></a>validateReviewDecision

```ts signature
export declare function validateReviewDecision(raw: unknown): ReviewDecisionValidation;
```

Valida a decisão de revisão `{ verdict, findings }`. Aceita veredito `approved` sem achados ou `findings` com ao menos um achado válido: severidade conhecida, arquivo, linha positiva ou `null`, descrição e evidência não vazias. Retorna `{ ok: true, decision }` ou `{ ok: false, reasons, error }`; achados em aprovação geram `findings-present-on-approval` e achados ausentes em `findings` geram `findings-missing`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="validateReviewIdentity"></a>validateReviewIdentity

```ts signature
export declare function validateReviewIdentity(raw: unknown): ReviewIdentityValidation;
```

Valida uma Identidade de revisão: exige `runId`, `runnerId`, papel `producer`, `corrector` ou `reviewer`, `harness` e `agent` não vazios, removendo espaços das pontas. Retorna `{ ok: true, identity }` ou `{ ok: false, reasons, error }` com razões `invalid-run-id`, `invalid-runner-id`, `invalid-role`, `invalid-harness` e `invalid-agent`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="ReviewArtifact"></a>ReviewArtifact

```ts signature
export interface ReviewArtifact {
  version: 1;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diff: string;
  diffChecksum: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
  bindingChecksum: string;
}
```

Artefato versionado do Contrato de revisão: vínculo ao Run de origem, base e commit avaliado, diferencial e `diffChecksum`, checks do Runner, evidências, identidade do revisor, veredito, achados e `bindingChecksum`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewCheck"></a>ReviewCheck

```ts signature
export interface ReviewCheck {
  name: string;
  command: string;
  source: "runner";
  status: "passed" | "failed";
  exitCode: number | null;
  timedOut: boolean;
  outputChecksum: string;
  durationMs: number;
}
```

Verificação determinística do Runner no Contrato de revisão: `name`, `command`, `source` sempre `"runner"`, `status`, `exitCode`, `timedOut`, `outputChecksum` e `durationMs`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewDecision"></a>ReviewDecision

```ts signature
export interface ReviewDecision {
  verdict: ReviewVerdict;
  findings: ReviewFinding[];
}
```

Decisão de revisão: `verdict` (`approved` ou `findings`) e lista de `findings`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewDecisionValidation"></a>ReviewDecisionValidation

```ts signature
export type ReviewDecisionValidation =
  | { ok: true; decision: ReviewDecision }
  | { ok: false; reasons: ReviewRefusalReason[]; error: string };
```

Resultado da validação da decisão de revisão: sucesso com `decision`, ou falha com `reasons` e `error`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewEvidence"></a>ReviewEvidence

```ts signature
export interface ReviewEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}
```

Evidência checksumada do Contrato de revisão: `kind`, `checksum` SHA-256 e `bytes`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewExpectedBinding"></a>ReviewExpectedBinding

```ts signature
export interface ReviewExpectedBinding {
  sourceRunId?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  diffChecksum?: string;
}
```

Vínculo esperado para validar um Contrato de revisão: `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit` e `diffChecksum`, todos opcionais.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewFinding"></a>ReviewFinding

```ts signature
export interface ReviewFinding {
  severity: ReviewSeverity;
  file: string;
  line: number | null;
  description: string;
  evidence: string;
}
```

Achado de revisão: `severity`, `file`, `line` ou `null`, `description` e `evidence`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewIdentity"></a>ReviewIdentity

```ts signature
export interface ReviewIdentity {
  runId: string;
  runnerId: string;
  role: ReviewRole;
  harness: string;
  agent: string;
}
```

Identidade de revisão: `runId` de origem, `runnerId`, `role` (`producer`, `corrector` ou `reviewer`), `harness` e `agent`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="ReviewIdentityValidation"></a>ReviewIdentityValidation

```ts signature
export type ReviewIdentityValidation =
  | { ok: true; identity: ReviewIdentity }
  | { ok: false; reasons: string[]; error: string };
```

Resultado da validação de Identidade de revisão: sucesso com `identity`, ou falha com `reasons` e `error`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="ReviewIndependenceConflict"></a>ReviewIndependenceConflict

```ts signature
export interface ReviewIndependenceConflict {
  sourceRunId: string;
  role: ReviewRole;
  match: "run" | "actor";
  identity: ReviewIdentity;
}
```

Conflito de independência de revisão: `sourceRunId` do produtor, `role`, tipo de `match` (`run` ou `actor`) e a `identity` coincidente.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="ReviewIndependenceDecision"></a>ReviewIndependenceDecision

```ts signature
export interface ReviewIndependenceDecision {
  independent: boolean;
  conflicts: ReviewIndependenceConflict[];
  reason: "self-approval" | null;
}
```

Resultado da avaliação de independência: `independent`, lista de `conflicts` e `reason` `self-approval` ou `null`.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="ReviewInput"></a>ReviewInput

```ts signature
export interface ReviewInput {
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diff: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findings?: ReviewFinding[];
}
```

Entrada para criar um Contrato de revisão: `sourceRunId`, `baseRef`, `baseCommit`, `evaluatedCommit`, `diff`, `checks`, `evidence`, `reviewer`, `verdict` e `findings` opcional.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewRefusalReason"></a>ReviewRefusalReason

```ts signature
export type ReviewRefusalReason = (typeof REVIEW_REFUSAL_REASONS)[number];
```

Razão de recusa da validação do Contrato de revisão, derivada dos motivos canônicos.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewRole"></a>ReviewRole

```ts signature
export type ReviewRole = (typeof REVIEW_ROLES)[number];
```

Papel da identidade na revisão: `producer`, `corrector` ou `reviewer`.

**Learn:** [Identidade de revisão](../../learn/delivery.md#identidade-de-revisao)

## <a id="ReviewSeverity"></a>ReviewSeverity

```ts signature
export type ReviewSeverity = (typeof REVIEW_SEVERITIES)[number];
```

Severidade de um achado de revisão: `critical`, `high`, `medium`, `low` ou `info`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewSummary"></a>ReviewSummary

```ts signature
export interface ReviewSummary {
  version: 1;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  checks: ReviewCheck[];
  evidence: ReviewEvidence[];
  reviewer: ReviewIdentity;
  verdict: ReviewVerdict;
  findingsCount: number;
  findings: ReviewFinding[];
  bindingChecksum: string;
}
```

Resumo do Contrato de revisão: vínculo, `diffChecksum`, cópias de checks, evidências e achados, identidade do revisor, veredito, `findingsCount` e `bindingChecksum`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewValidation"></a>ReviewValidation

```ts signature
export type ReviewValidation =
  | {
      ok: true;
      review: ReviewArtifact;
      summary: ReviewSummary;
    }
  | { ok: false; reasons: ReviewRefusalReason[]; error: string };
```

Resultado da validação do Contrato de revisão: sucesso com `review` e `summary`, ou falha com `reasons` e `error`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewValidationContext"></a>ReviewValidationContext

```ts signature
export interface ReviewValidationContext {
  expectedBinding?: ReviewExpectedBinding;
  producers?: readonly ReviewIdentity[];
  persistedEvidence?: Readonly<Record<string, string>>;
  requiredChecks?: readonly RequiredReviewCheck[];
  expectedReviewer?: Partial<
    Pick<ReviewIdentity, "runnerId" | "harness" | "agent">
  >;
}
```

Contexto opcional de validação do Contrato de revisão: `expectedBinding`, `producers`, `persistedEvidence`, `requiredChecks` e `expectedReviewer`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="ReviewVerdict"></a>ReviewVerdict

```ts signature
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
```

Veredito do Contrato de revisão: `approved` ou `findings`.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="RequiredReviewCheck"></a>RequiredReviewCheck

```ts signature
export interface RequiredReviewCheck {
  name: string;
  command?: string;
}
```

Verificação obrigatória esperada na validação de uma revisão: `name` e, opcionalmente, o `command` exato.

**Learn:** [Contrato de revisão](../../learn/delivery.md#contrato-de-revisao)

## <a id="DEFAULT_MAX_REWORK_ATTEMPTS"></a>DEFAULT_MAX_REWORK_ATTEMPTS

```ts signature
export declare const DEFAULT_MAX_REWORK_ATTEMPTS: 2;
```

Limite padrão de tentativas de Rework: `2`.

**Learn:** [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="REWORK_REFUSAL_REASONS"></a>REWORK_REFUSAL_REASONS

```ts signature
export declare const REWORK_REFUSAL_REASONS: readonly ["missing", "invalid", "not-findings", "findings-missing", "findings-invalid", "missing-binding", "attempt-invalid", "limit-invalid", "branch-owner-invalid"];
```

Razões de recusa da validação de uma solicitação de Rework, na ordem canônica: `missing`, `invalid`, `not-findings`, `findings-missing`, `findings-invalid`, `missing-binding`, `attempt-invalid`, `limit-invalid` e `branch-owner-invalid`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="REWORK_STATUSES"></a>REWORK_STATUSES

```ts signature
export declare const REWORK_STATUSES: readonly ["scheduled", "completed", "blocked", "failed", "exhausted"];
```

Estados do Rework: `scheduled`, `completed`, `blocked`, `failed` e `exhausted`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="REWORK_VERSION"></a>REWORK_VERSION

```ts signature
export declare const REWORK_VERSION: 1;
```

Versão da solicitação de Rework: `1`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="buildReworkRequest"></a>buildReworkRequest

```ts signature
export declare function buildReworkRequest(input: { reviewRunId: string; sourceRunId: string; review: ReviewArtifact; attempt: number; maxAttempts: number; branchOwnerRunId: string }): ReworkRequest;
```

Monta uma solicitação de Rework a partir de uma revisão com veredito `findings`, do Run de revisão, do Run de origem, do número da tentativa, do limite e do Run proprietário do branch. Lança `Error` quando o veredito não é `findings`, quando a validação falha, incluindo limite excedido, ou quando o `sourceRunId` diverge do Run de origem da revisão. Retorna `ReworkRequest`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="decideRework"></a>decideRework

```ts signature
export declare function decideRework(input: { verdict: ReviewVerdict; previousAttempt: number | null; maxAttempts: number }): ReworkDisposition;
```

Decide o próximo passo após uma revisão: retorna `{ action: "none", maxAttempts }` para veredito `approved`. Para `findings`, calcula a tentativa seguinte como `previousAttempt + 1` e retorna `{ action: "schedule", attempt, maxAttempts }` enquanto cabe no limite, ou `{ action: "exhausted", attempt: previousAttempt, maxAttempts }` quando o limite é atingido. `maxAttempts` inválido cai no padrão 2; `previousAttempt` nulo ou inválido conta como 0.

**Learn:** [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="resolveReworkAttemptLimit"></a>resolveReworkAttemptLimit

```ts signature
export declare function resolveReworkAttemptLimit(policy: Record<string, unknown>): number;
```

Lê `policy.maxReworkAttempts` e retorna o valor quando é inteiro positivo; caso contrário, retorna o padrão `2`.

**Learn:** [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="validateReworkPolicy"></a>validateReworkPolicy

```ts signature
export declare function validateReworkPolicy(policy: Record<string, unknown>): string[];
```

Valida `maxReworkAttempts` na política do projeto. Exige um objeto e, quando o campo está presente, inteiro positivo. Retorna a lista de erros.

**Learn:** [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="validateReworkRequest"></a>validateReworkRequest

```ts signature
export declare function validateReworkRequest(raw: unknown): ReworkRequestValidation;
```

Valida uma solicitação de Rework desconhecida. Exige versão 1, `reviewRunId` e `sourceRunId` UUID distintos, `baseRef`, `baseCommit` e `evaluatedCommit` válidos e diferentes, `attempt` inteiro positivo não maior que `maxAttempts` inteiro positivo, `branchOwnerRunId` UUID e achados não vazios válidos pela decisão de revisão. Retorna `{ ok: true, request }` ou `{ ok: false, reasons, error }` com razões na ordem canônica.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="ReworkDisposition"></a>ReworkDisposition

```ts signature
export type ReworkDisposition =
  | { action: "none"; maxAttempts: number }
  | { action: "schedule"; attempt: number; maxAttempts: number }
  | { action: "exhausted"; attempt: number; maxAttempts: number };
```

Decisão sobre o próximo passo do ciclo de Rework: `none` para aprovação, `schedule` com a tentativa seguinte ou `exhausted` quando o limite é atingido, sempre com `maxAttempts`.

**Learn:** [Limite de tentativas de Rework](../../learn/delivery.md#limite-de-tentativas-de-rework)

## <a id="ReworkRefusalReason"></a>ReworkRefusalReason

```ts signature
export type ReworkRefusalReason = (typeof REWORK_REFUSAL_REASONS)[number];
```

Razão de recusa da solicitação de Rework, derivada dos motivos canônicos.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="ReworkRequest"></a>ReworkRequest

```ts signature
export interface ReworkRequest {
  version: 1;
  reviewRunId: string;
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  findings: ReviewFinding[];
  attempt: number;
  maxAttempts: number;
  branchOwnerRunId: string;
}
```

Solicitação versionada de Rework com vínculo ao Run de revisão, Run de origem, base, commit avaliado, achados delimitados, número da tentativa, limite e Run proprietário do branch.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="ReworkRequestValidation"></a>ReworkRequestValidation

```ts signature
export type ReworkRequestValidation =
  | { ok: true; request: ReworkRequest }
  | { ok: false; reasons: ReworkRefusalReason[]; error: string };
```

Resultado da validação da solicitação de Rework: sucesso com `request`, ou falha com `reasons` e `error`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="ReworkStatus"></a>ReworkStatus

```ts signature
export type ReworkStatus = (typeof REWORK_STATUSES)[number];
```

Estado do Rework: `scheduled`, `completed`, `blocked`, `failed` ou `exhausted`.

**Learn:** [Rework](../../learn/delivery.md#rework)

## <a id="AcceptanceReason"></a>AcceptanceReason

```ts signature
export type AcceptanceReason =
  | ProofReadinessReason
  | VisualReviewAcceptanceReason;
```

União dos motivos de recusa do Modelo de aceite: motivos de prontidão de provas e motivos do Gate de aceite visual.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite), [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)

## <a id="VISUAL_REVIEW_ACCEPTANCE_REASONS"></a>VISUAL_REVIEW_ACCEPTANCE_REASONS

```ts signature
export declare const VISUAL_REVIEW_ACCEPTANCE_REASONS: readonly ["missing-visual-review", "visual-review-not-approved", "visual-review-stale", "visual-review-captures-invalid", "visual-review-coverage-incomplete", "visual-review-reference-mismatch"];
```

Motivos ordenados de recusa do Gate de aceite visual: `missing-visual-review`, `visual-review-not-approved`, `visual-review-stale`, `visual-review-captures-invalid`, `visual-review-coverage-incomplete` e `visual-review-reference-mismatch`.

**Learn:** [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)

## <a id="VisualReviewAcceptanceReason"></a>VisualReviewAcceptanceReason

```ts signature
export type VisualReviewAcceptanceReason =
  (typeof VISUAL_REVIEW_ACCEPTANCE_REASONS)[number];
```

União literal dos motivos de recusa do Gate de aceite visual derivada de `VISUAL_REVIEW_ACCEPTANCE_REASONS`.

**Learn:** [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)

## <a id="VisualReviewAcceptanceFacts"></a>VisualReviewAcceptanceFacts

```ts signature
export interface VisualReviewAcceptanceFacts {
  reviewRunId?: string | null;
  sourceRunId?: string | null;
  status?: string | null;
  verdict?: "approved" | "findings" | null;
  validity?: VisualReviewValidityState;
  staleReason?: VisualReviewStaleReason | null;
  staleDetails?: Record<string, unknown>;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  references?: readonly VisualReviewReference[];
  captures?: readonly VisualReviewCapture[];
  checks?: readonly VisualReviewCheck[];
  findings?: readonly VisualReviewFinding[];
  rejectionReasons?: readonly string[];
}
```

Fatos da Revisão visual avaliados pelo gate: Run de revisão e Run fonte, status, veredito, validade e motivo de obsolescência, vínculo base/commits, referências, capturas, verificações, achados e motivos de recusa persistidos.

**Learn:** [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)

## <a id="VisualReviewAcceptanceGate"></a>VisualReviewAcceptanceGate

```ts signature
export interface VisualReviewAcceptanceGate {
  required: boolean;
  allowed: boolean;
  reasons: VisualReviewAcceptanceReason[];
  issues: string[];
  missingScenarios: string[];
  validity: VisualReviewValidityState | null;
  staleReason: VisualReviewStaleReason | null;
  staleReasons: VisualReviewStaleReason[];
  referenceChanges: VisualReviewReferenceChange[];
  missingReferences: VisualReviewMissingReference[];
  reviewRunId: string | null;
  status: string | null;
  verdict: "approved" | "findings" | null;
  requiredAction: "new-execution" | "rework" | null;
  error: string | null;
}
```

Resultado do Gate de aceite visual: se é obrigatório e permitido, motivos e problemas, cenários ausentes, validade e motivos de obsolescência, mudanças e referências ausentes, identificação da revisão, status, veredito, ação requerida (`new-execution` ou `rework`) e mensagem de erro.

**Learn:** [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)

## <a id="evaluateVisualReviewAcceptance"></a>evaluateVisualReviewAcceptance

```ts signature
export declare function evaluateVisualReviewAcceptance(input: {
    captureContract: VisualCaptureContract;
    sourceRunId: string;
    visualReview?: VisualReviewAcceptanceFacts | null;
    currentBase: CurrentProjectBase | null;
    expectedEvaluatedCommit?: string | null;
    currentReferences?: readonly VisualReviewExpectedReference[];
    persistedEvidence?: readonly VisualReviewPersistedEvidence[];
    knownSecrets?: readonly (string | null | undefined)[];
    verificationMode?: "full" | "metadata";
}): VisualReviewAcceptanceGate;
```

Avalia se a Revisão visual permite o aceite de um Run com Contrato de captura: exige contrato válido, revisão presente, `approved` com veredito `approved` e sem achado bloqueante, validade `current` contra base e commit esperado e referências vigentes, cobertura completa de todos os cenários com capturas originais ligadas ao Run/base/commit, bytes e metadados de Evidência visual válidos (ou apenas metadados em `verificationMode: "metadata"`), quatro verificações determinísticas aprovadas por captura e, no modo completo, bytes válidos das Referências aprovadas. Retorna o gate com motivos ordenados, problemas, ação requerida e mensagem, sem lançar exceções.

<details>
<summary>Detalhe: evaluateVisualReviewAcceptance</summary>

Emissão de motivos: revisão ausente gera `missing-visual-review` e ação `new-execution`; revisão não aprovada gera `visual-review-not-approved`; obsolescência ou referência vigente divergente geram `visual-review-stale`; cobertura/captura/metadados/verificações inválidos geram `visual-review-captures-invalid`; cenário sem captura gera `visual-review-coverage-incomplete`; referência ausente/divergente ou bytes inválidos geram `visual-review-reference-mismatch`. Ação `rework` é indicada para revisão `findings`/obsoleta ou referência alterada; demais casos pedem `new-execution`.

</details>

**Learn:** [Gate de aceite visual](../../learn/visual-evidence.md#gate-de-aceite-visual)
