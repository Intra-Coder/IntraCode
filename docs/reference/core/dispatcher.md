# Despachante e Escolhas

Leitura estrita do que um agente propõe ou declara. São dados puros: quem executa é o Orchestrator.

## <a id="DispatcherSnapshot"></a>DispatcherSnapshot

```ts signature
export interface DispatcherSnapshot {
  at: string;
  /** Where the conversation is, and whose budget pays for the answer. */
  projectId: string;
  projects: {
    id: string;
    autonomy: number | null;
    models: string[];
    environments: string[];
    implementationsPaused: boolean;
  }[];
  runners: { id: string; online: boolean; stage: string; tasks: string[] }[];
  runs: {
    id: string;
    projectId: string;
    task: string;
    status: string;
    /** A code, or null when the reason was only written in words. */
    reason: string | null;
    ticketRef: string | null;
    runnerId: string | null;
    createdAt: string;
    startedAt: string | null;
    finishedAt: string | null;
  }[];
  /** What waits for a person, without its title. */
  decisions: {
    id: string;
    kind: string;
    projectId: string;
    runId: string | null;
    since: string;
  }[];
  costs: {
    days: number;
    /** With an attempt of unknown price, `usd` is only the known part. */
    projects: { id: string; runs: number; usd: number; unpriced: number }[];
    /** Average of a Run, only for a Task whose every attempt has a price. */
    tasks: { task: string; runs: number; averageUsd: number }[];
  };
}
```

Tudo o que o Despachante sabe da IntraCode, sem nenhum texto de terceiros.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="buildDispatcherPrompt"></a>buildDispatcherPrompt

```ts signature
export declare function buildDispatcherPrompt(input: {
  snapshot: DispatcherSnapshot;
  /** The last answers, oldest first. */
  history: readonly { message: string; reply: string }[];
  message: string;
}): string;
```

Junta o retrato, as últimas respostas e a mensagem em um pedido só.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="MAX_DISPATCHER_MESSAGE"></a>MAX_DISPATCHER_MESSAGE

```ts signature
export declare const MAX_DISPATCHER_MESSAGE: 4000;
```

Tamanho máximo de uma mensagem, em caracteres.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="DispatcherCommand"></a>DispatcherCommand

```ts signature
export interface DispatcherCommand {
  kind: OperationKind;
  projectId: string;
  /** Goes to the Operation with the same name. */
  input: Record<string, unknown>;
  label: string;
  detail: string | null;
  /** The catalog asks for a confirmation, so a person has to say yes. */
  waits: boolean;
}
```

Um comando aceito, com a entrada da Operação e o rótulo escrito pelo Orchestrator.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="DispatcherAnswer"></a>DispatcherAnswer

```ts signature
export interface DispatcherAnswer {
  reply: string;
  sources: { label: string; path: string }[];
  commands: (
    | (DispatcherCommand & { refused: null })
    | { kind: string; label: string; refused: string }
  )[];
}
```

A resposta conferida. Um comando recusado traz o motivo em `refused`.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="parseDispatcherAnswer"></a>parseDispatcherAnswer

```ts signature
export declare function parseDispatcherAnswer(
  raw: unknown,
  context: { snapshot: DispatcherSnapshot; message: string },
): { ok: true; answer: DispatcherAnswer } | { ok: false; error: string };
```

Confere a resposta do agente contra o retrato que ele recebeu.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="findJsonObject"></a>findJsonObject

```ts signature
export declare function findJsonObject(
  text: string,
  key: string,
): Record<string, unknown> | null;
```

O primeiro objeto JSON com essa chave no texto de um agente, dentro ou fora de um bloco de código.

**Learn:** [Despachante](../../learn/dispatcher.md#despachante)

## <a id="AgentChoice"></a>AgentChoice

```ts signature
export interface AgentChoice {
  question: string;
  chosen: string;
  why: string;
  alternatives: string[];
  undoable: boolean;
}
```

O que o agente declara sobre uma decisão que tomou.

**Learn:** [Escolha](../../learn/dispatcher.md#escolha)

## <a id="parseChoices"></a>parseChoices

```ts signature
export declare function parseChoices(
  raw: unknown,
): { ok: true; choices: AgentChoice[] } | { ok: false; error: string };
```

Aceita até dez Escolhas no formato exato, ou recusa todas.

**Learn:** [Escolha](../../learn/dispatcher.md#escolha)

## <a id="extractChoices"></a>extractChoices

```ts signature
export declare function extractChoices(text: string): { text: string; raw: unknown };
```

Tira o bloco de Escolhas da resposta e deixa no lugar uma lista que uma pessoa lê.

**Learn:** [Escolha](../../learn/dispatcher.md#escolha)
