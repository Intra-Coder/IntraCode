# Task Ratchet e propostas Retro

Exportações públicas dos módulos `ratchet` e `retro-proposals` de `@software-factory/core`. Cada entrada descreve um export público e aponta para o conceito correspondente em Learn.

## <a id="DEFAULT_RATCHET_INTERVAL_SECONDS"></a>DEFAULT_RATCHET_INTERVAL_SECONDS

```ts signature
export declare const DEFAULT_RATCHET_INTERVAL_SECONDS: 3600;
```

Intervalo padrão do Ratchet em segundos: 3600, equivalente a uma hora.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="DEFAULT_RATCHET_MAX_CHANGED_LINES"></a>DEFAULT_RATCHET_MAX_CHANGED_LINES

```ts signature
export declare const DEFAULT_RATCHET_MAX_CHANGED_LINES: 200;
```

Limite padrão de linhas alteradas por PR pequeno do Ratchet: 200.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="DEFAULT_RATCHET_MAX_FILES"></a>DEFAULT_RATCHET_MAX_FILES

```ts signature
export declare const DEFAULT_RATCHET_MAX_FILES: 5;
```

Limite padrão de arquivos alterados por PR pequeno do Ratchet: 5.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="MAX_RATCHET_DEBT_ITEMS"></a>MAX_RATCHET_DEBT_ITEMS

```ts signature
export declare const MAX_RATCHET_DEBT_ITEMS: 200;
```

Quantidade máxima de Itens de dívida delimitados por projeto: 200.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="MAX_RATCHET_INTERVAL_SECONDS"></a>MAX_RATCHET_INTERVAL_SECONDS

```ts signature
export declare const MAX_RATCHET_INTERVAL_SECONDS: number;
```

Intervalo máximo do Ratchet em segundos: 7 dias, ou 604800 segundos.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="MAX_RATCHET_MAX_CHANGED_LINES"></a>MAX_RATCHET_MAX_CHANGED_LINES

```ts signature
export declare const MAX_RATCHET_MAX_CHANGED_LINES: 5000;
```

Limite máximo de linhas alteradas aceito para um PR pequeno do Ratchet: 5000.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="MAX_RATCHET_MAX_FILES"></a>MAX_RATCHET_MAX_FILES

```ts signature
export declare const MAX_RATCHET_MAX_FILES: 50;
```

Limite máximo de arquivos alterados aceito para um PR pequeno do Ratchet: 50.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RATCHET_DEBT_ITEM_KEY_PATTERN"></a>RATCHET_DEBT_ITEM_KEY_PATTERN

```ts signature
export declare const RATCHET_DEBT_ITEM_KEY_PATTERN: RegExp;
```

Expressão regular da chave de Item de dívida delimitado: `^[a-z0-9][a-z0-9._-]{0,63}$`.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RATCHET_DEBT_ITEM_STATUSES"></a>RATCHET_DEBT_ITEM_STATUSES

```ts signature
export declare const RATCHET_DEBT_ITEM_STATUSES: readonly ["open", "selected", "completed", "deferred"];
```

Estados possíveis de um Item de dívida delimitado: `open`, `selected`, `completed` e `deferred`.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RATCHET_SCHEDULE_REASONS"></a>RATCHET_SCHEDULE_REASONS

```ts signature
export declare const RATCHET_SCHEDULE_REASONS: readonly ["ratchet-due", "ratchet-not-due", "ratchet-disabled", "ratchet-unconfigured"];
```

Motivos do agendamento do Ratchet: `ratchet-due`, `ratchet-not-due`, `ratchet-disabled` e `ratchet-unconfigured`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RATCHET_SELECTION_ARTIFACT_KIND"></a>RATCHET_SELECTION_ARTIFACT_KIND

```ts signature
export declare const RATCHET_SELECTION_ARTIFACT_KIND: "ratchet-selection";
```

Kind do artefato de seleção do Ratchet: `ratchet-selection`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RATCHET_SELECTION_VERSION"></a>RATCHET_SELECTION_VERSION

```ts signature
export declare const RATCHET_SELECTION_VERSION: 1;
```

Versão do documento de seleção do Ratchet: `1`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RATCHET_SMALL_PR_REASONS"></a>RATCHET_SMALL_PR_REASONS

```ts signature
export declare const RATCHET_SMALL_PR_REASONS: readonly ["empty-diff", "too-many-files", "too-many-lines", "outside-scope", "missing-scope"];
```

Motivos possíveis de reprovação de um PR pequeno do Ratchet: `empty-diff`, `too-many-files`, `too-many-lines`, `outside-scope` e `missing-scope`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="buildRatchetPrompt"></a>buildRatchetPrompt

```ts signature
export declare function buildRatchetPrompt(item: Pick<RatchetDebtItemDraft, "evidence" | "key" | "title" | "description" | "area" | "paths">, scope: RatchetScope): string;
```

Monta o prompt em português da Task Ratchet para um Item de dívida delimitado e um escopo, com chave, título, descrição, área, caminhos permitidos, limites de arquivos e linhas, evidência e a instrução de manter a mudança pequena e registrar verificações determinísticas.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="computeRatchetDiffStats"></a>computeRatchetDiffStats

```ts signature
export declare function computeRatchetDiffStats(diff: string): RatchetDiffStats;
```

Analisa um diff unificado e retorna os arquivos únicos em ordem, a contagem de arquivos, adições, remoções e total de linhas alteradas. Normaliza prefixos `a/` e `b/`, nomes entre aspas e `/dev/null`; diff vazio ou inválido resulta em estatísticas zeradas, sem lançar erros.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="createRatchetSelectionDocument"></a>createRatchetSelectionDocument

