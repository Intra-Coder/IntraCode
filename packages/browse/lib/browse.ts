import {
  type VisualCaptureContract,
  type VisualCaptureScenario,
} from "@software-factory/core";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "playwright-core";
import { playwrightTest, type RecordedStep } from "./playwright-test";
import type { PageAction } from "./replay";
import {
  type BrowseTarget,
  find,
  isPassword,
  type OpenPage,
  openSession,
  type SecretUse,
  type SessionOptions,
} from "./session";

const SCENARIO_STEP_SEPARATOR = " → ";

export interface BrowseOptions extends SessionOptions {
  /** Where the Run's required captures go. */
  capture?: { contract: VisualCaptureContract; directory: string };
  /** Where a write Task may save tests. */
  tests?: { directory: string };
}

export interface Browse {
  /** Starts over with a clean profile, in the scenario's device if given. */
  open(address: string, scenario?: string): Promise<string>;
  read(): Promise<string>;
  act(
    action: PageAction,
    target: BrowseTarget,
    value?: string,
  ): Promise<string>;
  /**
   * Uses a granted secret on the page: fills one field, attaches a
   * certificate or adds session cookies. The value is never returned.
   */
  useSecret(input: SecretUse): Promise<string>;
  /** Confirms that something is visible; a saved test needs at least one. */
  expect(target: BrowseTarget): Promise<string>;
  capture(observedResult: string): Promise<string>;
  /** Repeats every step from a clean profile and only then writes the test. */
  saveTest(title: string): Promise<string>;
  close(): Promise<void>;
}

/** One browser for one Run, which sees only the project's origins. */
export async function openBrowse(options: BrowseOptions): Promise<Browse> {
  const session = await openSession(options);
  const { newPage, goto, clean, learn } = session;
  let current: OpenPage | null = null;
  let scenario: VisualCaptureScenario | null = null;
  let steps: RecordedStep[] = [];
  /** Whether a test can repeat the steps without the vault. */
  let replayable = true;

  const page = () => {
    if (!current) throw new Error("open a page first");
    return current.page;
  };
  const describe = () => session.describe(page());

  const perform = async (on: Page, step: RecordedStep, secret?: string) => {
    if (step.kind === "open") return goto(on, step.url);
    const element = find(on, step.target);
    if (step.kind === "expect") return element.waitFor({ state: "visible" });
    if (step.kind === "secret") return element.fill(secret ?? "");
    switch (step.action) {
      case "click":
        return element.click();
      case "check":
        return element.check();
      case "fill":
        return element.fill(step.value ?? "");
      case "press":
        return element.press(step.value ?? "");
      case "select":
        await element.selectOption(step.value ?? "");
    }
  };
  const passwords = new Map<string, string>();

  return {
    async open(address, name) {
      const found = options.capture?.contract.scenarios.find(
        (entry) => entry.scenario === name,
      );
      if (name && !found)
        throw new Error(`unknown scenario ${name} in the capture contract`);
      await current?.context.close();
      scenario = found ?? null;
      const url = new URL(address, options.baseUrl);
      const relative =
        url.origin === new URL(options.baseUrl).origin
          ? `${url.pathname}${url.search}${url.hash}`
          : url.href;
      current = await newPage(found?.device);
      steps = [{ kind: "open", url: relative }];
      replayable = true;
      await goto(current.page, url.href);
      return describe();
    },
    read: describe,
    async act(action, target, value) {
      const element = find(page(), target);
      let step: RecordedStep = {
        kind: "act",
        action,
        target,
        ...(value === undefined ? {} : { value }),
      };
      if (action === "fill" && value && (await isPassword(element))) {
        const variable = `E2E_PASSWORD_${passwords.size + 1}`;
        passwords.set(variable, value);
        learn([value]);
        step = { kind: "secret", target, variable };
      }
      await perform(page(), step, value);
      steps.push(step);
      return describe();
    },
    async useSecret(input) {
      page();
      const used = await session.useSecret(current!, input);
      if (used) {
        const { target, variable, value } = used;
        passwords.set(variable, value);
        steps.push({ kind: "secret", target, variable });
      } else replayable = false;
      return describe();
    },
    async expect(target) {
      const step: RecordedStep = { kind: "expect", target };
      await perform(page(), step);
      steps.push(step);
      return "visível";
    },
    async capture(observedResult) {
      if (!options.capture || !scenario)
        throw new Error("open a page with a scenario of the capture contract");
      const { directory } = options.capture;
      const { device } = scenario;
      const file =
        `${scenario.scenario}-${device.name}-${device.viewportWidth}x${device.viewportHeight}`
          .replace(/[^\w-]+/g, "-")
          .concat(".png");
      await page().screenshot({
        path: path.join(directory, file),
        mask: await session.showing(page()),
        maskColor: "#222",
      });
      const manifestPath = path.join(directory, "manifest.json");
      const manifest = existsSync(manifestPath)
        ? (JSON.parse(readFileSync(manifestPath, "utf8")) as {
            captures: { file: string }[];
          })
        : { captures: [] };
      writeFileSync(
        manifestPath,
        `${JSON.stringify(
          {
            version: 1,
            captures: [
              ...manifest.captures.filter((entry) => entry.file !== file),
              {
                file,
                metadata: {
                  scenario: scenario.scenario,
                  device,
                  steps: scenario.steps,
                  expectedResult: scenario.expectedResult,
                  observedResult: clean(observedResult),
                },
              },
            ],
          },
          null,
          2,
        )}\n`,
        { mode: 0o600 },
      );
      return `Captura gravada para ${scenario.scenario} (passos do contrato: ${scenario.steps.join(SCENARIO_STEP_SEPARATOR)}).`;
    },
    async saveTest(title) {
      if (!options.tests) throw new Error("this Run may not save tests");
      const slug = title
        .normalize("NFD")
        .replace(/[^\w\s-]/g, "")
        .trim()
        .replace(/[\s_-]+/g, "-")
        .toLowerCase();
      if (!slug) throw new Error("the test needs a title");
      if (!steps.some((step) => step.kind === "expect"))
        throw new Error("confirm at least one visible result with expect");
      if (!replayable)
        throw new Error(
          "um teste não consegue repetir cookies, códigos de duas etapas nem certificados",
        );
      const replay = await newPage();
      try {
        for (const step of steps)
          await perform(
            replay.page,
            step.kind === "open"
              ? { ...step, url: new URL(step.url, options.baseUrl).href }
              : step,
            step.kind === "secret" ? passwords.get(step.variable) : undefined,
          );
      } finally {
        await replay.context.close();
      }
      mkdirSync(options.tests.directory, { recursive: true });
      const file = path.join(options.tests.directory, `${slug}.spec.ts`);
      // `wx` refuses to replace a test that somebody already wrote.
      writeFileSync(file, clean(playwrightTest(title, steps)), { flag: "wx" });
      return `Teste gravado em ${file}. Os passos foram repetidos do zero e passaram.`;
    },
    close: session.close,
  };
}
