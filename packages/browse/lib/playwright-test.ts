import type { PageAction } from "./replay";
import { type BrowseTarget, CONTAINERS } from "./session";

/** One thing the agent did or checked, in the order it happened. */
export type RecordedStep =
  | { kind: "open"; url: string }
  | { kind: "act"; action: PageAction; target: BrowseTarget; value?: string }
  /** The value never leaves the process: the test reads it from the env. */
  | { kind: "secret"; target: BrowseTarget; variable: string }
  | { kind: "expect"; target: BrowseTarget };

const literal = (value: string) => JSON.stringify(value);

function locator(target: BrowseTarget): string {
  const locate = (scope: string): string => {
    if (target.role)
      return target.name
        ? `${scope}.getByRole(${literal(target.role)}, { name: ${literal(target.name)}, exact: true })`
        : `${scope}.getByRole(${literal(target.role)})`;
    if (target.label)
      return `${scope}.getByLabel(${literal(target.label)}, { exact: true })`;
    return `${scope}.getByText(${literal(target.text ?? "")}, { exact: true })`;
  };
  return target.within
    ? locate(
        `page.locator(${literal(CONTAINERS)}).filter({ hasText: ${literal(target.within)} }).filter({ has: ${locate("page")} }).last()`,
      )
    : locate("page");
}

function statement(step: RecordedStep): string {
  switch (step.kind) {
    case "open":
      return `await page.goto(${literal(step.url)});`;
    case "secret":
      return `await ${locator(step.target)}.fill(process.env.${step.variable} ?? "");`;
    case "expect":
      return `await expect(${locator(step.target)}).toBeVisible();`;
    case "act": {
      const method = { select: "selectOption" }[step.action as "select"];
      const value = step.value === undefined ? "" : literal(step.value);
      return `await ${locator(step.target)}.${method ?? step.action}(${value});`;
    }
  }
}

/** Addresses stay relative, so the test runs wherever `baseURL` points. */
export function playwrightTest(
  title: string,
  steps: readonly RecordedStep[],
): string {
  return `import { expect, test } from "@playwright/test";

test(${literal(title)}, async ({ page }) => {
${steps.map((step) => `  ${statement(step)}`).join("\n")}
});
`;
}
