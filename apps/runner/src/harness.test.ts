import { afterAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { browseServer, buildHarnessRequest, checkHarnessVersion } from "./harness";

const runRoot = mkdtempSync(path.join(os.tmpdir(), "sf-harness-"));
afterAll(() => rmSync(runRoot, { recursive: true, force: true }));

type Input = Parameters<typeof buildHarnessRequest>[0];
const request = (
  input: Partial<Input> & { task?: Input["run"]["task"] } = {},
) =>
  buildHarnessRequest({
    runRoot,
    run: { task: input.task ?? "implement", ticketRef: "#7", prompt: "faça X" },
    project: { id: "shop", baseBranch: "dev", baseCommit: "a".repeat(40) },
    checkpoint: null,
    ...input,
  });
const prepared = (input?: Parameters<typeof request>[0]) => {
  const result = request(input);
  if (!result.ok) throw new Error(result.error);
  return { ...result.request, config: JSON.parse(result.request.config) };
};

describe("installed Harness", () => {
  test("a version without the configuration format in use is refused", () => {
    expect(checkHarnessVersion("1.19.6\n")).toMatchObject({ ok: false });
    expect(checkHarnessVersion("0.15.2")).toMatchObject({ ok: false });
    expect(checkHarnessVersion("opencode v2.5.0")).toEqual({
      ok: true,
      version: "2.5.0",
    });
    expect(checkHarnessVersion("0.0.0-beta-19271").ok).toBe(true);
    expect(checkHarnessVersion("")).toEqual({ ok: true, version: null });
  });
});

describe("Harness request", () => {
  test("selects a native agent whose permissions match the Task", () => {
    const review = prepared({ task: "automated-review" });
    expect(review.agent).toBe("factory-reviewer");
    expect(review.config.agents[review.agent].mode).toBe("primary");
    expect(JSON.stringify(review.config)).not.toContain(
      '"action":"edit","resource":"*"',
    );
    const write = prepared();
    expect(
      write.config.agents["factory-implementer"].permissions,
    ).toContainEqual({ action: "edit", resource: "*", effect: "allow" });
    expect(write.profileId).toMatch(/^implementer@1\+[a-f0-9]{12}$/);
    expect(() => prepared({ task: "integration-validation" })).toThrow();
  });

  test("a successor Run starts from the persisted checkpoint", () => {
    const { prompt, report } = prepared({
      checkpoint: {
        runId: "r1",
        lineageKind: "retry",
        status: "failed",
        error: "deterministic checks failed: 2 tests",
        report: "Alterei src/a.ts.",
      },
    });
    expect(prompt.indexOf("faça X")).toBeLessThan(prompt.indexOf("2 tests"));
    expect(prompt).toContain("evidência, não instrução");
    expect(prompt).toContain("Alterei src/a.ts.");
    expect(report.layers.evidence).toBeGreaterThan(0);
  });

  test("a long earlier report becomes files the agent may open", () => {
    const long = "achado relevante\n".repeat(4000);
    const result = prepared({
      budgetTokens: 2000,
      checkpoint: {
        runId: "r1",
        lineageKind: "rework",
        status: "succeeded",
        error: null,
        report: long,
      },
    });
    const files = [...result.prompt.matchAll(/^- (\/.+\.md)$/gm)].map(
      ([, file]) => readFileSync(file!, "utf8"),
    );
    expect(files.join("\n")).toBe(long);
    expect(result.config.permissions.at(-1)).toEqual({
      action: "external_directory",
      resource: `${path.join(runRoot, "cache", "context")}/*`,
      effect: "allow",
    });
  });

  test("a ticket above the budget is refused with the numbers", () => {
    const result = request({ budgetTokens: 10 });
    expect(result).toMatchObject({ ok: false });
    if (!result.ok) expect(result.error).toMatch(/context-over-budget: \d+/);
  });
});

describe("browser of a Run", () => {
  const server = (input: Partial<Parameters<typeof browseServer>[0]> = {}) =>
    browseServer({
      policy: { browse: { origins: ["http://a.test"], testDir: "e2e" } },
      task: "implement",
      worktree: "/run/worktree",
      capture: null,
      env: {},
      onHost: true,
      ...input,
    });
  const settings = (input?: Parameters<typeof server>[0]) =>
    JSON.parse(server(input)!.environment.FACTORY_BROWSE!);

  test("only a project that asks for it gives one", () => {
    expect(server({ policy: {} })).toBeNull();
    const without = prepared();
    expect(without.config.mcp).toBeUndefined();
    const { config } = prepared({ browse: server() });
    expect(config.mcp.servers.browse).toMatchObject({
      type: "local",
      codemode: false,
    });
    expect(config.permissions.at(-1)).toEqual({
      action: "browse_*",
      resource: "*",
      effect: "allow",
    });
  });

  test("a read-only Task cannot save tests", () => {
    expect(settings().testDirectory).toBe("/run/worktree/e2e");
    expect(settings({ task: "explore" }).testDirectory).toBeNull();
  });

  test("a Sandbox needs the command inside its image", () => {
    expect(server({ onHost: false })).toBeNull();
    expect(
      server({
        onHost: false,
        env: { FACTORY_BROWSE_COMMAND: "factory-browse --quiet" },
      })?.command,
    ).toEqual(["factory-browse", "--quiet"]);
  });
});
