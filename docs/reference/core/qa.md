# QA

Plano, evidência e veredito de uma Avaliação. São dados puros: nada aqui abre um navegador. A decisão está no [ADR 0095](../../adr/0095-qa-por-intencao.md).

## <a id="QaTarget"></a>QaTarget

```ts signature
export interface QaTarget {
  role?: string;
  name?: string;
  label?: string;
  text?: string;
  /** Text of the row, item or region that holds it, when names repeat. */
  within?: string;
}
```

Algo que uma pessoa encontra na tela: por papel e nome acessível, por rótulo ou por texto. Não aceita seletor.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="QaIntention"></a>QaIntention

```ts signature
export interface QaIntention {
  id: string;
  /** In the words of the domain, never in the words of the screen's code. */
  goal: string;
  /** Positions, from 1, of the Spec's criteria that this proves. */
  criteria: number[];
  start: string;
  /** The expected path: one entry for each interaction. */
  path: string[];
  /** Interactions beyond the expected path that are still acceptable. */
  maxDeviations: number;
  /** What the page must show at the end. The system checks it. */
  result: QaTarget[];
  phone: boolean;
}
```

Um objetivo, o caminho esperado, o orçamento e o que aparece quando termina.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="QaCheck"></a>QaCheck

```ts signature
export type QaCheck = { id: string; criteria: number[] } & (
  | {
      kind: "http";
      method: string;
      path: string;
      body: unknown;
      status: number;
      /** JSON Schema subset: type, required, properties, items, enum. */
      schema: Record<string, unknown> | null;
    }
  | {
      kind: "command";
      /** Name of a command of `policy.qa.commands`. */
      command: string;
      exitCode: number;
      contains: string | null;
    }
);
```

Verificação sem agente: um contrato HTTP ou um comando de `policy.qa.commands`.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="QaPlan"></a>QaPlan

```ts signature
export interface QaPlan {
  intentions: QaIntention[];
  checks: QaCheck[];
}
```

As intenções e verificações de uma Spec.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="validateQaPlan"></a>validateQaPlan

```ts signature
export declare function validateQaPlan(
  raw: unknown,
  criteriaCount: number,
): { ok: true; plan: QaPlan } | { ok: false; error: string };
```

Confere um plano de origem desconhecida e devolve todos os erros. `criteria` é a quantidade de critérios da Spec.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="uncoveredCriteria"></a>uncoveredCriteria

```ts signature
export declare function uncoveredCriteria(
  criteriaCount: number,
  plan: QaPlan,
): number[];
```

Critérios da Spec que nenhuma intenção ou verificação prova.

