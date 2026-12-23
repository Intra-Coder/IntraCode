# Orçamentos e cotas

## <a id="BUDGET_SCOPES"></a>BUDGET_SCOPES

```ts signature
export declare const BUDGET_SCOPES: readonly ["run", "project", "mission", "maintenance"];
```

Escopos válidos de Orçamento: Run, projeto, Missão e manutenção.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetScope"></a>BudgetScope

```ts signature
export type BudgetScope = (typeof BUDGET_SCOPES)[number];
```

União literal dos escopos de Orçamento.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BUDGET_CURRENCY"></a>BUDGET_CURRENCY

```ts signature
export declare const BUDGET_CURRENCY: "USD";
```

Moeda única dos Orçamentos: `USD`.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="MAX_BUDGET_SCOPE_ID_LENGTH"></a>MAX_BUDGET_SCOPE_ID_LENGTH

```ts signature
export declare const MAX_BUDGET_SCOPE_ID_LENGTH: 128;
```

Comprimento máximo do identificador de escopo (`scopeId`) de um Orçamento: 128 caracteres.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BUDGET_SCOPE_ID_PATTERN"></a>BUDGET_SCOPE_ID_PATTERN

```ts signature
export declare const BUDGET_SCOPE_ID_PATTERN: RegExp;
```

Expressão regular `/^[A-Za-z0-9][A-Za-z0-9._:-]*$/` que valida o identificador de escopo de um Orçamento.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetDraft"></a>BudgetDraft

```ts signature
export interface BudgetDraft {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
}
```

Dados validados de um Orçamento: escopo, identificador de escopo e limite em USD.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetInputValidation"></a>BudgetInputValidation

```ts signature
export type BudgetInputValidation = ValidationResult<BudgetDraft>;
```

Resultado da validação de entrada de Orçamento: `ok: true` com o `BudgetDraft` normalizado ou `ok: false` com a lista de erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetSnapshot"></a>BudgetSnapshot

```ts signature
export interface BudgetSnapshot {
  scope: BudgetScope;
  scopeId: string;
  projectId?: string | null;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd?: number;
}
```

Instantâneo de um Orçamento por escopo, com projeto opcional, limite, valor reservado e restante opcional.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="BudgetScopeEvaluation"></a>BudgetScopeEvaluation

```ts signature
export interface BudgetScopeEvaluation {
  scope: BudgetScope;
  scopeId: string;
  limitUsd: number;
  reservedUsd: number;
  remainingUsd: number;
  sufficient: boolean;
}
```

Avaliação de suficiência de um Orçamento em um escopo para uma tentativa: limite, reservado, restante e indicador de suficiência.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="AttemptBudgetDecisionReason"></a>AttemptBudgetDecisionReason

```ts signature
export type AttemptBudgetDecisionReason =
  | "allowed"
  | "exhausted"
  | "insufficient";
```

Motivo da decisão de reserva de Orçamento por tentativa: permitida, esgotada ou insuficiente.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="AttemptBudgetDecision"></a>AttemptBudgetDecision

```ts signature
export interface AttemptBudgetDecision {
  allowed: boolean;
  reason: AttemptBudgetDecisionReason;
  amountUsd: number;
  remainingUsd: number | null;
  scopes: BudgetScopeEvaluation[];
  message: string | null;
  estimate?: SelectionEstimate | null;
}
```

Decisão de reserva de Orçamento antes de uma tentativa: permitida ou bloqueada, motivo, valor a reservar, menor restante entre os escopos, avaliações por escopo, mensagem e estimativa recalibrada opcional que motivou o valor.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="roundBudgetUsd"></a>roundBudgetUsd

```ts signature
export declare function roundBudgetUsd(value: number): number;
```

Arredonda um valor em USD para até seis casas decimais. Não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="isBudgetScope"></a>isBudgetScope

```ts signature
export declare function isBudgetScope(value: unknown): value is BudgetScope;
```

Guarda de tipo que reconhece um escopo válido de Orçamento.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="budgetRemainingUsd"></a>budgetRemainingUsd

