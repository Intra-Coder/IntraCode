# Capacidade, oferta e reservas

## <a id="DEFAULT_CAPACITY_POLICY"></a>DEFAULT_CAPACITY_POLICY

```ts signature
export declare const DEFAULT_CAPACITY_POLICY: CapacityPolicy;
```

Política padrão de capacidade de um Runner. Define `minFreeDiskMb` 5120, `minFreeMemoryMb` 1024, `maxLoadPerCpu` 1.2, `maxConcurrentRuns` 4, `diskReserveMb` 2048 e `memoryReserveMb` 512.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="admitBatch"></a>admitBatch

```ts signature
export declare function admitBatch(snapshot: RunnerSnapshot, policy: CapacityPolicy, requests: CapacityRequest[]): AdmissionBatchResult;
```

Avalia uma lista de pedidos de capacidade em ordem sobre o mesmo snapshot e a mesma política. Cada pedido aceito é descontado do saldo projetado de disco, memória, load e Runs ativas antes do pedido seguinte. Retorna os índices aceitos e os rejeitados com seus motivos em `AdmissionBatchResult`.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="evaluateCapacity"></a>evaluateCapacity

```ts signature
export declare function evaluateCapacity(snapshot: RunnerSnapshot, policy: CapacityPolicy, request: CapacityRequest, options?: CapacityAdmissionOptions): CapacityAssessment;
```

Verifica se um pedido de capacidade cabe em um snapshot de Runner segundo a política e as margens do Estágio de capacidade. Considera reservas pendentes informadas em `options.pendingReservations`, limites de concorrência do Runner e do projeto, sinais obrigatórios não medidos, estágio de capacidade e verificação de recuperação. Retorna `CapacityAssessment` com `allowed`, motivos, valores projetados e estágio; entrada inválida ou sinal ausente produz motivos e nega a admissão.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="unavailableSignals"></a>unavailableSignals

```ts signature
export declare function unavailableSignals(snapshot: RunnerSnapshot, declared?: RunnerSignal[]): RunnerSignal[];
```

Lista, na ordem canônica de sinais, os sinais do snapshot que não foram medidos ou que o Runner declarou como não medidos. Ausência de medição nunca é interpretada como capacidade ilimitada. O parâmetro `declared` acrescenta sinais indisponíveis.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="AdmissionBatchResult"></a>AdmissionBatchResult

```ts signature
export interface AdmissionBatchResult {
  accepted: number[];
  rejected: Array<{ index: number; reasons: string[] }>;
}
```

Resultado de admitBatch. `accepted` contém os índices aceitos; `rejected` contém o índice e os motivos de cada pedido rejeitado.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="evaluateFencingToken"></a>evaluateFencingToken

```ts signature
export declare function evaluateFencingToken(input: { currentToken: number; presentedToken: unknown }): FencingDecision;
```

Compara o token apresentado com o Fencing token vigente do Run. Retorna `{ accepted: true, fencingToken }` quando os tokens são iguais. Retorna `accepted: false` com motivo `missing-token` para valor ausente, não inteiro ou menor que 1, `stale-token` para token anterior e `invalid-token` para token maior que o vigente. Token vigente inválido é normalizado para 0.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="fencingRejectionMessage"></a>fencingRejectionMessage

```ts signature
export declare function fencingRejectionMessage(reason: FencingRejectionReason): string;
```

Retorna a mensagem determinística de rejeição de escrita associada a cada motivo de rejeição de Fencing token.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="isFencingRejectionReason"></a>isFencingRejectionReason

```ts signature
export declare function isFencingRejectionReason(value: unknown): value is FencingRejectionReason;
```

Guarda de tipo que reconhece os motivos `missing-token`, `stale-token`, `invalid-token` e `holder-mismatch`.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="resolveRunHolder"></a>resolveRunHolder

```ts signature
export declare function resolveRunHolder(input: RunHolderInput): RunHolder;
```

Resolve o detentor atual do Run a partir do Fencing token vigente. Seleciona a Oferta e a Reserva de capacidade mais recentes do Run na época atual; dados de épocas anteriores são ignorados. Marca `active` quando o Run está `assigned` ou `running`, a Oferta é confirmada ou pendente e a Reserva de capacidade está ativa e não expirada, inclusive pendente para `assigned`. Retorna ids, estados e expirações em `RunHolder`.

