import type { QaCheck, QaFinding, QaRegression } from "@software-factory/core";
import axe from "axe-core";
import { spawnSync } from "node:child_process";
import type { Locator, Page } from "playwright-core";
import { crawl } from "./crawl";
import { matchesSchema } from "./json-schema";
import { addressOf, observe, pretendControls } from "./observer";
import { type Operation, PHONE, replay } from "./replay";
import { openSession, type Session, type SessionOptions } from "./session";

const WCAG = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
const BUTTONS =
  "button:enabled, input[type=submit]:enabled, input[type=button]:enabled, [role=button]:not([aria-disabled=true])";
const MAX_BUTTONS = 25;

export interface AuditOptions extends SessionOptions {
  /** Where the application begins; the rest is found by its links. */
  starts: readonly string[];
  checks: readonly QaCheck[];
  /** The project's own commands, by the name that a check cites. */
  commands?: Record<string, string>;
  /** Where the commands run, and what they receive besides this process's. */
  directory?: string;
  environment?: Record<string, string>;
  /** Paths that once failed and must go on working. */
  regressions?: readonly QaRegression[];
  /**
   * Whether every button may be pressed to see if it answers. Only a
   * disposable application may be used like that.
   */
  disposable: boolean;
}

export interface Audit {
  findings: QaFinding[];
  /** Pages that were looked at. */
  pages: string[];
  /** Checks of the Spec that passed. */
  passed: string[];
}

type Finding = Omit<QaFinding, "id" | "repeated">;
const idOf = ({ kind, address, detail }: Finding) =>
  `${kind}:${address}:${detail}`;

async function inspect(
  session: Session,
  page: Page,
  url: string,
  from: string | null,
): Promise<Finding[]> {
  const address = addressOf(url);
  const found: Finding[] = [];
  const add = (kind: string, detail: string, blocking = true) =>
    found.push({ kind, address, detail, blocking });
  const observer = observe(session, { context: page.context(), page });
  await session.goto(page, url);
  await observer.settle();
  for (const { kind, detail } of observer.take())
    add(kind, from === null ? detail : `${detail} (link em ${from})`);
  for (const { kind, detail } of observer.events)
    // The browser repeats there what the network already told.
    if (kind === "console" && !detail.startsWith("Failed to load resource"))
      add("console-error", detail);
  // What a server shows for a missing page is not the application's page.
  if (found.some(({ kind }) => kind === "failed-request")) return found;

  for (const label of await pretendControls(page))
    // A machine does not know whether it does anything, so it only advises.
    add("no-semantics", session.clean(`parece um controle: "${label}"`), false);

  // `evaluate` runs outside the page's content security policy.
  await page.evaluate(axe.source);
  const violations = await page.evaluate(async (tags) => {
    const { violations } = await (
      window as unknown as { axe: typeof import("axe-core") }
    ).axe.run(document, {
      runOnly: { type: "tag", values: tags },
      resultTypes: ["violations"],
    });
    return violations.map(({ id, impact, help, nodes }) => ({
      id,
      impact,
      help,
      html: nodes[0]!.html,
      times: nodes.length,
    }));
  }, WCAG);
  for (const { id, impact, help, html, times } of violations)
    add(
      `wcag:${id}`,
      session.clean(`${help} (${times}×): ${html.slice(0, 160)}`),
      impact === "critical" || impact === "serious",
    );
  return found;
}

/** What someone in a hurry would type, by the type of the field. */
const TYPED: Record<string, string> = {
  email: "ana@example.test",
  tel: "11 5555-0199",
  number: "1",
  date: "2030-01-15",
  url: "https://example.test",
};

/**
 * Writes in the text fields of a form and leaves the rest as it was, which is
 * how a person finds out what else is required. A form with a password is a
 * sign-in, where a made-up value could lock an account.
 */
async function fillHastily(button: Locator): Promise<boolean> {
  const form = button.locator("xpath=ancestor::form[1]");
  if ((await form.count()) === 0) return false;
  if ((await form.locator("input[type=password]").count()) > 0) return false;
  const fields = form
    .locator(
      "textarea, input:not([type]), input[type=text], input[type=search], input[type=email], input[type=tel], input[type=number], input[type=date], input[type=url]",
    )
    .filter({ visible: true });
  const count = await fields.count();
  for (let index = 0; index < count; index++) {
    const field = fields.nth(index);
    if (!(await field.isEditable())) continue;
    const type = (await field.getAttribute("type")) ?? "text";
    const numeric = (await field.getAttribute("inputmode")) === "numeric";
    await field.fill(TYPED[type] ?? (numeric ? "1" : "Teste"));
  }
  return count > 0;
}

/** Presses each button from a clean profile and looks for an answer. */
async function press(session: Session, url: string): Promise<Finding[]> {
  const address = addressOf(url);
  const found: Finding[] = [];
  /** Returns whether the page has this button, and whether in a form. */
  const tryButton = async (index: number, hastily: boolean) => {
    const open = await session.newPage();
    try {
      const observer = observe(session, open);
      await session.goto(open.page, url);
      await observer.settle();
      const buttons = open.page.locator(BUTTONS).filter({ visible: true });
      if (index >= (await buttons.count())) return null;
      const button = buttons.nth(index);
      const inForm = await button.evaluate(
        (node) => node.closest("form") !== null,
      );
      if (hastily && !(await fillHastily(button))) return { inForm };
      const name =
        /"((?:[^"\\]|\\.)*)"/.exec(await button.ariaSnapshot())?.[1] ??
        "sem nome";
      const { signals } = await observer.during(
        button,
        `botão "${session.clean(name)}"`,
        true,
        () => button.click(),
      );
      for (const { kind, detail } of signals)
        // Nothing has to exist for a value that was made up.
        if (!hastily || !/ (404|410)$/.test(detail))
          found.push({
            kind,
            address,
            detail: hastily ? `${detail} (só com os campos de texto)` : detail,
            blocking: true,
          });
      return { inForm };
    } finally {
      await open.context.close();
    }
  };
  for (let index = 0; index < MAX_BUTTONS; index++) {
    const button = await tryButton(index, false);
    if (!button) break;
    if (button.inForm) await tryButton(index, true);
  }
  return found;
}