```ts signature
export declare function budgetRemainingUsd(budget: Pick<BudgetSnapshot, "limitUsd" | "reservedUsd">): number;
```

Retorna o restante do Orçamento como `max(0, limitUsd - reservedUsd)`, arredondado a seis casas decimais. Não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="validateBudgetInput"></a>validateBudgetInput

```ts signature
export declare function validateBudgetInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): BudgetInputValidation;
```

Valida uma entrada de Orçamento. Exige objeto, escopo válido, `scopeId` obrigatório que casa com `BUDGET_SCOPE_ID_PATTERN` e tem até 128 caracteres, `limitUsd` finito e não negativo, e ausência de segredos conhecidos. Retorna `ok: false` com erros ou `ok: true` com `BudgetDraft` de `scopeId` aparado e limite arredondado; não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="selectionBudgetFacts"></a>selectionBudgetFacts

```ts signature
export declare function selectionBudgetFacts(budgets: readonly BudgetSnapshot[]): SelectionBudgetFacts | null;
```

Deriva fatos de Orçamento para seleção de execução. Retorna `null` sem Orçamentos; caso contrário, indica se algum escopo está esgotado (`remaining <= 0`) e o menor restante entre os escopos. Não lança erros.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="evaluateAttemptBudgetReservation"></a>evaluateAttemptBudgetReservation

```ts signature
export declare function evaluateAttemptBudgetReservation(input: {
  budgets: readonly BudgetSnapshot[];
  estimatedCostUsd?: number | null;
  policyMaxAttemptCostUsd?: number | null;
  estimate?: SelectionEstimate | null;
}): AttemptBudgetDecision;
```

Avalia se uma tentativa cabe nos Orçamentos informados e calcula o valor da reserva. Usa `estimatedCostUsd` quando é um número finito e não negativo, senão `policyMaxAttemptCostUsd` quando é finito e positivo, senão o menor restante entre os escopos. Sem Orçamentos, permite com valor zero. Bloqueia com motivo `exhausted` quando algum escopo tem restante menor ou igual a zero, e com motivo `insufficient` quando algum escopo com restante positivo fica abaixo do valor a reservar, com tolerância de `1e-9`. Retorna `AttemptBudgetDecision` com a avaliação de cada escopo, mensagem e a estimativa recalibrada opcional. Não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="formatBudgetLine"></a>formatBudgetLine

```ts signature
export declare function formatBudgetLine(budget: BudgetSnapshot): string;
```

Formata um Orçamento em uma linha em português com escopo, identificador, limite, valor reservado e restante em USD. Não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="formatBudgetLines"></a>formatBudgetLines

```ts signature
export declare function formatBudgetLines(budgets: readonly BudgetSnapshot[]): string[];
```

Formata uma lista de Orçamentos em linhas usando `formatBudgetLine`. Retorna um array vazio para lista vazia; não lança erros.