```ts signature
export declare function createRatchetSelectionDocument(input: { id: string; projectId: string; runId: string; item: RatchetDebtItemDraft; scope: RatchetScope; evidence: readonly string[]; trigger: { source: "policy" | "clock"; at: string; }; }): { document: RatchetSelectionDocument; content: string; checksum: string; };
```

Cria o documento versionado de seleção da Task Ratchet com item, escopo, evidência, gatilho (`clock` ou `policy` e instante) e limites, serializa-o em JSON indentado e calcula o checksum SHA-256 do conteúdo. Retorna `document`, `content` e `checksum`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="evaluateRatchetSchedule"></a>evaluateRatchetSchedule

```ts signature
export declare function evaluateRatchetSchedule(input: { config: Pick<RatchetConfigView, "enabled" | "intervalSeconds" | "lastTriggeredAt"> | null; now?: string | Date | undefined; source: "policy" | "clock"; }): RatchetScheduleEvaluation;
```

Avalia se o Ratchet pode disparar. Bloqueia com `ratchet-unconfigured` quando a configuração está ausente e com `ratchet-disabled` quando desabilitado; fonte `policy` considera o disparo devido, enquanto fonte `clock` compara `now` (instante atual por padrão) com `lastTriggeredAt` mais o intervalo, retornando `ratchet-due` ou `ratchet-not-due` e `nextDueAt` quando ainda não venceu. Sem último disparo válido, o Ratchet está devido.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="evaluateRatchetSmallPr"></a>evaluateRatchetSmallPr

```ts signature
export declare function evaluateRatchetSmallPr(input: { diff: string; maxFiles: number; maxChangedLines: number; allowedPaths?: readonly string[] | undefined; }): RatchetSmallPrEvaluation;
```

Verifica se um diff respeita o contrato de PR pequeno: exige diff não vazio, no máximo `maxFiles` arquivos e `maxChangedLines` linhas alteradas, e todos os arquivos dentro de `allowedPaths` quando não vazio, casando caminho exato, diretório ou prefixo com ponto. Retorna `ok`, motivos ordenados de `RATCHET_SMALL_PR_REASONS`, estatísticas e limites normalizados.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="formatRatchetConfigLine"></a>formatRatchetConfigLine

```ts signature
export declare function formatRatchetConfigLine(config: Pick<RatchetConfigView, "enabled" | "intervalSeconds" | "lastTriggeredAt" | "projectId" | "maxFiles" | "maxChangedLines" | "nextDueAt">): string;
```

Formata uma linha de configuração do Ratchet com projeto, estado habilitado ou desabilitado, intervalo legível, limites de PR pequeno, último disparo e próxima data de disparo.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="formatRatchetDebtItemLine"></a>formatRatchetDebtItemLine

```ts signature
export declare function formatRatchetDebtItemLine(item: Pick<RatchetDebtItemView, "status" | "evidence" | "key" | "title" | "area" | "paths" | "priority"> & Partial<RatchetDebtItemView>): string;
```

Formata uma linha de Item de dívida delimitado com chave, título, status, prioridade, área, caminhos e evidência.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="formatRatchetSelectionLine"></a>formatRatchetSelectionLine

```ts signature
export declare function formatRatchetSelectionLine(selection: RatchetSelectionLineInput): string;
```

Formata uma linha de seleção do Ratchet com id abreviado, projeto, status, item, título, origem e instante do disparo, escopo, motivo, Run e dados da publicação ou PR quando presentes.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="ratchetSelectionChecksum"></a>ratchetSelectionChecksum

```ts signature
export declare function ratchetSelectionChecksum(content: string): string;
```

Calcula o checksum SHA-256 em hexadecimal do conteúdo textual do documento de seleção, codificado em UTF-8.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="selectRatchetDebtItem"></a>selectRatchetDebtItem

```ts signature
export declare function selectRatchetDebtItem<T extends Pick<RatchetDebtItemView, "key" | "priority" | "status" | "createdAt">>(items: readonly T[]): T | null;
```

Seleciona o próximo Item de dívida delimitado entre os itens com status `open`: maior prioridade, depois menor `createdAt` e menor `key`. Retorna `null` para lista vazia ou inválida sem item aberto, preservando o tipo do item.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="validateRatchetConfigInput"></a>validateRatchetConfigInput

```ts signature
export declare function validateRatchetConfigInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): RatchetConfigInputValidation;
```

Valida a entrada de configuração do Ratchet: `projectId` no padrão de escopo de orçamento, ao menos um entre `enabled`, `intervalSeconds`, `maxFiles` e `maxChangedLines`, intervalo entre 1 e 604800 segundos, no máximo 50 arquivos e 5000 linhas. Recusa segredos conhecidos e retorna `ValidationResult` com `RatchetConfigDraft` ou `errors`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="validateRatchetDebtItemInput"></a>validateRatchetDebtItemInput

```ts signature
export declare function validateRatchetDebtItemInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): RatchetDebtItemInputValidation;
```

Valida a entrada de Item de dívida delimitado: `projectId` válido, `key` no padrão em minúsculas, título até 200 caracteres, descrição até 2000, área até 120, caminhos relativos seguros opcionais até 20 entradas, evidência obrigatória de 1 a 20 entradas, prioridade inteira de 0 a 1000 (padrão 50) e limites de arquivos e linhas opcionais. Recusa segredos conhecidos e retorna `ValidationResult` com `RatchetDebtItemDraft` ou `errors`.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetConfigDraft"></a>RatchetConfigDraft

```ts signature
export interface RatchetConfigDraft {
  projectId: string;
  enabled?: boolean;
  intervalSeconds?: number;
  maxFiles?: number;
  maxChangedLines?: number;
}
```

