# Política, autonomia e entrega

## <a id="PILOT_VERSION"></a>PILOT_VERSION

```ts signature
export declare const PILOT_VERSION: "0.2.0";
```

Versão do contrato do piloto local de autorização: `"0.2.0"`. É exposta pela autorização do Orchestrator como `pilotVersion`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="WRITE_TASKS"></a>WRITE_TASKS

```ts signature
export declare const WRITE_TASKS: readonly TaskKind[];
```

Tasks de escrita sujeitas a Prova de restauração de código e a Reservas de recurso compartilhado: `implement`, `ratchet` e `rework`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="authorize"></a>authorize

```ts signature
export declare function authorize(task: TaskKind, policy: Record<string, unknown>, base: string, restoration?: CodeRestorationProof | null): string | null;
```

Contrato legado de autorização de Task. Delega para a avaliação estruturada com `task`, `policy`, `base` e `restoration` opcional. Retorna `null` quando todos os checks passam e os motivos de recusa unidos por `; ` caso contrário; não lança erros.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="evaluateTaskAuthorization"></a>evaluateTaskAuthorization

```ts signature
export declare function evaluateTaskAuthorization(input: TaskAuthorizationInput): TaskAuthorization;
```

Avalia a autorização de uma Task em cinco checks independentes: política de autonomia para a branch e a natureza da alteração, branch `dev`, natureza permitida em `policy.allowedChangeNatures`, prova de restauração de código para Tasks de escrita e Reservas de recurso compartilhado presentes. Retorna `TaskAuthorization` com `authorized` verdadeiro somente quando todos os checks passam, cada check individual e a lista de motivos. `restoration` ausente é tratada como prova ausente e chaves de recurso sem reserva autorizadora viram `missing`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="minimumAutonomyForTask"></a>minimumAutonomyForTask

```ts signature
export declare function minimumAutonomyForTask(task: TaskKind): number;
```

Retorna o nível mínimo de autonomia exigido pela Task: 0 para `explore`, `decompose` e `retro`; 1 para `implement` e `ratchet`; 2 para `automated-review`, `rework` e `integration-validation`. Não lança erros.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="taskChangeNature"></a>taskChangeNature

```ts signature
export declare function taskChangeNature(task: TaskKind): TaskChangeNature;
```

Classifica a natureza da alteração de uma Task: `write` para `implement`, `ratchet` e `rework`; `read` para as demais.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="AuthorizationCheck"></a>AuthorizationCheck

```ts signature
export interface AuthorizationCheck {
  ok: boolean;
  reason: string | null;
}
```

Resultado de um check individual de autorização: `ok` indica se passou e `reason` traz o motivo da recusa ou `null`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="RestorationAuthorizationCheck"></a>RestorationAuthorizationCheck

```ts signature
export interface RestorationAuthorizationCheck extends AuthorizationCheck {
  required: boolean;
  proof: CodeRestorationProof | null;
}
```

Resultado do check de prova de restauração de código. Além de `ok` e `reason`, informa se a prova era `required` e a prova recebida em `proof` ou `null`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="ResourcesAuthorizationCheck"></a>ResourcesAuthorizationCheck

```ts signature
export interface ResourcesAuthorizationCheck extends AuthorizationCheck {
  required: boolean;
  requiredKeys: string[];
  missing: string[];
}
```

Resultado do check de Reservas de recurso compartilhado. Além de `ok` e `reason`, informa se reservas eram `required`, as chaves normalizadas `requiredKeys` e as chaves sem reserva autorizadora em `missing`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="TaskAuthorization"></a>TaskAuthorization

```ts signature
export interface TaskAuthorization {
  authorized: boolean;
  task: TaskKind;
  changeNature: TaskChangeNature;
  checks: {
    policy: AuthorizationCheck;
    branch: AuthorizationCheck;
    changeNature: AuthorizationCheck;
    restoration: RestorationAuthorizationCheck;
    resources: ResourcesAuthorizationCheck;
  };
  reasons: string[];
}
```

Resultado estruturado da autorização de Task: `authorized`, a `task`, a `changeNature`, os cinco checks (`policy`, `branch`, `changeNature`, `restoration`, `resources`) e a lista de `reasons` acumulada.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="TaskAuthorizationInput"></a>TaskAuthorizationInput

