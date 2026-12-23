# Contexto, recuperação e limpeza

## <a id="evaluateCleanup"></a>evaluateCleanup

```ts signature
export declare function evaluateCleanup(candidate: CleanupCandidate, proof: DeliveryProof, options?: CleanupEvaluationOptions): CleanupDecision;
```

Decide se um recurso pode ser descartado pela Limpeza. Exige propriedade da IntraCode (`owner: "factory"`), identidade de Run, zero consumidores ativos, caminho que não seja exatamente um dos diretórios protegidos `/Users/`, `/home/`, `/System/` ou `/etc/` quando o tipo é baseado em caminho, identidade de processo não divergente quando baseado em processo, `proof.changesPresent` falso e `proof.artifactPersisted` verdadeiro. Quando `options.policy` é informada, acrescenta os motivos de elegibilidade por Expiração, Orçamento de cache ou pressão de disco. Reaproveita `options.eligibility` se fornecida e repassa `options.trigger`, `options.now` e `options.cacheExcess`. Retorna `allowed` verdadeiro somente quando não há motivos; `reasons` lista todos os impedimentos. Não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="deliveryIsPersisted"></a>deliveryIsPersisted

```ts signature
export declare function deliveryIsPersisted(proof: DeliveryProof): boolean;
```

Retorna verdadeiro somente quando `proof.artifactPersisted` é verdadeiro e `proof.changesPresent` é falso, indicando uma Entrega persistida sem alterações não persistidas. Não lança erros.

