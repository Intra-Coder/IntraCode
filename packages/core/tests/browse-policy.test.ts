import { describe, expect, test } from "bun:test";
import { parseBrowsePolicy, eligibleModels } from "../index";

const errors = (browse: unknown) => {
  const result = parseBrowsePolicy({ browse });
  return result.ok ? [] : result.errors;
};

describe("browse policy", () => {
  test("a project without it gives agents no browser", () => {
    expect(parseBrowsePolicy({})).toEqual({ ok: true, browse: null });
  });

  test("the application and other origins are allowed", () => {
    const browse = {
      origins: ["https://staging.example.com"],
      serve: { command: "bun run dev", url: "http://localhost:{port}/app" },
      testDir: "tests/e2e",
    };
    expect(parseBrowsePolicy({ browse })).toEqual({ ok: true, browse });
  });

  test.each([
    [{}, "browse needs serve or at least one origin"],
    [{ origins: ["https://user:pass@example.com"] }, "must list origins"],
    [{ origins: ["https://example.com/path"] }, "must list origins"],
    [{ origins: ["file:///etc"] }, "must list origins"],
    [{ origins: ["*"] }, "must list origins"],
    [
      { serve: { command: "x", url: "http://example.com" } },
      "must be a localhost address",
    ],
    [{ origins: ["http://a.test"], testDir: "../x" }, "inside the repository"],
    [
      { origins: ["http://a.test"], testDir: ".git/hooks" },
      "inside the repository",
    ],
    [{ origins: ["http://a.test"], cookies: [] }, "unknown fields: cookies"],
  ])("%j is refused", (browse, message) => {
    expect(errors(browse).join()).toContain(message);
  });

  test("a Run is not admitted under an invalid policy", () => {
    const admitted = (browse: unknown) => {
      const model = "opencode-go/deepseek-v4.1-flash";
      return eligibleModels("standard", [model], {
        allowedModels: [`${model}#medium`],
        browse,
      }).length;
    };
    expect(admitted({ origins: ["http://a.test"] })).toBe(1);
    expect(admitted({ origins: ["*"] })).toBe(0);
  });
});
