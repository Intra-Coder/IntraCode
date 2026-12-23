# Contrato de captura

Exports públicos de `@software-factory/core` para [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura).

## <a id="VISUAL_CAPTURE_CONTRACT_KIND"></a>VISUAL_CAPTURE_CONTRACT_KIND

```ts signature
export declare const VISUAL_CAPTURE_CONTRACT_KIND: "visual-capture-contract";
```

Tipo canônico do Contrato de captura: `"visual-capture-contract"`.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VISUAL_CAPTURE_CONTRACT_VERSION"></a>VISUAL_CAPTURE_CONTRACT_VERSION

```ts signature
export declare const VISUAL_CAPTURE_CONTRACT_VERSION: 1;
```

Versão do Contrato de captura: `1`.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS"></a>VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS

```ts signature
export declare const VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS: readonly ["missing-field", "invalid-field", "empty-scenarios", "duplicate-scenario", "unsupported-version", "secret-detected"];
```

Lista fechada e ordenada de motivos de recusa do Contrato de captura: `missing-field`, `invalid-field`, `empty-scenarios`, `duplicate-scenario`, `unsupported-version` e `secret-detected`.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureContractRefusalReason"></a>VisualCaptureContractRefusalReason

```ts signature
export type VisualCaptureContractRefusalReason =
  (typeof VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS)[number];
```

União literal dos motivos de recusa do Contrato de captura derivada de `VISUAL_CAPTURE_CONTRACT_REFUSAL_REASONS`.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureScenario"></a>VisualCaptureScenario

```ts signature
export interface VisualCaptureScenario {
  scenario: string;
  device: VisualEvidenceDevice;
  steps: string[];
  expectedResult: string;
}
```

Cenário obrigatório do Contrato de captura: `scenario`, dispositivo/viewport, passos (ao menos um) e resultado esperado.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureContract"></a>VisualCaptureContract

```ts signature
export interface VisualCaptureContract {
  version: 1;
  kind: "visual-capture-contract";
  scenarios: VisualCaptureScenario[];
}
```

Contrato de captura versionado `visual-capture-contract` v1 com a lista ordenada de cenários obrigatórios.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureContractValidation"></a>VisualCaptureContractValidation

```ts signature
export type VisualCaptureContractValidation =
  | { ok: true; contract: VisualCaptureContract }
  | {
      ok: false;
      reasons: VisualCaptureContractRefusalReason[];
      errors: string[];
      error: string;
    };
```

Resultado da validação do Contrato de captura: contrato normalizado quando válido ou motivos ordenados, erros individuais e mensagem de erro quando recusado.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureScenarioMatchResult"></a>VisualCaptureScenarioMatchResult

```ts signature
export interface VisualCaptureScenarioMatchResult {
  ok: boolean;
  reasons: VisualEvidenceRefusalReason[];
  error?: string;
}
```

Resultado da comparação de uma Evidência visual com um cenário do contrato: indicador `ok`, motivos de recusa e erro opcional.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="VisualCaptureCoverage"></a>VisualCaptureCoverage

```ts signature
export interface VisualCaptureCoverage {
  ok: boolean;
  reasons: VisualEvidenceRefusalReason[];
  covered: VisualCaptureScenario[];
  missing: VisualCaptureScenario[];
  error?: string;
}
```

Cobertura de um Contrato de captura por capturas originais: indicador `ok`, motivos, cenários cobertos, cenários ausentes e erro opcional.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="ValidateVisualCaptureContractOptions"></a>ValidateVisualCaptureContractOptions

