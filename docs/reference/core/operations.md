# Operações estruturadas, manutenção e automanutenção

Exportações públicas dos módulos `commands`, `maintenance`, `operations` e `self-maintenance` de `@software-factory/core`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="interpretNaturalLanguageCommand"></a>interpretNaturalLanguageCommand

```ts signature
export declare function interpretNaturalLanguageCommand(raw: string, options?: InterpretNaturalLanguageCommandOptions): NaturalLanguageCommandInterpretation;
```

Interpreta deterministicamente um texto como proposta de Operação estruturada, sem executar efeitos. Reconhece promoção de `dev` para `main`, publicar, integrar, pausar ou retomar implementações, repetir Run bloqueado, responder a bloqueio, cancelar operação, aprovar ou rejeitar decisão e criar Trigger, extraindo Run, branch, ambiente, motivo explícito, ticket, Task e conteúdo JSON quando presentes. Retorna `recognized: false` com motivos para texto vazio ou não reconhecido; nunca lança erros. Redige os segredos conhecidos do texto e dos campos extraídos.

**Learn:** [Comando em linguagem natural](../../learn/delivery.md#comando-em-linguagem-natural)

## <a id="InterpretNaturalLanguageCommandOptions"></a>InterpretNaturalLanguageCommandOptions

```ts signature
export interface InterpretNaturalLanguageCommandOptions {
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções de `interpretNaturalLanguageCommand`. `knownSecrets` é a lista opcional de segredos conhecidos usada para redigir o comando, os campos extraídos e a branch.

**Learn:** [Comando em linguagem natural](../../learn/delivery.md#comando-em-linguagem-natural)

## <a id="NaturalLanguageCommandInterpretation"></a>NaturalLanguageCommandInterpretation

```ts signature
export interface NaturalLanguageCommandInterpretation {
  command: string;
  kind: OperationKind | null;
  input: Record<string, unknown>;
  branch: string | null;
  recognized: boolean;
  reasons: string[];
}
```

Resultado da interpretação determinística de um comando em linguagem natural: `command` sanitizado, `kind` da Operação estruturada reconhecida ou `null`, `input` extraído e sanitizado, `branch` opcional, `recognized` e `reasons` quando não reconhecido.

**Learn:** [Comando em linguagem natural](../../learn/delivery.md#comando-em-linguagem-natural)

## <a id="MAINTENANCE_BLOCK_REASONS"></a>MAINTENANCE_BLOCK_REASONS

```ts signature
export declare const MAINTENANCE_BLOCK_REASONS: readonly ["maintenance-budget-exhausted", "maintenance-budget-insufficient", "maintenance-capacity-exhausted", "maintenance-budget-unconfigured", "maintenance-capacity-unconfigured"];
```

Lista imutável dos motivos de bloqueio de manutenção: `maintenance-budget-exhausted`, `maintenance-budget-insufficient`, `maintenance-capacity-exhausted`, `maintenance-budget-unconfigured` e `maintenance-capacity-unconfigured`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MAINTENANCE_TASKS"></a>MAINTENANCE_TASKS

```ts signature
export declare const MAINTENANCE_TASKS: readonly ["retro", "ratchet"];
```

Tasks de manutenção sujeitas aos limites dedicados do projeto: `retro` e `ratchet`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="buildMaintenanceLimitState"></a>buildMaintenanceLimitState

```ts signature
export declare function buildMaintenanceLimitState(input: MaintenanceLimitContext): MaintenanceLimitState;
```

Avalia os limites dedicados de manutenção do projeto. Equivale a `evaluateMaintenanceLimits` e retorna o estado com fatos de orçamento e capacidade, permissão, motivo e mensagem.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="evaluateMaintenanceAdmission"></a>evaluateMaintenanceAdmission

```ts signature
export declare function evaluateMaintenanceAdmission(input: MaintenanceLimitContext & { task: TaskKind; }): MaintenanceAdmissionDecision;
```

Avalia a admissão de uma Task aos limites dedicados de manutenção. Para `retro` e `ratchet`, retorna o resultado de `evaluateMaintenanceLimits` com `maintenance: true`; para as demais Tasks, retorna `allowed: true`, `maintenance: false` e os fatos calculados.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="evaluateMaintenanceLimits"></a>evaluateMaintenanceLimits

```ts signature
export declare function evaluateMaintenanceLimits(input: MaintenanceLimitContext): MaintenanceLimitState;
```

Avalia orçamento e capacidade de manutenção do projeto. Bloqueia quando o orçamento não está configurado, tem restante menor ou igual a zero, ou quando a capacidade não está configurada ou os Runs ativos alcançam o máximo concorrente. Retorna `allowed`, `reason`, `message` (nula quando permitido), `budget` e `capacity`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="formatMaintenanceBlockedRunLine"></a>formatMaintenanceBlockedRunLine

```ts signature
export declare function formatMaintenanceBlockedRunLine(run: MaintenanceBlockedRunView): string;
```

Formata uma linha legível de Run bloqueado por manutenção, com id abreviado em oito caracteres, Task, `ticketRef`, projeto, status, motivo e erro opcional.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="formatMaintenanceBlockedRunLines"></a>formatMaintenanceBlockedRunLines

```ts signature
export declare function formatMaintenanceBlockedRunLines(runs: readonly MaintenanceBlockedRunView[]): string[];
```

Formata uma lista de Runs bloqueados por manutenção, uma linha por Run. Retorna array vazio para lista vazia ou inválida.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="formatMaintenanceLimitLine"></a>formatMaintenanceLimitLine

```ts signature
export declare function formatMaintenanceLimitLine(state: MaintenanceLimitState): string;
```

Formata em português uma linha com o orçamento, a capacidade e a admissão (permitida ou bloqueada com motivo e mensagem) de um estado de limites de manutenção.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="formatMaintenanceLimitLines"></a>formatMaintenanceLimitLines

```ts signature
export declare function formatMaintenanceLimitLines(limits: readonly MaintenanceLimitState[]): string[];
```

Formata uma lista de estados de limites de manutenção, uma linha por estado. Retorna array vazio para lista vazia ou inválida.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="isMaintenanceTask"></a>isMaintenanceTask

```ts signature
export declare function isMaintenanceTask(value: unknown): value is "retro" | "ratchet";
```

Guarda de tipo que reconhece `retro` e `ratchet` como Task de manutenção.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="maintenanceBudgetFacts"></a>maintenanceBudgetFacts

```ts signature
export declare function maintenanceBudgetFacts(projectId: string, budget: { limitUsd: number; reservedUsd: number; } | null | undefined): MaintenanceBudgetFacts;
```

Monta os fatos do orçamento de manutenção do projeto no escopo `maintenance`, com `scopeId` igual ao `projectId`. Sem orçamento, retorna `configured: false`, `limitUsd` e `remainingUsd` nulos e `reservedUsd: 0`; valores inválidos viram zero e o restante é calculado e arredondado em USD.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="maintenanceCapacityFacts"></a>maintenanceCapacityFacts

```ts signature
export declare function maintenanceCapacityFacts(projectId: string, capacity: { maxConcurrentRuns: number; } | null | undefined, activeMaintenanceRuns?: number): MaintenanceCapacityFacts;
```

Monta os fatos da capacidade de manutenção do projeto: máximo de Runs concorrentes, Runs ativos de manutenção (padrão zero) e restante limitado a zero. Sem capacidade configurada, retorna `configured: false` e campos de máximo e restante nulos.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="validateMaintenanceLimitsInput"></a>validateMaintenanceLimitsInput

```ts signature
export declare function validateMaintenanceLimitsInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): MaintenanceLimitsInputValidation;
```

Valida a entrada de limites dedicados de manutenção: `projectId` no padrão de escopo de orçamento, `budgetUsd` finito não negativo e `maxConcurrentRuns` inteiro não negativo, exigindo ao menos um dos dois limites. Arredonda `budgetUsd` e recusa segredos conhecidos. Retorna `ValidationResult` com `value` ou `errors`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceAdmissionDecision"></a>MaintenanceAdmissionDecision

```ts signature
export interface MaintenanceAdmissionDecision extends MaintenanceLimitState {
  task: TaskKind;
  maintenance: boolean;
}
```

Decisão de admissão de uma Task: estende `MaintenanceLimitState` com `task` e o indicador `maintenance`, verdadeiro apenas para Tasks de manutenção.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceBlockedRunView"></a>MaintenanceBlockedRunView

```ts signature
export interface MaintenanceBlockedRunView {
  id: string;
  projectId: string;
  task: TaskKind | string;
  ticketRef: string;
  status: string;
  reason: string;
  error: string | null;
  createdAt?: string;
  finishedAt?: string | null;
}
```

Visão resumida de um Run bloqueado por manutenção, usada na formatação de linhas: id, projeto, Task, `ticketRef`, status, motivo, erro e datas opcionais.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceBudgetFacts"></a>MaintenanceBudgetFacts

```ts signature
export interface MaintenanceBudgetFacts {
  configured: boolean;
  projectId: string;
  scope: "maintenance";
  scopeId: string;
  limitUsd: number | null;
  reservedUsd: number;
  remainingUsd: number | null;
}
```

Fatos do orçamento de manutenção do projeto: indicador `configured`, `projectId`, escopo `maintenance`, `scopeId`, limite, valor reservado e restante, nulos quando não configurado.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceCapacityFacts"></a>MaintenanceCapacityFacts

```ts signature
export interface MaintenanceCapacityFacts {
  configured: boolean;
  projectId: string;
  maxConcurrentRuns: number | null;
  activeRuns: number;
  remainingRuns: number | null;
}
```

Fatos da capacidade de manutenção do projeto: indicador `configured`, `projectId`, máximo concorrente, Runs ativos e restante, nulos quando não configurado.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceLimitContext"></a>MaintenanceLimitContext

```ts signature
export interface MaintenanceLimitContext {
  projectId: string;
  budget?: { limitUsd: number; reservedUsd: number } | null;
  capacity?: { maxConcurrentRuns: number } | null;
  activeMaintenanceRuns?: number;
}
```

Contexto para avaliar limites de manutenção: `projectId`, orçamento e capacidade opcionais e número de Runs ativos de manutenção opcional.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceLimitsDraft"></a>MaintenanceLimitsDraft

```ts signature
export interface MaintenanceLimitsDraft {
  projectId: string;
  budgetUsd?: number;
  maxConcurrentRuns?: number;
}
```

Rascunho validado de limites de manutenção: `projectId` e os limites opcionais `budgetUsd` e `maxConcurrentRuns`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceLimitState"></a>MaintenanceLimitState

```ts signature
export interface MaintenanceLimitState {
  projectId: string;
  allowed: boolean;
  reason: MaintenanceAdmissionReason;
  message: string | null;
  budget: MaintenanceBudgetFacts;
  capacity: MaintenanceCapacityFacts;
}
```

Estado dos limites de manutenção do projeto: permissão, motivo, mensagem (nula quando permitido), fatos de orçamento e fatos de capacidade.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceAdmissionReason"></a>MaintenanceAdmissionReason

```ts signature
export type MaintenanceAdmissionReason =
  | "allowed"
  | MaintenanceBlockReason;