```ts signature
export interface TaskAuthorizationInput {
  task: TaskKind;
  policy: Record<string, unknown>;
  base: string;
  /**
   * Restoration proof alone, or the resolved origin of a write Run. With an
   * origin, `allowPendingCleanBase` lets a claim proceed until the assigned
   * Runner attests the base; permits never set it.
   */
  restoration?: CodeRestorationProof | null;
  origin?: WriteOrigin | null;
  allowPendingCleanBase?: boolean;
  sharedResources?: readonly string[];
  reservations?: readonly SharedResourceReservation[];
  runId?: string;
  now?: Date | string;
}
```

Entrada da avaliação de autorização de Task: `task`, `policy`, `base`, prova de `restoration` opcional, `sharedResources` e `reservations` opcionais, `runId` e `now` para avaliar reservas.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="TaskChangeNature"></a>TaskChangeNature

```ts signature
export type TaskChangeNature = "read" | "write";
```

Natureza da alteração de uma Task: `read` ou `write`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="AUTONOMY_LEVELS"></a>AUTONOMY_LEVELS

```ts signature
export declare const AUTONOMY_LEVELS: readonly [0, 1, 2, 3, 4];
```

Níveis de autonomia válidos: `0`, `1`, `2`, `3` e `4`, em tupla somente leitura.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="CHANGE_NATURES"></a>CHANGE_NATURES

```ts signature
export declare const CHANGE_NATURES: readonly ["read", "write", "integration", "publication", "control"];
```

Naturezas de alteração aceitas pela política de autonomia: `read`, `write`, `integration`, `publication` e `control`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="normalizeBranchName"></a>normalizeBranchName

```ts signature
export declare function normalizeBranchName(branch: string): string;
```

Normaliza um nome de branch: remove espaços das pontas, converte `refs/heads/<branch>` em `<branch>` e `refs/remotes/<remote>/<branch>` em `<branch>`. Retorna a string normalizada; não lança erros.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="resolveAutonomyLevel"></a>resolveAutonomyLevel

```ts signature
export declare function resolveAutonomyLevel(policy: Record<string, unknown>, context: { branch: string; changeNature: ChangeNature }): AutonomyResolution;
```

Resolve o teto de autonomia para uma branch e uma natureza de alteração. O campo `autonomy` do projeto é a base, com valor 0 quando ausente ou inválido; os overrides `autonomyByBranch` e `autonomyByChangeNature` só restringem esse teto. Chaves de `autonomyByBranch` equivalentes após normalização aplicam o menor override. Retorna `AutonomyResolution` com `baseline`, `branch` normalizada, `changeNature`, overrides encontrados, nível efetivo, validade e motivos das entradas inválidas.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="validateAutonomyPolicy"></a>validateAutonomyPolicy

```ts signature
export declare function validateAutonomyPolicy(policy: Record<string, unknown>): string[];
```

Valida a política de autonomia de um projeto. Exige `autonomy` inteiro entre 0 e 4 e, quando presentes, valida `autonomyByBranch` com chaves não vazias e níveis 0 a 4, `autonomyByChangeNature` com naturezas conhecidas e níveis 0 a 4, `allowedBranches`, `allowedEnvironments` e `allowedChangeNatures` como arrays não vazios de valores válidos. Retorna a lista de erros; lista vazia indica política válida.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="AutonomyLevel"></a>AutonomyLevel

```ts signature
export type AutonomyLevel = (typeof AUTONOMY_LEVELS)[number];
```

Nível de autonomia: inteiro de `0` a `4`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="AutonomyResolution"></a>AutonomyResolution

```ts signature
export interface AutonomyResolution {
  baseline: number;
  branch: string;
  changeNature: ChangeNature;
  branchOverride: number | null;
  natureOverride: number | null;
  level: number;
  valid: boolean;
  reasons: string[];
}
```

Resultado da resolução de autonomia: `baseline`, `branch` normalizada, `changeNature`, `branchOverride` e `natureOverride` ou `null`, `level` efetivo, `valid` e `reasons` das entradas inválidas.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="ChangeNature"></a>ChangeNature

