# QA

Avaliações, execuções e regressões guardadas. O veredito é do [núcleo](../core/qa.md).

## <a id="QaAssessment"></a>QaAssessment

```ts signature
export interface QaAssessment {
  id: string;
  projectId: string;
  sourceRunId: string | null;
  specId: string | null;
  retestOf: string | null;
  address: string | null;
  commitSha: string | null;
  criteria: string[];
  plan: QaPlan;
  /** Nobody confirmed the intentions yet. */
  hypothesis: boolean;
  status: "running" | "finished" | "stopped";
  verdict: QaVerdict | null;
  outcome: QaOutcome | null;
  issueNumber: number | null;
  reworkRunId: string | null;
  createdBy: string;
  createdAt: string;
  finishedAt: string | null;
  executions: QaExecution[];
}
```

Uma Avaliação, com o plano, as execuções e o resultado.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaExecution"></a>QaExecution

```ts signature
export interface QaExecution {
  runId: string;
  /** Null when the Run proposes the intentions. */
  intentionId: string | null;
  audits: boolean;
  runStatus: string;
  report: QaReport | null;
  files: { name: string; contentType: string }[];
}
```

Uma execução: o Run que a fez e o relatório que ele enviou.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)

## <a id="QaOutcome"></a>QaOutcome

```ts signature
export interface QaOutcome {
  reasons: string[];
  intentions: {
    id: string;
    verdict: QaVerdict;
    cause: string | null;
    reasons: string[];
  }[];
}
```

O resultado guardado quando a Avaliação termina ou para.

**Learn:** [Avaliação de QA](../../learn/qa.md#avaliacao-de-qa)
