import type { QaIntention } from "./qa-plan";

/** What the browser itself noticed during a step. An agent cannot add one. */
export const QA_SIGNALS = {
  "failed-request": "o servidor respondeu com erro",
  "page-error": "a página lançou um erro",
  "silent-action": "a ação não teve resposta visível",
  "disabled-control": "o controle estava desabilitado",
  "generic-error": "a mensagem de erro não diz o que houve",
  "unnamed-control": "o controle não tem nome acessível",
  "no-semantics": "o elemento funciona, mas não se apresenta como controle",
  "ambiguous-label": "vários controles têm o mesmo nome",
  workaround: "o agente saiu do caminho que a tela oferece",
} as const;
export type QaSignalKind = keyof typeof QA_SIGNALS;

export interface QaSignal {
  kind: QaSignalKind;
  /** Equal in two executions when the cause is the same. */
  detail: string;
}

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

/** One execution of an intention, by an agent without memory of the others. */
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

export type QaVerdict = "fulfilled" | "failed" | "inconclusive";
/** The function does not work, or it works and a person cannot reach it. */
export const QA_CAUSES = {
  "broken-function": "função ausente ou quebrada",
  "failed-path": "caminho falho",
} as const;
export type QaCause = keyof typeof QA_CAUSES;

export interface QaIntentionVerdict {
  verdict: QaVerdict;
  cause: QaCause | null;
  reasons: string[];
  /** Another independent execution could still change the answer. */
  needsAnother: boolean;
}

/** Two agree; the third decides when they do not. */
export const QA_EXECUTIONS = { required: 2, most: 3, attempts: 5 } as const;

const keyOf = ({ kind, detail }: QaSignal) => `${kind}\n${detail}`;
const BROKEN: readonly QaSignalKind[] = ["failed-request", "page-error"];

/** Decides about one intention from what the browser recorded. */
export function judgeIntention(
  intention: Pick<QaIntention, "path" | "maxDeviations">,
  trails: readonly QaTrail[],
): QaIntentionVerdict {
  const expected = intention.path.length;
  const allowed = expected + intention.maxDeviations;
  const runs = trails
    .filter(({ outcome }) => outcome !== "unfinished")
    .map((trail) => {
      const signals = new Map(
        trail.steps.flatMap(({ signals }) =>
          signals.map((signal) => [keyOf(signal), signal] as const),
        ),
      );
      return {
        ...trail,
        signals,
        clean:
          trail.outcome === "reached" &&
          trail.steps.length <= allowed &&
          signals.size === 0,
      };
    });
  const reached = runs.some(({ outcome }) => outcome === "reached");
  // It worked in silence: the function is there and the page did not say so.
  const unannounced = runs.some(({ missed }) => missed?.appearsOnReload);
  const answer = (
    verdict: QaVerdict,
    cause: QaCause | null,
    reasons: string[],
    needsAnother = false,
  ): QaIntentionVerdict => ({ verdict, cause, reasons, needsAnother });

  const seen = new Map<string, { signal: QaSignal; times: number }>();
  for (const { signals } of runs)
    for (const [key, signal] of signals) {
      const entry = seen.get(key) ?? { signal, times: 0 };
      entry.times++;
      seen.set(key, entry);
    }
  const describe = ({ kind, detail }: QaSignal) =>
    `${QA_SIGNALS[kind]}: ${detail}`;
  // A workaround says what the agent did, not what the screen did.
  const confirmed = [...seen.values()]
    .filter(
      ({ signal, times }) =>
        signal.kind !== "workaround" && times >= QA_EXECUTIONS.required,
    )
    .map(({ signal }) => signal);
  if (confirmed.length > 0) {
    const broken = confirmed.some(
      ({ kind }) =>
        BROKEN.includes(kind) ||
        (kind === "silent-action" && !reached && !unannounced),
    );
    return answer(
      "failed",
      broken ? "broken-function" : "failed-path",
      confirmed.map(describe),
    );
  }

  const detours = runs.filter(
    ({ outcome, steps, shortest }) =>
      outcome === "reached" &&
      steps.length > allowed &&
      shortest !== null &&
      shortest > allowed,
  );
  if (detours.length >= QA_EXECUTIONS.required)
    return answer("failed", "failed-path", [
      `o caminho mais curto que funciona tem ${Math.min(...detours.map(({ shortest }) => shortest!))} ações; a Spec prevê ${expected} e tolera ${intention.maxDeviations} a mais`,
    ]);

  const clean = runs.filter((run) => run.clean).length;
  const undecided = runs.length < QA_EXECUTIONS.most;
  if (clean >= QA_EXECUTIONS.required && seen.size === 0)
    return answer("fulfilled", null, [
      `${clean} execuções independentes chegaram ao resultado pelo caminho esperado`,
    ]);

  if (runs.length === QA_EXECUTIONS.most && !reached) {
    const looked = runs.map(({ missed }) => missed?.existsSomewhere);
    const words = [
      ...new Set(runs.flatMap(({ missed }) => missed?.lookedFor ?? [])),
    ].join(", ");
    if (looked.every((exists) => exists === false))
      return answer("failed", "broken-function", [
        `nenhuma execução achou, e nenhuma tela tem: ${words}`,
      ]);
    if (looked.every((exists) => exists === true))
      return answer("failed", "failed-path", [
        `existe, mas nenhuma execução achou: ${words}`,
      ]);
  }

  const reasons = [
    ...new Set(
      trails.flatMap(({ outcome, partial }) =>
        outcome !== "reached" && partial
          ? [
              `"${partial.expected}" só apareceu dentro de um texto maior: "${partial.shown}". Se é este o resultado, a intenção precisa citar o texto inteiro`,
            ]
          : [],
      ),
    ),
    ...[...seen.values()].map(
      ({ signal }) => `visto em uma execução só: ${describe(signal)}`,
    ),
    ...runs.flatMap(({ outcome, steps, signals, missed }) =>
      outcome === "gave-up"
        ? [`o agente desistiu: ${missed?.reason ?? "sem motivo"}`]
        : steps.length > allowed && signals.size === 0
          ? [
              `o agente fez ${steps.length} ações sem que a tela explicasse o desvio`,
            ]
          : [],
    ),
  ];
  return answer(
    "inconclusive",
    null,
    reasons.length > 0
      ? reasons
      : [`${clean} de ${QA_EXECUTIONS.required} execuções necessárias`],
    undecided,
  );
}

