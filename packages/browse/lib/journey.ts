import type {
  QaIntention,
  QaSignal,
  QaStep,
  QaTrail,
} from "@software-factory/core";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Locator, Page } from "playwright-core";
import { crawlControls, existsIn } from "./crawl";
import { film } from "./film";
import {
  addressOf,
  indistinct,
  observe,
  pretendControls,
  unnamedControls,
} from "./observer";
import { playwrightTest, type RecordedStep } from "./playwright-test";
import {
  attachFile,
  type Operation,
  type PageAction,
  perform,
  PHONE,
  replay,
  shorten,
  showsResult,
  type UploadKind,
} from "./replay";
import {
  type BrowseTarget,
  find,
  isPassword,
  openSession,
  type SecretUse,
  type SessionOptions,
} from "./session";

const MAX_STEPS = 60;
const MAX_REVISITS = 5;
export interface JourneyOptions extends SessionOptions {
  intention: QaIntention;
  /** Where the evidence goes. */
  directory: string;
  /**
   * Whether the application may be used again from zero, to look for a
   * shorter path. Only a disposable one may.
   */
  disposable: boolean;
}

/** One attempt of one agent to achieve one intention. */
export interface Journey {
  read(): Promise<string>;
  /** The screen as a PNG, with secrets covered. */
  look(): Promise<Buffer>;
  act(
    action: PageAction,
    target: BrowseTarget,
    value?: string,
    position?: number,
  ): Promise<string>;
  upload(kind: UploadKind, target: BrowseTarget): Promise<string>;
  useSecret(input: SecretUse): Promise<string>;
  back(): Promise<string>;
  /** Goes to an address as if typed, which counts as a workaround. */
  goTo(address: string): Promise<string>;
  giveUp(lookedFor: readonly string[], reason: string): Promise<string>;
  /** Whether the result appeared or the agent gave up. */
  ended(): boolean;
  /** Ends the journey and writes the evidence. */
  finish(): Promise<QaTrail>;
}

/** Whether a person would expect the page to answer. */
const ANSWERED: Record<PageAction, (value?: string) => boolean> = {
  click: () => true,
  check: () => true,
  select: () => true,
  fill: () => false,
  // Any other key only moves the focus or writes.
  press: (value) => value === "Enter" || value === " " || value === "Space",
};

const nameOf = ({ role, name, label, text, within }: BrowseTarget) =>
  `${role ? `${role} ${name ? `"${name}"` : "sem nome"}` : `"${label ?? text}"`}${within ? ` em "${within}"` : ""}`;

/**
 * Lets an agent use the application as a person would. The browser records
 * the trail and decides when the result was reached; the agent's opinion is
 * not evidence.
 */