Rascunho validado de configuração do Ratchet: `projectId` e os campos opcionais `enabled`, `intervalSeconds`, `maxFiles` e `maxChangedLines`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetConfigView"></a>RatchetConfigView

```ts signature
export interface RatchetConfigView {
  projectId: string;
  enabled: boolean;
  intervalSeconds: number;
  maxFiles: number;
  maxChangedLines: number;
  lastTriggeredAt: string | null;
  lastDecision: Record<string, unknown> | null;
  nextDueAt: string | null;
  createdAt?: string;
  updatedAt?: string;
}
```

Visão persistida da configuração do Ratchet: projeto, habilitado, intervalo, limites de arquivos e linhas, último disparo, última decisão, próxima data e datas de criação e atualização opcionais.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetDebtItemDraft"></a>RatchetDebtItemDraft

```ts signature
export interface RatchetDebtItemDraft {
  projectId: string;
  key: string;
  title: string;
  description: string;
  area: string;
  paths: string[];
  evidence: string[];
  priority: number;
  maxFiles?: number;
  maxChangedLines?: number;
}
```

Rascunho validado de Item de dívida delimitado: projeto, chave, título, descrição, área, caminhos, evidência, prioridade e limites opcionais de arquivos e linhas.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetDebtItemView"></a>RatchetDebtItemView

```ts signature
export interface RatchetDebtItemView extends RatchetDebtItemDraft {
  id: string;
  status: RatchetDebtItemStatus;
  maxFiles: number;
  maxChangedLines: number;
  selectedAt: string | null;
  selectedRunId: string | null;
  createdAt: string;
  updatedAt: string;
}
```

Item de dívida delimitado persistido: campos do rascunho mais id, status, limites efetivos de arquivos e linhas, instante e Run de seleção e datas de criação e atualização.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetDiffStats"></a>RatchetDiffStats

```ts signature
export interface RatchetDiffStats {
  files: string[];
  fileCount: number;
  additions: number;
  deletions: number;
  changedLines: number;
}
```

Estatísticas de um diff para o contrato de PR pequeno: arquivos, contagem de arquivos, adições, remoções e total de linhas alteradas.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetScheduleEvaluation"></a>RatchetScheduleEvaluation

```ts signature
export interface RatchetScheduleEvaluation {
  allowed: boolean;
  due: boolean;
  reason: RatchetScheduleReason;
  nextDueAt: string | null;
}
```

Resultado da avaliação de agendamento do Ratchet: permissão, indicador de devido, motivo e próxima data de vencimento.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetScope"></a>RatchetScope

```ts signature
export interface RatchetScope {
  area: string;
  paths: string[];
  maxFiles: number;
  maxChangedLines: number;
}
```

Escopo permitido para a Task Ratchet: área, caminhos, máximo de arquivos e máximo de linhas alteradas.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetSelectionDocument"></a>RatchetSelectionDocument

```ts signature
export interface RatchetSelectionDocument {
  version: typeof RATCHET_SELECTION_VERSION;
  id: string;
  projectId: string;
  runId: string;
  item: {
    key: string;
    title: string;
    description: string;
    area: string;
    paths: string[];
    evidence: string[];
    priority: number;
  };
  scope: RatchetScope;
  evidence: string[];
  trigger: {
    source: "clock" | "policy";
    at: string;
  };
  limits: {
    maxFiles: number;
    maxChangedLines: number;
  };
}
```

Documento versionado de seleção da Task Ratchet: versão, id, projeto, Run, item selecionado, escopo, evidência, gatilho e limites.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetSelectionLineInput"></a>RatchetSelectionLineInput

```ts signature
export interface RatchetSelectionLineInput {
  id: string;
  projectId: string;
  status: string;
  reason: string | null;
  triggerSource: string;
  triggerAt: string;
  debtItemKey: string | null;
  title: string | null;
  scope: RatchetScope | null;
  evidence: string[];
  runId: string | null;
  publication?: {
    status?: string;
    prNumber?: number | null;
    prUrl?: string | null;
  } | null;
}
```

Entrada para formatar a linha de seleção do Ratchet: id, projeto, status, motivo, origem e instante do disparo, item de dívida, título, escopo, evidência, Run e publicação opcional com status, número e URL do PR.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetSmallPrEvaluation"></a>RatchetSmallPrEvaluation

```ts signature
export interface RatchetSmallPrEvaluation {
  ok: boolean;
  reasons: RatchetSmallPrReason[];
  stats: RatchetDiffStats;
  limits: {
    maxFiles: number;
    maxChangedLines: number;
    allowedPaths: string[];
  };
}
```

Resultado da verificação de PR pequeno: indicador `ok`, motivos de reprovação, estatísticas do diff e limites efetivos de arquivos, linhas e caminhos permitidos.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetConfigInputValidation"></a>RatchetConfigInputValidation

```ts signature
export type RatchetConfigInputValidation = ValidationResult<RatchetConfigDraft>;
```

Resultado da validação de configuração do Ratchet: `ValidationResult<RatchetConfigDraft>`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetDebtItemInputValidation"></a>RatchetDebtItemInputValidation

```ts signature
export type RatchetDebtItemInputValidation = ValidationResult<RatchetDebtItemDraft>;
```

Resultado da validação de Item de dívida delimitado: `ValidationResult<RatchetDebtItemDraft>`.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetDebtItemStatus"></a>RatchetDebtItemStatus

```ts signature
export type RatchetDebtItemStatus = (typeof RATCHET_DEBT_ITEM_STATUSES)[number];
```

Status de Item de dívida delimitado derivado de `RATCHET_DEBT_ITEM_STATUSES`.

