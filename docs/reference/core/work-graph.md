# Grafo de trabalho

Dependências entre recortes, Issues e Runs. A decisão está no [ADR 0081](../../adr/0081-grafo-de-trabalho-na-fila.md).

## <a id="WorkRef"></a>WorkRef

```ts signature
export type WorkRef = string;
```

Referência de um nó: `slice:<uuid>`, `issue:<owner>/<repo>#<número>` ou `run:<uuid>`.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="WorkNode"></a>WorkNode

```ts signature
export interface WorkNode {
  ref: WorkRef;
  /** The work was integrated, or a human declared it complete. */
  done: boolean;
}
```

Nó do grafo e se o trabalho terminou.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="WorkEdge"></a>WorkEdge

```ts signature
export interface WorkEdge {
  blocked: WorkRef;
  blocker: WorkRef;
}
```

Dependência: `blocked` só começa depois que `blocker` termina.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="WorkNodeState"></a>WorkNodeState

```ts signature
export interface WorkNodeState extends WorkNode {
  /** Direct blockers that are not done. */
  blockedBy: WorkRef[];
  eligible: boolean;
  /** How many unfinished nodes wait for this one, directly or not. */
  unblocks: number;
  /** Nodes in the longest unfinished chain that starts here. */
  chainLength: number;
}
```

Nó com bloqueios abertos, elegibilidade e quanto trabalho ele libera.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="WorkGraphAnalysis"></a>WorkGraphAnalysis

```ts signature
export interface WorkGraphAnalysis {
  nodes: WorkNodeState[];
  /** The longest unfinished chain, in execution order. */
  criticalPath: WorkRef[];
}
```

Estado de todos os nós e o caminho crítico em ordem de execução.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="analyzeWorkGraph"></a>analyzeWorkGraph

```ts signature
export declare function analyzeWorkGraph(input: {
  nodes: readonly WorkNode[];
  edges: readonly WorkEdge[];
}): WorkGraphAnalysis;
```

Calcula elegibilidade e caminho crítico. Um nó desconhecido ou em ciclo nunca é elegível nem libera outros.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="findDependencyCycle"></a>findDependencyCycle

```ts signature
export declare function findDependencyCycle(
  edges: readonly WorkEdge[],
  added: WorkEdge,
): WorkRef[] | null;
```

Devolve o ciclo que a aresta nova fecharia, ou `null`.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="isWorkRef"></a>isWorkRef

```ts signature
export declare function isWorkRef(value: unknown): value is WorkRef;
```

Verifica o formato de uma referência.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="normalizeWorkPath"></a>normalizeWorkPath

```ts signature
export declare function normalizeWorkPath(value: unknown): string | null;
```

Normaliza um caminho do repositório. Devolve `null` para caminho absoluto, com `..` ou com glob.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="findPathConflict"></a>findPathConflict

```ts signature
export declare function findPathConflict(
  left: readonly string[],
  right: readonly string[],
): { left: string; right: string } | null;
```

Devolve o primeiro par de caminhos em que um contém o outro.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="SpecDocument"></a>SpecDocument

```ts signature
export interface SpecDocument {
  goal: string;
  decisions: string[];
  criteria: string[];
  outOfScope: string[];
  /** What the architect still needs a person to answer. */
  questions: string[];
  /** Limits and invariants that hold for every criterion. */
  rules?: string[];
  /** How a person or a machine can tell that the criteria were met. */
  qa?: QaPlan;
}
```

Conteúdo de uma versão da Spec.

**Learn:** [Spec](../../learn/delivery.md#spec)

## <a id="SpecDocumentValidation"></a>SpecDocumentValidation

```ts signature
export type SpecDocumentValidation =
  | { ok: true; document: SpecDocument }
  | { ok: false; error: string };
```

Resultado da validação de uma Spec.

**Learn:** [Spec](../../learn/delivery.md#spec)

## <a id="buildSpecPrompt"></a>buildSpecPrompt

```ts signature
export declare function buildSpecPrompt(input: {
  title: string;
  current: {
    version: number;
    document: SpecDocument;
    slices: readonly DecompositionSlice[];
  } | null;
  lastReply: string | null;
  message: string;
}): string;
```

Monta uma mensagem do planejamento com a versão atual da Spec, sem reenviar a conversa.

**Learn:** [Spec](../../learn/delivery.md#spec)

## <a id="renderSpecIssue"></a>renderSpecIssue

```ts signature
export declare function renderSpecIssue(input: {
  specId: string;
  version: number;
  document: SpecDocument;
}): string;
```

Corpo da Issue que leva uma versão aprovada ao GitHub.

**Learn:** [Spec](../../learn/delivery.md#spec)

## <a id="validateSpecDocument"></a>validateSpecDocument

```ts signature
export declare function validateSpecDocument(raw: unknown): SpecDocumentValidation;
```

Valida a Spec devolvida pelo arquiteto; exige ao menos um critério testável.

**Learn:** [Spec](../../learn/delivery.md#spec)