```ts signature
export interface ValidateVisualCaptureContractOptions {
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções da validação do Contrato de captura: segredos conhecidos para recusar conteúdo sensível.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="validateVisualCaptureContract"></a>validateVisualCaptureContract

```ts signature
export declare function validateVisualCaptureContract(raw: unknown, options?: ValidateVisualCaptureContractOptions): VisualCaptureContractValidation;
```

Valida um Contrato de captura: exige versão 1, `scenarios` não vazia, cenários únicos por cenário e dispositivo/viewport, cada um com passos não vazios e resultado esperado, dispositivo válido e ausência de segredos. Devolve o contrato normalizado ou motivos ordenados, erros e mensagem, sem lançar exceções.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="createVisualCaptureContract"></a>createVisualCaptureContract

```ts signature
export declare function createVisualCaptureContract(raw: unknown, options?: ValidateVisualCaptureContractOptions): VisualCaptureContract;
```

Valida e devolve o Contrato de captura normalizado. Lança `Error` com a mensagem de validação quando o conteúdo é inválido.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="scenarioMatchesEvidence"></a>scenarioMatchesEvidence

```ts signature
export declare function scenarioMatchesEvidence(scenario: VisualCaptureScenario, evidence: Pick<VisualEvidenceMetadata, "scenario" | "device" | "steps" | "expectedResult">): boolean;
```

Compara cenário, dispositivo/viewport, passos (em ordem e completos) e resultado esperado de um cenário do contrato com os fatos de uma Evidência visual; retorna `true` somente quando tudo coincide.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="validateVisualEvidenceAgainstContract"></a>validateVisualEvidenceAgainstContract

```ts signature
export declare function validateVisualEvidenceAgainstContract(evidence: Pick<VisualEvidenceMetadata, "scenario" | "device" | "steps" | "expectedResult">, contract: VisualCaptureContract): VisualCaptureScenarioMatchResult;
```

Verifica se a Evidência visual corresponde a algum cenário do Contrato de captura. Retorna `{ ok: true, reasons: [] }` ou `{ ok: false, reasons: ["contract-mismatch"], error }`.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="evaluateVisualCaptureCoverage"></a>evaluateVisualCaptureCoverage

```ts signature
export declare function evaluateVisualCaptureCoverage(contract: VisualCaptureContract, evidence: readonly Pick<VisualEvidenceMetadata, "runId" | "baseRef" | "baseCommit" | "evaluatedCommit" | "scenario" | "device" | "steps" | "expectedResult">[], options?: {
    expected?: VisualEvidenceBinding;
}): VisualCaptureCoverage;
```

Mede quais cenários do Contrato de captura têm Evidência visual correspondente e com vínculo compatível com `expected` opcional. Retorna cenários cobertos e ausentes; se faltar algum, retorna `ok: false`, motivo `missing-capture` e erro.

**Learn:** [Contrato de captura](../../learn/visual-evidence.md#contrato-de-captura)

## <a id="BrowsePolicy"></a>BrowsePolicy

```ts signature
export interface BrowsePolicy {
  /** Every request the pages make must go to one of these origins. */
  origins: string[];
  /**
   * Starts the project's application from the worktree. `{port}` in both
   * fields becomes a free port, so Runs of one machine do not collide.
   */
  serve: { command: string; url: string } | null;
  /** Where a write Task may save what it found as Playwright tests. */
  testDir: string | null;
}
```

O que a política de um projeto libera no navegador do Run.

**Learn:** [Navegador do Run](../../learn/visual-evidence.md#navegador-do-run)

## <a id="BrowsePolicyResult"></a>BrowsePolicyResult

```ts signature
export type BrowsePolicyResult =
  { ok: true; browse: BrowsePolicy | null } | { ok: false; errors: string[] };
```

Política lida, `null` quando o projeto não libera navegador, ou os erros.

**Learn:** [Navegador do Run](../../learn/visual-evidence.md#navegador-do-run)

## <a id="parseBrowsePolicy"></a>parseBrowsePolicy

```ts signature
export declare function parseBrowsePolicy(
  policy: Record<string, unknown>,
): BrowsePolicyResult;
```

Lê e valida `policy.browse`. É usada no cadastro do projeto, na admissão e no Runner.

**Learn:** [Navegador do Run](../../learn/visual-evidence.md#navegador-do-run)
