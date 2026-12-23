# Perfis de agente e contexto

O que cada tentativa entrega ao Harness. A decisão está no [ADR 0082](../../adr/0082-perfis-de-agente-e-orcamento-de-contexto.md).

## <a id="AGENT_ROLES"></a>AGENT_ROLES

```ts signature
export declare const AGENT_ROLES: readonly ["architect", "implementer", "reviewer", "qa", "researcher", "tester", "dispatcher"];
```

Papéis disponíveis.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="AgentRole"></a>AgentRole

```ts signature
export type AgentRole = (typeof AGENT_ROLES)[number];
```

Um dos papéis disponíveis.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="AgentPermission"></a>AgentPermission

```ts signature
export interface AgentPermission {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}
```

Regra de permissão no formato do OpenCode. A última regra que casa decide.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="AgentProfile"></a>AgentProfile

```ts signature
export interface AgentProfile {
  role: AgentRole;
  version: number;
  description: string;
  instructions: string;
  permissions: readonly AgentPermission[];
}
```

Instruções e permissões versionadas de um papel.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="AGENT_PROFILES"></a>AGENT_PROFILES

```ts signature
export declare const AGENT_PROFILES: Record<"architect" | "implementer" | "reviewer" | "qa" | "researcher" | "tester" | "dispatcher", AgentProfile>;
```

Conteúdo atual de cada perfil.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="agentProfileForTask"></a>agentProfileForTask

```ts signature
export declare function agentProfileForTask(
  task: TaskKind,
  options?: { visualReview?: boolean },
): AgentProfile | null;
```

Devolve o perfil de uma Task, ou `null` quando ela não usa agente.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="agentProfileId"></a>agentProfileId

```ts signature
export declare function agentProfileId(profile: AgentProfile): string;
```

Identifica o conteúdo exato de um perfil, no formato `papel@versão+hash`.

**Learn:** [Perfil de agente](../../learn/overview.md#perfil-de-agente)

## <a id="CONTEXT_LAYERS"></a>CONTEXT_LAYERS

```ts signature
export declare const CONTEXT_LAYERS: readonly ["rules", "role", "project", "contract", "evidence", "on-demand"];
```

Camadas em ordem, da mais estável à mais específica.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="ContextLayer"></a>ContextLayer

```ts signature
export type ContextLayer = (typeof CONTEXT_LAYERS)[number];
```

Uma das camadas.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="ContextItem"></a>ContextItem

```ts signature
export interface ContextItem {
  id: string;
  layer: ContextLayer;
  text: string;
  /** Without it the work cannot be done correctly, so it is never paged. */
  required?: boolean;
}
```

Trecho de contexto. Um item `required` nunca é paginado.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="ContextPage"></a>ContextPage

```ts signature
export interface ContextPage {
  itemId: string;
  name: string;
  text: string;
}
```

Parte de um item que não coube no prompt.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="ContextBudgetReport"></a>ContextBudgetReport

```ts signature
export interface ContextBudgetReport {
  version: 1;
  budgetTokens: number;
  estimatedTokens: number;
  layers: Record<ContextLayer, number>;
  /** Items left out because an earlier one already says the same. */
  deduplicated: string[];
  /** Items written to files because they did not fit. */
  paged: string[];
}
```

Estimativa por camada, com itens repetidos e paginados.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="ContextPlan"></a>ContextPlan

```ts signature
export type ContextPlan =
  | {
      ok: true;
      prompt: string;
      pages: ContextPage[];
      report: ContextBudgetReport;
    }
  | { ok: false; reason: "context-over-budget"; report: ContextBudgetReport };
```

Prompt e páginas prontos, ou a recusa com os números.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="DEFAULT_CONTEXT_BUDGET_TOKENS"></a>DEFAULT_CONTEXT_BUDGET_TOKENS

```ts signature
export declare const DEFAULT_CONTEXT_BUDGET_TOKENS: 24000;
```

Orçamento usado sem configuração.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="CONTEXT_PAGE_TOKENS"></a>CONTEXT_PAGE_TOKENS

```ts signature
export declare const CONTEXT_PAGE_TOKENS: 4000;
```

Tamanho máximo estimado de cada página.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="estimateTokens"></a>estimateTokens

```ts signature
export declare function estimateTokens(text: string): number;
```

Estima tokens pelo tamanho em bytes.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="planContext"></a>planContext

```ts signature
export declare function planContext(input: {
  items: readonly ContextItem[];
  budgetTokens?: number;
  pagePath(name: string): string;
}): ContextPlan;
```

Ordena os itens, remove repetições e mantém o prompt dentro do orçamento.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="RunCheckpoint"></a>RunCheckpoint

```ts signature
export interface RunCheckpoint {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  error: string | null;
  report: string | null;
}
```

Estado, motivo e relatório verificado do Run anterior.

**Learn:** [Orçamento de contexto](../../learn/context-and-recovery.md#orcamento-de-contexto)

## <a id="SKILLS_DIRECTORY"></a>SKILLS_DIRECTORY

```ts signature
export declare const SKILLS_DIRECTORY: ".opencode/skills";
```

Diretório em que o OpenCode encontra as skills do projeto.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="SkillRule"></a>SkillRule

```ts signature
export interface SkillRule {
  id: string;
  /** Tasks that may load it; empty means all of them. */
  tasks: TaskKind[];
}
```

Skill liberada pelo projeto e as Tasks que podem carregá-la.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="SkillPolicyResult"></a>SkillPolicyResult

```ts signature
export type SkillPolicyResult =
  { ok: true; skills: SkillRule[] } | { ok: false; errors: string[] };
```

Resultado da leitura de `policy.skills`.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="parseSkillPolicy"></a>parseSkillPolicy

```ts signature
export declare function parseSkillPolicy(
  policy: Record<string, unknown>,
): SkillPolicyResult;
```

Lê e valida `policy.skills`.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="SkillVersion"></a>SkillVersion

```ts signature
export interface SkillVersion {
  id: string;
  version: string;
  /** Covers every file of the skill, not only `SKILL.md`. */
  checksum: string;
}
```

Skill exata que um Run podia carregar.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="SkillCheck"></a>SkillCheck

```ts signature
export type SkillCheck =
  | { ok: true; version: string; description: string }
  | { ok: false; errors: string[] };
```

Resultado do gate de qualidade.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)

## <a id="checkSkill"></a>checkSkill

```ts signature
export declare function checkSkill(input: {
  id: string;
  text: string;
  files: readonly string[];
}): SkillCheck;
```

Aplica o gate de qualidade a um `SKILL.md` e aos arquivos do diretório.

**Learn:** [Skill](../../learn/context-and-recovery.md#skill)