/** Everything a machine can decide alone, before any agent takes part. */
export async function runAudit(options: AuditOptions): Promise<Audit> {
  const session = await openSession(options);
  const findings = new Map<string, QaFinding>();
  const pages: string[] = [];
  const passed: string[] = [];
  /** Looks twice, because what does not repeat needs another answer. */
  const twice = async (look: () => Promise<Finding[]>) => {
    const first = await look();
    if (first.length === 0) return first;
    const again = new Set((await look()).map(idOf));
    for (const finding of first) {
      const id = idOf(finding);
      if (!findings.get(id)?.repeated)
        findings.set(id, { ...finding, id, repeated: again.has(id) });
    }
    return first;
  };
  try {
    await crawl(session, options.starts, undefined, async (page, url, from) => {
      pages.push(addressOf(url));
      const inFresh = async (look: (page: Page) => Promise<Finding[]>) => {
        const open = await session.newPage();
        try {
          return await look(open.page);
        } finally {
          await open.context.close();
        }
      };
      const seen = await twice(() =>
        inFresh((fresh) => inspect(session, fresh, url, from)),
      );
      if (seen.some(({ kind }) => kind === "failed-request")) return;
      if (options.disposable) await twice(() => press(session, url));
      await twice(async () => {
        const phone = await session.newPage(PHONE);
        try {
          await session.goto(phone.page, url);
          const hidden = await phone.page.evaluate(
            // A phone zooms out to fit, so its own width is the measure.
            (width) => document.documentElement.scrollWidth - width,
            PHONE.viewportWidth,
          );
          return hidden > 1
            ? [
                {
                  kind: "cut-on-phone",
                  address: addressOf(url),
                  detail: `${hidden} px ficam fora da tela do celular`,
                  blocking: true,
                },
              ]
            : [];
        } finally {
          await phone.context.close();
        }
      });
      // The crawler reads the links of this page.
      await session.goto(page, url);
    });
    for (const check of options.checks) {
      let failed = false;
      await twice(async () => {
        const problem =
          check.kind === "http"
            ? await askHttp(options.baseUrl, check)
            : runCommand(options, check);
        failed ||= problem !== null;
        return problem === null
          ? []
          : [
              {
                kind: "contract",
                address:
                  check.kind === "http"
                    ? `${check.method} ${check.path}`
                    : check.command,
                detail: `${check.id}: ${session.clean(problem)}`,
                blocking: true,
              },
            ];
      });
      if (!failed) passed.push(check.id);
    }
    for (const { intention, steps } of options.disposable
      ? (options.regressions ?? [])
      : [])
      await twice(async () =>
        (await replay(session, intention, steps as Operation[]))
          ? []
          : [
              {
                kind: "regression",
                address: intention.start,
                detail: `voltou a falhar: ${intention.goal}`,
                blocking: true,
              },
            ],
      );
    return {
      findings: [...findings.values()],
      pages: [...new Set(pages)],
      passed,
    };
  } finally {
    await session.close();
  }
}

function runCommand(
  { commands = {}, directory, environment }: AuditOptions,
  check: Extract<QaCheck, { kind: "command" }>,
): string | null {
  const command = Object.hasOwn(commands, check.command)
    ? commands[check.command]
    : undefined;
  if (!command) return "o projeto não declara este comando em policy.qa";
  const ended = spawnSync("sh", ["-c", command], {
    cwd: directory,
    env: { ...process.env, ...environment },
    encoding: "utf8",
    timeout: 60_000,
    maxBuffer: 10_000_000,
  });
  if (ended.status !== check.exitCode)
    return `terminou com ${ended.status ?? ended.signal}, a Spec prevê ${check.exitCode}`;
  return check.contains === null ||
    `${ended.stdout}${ended.stderr}`.includes(check.contains)
    ? null
    : `a saída não contém "${check.contains}"`;
}

async function askHttp(
  baseUrl: string,
  check: Extract<QaCheck, { kind: "http" }>,
): Promise<string | null> {
  try {
    const response = await fetch(new URL(check.path, baseUrl), {
      method: check.method,
      redirect: "manual",
      signal: AbortSignal.timeout(15_000),
      ...(check.body === null
        ? {}
        : {
            body: JSON.stringify(check.body),
            headers: { "content-type": "application/json" },
          }),
    });
    if (response.status !== check.status)
      return `respondeu ${response.status}, a Spec prevê ${check.status}`;
    if (!check.schema) return null;
    const body: unknown = await response.json().catch(() => undefined);
    return body === undefined
      ? "a resposta não é JSON"
      : matchesSchema(body, check.schema);
  } catch (error) {
    return `sem resposta: ${error instanceof Error ? error.message : error}`;
  }
}