```ts signature
export type ChangeNature = (typeof CHANGE_NATURES)[number];
```

Natureza da alteração considerada pela autonomia: `read`, `write`, `integration`, `publication` ou `control`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="CODE_DELIVERY_ARTIFACT_KIND"></a>CODE_DELIVERY_ARTIFACT_KIND

```ts signature
export declare const CODE_DELIVERY_ARTIFACT_KIND: "code-delivery";
```

Tipo do artefato do Contrato de entrega de código: `"code-delivery"`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CODE_DELIVERY_REFUSAL_REASONS"></a>CODE_DELIVERY_REFUSAL_REASONS

```ts signature
export declare const CODE_DELIVERY_REFUSAL_REASONS: readonly ["missing", "invalid", "not-write-task", "diff-corrupt", "checks-missing", "checks-failed", "harness-declaration", "evidence-corrupt", "binding-mismatch"];
```

Razões de recusa na validação do Contrato de entrega de código, na ordem canônica: `missing`, `invalid`, `not-write-task`, `diff-corrupt`, `checks-missing`, `checks-failed`, `harness-declaration`, `evidence-corrupt` e `binding-mismatch`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CODE_DELIVERY_VERSION"></a>CODE_DELIVERY_VERSION

```ts signature
export declare const CODE_DELIVERY_VERSION: 1;
```

Versão do Contrato de entrega de código: `1`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="codeDeliveryBindingChecksum"></a>codeDeliveryBindingChecksum

```ts signature
export declare function codeDeliveryBindingChecksum(contract: Omit<CodeDeliveryContract, "bindingChecksum">): string;
```

Calcula o checksum SHA-256 canônico do vínculo do contrato, excluindo `bindingChecksum`. Serializa versão, `runId`, `task`, SHAs, `diffChecksum`, checks e evidências em JSON canônico e retorna o hexadecimal de 64 caracteres. O conteúdo textual do diferencial não entra no vínculo.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="codeDeliveryDiffChecksum"></a>codeDeliveryDiffChecksum

```ts signature
export declare function codeDeliveryDiffChecksum(diff: string): string;
```

Calcula o checksum SHA-256 do diferencial em UTF-8 e retorna o hexadecimal de 64 caracteres.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="createCodeDeliveryContract"></a>createCodeDeliveryContract

```ts signature
export declare function createCodeDeliveryContract(input: CodeDeliveryInput): CodeDeliveryContract;
```

Cria um Contrato de entrega de código a partir de `CodeDeliveryInput`: calcula os checksums do diferencial e do vínculo, valida o contrato e lança `Error` com a mensagem de validação quando inválido. Retorna o contrato validado.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="parseCodeDeliveryArtifact"></a>parseCodeDeliveryArtifact

```ts signature
export declare function parseCodeDeliveryArtifact(content: string): CodeDeliveryValidation;
```

Lê o conteúdo JSON de um artefato `code-delivery` e o valida. JSON inválido retorna `{ ok: false, reasons: ["invalid"], error }`; caso contrário retorna o resultado da validação do contrato.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="summarizeCodeDelivery"></a>summarizeCodeDelivery

```ts signature
export declare function summarizeCodeDelivery(contract: CodeDeliveryContract): CodeDeliverySummary;
```

Resume um Contrato de entrega de código sem o diferencial textual: retorna `CodeDeliverySummary` com versão, `runId`, `task`, SHAs, `diffChecksum`, cópias de checks e evidências e `bindingChecksum`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="validateCodeDelivery"></a>validateCodeDelivery

```ts signature
export declare function validateCodeDelivery(raw: unknown): CodeDeliveryValidation;
```

Valida um Contrato de entrega de código desconhecido. Exige versão 1; `runId` não vazio; `task` de escrita; `baseSha` e `commitSha` SHA-1 de 40 hex diferentes; diferencial não vazio com `diffChecksum` SHA-256 correspondente; ao menos um check com `source: "runner"`, nomes únicos, status coerente com exit code zero sem timeout; evidências únicas com checksum SHA-256 incluindo `diff`, `report` e `run-summary`, com o checksum de `diff` igual ao `diffChecksum`; e `bindingChecksum` igual ao checksum canônico. Retorna `{ ok: true, contract, summary }` ou `{ ok: false, reasons, error }` com as razões na ordem canônica.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="verificationCommandsFromPolicy"></a>verificationCommandsFromPolicy

