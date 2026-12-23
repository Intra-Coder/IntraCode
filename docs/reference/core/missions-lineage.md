# Decomposição, Missões e linhagem de Trigger/Run

Exports públicos de `@software-factory/core` para Decomposição, Missões e origem e linhagem de Trigger/Run. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="createDecompositionArtifact"></a>createDecompositionArtifact

```ts signature
export declare function createDecompositionArtifact(input: {
  issue?: DecompositionIssueRef;
  plan: DecompositionPlan;
}): DecompositionArtifact;
```

Cria um `DecompositionArtifact` versão 1 a partir de `plan` e de uma Issue opcional em `issue`. Valida o plano com `validateDecompositionPlan` e copia a referência da Issue. Retorna o artefato com os recortes normalizados. Lança `Error` com a mensagem `invalid decomposition plan: <erro>` quando o plano é inválido; não valida os campos de `issue`.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionArtifact"></a>DecompositionArtifact

```ts signature
export interface DecompositionArtifact {
  version: 1;
  issue?: DecompositionIssueRef;
  slices: DecompositionSlice[];
  spec?: SpecDocument;
  reply?: string;
}
```

Artefato persistido da Decomposição: `version` fixa em 1, referência opcional à Issue de origem em `issue` e a lista de recortes em `slices`.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionArtifactValidation"></a>DecompositionArtifactValidation

```ts signature
export type DecompositionArtifactValidation =
  | { ok: true; artifact: DecompositionArtifact }
  | { ok: false; error: string };
```

Resultado da validação de um artefato `decomposition`: `{ ok: true, artifact }` com o artefato normalizado ou `{ ok: false, error }` com a descrição do primeiro problema encontrado.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionIssueRef"></a>DecompositionIssueRef

```ts signature
export interface DecompositionIssueRef {
  repository: string;
  number: number;
  id?: string;
}
```