**Learn:** [Entrega persistida](../../learn/delivery.md#entrega-persistida)

## <a id="RUN_CONTEXT_VERSION"></a>RUN_CONTEXT_VERSION

```ts signature
export declare const RUN_CONTEXT_VERSION: 1;
```

Versão atual do formato canônico do Contexto do Run. Vale `1` e é gravada em `RunContextV1.version`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="SUPPORTED_RUN_CONTEXT_VERSIONS"></a>SUPPORTED_RUN_CONTEXT_VERSIONS

```ts signature
export declare const SUPPORTED_RUN_CONTEXT_VERSIONS: readonly number[];
```

Lista das versões do Contexto do Run aceitas pela validação. Contém apenas `[1]`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="DEFAULT_RUN_CONTEXT_MAX_BYTES"></a>DEFAULT_RUN_CONTEXT_MAX_BYTES

```ts signature
export declare const DEFAULT_RUN_CONTEXT_MAX_BYTES: 65536;
```

Limite padrão de tamanho serializado do Contexto do Run, em bytes (`65_536`). `buildRunContext` usa esse valor quando `options.maxBytes` não é informado.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RUN_CONTEXT_REQUIRED_ARTIFACTS"></a>RUN_CONTEXT_REQUIRED_ARTIFACTS

```ts signature
export declare const RUN_CONTEXT_REQUIRED_ARTIFACTS: string[];
```

Nomes dos artefatos obrigatórios de uma Entrega persistida: `report` e `run-summary`. É o valor padrão de `delivery.requiredArtifacts` no Contexto do Run.

**Learn:** [Entrega persistida](../../learn/delivery.md#entrega-persistida)

## <a id="RUN_CONTEXT_KIND"></a>RUN_CONTEXT_KIND

```ts signature
export declare const RUN_CONTEXT_KIND: "run-context";
```

Valor fixo do campo `kind` do Contexto do Run: `"run-context"`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RUN_LINEAGE_KINDS"></a>RUN_LINEAGE_KINDS

```ts signature
export declare const RUN_LINEAGE_KINDS: readonly ["retry", "human-response", "rework"];
```

Valores aceitos de Linhagem de um Run sucessor: `retry`, `human-response` e `rework`.

**Learn:** [Linhagem](../../learn/context-and-recovery.md#linhagem)

## <a id="RunLineageKind"></a>RunLineageKind

```ts signature
export type RunLineageKind = (typeof RUN_LINEAGE_KINDS)[number];
```

Tipo de Linhagem que relaciona um Run ao Run anterior: Retry, Resposta humana ou Rework.

**Learn:** [Linhagem](../../learn/context-and-recovery.md#linhagem)

## <a id="RUN_CONTEXT_TRUNCATABLE_FIELDS"></a>RUN_CONTEXT_TRUNCATABLE_FIELDS

```ts signature
export declare const RUN_CONTEXT_TRUNCATABLE_FIELDS: readonly ["attempts", "previousRun.artifactChecksums", "recovery.references"];
```

Campos do Contexto do Run que podem ser truncados para respeitar o limite de bytes: `attempts`, `previousRun.artifactChecksums` e `recovery.references`. O corte acontece primeiro em `recovery.references`, depois em `previousRun.artifactChecksums` e por fim nas tentativas mais antigas de `attempts`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextTruncatedField"></a>RunContextTruncatedField

```ts signature
export type RunContextTruncatedField =
  (typeof RUN_CONTEXT_TRUNCATABLE_FIELDS)[number];
```

Nome de um campo sujeito a truncamento no Contexto do Run.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RUN_CONTEXT_DELIVERY_STATES"></a>RUN_CONTEXT_DELIVERY_STATES

```ts signature
export declare const RUN_CONTEXT_DELIVERY_STATES: readonly RunContextDeliveryState[];
```

Estados possíveis de entrega no Contexto do Run: `pending`, `persisted`, `incomplete`, `blocked`, `failed` e `unknown`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RUN_CONTEXT_CLEANUP_STATES"></a>RUN_CONTEXT_CLEANUP_STATES

```ts signature
export declare const RUN_CONTEXT_CLEANUP_STATES: readonly RunContextCleanupState[];
```

Estados possíveis de Limpeza no Contexto do Run: `pending`, `deferred`, `cleaned`, `blocked` e `unknown`.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="RunContextDeliveryState"></a>RunContextDeliveryState

```ts signature
export type RunContextDeliveryState =
  | "pending"
  | "persisted"
  | "incomplete"
  | "blocked"
  | "failed"
  | "unknown";
```

Estado da entrega registrado no Contexto do Run.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextCleanupState"></a>RunContextCleanupState

```ts signature
export type RunContextCleanupState =
  | "pending"
  | "deferred"
  | "cleaned"
  | "blocked"
  | "unknown";
```

Estado da Limpeza registrado no Contexto do Run.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="RUN_CONTEXT_AVAILABILITY_REASONS"></a>RUN_CONTEXT_AVAILABILITY_REASONS

```ts signature
export declare const RUN_CONTEXT_AVAILABILITY_REASONS: readonly ["missing", "corrupt", "invalid", "forbidden-content", "unsupported-version", "divergent"];
```

Motivos possíveis de indisponibilidade do Contexto do Run: `missing`, `corrupt`, `invalid`, `forbidden-content`, `unsupported-version` e `divergent`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextAvailabilityReason"></a>RunContextAvailabilityReason

```ts signature
export type RunContextAvailabilityReason =
  (typeof RUN_CONTEXT_AVAILABILITY_REASONS)[number];
```

Motivo de indisponibilidade do Contexto do Run em um resumo ou envelope.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextSummary"></a>RunContextSummary

```ts signature
export interface RunContextSummary {
  available: boolean;
  version?: number;
  checksum?: string;
  reason?: RunContextAvailabilityReason;
  finalized?: boolean;
  executionChecksum?: string;
}
```

Resumo de disponibilidade do Contexto do Run: indicador `available`, versão, checksum, motivo quando indisponível, indicador `finalized` e checksum do Snapshot de execução.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextEnvelope"></a>RunContextEnvelope

```ts signature
export interface RunContextEnvelope extends RunContextSummary {
  runId: string;
  content?: string;
  context?: RunContextV1;
}
```

Resumo de disponibilidade do Contexto do Run acompanhado de `runId`, do conteúdo serializado opcional e do contexto desserializado opcional.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextPolicySummary"></a>RunContextPolicySummary

```ts signature
export interface RunContextPolicySummary {
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
}
```

Resumo sanitizado da política do projeto no Contexto do Run: teto de Autonomia, modelos permitidos e máximo de tentativas.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextAttempt"></a>RunContextAttempt

```ts signature
export interface RunContextAttempt {
  attempt: number;
  model: string;
  effort: string | null;
  outcome: "failed" | "succeeded" | "selected" | null;
  fallbackReason: string | null;
}
```

Registro canônico de uma tentativa no Contexto do Run: número, modelo, esforço, desfecho (`failed`, `succeeded`, `selected` ou nulo) e motivo de Fallback.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextArtifact"></a>RunContextArtifact

```ts signature
export interface RunContextArtifact {
  kind: string;
  path: string;
  checksum: string;
}
```

Referência a um artefato verificado do Run: tipo, caminho e checksum.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextDeliveryProof"></a>RunContextDeliveryProof

```ts signature
export interface RunContextDeliveryProof {
  artifactPersisted: boolean;
  changesPresent: boolean;
  commitPersisted: boolean;
  bundlePersisted: boolean;
}
```

Prova booleana da entrega no Contexto do Run: artefato persistido, alterações presentes, commit persistido e bundle persistido.

**Learn:** [Entrega persistida](../../learn/delivery.md#entrega-persistida)

## <a id="RunContextDelivery"></a>RunContextDelivery

```ts signature
export interface RunContextDelivery {
  state: RunContextDeliveryState;
  proof: RunContextDeliveryProof | null;
  requiredArtifacts: string[];
}
```

Estado da entrega no Contexto do Run, prova associada ou nula e artefatos obrigatórios.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextCleanup"></a>RunContextCleanup

```ts signature
export interface RunContextCleanup {
  state: RunContextCleanupState;
  worktreeRemoved: boolean | null;
  reasons: string[];
  resourcesRemoved: string[];
  resourcesPreserved: string[];
  recoveryReferences: string[];
}
```

Estado da Limpeza no Contexto do Run: indicador de remoção da worktree, motivos, recursos removidos, recursos preservados e referências de Recuperação.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="RunContextRecoveryReference"></a>RunContextRecoveryReference

```ts signature
export interface RunContextRecoveryReference {
  kind: "artifact" | "recovery-area";
  artifactKind: string | null;
  checksum: string | null;
  path: string | null;
}
```

Referência de Recuperação no Contexto do Run: aponta um artefato (tipo e checksum) ou uma área de recuperação (caminho).

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunContextRecovery"></a>RunContextRecovery

```ts signature
export interface RunContextRecovery {
  references: RunContextRecoveryReference[];
}
```

Conjunto de referências de Recuperação disponíveis no Contexto do Run.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunContextPreviousRunArtifact"></a>RunContextPreviousRunArtifact

```ts signature
export interface RunContextPreviousRunArtifact {
  kind: string;
  checksum: string;
}
```

Tipo e checksum de um artefato do Run anterior.

**Learn:** [Run anterior](../../learn/context-and-recovery.md#run-anterior)

## <a id="RunContextPreviousRun"></a>RunContextPreviousRun

```ts signature
export interface RunContextPreviousRun {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  contextVersion: number | null;
  contextChecksum: string | null;
  baseCommit: string | null;
  deliveryState: RunContextDeliveryState;
  cleanupState: RunContextCleanupState;
  artifactChecksums: RunContextPreviousRunArtifact[];
}
```

Resumo verificável do Run anterior incluído no Contexto do Run de um sucessor: identidade, tipo de Linhagem, status, versão e checksum do contexto anterior, commit base, estados de entrega e Limpeza e checksums de artefatos.

**Learn:** [Run anterior](../../learn/context-and-recovery.md#run-anterior)

## <a id="RunContextTruncated"></a>RunContextTruncated

```ts signature
export interface RunContextTruncated {
  fields: RunContextTruncatedField[];
}
```

Registro dos campos do Contexto do Run que foram truncados para caber no limite de bytes.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextV1"></a>RunContextV1

```ts signature
export interface RunContextV1 {
  version: 1;
  kind: "run-context";
  run: {
    id: string;
    task: TaskKind;
    ticketRef: string;
    prompt: string;
    createdAt: string;
  };
  project: {
    id: string;
    name: string;
    baseBranch: string;
    policySummary: RunContextPolicySummary;
  };
  base: {
    ref: string | null;
    commit: string | null;
  };
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources: string[];
  };
  attempts: RunContextAttempt[];
  artifacts: RunContextArtifact[];
  delivery: RunContextDelivery;
  cleanup: RunContextCleanup;
  recovery: RunContextRecovery;
  previousRun: RunContextPreviousRun | null;
  truncated: RunContextTruncated;
}
```

Formato versionado e canônico do Contexto do Run (`version: 1`, `kind: "run-context"`), com fatos do Run, projeto, base, requisitos, tentativas, artefatos, entrega, Limpeza, Recuperação, Run anterior e truncamento.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContext"></a>RunContext

```ts signature
export type RunContext = RunContextV1;
```

Alias do formato atual do Contexto do Run (`RunContextV1`).

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextAttemptInput"></a>RunContextAttemptInput

```ts signature
export interface RunContextAttemptInput {
  attempt: number;
  model: string;
  effort?: string | null;
  outcome?: RunContextAttempt["outcome"];
  fallbackReason?: string | null;
}
```

Entrada para montar uma tentativa no Contexto do Run. Campos opcionais recebem `null` quando ausentes.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextRecoveryReferenceInput"></a>RunContextRecoveryReferenceInput

```ts signature
export interface RunContextRecoveryReferenceInput {
  kind: "artifact" | "recovery-area";
  artifactKind?: string | null;
  checksum?: string | null;
  path?: string | null;
}
```

Entrada para uma referência de Recuperação. Campos opcionais recebem `null` quando ausentes.

**Learn:** [Recuperação](../../learn/context-and-recovery.md#recuperacao)

## <a id="RunContextPreviousRunInput"></a>RunContextPreviousRunInput

```ts signature
export interface RunContextPreviousRunInput {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  contextVersion: number | null;
  contextChecksum: string | null;
  baseCommit: string | null;
  deliveryState: RunContextDeliveryState;
  cleanupState: RunContextCleanupState;
  artifactChecksums?: RunContextPreviousRunArtifact[];
}
```

Entrada para o resumo do Run anterior; `artifactChecksums` é opcional.

**Learn:** [Run anterior](../../learn/context-and-recovery.md#run-anterior)

## <a id="RunContextInput"></a>RunContextInput

```ts signature
export interface RunContextInput {
  run: {
    id: string;
    task: TaskKind;
    ticketRef: string;
    prompt: string;
    createdAt: string;
  };
  project: {
    id: string;
    name: string;
    baseBranch: string;
    policy?: Record<string, unknown>;
  };
  base: {
    ref: string | null;
    commit: string | null;
  };
  requirements: {
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    sharedResources?: string[];
  };
  attempts?: RunContextAttemptInput[];
  artifacts?: RunContextArtifact[];
  delivery?: {
    state?: RunContextDeliveryState;
    proof?: RunContextDeliveryProof | null;
    requiredArtifacts?: string[];
  };
  cleanup?: {
    state?: RunContextCleanupState;
    worktreeRemoved?: boolean | null;
    reasons?: string[];
    resourcesRemoved?: string[];
    resourcesPreserved?: string[];
    recoveryReferences?: string[];
  };
  recovery?: {
    references?: RunContextRecoveryReferenceInput[];
  };
  previousRun?: RunContextPreviousRunInput | null;
}
```

Entrada de `buildRunContext` com os fatos persistidos do Run, projeto, base, requisitos, tentativas, artefatos, entrega, Limpeza, Recuperação e Run anterior. Campos opcionais são normalizados e ordenados antes da serialização.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextValidationReason"></a>RunContextValidationReason

```ts signature
export type RunContextValidationReason =
  | "invalid"
  | "missing-field"
  | "forbidden-content"
  | "unsupported-version"
  | "checksum-mismatch";
```

Motivos de falha na validação do Contexto do Run: `invalid`, `missing-field`, `forbidden-content`, `unsupported-version` e `checksum-mismatch`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextValidation"></a>RunContextValidation

```ts signature
export type RunContextValidation =
  | { ok: true; value: RunContextV1 }
  | {
      ok: false;
      reason: RunContextValidationReason;
      details?: string[];
    };
```

Resultado da validação do Contexto do Run: sucesso com o valor normalizado ou falha com motivo e detalhes opcionais.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextErrorReason"></a>RunContextErrorReason

```ts signature
export type RunContextErrorReason =
  | "invalid"
  | "missing-field"
  | "forbidden-content"
  | "unsupported-version"
  | "too-large"
  | "checksum-mismatch";
```

Motivos de erro ao empacotar ou validar o Contexto do Run: `invalid`, `missing-field`, `forbidden-content`, `unsupported-version`, `too-large` e `checksum-mismatch`.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="RunContextError"></a>RunContextError

```ts signature
export declare class RunContextError extends Error {
  readonly reason: RunContextErrorReason;
  readonly details: string[];
  constructor(reason: RunContextErrorReason, message: string, details?: string[]);
}
```

Erro seguro de empacotamento ou validação do Contexto do Run. Expõe `reason`, `details` e `name`; mensagens e detalhes contêm apenas códigos e caminhos de campo, nunca o valor rejeitado. O construtor recebe o motivo, a mensagem e detalhes opcionais.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="isPlainObject"></a>isPlainObject

```ts signature
export declare function isPlainObject(value: unknown): value is Record<string, unknown>;
```

Guarda de tipo que retorna verdadeiro quando `value` é um objeto não nulo e não é um array. Não lança erros.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="buildRunContext"></a>buildRunContext

```ts signature
export declare function buildRunContext(input: RunContextInput, options?: { maxBytes?: number }): RunContextV1;
```

Monta o Contexto do Run canônico a partir de `RunContextInput`. Normaliza e ordena tentativas, artefatos, referências de Recuperação, políticas e requisitos, deriva referências de Recuperação dos artefatos e trunca progressivamente `recovery.references`, `previousRun.artifactChecksums` e as tentativas mais antigas para respeitar `options.maxBytes` (padrão `DEFAULT_RUN_CONTEXT_MAX_BYTES`), registrando os campos em `truncated.fields`. Valida o contexto inicial e final e retorna o `RunContextV1` normalizado. Lança `RunContextError` com motivo `invalid` para `maxBytes` não inteiro positivo; com motivo `invalid`, `missing-field`, `forbidden-content` ou `unsupported-version` quando a validação falha; e com motivo `too-large` quando o contexto truncado ainda excede o limite.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="serializeRunContext"></a>serializeRunContext

```ts signature
export declare function serializeRunContext(context: RunContextV1): string;
```

Serializa canonicamente um `RunContextV1` com `JSON.stringify`, normalizando e ordenando os campos. Retorna o texto JSON canônico; não lança erros.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="runContextChecksum"></a>runContextChecksum

```ts signature
export declare function runContextChecksum(content: string): string;
```

Calcula o checksum SHA-256 em hexadecimal do conteúdo UTF-8 do Contexto do Run. Retorna 64 caracteres hexadecimais; não lança erros.

**Learn:** [Snapshot de execução](../../learn/context-and-recovery.md#snapshot-de-execucao)

## <a id="validateRunContext"></a>validateRunContext

```ts signature
export declare function validateRunContext(raw: unknown): RunContextValidation;
```

Valida um objeto ou uma string JSON do Contexto do Run: rejeita JSON inválido, conteúdo proibido (chaves sensíveis ou padrões de segredo), versão ausente ou não suportada, campos faltantes ou inesperados, formato inválido e serialização não canônica. Retorna `{ ok: true, value }` normalizado ou `{ ok: false, reason, details }`; não lança erros.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="verifyRunContext"></a>verifyRunContext

```ts signature
export declare function verifyRunContext(content: string, expectedChecksum: string): RunContextValidation;
```

Confere o checksum SHA-256 de `content` contra `expectedChecksum`, sem distinguir maiúsculas de minúsculas. Se coincidir, valida o conteúdo com `validateRunContext`. Retorna `RunContextValidation` com falha `checksum-mismatch` quando os checksums diferem e `invalid` quando os argumentos não são strings; não lança erros.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="isRunLineageKind"></a>isRunLineageKind

```ts signature
export declare function isRunLineageKind(value: unknown): value is RunLineageKind;
```

Guarda de tipo que retorna verdadeiro quando `value` é uma string igual a `retry`, `human-response` ou `rework`.

**Learn:** [Linhagem](../../learn/context-and-recovery.md#linhagem)

## <a id="isGitCommitSha"></a>isGitCommitSha

```ts signature
export declare function isGitCommitSha(value: unknown): value is string;
```

Guarda de tipo que retorna verdadeiro quando `value` é uma string de 40 caracteres hexadecimais minúsculos representando um commit Git.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="matchesRunContext"></a>matchesRunContext

```ts signature
export declare function matchesRunContext(actual: RunContextV1, expected: RunContextV1): boolean;
```

Compara dois `RunContextV1` pela serialização canônica exata. Retorna verdadeiro quando são iguais campo a campo depois da normalização.

**Learn:** [Contexto finalizado](../../learn/context-and-recovery.md#contexto-finalizado)

## <a id="matchesRunContextExecutionSnapshot"></a>matchesRunContextExecutionSnapshot

```ts signature
export declare function matchesRunContextExecutionSnapshot(actual: RunContextV1, expectedFinal: RunContextV1): boolean;
```

Valida um Snapshot de execução contra o Contexto do Run final esperado. Exige entrega `pending` sem prova, Limpeza `pending` sem ações e fatos do Run, projeto, base, requisitos e Run anterior iguais; aceita apenas artefatos contidos nos finais, tentativas compatíveis com a progressão, referências de Recuperação coerentes com os artefatos e marcadores de truncamento consistentes. Retorna booleano; não lança erros.

**Learn:** [Snapshot de execução](../../learn/context-and-recovery.md#snapshot-de-execucao)

## <a id="summarizeInventory"></a>summarizeInventory

```ts signature
export declare function summarizeInventory(resources: InventoryResource[], generatedAt?: string): PendingResourceSummary;
```

Agrega o inventário local no resumo de pendências enviado no heartbeat do Runner. Conta recursos próprios e desconhecidos por tipo, soma bytes aproximados e calcula a maior idade em segundos a partir de `createdAt`; usa `Date.now()` se `generatedAt` não for uma data válida. Retorna `PendingResourceSummary` com totais, `byKind`, `generatedAt` e `oldestAgeSeconds`; não preenche `cacheBudget` e não lança erros.

**Learn:** [Limpeza](../../learn/context-and-recovery.md#limpeza)

## <a id="PROOF_KINDS"></a>PROOF_KINDS

```ts signature
export declare const PROOF_KINDS: readonly ["delivery", "verification", "review", "validation"];
```

Tipos de Prova registrados pelo Orchestrator: `delivery`, `verification`, `review` e `validation`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofKind"></a>ProofKind

```ts signature
export type ProofKind = (typeof PROOF_KINDS)[number];
```

Tipo de Prova: entrega, verificação, revisão ou validação.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="PROOF_VALIDITY_STATES"></a>PROOF_VALIDITY_STATES

```ts signature
export declare const PROOF_VALIDITY_STATES: readonly ["current", "stale"];
```

Estados de validade de uma Prova: `current` e `stale`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofValidityState"></a>ProofValidityState

```ts signature
export type ProofValidityState = (typeof PROOF_VALIDITY_STATES)[number];
```

Estado de validade de uma Prova.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="PROOF_STALE_REASONS"></a>PROOF_STALE_REASONS

```ts signature
export declare const PROOF_STALE_REASONS: readonly ["base-advanced", "base-ref-mismatch", "evaluated-commit-mismatch"];
```

Motivos de obsolescência de uma Prova: `base-advanced`, `base-ref-mismatch` e `evaluated-commit-mismatch`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofStaleReason"></a>ProofStaleReason

```ts signature
export type ProofStaleReason = (typeof PROOF_STALE_REASONS)[number];
```

Motivo pelo qual uma Prova ficou obsoleta.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="PROOF_READINESS_MODES"></a>PROOF_READINESS_MODES

```ts signature
export declare const PROOF_READINESS_MODES: readonly ["acceptance", "integration"];
```

Modos de avaliação de prontidão de Provas: `acceptance` e `integration`.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="ProofReadinessMode"></a>ProofReadinessMode

```ts signature
export type ProofReadinessMode = (typeof PROOF_READINESS_MODES)[number];
```

Modo de avaliação de prontidão: aceite ou integração.

**Learn:** [Modelo de aceite](../../learn/delivery.md#modelo-de-aceite)

## <a id="PROOF_READINESS_REASONS"></a>PROOF_READINESS_REASONS

```ts signature
export declare const PROOF_READINESS_REASONS: readonly ["run-not-succeeded", "base-unobserved", "missing-proof", "stale-proof", "review-not-approved", "validation-not-valid"];
```

Motivos que impedem a prontidão de Provas: `run-not-succeeded`, `base-unobserved`, `missing-proof`, `stale-proof`, `review-not-approved` e `validation-not-valid`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofReadinessReason"></a>ProofReadinessReason

```ts signature
export type ProofReadinessReason = (typeof PROOF_READINESS_REASONS)[number];
```

Motivo de recusa na avaliação de prontidão de Provas.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="PROOF_BINDING_REFUSAL_REASONS"></a>PROOF_BINDING_REFUSAL_REASONS

```ts signature
export declare const PROOF_BINDING_REFUSAL_REASONS: readonly ["missing", "invalid-run-id", "invalid-kind", "invalid-base-ref", "invalid-base-commit", "invalid-evaluated-commit"];
```

Motivos de recusa do vínculo de uma Prova: `missing`, `invalid-run-id`, `invalid-kind`, `invalid-base-ref`, `invalid-base-commit` e `invalid-evaluated-commit`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofBindingRefusalReason"></a>ProofBindingRefusalReason

```ts signature
export type ProofBindingRefusalReason =
  (typeof PROOF_BINDING_REFUSAL_REASONS)[number];
```

Motivo de recusa do vínculo de uma Prova.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofBinding"></a>ProofBinding

```ts signature
export interface ProofBinding {
  runId: string;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}
```

Vínculo de uma Prova ao Run e aos commits: `runId`, `kind`, `baseRef`, `baseCommit` e `evaluatedCommit`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofBindingValidation"></a>ProofBindingValidation

```ts signature
export type ProofBindingValidation =
  | { ok: true; binding: ProofBinding }
  | {
      ok: false;
      reasons: ProofBindingRefusalReason[];
      error: string;
    };
```

Resultado da validação do vínculo de uma Prova: sucesso com `binding` ou falha com `reasons` e `error`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="validateProofBinding"></a>validateProofBinding

```ts signature
export declare function validateProofBinding(raw: unknown): ProofBindingValidation;
```

Valida um vínculo bruto de Prova: exige objeto, `runId` não vazio, `kind` em `PROOF_KINDS`, `baseRef` sem espaços ou caracteres de controle com até 512 caracteres, e `baseCommit` e `evaluatedCommit` como commits Git de 40 hexadecimais. Retorna `{ ok: true, binding }` com campos aparados ou `{ ok: false, reasons, error }`; não lança erros.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofBaseFacts"></a>ProofBaseFacts

```ts signature
export interface ProofBaseFacts {
  baseRef: string;
  baseCommit: string;
}
```

Fatos da Base do projeto registrados em uma Prova: `baseRef` e `baseCommit`.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="CurrentProjectBase"></a>CurrentProjectBase

```ts signature
export interface CurrentProjectBase {
  ref: string;
  commit: string;
}
```

Ref e commit atuais observados pelo Orchestrator para a Base do projeto.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="ProofBaseComparison"></a>ProofBaseComparison

```ts signature
export interface ProofBaseComparison {
  validity: ProofValidityState;
  stale: boolean;
  reasons: ProofStaleReason[];
  staleReason: ProofStaleReason | null;
  proofBase: { ref: string; commit: string };
  currentBase: { ref: string; commit: string };
}
```

Resultado da comparação de uma Prova com a Base do projeto atual: validade, indicador `stale`, motivos ordenados, primeiro motivo e as duas bases comparadas.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="compareProofToBase"></a>compareProofToBase

```ts signature
export declare function compareProofToBase(proof: ProofBaseFacts, currentBase: CurrentProjectBase): ProofBaseComparison;
```

Compara `proof.baseCommit` e `proof.baseRef` com a Base do projeto atual. Marca `base-advanced` quando o commit difere e `base-ref-mismatch` quando a ref difere; retorna validade `stale` ou `current`, motivos ordenados e o primeiro motivo. Não lança erros.

**Learn:** [Base do projeto](../../learn/context-and-recovery.md#base-do-projeto)

## <a id="ProofReadinessProof"></a>ProofReadinessProof

```ts signature
export interface ProofReadinessProof extends ProofBaseFacts {
  id?: string;
  kind: ProofKind;
  evaluatedCommit: string;
  validity?: ProofValidityState;
  staleReason?: ProofStaleReason | null;
}
```

Fatos mínimos de uma Prova para avaliação de prontidão: base, tipo, commit avaliado e validade ou motivo de obsolescência opcionais.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="StaleProofSummary"></a>StaleProofSummary

```ts signature
export interface StaleProofSummary {
  id: string | null;
  kind: ProofKind;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  reasons: ProofStaleReason[];
}
```

Resumo de uma Prova considerada obsoleta na avaliação de prontidão, com identificador opcional, tipo, base, commit avaliado e motivos.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofReadinessRequiredAction"></a>ProofReadinessRequiredAction

```ts signature
export type ProofReadinessRequiredAction =
  | "new-execution"
  | "rework"
  | "human-approval";
```

Ação exigida possível quando a prontidão é recusada: `new-execution`, `rework` ou `human-approval`.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofReadinessDecision"></a>ProofReadinessDecision

```ts signature
export interface ProofReadinessDecision {
  allowed: boolean;
  mode: ProofReadinessMode;
  reasons: ProofReadinessReason[];
  requiredKinds: ProofKind[];
  missingKinds: ProofKind[];
  staleProofs: StaleProofSummary[];
  requiredAction: ProofReadinessRequiredAction | null;
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit: string | null;
  error: string | null;
}
```

Resultado da avaliação de prontidão de Provas: permissão, modo, motivos, tipos obrigatórios e ausentes, provas obsoletas, ação exigida, base atual, commit esperado e mensagem de erro.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="ProofReviewFacts"></a>ProofReviewFacts

```ts signature
export interface ProofReviewFacts {
  reviewRunId?: string;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  reviewer?: unknown;
}
```

Fatos opcionais de uma Revisão automatizada usados na avaliação de prontidão: Run, status, veredito, base, commit avaliado e revisor.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="ProofValidationFacts"></a>ProofValidationFacts

```ts signature
export interface ProofValidationFacts {
  validationRunId?: string;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  conflictFiles?: string[];
}
```

Fatos opcionais de uma Task Integration validation usados na avaliação de prontidão: Run, status, veredito, base, commit avaliado e arquivos em conflito.

**Learn:** [Task Integration validation](../../learn/context-and-recovery.md#task-integration-validation)

## <a id="evaluateProofReadiness"></a>evaluateProofReadiness

```ts signature
export declare function evaluateProofReadiness(input: {
  mode: ProofReadinessMode;
  proofs: readonly ProofReadinessProof[];
  currentBase: CurrentProjectBase | null;
  expectedEvaluatedCommit?: string | null;
  review?: ProofReviewFacts | null;
  validation?: ProofValidationFacts | null;
  /**
   * Write deliveries (such as Ratchet) must also prove that the independent
   * review approved the exact evaluated commit on the current base. This is
   * opt-in so read tasks and generic integration contracts keep their shape.
   */
  requireReviewProof?: boolean;
}): ProofReadinessDecision;
```

Avalia se as Provas permitem aceite (`acceptance`, exige `delivery`, `verification` e `review`) ou integração (`integration`, exige `delivery`, `verification` e `validation`, ou também `review` quando `requireReviewProof` é verdadeiro). Verifica existência da Base do projeto (`base-unobserved`), Provas ausentes (`missing-proof`), obsolescência contra a base atual e o commit avaliado esperado, inclusive fatos de revisão e validação (`stale-proof`), validação inválida ou em conflito (`validation-not-valid`) e revisão não aprovada (`review-not-approved`). Retorna a decisão com `allowed`, `reasons`, `requiredKinds`, `missingKinds`, `staleProofs`, `expectedEvaluatedCommit`, `error` e `requiredAction`. A ação exigida é `rework` quando há revisão obsoleta, revisão com achados (`findings`) ou conflito de validação; nos demais casos de recusa, `new-execution`; quando permitido, `null`. Não lança erros.

**Learn:** [Prova](../../learn/context-and-recovery.md#prova)

## <a id="redactSensitiveText"></a>redactSensitiveText

```ts signature
export declare function redactSensitiveText(value: string, knownSecrets?: readonly (string | null | undefined)[]): string;
```

Substitui por `[redacted]` cada ocorrência de segredos conhecidos informados em `knownSecrets` (strings não vazias, aplicadas da maior para a menor) e dos padrões sensíveis reconhecidos: chaves privadas PEM, tokens `Bearer`, chaves `sk-`, `ghp_` e `AKIA`, atribuições de api key/secret/token/password/authorization e credenciais em URL. Retorna o texto limpo; não lança erros.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="containsSensitiveText"></a>containsSensitiveText

```ts signature
export declare function containsSensitiveText(value: string, knownSecrets?: readonly (string | null | undefined)[]): boolean;
```

Retorna verdadeiro quando `redactSensitiveText(value, knownSecrets)` altera `value`, indicando a presença de segredo conhecido ou padrão sensível.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="CODE_RESTORATION_REFUSAL_REASONS"></a>CODE_RESTORATION_REFUSAL_REASONS

```ts signature
export declare const CODE_RESTORATION_REFUSAL_REASONS: readonly ["missing", "corrupt", "divergent", "incomplete", "base-mismatch"];
```

Motivos de recusa de uma Prova de restauração de código, na ordem de avaliação: `missing`, `corrupt`, `divergent`, `incomplete` e `base-mismatch`.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationRefusalReason"></a>CodeRestorationRefusalReason

```ts signature
export type CodeRestorationRefusalReason =
  (typeof CODE_RESTORATION_REFUSAL_REASONS)[number];
```

Motivo de recusa de uma Prova de restauração de código.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CODE_RESTORATION_STATUSES"></a>CODE_RESTORATION_STATUSES

```ts signature
export declare const CODE_RESTORATION_STATUSES: readonly ["verified", "rejected"];
```

Estados finais de uma avaliação de restauração de código: `verified` e `rejected`.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationStatus"></a>CodeRestorationStatus

```ts signature
export type CodeRestorationStatus =
  (typeof CODE_RESTORATION_STATUSES)[number];
```

Estado final de uma Prova de restauração de código.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationFile"></a>CodeRestorationFile

```ts signature
export interface CodeRestorationFile {
  path: string;
  checksum: string;
  bytes?: number;
}
```

Arquivo registrado em uma referência de restauração: caminho relativo seguro, checksum SHA-256 e tamanho opcional em bytes.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationReference"></a>CodeRestorationReference

```ts signature
export interface CodeRestorationReference {
  baseCommit: string;
  checksum: string;
  files: CodeRestorationFile[];
  bundleChecksum?: string | null;
}
```

Referência da cópia de recuperação: commit base, checksum agregado, arquivos registrados e checksum opcional do bundle de commits locais.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationObservation"></a>CodeRestorationObservation

```ts signature
export interface CodeRestorationObservation {
  present: boolean;
  baseCommit: string | null;
  files: CodeRestorationFile[] | null;
  checksum: string | null;
  bundleChecksum?: string | null;
}
```

Observação da restauração encontrada no Runner: presença, commit base, arquivos, checksum agregado e checksum opcional do bundle.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationProof"></a>CodeRestorationProof

```ts signature
export interface CodeRestorationProof {
  status: CodeRestorationStatus;
  verified: boolean;
  reasons: CodeRestorationRefusalReason[];
  expectedBaseCommit: string | null;
  reference: CodeRestorationReference | null;
  observation: CodeRestorationObservation | null;
}
```

Resultado da avaliação de restauração: status, indicador `verified`, motivos de recusa, commit base esperado, referência e observação usadas.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="CodeRestorationProofSummary"></a>CodeRestorationProofSummary

```ts signature
export interface CodeRestorationProofSummary {
  status: CodeRestorationStatus;
  verified: boolean;
  reasons: CodeRestorationRefusalReason[];
  expectedBaseCommit: string | null;
  baseCommit: string | null;
  referenceChecksum: string | null;
  observedChecksum: string | null;
  fileCount: number;
}
```

Projeção segura de uma Prova de restauração de código para eventos de auditoria e autorização, com status, motivos, commit base esperado e observado, checksums e contagem de arquivos.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="codeRestorationChecksum"></a>codeRestorationChecksum

```ts signature
export declare function codeRestorationChecksum(files: CodeRestorationFile[], bundleChecksum?: string | null): string;
```

Calcula o checksum agregado SHA-256 da referência: entradas `path\0checksum\n` na ordem recebida, mais `bundle\0checksum\n` quando `bundleChecksum` é uma string não vazia. Retorna 64 caracteres hexadecimais; não lança erros.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="evaluateCodeRestoration"></a>evaluateCodeRestoration

```ts signature
export declare function evaluateCodeRestoration(input: {
  expectedBaseCommit: string | null;
  reference: CodeRestorationReference | null;
  observation: CodeRestorationObservation | null;
}): CodeRestorationProof;
```

Avalia uma observação de restauração contra a referência gravada e o commit base esperado. Gera Prova `verified` somente quando referência e observação existem, são válidas, têm o mesmo commit base, cada arquivo registrado foi reproduzido com o mesmo checksum, não há arquivos extras nem bundle divergente e os checksums agregados conferem. Caso contrário retorna `rejected` com motivos ordenados (`missing`, `corrupt`, `divergent`, `incomplete`, `base-mismatch`). Não lança erros.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="summarizeCodeRestorationProof"></a>summarizeCodeRestorationProof

```ts signature
export declare function summarizeCodeRestorationProof(proof: CodeRestorationProof): CodeRestorationProofSummary;
```

Produz um resumo seguro de uma Prova de restauração, copiando status, motivos, commit base e checksums e contando os arquivos da referência ou da observação. Não lança erros.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="rehydrateCodeRestorationProof"></a>rehydrateCodeRestorationProof

```ts signature
export declare function rehydrateCodeRestorationProof(value: unknown): CodeRestorationProof | null;
```

Reidrata uma Prova de restauração persistida e a reavalia a partir de `expectedBaseCommit`, `reference` e `observation`, sem confiar nos campos `status` e `verified` gravados. Retorna `null` quando o valor não é objeto ou quando nem referência nem observação são objetos; caso contrário retorna a `CodeRestorationProof` reavaliada, que pode ser `rejected`. Não lança erros.

**Learn:** [Prova de restauração de código](../../learn/context-and-recovery.md#prova-de-restauracao-de-codigo)

## <a id="findForbiddenRunContextContent"></a>findForbiddenRunContextContent

```ts signature
export declare function findForbiddenRunContextContent(value: Record<string, unknown>): string[];
```

Varre recursivamente um objeto de entrada e devolve os caminhos (`$...`) de chaves proibidas — raciocínio, transcrições, mensagens, ambiente, segredos, credenciais, tokens, sessão, headers, stdout/stderr e saídas brutas — e de strings que casam com padrões de segredo (chave privada, Bearer, chaves `sk-`, `ghp_`, `AKIA`, pares credencial:valor e URL com usuário/senha). Retorna apenas os caminhos, nunca os valores, e trata referências circulares.

**Learn:** [Contexto por Run](../../learn/context-and-recovery.md#contexto-por-run)

## <a id="CLEAN_BASE_REFUSAL_REASONS"></a>CLEAN_BASE_REFUSAL_REASONS

```ts signature
export declare const CLEAN_BASE_REFUSAL_REASONS: readonly ["missing", "corrupt", "dirty", "base-mismatch", "stale"];
```

Motivos de recusa da Prova de base limpa: ausente, corrompida, início não limpo, base diferente e detentor anterior.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="CleanBaseRefusalReason"></a>CleanBaseRefusalReason

```ts signature
export type CleanBaseRefusalReason =
  (typeof CLEAN_BASE_REFUSAL_REASONS)[number];
```

Motivo de recusa da Prova de base limpa.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="CleanBaseAttestation"></a>CleanBaseAttestation

```ts signature
export interface CleanBaseAttestation {
  baseRef: string;
  baseCommit: string;
  tree: string;
  clean: boolean;
}
```

O que o Runner observou no clone do projeto antes de criar runtime.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="CleanBaseProof"></a>CleanBaseProof

```ts signature
export interface CleanBaseProof {
  version: 1;
  runId: string;
  runnerId: string;
  fencingToken: number;
  baseRef: string;
  baseCommit: string;
  tree: string;
  /** Who read the base branch: the Orchestrator itself or only the Runner. */
  observedBy: "orchestrator" | "runner";
  attestedAt: string;
  checksum: string;
}
```

Prova emitida pelo Orchestrator. `observedBy` indica se o Orchestrator leu a branch base ou se só o Runner a leu.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="issueCleanBaseProof"></a>issueCleanBaseProof

```ts signature
export declare function issueCleanBaseProof(input: {
    runId: string;
    runnerId: string;
    fencingToken: number;
    attestation: unknown;
    expectedBaseRef: string;
    observedBaseCommit: string | null;
    now: Date;
}): {
    ok: true;
    proof: CleanBaseProof;
} | {
    ok: false;
    reason: CleanBaseRefusalReason;
};
```

Emite a prova quando a declaração descreve o ref base do projeto, um início limpo e o commit observado pelo Orchestrator, se houver. Caso contrário retorna o motivo.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="rehydrateCleanBaseProof"></a>rehydrateCleanBaseProof

```ts signature
export declare function rehydrateCleanBaseProof(value: unknown): CleanBaseProof | null;
```

Reavalia uma prova persistida. Retorna `null` se o formato ou o checksum não conferem.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="WriteOriginRun"></a>WriteOriginRun

```ts signature
export interface WriteOriginRun {
  id: string;
  task: TaskKind;
  status: string;
  fencingToken?: number;
  attempts?: readonly string[] | null;
  baseCommit?: string | null;
  result?: unknown;
  reassignments?: readonly { reason: string }[] | null;
}
```

Parte de um Run usada para decidir se pode existir trabalho anterior.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="WriteOrigin"></a>WriteOrigin

```ts signature
export type WriteOrigin =
  /** Earlier work or an inherited proof exists: the restoration gate rules. */
  | { kind: "restoration"; proof: CodeRestorationProof | null }
  /** No earlier work: a clean base proof is enough. */
  | {
      kind: "clean-base";
      proof: CleanBaseProof | null;
      reason: CleanBaseRefusalReason | null;
    };
```

Prova exigida de um Run de escrita: restauração, quando existe trabalho anterior, ou base limpa.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="resolveWriteOrigin"></a>resolveWriteOrigin

```ts signature
export declare function resolveWriteOrigin(run: WriteOriginRun, ancestors: readonly WriteOriginRun[]): WriteOrigin;
```

Decide qual prova o Run de escrita precisa. Só uma linhagem sem cópia de recuperação, execução inacabada ou reatribuição de órfão permite base limpa. `ancestors` vai do antecessor imediato ao mais antigo.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="cleanBaseAttestationPending"></a>cleanBaseAttestationPending

```ts signature
export declare function cleanBaseAttestationPending(origin: WriteOrigin): boolean;
```

Indica se o detentor atual ainda pode apresentar a base do Run.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)

## <a id="leftNothingToRestore"></a>leftNothingToRestore

```ts signature
export declare function leftNothingToRestore(run: {
  status: string;
  result?: unknown;
}): boolean;
```

Diz se um Run terminou com tudo entregue e, por isso, sem cópia para restaurar. Um Rework dele parte da base limpa.

**Learn:** [Prova de base limpa](../../learn/context-and-recovery.md#prova-de-base-limpa)