```ts signature
export declare function verificationCommandsFromPolicy(policy: Record<string, unknown>, baseCommit: string, commitSha: string): VerificationCommand[];
```

Resolve as verificações determinísticas exigidas pela política do projeto para o intervalo `baseCommit..commitSha`. Sem `policy.verificationCommands`, retorna o comando obrigatório `diff-check` com `git diff --check <baseCommit>..<commitSha>`. Quando configurado, aceita strings nomeadas `check-1`, `check-2` e assim por diante ou objetos `{ name, command }`, exige array não vazio, nomes e comandos não vazios e nomes únicos. Lança `Error` em configuração inválida.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryCheck"></a>CodeDeliveryCheck

```ts signature
export interface CodeDeliveryCheck {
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

Verificação determinística executada pelo Runner: `name`, `command`, `source` sempre `"runner"`, `status`, `exitCode`, `timedOut`, `outputChecksum` SHA-256 e `durationMs`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryContract"></a>CodeDeliveryContract

```ts signature
export interface CodeDeliveryContract {
  version: 1;
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diff: string;
  diffChecksum: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
  bindingChecksum: string;
}
```

Contrato de entrega de código versionado: `runId`, `task`, `baseSha`, `commitSha`, diferencial sanitizado e `diffChecksum`, checks do Runner, evidências checksumadas e `bindingChecksum` canônico.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryEvidence"></a>CodeDeliveryEvidence

```ts signature
export interface CodeDeliveryEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}
```

Evidência checksumada de entrega: `kind`, `checksum` SHA-256 e tamanho em `bytes`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryInput"></a>CodeDeliveryInput

```ts signature
export interface CodeDeliveryInput {
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diff: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
}
```

Entrada para criar um Contrato de entrega de código: `runId`, `task`, `baseSha`, `commitSha`, `diff`, checks e evidências.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryRefusalReason"></a>CodeDeliveryRefusalReason

```ts signature
export type CodeDeliveryRefusalReason = (typeof CODE_DELIVERY_REFUSAL_REASONS)[number];
```

Razão de recusa do Contrato de entrega de código, derivada dos motivos canônicos.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliverySummary"></a>CodeDeliverySummary

```ts signature
export interface CodeDeliverySummary {
  version: 1;
  runId: string;
  task: TaskKind;
  baseSha: string;
  commitSha: string;
  diffChecksum: string;
  checks: CodeDeliveryCheck[];
  evidence: CodeDeliveryEvidence[];
  bindingChecksum: string;
}
```

Resumo do Contrato de entrega de código sem o diferencial textual, com `diffChecksum`, checks, evidências e `bindingChecksum`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="CodeDeliveryValidation"></a>CodeDeliveryValidation

```ts signature
export type CodeDeliveryValidation =
  | {
      ok: true;
      contract: CodeDeliveryContract;
      summary: CodeDeliverySummary;
    }
  | { ok: false; reasons: CodeDeliveryRefusalReason[]; error: string };
