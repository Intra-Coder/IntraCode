# Grafo de trabalho persistido

Grafo de um projeto como o Orchestrator o lê do PostgreSQL.

## <a id="WorkGraphRecord"></a>WorkGraphRecord

```ts signature
export interface WorkGraphRecord {
  projectId: string;
  nodes: WorkGraphNodeRecord[];
  edges: WorkEdge[];
  criticalPath: WorkGraphAnalysis["criticalPath"];
}
```

Nós, arestas e caminho crítico de um projeto. É a resposta de `GET /api/projects/:id/work-graph`.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="WorkGraphNodeRecord"></a>WorkGraphNodeRecord

```ts signature
export interface WorkGraphNodeRecord extends WorkNodeState {
  title: string | null;
  /** Other references to the same work, such as the Issue of a slice. */
  aliases: WorkRef[];
  paths: string[];
  /** Started and not finished: its paths are taken. */
  inProgress: boolean;
}
```

Nó com título do recorte, referências equivalentes, caminhos e se está em andamento.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)

## <a id="ObservedIssueWork"></a>ObservedIssueWork

```ts signature
export interface ObservedIssueWork {
  projectId: string;
  repository: string;
  /** Every open Issue, with the blockers its body declares. */
  open: ReadonlyArray<{ number: number; blockedBy: readonly WorkRef[] }>;
  /** Issues GitHub reports as closed because they were completed. */
  completed: readonly number[];
}
```

Bloqueios e conclusões observados no GitHub em um poll.

**Learn:** [Dependência](../../learn/queues-and-maintenance.md#dependencia)