**Learn:** [Fencing token](../../learn/capacity.md#fencing-token)

## <a id="DEFAULT_OFFER_TTL_MS"></a>DEFAULT_OFFER_TTL_MS

```ts signature
export declare const DEFAULT_OFFER_TTL_MS: 10000;
```

TTL padrão em milissegundos de uma Oferta: 10 segundos.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="evaluateOfferConfirmation"></a>evaluateOfferConfirmation

```ts signature
export declare function evaluateOfferConfirmation(offer: Pick<RunnerOffer, "state" | "expiresAt" | "runnerId" | "runId">, input: { runnerId: string; runId?: string; now?: Date }): OfferConfirmationDecision;
```

Avalia a confirmação de uma Oferta por um Runner. Retorna `run-mismatch` ou `runner-mismatch` quando os identificadores recebidos divergem; `expired` ou `released` conforme o estado; `allowed: true` com `alreadyConfirmed: true` para Oferta já confirmada; e `allowed: true` com `alreadyConfirmed: false` para Oferta pendente válida. `now` padrão é a data atual.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="isOfferExpired"></a>isOfferExpired

```ts signature
export declare function isOfferExpired(offer: Pick<RunnerOffer, "state" | "expiresAt">, now?: Date): boolean;
```

Indica se a Oferta está expirada. O estado `expired` sempre retorna true; apenas o estado `offered` compara `expiresAt` com `now`, e data inválida conta como expirada. Os estados `confirmed` e `released` retornam false.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="isOfferPending"></a>isOfferPending

```ts signature
export declare function isOfferPending(offer: Pick<RunnerOffer, "state" | "expiresAt">, now?: Date): boolean;
```

Indica se a Oferta está no estado `offered` e ainda não expirou para `now`.

**Learn:** [Oferta](../../learn/capacity.md#oferta)

## <a id="DEFAULT_RESOURCE_TTL_MS"></a>DEFAULT_RESOURCE_TTL_MS

```ts signature
export declare const DEFAULT_RESOURCE_TTL_MS: 600_000;
```

TTL padrão em milissegundos de uma Reserva de recurso compartilhado: 10 minutos.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="MAX_RESOURCE_TTL_MS"></a>MAX_RESOURCE_TTL_MS

```ts signature
export declare const MAX_RESOURCE_TTL_MS: 86400000;
```

TTL máximo permitido para uma Reserva de recurso compartilhado: 86.400.000 ms (24 horas).

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="MAX_SHARED_RESOURCE_KEY_LENGTH"></a>MAX_SHARED_RESOURCE_KEY_LENGTH

```ts signature
export declare const MAX_SHARED_RESOURCE_KEY_LENGTH: 200;
```

Comprimento máximo de uma chave de recurso compartilhado: 200 caracteres.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="MIN_RESOURCE_TTL_MS"></a>MIN_RESOURCE_TTL_MS

```ts signature
export declare const MIN_RESOURCE_TTL_MS: 1000;
```

TTL mínimo permitido para uma Reserva de recurso compartilhado: 1.000 ms.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="canRenewReservation"></a>canRenewReservation

```ts signature
export declare function canRenewReservation(reservation: Pick<SharedResourceReservation, "state" | "expiresAt">, options: { now?: Date | string; progressConfirmed: boolean }): boolean;
```

Retorna true apenas quando a Reserva de recurso compartilhado pode ser renovada; delega para `evaluateReservationRenewal`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="evaluateReservationRenewal"></a>evaluateReservationRenewal

```ts signature
export declare function evaluateReservationRenewal(reservation: Pick<SharedResourceReservation, "state" | "expiresAt">, options: { now?: Date | string; progressConfirmed: boolean }): ReservationRenewalDecision;
```

Avalia a renovação de uma Reserva de recurso compartilhado. Retorna `released` para estado liberado, `expired` para reserva não ativa ou vencida, `no-progress` sem progresso confirmado e `renewed` com `renewable: true` quando há progresso confirmado. `now` padrão é a data atual.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="evaluateResourceAcquisition"></a>evaluateResourceAcquisition

```ts signature
export declare function evaluateResourceAcquisition(requiredKeys: readonly string[], reservations: readonly Pick<SharedResourceReservation, "resourceKey" | "runId" | "state" | "expiresAt">[], options?: { runId?: string; now?: Date | string }): ResourceAcquisitionDecision;
```

Verifica se um Run pode adquirir as chaves de recurso compartilhado solicitadas. Normaliza as chaves e compara com Reservas de recurso compartilhado ativas, ignorando reservas do mesmo `runId` quando informado. Retorna `allowed: true` ou `allowed: false` com a lista de conflitos (`resourceKey`, `runId`, `expiresAt`).

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="evaluateRunResourceAuthority"></a>evaluateRunResourceAuthority

```ts signature
export declare function evaluateRunResourceAuthority(declaredKeys: readonly string[], reservations: readonly Pick<SharedResourceReservation, "resourceKey" | "runId" | "state" | "expiresAt">[], options?: { runId?: string; now?: Date | string }): { authorized: boolean; missing: string[] };
```

Verifica se todas as chaves declaradas pelo Run têm Reserva de recurso compartilhado ativa. Quando `runId` é informado, aceita apenas reservas do próprio Run. Retorna `authorized` e a lista ordenada de chaves ausentes em `missing`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="globalResourceKey"></a>globalResourceKey

```ts signature
export declare function globalResourceKey(resource: string): string;
```

Monta e valida a chave de escopo global no formato `global:<resource>`. Normaliza para minúsculas; lança `Error` quando o nome do recurso é inválido ou a chave resultante falha na validação.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="hostResourceKey"></a>hostResourceKey

```ts signature
export declare function hostResourceKey(host: string, resource: string): string;
```

Monta e valida a chave de escopo de host no formato `host:<identidade>/<resource>`. Normaliza host e recurso para minúsculas; lança `Error` quando o host ou o recurso são inválidos.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="intersectSharedResources"></a>intersectSharedResources

```ts signature
export declare function intersectSharedResources(first: readonly string[], second: readonly string[]): string[];
```

Retorna a interseção das duas listas de chaves de recurso compartilhado. Normaliza as chaves para minúsculas e remove duplicatas, preservando a ordem da primeira lista.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="isLostReservationReason"></a>isLostReservationReason

```ts signature
export declare function isLostReservationReason(value: unknown): value is LostReservationReason;
```

Guarda de tipo que reconhece motivos de perda de Reserva de recurso compartilhado e de Reserva de capacidade.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="isReservationActive"></a>isReservationActive

```ts signature
export declare function isReservationActive(reservation: Pick<SharedResourceReservation, "state" | "expiresAt">, now?: Date | string): boolean;
```

Indica se a Reserva de recurso compartilhado está no estado `active` e não expirou em `now`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="isReservationExpired"></a>isReservationExpired

```ts signature
export declare function isReservationExpired(reservation: Pick<SharedResourceReservation, "expiresAt">, now?: Date | string): boolean;
```

Indica se a Reserva de recurso compartilhado expirou em `now`. Data inválida de expiração ou de `now` conta como expirada; a comparação é `expiresAt <= now`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="normalizeSharedResources"></a>normalizeSharedResources

```ts signature
export declare function normalizeSharedResources(raw: unknown): SharedResourcesNormalization;
```

Valida e normaliza uma lista de chaves de recurso compartilhado. Rejeita entradas que não são texto, vazias, com espaços ou caracteres de controle, acima de 200 caracteres, semelhantes a segredo ou com sintaxe de escopo inválida; remove duplicatas e converte para minúsculas. Retorna `keys` válidas e `errors` por entrada; `undefined` retorna listas vazias.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="planResourceReconciliation"></a>planResourceReconciliation

```ts signature
export declare function planResourceReconciliation(input: { reservations: readonly SharedResourceReservation[]; runs: readonly ReconciliationRunSlice[]; now?: Date | string }): ResourceReconciliationPlan;
```

Planeja a reconciliação de Reservas de recurso compartilhado e Runs. Reservas ativas expiradas entram em `expire`; reservas ativas de Runs terminais entram em `releaseTerminal`. Runs `assigned` ou `running` com chaves declaradas sem autorização ativa entram em `blockRuns` com `BlockedRunPlan`, motivo `reservation-expired` quando há reserva expirada e `reservation-missing` caso contrário. Retorna `ResourceReconciliationPlan`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="projectResourceKey"></a>projectResourceKey

```ts signature
export declare function projectResourceKey(projectId: string, resource: string): string;
```

Monta e valida a chave de escopo de projeto no formato `project:<identidade>/<resource>`. Normaliza identificador e recurso para minúsculas; lança `Error` quando são inválidos.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="reservationLostError"></a>reservationLostError

```ts signature
export declare function reservationLostError(keys: readonly string[], reason: LostReservationReason): string;
```

Retorna a mensagem determinística de perda de Reserva de recurso compartilhado para as chaves e o motivo informados. As chaves são normalizadas, ordenadas e deduplicadas; o texto usa `missing` apenas para `reservation-missing` e `expired` nos demais casos.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="resolveResourceTtlMs"></a>resolveResourceTtlMs

```ts signature
export declare function resolveResourceTtlMs(policy: Record<string, unknown>, scope?: SharedResourceScope): number;
```

Resolve o TTL em milissegundos para o escopo informado. Usa o valor válido de `sharedResourceTtlByScopeMs[scope]`, depois `sharedResourceTtlMs` válido e, por fim, o padrão de 10 minutos; o escopo padrão é `global`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="resourceConflictReason"></a>resourceConflictReason

```ts signature
export declare function resourceConflictReason(conflicts: readonly ResourceConflict[]): string;
```

Monta a mensagem determinística de conflito para uma lista de conflitos de recurso compartilhado. Sem conflitos, retorna `shared resource unavailable`.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="sharedResourceScope"></a>sharedResourceScope

```ts signature
export declare function sharedResourceScope(key: string): SharedResourceScope;
```

Extrai o escopo de uma chave de recurso compartilhado: `host` para prefixo `host:`, `project` para `project:` e `global` para os demais casos.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="validateResourceKeysForRun"></a>validateResourceKeysForRun

```ts signature
export declare function validateResourceKeysForRun(keys: readonly string[], options: { projectId?: string; host?: string | null; requireHost?: boolean }): string[];
```

Valida se chaves de escopo de projeto e de host pertencem ao projeto e ao host informados. Retorna a lista de erros; chaves de host sem host disponível só geram erro quando `requireHost` é true.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="validateResourceTtlPolicy"></a>validateResourceTtlPolicy

```ts signature
export declare function validateResourceTtlPolicy(policy: Record<string, unknown>): string[];
```

Valida os campos de TTL de recurso compartilhado na política do projeto. Exige inteiros entre 1.000 e 86.400.000 ms em `sharedResourceTtlMs` e em `sharedResourceTtlByScopeMs` para os escopos `host`, `project` e `global`; retorna a lista de erros.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="SharedResourcesNormalization"></a>SharedResourcesNormalization

```ts signature
export interface SharedResourcesNormalization {
  keys: string[];
  errors: string[];
}
```

Resultado da normalização de chaves de recurso compartilhado: `keys` válidas e deduplicadas e `errors` de validação.

**Learn:** [Reserva de recurso compartilhado](../../learn/capacity.md#reserva-de-recurso-compartilhado)

## <a id="DEFAULT_HEARTBEAT_TTL_MS"></a>DEFAULT_HEARTBEAT_TTL_MS

```ts signature
export declare const DEFAULT_HEARTBEAT_TTL_MS: 15000;
```

TTL padrão em milissegundos para considerar um heartbeat de Runner saudável: 15 segundos.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="evaluateHeartbeatHealth"></a>evaluateHeartbeatHealth

```ts signature
export declare function evaluateHeartbeatHealth(lastSeen: string | number | Date | null | undefined, now?: Date, ttlMs?: number): HeartbeatHealth;
```

Avalia a saúde do heartbeat de um Runner. Retorna `status: healthy` com `ageMs` quando a idade desde `lastSeen` é menor ou igual a `ttlMs`; datas ausentes ou inválidas retornam `stale` com `ageMs: null`. Lança `Error` quando `ttlMs` não é um número positivo. `now` padrão é a data atual e `ttlMs` padrão é 15 segundos.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="parseRunnerHeartbeat"></a>parseRunnerHeartbeat

```ts signature
export declare function parseRunnerHeartbeat(raw: unknown): ValidationResult<RunnerHeartbeat>;
```

Valida e normaliza um heartbeat bruto de Runner. Exige `id`, `workspaceRoot`, `measuredAt` ISO e `activeRuns` inteiro não negativo; aplica padrões para `kind`, `name` e `host`; preserva métricas opcionais válidas, estágio, pressão de memória, dependências, sinais não medidos e sinalizadores `reconciled` e `recoveryVerified`. Retorna `ValidationResult<RunnerHeartbeat>` com erros acumulados.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="parseRunnerRegistration"></a>parseRunnerRegistration

```ts signature
export declare function parseRunnerRegistration(raw: unknown): ValidationResult<RunnerRegistration>;
```

Valida e normaliza o cadastro de um Runner. Exige `id`, `name`, `profile`, `host`, `workspaceRoot` não vazios, `kind` válido, ao menos uma Task em `capabilities.tasks`, limites de medição válidos e margens válidas mescladas com a política padrão. Rejeita chaves desconhecidas em `margins` e retorna `ValidationResult<RunnerRegistration>` com erros acumulados.

**Learn:** [Runner](../../learn/overview.md#runner)

## <a id="DEFAULT_MODEL_CHAINS"></a>DEFAULT_MODEL_CHAINS

```ts signature
export declare const DEFAULT_MODEL_CHAINS: Record<"economy" | "standard" | "premium", ModelCandidate[]>;
```

Cadeias padrão de ModelCandidate por tier `economy`, `standard` e `premium`. Cada tier lista dois candidatos com harness `opencode` e provedor `opencode-go`.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="candidateChain"></a>candidateChain

```ts signature
export declare function candidateChain(tier: "economy" | "standard" | "premium", availableModels: string[], chains?: Record<string, ModelCandidate[]>): ModelCandidate[];
```

Filtra a cadeia de candidatos do tier pelas opções disponíveis. Retorna os ModelCandidate cujo `provider/model` está em `availableModels`, na ordem da cadeia. Usa `DEFAULT_MODEL_CHAINS` quando `chains` não é informado; tier desconhecido retorna lista vazia.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="eligibleModels"></a>eligibleModels

```ts signature
export declare function eligibleModels(tier: "economy" | "standard" | "premium", available: string[], policy: Record<string, unknown>): ModelCandidate[];
```

Seleciona os modelos elegíveis de um tier para a política do projeto. Retorna lista vazia quando a política contém chaves não suportadas ou falha na validação de TTLs, seleção, fila ou Reatribuição, quando `allowedModels` ou `maxAttempts` são inválidos, ou quando não há candidatos permitidos. Caso contrário, filtra a cadeia por `allowedModels` no formato `provider/model#effort` e limita a `maxAttempts` (padrão 2).

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="modelSpec"></a>modelSpec

```ts signature
export declare function modelSpec(m: ModelCandidate): string;
```

Retorna o identificador textual do candidato no formato `provider/model#effort`.

**Learn:** [Harness](../../learn/overview.md#harness)

## <a id="selectCandidate"></a>selectCandidate

```ts signature
export declare function selectCandidate(tier: "economy" | "standard" | "premium", availableModels: string[], chains?: Record<string, ModelCandidate[]>): ModelCandidate | null;
```

Retorna o primeiro ModelCandidate elegível do tier pela cadeia filtrada por `availableModels`, ou null quando não há candidato. Usa `DEFAULT_MODEL_CHAINS` quando `chains` não é informado.

**Learn:** [Fallback](../../learn/decisions.md#fallback)

## <a id="DEFAULT_PROJECT_MAX_CONCURRENT_RUNS"></a>DEFAULT_PROJECT_MAX_CONCURRENT_RUNS

```ts signature
export declare const DEFAULT_PROJECT_MAX_CONCURRENT_RUNS: 4;
```

Limite padrão de Runs concorrentes por projeto: 4.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="pendingCapacityReservations"></a>pendingCapacityReservations

```ts signature
export declare function pendingCapacityReservations(reservations: readonly CapacityReservation[], activeRuns: number, now?: Date | string): CapacityRequest[];
```

Retorna os pedidos de capacidade de Reservas de capacidade ativas ou pendentes ainda não refletidas em `activeRuns`. As reservas ativas mais antigas até o valor de `activeRuns` são consideradas já refletidas no consumo medido; as demais reservas ativas e todas as pendentes não expiradas compõem o resultado. `now` padrão é a data atual.

**Learn:** [Reserva de capacidade](../../learn/capacity.md#reserva-de-capacidade)

## <a id="resolveProjectMaxConcurrentRuns"></a>resolveProjectMaxConcurrentRuns

```ts signature
export declare function resolveProjectMaxConcurrentRuns(policy: Record<string, unknown>): number;
```

Lê o limite de Runs concorrentes do projeto em `maxConcurrentRuns`. Retorna o valor quando é inteiro seguro maior ou igual a 1; caso contrário, retorna 4.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="selectRunnerForRun"></a>selectRunnerForRun

```ts signature
export declare function selectRunnerForRun(input: { run: RunnerSelectionRun; candidates: readonly RunnerSelectionCandidate[]; policy?: Record<string, unknown>; now?: Date; heartbeatTtlMs?: number; history?: readonly ConsumptionSample[] }): RunnerSelectionResult;
```

Seleciona deterministicamente um Runner elegível para um Run. Verifica suporte à Task, política de kind e perfil, heartbeat saudável, necessidade de reconciliação e admissão de capacidade com reservas pendentes e limite de concorrência do projeto; Runs de manutenção não consomem o limite do projeto. Recalibra a estimativa de capacidade com o histórico informado e ordena os elegíveis por preferência de perfil, folga de capacidade, último heartbeat e identificador. Retorna `RunnerSelectionResult` com escolha, avaliações por Runner, motivos, estimativa e `capacityRejected`; política inválida torna todos inelegíveis com o motivo.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="validateSelectionPolicy"></a>validateSelectionPolicy

```ts signature
export declare function validateSelectionPolicy(policy: Record<string, unknown>): string[];
```

Valida os campos de seleção na política do projeto. Verifica `allowedRunnerKinds`, `allowedRunnerProfiles`, `preferredRunnerProfiles`, `allowedSandboxes` e `maxConcurrentRuns`; retorna a lista de erros.

**Learn:** [Seleção de Runner](../../learn/capacity.md#selecao-de-runner)

## <a id="effectiveCapacityForStage"></a>effectiveCapacityForStage

```ts signature
export declare function effectiveCapacityForStage(stage: CapacityStage, policy: CapacityPolicy): EffectiveCapacity;
```

Aplica o perfil de um Estágio de capacidade à política e retorna a capacidade efetiva. `normal` mantém a política; `attention`, `pressure`, `critical`, `recovery` e `emergency` reduzem a concorrência e ampliam reservas e margens conforme o fator do estágio; `emergency` zera a concorrência e marca `blocked: true`. Retorna `EffectiveCapacity` com margens efetivas.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)

## <a id="evaluateCapacityStage"></a>evaluateCapacityStage

```ts signature
export declare function evaluateCapacityStage(input: { snapshot: RunnerSnapshot; policy: CapacityPolicy; previousStage?: CapacityStage; recoveryVerified?: boolean }): CapacityStageAssessment;
```

Classifica um snapshot de Runner em um Estágio de capacidade segundo métricas, política, dependências e sinais disponíveis. Sinais obrigatórios ausentes elevam a `critical`; dependência degradada ou indisponível eleva a `emergency`; load por CPU, uso de CPU, pressão e memória disponível, e disco definem os demais estágios. Aplica as transições: `emergency` permanece `emergency`; sair de `emergency` vai para `recovery`; `recovery` exige `recoveryVerified` e métricas em `normal` para voltar a `normal`. Retorna `CapacityStageAssessment` com estágio base, anterior, transição, motivos, valores efetivos e verificação.

**Learn:** [Estágio de capacidade](../../learn/capacity.md#estagio-de-capacidade)
