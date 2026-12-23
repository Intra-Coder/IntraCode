# Despachante e Escolhas

Mensagens, comandos e Escolhas guardados. A leitura estrita é do [núcleo](../core/dispatcher.md).

## <a id="DispatcherTurnRecord"></a>DispatcherTurnRecord

```ts signature
export interface DispatcherTurnRecord {
  id: string;
  projectId: string;
  message: string;
  actor: { id: string; surface: OperationSurface };
  at: string;
  runId: string | null;
  runStatus: RunStatus | null;
  snapshot: DispatcherSnapshot;
  reply: string | null;
  error: string | null;
  sources: { label: string; path: string }[];
  /** Null while the answer was not read yet. */
  endedAt: string | null;
  commands: DispatcherCommandRecord[];
}
```

Uma mensagem, o retrato daquele momento e a resposta.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="DispatcherCommandRecord"></a>DispatcherCommandRecord

```ts signature
export interface DispatcherCommandRecord {
  id: string;
  kind: OperationKind | "unknown";
  /** Null, like `input`, when the command was refused before any Operation. */
  projectId: string | null;
  input: Record<string, unknown> | null;
  label: string;
  detail: string | null;
  state: "waiting" | "done" | "refused" | "discarded";
  reason: string | null;
  runId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}
```

Um comando, o estado dele e quem respondeu.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="AgentChoiceRecord"></a>AgentChoiceRecord

```ts signature
export interface AgentChoiceRecord extends AgentChoice {
  id: string;
  /** The Run that declared it. */
  runId: string;
  /** The last Run of the same delivery, which a change starts from. */
  latestRunId: string;
  projectId: string;
  at: string;
  /** Not for a person: a later Run of the delivery, or an earlier answer, covers it. */
  state: "pending" | "kept" | "changed" | "replaced";
  answer: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** What a change does, given where the delivery is now. */
  changeEffect: "rework" | "new-run";
  resultRunId: string | null;
}
```

Uma Escolha guardada, a resposta da pessoa e o que mudar faria agora.

**Learn:** [Escolha](../../learn/dispatcher.md#escolha)
