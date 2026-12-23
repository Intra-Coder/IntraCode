import { describe, expect, test } from "bun:test";
import {
  createDecompositionArtifact,
  extractDecompositionPlan,
  parseDecompositionArtifact,
  validateDecompositionPlan,
} from "../index";

const validPlan = {
  slices: [
    {
      key: "S1",
      title: "Entrada",
      description: "Criar leitura da entrada.",
      dependencies: [],
      readinessCriteria: ["teste da entrada passa"],
    },
    {
      id: "S2",
      title: "Saída",
      description: "Criar renderização da saída.",
      dependencies: ["S1"],
      readiness_criteria: ["teste da saída passa", "documentação atualizada"],
    },
  ],
};

describe("decomposition contract", () => {
  test("validates slices, dependencies and readiness criteria into a canonical plan", () => {
    const result = validateDecompositionPlan(validPlan);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.plan).toEqual({
      slices: [
        {
          key: "S1",
          title: "Entrada",
          description: "Criar leitura da entrada.",
          dependencies: [],
          readinessCriteria: ["teste da entrada passa"],
        },
        {
          key: "S2",
          title: "Saída",
          description: "Criar renderização da saída.",
          dependencies: ["S1"],
          readinessCriteria: ["teste da saída passa", "documentação atualizada"],
        },
      ],
    });
  });

  test("rejects missing slices, duplicate keys, unknown dependencies and cycles", () => {
    expect(validateDecompositionPlan({ slices: [] }).ok).toBe(false);
    expect(
      validateDecompositionPlan({
        slices: [
          { key: "S1", title: "A", description: "a", readinessCriteria: ["x"] },
          { key: "S1", title: "B", description: "b", readinessCriteria: ["y"] },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateDecompositionPlan({
        slices: [
          {
            key: "S1",
            title: "A",
            description: "a",
            dependencies: ["S9"],
            readinessCriteria: ["x"],
          },
        ],
      }).ok,
    ).toBe(false);
    const cycle = validateDecompositionPlan({
      slices: [
        {
          key: "S1",
          title: "A",
          description: "a",
          dependencies: ["S2"],
          readinessCriteria: ["x"],
        },
        {
          key: "S2",
          title: "B",
          description: "b",
          dependencies: ["S1"],
          readinessCriteria: ["y"],
        },
      ],
    });
    expect(cycle.ok).toBe(false);
    if (!cycle.ok) expect(cycle.error).toContain("cycle");
  });

  test("requires identifiable slices with readiness criteria", () => {
    expect(
      validateDecompositionPlan({
        slices: [
          { key: "", title: "A", description: "a", readinessCriteria: ["x"] },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateDecompositionPlan({
        slices: [
          { key: "S1", title: "A", description: "a", readinessCriteria: [] },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateDecompositionPlan({
        slices: [
          {
            key: "S1",
            title: "A",
            description: "a",
            readinessCriteria: ["  "],
          },
        ],
      }).ok,
    ).toBe(false);
    expect(
      validateDecompositionPlan({
        slices: [
          { key: "S1", title: "", description: "a", readinessCriteria: ["x"] },
        ],
      }).ok,
    ).toBe(false);
  });

  test("extracts a JSON plan from model prose and fenced blocks", () => {
    const prose = [
      "Plano proposto:",
      "```json",
      JSON.stringify(validPlan, null, 2),
      "```",
      "Fim.",
    ].join("\n");
    const extracted = extractDecompositionPlan(prose);
    expect(extracted.ok).toBe(true);
    if (!extracted.ok) return;
    expect(extracted.plan.slices.map((slice) => slice.key)).toEqual([
      "S1",
      "S2",
    ]);

    expect(extractDecompositionPlan("sem plano").ok).toBe(false);
    expect(
      extractDecompositionPlan('```json\n{"slices": "nope"}\n```').ok,
    ).toBe(false);
  });

  test("builds and parses a versioned artifact bound to the origin Issue", () => {
    const plan = validateDecompositionPlan(validPlan);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    const artifact = createDecompositionArtifact({
      issue: { repository: "acme/app", number: 7, id: "I_7" },
      plan: plan.plan,
    });
    expect(artifact.version).toBe(1);
    expect(artifact.issue).toEqual({
      repository: "acme/app",
      number: 7,
      id: "I_7",
    });
    const parsed = parseDecompositionArtifact(JSON.stringify(artifact));
    expect(parsed.ok).toBe(true);
    if (parsed.ok) expect(parsed.artifact).toEqual(artifact);
    expect(parseDecompositionArtifact('{"version":2,"slices":[]}').ok).toBe(
      false,
    );
    expect(parseDecompositionArtifact("not-json").ok).toBe(false);
  });
});
