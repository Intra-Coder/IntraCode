import { describe, expect, test } from "bun:test";
import {
  AGENT_PROFILES,
  agentProfileForTask,
  agentProfileId,
  CONTEXT_PAGE_TOKENS,
  type ContextItem,
  estimateTokens,
  planContext,
  TASK_KINDS,
  taskChangeNature,
} from "../index";

describe("agent profiles", () => {
  test("only write Tasks may edit, and no profile may run commands", () => {
    for (const task of TASK_KINDS) {
      const profile = agentProfileForTask(task);
      if (!profile) {
        expect(task).toBe("integration-validation");
        continue;
      }
      const may = (action: string) =>
        profile.permissions
          .filter(
            (rule) =>
              rule.resource === "*" && ["*", action].includes(rule.action),
          )
          .at(-1)!.effect;
      expect(may("edit")).toBe(
        taskChangeNature(task) === "write" ? "allow" : "deny",
      );
      for (const action of ["shell", "webfetch", "subagent", "question"])
        expect(may(action)).toBe("deny");
      expect(profile.permissions.at(-1)?.effect).toBe("deny");
    }
    expect(
      agentProfileForTask("automated-review", { visualReview: true })?.role,
    ).toBe("qa");
  });

  // Content cannot change under a version that Runs already recorded.
  test("each version keeps its content", () => {
    expect(Object.values(AGENT_PROFILES).map(agentProfileId)).toMatchSnapshot();
  });
});

describe("context budget", () => {
  const plan = (items: ContextItem[], budgetTokens?: number) =>
    planContext({ items, budgetTokens, pagePath: (name) => `/run/${name}` });
  const long = "linha com conteúdo relevante\n".repeat(3000);

  test("orders by layer and reports the estimate of each one", () => {
    const result = plan([
      { id: "ticket", layer: "contract", text: "faça X", required: true },
      { id: "rules", layer: "rules", text: "sem push", required: true },
    ]);
    if (!result.ok) throw new Error(result.reason);
    expect(result.prompt).toBe("sem push\n\nfaça X");
    expect(result.report).toMatchObject({
      estimatedTokens: 5,
      layers: { rules: 3, contract: 2, evidence: 0 },
    });
  });

  test("text that another item already contains is sent once", () => {
    const text = "Descrição do recorte que a Issue publicada também repete.";
    const result = plan([
      { id: "ticket", layer: "contract", text: `Título\n\n> ${text}` },
      { id: "slice", layer: "contract", text: `  ${text}\n` },
    ]);
    expect(result.report.deduplicated).toEqual(["slice"]);
  });

  test("optional excess becomes pages that lose nothing", () => {
    const result = plan(
      [
        { id: "ticket", layer: "contract", text: "faça X", required: true },
        { id: "report", layer: "evidence", text: long },
      ],
      1000,
    );
    if (!result.ok) throw new Error(result.reason);
    expect(result.report.paged).toEqual(["report"]);
    expect(result.report.estimatedTokens).toBeLessThan(1000);
    expect(result.prompt).toContain("/run/report-1.md");
    expect(result.pages.map((page) => page.text).join("\n")).toBe(long);
    for (const page of result.pages)
      expect(estimateTokens(page.text)).toBeLessThanOrEqual(
        CONTEXT_PAGE_TOKENS,
      );
  });

  test("a contract that does not fit is refused instead of cut", () => {
    expect(
      plan([{ id: "t", layer: "contract", text: long, required: true }], 1000),
    ).toMatchObject({ ok: false, reason: "context-over-budget" });
  });

  test("one enormous line is still split", () => {
    const result = plan(
      [{ id: "log", layer: "evidence", text: "é".repeat(100_000) }],
      500,
    );
    if (!result.ok) throw new Error(result.reason);
    for (const page of result.pages)
      expect(estimateTokens(page.text)).toBeLessThanOrEqual(
        CONTEXT_PAGE_TOKENS,
      );
  });
});