/** Something wrong that a machine found on its own, without an agent. */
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

/** The single answer about a delivery, an address or a Spec. */
export function judgeAssessment(input: {
  intentions: readonly {
    id: string;
    /** Nobody confirmed that this is what the product should do. */
    hypothesis: boolean;
    result: QaIntentionVerdict;
  }[];
  findings: readonly QaFinding[];
  /** Criteria of the Spec without any proof. */
  uncovered: readonly number[];
}): { verdict: QaVerdict; reasons: string[] } {
  const { intentions, findings, uncovered } = input;
  const failures = [
    ...findings
      .filter(({ blocking, repeated }) => blocking && repeated)
      .map(({ address, detail }) => `${address}: ${detail}`),
    ...intentions
      .filter(
        ({ hypothesis, result }) =>
          result.verdict === "failed" &&
          // An invented expectation cannot fail; a broken function can.
          (!hypothesis || result.cause === "broken-function"),
      )
      .map(({ id, result }) => `${id}: ${result.reasons.join("; ")}`),
  ];
  if (failures.length > 0) return { verdict: "failed", reasons: failures };
  const doubts = [
    ...findings
      .filter(({ blocking, repeated }) => blocking && !repeated)
      .map(({ address, detail }) => `${address}: não se repetiu: ${detail}`),
    ...intentions.flatMap(({ id, hypothesis, result }) =>
      hypothesis
        ? [`${id}: é uma hipótese; falta uma pessoa confirmar`]
        : result.verdict === "fulfilled"
          ? []
          : [`${id}: ${result.reasons.join("; ")}`],
    ),
    ...uncovered.map((position) => `o critério ${position} não tem prova`),
    ...(intentions.length === 0 ? ["nenhuma intenção foi avaliada"] : []),
  ];
  return doubts.length > 0
    ? { verdict: "inconclusive", reasons: doubts }
    : { verdict: "fulfilled", reasons: [] };
}