**Learn:** [Orçamento](../../learn/cost-and-metrics.md#orcamento)

## <a id="QUOTA_WINDOWS"></a>QUOTA_WINDOWS

```ts signature
export declare const QUOTA_WINDOWS: readonly ["hour", "day", "week", "month"];
```

Janelas válidas de Cota: hora, dia, semana e mês.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaWindow"></a>QuotaWindow

```ts signature
export type QuotaWindow = (typeof QUOTA_WINDOWS)[number];
```

União literal das janelas de Cota.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QUOTA_WILDCARD"></a>QUOTA_WILDCARD

```ts signature
export declare const QUOTA_WILDCARD: "*";
```

Curinga usado em `account` ou `model` para uma Cota valer para qualquer conta ou modelo.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QUOTA_ATTEMPT_UNITS"></a>QUOTA_ATTEMPT_UNITS

```ts signature
export declare const QUOTA_ATTEMPT_UNITS: 1;
```

Unidades debitadas por tentativa quando nenhuma quantidade é informada: 1.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="MAX_QUOTA_FIELD_LENGTH"></a>MAX_QUOTA_FIELD_LENGTH

```ts signature
export declare const MAX_QUOTA_FIELD_LENGTH: 128;
```

Comprimento máximo de um campo de Cota (`provider`, `account` ou `model`): 128 caracteres.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QUOTA_FIELD_PATTERN"></a>QUOTA_FIELD_PATTERN

```ts signature
export declare const QUOTA_FIELD_PATTERN: RegExp;
```

Expressão regular `/^[A-Za-z0-9*][A-Za-z0-9*._:@+-]*$/` usada para validar campos de Cota.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaDraft"></a>QuotaDraft

```ts signature
export interface QuotaDraft {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
}
```

Dados validados de uma Cota: provedor, conta, modelo, janela e limite de unidades.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaWindowBounds"></a>QuotaWindowBounds

```ts signature
export interface QuotaWindowBounds {
  window: QuotaWindow;
  startedAt: string;
  resetsAt: string;
}
```

Limites temporais determinísticos de uma janela de Cota em UTC: janela, início e instante de reinício.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaSnapshot"></a>QuotaSnapshot

```ts signature
export interface QuotaSnapshot {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  windowStartedAt?: string | null;
  windowResetsAt?: string | null;
}
```

Instantâneo de uma Cota por provedor, conta, modelo e janela, com limite, unidades usadas e limites da janela opcionais.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaEvaluation"></a>QuotaEvaluation

```ts signature
export interface QuotaEvaluation {
  provider: string;
  account: string;
  model: string;
  window: QuotaWindow;
  limitUnits: number;
  usedUnits: number;
  remainingUnits: number;
  units: number;
  usedBeforeUnits: number;
  usedAfterUnits: number;
  remainingAfterUnits: number;
  sufficient: boolean;
  resetApplied: boolean;
  windowStartedAt: string;
  windowResetsAt: string;
}
```

Avaliação de uma Cota correspondente à tentativa: limite, usado, restante, unidades solicitadas, usado e restante antes e depois, suficiência, indicador de reinício de janela e limites da janela vigente.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="AttemptQuotaDecisionReason"></a>AttemptQuotaDecisionReason

```ts signature
export type AttemptQuotaDecisionReason = "allowed" | "exhausted";
```

Motivo da decisão de reserva de Cota por tentativa: permitida ou esgotada.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="AttemptQuotaDecision"></a>AttemptQuotaDecision

```ts signature
export interface AttemptQuotaDecision {
  allowed: boolean;
  reason: AttemptQuotaDecisionReason;
  units: number;
  matched: number;
  entries: QuotaEvaluation[];
  message: string | null;
}
```

Decisão de reserva de Cota antes da tentativa: permitida ou esgotada, unidades debitáveis, número de Cotas correspondentes, avaliações e mensagem.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="PolicyQuotaAvailability"></a>PolicyQuotaAvailability

```ts signature
export interface PolicyQuotaAvailability {
  total: number;
  availableSpecs: string[];
  exhaustedSpecs: string[];
  allExhausted: boolean;
  message: string | null;
}
```

Disponibilidade de Cota para as especificações permitidas pela política: total, especificações disponíveis, especificações esgotadas, indicador de que todas esgotaram e mensagem.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="QuotaInputValidation"></a>QuotaInputValidation

```ts signature
export type QuotaInputValidation = ValidationResult<QuotaDraft>;
```

Resultado da validação de entrada de Cota: `ok: true` com o `QuotaDraft` normalizado ou `ok: false` com a lista de erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="quotaWindowBounds"></a>quotaWindowBounds

```ts signature
export declare function quotaWindowBounds(window: QuotaWindow, now?: Date | string): QuotaWindowBounds;
```

Calcula início e reinício de uma janela de Cota em UTC: hora corrente, dia, semana a partir de segunda-feira ou mês corrente. `now` usa a data atual por padrão. Lança `RangeError` com a mensagem `invalid quota evaluation time` quando `now` não representa uma data válida.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="isQuotaWindow"></a>isQuotaWindow

```ts signature
export declare function isQuotaWindow(value: unknown): value is QuotaWindow;
```

Guarda de tipo que reconhece uma janela válida de Cota.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="normalizeQuotaField"></a>normalizeQuotaField

```ts signature
export declare function normalizeQuotaField(value: unknown): string | null;
```

Normaliza um campo de Cota: `undefined`, `null` ou string vazia ou só com espaços viram `QUOTA_WILDCARD` (`*`); uma string é aparada; valores não string retornam `null`.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="validateQuotaField"></a>validateQuotaField

```ts signature
export declare function validateQuotaField(value: string): string | null;
```

Valida um campo de Cota contra obrigatoriedade, comprimento máximo e `QUOTA_FIELD_PATTERN`. Retorna a mensagem de erro ou `null` quando o valor é válido.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="validateQuotaInput"></a>validateQuotaInput

```ts signature
export declare function validateQuotaInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): QuotaInputValidation;
```

Valida uma entrada de Cota. Exige objeto, `provider` obrigatório e válido, `account` e `model` normalizados para `QUOTA_WILDCARD` quando ausentes, janela válida, `limitUnits` inteiro não negativo e ausência de segredos conhecidos. Retorna `ok: false` com erros ou `ok: true` com `QuotaDraft`; não lança erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="evaluateAttemptQuotaReservation"></a>evaluateAttemptQuotaReservation

```ts signature
export declare function evaluateAttemptQuotaReservation(input: {
  quotas: readonly QuotaSnapshot[];
  spec: string;
  account?: string | null;
  now?: Date | string;
  units?: number;
}): AttemptQuotaDecision;
```

Avalia se a tentativa cabe nas Cotas correspondentes à especificação `provider/model` em `spec` (ignorando sufixo após `#`) e à conta informada, quando houver. Aplica reinício determinístico da janela quando `windowStartedAt` difere do início da janela vigente em `now`. Sem Cotas correspondentes, ou com `spec` inválido, permite sem débito. Usa `units` quando é inteiro positivo, ou `QUOTA_ATTEMPT_UNITS` por padrão. Se alguma Cota correspondente tem restante menor que as unidades solicitadas, retorna `exhausted` sem débito e mensagem com os escopos em falta; caso contrário, retorna `allowed` com as unidades solicitadas e as avaliações. Não lança erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="selectionQuotaFacts"></a>selectionQuotaFacts

```ts signature
export declare function selectionQuotaFacts(quotas: readonly QuotaSnapshot[], now?: Date | string): SelectionQuotaFacts | null;
```

Deriva fatos de Cota para seleção de execução. Retorna `null` sem Cotas; caso contrário, uma entrada por Cota com provedor sempre presente, modelo e conta omitidos quando valem `*`, janela, indicador de esgotada e restante após aplicar a janela vigente em `now`. Não lança erros.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="evaluatePolicyQuotaAvailability"></a>evaluatePolicyQuotaAvailability

```ts signature
export declare function evaluatePolicyQuotaAvailability(input: {
  quotas: readonly QuotaSnapshot[];
  allowedModels: readonly string[];
  now?: Date | string;
}): PolicyQuotaAvailability;
```

Classifica as especificações `provider/model` de `allowedModels` como disponíveis ou esgotadas em `now`. Especificações sem `/` são tratadas como disponíveis. Uma especificação fica esgotada quando alguma Cota correspondente tem restante menor que `QUOTA_ATTEMPT_UNITS`. Retorna total, listas de disponíveis e esgotadas, indicador de que todas esgotaram e mensagem. Não lança erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="formatQuotaLine"></a>formatQuotaLine

```ts signature
export declare function formatQuotaLine(quota: QuotaSnapshot & { remainingUnits?: number }): string;
```

Formata uma Cota em uma linha em português com provedor, conta, modelo, janela, usado/limite e restante. Usa `remainingUnits` quando informado; caso contrário, calcula `max(0, limitUnits - usedUnits)`. Inclui o instante de reinício quando `windowResetsAt` existe. Não lança erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)

## <a id="formatQuotaLines"></a>formatQuotaLines

```ts signature
export declare function formatQuotaLines(quotas: readonly QuotaSnapshot[]): string[];
```

Formata uma lista de Cotas em linhas usando `formatQuotaLine`. Retorna um array vazio para lista vazia; não lança erros.

**Learn:** [Cota](../../learn/cost-and-metrics.md#cota)