Referência à Issue de origem da Decomposição: repositório, número da Issue e identificador opcional.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao), [Triggers do GitHub](../../learn/queues-and-maintenance.md#triggers-github)

## <a id="DecompositionPlan"></a>DecompositionPlan

```ts signature
export interface DecompositionPlan {
  slices: DecompositionSlice[];
  /** Present when the plan answers a planning conversation. */
  spec?: SpecDocument;
  reply?: string;
}
```

Plano de Decomposição com a lista de recortes em `slices`; é o formato aceito por `validateDecompositionPlan`.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionSlice"></a>DecompositionSlice

```ts signature
export interface DecompositionSlice {
  key: string;
  title: string;
  description: string;
  dependencies: string[];
  readinessCriteria: string[];
  /** Repository paths the slice expects to change; none means unknown. */
  paths?: string[];
}
```

Recorte da Decomposição: chave estável e única em `key`, título, descrição, dependências por chave de recorte em `dependencies` e critérios de prontidão em `readinessCriteria`.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="DecompositionValidation"></a>DecompositionValidation

```ts signature
export type DecompositionValidation =
  | { ok: true; plan: DecompositionPlan }
  | { ok: false; error: string };
```

Resultado da validação de um plano de Decomposição: `{ ok: true, plan }` com o plano normalizado ou `{ ok: false, error }` com a descrição do primeiro problema encontrado.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="extractDecompositionPlan"></a>extractDecompositionPlan

```ts signature
export declare function extractDecompositionPlan(text: string): DecompositionValidation;
```

Extrai do texto `text` o primeiro JSON que contém a chave `slices` e o valida com `validateDecompositionPlan`. Procura primeiro no texto inteiro, depois em blocos de código cercados e por fim em objetos JSON balanceados encontrados no texto. Retorna `{ ok: false, error: "decomposition output must contain a JSON object with slices" }` quando nenhum candidato contém `slices`; não lança erros.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="parseDecompositionArtifact"></a>parseDecompositionArtifact

```ts signature
export declare function parseDecompositionArtifact(content: string): DecompositionArtifactValidation;
```

Interpreta o JSON de `content` como artefato `decomposition`: exige `version` igual a 1, plano válido segundo `validateDecompositionPlan` e, quando `issue` existe, `repository` não vazio, `number` inteiro seguro maior ou igual a 1 e `id` string opcional. Retorna `{ ok: true, artifact }` com o artefato normalizado ou `{ ok: false, error }`; não lança erros.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="validateDecompositionPlan"></a>validateDecompositionPlan

```ts signature
export declare function validateDecompositionPlan(raw: unknown): DecompositionValidation;
```

Valida um plano de Decomposição bruto. Exige um objeto com `slices` não vazio; cada recorte precisa de chave única no padrão `^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$` (aceita `id` como alias de `key`), título, descrição, `dependencies` como lista de strings (padrão vazio) e ao menos um critério de prontidão em `readinessCriteria`, `readiness_criteria`, `criteria` ou `acceptanceCriteria`. Verifica que toda dependência referencia recorte conhecido e que não há ciclo; apara strings e deduplica dependências. Retorna `{ ok: true, plan }` ou `{ ok: false, error }`; não lança erros.

**Learn:** [Decomposição](../../learn/queues-and-maintenance.md#decomposicao)

## <a id="MAX_MISSION_ID_LENGTH"></a>MAX_MISSION_ID_LENGTH

```ts signature
export declare const MAX_MISSION_ID_LENGTH: 128;
```

Comprimento máximo em caracteres do identificador de uma Missão: 128.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="MAX_MISSION_NAME_LENGTH"></a>MAX_MISSION_NAME_LENGTH

```ts signature
export declare const MAX_MISSION_NAME_LENGTH: 200;
```

Comprimento máximo em caracteres do nome de uma Missão: 200.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="MAX_MISSION_SCOPE_BYTES"></a>MAX_MISSION_SCOPE_BYTES

```ts signature
export declare const MAX_MISSION_SCOPE_BYTES: number;
```

Tamanho máximo em bytes do escopo JSON de uma Missão: 16 × 1024 bytes (16 KiB).

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="MISSION_ID_PATTERN"></a>MISSION_ID_PATTERN

```ts signature
export declare const MISSION_ID_PATTERN: RegExp;
```

Expressão regular que valida o identificador de uma Missão: precisa começar com letra ASCII ou dígito e conter apenas letras ASCII, dígitos, ponto, sublinhado, dois-pontos e hífen.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="MissionDraft"></a>MissionDraft

```ts signature
export interface MissionDraft {
  id: string | null;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
}
```

Missão validada e normalizada: identificador em `id` (ou `null` quando omitido), projeto, nome e escopo JSON em `scope`.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="MissionInputValidation"></a>MissionInputValidation

```ts signature
export type MissionInputValidation = ValidationResult<MissionDraft>;
```

Resultado da validação da entrada de Missão: `{ ok: true, value }` com o `MissionDraft` normalizado ou `{ ok: false, errors }` com a lista de erros.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="validateMissionInput"></a>validateMissionInput

```ts signature
export declare function validateMissionInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): MissionInputValidation;
```

Valida e normaliza a entrada de uma Missão. Exige um objeto e aceita `id` opcional (até 128 caracteres e no padrão de identificador), `projectId` obrigatório, `name` obrigatório com até 200 caracteres e `scope` opcional como objeto JSON serializável de até 16 KiB (padrão `{}`). Apara `id`, `projectId` e `name`, acumula os erros de campo e recusa segredos conhecidos em `knownSecrets` e padrões sensíveis. Retorna `{ ok: true, value }` ou `{ ok: false, errors }`; não lança erros.

**Learn:** [Missão](../../learn/cost-and-metrics.md#missao)

## <a id="buildRunLineage"></a>buildRunLineage

```ts signature
export declare function buildRunLineage(input: BuildRunLineageInput): TriggerLineage;
```

Monta a linhagem versionada de um Run a partir de `origin`, `runId`, `task`, `lineageKind` opcional (padrão `"trigger"`), `project`, `triggerId`, `triggerLineage` e dos fatos de `sourceTrigger` e `sourceRun`. Herda e deduplica passos e `selfMaintenanceRunIds` das linhagens e fatos de origem, adiciona o Trigger atual quando necessário, adiciona o Run atual e marca automanutenção da cadeia e do alvo. Sanitiza identificadores e textos dos passos com `knownSecrets`, calcula raiz, pai, fonte e profundidade e retorna `TriggerLineage`; não lança erros.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger), [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="BuildRunLineageInput"></a>BuildRunLineageInput

```ts signature
export interface BuildRunLineageInput {
  runId: string;
  task?: string | null;
  origin: TriggerOrigin;
  lineageKind?: string | null;
  project?: SelfMaintenanceProjectFacts | null;
  triggerId?: string | null;
  triggerLineage?: TriggerLineage | null;
  sourceTrigger?: TriggerFacts | null;
  sourceRun?: TriggerRunFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada para `buildRunLineage`: identificador do Run, Task, origem obrigatória, tipo de linhagem opcional, fatos do projeto, Trigger atual, linhagem do Trigger, fatos do Trigger e do Run de origem e segredos conhecidos para sanitização.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="buildTriggerLineage"></a>buildTriggerLineage

```ts signature
export declare function buildTriggerLineage(input: BuildTriggerLineageInput): TriggerLineage;
```

Monta a linhagem versionada de um Trigger a partir de `origin`, `triggerId`, `task`, `project` e dos fatos de `sourceTrigger` e `sourceRun`. Normaliza a origem, herda e deduplica passos e `selfMaintenanceRunIds`, adiciona os nós de Trigger e Run de origem e o Trigger atual, e propaga a marca de automanutenção da origem, dos fatos de origem, da cadeia e do alvo. Define raiz, pai, fonte e profundidade a partir dos passos coletados e retorna `TriggerLineage` com `lineageKind` igual a `"trigger"`; não lança erros.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="BuildTriggerLineageInput"></a>BuildTriggerLineageInput

```ts signature
export interface BuildTriggerLineageInput {
  triggerId?: string | null;
  task?: string | null;
  origin: TriggerOrigin;
  sourceRun?: TriggerRunFacts | null;
  sourceTrigger?: TriggerFacts | null;
  project?: SelfMaintenanceProjectFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada para `buildTriggerLineage`: Trigger atual, Task, origem obrigatória, fatos do Run e do Trigger de origem, fatos do projeto e segredos conhecidos para sanitização.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="buildTriggerOrigin"></a>buildTriggerOrigin

```ts signature
export declare function buildTriggerOrigin(input: TriggerOriginInput): TriggerOrigin;
```

Constrói a origem versionada e sanitizada de um Trigger ou Run. Tipo ausente ou desconhecido vira `manual`; `source` vazio ou ausente recebe o padrão do tipo (`github-issue-event`, `manual-create`, `human-decision` ou `automation-trigger`); os demais textos são aparados, redigidos com `knownSecrets` e viram `null` quando vazios. `selfMaintenance` só é verdadeiro quando informado como `true`. Retorna `TriggerOrigin`; não lança erros.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger), [Triggers do GitHub](../../learn/queues-and-maintenance.md#triggers-github)

## <a id="evaluateTriggerRecursion"></a>evaluateTriggerRecursion

```ts signature
export declare function evaluateTriggerRecursion(input: TriggerRecursionInput): TriggerRecursionEvaluation;
```

Avalia se um Trigger pode ser criado sem cadeia recursiva de automanutenção. Identifica se o alvo muda a própria IntraCode a partir de `project` e `task`, normaliza ou constrói a linhagem a partir de `lineage`, `origin`, `triggerId`, `sourceRun` e `sourceTrigger`, e verifica se a fonte já é automanutenção. Retorna `TriggerRecursionEvaluation` com `allowed` verdadeiro e `reason` nulo, ou `allowed` falso com `reason` igual a `"recursive-self-maintenance-trigger"` quando alvo e fonte são automanutenção; inclui a política aplicável, a origem normalizada e a linhagem com a marca de automanutenção propagada. Não lança erros.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger), [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="normalizeTriggerLineage"></a>normalizeTriggerLineage

```ts signature
export declare function normalizeTriggerLineage(lineage: TriggerLineage | null | undefined, secrets?: readonly (string | null | undefined)[]): TriggerLineage | null;
```

Normaliza e sanitiza uma linhagem existente. Retorna `null` quando `lineage` não é um objeto; caso contrário, redige textos com `secrets`, descarta passos sem `kind` válido (`trigger` ou `run`) ou sem `id`, normaliza `originKind` desconhecido para `null`, força campos opcionais para `null`, deduplica `selfMaintenanceRunIds` e calcula `depth` como inteiro não negativo (ou `steps.length - 1` quando ausente ou inválido). Retorna `TriggerLineage` com versão 1; não lança erros.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TRIGGER_LINEAGE_VERSION"></a>TRIGGER_LINEAGE_VERSION

```ts signature
export declare const TRIGGER_LINEAGE_VERSION: 1;
```

Versão do formato de origem e linhagem de Trigger/Run: 1.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TRIGGER_ORIGIN_KINDS"></a>TRIGGER_ORIGIN_KINDS

```ts signature
export declare const TRIGGER_ORIGIN_KINDS: readonly ["github", "manual", "human-decision", "automation"];
```

Tupla imutável com os tipos de origem de Trigger/Run: `github`, `manual`, `human-decision` e `automation`.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TRIGGER_RECURSION_REASON"></a>TRIGGER_RECURSION_REASON

```ts signature
export declare const TRIGGER_RECURSION_REASON: "recursive-self-maintenance-trigger";
```

Motivo fixo de recusa de um Trigger de automanutenção derivado de cadeia recursiva: `recursive-self-maintenance-trigger`.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger), [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="TriggerFacts"></a>TriggerFacts

```ts signature
export interface TriggerFacts {
  id: string;
  projectId?: string | null;
  task?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}
```

Fatos de um Trigger de origem usados para montar linhagem: identificador, projeto, Task, origem e linhagem.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerLineage"></a>TriggerLineage

```ts signature
export interface TriggerLineage {
  version: 1;
  lineageKind: string | null;
  rootTriggerId: string | null;
  rootRunId: string | null;
  parentTriggerId: string | null;
  parentRunId: string | null;
  sourceRunId: string | null;
  sourceTriggerId: string | null;
  depth: number;
  selfMaintenance: boolean;
  selfMaintenanceRunIds: string[];
  steps: TriggerLineageStep[];
}
```

Linhagem versionada de um Trigger ou Run: versão 1, tipo de linhagem, raiz, pai e fonte de Trigger/Run, profundidade, marca de automanutenção, ids de Runs de automanutenção e passos ordenados da cadeia.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerLineageStep"></a>TriggerLineageStep

```ts signature
export interface TriggerLineageStep {
  kind: "trigger" | "run";
  id: string;
  task: string | null;
  originKind: TriggerOriginKind | null;
  selfMaintenance: boolean;
}
```

Nó da linhagem de Trigger/Run: tipo `trigger` ou `run`, identificador, Task, tipo de origem e marca de automanutenção.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerOrigin"></a>TriggerOrigin

```ts signature
export interface TriggerOrigin {
  version: 1;
  kind: TriggerOriginKind;
  source: string | null;
  actorId: string | null;
  surface: string | null;
  operationId: string | null;
  decisionId: string | null;
  sourceRunId: string | null;
  sourceTriggerId: string | null;
  repository: string | null;
  task: string | null;
  selfMaintenance: boolean;
}
```

Origem versionada e sanitizada de um Trigger ou Run: versão 1, tipo, fonte, ator, superfície, operação, decisão, Run e Trigger de origem, repositório, Task e marca de automanutenção.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerOriginInput"></a>TriggerOriginInput

```ts signature
export interface TriggerOriginInput {
  kind?: TriggerOriginKind | string | null;
  source?: string | null;
  actorId?: string | null;
  surface?: string | null;
  operationId?: string | null;
  decisionId?: string | null;
  sourceRunId?: string | null;
  sourceTriggerId?: string | null;
  repository?: string | null;
  task?: string | null;
  selfMaintenance?: boolean;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada para `buildTriggerOrigin`: campos de procedência opcionais, `kind` como tipo conhecido ou string a normalizar, marca de automanutenção e segredos conhecidos para sanitização.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerOriginKind"></a>TriggerOriginKind

```ts signature
export type TriggerOriginKind = (typeof TRIGGER_ORIGIN_KINDS)[number];
```

União dos tipos de origem de Trigger/Run: `github`, `manual`, `human-decision` ou `automation`.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerRecursionEvaluation"></a>TriggerRecursionEvaluation

```ts signature
export interface TriggerRecursionEvaluation {
  allowed: boolean;
  reason: typeof TRIGGER_RECURSION_REASON | null;
  targetSelfMaintenance: boolean;
  sourceSelfMaintenance: boolean;
  selfMaintenance: boolean;
  policy: SelfMaintenancePolicy;
  origin: TriggerOrigin;
  lineage: TriggerLineage;
}
```

Resultado da avaliação de recursão de Trigger: se é permitido, motivo de recusa, indicadores de automanutenção do alvo, da fonte e total, política de automanutenção aplicável, origem normalizada e linhagem resultante.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger), [Automanutenção](../../learn/delivery.md#automanutencao)

## <a id="TriggerRecursionInput"></a>TriggerRecursionInput

```ts signature
export interface TriggerRecursionInput {
  project: SelfMaintenanceProjectFacts;
  task?: string | null;
  triggerId?: string | null;
  origin: TriggerOrigin;
  lineage?: TriggerLineage | null;
  sourceRun?: TriggerRunFacts | null;
  sourceTrigger?: TriggerFacts | null;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada para `evaluateTriggerRecursion`: fatos do projeto, Task, Trigger atual, origem, linhagem opcional, fatos do Run e do Trigger de origem e segredos conhecidos para sanitização.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)

## <a id="TriggerRunFacts"></a>TriggerRunFacts

```ts signature
export interface TriggerRunFacts {
  id: string;
  projectId?: string | null;
  task?: string | null;
  project?: SelfMaintenanceProjectFacts | null;
  baseRef?: string | null;
  baseCommit?: string | null;
  evaluatedCommit?: string | null;
  triggerId?: string | null;
  origin?: TriggerOrigin | null;
  lineage?: TriggerLineage | null;
}
```

Fatos de um Run de origem usados para montar linhagem: identificador, projeto, Task, fatos do projeto, ref e commits de base e avaliado, Trigger, origem e linhagem.

**Learn:** [Origem e linhagem de Trigger/Run](../../learn/queues-and-maintenance.md#origem-e-linhagem-de-trigger)