```

Motivo da admissão de manutenção: `allowed` ou um `MaintenanceBlockReason`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceBlockReason"></a>MaintenanceBlockReason

```ts signature
export type MaintenanceBlockReason =
  (typeof MAINTENANCE_BLOCK_REASONS)[number];
```

Motivo de bloqueio de admissão de manutenção derivado de `MAINTENANCE_BLOCK_REASONS`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceLimitsInputValidation"></a>MaintenanceLimitsInputValidation

```ts signature
export type MaintenanceLimitsInputValidation =
  ValidationResult<MaintenanceLimitsDraft>;
```

Resultado da validação de limites de manutenção: `ValidationResult<MaintenanceLimitsDraft>`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="MaintenanceTask"></a>MaintenanceTask

```ts signature
export type MaintenanceTask = (typeof MAINTENANCE_TASKS)[number];
```

Task de manutenção derivada de `MAINTENANCE_TASKS`: `retro` ou `ratchet`.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="OPERATION_CATALOG"></a>OPERATION_CATALOG

```ts signature
export declare const OPERATION_CATALOG: Record<"create-trigger" | "respond-to-blocked" | "approve-decision" | "reject-decision" | "retry-blocked-run" | "cancel-operation" | "pause-implementations" | "resume-implementations" | "authorize-integration" | "authorize-publication" | "promote-dev-to-main" | "decide-retro-proposal" | "set-work-dependency" | "set-work-completion" | "cancel-run" | "redirect-run" | "request-rework" | "discuss-spec" | "publish-spec" | "dispatch-spec" | "open-ci-experiment" | "close-ci-experiment" | "grant-secret" | "revoke-secret-grant" | "retire-secret" | "set-variable" | "remove-variable" | "start-qa" | "confirm-qa" | "report-qa" | "stop-qa" | "review-choice", OperationDefinition>;
```

Catálogo fechado das doze Operações estruturadas, indexado por `kind`, com rótulo, ator humano, campos de entrada obrigatórios, opcionais, estruturados e escolhas, políticas, autonomia mínima, natureza da alteração, exigência de confirmação, irreversibilidade, efeito pretendido e campos de resultado. A operação `promote-dev-to-main` sempre é bloqueada por `alwaysBlockedReason`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OPERATION_DECISIONS"></a>OPERATION_DECISIONS

```ts signature
export declare const OPERATION_DECISIONS: readonly ["accepted", "blocked", "requires-confirmation"];
```

Decisões possíveis de uma Operação estruturada: `accepted`, `blocked` e `requires-confirmation`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OPERATION_KINDS"></a>OPERATION_KINDS

```ts signature
export declare const OPERATION_KINDS: readonly ["create-trigger", "respond-to-blocked", "approve-decision", "reject-decision", "retry-blocked-run", "cancel-operation", "pause-implementations", "resume-implementations", "authorize-integration", "authorize-publication", "promote-dev-to-main", "decide-retro-proposal", "set-work-dependency", "set-work-completion", "cancel-run", "redirect-run", "request-rework", "discuss-spec", "publish-spec", "dispatch-spec", "open-ci-experiment", "close-ci-experiment", "grant-secret", "revoke-secret-grant", "retire-secret", "set-variable", "remove-variable", "start-qa", "confirm-qa", "report-qa", "stop-qa", "review-choice"];
```

Lista imutável dos kinds de Operação estruturada: `create-trigger`, `respond-to-blocked`, `approve-decision`, `reject-decision`, `retry-blocked-run`, `cancel-operation`, `pause-implementations`, `resume-implementations`, `authorize-integration`, `authorize-publication`, `promote-dev-to-main` e `decide-retro-proposal`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OPERATION_SURFACES"></a>OPERATION_SURFACES

```ts signature
export declare const OPERATION_SURFACES: readonly ["api", "cli", "mcp", "web"];
```

Superfícies que podem originar uma Operação estruturada: `api`, `cli`, `mcp` e `web`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="buildOperationAudit"></a>buildOperationAudit

```ts signature
export declare function buildOperationAudit(evaluation: OperationPolicyEvaluation, options?: BuildOperationAuditOptions): OperationAudit;
```

Constrói um `OperationAudit` sanitizado a partir de uma avaliação de política, aceitando overrides opcionais de id (UUID por padrão), `createdAt`, escolha efetiva, resultado, limpeza, recomendação e segredos conhecidos. Redige segredos do ator e dos campos estruturados; não lança erros.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="evaluateOperationPolicy"></a>evaluateOperationPolicy

```ts signature
export declare function evaluateOperationPolicy(raw: OperationPolicyInput): OperationPolicyEvaluation;
```

Avalia uma Operação estruturada pela política do projeto: valida o kind (lança `Error` para kind desconhecido), ator e superfície, entrada obrigatória, estruturada e escolhas, coerência de Task, autonomia efetiva para branch e natureza da alteração, branch permitida (`dev` por padrão), natureza permitida, ambiente autorizado (`staging` por padrão), confirmação estruturada `{ confirmed: true, by }`, evidência opcional e proibição. Retorna decisão `accepted`, `blocked` ou `requires-confirmation`, checks individuais, alternativas, recomendação sanitizada separada da escolha efetiva, resultado inicial e limpeza não exigida. Nunca aplica o efeito.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="sanitizeOperationValue"></a>sanitizeOperationValue

```ts signature
export declare function sanitizeOperationValue<T>(value: T, knownSecrets?: readonly (string | null | undefined)[]): T;
```

Sanitiza recursivamente um valor: redige segredos conhecidos em strings e remove de objetos as chaves de raciocínio privado (`reasoning`, `chainOfThought`, `thoughts`, `analysis`, `scratchpad` e similares). Preserva a forma e o tipo genérico do valor.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="validateOperationAudit"></a>validateOperationAudit

```ts signature
export declare function validateOperationAudit(audit: OperationAudit, options?: { knownSecrets?: readonly (string | null | undefined)[] | undefined; }): OperationAuditValidation;
```

Valida um `OperationAudit`: campos obrigatórios, tipos, kind, decisão, superfície do ator, recomendação, limpeza, escolha efetiva e resultado; rejeita chaves de raciocínio privado em qualquer nível e segredos conhecidos em qualquer string. Retorna `{ ok, errors }` sem lançar erros.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="BuildOperationAuditOptions"></a>BuildOperationAuditOptions

```ts signature
export interface BuildOperationAuditOptions {
  id?: string;
  createdAt?: string;
  effectiveChoice?: string;
  result?: Record<string, unknown>;
  cleanup?: OperationCleanupAudit;
  recommendation?: OperationRecommendation | Record<string, unknown> | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Opções de `buildOperationAudit`: id, instante de criação, escolha efetiva, resultado, limpeza, recomendação e segredos conhecidos, todas opcionais.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationActor"></a>OperationActor

```ts signature
export interface OperationActor {
  id: string;
  surface: OperationSurface;
}
```

Ator humano de uma Operação estruturada: `id` sanitizado e `surface` (`api`, `cli`, `mcp` ou `web`).

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationAlternative"></a>OperationAlternative

```ts signature
export interface OperationAlternative {
  option: OperationDecision;
  selected: boolean;
  reason: string | null;
}
```

Alternativa considerada na avaliação de política: opção de decisão, indicador `selected` e motivo ou `null`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationAudit"></a>OperationAudit

```ts signature
export interface OperationAudit {
  id: string;
  projectId: string;
  kind: OperationKind;
  actor: OperationActor;
  input: Record<string, unknown>;
  decision: OperationDecision;
  policies: OperationPolicyCheck[];
  alternatives: OperationAlternative[];
  recommendation: OperationRecommendation | null;
  effectiveChoice: string;
  result: Record<string, unknown>;
  cleanup: OperationCleanupAudit;
  createdAt: string;
}
```

Auditoria sanitizada de uma Operação estruturada: id, projeto, kind, ator, entrada, decisão, políticas avaliadas, alternativas, recomendação, escolha efetiva, resultado, limpeza e instante de criação.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationAuditValidation"></a>OperationAuditValidation

```ts signature
export interface OperationAuditValidation {
  ok: boolean;
  errors: string[];
}
```

Resultado da validação de auditoria: indicador `ok` e lista `errors`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationAutonomyCheck"></a>OperationAutonomyCheck

```ts signature
export interface OperationAutonomyCheck extends OperationPolicyCheck {
  name: "autonomy";
  required: number;
  effective: number;
}
```

Check de autonomia de uma operação: resultado de política com nome `autonomy`, nível exigido em `required` e nível efetivo em `effective`.

**Learn:** [Autonomia](../../learn/delivery.md#autonomia)

## <a id="OperationCleanupAudit"></a>OperationCleanupAudit

```ts signature
export interface OperationCleanupAudit {
  required: boolean;
  status: "not-required" | "completed" | "pending" | "failed";
  actions: string[];
}
```

Auditoria da limpeza associada à operação: indicador `required`, status (`not-required`, `completed`, `pending` ou `failed`) e ações executadas.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationConfirmationCheck"></a>OperationConfirmationCheck

```ts signature
export interface OperationConfirmationCheck extends OperationPolicyCheck {
  name: "confirmation";
  required: boolean;
  confirmed: boolean;
  confirmedBy: string | null;
}
```

Check de confirmação estruturada: resultado de política com nome `confirmation`, indicadores `required` e `confirmed` e `confirmedBy`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationDefinition"></a>OperationDefinition

```ts signature
export interface OperationDefinition {
  kind: OperationKind;
  label: string;
  actor: "human";
  input: {
    required: readonly string[];
    optional: readonly string[];
    /** Required fields that must be non-empty JSON objects, never free text. */
    structured?: readonly string[];
    /** Closed set of accepted string values for input fields. */
    choices?: Record<string, readonly string[]>;
  };
  policies: readonly string[];
  minimumAutonomy: AutonomyLevel;
  changeNature: ChangeNature | "task";
  requiresConfirmation: boolean;
  irreversible: boolean;
  intendedEffect: string;
  resultFields: readonly string[];
  alwaysBlockedReason?: string;
}
```

Definição de uma Operação estruturada no catálogo: kind, rótulo, ator humano, campos de entrada (obrigatórios, opcionais, estruturados e escolhas), políticas, autonomia mínima, natureza da alteração ou `task`, exigência de confirmação, irreversibilidade, efeito pretendido, campos de resultado e motivo de bloqueio sempre ativo opcional.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationEvidenceInput"></a>OperationEvidenceInput

```ts signature
export interface OperationEvidenceInput {
  ok: boolean;
  reason?: string | null;
  details?: Record<string, unknown>;
}
```

Evidência fornecida à avaliação de política: indicador `ok`, motivo opcional e detalhes opcionais.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationInputCheck"></a>OperationInputCheck

```ts signature
export interface OperationInputCheck extends OperationPolicyCheck {
  name: "input";
  missing: string[];
}
```

Check de entrada de operação: resultado de política com nome `input` e lista `missing` dos campos obrigatórios ausentes.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationPolicyCheck"></a>OperationPolicyCheck

```ts signature
export interface OperationPolicyCheck {
  name:
    | "actor"
    | "input"
    | "autonomy"
    | "branch"
    | "changeNature"
    | "environment"
    | "confirmation"
    | "evidence"
    | "prohibition";
  ok: boolean;
  reason: string | null;
  details: Record<string, unknown>;
}
```

Resultado de um check de política de operação: nome do check (`actor`, `input`, `autonomy`, `branch`, `changeNature`, `environment`, `confirmation`, `evidence` ou `prohibition`), indicador `ok`, motivo ou `null` e detalhes.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationPolicyChecks"></a>OperationPolicyChecks

```ts signature
export interface OperationPolicyChecks {
  actor: OperationPolicyCheck;
  input: OperationInputCheck;
  autonomy: OperationAutonomyCheck;
  branch: OperationPolicyCheck;
  changeNature: OperationPolicyCheck;
  environment?: OperationPolicyCheck;
  confirmation: OperationConfirmationCheck;
  evidence?: OperationPolicyCheck;
  prohibition: OperationPolicyCheck;
}
```

Conjunto nomeado de checks da avaliação de política: `actor`, `input`, `autonomy`, `branch`, `changeNature`, `environment` opcional, `confirmation`, `evidence` opcional e `prohibition`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationPolicyEvaluation"></a>OperationPolicyEvaluation

```ts signature
export interface OperationPolicyEvaluation {
  kind: OperationKind;
  projectId: string;
  actor: OperationActor;
  input: Record<string, unknown>;
  branch: string;
  changeNature: ChangeNature;
  task: TaskKind | null;
  definition: OperationDefinition;
  decision: OperationDecision;
  requiredAutonomy: number;
  effectiveAutonomy: number;
  checks: OperationPolicyChecks;
  policies: OperationPolicyCheck[];
  reasons: string[];
  recommendation: OperationRecommendation | null;
  alternatives: OperationAlternative[];
  effectiveChoice: string;
  result: Record<string, unknown>;
  cleanup: OperationCleanupAudit;
  intendedEffect: string;
}
```

Resultado completo de `evaluateOperationPolicy`: kind, projeto, ator, entrada sanitizada, branch normalizada, natureza da alteração, Task, definição, decisão, autonomias exigida e efetiva, checks, políticas em lista, motivos, recomendação, alternativas, escolha efetiva, resultado inicial, limpeza e efeito pretendido.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationPolicyInput"></a>OperationPolicyInput

```ts signature
export interface OperationPolicyInput {
  kind: OperationKind;
  actor: OperationActorInput;
  input: Record<string, unknown>;
  projectId: string;
  policy: Record<string, unknown>;
  branch: string;
  task?: TaskKind | null;
  changeNature?: ChangeNature | null;
  confirmation?: OperationConfirmationInput;
  recommendation?: OperationRecommendation | Record<string, unknown> | null;
  evidence?: OperationEvidenceInput | null;
  prohibition?: {
    reason?: string | null;
    details?: Record<string, unknown> | null;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada da avaliação de política: kind, ator, entrada, projeto, política do projeto, branch, Task e natureza da alteração opcionais, confirmação, recomendação, evidência, proibição e segredos conhecidos opcionais.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationRecommendation"></a>OperationRecommendation

```ts signature
export interface OperationRecommendation {
  source: string;
  choice: string;
  rationale?: string;
  [key: string]: unknown;
}
```

Recomendação advisory associada à operação: `source`, `choice`, `rationale` opcional e campos extras sanitizados.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="OperationActorInput"></a>OperationActorInput

```ts signature
export type OperationActorInput =
  | string
  | {
      id?: unknown;
      surface?: unknown;
    }
  | null
  | undefined;
```

Entrada aceita para o ator: string (normalizada para `{ id, surface: "api" }`), objeto com `id` e `surface` opcionais, `null` ou `undefined`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationDecision"></a>OperationDecision

```ts signature
export type OperationDecision = (typeof OPERATION_DECISIONS)[number];
```

Decisão resultante de uma Operação estruturada derivada de `OPERATION_DECISIONS`.

**Learn:** [Decisão de política](../../learn/delivery.md#decisao-de-politica)

## <a id="OperationKind"></a>OperationKind

```ts signature
export type OperationKind = (typeof OPERATION_KINDS)[number];
```

Kind de Operação estruturada derivado de `OPERATION_KINDS`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="OperationSurface"></a>OperationSurface

```ts signature
export type OperationSurface = (typeof OPERATION_SURFACES)[number];
```

Superfície de origem de uma Operação estruturada derivada de `OPERATION_SURFACES`.

**Learn:** [Operação estruturada](../../learn/delivery.md#operacao-estruturada)

## <a id="SELF_MAINTENANCE_DECISION_KINDS"></a>SELF_MAINTENANCE_DECISION_KINDS

```ts signature
export declare const SELF_MAINTENANCE_DECISION_KINDS: readonly ["approve-decision", "reject-decision"];
```

Kinds de decisão humana usados no portão de Automanutenção: `approve-decision` e `reject-decision`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SELF_MAINTENANCE_DEFAULT_REPOSITORIES"></a>SELF_MAINTENANCE_DEFAULT_REPOSITORIES

```ts signature
export declare const SELF_MAINTENANCE_DEFAULT_REPOSITORIES: readonly ["Intra-Coder/IntraCode", "software-factory"];
```

Repositórios padrão identificados como a própria IntraCode: `Intra-Coder/IntraCode`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SELF_MAINTENANCE_GATE_REASONS"></a>SELF_MAINTENANCE_GATE_REASONS

```ts signature
export declare const SELF_MAINTENANCE_GATE_REASONS: readonly ["human-approval-required", "human-approval-rejected", "independent-review-required"];
```

Motivos de bloqueio do portão de Automanutenção: `human-approval-required`, `human-approval-rejected` e `independent-review-required`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SELF_MAINTENANCE_MATCH_SOURCES"></a>SELF_MAINTENANCE_MATCH_SOURCES

```ts signature
export declare const SELF_MAINTENANCE_MATCH_SOURCES: readonly ["policy-enabled", "policy-repository", "factory-repository"];
```

Formas de identificação de Automanutenção: `policy-enabled`, `policy-repository` e `factory-repository`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SELF_MAINTENANCE_POLICY_VERSION"></a>SELF_MAINTENANCE_POLICY_VERSION

```ts signature
export declare const SELF_MAINTENANCE_POLICY_VERSION: 1;
```

Versão atual da política de Automanutenção: `1`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="evaluateSelfMaintenanceGate"></a>evaluateSelfMaintenanceGate

```ts signature
export declare function evaluateSelfMaintenanceGate(input: SelfMaintenanceGateInput): SelfMaintenanceGateEvaluation;
```

Avalia o portão de Automanutenção de um Run. Se a mudança não é Automanutenção, retorna `required: false` e `allowed: true`. Caso contrário, exige aprovação humana explícita e Revisão independente aprovada para o commit avaliado, com prova atual. Retorna `allowed`, `reasons`, `requiredAction` (`human-approval`, `new-execution`, `rework` ou `null`), `decisionId`, política, origem e resumos de aprovação humana e revisão. Recomendações não autorizam efeito.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="identifySelfMaintenanceChange"></a>identifySelfMaintenanceChange

```ts signature
export declare function identifySelfMaintenanceChange(input: { project: SelfMaintenanceProjectFacts; task?: string | null | undefined; runId?: string | null | undefined; baseRef?: string | null | undefined; baseCommit?: string | null | undefined; evaluatedCommit?: string | null | undefined; knownSecrets?: readonly (string | null | undefined)[] | undefined; }): SelfMaintenanceIdentification;
```

Identifica se um Run muda a própria IntraCode pelos fatos do projeto e pela política de automanutenção, independentemente da Task de origem. Casa o projeto (`gitRemote`, `repoPath`, `name`, `id`) contra repositórios configurados na política, repositórios padrão da IntraCode ou política habilitada. Retorna `selfMaintenance`, origem sanitizada com `matchedBy`, `reasons` e política resolvida.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="resolveSelfMaintenancePolicy"></a>resolveSelfMaintenancePolicy

```ts signature
export declare function resolveSelfMaintenancePolicy(policy: Record<string, unknown> | null | undefined): SelfMaintenancePolicy;
```

Resolve a política de automanutenção a partir da seção `selfMaintenance` do projeto (booleano ou objeto com `enabled` opcional, verdadeiro quando omitido, e `repositories`), sempre incluindo o repositório padrão da IntraCode. Os campos `requireHumanApproval` e `prohibitRecursiveTriggers` permanecem sempre verdadeiros.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="selfMaintenanceDecisionId"></a>selfMaintenanceDecisionId

```ts signature
export declare function selfMaintenanceDecisionId(input: { runId: string; evaluatedCommit: string; }): string;
```

Gera o identificador determinístico da decisão de automanutenção no formato `self-maintenance:<runId>:<evaluatedCommit em minúsculas>`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="validateSelfMaintenancePolicy"></a>validateSelfMaintenancePolicy

```ts signature
export declare function validateSelfMaintenancePolicy(policy: Record<string, unknown>): string[];
```

Valida a seção `selfMaintenance` da política do projeto: aceita booleano ou objeto com `enabled` booleano, `repositories` com strings não vazias, `requireHumanApproval` e `prohibitRecursiveTriggers` sempre verdadeiros e `version` igual a 1. Retorna a lista de erros; vazia quando válida ou ausente.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceDecisionFact"></a>SelfMaintenanceDecisionFact

```ts signature
export interface SelfMaintenanceDecisionFact {
  decisionId?: string | null;
  operationId?: string | null;
  kind: SelfMaintenanceDecisionKind | string;
  decision: "accepted" | "blocked" | "requires-confirmation" | string;
  actor?:
    | {
        id?: string | null;
        surface?: string | null;
      }
    | string
    | null;
  reason?: string | null;
  evaluatedCommit?: string | null;
  createdAt?: string | null;
}
```

Fato de decisão humana usado pelo portão de automanutenção: identificadores de decisão e operação, kind, decisão, ator (objeto com id e superfície ou string), motivo, commit avaliado e instante de criação, opcionais.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceGateEvaluation"></a>SelfMaintenanceGateEvaluation

```ts signature
export interface SelfMaintenanceGateEvaluation {
  required: boolean;
  allowed: boolean;
  reasons: SelfMaintenanceGateReason[];
  requiredAction: "human-approval" | "new-execution" | "rework" | null;
  decisionId: string | null;
  policy: SelfMaintenancePolicy;
  origin: SelfMaintenanceOrigin;
  humanApproval: SelfMaintenanceHumanApprovalSummary;
  independentReview: SelfMaintenanceIndependentReviewSummary;
}
```

Resultado do portão de automanutenção: exigência, permissão, motivos, ação exigida, identificador de decisão, política, origem e resumos de aprovação humana e Revisão independente.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceGateInput"></a>SelfMaintenanceGateInput

```ts signature
export interface SelfMaintenanceGateInput {
  project: SelfMaintenanceProjectFacts;
  task?: string | null;
  runId: string;
  evaluatedCommit?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  independentReview?: SelfMaintenanceIndependentReviewFacts | null;
  decisions?: readonly SelfMaintenanceDecisionFact[] | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada do portão de automanutenção: fatos do projeto, Task, Run, commit avaliado, base de referência e commit base, fatos da Revisão independente, decisões humanas e segredos conhecidos.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceHumanApprovalSummary"></a>SelfMaintenanceHumanApprovalSummary

```ts signature
export interface SelfMaintenanceHumanApprovalSummary {
  required: boolean;
  ok: boolean;
  status: "not-required" | "pending" | "approved" | "rejected";
  decisionId: string | null;
  operationId: string | null;
  actorId: string | null;
  reason: string | null;
  decidedAt: string | null;
}
```

Resumo da aprovação humana no portão: exigência, permissão, status (`not-required`, `pending`, `approved` ou `rejected`), identificadores de decisão e operação, ator, motivo e instante da decisão.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceIdentification"></a>SelfMaintenanceIdentification

```ts signature
export interface SelfMaintenanceIdentification {
  selfMaintenance: boolean;
  origin: SelfMaintenanceOrigin;
  reasons: string[];
  policy: SelfMaintenancePolicy;
}
```

Resultado da identificação de automanutenção: indicador `selfMaintenance`, origem auditável, motivos e política resolvida.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceIndependentReviewFacts"></a>SelfMaintenanceIndependentReviewFacts

```ts signature
export interface SelfMaintenanceIndependentReviewFacts {
  status?: string | null;
  verdict?: string | null;
  evaluatedCommit?: string | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  proofCurrent?: boolean | null;
}
```

Fatos da Revisão independente recebidos pelo portão: status, veredito, commit avaliado, ref e commit base e indicador de prova atual, todos opcionais.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="SelfMaintenanceIndependentReviewSummary"></a>SelfMaintenanceIndependentReviewSummary

```ts signature
export interface SelfMaintenanceIndependentReviewSummary {
  required: boolean;
  ok: boolean;
  status: string | null;
  verdict: string | null;
  evaluatedCommit: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  reason: string | null;
}
```

Resumo da avaliação da Revisão independente no portão: exigência, permissão, status, veredito, commit avaliado, ref e commit base e motivo da recusa.

**Learn:** [Revisão independente](../../learn/delivery.md#revisao-independente)

## <a id="SelfMaintenanceOrigin"></a>SelfMaintenanceOrigin

```ts signature
export interface SelfMaintenanceOrigin {
  projectId: string;
  repository: string | null;
  task: string | null;
  runId: string | null;
  baseRef: string | null;
  baseCommit: string | null;
  evaluatedCommit: string | null;
  matchedBy: SelfMaintenanceMatchSource | null;
  policyVersion: 1;
}
```

Origem auditável da identificação de automanutenção: projeto, repositório sanitizado, Task, Run, ref e commit base, commit avaliado, forma de correspondência e versão da política.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenancePolicy"></a>SelfMaintenancePolicy

```ts signature
export interface SelfMaintenancePolicy {
  version: 1;
  enabled: boolean;
  repositories: string[];
  requireHumanApproval: true;
  prohibitRecursiveTriggers: true;
}
```

Política resolvida de automanutenção: versão 1, indicador `enabled`, repositórios considerados e os campos sempre verdadeiros `requireHumanApproval` e `prohibitRecursiveTriggers`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceProjectFacts"></a>SelfMaintenanceProjectFacts

```ts signature
export interface SelfMaintenanceProjectFacts {
  id: string;
  name?: string | null;
  repoPath?: string | null;
  gitRemote?: string | null;
  policy?: Record<string, unknown> | null;
}
```

Fatos do projeto usados na identificação de automanutenção: id, nome, caminho do repositório, remoto Git e política opcional.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceDecisionKind"></a>SelfMaintenanceDecisionKind

```ts signature
export type SelfMaintenanceDecisionKind =
  (typeof SELF_MAINTENANCE_DECISION_KINDS)[number];
```

Kind de decisão de automanutenção derivado de `SELF_MAINTENANCE_DECISION_KINDS`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceGateReason"></a>SelfMaintenanceGateReason

```ts signature
export type SelfMaintenanceGateReason =
  (typeof SELF_MAINTENANCE_GATE_REASONS)[number];
```

Motivo do portão de automanutenção derivado de `SELF_MAINTENANCE_GATE_REASONS`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceMatchSource"></a>SelfMaintenanceMatchSource

```ts signature
export type SelfMaintenanceMatchSource =
  (typeof SELF_MAINTENANCE_MATCH_SOURCES)[number];
```

Forma de correspondência de automanutenção derivada de `SELF_MAINTENANCE_MATCH_SOURCES`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SELF_MAINTENANCE_ADMISSION_REASONS"></a>SELF_MAINTENANCE_ADMISSION_REASONS

```ts signature
export declare const SELF_MAINTENANCE_ADMISSION_REASONS: readonly ["self-maintenance-budget-unconfigured", "self-maintenance-checkout-in-use"];
```

Motivos que impedem um Run da IntraCode de começar.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="SelfMaintenanceAdmissionReason"></a>SelfMaintenanceAdmissionReason

```ts signature
export type SelfMaintenanceAdmissionReason =
  (typeof SELF_MAINTENANCE_ADMISSION_REASONS)[number];
```

Um dos valores de `SELF_MAINTENANCE_ADMISSION_REASONS`.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="evaluateSelfMaintenanceAdmission"></a>evaluateSelfMaintenanceAdmission

```ts signature
export declare function evaluateSelfMaintenanceAdmission(input: {
  project: SelfMaintenanceProjectFacts;
  /** The project's own budget, not one of a single Run. */
  projectBudgetUsd: number | null;
  /** Whether the running IntraCode was started from `project.repoPath`. */
  runsFromCheckout: boolean;
}): SelfMaintenanceAdmissionReason[];
```

Diz o que falta para a IntraCode trabalhar em si mesma.

**Learn:** [Automanutenção](../../learn/delivery.md#automanutencao)