```

Resultado da validação do Contrato de entrega de código: sucesso com `contract` e `summary`, ou falha com `reasons` e `error`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="VerificationCommand"></a>VerificationCommand

```ts signature
export interface VerificationCommand {
  name: string;
  command: string;
}
```

Comando de verificação determinística do Runner: `name` e `command`.

**Learn:** [Contrato de entrega de código](../../learn/delivery.md#contrato-de-entrega-de-codigo)

## <a id="INTEGRATION_VALIDATION_ARTIFACT_KIND"></a>INTEGRATION_VALIDATION_ARTIFACT_KIND

```ts signature
export declare const INTEGRATION_VALIDATION_ARTIFACT_KIND: "integration-validation";
```

Tipo do artefato da Task Integration validation: `"integration-validation"`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="INTEGRATION_VALIDATION_REFUSAL_REASONS"></a>INTEGRATION_VALIDATION_REFUSAL_REASONS

```ts signature
export declare const INTEGRATION_VALIDATION_REFUSAL_REASONS: readonly ["missing", "invalid", "missing-binding", "binding-mismatch", "evaluated-commit-mismatch", "base-mismatch", "run-mismatch", "conflict-files-invalid", "evidence-missing", "evidence-corrupt", "binding-checksum-mismatch"];
```

Razões de recusa na validação do artefato da Task Integration validation, na ordem canônica: `missing`, `invalid`, `missing-binding`, `binding-mismatch`, `evaluated-commit-mismatch`, `base-mismatch`, `run-mismatch`, `conflict-files-invalid`, `evidence-missing`, `evidence-corrupt` e `binding-checksum-mismatch`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="INTEGRATION_VALIDATION_REQUIRED_EVIDENCE"></a>INTEGRATION_VALIDATION_REQUIRED_EVIDENCE

```ts signature
export declare const INTEGRATION_VALIDATION_REQUIRED_EVIDENCE: readonly ["report", "run-summary"];
```

Evidências obrigatórias do artefato da Task Integration validation: `report` e `run-summary`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="INTEGRATION_VALIDATION_VERDICTS"></a>INTEGRATION_VALIDATION_VERDICTS

```ts signature
export declare const INTEGRATION_VALIDATION_VERDICTS: readonly ["valid", "conflict"];
```

Vereditos do artefato da Task Integration validation: `valid` e `conflict`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="INTEGRATION_VALIDATION_VERSION"></a>INTEGRATION_VALIDATION_VERSION

```ts signature
export declare const INTEGRATION_VALIDATION_VERSION: 1;
```

Versão do artefato da Task Integration validation: `1`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="createIntegrationValidationArtifact"></a>createIntegrationValidationArtifact

```ts signature
export declare function createIntegrationValidationArtifact(input: IntegrationValidationInput): IntegrationValidationArtifact;
```

Cria um artefato da Task Integration validation a partir da entrada: deduplica e ordena `conflictFiles`, presume `alreadyIntegrated` falso e `reviewRunId`, `sourceBaseRef`, `sourceBaseCommit` e `composedTree` nulos quando omitidos, calcula o checksum de vínculo, valida e lança `Error` com os motivos quando inválido. Retorna o artefato validado.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="integrationValidationBindingChecksum"></a>integrationValidationBindingChecksum

```ts signature
export declare function integrationValidationBindingChecksum(validation: Omit<IntegrationValidationArtifact, "bindingChecksum">): string;
```

Calcula o checksum SHA-256 canônico do vínculo do artefato da Task Integration validation, excluindo `bindingChecksum`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="parseIntegrationValidationArtifact"></a>parseIntegrationValidationArtifact

```ts signature
export declare function parseIntegrationValidationArtifact(content: string, context?: IntegrationValidationValidationContext): IntegrationValidationValidation;
```

Lê o conteúdo JSON de um artefato `integration-validation` e o valida com o contexto opcional. JSON inválido retorna `{ ok: false, reasons: ["invalid"], error }`; caso contrário retorna o resultado da validação.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="summarizeIntegrationValidation"></a>summarizeIntegrationValidation

```ts signature
export declare function summarizeIntegrationValidation(validation: IntegrationValidationArtifact): IntegrationValidationSummary;
```

Resume um artefato da Task Integration validation com os mesmos campos de vínculo, base de origem, veredito, conflitos, `composedTree`, `alreadyIntegrated`, evidências e `bindingChecksum`, sem compartilhar os arrays.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="validateIntegrationValidationArtifact"></a>validateIntegrationValidationArtifact

```ts signature
export declare function validateIntegrationValidationArtifact(raw: unknown, context?: IntegrationValidationValidationContext): IntegrationValidationValidation;
```

Valida um artefato da Task Integration validation desconhecido. Exige versão 1, `validationRunId`, `sourceRunId`, `baseRef`, `baseCommit` e `evaluatedCommit` válidos, veredito `valid` ou `conflict`, `composedTree` SHA-1 no veredito `valid`, `conflictFiles` seguros e coerentes com o veredito, evidências únicas com checksum SHA-256 incluindo `report` e `run-summary`, e `bindingChecksum` canônico. Com `expectedBinding`, divergências geram `run-mismatch`, `binding-mismatch`, `base-mismatch` ou `evaluated-commit-mismatch`; com `persistedEvidence`, cada evidência precisa existir com o mesmo checksum. Retorna `{ ok: true, validation, summary }` ou `{ ok: false, reasons, error }`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationArtifact"></a>IntegrationValidationArtifact

```ts signature
export interface IntegrationValidationArtifact {
  version: 1;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string;
}
```

Artefato versionado da Task Integration validation: Runs de validação, origem e revisão, `baseRef`, `baseCommit`, `evaluatedCommit`, bases de origem, veredito, arquivos em conflito, árvore composta, `alreadyIntegrated`, evidências e `bindingChecksum`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationEvidence"></a>IntegrationValidationEvidence

```ts signature
export interface IntegrationValidationEvidence {
  kind: string;
  checksum: string;
  bytes: number;
}
```

Evidência checksumada da Task Integration validation: `kind`, `checksum` SHA-256 e `bytes`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationExpectedBinding"></a>IntegrationValidationExpectedBinding

```ts signature
export interface IntegrationValidationExpectedBinding {
  validationRunId?: string;
  sourceRunId?: string;
  reviewRunId?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  sourceBaseRef?: string | null;
  sourceBaseCommit?: string | null;
}
```

Vínculo esperado para validar um artefato da Task Integration validation: campos opcionais de Run de validação, Run de origem, Run de revisão, base, commit avaliado e bases de origem.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationInput"></a>IntegrationValidationInput

```ts signature
export interface IntegrationValidationInput {
  validationRunId: string;
  sourceRunId: string;
  reviewRunId?: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef?: string | null;
  sourceBaseCommit?: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles?: readonly string[];
  composedTree?: string | null;
  alreadyIntegrated?: boolean;
  evidence: IntegrationValidationEvidence[];
}
```

Entrada para criar um artefato da Task Integration validation: Runs de validação, origem e revisão, `baseRef`, `baseCommit`, `evaluatedCommit`, bases de origem opcionais, veredito, arquivos em conflito, `composedTree`, `alreadyIntegrated` e evidências.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationRefusalReason"></a>IntegrationValidationRefusalReason

```ts signature
export type IntegrationValidationRefusalReason = (typeof INTEGRATION_VALIDATION_REFUSAL_REASONS)[number];
```

Razão de recusa do artefato da Task Integration validation, derivada dos motivos canônicos.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationSummary"></a>IntegrationValidationSummary

```ts signature
export interface IntegrationValidationSummary {
  version: 1;
  validationRunId: string;
  sourceRunId: string;
  reviewRunId: string | null;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  sourceBaseRef: string | null;
  sourceBaseCommit: string | null;
  verdict: IntegrationValidationVerdict;
  conflictFiles: string[];
  composedTree: string | null;
  alreadyIntegrated: boolean;
  evidence: IntegrationValidationEvidence[];
  bindingChecksum: string;
}
```

Resumo do artefato da Task Integration validation com os mesmos campos de vínculo, veredito, conflitos, evidências e checksum.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationValidation"></a>IntegrationValidationValidation

```ts signature
export type IntegrationValidationValidation =
  | {
      ok: true;
      validation: IntegrationValidationArtifact;
      summary: IntegrationValidationSummary;
    }
  | {
      ok: false;
      reasons: IntegrationValidationRefusalReason[];
      error: string;
    };