export async function openJourney(options: JourneyOptions): Promise<Journey> {
  const { intention, directory } = options;
  const session = await openSession(options);
  mkdirSync(directory, { recursive: true });
  const began = Date.now();
  const device = intention.phone ? PHONE : undefined;
  const start = new URL(intention.start, options.baseUrl).href;
  const steps: QaStep[] = [];
  const operations: Operation[] = [];
  const trees: string[] = [];
  const values = new Map<string, string>();
  const nameless = new Set<string>();
  const visited: string[] = [start];
  /** Seen while a page loaded, before the action that comes next. */
  const pendingSignals: QaSignal[] = [];
  let replayable = true;
  let outcome: QaTrail["outcome"] = "unfinished";
  let missed: QaTrail["missed"] = null;

  const open = await session.newPage(device);
  const observer = observe(session, open);
  const page = () => observer.page();

  const picture = async () =>
    page().screenshot({
      mask: await session.showing(page()),
      maskColor: "#222",
      animations: "disabled",
    });
  const photograph = async () => {
    const file = `passo-${String(steps.length).padStart(2, "0")}.png`;
    writeFileSync(path.join(directory, file), await picture(), { mode: 0o600 });
    return file;
  };
  const record = async (
    action: string,
    target: string,
    signals: QaSignal[],
    snapshot: string,
  ) => {
    steps.push({
      action,
      target: session.clean(target),
      address: addressOf(page().url()),
      signals: signals.map(({ kind, detail }) => ({
        kind,
        detail: session.clean(detail),
      })),
      picture: null,
      at: Date.now() - began,
    });
    visited.push(page().url());
    steps.at(-1)!.picture = await photograph().catch(() => null);
    trees.push(session.clean(snapshot));
    if (unnamedControls(snapshot).length > 0)
      nameless.add(addressOf(page().url()));
  };
  const reply = async (extra: readonly string[] = []) => {
    if (await showsResult(page(), intention)) {
      outcome = "reached";
      return "O resultado da intenção apareceu. A jornada terminou: não faça mais nada.";
    }
    // A person sees where a link says it goes, not its address.
    const seen = (await session.describe(page())).replace(
      /^ *- \/url: .*\n/gm,
      "",
    );
    // Without this, an agent that sees something final just stops talking.
    return [
      ...extra,
      seen,
      "A jornada continua aberta. Se a tela não permite cumprir o objetivo, use give_up.",
    ].join("\n");
  };
  /** The longer text that has the expected one inside, if the screen has it. */
  const partOf = async (): Promise<QaTrail["partial"]> => {
    for (const { text } of intention.result) {
      if (!text || (await showsResult(page(), { result: [{ text }] })))
        continue;
      const holder = page().getByText(text).filter({ visible: true }).first();
      const shown = await holder.innerText({ timeout: 1_000 }).catch(() => "");
      if (shown)
        return {
          expected: text,
          shown: session.clean(shown.replace(/\s+/g, " ")).slice(0, 200),
        };
    }
    return null;
  };
  const going = () => {
    if (outcome !== "unfinished") throw new Error("a jornada já terminou");
    if (steps.length >= MAX_STEPS)
      throw new Error("limite de ações atingido; use give_up");
  };

  /** The one element that was meant, and whether its name alone was enough. */
  const resolve = async (target: BrowseTarget, position?: number) => {
    const matches = find(page(), target).filter({ visible: true });
    const count = await matches.count();
    if (count === 0)
      throw new Error(`não há elemento visível para ${nameOf(target)}`);
    if (count > 1 && position === undefined)
      throw new Error(
        `há ${count} elementos iguais para ${nameOf(target)}. Diga em within um texto do mesmo item ou região; se nada os distingue, use position (de 1 a ${count})`,
      );
    const element = count > 1 ? matches.nth(position! - 1) : matches;
    const signals: QaSignal[] = [];
    const at = addressOf(page().url());
    // Asking for any button is vague of the agent, not of the page.
    if (
      count > 1 &&
      (target.name || target.label || target.text) &&
      (await indistinct(matches))
    )
      signals.push({
        kind: "ambiguous-label",
        detail: `${at}: ${count} elementos ${nameOf(target)}`,
      });
    if (
      target.role &&
      !target.name &&
      unnamedControls(await element.ariaSnapshot()).length > 0
    )
      signals.push({
        kind: "unnamed-control",
        detail: `${at}: ${target.role}`,
      });
    return { element, signals };
  };

  /** Whether what the agent did had worked without the page saying so. */
  const appearsOnReload = async () => {
    const seen = new Set<string>();
    for (const url of [...visited].reverse()) {
      if (seen.has(url) || seen.size === MAX_REVISITS) continue;
      seen.add(url);
      try {
        await session.goto(page(), url);
        await observer.settle();
        if (await showsResult(page(), intention)) return true;
      } catch {
        // The address only existed as the answer to a form.
      }
    }
    return false;
  };

  /** What the screen where the agent stopped has that would stop a person. */
  const obstacles = async (words: readonly string[]): Promise<QaSignal[]> => {
    const at = addressOf(page().url());
    const { snapshot } = await observer.settle();
    const names = snapshot.match(/(?<=^\s*- )(button|link) "[^"\\]+"/gm) ?? [];
    const found: QaSignal[] = [];
    for (const control of new Set(names)) {
      const [, role, name] = /^(\w+) "(.*)"$/.exec(control)!;
      const matches = find(page(), { role: role!, name: name! }).filter({
        visible: true,
      });
      const count = await matches.count();
      if (count > 1 && (await indistinct(matches)))
        found.push({
          kind: "ambiguous-label",
          detail: `${at}: ${count} elementos ${control}`,
        });
    }
    for (const label of await pretendControls(page()))
      if (existsIn([label], words) !== false)
        found.push({ kind: "no-semantics", detail: `${at}: "${label}"` });
    return found;
  };

  try {
    await session.goto(open.page, start);
    const { snapshot } = await observer.settle();
    if (await showsResult(open.page, intention))
      throw new Error(
        "o resultado esperado já aparece antes de qualquer ação; a intenção não prova nada",
      );
    const arrival = observer.take();
    trees.push(session.clean(snapshot));
    if (unnamedControls(snapshot).length > 0)
      nameless.add(addressOf(open.page.url()));
    await photograph();
    // What broke while the first page loaded belongs to the first step.
    pendingSignals.push(...arrival);
  } catch (error) {
    await session.close();
    throw error;
  }

  return {
    read: () => reply(),
    look: picture,
    ended: () => outcome !== "unfinished",
    async act(action, target, value, position) {
      going();
      const { element, signals } = await resolve(target, position);
      const name = nameOf(target);
      if (action !== "press" && (await element.isDisabled())) {
        const at = addressOf(page().url());
        await record(
          action,
          name,
          [
            ...pendingSignals.splice(0),
            ...signals,
            { kind: "disabled-control", detail: `${at}: ${name}` },
          ],
          "",
        );
        return `${name} está desabilitado. Nada aconteceu.`;
      }
      let step: RecordedStep = {
        kind: "act",
        action,
        target,
        ...(value === undefined ? {} : { value }),
      };
      if (action === "fill" && value && (await isPassword(element))) {
        const variable = `E2E_PASSWORD_${values.size + 1}`;
        values.set(variable, value);
        session.learn([value]);
        step = { kind: "secret", target, variable };
      }
      const seen = await observer.during(element, name, action !== "fill", () =>
        perform(element, action, value, device),
      );
      operations.push({
        kind: "step",
        step,
        ...(position === undefined ? {} : { position }),
      });
      await record(
        action,
        name,
        [...pendingSignals.splice(0), ...signals, ...seen.signals],
        seen.snapshot,
      );
      return reply([
        ...seen.dialogs.map((text) => `A página avisou: ${text}`),
        ...(!ANSWERED[action](value) || seen.responded
          ? []
          : ["Nada visível mudou depois desta ação."]),
      ]);
    },
    async upload(kind, target) {
      going();
      const element = find(page(), target);
      const seen = await observer.during(null, nameOf(target), false, () =>
        attachFile(element, kind),
      );
      operations.push({ kind: "upload", target, file: kind });
      await record(
        `anexar ${kind}`,
        nameOf(target),
        seen.signals,
        seen.snapshot,
      );
      return reply();
    },
    async useSecret(input) {
      going();
      const used = await session.useSecret(
        { context: open.context, page: page() },
        input,
      );
      if (used) {
        const { target, variable, value } = used;
        values.set(variable, value);
        operations.push({
          kind: "step",
          step: { kind: "secret", target, variable },
        });
      } else replayable = false;
      const { snapshot } = await observer.settle();
      await record(
        "usar conta de teste",
        input.target ? nameOf(input.target) : input.name,
        observer.take(),
        snapshot,
      );
      return reply();
    },
    async back() {
      going();
      await page().goBack();
      operations.push({ kind: "back" });
      const { snapshot } = await observer.settle();
      await record("voltar", "navegador", observer.take(), snapshot);
      return reply();
    },
    async goTo(address) {
      going();
      const url = new URL(address, options.baseUrl);
      await session.goto(page(), url.href);
      operations.push({ kind: "goto", address: url.href });
      const { snapshot } = await observer.settle();
      await record(
        "digitar endereço",
        addressOf(url.href),
        [
          ...observer.take(),
          {
            kind: "workaround",
            detail: `abriu ${addressOf(url.href)} pelo endereço`,
          },
        ],
        snapshot,
      );
      return reply();
    },
    async giveUp(lookedFor, reason) {
      going();
      const words = lookedFor.map((word) => word.trim()).filter(Boolean);
      if (words.length === 0 || !reason.trim())
        throw new Error("diga o que procurou e por que parou");
      const inTheWay = await obstacles(words).catch(() => []);
      const controls = await crawlControls(session, [start], device).catch(
        () => null,
      );
      missed = {
        lookedFor: words.join(" / "),
        reason: session.clean(reason).slice(0, 1_000),
        existsSomewhere: controls && existsIn(controls, words),
        appearsOnReload: await appearsOnReload(),
      };
      await record(
        "desistir",
        words.join(" / "),
        [
          ...pendingSignals.splice(0),
          ...inTheWay,
          ...[...nameless].map(
            (at): QaSignal => ({
              kind: "unnamed-control",
              detail: `${at}: há controle sem nome`,
            }),
          ),
        ],
        "",
      );
      outcome = "gave-up";
      return "Registrado. A jornada terminou.";
    },
    async finish() {
      try {
        const allowed = intention.path.length + intention.maxDeviations;
        const best =
          outcome !== "reached"
            ? null
            : operations.length <= allowed
              ? operations
              : replayable && options.disposable
                ? await shorten(operations, (sequence) =>
                    replay(session, intention, sequence, values),
                  )
                : null;
        const trail: QaTrail = {
          outcome,
          steps,
          shortest: best?.length ?? null,
          missed,
          partial: outcome === "reached" ? null : await partOf(),
        };
        const write = (file: string, content: string) =>
          writeFileSync(path.join(directory, file), content, { mode: 0o600 });
        write("trilha.json", `${JSON.stringify(trail, null, 2)}\n`);
        // A path that needs a secret cannot be repeated from a file.
        if (best && replayable && values.size === 0)
          write("repeticao.json", `${JSON.stringify(best, null, 2)}\n`);
        write(
          "arvore.yaml",
          trees.map((tree, index) => `# passo ${index}\n${tree}`).join("\n\n"),
        );
        write(
          "console-e-rede.json",
          `${JSON.stringify(observer.events, null, 2)}\n`,
        );
        const repeatable = operations.flatMap((operation) =>
          operation.kind === "step" && operation.position === undefined
            ? [operation.step]
            : [],
        );
        if (
          outcome === "reached" &&
          replayable &&
          repeatable.length === operations.length
        )
          write(
            `${intention.id}.spec.ts`,
            session.clean(
              playwrightTest(intention.goal, [
                { kind: "open", url: intention.start },
                ...repeatable,
                ...intention.result.map(
                  (target): RecordedStep => ({ kind: "expect", target }),
                ),
              ]),
            ),
          );
        await film(session, directory, [
          { file: "passo-00.png", caption: `Início: ${intention.goal}` },
          ...steps.flatMap(({ picture, action, target }, index) =>
            picture
              ? [
                  {
                    file: picture,
                    caption: `${index + 1}. ${action} ${target}`,
                  },
                ]
              : [],
          ),
        ]).catch(() => undefined);
        return trail;
      } finally {
        await session.close();
      }
    },
  };
}
