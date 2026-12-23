import { expect, test } from "bun:test";
import {
  buildSpecPrompt,
  extractDecompositionPlan,
  renderSpecIssue,
  validateSpecDocument,
} from "../index";

const document = {
  goal: "Show the shipping cost",
  decisions: ["At most 30 days"],
  criteria: ["The order shows the cost"],
  outOfScope: [],
  questions: [],
};
const slice = {
  key: "S1",
  title: "Cost",
  description: "Compute it",
  dependencies: [],
  readinessCriteria: ["computed"],
};

test("a plan may carry the reply and the Spec, which must be complete", () => {
  const answer = (spec: unknown) =>
    extractDecompositionPlan(
      `Here:\n\`\`\`json\n${JSON.stringify({ reply: " ok ", spec, slices: [slice] })}\n\`\`\``,
    );
  expect(answer(document)).toEqual({
    ok: true,
    plan: { slices: [slice], spec: document, reply: "ok" },
  });
  expect(answer({ ...document, criteria: [] })).toEqual({
    ok: false,
    error: "spec requires at least one testable criterion",
  });
  expect(validateSpecDocument({ ...document, decisions: [3] }).ok).toBe(false);
  expect(validateSpecDocument({ criteria: ["x"] }).ok).toBe(false);
});

test("a later turn sends the current version, not the conversation", () => {
  const first = buildSpecPrompt({
    title: "Shipping",
    current: null,
    lastReply: null,
    message: "show the cost",
  });
  expect(first).toContain("Ainda não há Spec");
  const later = buildSpecPrompt({
    title: "Shipping",
    current: { version: 3, document, slices: [slice] },
    lastReply: "Which limit?",
    message: "30 days",
  });
  for (const part of ["versão 3", "At most 30 days", '"S1"', "Which limit?"])
    expect(later).toContain(part);
});

test("the Issue lists every criterion as an open box", () => {
  const body = renderSpecIssue({ specId: "id", version: 2, document });
  expect(body).toStartWith("<!-- software-factory:spec id=id version=2 -->");
  expect(body).toContain("- [ ] The order shows the cost");
  expect(body).toContain("## Decisões");
  expect(body).not.toContain("## Fora do escopo");
});