```

Resultado da validação do artefato da Task Integration validation: sucesso com `validation` e `summary`, ou falha com `reasons` e `error`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationValidationContext"></a>IntegrationValidationValidationContext

```ts signature
export interface IntegrationValidationValidationContext {
  expectedBinding?: IntegrationValidationExpectedBinding;
  persistedEvidence?: Readonly<Record<string, string>>;
}
```

Contexto opcional de validação de integração: `expectedBinding` para conferir o vínculo e `persistedEvidence` para exigir o checksum persistido de cada evidência.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="IntegrationValidationVerdict"></a>IntegrationValidationVerdict

```ts signature
export type IntegrationValidationVerdict = (typeof INTEGRATION_VALIDATION_VERDICTS)[number];
```

Veredito da Task Integration validation: `valid` ou `conflict`.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="DEFAULT_CLEANUP_POLICY"></a>DEFAULT_CLEANUP_POLICY

```ts signature
export declare const DEFAULT_CLEANUP_POLICY: CleanupPolicy;
```

Política padrão de Limpeza: TTLs padrão por tipo de recurso, orçamento de cache de 1 GiB (`1024 * 1024 * 1024` bytes) e `diskPressureFreeMb` de 8 GiB (`8 * 1024` MB).

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="evaluateCacheBudget"></a>evaluateCacheBudget

```ts signature
export declare function evaluateCacheBudget(resources: CacheBudgetResource[], policy: Pick<CleanupPolicy, "cacheBudgetBytes" | "cacheBudgetBytesByProject">): CacheBudgetEvaluation;
```

Avalia o Orçamento de cache por projeto e global. Agrupa recursos por `projectId` ou `null`, aplica `cacheBudgetBytesByProject[projectId]` sobre `cacheBudgetBytes`, soma `approximateBytes` válidos e, quando há excedente, seleciona os recursos mais antigos primeiro, desempatando por id, até o total caber no orçamento. Retorna `CacheBudgetEvaluation` com totais, excedente, `overBudget`, ids excedentes e resumo por projeto; sem recursos, `budgetBytes` é o orçamento global.

**Learn:** [Orçamento de cache](../../learn/context-and-recovery.md#orcamento-de-cache)

## <a id="evaluateCleanupEligibility"></a>evaluateCleanupEligibility

```ts signature
export declare function evaluateCleanupEligibility(resource: { kind: ResourceKind; createdAt?: string | null }, policy: CleanupPolicy, options?: { trigger?: CleanupTrigger; now?: Date | string; cacheExcess?: boolean }): CleanupEligibility;
```

Avalia a elegibilidade de um recurso para Limpeza por Expiração e excedente de orçamento de cache. Calcula `resourceExpiry`; `cacheExcess` só é verdadeiro para `cache` com a opção explícita. Com gatilho `periodic` ou `disk-pressure`, exige recurso expirado ou cache excedente e retorna `eligible: false` com motivo quando nenhum dos dois ocorre; sem esses gatilhos, retorna `eligible: true`. Não verifica propriedade, consumidores nem entrega persistida.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="resourceExpiry"></a>resourceExpiry

```ts signature
export declare function resourceExpiry(resource: { kind: ResourceKind; createdAt?: string | null }, policy: Pick<CleanupPolicy, "ttlSeconds">, now?: Date | string): ResourceExpiry;
```

Calcula a Expiração de um recurso pelo TTL do seu tipo em `policy.ttlSeconds`. Usa `now`, padrão data atual, e `resource.createdAt`; retorna `ResourceExpiry` com `kind`, `ageSeconds` ou `null` sem data válida, `ttlSeconds` e `expired` verdadeiro quando `ageSeconds >= ttlSeconds`. TTL ausente ou inválido conta como 0.

**Learn:** [Expiração](../../learn/context-and-recovery.md#expiracao)

## <a id="PUBLICATION_REFUSAL_REASONS"></a>PUBLICATION_REFUSAL_REASONS

```ts signature
export declare const PUBLICATION_REFUSAL_REASONS: readonly ["invalid-run-id", "invalid-branch-owner", "invalid-base-branch", "invalid-branch", "base-branch", "main-branch", "promotion", "shared-branch", "invalid-base-sha", "invalid-commit-sha", "unchanged-commit"];
```

Razões de recusa da política de Publicação de código, na ordem canônica: `invalid-run-id`, `invalid-branch-owner`, `invalid-base-branch`, `invalid-branch`, `base-branch`, `main-branch`, `promotion`, `shared-branch`, `invalid-base-sha`, `invalid-commit-sha` e `unchanged-commit`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PUBLICATION_STATUSES"></a>PUBLICATION_STATUSES

```ts signature
export declare const PUBLICATION_STATUSES: readonly ["prepared", "pushed", "published", "failed"];
```

Estados da Publicação de código: `prepared`, `pushed`, `published` e `failed`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PUBLICATION_TRANSITIONS"></a>PUBLICATION_TRANSITIONS

```ts signature
export declare const PUBLICATION_TRANSITIONS: Record<"failed" | "prepared" | "pushed" | "published", readonly ("failed" | "prepared" | "pushed" | "published")[]>;
```

Transições permitidas de estado da Publicação de código: `prepared` para `prepared`, `pushed` ou `failed`; `pushed` para `pushed`, `published` ou `failed`; `published` apenas para `published`; `failed` para `prepared` ou `failed`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="REPOSITORY_NAME_PATTERN"></a>REPOSITORY_NAME_PATTERN

```ts signature
export declare const REPOSITORY_NAME_PATTERN: RegExp;
```

Expressão regular `^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$` que valida nomes de repositório no formato `owner/name`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="RUN_BRANCH_PREFIX"></a>RUN_BRANCH_PREFIX

```ts signature
export declare const RUN_BRANCH_PREFIX: "factory/run/";
```

Prefixo dos branches próprios de Run: `"factory/run/"`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="canTransitionPublication"></a>canTransitionPublication

```ts signature
export declare function canTransitionPublication(from: PublicationStatus, to: PublicationStatus): boolean;
```

Indica se a Publicação de código pode transitar de `from` para `to` conforme as transições permitidas. Retorna `false` para estados desconhecidos.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="evaluatePublicationPolicy"></a>evaluatePublicationPolicy

```ts signature
export declare function evaluatePublicationPolicy(input: PublicationPolicyInput): PublicationPolicyDecision;
```

Avalia a política de Publicação de código para um Run. Normaliza o `runId` e o Run proprietário do branch (`branchOwnerRunId` ou `runId`), o `baseBranch` e o `branch`, cujo padrão é `factory/run/<owner>`. Recusa branch `main`, promoção de `dev` para `main`, branch igual à base, branch fora de `factory/run/<owner>`, SHAs inválidos e commit igual à base. Retorna `PublicationPolicyDecision` com `allowed`, branch e base normalizadas, `reasons` na ordem canônica, `error` ou `null` e `forcePushAllowed` verdadeiro somente quando a política permite `allowForcePush` no branch próprio.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="isRunOwnedBranch"></a>isRunOwnedBranch

```ts signature
export declare function isRunOwnedBranch(branch: string, runId: string): boolean;
```

Indica se `branch` é o branch próprio do Run, `factory/run/<runId>`, normalizando `refs/heads/` e o `runId`. Retorna `false` para `runId` inválido.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="runPublicationBranch"></a>runPublicationBranch

```ts signature
export declare function runPublicationBranch(runId: string): string;
```

Retorna o branch próprio do Run: `factory/run/<runId>` em minúsculas. Lança `Error("invalid run id")` quando o `runId` não é um UUID.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PublicationPolicyDecision"></a>PublicationPolicyDecision

```ts signature
export interface PublicationPolicyDecision {
  allowed: boolean;
  branch: string;
  baseBranch: string;
  reasons: PublicationRefusalReason[];
  error: string | null;
  forcePushAllowed: boolean;
}
```

Resultado da política de Publicação de código: `allowed`, `branch` e `baseBranch` normalizadas, `reasons`, `error` ou `null` e `forcePushAllowed`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PublicationPolicyInput"></a>PublicationPolicyInput

```ts signature
export interface PublicationPolicyInput {
  runId: string;
  branchOwnerRunId?: string;
  baseBranch: string;
  branch?: string;
  baseSha?: string;
  commitSha?: string;
  policy?: Record<string, unknown>;
}
```

Entrada da política de Publicação de código: `runId` e `baseBranch` obrigatórios; `branchOwnerRunId`, `branch`, `baseSha`, `commitSha` e `policy` opcionais.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PublicationRefusalReason"></a>PublicationRefusalReason

```ts signature
export type PublicationRefusalReason = (typeof PUBLICATION_REFUSAL_REASONS)[number];
```

Razão de recusa da política de Publicação de código, derivada dos motivos canônicos.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)

## <a id="PublicationStatus"></a>PublicationStatus

```ts signature
export type PublicationStatus = (typeof PUBLICATION_STATUSES)[number];
```

Estado da Publicação de código: `prepared`, `pushed`, `published` ou `failed`.

**Learn:** [Publicação de código](../../learn/delivery.md#publicacao-de-codigo)
