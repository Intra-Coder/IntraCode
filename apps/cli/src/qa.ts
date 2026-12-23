interface IntentionView {
  id: string;
  verdict: string;
  cause: string | null;
  reasons: string[];
}

export interface QaAssessmentView {
  id: string;
  projectId: string;
  status: string;
  verdict: string | null;
  hypothesis: boolean;
  createdAt: string;
  sourceRunId: string | null;
  address: string | null;
  issueNumber: number | null;
  reworkRunId: string | null;
  plan: { intentions: { id: string; goal: string }[] };
  executions: { runId: string; intentionId: string | null }[];
}
export interface QaListView {
  causes: Record<string, string>;
  assessments: QaAssessmentView[];
}
export interface QaDetailView {
  causes: Record<string, string>;
  assessment: QaAssessmentView;
  sofar: { verdict: string; reasons: string[]; intentions: IntentionView[] };
}

const VERDICTS: Record<string, string> = {
  fulfilled: "cumprida",
  failed: "reprovada",
  inconclusive: "inconclusiva",
};
const answerOf = ({ status, verdict }: QaAssessmentView) =>
  status === "running"
    ? "em andamento"
    : verdict
      ? (VERDICTS[verdict] ?? verdict)
      : "parada";

export const formatQaLine = (assessment: QaAssessmentView) =>
  `${assessment.id}  ${answerOf(assessment)}  ${assessment.projectId}  ${assessment.sourceRunId ? `run ${assessment.sourceRunId}` : (assessment.address ?? "base")}  ${assessment.plan.intentions.length} intenções${assessment.hypothesis ? " (hipótese)" : ""}  ${assessment.createdAt}`;

export function formatQaAssessment({
  assessment,
  sofar,
  causes,
}: QaDetailView): string {
  const goals = new Map(
    assessment.plan.intentions.map(({ id, goal }) => [id, goal]),
  );
  return [
    formatQaLine(assessment),
    ...sofar.intentions.flatMap(({ id, verdict, cause, reasons }) => [
      `${VERDICTS[verdict] ?? verdict}${cause ? ` (${causes[cause] ?? cause})` : ""}: ${goals.get(id) ?? id}`,
      ...reasons.map((reason) => `  - ${reason}`),
      ...assessment.executions
        .filter(({ intentionId }) => intentionId === id)
        .map(({ runId }) => `  execução ${runId}`),
    ]),
    ...(sofar.reasons.length > 0
      ? [
          `Motivos do veredito${assessment.status === "running" ? " até aqui" : ""}:`,
          ...sofar.reasons.map((reason) => `  - ${reason}`),
        ]
      : []),
    ...(assessment.issueNumber ? [`Issue ${assessment.issueNumber}`] : []),
    ...(assessment.reworkRunId ? [`Rework ${assessment.reworkRunId}`] : []),
  ].join("\n");
}