**Learn:** [Item de dívida delimitado](../../learn/queues-and-maintenance.md#item-de-divida-delimitado)

## <a id="RatchetScheduleReason"></a>RatchetScheduleReason

```ts signature
export type RatchetScheduleReason = (typeof RATCHET_SCHEDULE_REASONS)[number];
```

Motivo de agendamento do Ratchet derivado de `RATCHET_SCHEDULE_REASONS`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RatchetSmallPrReason"></a>RatchetSmallPrReason

```ts signature
export type RatchetSmallPrReason = (typeof RATCHET_SMALL_PR_REASONS)[number];
```

Motivo de reprovação de PR pequeno derivado de `RATCHET_SMALL_PR_REASONS`.

**Learn:** [Task Ratchet](../../learn/queues-and-maintenance.md#task-ratchet)

## <a id="RETRO_DEFAULT_SAMPLE_SIZE"></a>RETRO_DEFAULT_SAMPLE_SIZE

```ts signature
export declare const RETRO_DEFAULT_SAMPLE_SIZE: 5;
```

Tamanho padrão da amostra de entregas integradas para o gatilho `sample`: 5.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RETRO_MAX_SAMPLE_SIZE"></a>RETRO_MAX_SAMPLE_SIZE

```ts signature
export declare const RETRO_MAX_SAMPLE_SIZE: 50;
```

Tamanho máximo da amostra de entregas integradas para o gatilho `sample`: 50.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RETRO_PROPOSAL_CONTRACT_VERSION"></a>RETRO_PROPOSAL_CONTRACT_VERSION

```ts signature
export declare const RETRO_PROPOSAL_CONTRACT_VERSION: 1;
```

Versão do contrato de Proposta Retro: `1`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RETRO_PROPOSAL_DECISION_ACTIONS"></a>RETRO_PROPOSAL_DECISION_ACTIONS

```ts signature
export declare const RETRO_PROPOSAL_DECISION_ACTIONS: readonly ["accept", "reject", "archive"];
```

Ações humanas possíveis sobre uma Proposta Retro: `accept`, `reject` e `archive`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RETRO_PROPOSAL_DECISION_STATUS"></a>RETRO_PROPOSAL_DECISION_STATUS

```ts signature
export declare const RETRO_PROPOSAL_DECISION_STATUS: Record<"accept" | "reject" | "archive", "pending" | "accepted" | "rejected" | "archived">;
```

Mapa da ação de decisão para o status resultante da Proposta Retro: `accept` para `accepted`, `reject` para `rejected` e `archive` para `archived`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RETRO_PROPOSAL_STATUSES"></a>RETRO_PROPOSAL_STATUSES

```ts signature
export declare const RETRO_PROPOSAL_STATUSES: readonly ["pending", "accepted", "rejected", "archived"];
```

Estados possíveis de uma Proposta Retro: `pending`, `accepted`, `rejected` e `archived`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RETRO_TRIGGER_KINDS"></a>RETRO_TRIGGER_KINDS

```ts signature
export declare const RETRO_TRIGGER_KINDS: readonly ["sample", "period"];
```

Tipos de gatilho da Task Retro: `sample` e `period`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="buildRetroProposal"></a>buildRetroProposal

```ts signature
export declare function buildRetroProposal(input: BuildRetroProposalInput): RetroProposalBuildResult;
```

Constrói deterministicamente uma Proposta Retro a partir de entregas integradas e de um gatilho `sample` ou `period`. Valida projeto, gatilho, instante e `requestedBy`; seleciona entregas (falha com `no-samples` se nenhuma), agrega uso e custo por Entrega aceita, normaliza referências de métricas e acrescenta a definição canônica `cost-per-accepted-delivery` em escopo `sample` quando ausente, monta evidências sanitizadas de entregas, provas e artefatos, hipótese, métrica esperada com baseline e meta de 10% de redução (90% do baseline quando houver), custo estimado pela mediana, escopo sugerido e artefatos com checksums SHA-256. Retorna `{ ok: true, proposal }` com `requiresHumanDecision: true` e `authorizesEffect: false`, ou `{ ok: false, reason, errors }`. Não cria Trigger nem Run e não decide nada.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="evaluateRetroProposalDecision"></a>evaluateRetroProposalDecision

```ts signature
export declare function evaluateRetroProposalDecision(input: EvaluateRetroProposalDecisionInput): RetroProposalDecisionEvaluation;
```

Resolve de forma pura a decisão humana sobre uma Proposta Retro pendente. Exige proposta `pending` com `requiresHumanDecision: true` e `authorizesEffect: false`; valida `proposalId`, ação `accept`, `reject` ou `archive`, motivo sanitizado, ator com id e superfície e `decidedAt` válido. Somente `accept` gera `work` com Task não-manutenção sugerida ou `implement`, `ticketRef` `retro-proposal:<id>`, prompt derivado da proposta e rótulo `retro-proposal-accepted`; rejeição e arquivamento apenas registram motivo e novo status. A recomendação de modelo é ignorada e nunca autoriza efeito. Retorna a decisão com `status`, ator, operação, Trigger e Run sanitizados, ou `{ ok: false, reason, errors }`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="formatRetroProposalDetail"></a>formatRetroProposalDetail

```ts signature
export declare function formatRetroProposalDetail(proposal: RetroProposalView): string[];
```

Formata os detalhes de uma Proposta Retro em linhas: status, projeto, gatilho, decisão humana quando houver, problema, hipótese, métrica esperada, custo estimado, escopo sugerido, origem, evidências, artefatos e métricas. Campos ausentes exibem `—`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="formatRetroProposalLine"></a>formatRetroProposalLine

```ts signature
export declare function formatRetroProposalLine(proposal: RetroProposalView): string;
```

Formata uma linha resumida de Proposta Retro com id abreviado, projeto, status, custo estimado, métrica esperada e indicação de decisão humana pendente ou não exigida.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="formatRetroProposalLines"></a>formatRetroProposalLines

```ts signature
export declare function formatRetroProposalLines(proposals: readonly RetroProposalView[]): string[];
```

Formata uma lista de Propostas Retro, uma linha por proposta. Retorna array vazio para lista vazia ou inválida.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="retroProposalChecksum"></a>retroProposalChecksum

```ts signature
export declare function retroProposalChecksum(proposal: unknown): string;
```

Calcula o checksum SHA-256 em hexadecimal de uma proposta usando JSON canônico, com chaves ordenadas por code point e campos `undefined` omitidos; strings são usadas como estão.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="selectRetroDeliveries"></a>selectRetroDeliveries

```ts signature
export declare function selectRetroDeliveries(input: { deliveries: readonly RetroIntegratedDeliveryRecord[]; trigger: RetroTriggerConfig; }): RetroSelectionResult;
```

Valida o gatilho e seleciona entregas integradas. Considera apenas entregas com `runId` não vazio e `integratedAt` válido, ordenadas por `integratedAt` e `runId`; o gatilho `period` filtra entre `since` e `until` inclusivos e o gatilho `sample` pega as últimas `sampleSize` entregas. Retorna `{ ok: true, trigger, eligibleCount, selected }` ou `{ ok: false, reason: "invalid-trigger", errors }`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="validateRetroProposal"></a>validateRetroProposal

```ts signature
export declare function validateRetroProposal(value: unknown, knownSecrets?: readonly (string | null | undefined)[]): RetroProposalValidation;
```

Valida uma Proposta Retro: versão 1 do contrato, projeto, gatilho, problema e hipótese não vazios, evidências, métrica esperada, custo estimado não negativo, escopo sugerido, métricas, artefatos e checksum de entrada; exige `requiresHumanDecision: true` e `authorizesEffect: false`; recusa chaves proibidas de prompt, erro, raciocínio privado, conversa, saída bruta e segredos em qualquer nível e recusa segredos conhecidos. Retorna `{ ok: true }` ou `{ ok: false, errors }`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="validateRetroProposalDecisionInput"></a>validateRetroProposalDecisionInput

```ts signature
export declare function validateRetroProposalDecisionInput(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): RetroProposalDecisionInputValidation;
```

Valida a entrada de decisão de Proposta Retro: `proposalId` não vazio e sem segredos, `decision` em `accept`, `reject` ou `archive` e `reason` obrigatório e redigido com segredos conhecidos. Retorna `ValidationResult` com `RetroProposalDecisionInput` ou `errors`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="validateRetroTriggerConfig"></a>validateRetroTriggerConfig

```ts signature
export declare function validateRetroTriggerConfig(input: unknown, knownSecrets?: readonly (string | null | undefined)[]): RetroTriggerValidation;
```

Valida o gatilho da Task Retro. Para `sample`, aceita apenas `kind` e `sampleSize` inteiro entre 1 e 50 com padrão 5; para `period`, aceita apenas `kind`, `since` e `until` como timestamps ISO válidos com `since` menor ou igual a `until`, normalizados para ISO. Recusa segredos conhecidos e retorna `ValidationResult` com `RetroTriggerConfig` ou `errors`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="BuildRetroProposalInput"></a>BuildRetroProposalInput

```ts signature
export interface BuildRetroProposalInput {
  projectId: string;
  trigger: RetroTriggerConfig;
  deliveries: readonly RetroIntegratedDeliveryRecord[];
  metrics?: readonly RetroMetricReference[];
  /** Trouble that repeats in the period, from `findRecurrences`. */
  recurrences?: readonly Recurrence[];
  maintenance?: MaintenanceAdmissionDecision | null;
  requestedBy?: string | null;
  generatedAt?: Date | string;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada de `buildRetroProposal`: projeto, gatilho, entregas integradas, referências de métricas, decisão de admissão de manutenção, solicitante, instante de geração e segredos conhecidos, com os campos opcionais correspondentes.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="EvaluateRetroProposalDecisionInput"></a>EvaluateRetroProposalDecisionInput

```ts signature
export interface EvaluateRetroProposalDecisionInput {
  proposal: unknown;
  decision: unknown;
  reason: unknown;
  actor?: unknown;
  operationId?: unknown;
  decidedAt?: Date | string;
  triggerId?: unknown;
  runId?: unknown;
  recommendation?: unknown;
  knownSecrets?: readonly (string | null | undefined)[];
}
```

Entrada de `evaluateRetroProposalDecision`: proposta, decisão, motivo, ator, operação, instante da decisão, Trigger e Run do aceite, recomendação e segredos conhecidos, validados em tempo de execução.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroArtifactFacts"></a>RetroArtifactFacts

```ts signature
export interface RetroArtifactFacts {
  kind: string;
  checksum: string | null;
}
```

Fatos de artefato de uma entrega integrada usados como evidência da proposta: tipo e checksum ou `null`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroExpectedMetric"></a>RetroExpectedMetric

```ts signature
export interface RetroExpectedMetric {
  definitionId: string;
  definitionVersion: number;
  definitionHash: string;
  metric: string;
  baseline: number | null;
  target: number | null;
  unit: "usd" | "ratio" | "count";
  description: string;
}
```

Métrica esperada da Proposta Retro: identificador, versão e hash da definição, nome da métrica, baseline, meta, unidade (`usd`, `ratio` ou `count`) e descrição.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroIntegratedDeliveryRecord"></a>RetroIntegratedDeliveryRecord

```ts signature
export interface RetroIntegratedDeliveryRecord {
  runId: string;
  projectId: string;
  task: string | null;
  ticketRef: string | null;
  status: string | null;
  createdAt?: string | null;
  integratedAt: string;
  acceptedAt?: string | null;
  acceptanceState?: string | null;
  publication?: RetroPublicationFacts | null;
  usage?: RetroUsageFacts | null;
  proofs?: RetroProofFacts[] | null;
  artifacts?: RetroArtifactFacts[] | null;
}
```

Registro de entrega integrada usado como insumo da Task Retro: Run, projeto, Task, ticket, status, datas de criação, integração e aceite, estado de aceite, publicação, uso, provas e artefatos.

**Learn:** [Entrega integrada](../../learn/delivery.md#entrega-integrada)

## <a id="RetroMaintenanceOriginFacts"></a>RetroMaintenanceOriginFacts

```ts signature
export interface RetroMaintenanceOriginFacts {
  allowed: boolean;
  reason: string;
  budget: {
    configured: boolean;
    limitUsd: number | null;
    reservedUsd: number;
    remainingUsd: number | null;
  } | null;
  capacity: {
    configured: boolean;
    maxConcurrentRuns: number | null;
    activeRuns: number;
    remainingRuns: number | null;
  } | null;
}
```

Fatos da admissão de manutenção registrados na origem da Proposta Retro: permissão, motivo, orçamento e capacidade, quando houver.

**Learn:** [Orçamento e capacidade de manutenção](../../learn/queues-and-maintenance.md#orcamento-e-capacidade-de-manutencao)

## <a id="RetroMetricReference"></a>RetroMetricReference

```ts signature
export interface RetroMetricReference {
  definitionId: string;
  version: number;
  hash: string;
  scope: "global" | "project" | "sample";
  values: Record<string, number | null>;
}
```

Referência versionada de métrica usada na proposta: identificador, versão e hash da definição, escopo (`global`, `project` ou `sample`) e valores numéricos ou nulos por chave.

**Learn:** [Custo por Entrega aceita](../../learn/cost-and-metrics.md#custo-por-entrega-aceita)

## <a id="RetroPeriodTrigger"></a>RetroPeriodTrigger

```ts signature
export interface RetroPeriodTrigger {
  kind: "period";
  since: string;
  until: string;
}
```

Gatilho da Task Retro por período: `kind` igual a `period`, instante inicial `since` e final `until` em ISO.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProofFacts"></a>RetroProofFacts

```ts signature
export interface RetroProofFacts {
  kind: string;
  validity: string;
  runId?: string | null;
  evaluatedCommit?: string | null;
  evidence?: Array<{ kind: string; checksum: string }> | null;
}
```

Fatos de prova de uma entrega integrada: tipo, validade, Run, commit avaliado e evidências com tipo e checksum, opcionais.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalAcceptedWork"></a>RetroProposalAcceptedWork

```ts signature
export interface RetroProposalAcceptedWork {
  proposalId: string;
  projectId: string;
  task: TaskKind;
  ticketRef: string;
  prompt: string;
  labelOrCommand: "retro-proposal-accepted";
  decisionId: string;
}
```

Especificação de trabalho materializada pelo aceite de uma Proposta Retro: proposta, projeto, Task, ticket, prompt, rótulo `retro-proposal-accepted` e identificador de decisão.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalArtifact"></a>RetroProposalArtifact

```ts signature
export interface RetroProposalArtifact {
  kind: "proposal" | "evidence" | "metrics";
  checksum: string;
  itemCount?: number;
}
```

Artefato checksumado da Proposta Retro: tipo (`proposal`, `evidence` ou `metrics`), checksum e contagem opcional de itens.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalDecisionActor"></a>RetroProposalDecisionActor

```ts signature
export interface RetroProposalDecisionActor {
  id: string;
  surface: string;
}
```

Ator da decisão de Proposta Retro: identificador e superfície sanitizados.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalDecisionInput"></a>RetroProposalDecisionInput

```ts signature
export interface RetroProposalDecisionInput {
  proposalId: string;
  decision: RetroProposalDecisionAction;
  reason: string;
}
```

Entrada validada de decisão de Proposta Retro: identificador da proposta, ação de decisão e motivo sanitizado.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalDecisionRecord"></a>RetroProposalDecisionRecord

```ts signature
export interface RetroProposalDecisionRecord {
  proposalId: string;
  choice: RetroProposalDecisionAction;
  status: RetroProposalStatus;
  reason: string;
  actor: RetroProposalDecisionActor;
  operationId: string | null;
  decidedAt: string;
  materializedWork: boolean;
  triggerId: string | null;
  runId: string | null;
}
```

Registro da decisão humana sobre a Proposta Retro: proposta, escolha, status, motivo, ator, operação, instante da decisão, indicador de trabalho materializado, Trigger e Run.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalDraft"></a>RetroProposalDraft

```ts signature
export interface RetroProposalDraft {
  contractVersion: number;
  projectId: string;
  trigger: RetroTriggerConfig;
  origin: RetroProposalOrigin;
  problem: string;
  evidence: RetroProposalEvidence[];
  hypothesis: string;
  expectedMetric: RetroExpectedMetric;
  estimatedCostUsd: number;
  suggestedScope: RetroSuggestedScope;
  metrics: RetroMetricReference[];
  artifacts: RetroProposalArtifact[];
  inputChecksum: string;
  requiresHumanDecision: true;
  authorizesEffect: false;
}
```

Proposta Retro versionada e sanitizada: versão do contrato, projeto, gatilho, origem, problema, evidências, hipótese, métrica esperada, custo estimado, escopo sugerido, métricas, artefatos, checksum de entrada e os invariantes `requiresHumanDecision: true` e `authorizesEffect: false`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalEvidence"></a>RetroProposalEvidence

```ts signature
export interface RetroProposalEvidence {
  kind: RetroEvidenceKind;
  runId?: string | null;
  ticketRef?: string | null;
  task?: string | null;
  status?: string | null;
  integratedAt?: string | null;
  acceptedAt?: string | null;
  acceptanceState?: string | null;
  repository?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  commitSha?: string | null;
  attempts?: number | null;
  succeededAttempts?: number | null;
  failedAttempts?: number | null;
  costUsd?: number | null;
  durationMs?: number | null;
  tokens?: number | null;
  failureCauses?: string[];
  proofKind?: string | null;
  validity?: string | null;
  evaluatedCommit?: string | null;
  checksum?: string | null;
  artifactKind?: string | null;
  /** Only in a recurrence: what repeated, in which Runs, out of how many. */
  cause?: string | null;
  troubleKind?: TroubleKind;
  runIds?: string[];
  occurrences?: number;
  runsInPeriod?: number;
}
```

Evidência sanitizada de uma Proposta Retro, com campos opcionais de entrega integrada, publicação, uso, prova e artefato, como Run, ticket, Task, status, datas, PR, commit, tentativas, custo, duração, tokens, causas de falha e checksums.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalOrigin"></a>RetroProposalOrigin

```ts signature
export interface RetroProposalOrigin {
  source: "task-retro";
  contractVersion: number;
  projectId: string;
  trigger: RetroTriggerConfig;
  requestedBy: string | null;
  generatedAt: string;
  selectedRunIds: string[];
  selectedPrs: Array<{
    runId: string;
    repository: string | null;
    prNumber: number | null;
    prUrl: string | null;
    commitSha: string | null;
  }>;
  maintenance: RetroMaintenanceOriginFacts | null;
  metricRefs: Array<{
    definitionId: string;
    version: number;
    hash: string;
    scope: "global" | "project" | "sample";
  }>;
}
```

Origem auditada da Proposta Retro: fonte `task-retro`, versão do contrato, projeto, gatilho, solicitante, instante de geração, Runs e PRs selecionados, fatos de manutenção e referências de métricas.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalView"></a>RetroProposalView

```ts signature
export interface RetroProposalView {
  id?: string;
  projectId?: string;
  status?: string;
  createdAt?: string;
  updatedAt?: string;
  trigger?: unknown;
  origin?: Partial<RetroProposalOrigin>;
  problem?: string;
  hypothesis?: string;
  evidence?: unknown[];
  expectedMetric?: Partial<RetroExpectedMetric>;
  estimatedCostUsd?: number;
  suggestedScope?: Partial<RetroSuggestedScope>;
  metrics?: unknown[];
  artifacts?: unknown[];
  inputChecksum?: string;
  requiresHumanDecision?: boolean;
  authorizesEffect?: boolean;
  decision?: Partial<RetroProposalDecisionRecord> | null;
  [key: string]: unknown;
}
```

Visão sanitizada de Proposta Retro usada em listagens e formatação, com campos opcionais como identificador, projeto, status, datas, gatilho, origem, problema, hipótese, evidências, métrica esperada, custo estimado, escopo sugerido, métricas, artefatos, checksum, decisão e chaves extras.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroPublicationFacts"></a>RetroPublicationFacts

```ts signature
export interface RetroPublicationFacts {
  repository?: string | null;
  branch?: string | null;
  commitSha?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
}
```

Fatos de publicação de uma entrega integrada: repositório, branch, commit, número e URL do PR, todos opcionais.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroSampleTrigger"></a>RetroSampleTrigger

```ts signature
export interface RetroSampleTrigger {
  kind: "sample";
  sampleSize: number;
}
```

Gatilho da Task Retro por amostra: `kind` igual a `sample` e `sampleSize`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroSuggestedScope"></a>RetroSuggestedScope

```ts signature
export interface RetroSuggestedScope {
  summary: string;
  tasks: TaskKind[];
  maxRuns: number;
  estimatedDeliveries: number;
}
```

Escopo sugerido pela Proposta Retro: resumo, Tasks sugeridas, máximo de Runs e número estimado de entregas.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroUsageFacts"></a>RetroUsageFacts

```ts signature
export interface RetroUsageFacts {
  attempts: number;
  succeeded: number;
  failed: number;
  costUsd: number;
  durationMs: number;
  tokens: number;
  failureCauses?: string[];
}
```

Fatos de uso de uma entrega integrada: tentativas, sucessos, falhas, custo em USD, duração em milissegundos, tokens e causas de falha opcionais.

**Learn:** [Registro de uso por tentativa](../../learn/cost-and-metrics.md#registro-de-uso-por-tentativa)

## <a id="RetroEvidenceKind"></a>RetroEvidenceKind

```ts signature
export type RetroEvidenceKind =
  | "integrated-delivery"
  | "recurrence"
  | "proof"
  | "artifact";
```

Tipo de evidência em uma Proposta Retro: `integrated-delivery`, `proof` ou `artifact`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalBuildResult"></a>RetroProposalBuildResult

```ts signature
export type RetroProposalBuildResult =
  | { ok: true; proposal: RetroProposalDraft }
  | {
      ok: false;
      reason:
        | "invalid-trigger"
        | "no-samples"
        | "sensitive-content"
        | "invalid-input";
      errors: string[];
    };
```

Resultado de `buildRetroProposal`: sucesso com `RetroProposalDraft` ou falha com `reason` (`invalid-trigger`, `no-samples`, `sensitive-content` ou `invalid-input`) e lista de erros.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalDecisionAction"></a>RetroProposalDecisionAction

```ts signature
export type RetroProposalDecisionAction =
  (typeof RETRO_PROPOSAL_DECISION_ACTIONS)[number];
```

Ação da decisão humana sobre uma Proposta Retro derivada de `RETRO_PROPOSAL_DECISION_ACTIONS`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalDecisionEvaluation"></a>RetroProposalDecisionEvaluation

```ts signature
export type RetroProposalDecisionEvaluation =
  | {
      ok: true;
      decision: RetroProposalDecisionRecord;
      work: RetroProposalAcceptedWork | null;
    }
  | {
      ok: false;
      reason:
        | "proposal-not-pending"
        | "invalid-decision"
        | "invalid-input"
        | "invalid-actor"
        | "invalid-proposal";
      errors: string[];
    };
```

Resultado de `evaluateRetroProposalDecision`: sucesso com registro da decisão e trabalho materializado ou `null`, ou falha com motivo (`proposal-not-pending`, `invalid-decision`, `invalid-input`, `invalid-actor` ou `invalid-proposal`) e erros.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalDecisionInputValidation"></a>RetroProposalDecisionInputValidation

```ts signature
export type RetroProposalDecisionInputValidation =
  ValidationResult<RetroProposalDecisionInput>;
```

Resultado da validação da entrada de decisão: `ValidationResult<RetroProposalDecisionInput>`.

**Learn:** [Decisão de proposta Retro](../../learn/queues-and-maintenance.md#decisao-de-proposta-retro)

## <a id="RetroProposalStatus"></a>RetroProposalStatus

```ts signature
export type RetroProposalStatus = (typeof RETRO_PROPOSAL_STATUSES)[number];
```

Status de Proposta Retro derivado de `RETRO_PROPOSAL_STATUSES`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroProposalValidation"></a>RetroProposalValidation

```ts signature
export type RetroProposalValidation =
  | { ok: true }
  | { ok: false; errors: string[] };
```

Resultado da validação de Proposta Retro: `{ ok: true }` ou `{ ok: false, errors }`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroSelectionResult"></a>RetroSelectionResult

```ts signature
export type RetroSelectionResult =
  | {
      ok: true;
      trigger: RetroTriggerConfig;
      eligibleCount: number;
      selected: RetroIntegratedDeliveryRecord[];
    }
  | { ok: false; reason: "invalid-trigger"; errors: string[] };
```

Resultado da seleção de entregas para a Task Retro: sucesso com gatilho, contagem de elegíveis e entregas selecionadas, ou falha `invalid-trigger` com erros.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroTriggerConfig"></a>RetroTriggerConfig

```ts signature
export type RetroTriggerConfig = RetroSampleTrigger | RetroPeriodTrigger;
```

Configuração de gatilho da Task Retro: `RetroSampleTrigger` ou `RetroPeriodTrigger`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroTriggerKind"></a>RetroTriggerKind

```ts signature
export type RetroTriggerKind = (typeof RETRO_TRIGGER_KINDS)[number];
```

Tipo de gatilho da Task Retro derivado de `RETRO_TRIGGER_KINDS`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RetroTriggerValidation"></a>RetroTriggerValidation

```ts signature
export type RetroTriggerValidation = ValidationResult<RetroTriggerConfig>;
```

Resultado da validação de gatilho da Task Retro: `ValidationResult<RetroTriggerConfig>`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="TROUBLE_KINDS"></a>TROUBLE_KINDS

```ts signature
export declare const TROUBLE_KINDS: readonly ["attempt-failed", "run-failed", "run-blocked", "review-rejected"];
```

O que pode dar errado em um Run para a Retro.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="TroubleKind"></a>TroubleKind

```ts signature
export type TroubleKind = (typeof TROUBLE_KINDS)[number];
```

Um dos valores de `TROUBLE_KINDS`.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RunTrouble"></a>RunTrouble

```ts signature
export interface RunTrouble {
  runId: string;
  task: string;
  kind: TroubleKind;
  /** A code such as `rate-limit`, never the text of an error. */
  cause: string;
  /** Spent on it, or null when nobody reported a cost. */
  costUsd: number | null;
}
```

Um problema de um Run, só com códigos.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="Recurrence"></a>Recurrence

```ts signature
export interface Recurrence {
  task: string;
  kind: TroubleKind;
  cause: string;
  runIds: string[];
  occurrences: number;
  /** Runs of the Task in the same period, with and without the trouble. */
  runsInPeriod: number;
  rate: number;
  costUsd: number;
}
```

O mesmo problema em vários Runs de uma Task.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RECURRENCE_MINIMUM_RUNS"></a>RECURRENCE_MINIMUM_RUNS

```ts signature
export declare const RECURRENCE_MINIMUM_RUNS: 3;
```

Runs distintos a partir dos quais uma causa se repete.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="RECURRENCE_DEFINITION"></a>RECURRENCE_DEFINITION

```ts signature
export declare const RECURRENCE_DEFINITION: { readonly id: "run-recurrence"; readonly version: 1; readonly hash: string; };
```

Identidade versionada da taxa de repetição.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)

## <a id="findRecurrences"></a>findRecurrences

```ts signature
export declare function findRecurrences(input: {
  troubles: readonly RunTrouble[];
  runsByTask: Readonly<Record<string, number>>;
}): Recurrence[];
```

Agrupa os problemas que se repetem, do mais frequente ao menos.

**Learn:** [Proposta Retro](../../learn/queues-and-maintenance.md#proposta-retro)