**Learn:** [Intenção](../../learn/qa.md#intencao)

## <a id="QA_SIGNALS"></a>QA_SIGNALS

```ts signature
export declare const QA_SIGNALS: { readonly "failed-request": "o servidor respondeu com erro"; readonly "page-error": "a página lançou um erro"; readonly "silent-action": "a ação não teve resposta visível"; readonly "disabled-control": "o controle estava desabilitado"; readonly "generic-error": "a mensagem de erro não diz o que houve"; readonly "unnamed-control": "o controle não tem nome acessível"; readonly "no-semantics": "o elemento funciona, mas não se apresenta como controle"; readonly "ambiguous-label": "vários controles têm o mesmo nome"; readonly workaround: "o agente saiu do caminho que a tela oferece"; };
```

O que o navegador percebe em um passo. O valor é a causa a que cada sinal aponta.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaSignalKind"></a>QaSignalKind

```ts signature
export type QaSignalKind = keyof typeof QA_SIGNALS;
```

Um dos sinais de `QA_SIGNALS`.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaSignal"></a>QaSignal

```ts signature
export interface QaSignal {
  kind: QaSignalKind;
  /** Equal in two executions when the cause is the same. */
  detail: string;
}
```

Um sinal e onde ele foi visto. `detail` é estável: o mesmo defeito gera o mesmo texto em outra execução.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaStep"></a>QaStep

```ts signature
export interface QaStep {
  action: string;
  target: string;
  address: string;
  signals: QaSignal[];
  /** File of the picture taken after the step, with secrets covered. */
  picture: string | null;
  /** Milliseconds since the journey began. */
  at: number;
}
```

Um passo da jornada, escrito pelo navegador.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaTrail"></a>QaTrail

```ts signature
export interface QaTrail {
  /** `unfinished` when the execution ended for a reason of its own. */
  outcome: "reached" | "gave-up" | "unfinished";
  steps: QaStep[];
  /**
   * The fewest interactions that still reach the result when repeated from
   * zero, or null when they cannot be repeated.
   */
  shortest: number | null;
  /** What the agent wanted and did not find when it gave up. */
  missed: {
    lookedFor: string;
    reason: string;
    /** Whether a control with these words exists on some page. */
    existsSomewhere: boolean | null;
    /** The result was there when the page was opened again. */
    appearsOnReload: boolean;
  } | null;
  /**
   * The result was on the last screen only inside a longer text. The Spec may
   * have quoted a part of what the person reads.
   */
  partial?: { expected: string; shown: string } | null;
}
```

Uma execução inteira. `shortest` é o tamanho do caminho sem os passos dispensáveis; `missed`, o que o agente não achou.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaVerdict"></a>QaVerdict

```ts signature
export type QaVerdict = "fulfilled" | "failed" | "inconclusive";
```

Cumprida, reprovada ou inconclusiva.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QA_CAUSES"></a>QA_CAUSES

```ts signature
export declare const QA_CAUSES: { readonly "broken-function": "função ausente ou quebrada"; readonly "failed-path": "caminho falho"; };
```

Nome em português de cada causa de reprovação.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaCause"></a>QaCause

```ts signature
export type QaCause = keyof typeof QA_CAUSES;
```

Função ausente ou quebrada, ou caminho falho.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaIntentionVerdict"></a>QaIntentionVerdict

```ts signature
export interface QaIntentionVerdict {
  verdict: QaVerdict;
  cause: QaCause | null;
  reasons: string[];
  /** Another independent execution could still change the answer. */
  needsAnother: boolean;
}
```

Veredito de uma intenção, com a causa e os motivos.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QA_EXECUTIONS"></a>QA_EXECUTIONS

```ts signature
export declare const QA_EXECUTIONS: { readonly required: 2; readonly most: 3; readonly attempts: 5; };
```

Quantas execuções decidem, quantas são julgadas e quantas são tentadas.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="judgeIntention"></a>judgeIntention

```ts signature
export declare function judgeIntention(
  intention: Pick<QaIntention, "path" | "maxDeviations">,
  trails: readonly QaTrail[],
): QaIntentionVerdict;
```

Julga uma intenção pelas execuções independentes dela. `needsAnother` pede o desempate.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaFinding"></a>QaFinding

```ts signature
export interface QaFinding {
  /** Equal while the defect is the same, so that a retest can compare. */
  id: string;
  kind: string;
  /** Whether it alone fails the assessment. */
  blocking: boolean;
  /** Whether it happened again from a clean profile. */
  repeated: boolean;
  address: string;
  detail: string;
}
```

Um defeito achado pela auditoria. `confirmed` diz se ele se repetiu em um perfil limpo.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="judgeAssessment"></a>judgeAssessment

```ts signature
export declare function judgeAssessment(input: {
  intentions: readonly {
    id: string;
    /** Nobody confirmed that this is what the product should do. */
    hypothesis: boolean;
    result: QaIntentionVerdict;
  }[];
  findings: readonly QaFinding[];
  /** Criteria of the Spec without any proof. */
  uncovered: readonly number[];
}): { verdict: QaVerdict; reasons: string[] };
```

Junta os vereditos, a auditoria e os critérios sem prova em um veredito só.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaAssignment"></a>QaAssignment

```ts signature
export interface QaAssignment {
  assessmentId: string;
  /** The commit under test, or null for the base of the project. */
  commit: string | null;
  /** Branches of the IntraCode where the commit may be found. */
  branches: string[];
  /** An environment that is already served, or null for the worktree's own. */
  address: string | null;
  /** The part without an agent. Only the first Run has it. */
  audit: {
    starts: string[];
    checks: QaCheck[];
    regressions: QaRegression[];
  } | null;
  /** Null when the agent has to propose the intentions first. */
  intention: QaIntention | null;
}
```

O que o Runner recebe para um Run da Task `qa`. O agente não vê tudo.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaReport"></a>QaReport

```ts signature
export interface QaReport {
  audit: { findings: QaFinding[]; pages: string[]; passed: string[] } | null;
  trail: QaTrail | null;
  /** Steps that reached the result and can be repeated without an agent. */
  replay: unknown[] | null;
  /** The intentions that the agent proposed, still unchecked. */
  proposal: unknown;
}
```

O que o Runner envia ao terminar.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QA_FILE_TYPES"></a>QA_FILE_TYPES

```ts signature
export declare const QA_FILE_TYPES: { readonly png: "image/png"; readonly webm: "video/webm"; readonly json: "application/json"; readonly yaml: "text/yaml"; readonly ts: "text/plain"; };
```

Arquivos de evidência aceitos, com o tipo de conteúdo.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="parseQaReport"></a>parseQaReport

```ts signature
export declare function parseQaReport(
  raw: unknown,
): { ok: true; report: QaReport } | { ok: false; error: string };
```

Confere um relatório de origem desconhecida e descarta o que não faz parte do contrato.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaRegression"></a>QaRegression

```ts signature
export interface QaRegression {
  id: string;
  intention: QaIntention;
  /** Steps as the browser recorded them; only the browser reads them. */
  steps: unknown[];
}
```

Caminho gravado que toda auditoria repete.

**Learn:** [Regressão de QA](../../learn/qa.md#regressao-de-qa)
