import { expect, test } from "bun:test";
import { formatQaAssessment, type QaDetailView } from "./qa";

const intention = { id: "telefone", goal: "Trocar o telefone" };
const detail: QaDetailView = {
  causes: { "failed-path": "caminho falho" },
  assessment: {
    id: "a1",
    projectId: "shop",
    status: "running",
    verdict: null,
    hypothesis: true,
    createdAt: "2026-12-23T00:00:00Z",
    sourceRunId: null,
    address: "https://staging.shop.test",
    issueNumber: null,
    reworkRunId: null,
    plan: { intentions: [intention] },
    executions: [{ runId: "r1", intentionId: "telefone" }],
  },
  sofar: {
    verdict: "failed",
    reasons: ["uma intenção falhou"],
    intentions: [
      {
        id: "telefone",
        verdict: "failed",
        cause: "failed-path",
        reasons: ["a tela não respondeu"],
      },
    ],
  },
};

test("an assessment that goes on never reads as decided", () => {
  const text = formatQaAssessment(detail);
  expect(text).toContain("em andamento");
  expect(text).toContain("(hipótese)");
  expect(text).toContain("Motivos do veredito até aqui:");
});

test("a failure names its goal, its cause and where to look", () => {
  const text = formatQaAssessment({
    ...detail,
    assessment: { ...detail.assessment, status: "finished", verdict: "failed" },
  });
  expect(text).toContain("reprovada (caminho falho): Trocar o telefone");
  expect(text).toContain("execução r1");
  expect(text).not.toContain("até aqui");
});
