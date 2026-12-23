# Classificação, recomendações e ativação de Modelo de decisão

## <a id="classifyTicket"></a>classifyTicket

```ts signature
export declare function classifyTicket(input: {
  title: string;
  body?: string;
  labels?: string[];
}): TicketClassification;
```

Classifica um ticket de forma determinística nas dez dimensões (complexidade, escopo, risco, ambiguidade, especialização, contexto, ferramentas, recursos, verificabilidade e reversibilidade) usando `title`, `body` e `labels`. Retorna um `TicketClassification` com níveis, motivos, tokens de recursos, recomendação de tier e esforço e o objeto `recommendation` com origem determinística. Não lança erros.

**Learn:** [Classificador](../../learn/overview.md#classificador)

## <a id="resolveClassificationRecommendation"></a>resolveClassificationRecommendation

```ts signature
export declare function resolveClassificationRecommendation(
  classification: TicketClassification,
  modelRecommendation?: ClassificationModelRecommendation | null,
): ResolvedClassificationRecommendation;
```

Resolve a recomendação efetiva de uma classificação a partir de uma recomendação opcional de Modelo de decisão. Mantém a recomendação determinística de `classification` e indica em `overridden` se o tier ou esforço recomendado pelo modelo difere. Retorna `ResolvedClassificationRecommendation` com a recomendação determinística, a recomendação do modelo normalizada e os motivos; não lança erros.

**Learn:** [Classificador](../../learn/overview.md#classificador), [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_ACTIVATION_REJECTION_REASONS"></a>DECISION_ACTIVATION_REJECTION_REASONS

```ts signature
export declare const DECISION_ACTIVATION_REJECTION_REASONS: readonly ["invalid-request", "missing-field", "forbidden-content", "project-not-found", "definition-not-found", "evaluation-not-found", "definition-mismatch", "version-mismatch", "hash-mismatch", "model-mismatch"];
```

Lista fechada dos motivos de recusa de uma solicitação de Ativação de Modelo de decisão: `invalid-request`, `missing-field`, `forbidden-content`, `project-not-found`, `definition-not-found`, `evaluation-not-found`, `definition-mismatch`, `version-mismatch`, `hash-mismatch` e `model-mismatch`.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="decisionAlternativeSelection"></a>decisionAlternativeSelection

```ts signature
export declare function decisionAlternativeSelection(
  alternativeId: string,
): DecisionAlternativeSelection | null;
```

Converte o identificador de uma alternativa de Recomendação em tier e esforço. Aceita `low`, `medium`, `high`, `economy`, `standard` e `premium`, sem diferenciar maiúsculas nem espaços nas bordas. Retorna `{ alternativeId, modelTier, effort }` ou `null` quando a alternativa não é reconhecida; não lança erros.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="evaluateDecisionActivationRequest"></a>evaluateDecisionActivationRequest

```ts signature
export declare function evaluateDecisionActivationRequest(input: {
  request: DecisionActivationRequest;
  evaluation: {
    id: string;
    definition: { id: string; version: number; hash: string };
    model: DecisionModelReference;
  } | null;
  definition: {
    definitionId: string;
    version: number;
    hash: string;
  } | null;
  now?: Date | string;
}): DecisionActivationPlan;
```

Avalia uma solicitação de Ativação de Modelo de decisão contra a Avaliação registrada e a Definição de Modelo de decisão versionada informadas. Exige `evaluation` e `definition` presentes e confere definição, versão, hash e, quando `request.model` é informado, a referência de modelo, acumulando todos os motivos de recusa. Retorna `DecisionActivationPlan` com a configuração de ativação, o modelo da avaliação e `activatedAt` em ISO, ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="isDecisionSelectionAllowedByPolicy"></a>isDecisionSelectionAllowedByPolicy

```ts signature
export declare function isDecisionSelectionAllowedByPolicy(input: {
  modelTier: ModelTier;
  effort: ModelEffort;
  policy: Record<string, unknown>;
}): { allowed: boolean; reason: string | null };
```

Verifica se a combinação de `modelTier` e `effort` é permitida pelos `allowedModels` da política do projeto, considerando a cadeia de candidatos de modelos. Retorna `{ allowed, reason }`, com `reason` nulo quando permitido e a explicação da recusa quando negado. Não lança erros.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="parseDecisionActivationConfig"></a>parseDecisionActivationConfig

```ts signature
export declare function parseDecisionActivationConfig(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionActivationConfigValidation;
```

Valida e normaliza uma configuração persistida de Ativação de Modelo de decisão com definição, versão, hash SHA-256, avaliação, referência de modelo, decisor, motivo opcional e timestamp ISO. Rejeita chaves extras, campos ausentes, identificadores inválidos, hash inválido, conteúdo sensível e segredos conhecidos em `knownSecrets`. Retorna `{ ok: true, config }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="parseDecisionActivationRequest"></a>parseDecisionActivationRequest

```ts signature
export declare function parseDecisionActivationRequest(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionActivationRequestValidation;
```

Valida uma solicitação de Ativação de Modelo de decisão vinda de entrada externa. Exige `definitionId`, `definitionVersion` inteiro positivo, `evaluationId` e `decidedBy`; aceita `model` opcional com `id` e `version` e `reason` opcional. Rejeita chaves inesperadas, chaves proibidas e conteúdo sensível em `knownSecrets`, retornando `{ ok: true, request }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="resolveDecisionActivationSelection"></a>resolveDecisionActivationSelection

```ts signature
export declare function resolveDecisionActivationSelection(input: {
  classification: TicketClassification;
  recommendation: Pick<
    DecisionModelRecommendation,
    | "recommendedAlternative"
    | "definitionId"
    | "definitionVersion"
    | "definitionHash"
    | "model"
  >;
  definition: Pick<DecisionModelDefinition, "id" | "version" | "hash">;
  activation: Pick<
    DecisionActivationConfig,
    | "definitionId"
    | "definitionVersion"
    | "definitionHash"
    | "evaluationId"
    | "model"
    | "decidedBy"
  >;
  policy: Record<string, unknown>;
  explicitModelTier?: boolean;
}): DecisionActivationResolution;
```

Aplica uma Recomendação de Modelo de decisão ativo à seleção de tier e esforço de um Run. Retorna resolução determinística com `applied: false` e motivo (`activation-mismatch`, `deterministic-precedence` ou `outside-policy`) quando a ativação, definição ou recomendação não coincidem, quando há `explicitModelTier`, quando a alternativa não mapeia tier e esforço, quando a recomendação reduz a seleção determinística ou quando a política do projeto não permite a escolha. Em sucesso retorna `applied: true`, `source: "decision-model"` e a classificação atualizada; não lança erros.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionActivationConfig"></a>DecisionActivationConfig

```ts signature
export interface DecisionActivationConfig {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  evaluationId: string;
  model: DecisionModelReference;
  decidedBy: string;
  reason: string | null;
  activatedAt: string;
}
```

Configuração persistida de uma Ativação de Modelo de decisão. Registra a Definição de Modelo de decisão e versão, o hash, o identificador da Avaliação registrada, o modelo, quem decidiu, o motivo e o instante da ativação.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="DecisionActivationConfigValidation"></a>DecisionActivationConfigValidation

```ts signature
export type DecisionActivationConfigValidation =
  | { ok: true; config: DecisionActivationConfig }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };
```

Resultado da validação de uma configuração de ativação: `{ ok: true, config }` em sucesso ou `{ ok: false, reasons, errors }` com os motivos de recusa e mensagens.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionActivationPlan"></a>DecisionActivationPlan

```ts signature
export type DecisionActivationPlan =
  | { ok: true; activation: DecisionActivationConfig }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };
```

Resultado da avaliação de uma solicitação de ativação: `{ ok: true, activation }` com a configuração pronta ou `{ ok: false, reasons, errors }` com os motivos de recusa.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionActivationRejectionReason"></a>DecisionActivationRejectionReason

```ts signature
export type DecisionActivationRejectionReason =
  (typeof DECISION_ACTIVATION_REJECTION_REASONS)[number];
```

Motivo de recusa de uma solicitação ou configuração de Ativação de Modelo de decisão. É um dos valores de `DECISION_ACTIVATION_REJECTION_REASONS`.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionActivationRequest"></a>DecisionActivationRequest

```ts signature
export interface DecisionActivationRequest {
  definitionId: string;
  definitionVersion: number;
  evaluationId: string;
  model: DecisionModelReference | null;
  decidedBy: string;
  reason: string | null;
}
```

Dados de entrada de uma solicitação de Ativação de Modelo de decisão: definição e versão, avaliação registrada, referência de modelo opcional ou nula, decisor obrigatório e motivo opcional ou nulo.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao), [Avaliação registrada](../../learn/decisions.md#avaliacao-registrada)

## <a id="DecisionActivationRequestValidation"></a>DecisionActivationRequestValidation

```ts signature
export type DecisionActivationRequestValidation =
  | { ok: true; request: DecisionActivationRequest }
  | {
      ok: false;
      reasons: DecisionActivationRejectionReason[];
      errors: string[];
    };
```

Resultado da validação de uma solicitação de ativação: `{ ok: true, request }` em sucesso ou `{ ok: false, reasons, errors }` com os motivos de recusa e mensagens.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionActivationResolution"></a>DecisionActivationResolution

```ts signature
export interface DecisionActivationResolution {
  applied: boolean;
  modelTier: ModelTier;
  effort: ModelEffort;
  source: "deterministic" | "decision-model";
  alternativeId: string | null;
  failure: {
    reason: DecisionActivationFailureReason;
    message: string;
  } | null;
  classification: TicketClassification;
  reasons: string[];
}
```

Resultado de aplicar uma Recomendação ativa à seleção de um Run. Indica se a recomendação foi aplicada, o tier e esforço efetivos, a origem (`deterministic` ou `decision-model`), a alternativa, a falha quando houver, a classificação resultante e os motivos.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionAlternativeSelection"></a>DecisionAlternativeSelection

```ts signature
export interface DecisionAlternativeSelection {
  alternativeId: string;
  modelTier: ModelTier;
  effort: ModelEffort;
}
```

Mapeamento de uma alternativa de Recomendação para tier de modelo e esforço, preservando o identificador original da alternativa.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DECISION_DEFINITION_ID_PATTERN"></a>DECISION_DEFINITION_ID_PATTERN

```ts signature
export declare const DECISION_DEFINITION_ID_PATTERN: RegExp;
```

Expressão regular de identificador de Definição de Modelo de decisão: inicia com letra ou dígito e admite letras, dígitos, ponto, sublinhado e hífen até 64 caracteres.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DECISION_DEFINITION_REJECTION_REASONS"></a>DECISION_DEFINITION_REJECTION_REASONS

```ts signature
export declare const DECISION_DEFINITION_REJECTION_REASONS: readonly ["invalid-definition", "missing-field", "duplicate-id", "duplicate-label", "invalid-threshold", "forbidden-content", "hash-mismatch", "version-invalid"];
```

Lista fechada dos motivos de recusa de Definição de Modelo de decisão: `invalid-definition`, `missing-field`, `duplicate-id`, `duplicate-label`, `invalid-threshold`, `forbidden-content`, `hash-mismatch` e `version-invalid`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DECISION_IDENTIFIER_PATTERN"></a>DECISION_IDENTIFIER_PATTERN

```ts signature
export declare const DECISION_IDENTIFIER_PATTERN: RegExp;
```

Expressão regular de identificador usado em definições, alternativas, limiares e modelos: inicia com letra ou dígito e admite letras, dígitos, ponto, sublinhado e hífen até 64 caracteres.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DECISION_ACTIVATION_FAILURE_REASONS"></a>DECISION_ACTIVATION_FAILURE_REASONS

```ts signature
export declare const DECISION_ACTIVATION_FAILURE_REASONS: readonly ["outside-policy", "activation-mismatch", "deterministic-precedence"];
```

Lista fechada dos motivos de falha ao aplicar uma Recomendação de Modelo de decisão ativo: `outside-policy`, `activation-mismatch` e `deterministic-precedence`.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DECISION_MODEL_ADAPTER_FAILURE_REASONS"></a>DECISION_MODEL_ADAPTER_FAILURE_REASONS

```ts signature
export declare const DECISION_MODEL_ADAPTER_FAILURE_REASONS: readonly ["timeout", "unavailable", "api-error", "invalid-response"];
```

Lista fechada dos motivos de falha do adaptador de Modelo de decisão: `timeout`, `unavailable`, `api-error` e `invalid-response`.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="DECISION_MODEL_FAILURE_REASONS"></a>DECISION_MODEL_FAILURE_REASONS

```ts signature
export declare const DECISION_MODEL_FAILURE_REASONS: readonly ["timeout", "unavailable", "api-error", "invalid-response", "outside-policy", "activation-mismatch", "deterministic-precedence"];
```

Lista fechada com todos os motivos de falha de Modelo de decisão: os motivos do adaptador seguidos dos motivos de ativação.

**Learn:** [Fallback](../../learn/decisions.md#fallback), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DECISION_MODEL_INPUT_KIND"></a>DECISION_MODEL_INPUT_KIND

```ts signature
export declare const DECISION_MODEL_INPUT_KIND: "decision-input";
```

Valor fixo do campo `kind` da entrada de um Modelo de decisão: `decision-input`.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_INPUT_VERSION"></a>DECISION_MODEL_INPUT_VERSION

```ts signature
export declare const DECISION_MODEL_INPUT_VERSION: 1;
```

Versão fixa do formato de entrada de um Modelo de decisão.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_MAX_BODY_LENGTH"></a>DECISION_MODEL_MAX_BODY_LENGTH

```ts signature
export declare const DECISION_MODEL_MAX_BODY_LENGTH: 2000;
```

Tamanho máximo em caracteres do corpo do ticket na entrada de um Modelo de decisão.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_MAX_JUSTIFICATION_LENGTH"></a>DECISION_MODEL_MAX_JUSTIFICATION_LENGTH

```ts signature
export declare const DECISION_MODEL_MAX_JUSTIFICATION_LENGTH: 280;
```

Tamanho máximo em caracteres da justificativa de uma Recomendação.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DECISION_MODEL_MAX_TITLE_LENGTH"></a>DECISION_MODEL_MAX_TITLE_LENGTH

```ts signature
export declare const DECISION_MODEL_MAX_TITLE_LENGTH: 300;
```

Tamanho máximo em caracteres do título do ticket na entrada de um Modelo de decisão.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DECISION_MODEL_OUTPUT_REJECTION_REASONS"></a>DECISION_MODEL_OUTPUT_REJECTION_REASONS

```ts signature
export declare const DECISION_MODEL_OUTPUT_REJECTION_REASONS: readonly ["invalid-output", "missing-field", "ambiguous", "definition-mismatch", "version-mismatch", "hash-mismatch", "unknown-alternative", "invalid-confidence", "invalid-justification", "threshold-violated", "invalid-model", "forbidden-content", "timeout", "unavailable", "api-error", "invalid-response"];
```

Lista fechada dos motivos de recusa da saída de um Modelo de decisão, incluindo problemas de formato, vínculo com a definição, alternativa, confiança, justificativa, limiar, modelo, conteúdo proibido e falhas do adaptador.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DECISION_MODEL_TIERS"></a>DECISION_MODEL_TIERS

```ts signature
export declare const DECISION_MODEL_TIERS: readonly ["economy", "standard", "premium"];
```

Lista fechada dos tiers de modelo aceitos: `economy`, `standard` e `premium`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DECISION_THRESHOLD_OPERATORS"></a>DECISION_THRESHOLD_OPERATORS

```ts signature
export declare const DECISION_THRESHOLD_OPERATORS: readonly [">=", ">", "<=", "<", "=="];
```

Lista fechada dos operadores de limiar aceitos na Definição de Modelo de decisão: `>=`, `>`, `<=`, `<` e `==`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelAdapterError"></a>DecisionModelAdapterError

```ts signature
export declare class DecisionModelAdapterError extends Error {
  readonly reason: DecisionModelAdapterFailureReason;
  readonly status: number | null;
  readonly retryable: boolean;
  readonly outputReasons: DecisionModelOutputRejectionReason[];
  constructor(init: DecisionModelAdapterErrorInit);
}
```

Erro lançado por um adaptador de Modelo de decisão para sinalizar falha de execução. Registra o motivo do adaptador, o status HTTP opcional, se a falha é repetível e os motivos de recusa de saída; por padrão, `timeout`, `unavailable` e `api-error` com status 429 ou 5xx são repetíveis.

**Learn:** [Fallback](../../learn/decisions.md#fallback), [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionModelContractError"></a>DecisionModelContractError

```ts signature
export declare class DecisionModelContractError extends Error {
  readonly reason: string;
  readonly errors: string[];
  constructor(reason: string, message: string, errors?: string[]);
}
```

Erro de contrato de Modelo de decisão, usado em validação, sanitização e preparação de entrada, definição ou avaliação. Registra o motivo e a lista de erros detalhados.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="FIXTURE_DECISION_MODEL"></a>FIXTURE_DECISION_MODEL

```ts signature
export declare const FIXTURE_DECISION_MODEL: DecisionModelReference;
```

Referência de modelo de decisão de fixture usada por padrão no adaptador de fixture: identificador `fixture-decision-model` e versão `1.0.0`.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="buildDecisionModelDefinition"></a>buildDecisionModelDefinition

```ts signature
export declare function buildDecisionModelDefinition(
  input: DecisionModelDefinitionInput,
  version: number,
): DecisionModelDefinition;
```

Monta uma Definição de Modelo de decisão versionada a partir de `input` e `version`. Valida o conteúdo, exige versão inteira positiva e calcula o hash SHA-256 canônico com `decisionModelDefinitionHash`. Lança `Error` quando o conteúdo é inválido ou a versão não é um inteiro positivo.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="createFixtureDecisionModelAdapter"></a>createFixtureDecisionModelAdapter

```ts signature
export declare function createFixtureDecisionModelAdapter(
  options: FixtureDecisionModelAdapterOptions,
): DecisionModelAdapter;
```

Cria um adaptador de Modelo de decisão em memória a partir da função `select`. Usa `FIXTURE_DECISION_MODEL` quando `model` não é informado, normaliza `cost` com `normalizeDecisionModelCost` e repassa `costPerCallUsd`. Lança `Error` quando `costPerCallUsd` não é um número finito não negativo.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="decisionDefinitionFromRecord"></a>decisionDefinitionFromRecord

```ts signature
export declare function decisionDefinitionFromRecord(record: {
  definitionId: string;
  version: number;
  hash: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
}): DecisionModelDefinition;
```

Converte um registro persistido com `definitionId` em uma Definição de Modelo de decisão, copiando versão, hash, título, descrição, pergunta, alternativas e limiares. Não lança erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="decisionModelDefinitionHash"></a>decisionModelDefinitionHash

```ts signature
export declare function decisionModelDefinitionHash(
  content: DecisionModelDefinitionContent,
  version: number,
): string;
```

Calcula o hash SHA-256 em hexadecimal da Definição de Modelo de decisão canônica formada por `content` e `version`, incluindo id, título, descrição, pergunta, alternativas e limiares. Não lança erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="decisionModelInputChecksum"></a>decisionModelInputChecksum

```ts signature
export declare function decisionModelInputChecksum(input: DecisionModelInput): string;
```

Calcula o hash SHA-256 em hexadecimal de uma entrada de Modelo de decisão usando JSON canônico com chaves ordenadas. Não lança erros.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="evaluateDecisionModel"></a>evaluateDecisionModel

```ts signature
export declare function evaluateDecisionModel(
  adapter: DecisionModelAdapter,
  input: {
    definition: DecisionModelDefinition;
    input: unknown;
  },
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): Promise<DecisionModelEvaluation>;
```

Prepara a requisição a partir de `definition` e `input`, chama `adapter.recommend` e valida a saída contra a definição. Converte `DecisionModelAdapterError` em falha com o motivo e o status informados, erros inesperados do adaptador em `api-error` não repetível e saída inválida em `invalid-response` com os motivos de recusa; também rejeita saída cujo modelo difere de `adapter.model`. Retorna `DecisionModelEvaluation` resolvido; lança `DecisionModelContractError` quando a definição ou a entrada são inválidas antes da chamada.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao), [Fallback](../../learn/decisions.md#fallback)

## <a id="normalizeDecisionModelCost"></a>normalizeDecisionModelCost

```ts signature
export declare function normalizeDecisionModelCost(raw: unknown): DecisionModelCost | null;
```

Normaliza um custo de Modelo de decisão. Aceita apenas um objeto com `amount` finito não negativo e `currency` no formato de identificador de moeda; retorna `{ amount, currency }` com a moeda em maiúsculas ou `null` quando o valor é inválido. Não lança erros.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica), [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="parseDecisionModelDefinitionRegistration"></a>parseDecisionModelDefinitionRegistration

```ts signature
export declare function parseDecisionModelDefinitionRegistration(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelDefinitionRegistration;
```

Valida uma entrada de cadastro de Definição de Modelo de decisão, incluindo conteúdo e versão solicitada opcional. Rejeita campos esperados ausentes, chaves inesperadas, chaves proibidas, conteúdo sensível e versão inválida. Retorna `{ ok: true, content, requestedVersion }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="planDecisionDefinitionVersion"></a>planDecisionDefinitionVersion

```ts signature
export declare function planDecisionDefinitionVersion(input: {
  content: DecisionModelDefinitionContent;
  existing: readonly DecisionModelDefinition[];
  requestedVersion?: number | null;
}): DecisionDefinitionVersionPlan;
```

Planeja a criação ou reutilização de uma versão de Definição de Modelo de decisão a partir de `content`, das versões `existing` e de `requestedVersion` opcional. Retorna `{ ok: true, action: "created" | "existing", definition }` ou falha com `version-conflict` ou `invalid-version`. Lança `Error` quando o conteúdo é inválido, via construção da definição.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="prepareDecisionModelRequest"></a>prepareDecisionModelRequest

```ts signature
export declare function prepareDecisionModelRequest(
  rawInput: unknown,
  definition: DecisionModelDefinition,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelRequest;
```

Valida a Definição de Modelo de decisão e sanitiza e valida a entrada bruta para montar uma requisição de Modelo de decisão. Lança `DecisionModelContractError` com motivo `invalid-definition`, `invalid-input`, `missing-field` ou outro motivo de recusa da entrada. Retorna `{ definition, input }`.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="sanitizeDecisionModelInput"></a>sanitizeDecisionModelInput

```ts signature
export declare function sanitizeDecisionModelInput(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelInput;
```

Sanitiza e normaliza fatos de ticket, Run e projeto para a entrada de um Modelo de decisão. Redige e corta textos conforme `knownSecrets` e os limites do formato, aplica padrões de prioridade 50 e tier `standard`, ordena e deduplica listas e exige requisitos finitos e fatos obrigatórios. Lança `DecisionModelContractError` com motivo `invalid-input` ou `missing-field` quando a entrada não tem os fatos exigidos.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="validateDecisionModelDefinition"></a>validateDecisionModelDefinition

```ts signature
export declare function validateDecisionModelDefinition(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelDefinitionValidation;
```

Valida uma Definição de Modelo de decisão persistida, incluindo conteúdo, versão inteira positiva e hash SHA-256 correspondente. Rejeita chaves inesperadas, chaves proibidas e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, definition }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="validateDecisionModelDefinitionContent"></a>validateDecisionModelDefinitionContent

```ts signature
export declare function validateDecisionModelDefinitionContent(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelDefinitionContentValidation;
```

Valida o conteúdo de uma Definição de Modelo de decisão bruta: identificador, título e pergunta obrigatórios, descrição opcional, de 2 a 32 alternativas com ids e rótulos únicos e até 32 limiares com ids únicos, operador válido e valor finito. Rejeita chaves inesperadas, chaves proibidas e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, content }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="validateDecisionModelInput"></a>validateDecisionModelInput

```ts signature
export declare function validateDecisionModelInput(
  raw: unknown,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelInputValidation;
```

Valida a estrutura de uma entrada de Modelo de decisão: versão 1, tipo `decision-input`, fatos de ticket, Run e projeto, chaves permitidas, limites de tamanho, valores de status, Task e tier e hashes de commit. Rejeita chaves proibidas e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, input }` ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="validateDecisionModelOutput"></a>validateDecisionModelOutput

```ts signature
export declare function validateDecisionModelOutput(
  raw: unknown,
  definition: DecisionModelDefinition,
  options?: { knownSecrets?: readonly (string | null | undefined)[] },
): DecisionModelOutputValidation;
```

Valida a saída bruta de um Modelo de decisão contra `definition`: identidade de definição, versão e hash, referência de modelo, alternativa recomendada existente, confiança entre 0 e 1 com os limiares de confiança da definição e justificativa de até 280 caracteres. Rejeita campos ambíguos, chaves proibidas e conteúdo sensível em `knownSecrets`. Retorna `{ ok: true, recommendation }` com `advisoryOnly: true` e `authorizesEffect: false`, ou `{ ok: false, reasons, errors }`; não lança erros.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionActivationFailureReason"></a>DecisionActivationFailureReason

```ts signature
export type DecisionActivationFailureReason =
  (typeof DECISION_ACTIVATION_FAILURE_REASONS)[number];
```

Motivo de falha ao aplicar uma Recomendação de Modelo de decisão ativo à seleção: `outside-policy`, `activation-mismatch` ou `deterministic-precedence`.

**Learn:** [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionDefinitionRejectionReason"></a>DecisionDefinitionRejectionReason

```ts signature
export type DecisionDefinitionRejectionReason =
  (typeof DECISION_DEFINITION_REJECTION_REASONS)[number];
```

Motivo de recusa de uma Definição de Modelo de decisão. É um dos valores de `DECISION_DEFINITION_REJECTION_REASONS`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionDefinitionVersionPlan"></a>DecisionDefinitionVersionPlan

```ts signature
export type DecisionDefinitionVersionPlan =
  | {
      ok: true;
      action: "created" | "existing";
      definition: DecisionModelDefinition;
    }
  | {
      ok: false;
      reason: "version-conflict" | "invalid-version";
      error: string;
    };
```

Plano de versão de uma Definição de Modelo de decisão produzido por `planDecisionDefinitionVersion`: sucesso com ação `created` ou `existing` e a definição, ou falha com `version-conflict` ou `invalid-version`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelAdapter"></a>DecisionModelAdapter

```ts signature
export interface DecisionModelAdapter {
  readonly model: DecisionModelReference;
  readonly cost?: DecisionModelCost | null;
  /** Optional cost in USD for one recommendation call, used by evaluations. */
  readonly costPerCallUsd?: number;
  recommend(request: DecisionModelRequest): Promise<unknown> | unknown;
}
```

Contrato de um adaptador de Modelo de decisão. Expõe a referência `model`, custo e custo por chamada opcionais e o método `recommend`, que recebe a requisição e pode responder de forma síncrona ou assíncrona com a saída bruta a validar.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao), [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionModelAdapterFailureReason"></a>DecisionModelAdapterFailureReason

```ts signature
export type DecisionModelAdapterFailureReason =
  (typeof DECISION_MODEL_ADAPTER_FAILURE_REASONS)[number];
```

Motivo de falha do adaptador de Modelo de decisão: `timeout`, `unavailable`, `api-error` ou `invalid-response`.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="DecisionModelAdapterErrorInit"></a>DecisionModelAdapterErrorInit

```ts signature
export interface DecisionModelAdapterErrorInit {
  reason: DecisionModelAdapterFailureReason;
  message: string;
  status?: number | null;
  retryable?: boolean;
  outputReasons?: DecisionModelOutputRejectionReason[];
}
```

Dados de inicialização de `DecisionModelAdapterError`: motivo, mensagem, status HTTP opcional, indicador de repetibilidade e motivos de recusa de saída.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="DecisionModelAlternative"></a>DecisionModelAlternative

```ts signature
export interface DecisionModelAlternative {
  id: string;
  label: string;
  description: string | null;
}
```

Alternativa discreta de uma Definição de Modelo de decisão, com identificador, rótulo e descrição opcional.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelCost"></a>DecisionModelCost

```ts signature
export interface DecisionModelCost {
  amount: number;
  currency: string;
}
```

Custo reportado de uma chamada de Modelo de decisão, com valor e moeda.

**Learn:** [Avaliação histórica](../../learn/decisions.md#avaliacao-historica), [Modo de observação](../../learn/decisions.md#modo-de-observacao)

## <a id="DecisionModelDefinition"></a>DecisionModelDefinition

```ts signature
export interface DecisionModelDefinition extends DecisionModelDefinitionContent {
  version: number;
  hash: string;
}
```

Definição de Modelo de decisão completa e imutável, com o conteúdo mais versão e hash SHA-256.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelDefinitionContent"></a>DecisionModelDefinitionContent

```ts signature
export interface DecisionModelDefinitionContent {
  id: string;
  title: string;
  description: string | null;
  question: string;
  alternatives: DecisionModelAlternative[];
  thresholds: DecisionModelThreshold[];
}
```

Conteúdo de uma Definição de Modelo de decisão: identificador, título, descrição opcional, pergunta fechada, alternativas discretas e limiares.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelDefinitionContentValidation"></a>DecisionModelDefinitionContentValidation

```ts signature
export type DecisionModelDefinitionContentValidation =
  | { ok: true; content: DecisionModelDefinitionContent }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };
```

Resultado da validação do conteúdo de uma Definição de Modelo de decisão: `{ ok: true, content }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelDefinitionInput"></a>DecisionModelDefinitionInput

```ts signature
export interface DecisionModelDefinitionInput {
  id: string;
  title?: string;
  description?: string | null;
  question: string;
  alternatives: Array<{
    id: string;
    label: string;
    description?: string | null;
  }>;
  thresholds?: Array<{
    id: string;
    metric: string;
    operator: string;
    value: number;
    description?: string | null;
  }>;
}
```

Entrada para construir uma Definição de Modelo de decisão: `id`, `question` e `alternatives` obrigatórios; `title`, `description` e `thresholds` opcionais; o operador do limiar é recebido como string.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelDefinitionRegistration"></a>DecisionModelDefinitionRegistration

```ts signature
export type DecisionModelDefinitionRegistration =
  | {
      ok: true;
      content: DecisionModelDefinitionContent;
      requestedVersion: number | null;
    }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };
```

Resultado da validação de um cadastro de Definição de Modelo de decisão: sucesso com o conteúdo validado e a versão solicitada opcional, ou falha com motivos e erros.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelDefinitionValidation"></a>DecisionModelDefinitionValidation

```ts signature
export type DecisionModelDefinitionValidation =
  | { ok: true; definition: DecisionModelDefinition }
  | {
      ok: false;
      reasons: DecisionDefinitionRejectionReason[];
      errors: string[];
    };
```

Resultado da validação de uma Definição de Modelo de decisão completa: `{ ok: true, definition }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelEvaluation"></a>DecisionModelEvaluation

```ts signature
export type DecisionModelEvaluation =
  | { ok: true; recommendation: DecisionModelRecommendation }
  | {
      ok: false;
      reasons: DecisionModelOutputRejectionReason[];
      errors: string[];
      failure: DecisionModelFailure;
    };
```

Resultado de avaliar um Modelo de decisão: sucesso com a Recomendação validada ou falha com motivos, erros e a falha estruturada `failure`.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao), [Fallback](../../learn/decisions.md#fallback)

## <a id="DecisionModelFailure"></a>DecisionModelFailure

```ts signature
export interface DecisionModelFailure {
  reason: DecisionModelFailureReason;
  retryable: boolean;
  status: number | null;
  message: string;
  outputReasons: DecisionModelOutputRejectionReason[];
}
```

Falha estruturada de um Modelo de decisão, com motivo, indicador de repetibilidade, status HTTP opcional, mensagem e motivos de recusa de saída.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="DecisionModelFailureReason"></a>DecisionModelFailureReason

```ts signature
export type DecisionModelFailureReason =
  (typeof DECISION_MODEL_FAILURE_REASONS)[number];
```

Motivo de falha de Modelo de decisão, combinando os motivos do adaptador e os motivos de ativação.

**Learn:** [Fallback](../../learn/decisions.md#fallback), [Ativação de Modelo de decisão](../../learn/decisions.md#ativacao-de-modelo-de-decisao)

## <a id="DecisionModelInput"></a>DecisionModelInput

```ts signature
export interface DecisionModelInput {
  version: 1;
  kind: "decision-input";
  ticket: DecisionModelTicketFacts;
  run: DecisionModelRunFacts;
  project: DecisionModelProjectFacts;
}
```

Entrada versionada de um Modelo de decisão, com fatos sanitizados de ticket, Run e projeto.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelInputRejectionReason"></a>DecisionModelInputRejectionReason

```ts signature
export type DecisionModelInputRejectionReason =
  | "invalid-input"
  | "missing-field"
  | "forbidden-content";
```

Motivo de recusa da entrada de um Modelo de decisão: `invalid-input`, `missing-field` ou `forbidden-content`.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelInputValidation"></a>DecisionModelInputValidation

```ts signature
export type DecisionModelInputValidation =
  | { ok: true; input: DecisionModelInput }
  | {
      ok: false;
      reasons: DecisionModelInputRejectionReason[];
      errors: string[];
    };
```

Resultado da validação da entrada de um Modelo de decisão: `{ ok: true, input }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelOutputRejectionReason"></a>DecisionModelOutputRejectionReason

```ts signature
export type DecisionModelOutputRejectionReason =
  (typeof DECISION_MODEL_OUTPUT_REJECTION_REASONS)[number];
```

Motivo de recusa da saída de um Modelo de decisão. É um dos valores de `DECISION_MODEL_OUTPUT_REJECTION_REASONS`.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionModelOutputValidation"></a>DecisionModelOutputValidation

```ts signature
export type DecisionModelOutputValidation =
  | { ok: true; recommendation: DecisionModelRecommendation }
  | {
      ok: false;
      reasons: DecisionModelOutputRejectionReason[];
      errors: string[];
    };
```

Resultado da validação da saída de um Modelo de decisão: `{ ok: true, recommendation }` ou `{ ok: false, reasons, errors }`.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionModelProjectFacts"></a>DecisionModelProjectFacts

```ts signature
export interface DecisionModelProjectFacts {
  id: string;
  name: string;
  baseBranch: string;
  autonomy: number | null;
  allowedModels: string[];
  maxAttempts: number | null;
}
```

Fatos sanitizados do projeto usados como entrada de um Modelo de decisão: identificador, nome, branch base, autonomia, modelos permitidos e tentativas máximas.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelRecommendation"></a>DecisionModelRecommendation

```ts signature
export interface DecisionModelRecommendation {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  model: DecisionModelReference;
  recommendedAlternative: string;
  alternativeLabel: string;
  confidence: number;
  justification: string;
  advisoryOnly: true;
  authorizesEffect: false;
}
```

Recomendação estruturada de um Modelo de decisão, com identidade da definição e do modelo, alternativa recomendada, rótulo, confiança e justificativa. É sempre advisory: `advisoryOnly` é verdadeiro e `authorizesEffect` é falso.

**Learn:** [Recomendação](../../learn/decisions.md#recomendacao)

## <a id="DecisionModelReference"></a>DecisionModelReference

```ts signature
export interface DecisionModelReference {
  id: string;
  version: string;
}
```

Referência de modelo de decisão, com identificador e versão.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelRequest"></a>DecisionModelRequest

```ts signature
export interface DecisionModelRequest {
  definition: DecisionModelDefinition;
  input: DecisionModelInput;
}
```

Requisição entregue ao adaptador de Modelo de decisão: a Definição de Modelo de decisão validada e a entrada sanitizada.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelRequirementsFacts"></a>DecisionModelRequirementsFacts

```ts signature
export interface DecisionModelRequirementsFacts {
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
}
```

Requisitos de recursos do Run na entrada de um Modelo de decisão: disco em MB, memória em MB e núcleos de CPU.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelRunFacts"></a>DecisionModelRunFacts

```ts signature
export interface DecisionModelRunFacts {
  id: string;
  task: TaskKind;
  status: RunStatus;
  priority: number;
  modelTier: DecisionModelTier;
  requirements: DecisionModelRequirementsFacts;
  baseRef: string | null;
  baseCommit: string | null;
}
```

Fatos sanitizados do Run usados como entrada de um Modelo de decisão: identidade, Task, status, prioridade, tier, requisitos e base.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelThreshold"></a>DecisionModelThreshold

```ts signature
export interface DecisionModelThreshold {
  id: string;
  metric: string;
  operator: DecisionThresholdOperator;
  value: number;
  description: string | null;
}
```

Limiar de uma Definição de Modelo de decisão, com identificador, métrica, operador, valor e descrição opcional.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionModelTicketFacts"></a>DecisionModelTicketFacts

```ts signature
export interface DecisionModelTicketFacts {
  ref: string;
  title: string;
  body: string | null;
  labels: string[];
}
```

Fatos sanitizados do ticket usados como entrada de um Modelo de decisão: referência, título, corpo opcional e rótulos.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="DecisionModelTier"></a>DecisionModelTier

```ts signature
export type DecisionModelTier = (typeof DECISION_MODEL_TIERS)[number];
```

Tier de modelo de decisão: `economy`, `standard` ou `premium`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="DecisionThresholdOperator"></a>DecisionThresholdOperator

```ts signature
export type DecisionThresholdOperator =
  (typeof DECISION_THRESHOLD_OPERATORS)[number];
```

Operador de limiar aceito em uma Definição de Modelo de decisão: `>=`, `>`, `<=`, `<` ou `==`.

**Learn:** [Definição de Modelo de decisão](../../learn/decisions.md#definicao-de-modelo-de-decisao)

## <a id="FixtureDecisionModelAdapterOptions"></a>FixtureDecisionModelAdapterOptions

```ts signature
export interface FixtureDecisionModelAdapterOptions {
  model?: DecisionModelReference;
  cost?: DecisionModelCost | null;
  costPerCallUsd?: number;
  select: (
    request: DecisionModelRequest,
  ) => FixtureDecisionSelection | Promise<FixtureDecisionSelection>;
}
```

Opções para criar um adaptador de Modelo de decisão de fixture: referência de modelo padrão, custo e custo por chamada opcionais e a função `select` que escolhe a alternativa a cada requisição.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao)

## <a id="FixtureDecisionSelection"></a>FixtureDecisionSelection

```ts signature
export interface FixtureDecisionSelection {
  recommendedAlternative: string;
  confidence: number;
  justification: string;
}
```

Seleção retornada pela função de um adaptador de fixture: alternativa recomendada, confiança e justificativa.

**Learn:** [Modelo de decisão](../../learn/overview.md#modelo-de-decisao), [Recomendação](../../learn/decisions.md#recomendacao)
