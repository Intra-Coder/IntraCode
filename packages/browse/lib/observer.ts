import type { QaSignal } from "@software-factory/core";
import type {
  ConsoleMessage,
  Locator,
  Page,
  Request,
  Response,
} from "playwright-core";
import type { OpenPage, Session } from "./session";

const SETTLE = { poll: 100, least: 300, silence: 1_000, most: 6_000 };
/** Hides what only says where the keyboard or the mouse is. */
const NEUTRAL =
  "*:focus, *:focus-visible { outline: none !important; box-shadow: none !important; }";
const CONTROL =
  "a[href], button, input, select, textarea, label, summary, [contenteditable], [role=button], [role=link], [role=menuitem], [role=tab], [role=option], [role=checkbox], [role=radio], [role=switch]";
/** Says that something failed, and neither what nor how to go on. */
const GENERIC_ERROR =
  /^((ops|oops|ah não)[!,.…]*\s*)?(algo (deu|saiu) errado|ocorreu um erro( inesperado| interno)?|houve um erro|erro( inesperado| interno| desconhecido)?|falha( na operação)?|something went wrong|an? (unexpected )?error (has )?occurred|(unknown |unexpected )?error|erro ao processar( (a|sua) solicitação)?)([.!…]*\s*(por favor,? )?(tente novamente|tente de novo|(please )?try again)( mais tarde| later)?)?[.!…]*$/i;

/** The screen that a hash names in an application that routes by it. */
export const hashRoute = (hash: string) => /^#!?\/[^?]*/.exec(hash)?.[0] ?? "";

/** One address for all records of a kind, so that two executions compare. */
export function addressOf(url: string): string {
  const { pathname, hash } = new URL(url);
  return (
    `${pathname}${hashRoute(hash)}`
      .split("/")
      .map((part) =>
        /^\d+$/.test(part) || /^[0-9a-f-]{16,}$/i.test(part) ? "#" : part,
      )
      .join("/") || "/"
  );
}

/** The text a snapshot line shows, without its role and states. */
const textOf = (line: string) => {
  const content = line.trim().replace(/^- /, "");
  const quoted = /^[\w-]+ "((?:[^"\\]|\\.)*)"/.exec(content)?.[1];
  return (
    quoted ??
    content
      .replace(/^(\/\w+|[\w-]+)( \[[^\]]*\])*:\s*/, "")
      .replace(/^"|"$/g, "")
  );
};

/** Controls that a person who cannot see the page would find without a name. */
export const unnamedControls = (snapshot: string): string[] =>
  snapshot
    .split("\n")
    .map((line) => line.trim())
    .flatMap(
      (line) =>
        /^- (button|link|textbox|checkbox|radio|combobox|switch|slider)(?= \[|:|$)(?! ")/.exec(
          line,
        )?.[1] ?? [],
    );

/**
 * Whether nothing around these controls tells one from the other. A person
 * who sees two equal buttons, each in the item it belongs to, is not lost.
 */
export const indistinct = (matches: Locator): Promise<boolean> =>
  matches.evaluateAll((nodes) => {
    const surroundings = nodes.map((node) => {
      let holder: Element = node;
      while (
        holder.parentElement &&
        !nodes.some(
          (other) => other !== node && holder.parentElement!.contains(other),
        )
      )
        holder = holder.parentElement;
      return (holder as HTMLElement).innerText.replace(/\s+/g, " ").trim();
    });
    // Two links to one place are one choice.
    const places = new Set(
      nodes.map((node) => (node as HTMLAnchorElement).href ?? "button"),
    );
    if (places.size === 1 && !places.has("button")) return false;
    return new Set(surroundings).size < nodes.length;
  });

/** Texts that look like controls to the eye and are none to a keyboard. */
export const pretendControls = (page: Page): Promise<string[]> =>
  page.evaluate(
    (control) =>
      [...document.querySelectorAll<HTMLElement>("body *")]
        .filter(
          (node) =>
            getComputedStyle(node).cursor === "pointer" &&
            getComputedStyle(node.parentElement!).cursor !== "pointer" &&
            !node.closest(control) &&
            !node.querySelector(control) &&
            node.checkVisibility(),
        )
        .map((node) => node.innerText.replace(/\s+/g, " ").trim())
        .filter((text) => text.length > 0 && text.length <= 80),
    CONTROL,
  );

export interface Observation {
  signals: QaSignal[];
  /** Something a person can perceive changed. */
  responded: boolean;
  snapshot: string;
  /** What the page asked in a dialog, which the session accepted. */
  dialogs: string[];
}

export interface PageEvent {
  kind: "console" | "network" | "page-error" | "dialog";
  detail: string;
  address: string;
}

/** Records what a page does around each action, without asking an agent. */
export function observe(session: Session, open: OpenPage) {
  let page = open.page;
  const events: PageEvent[] = [];
  let signals: QaSignal[] = [];
  const pending = new Set<Request>();
  let navigated = false;
  const note = (kind: PageEvent["kind"], detail: string) => {
    let address = "/";
    try {
      address = addressOf(page.url());
    } catch {
      // The page has no address yet.
    }
    events.push({ kind, detail: session.clean(detail).slice(0, 500), address });
  };
  const attach = (on: Page) => {
    page = on;
    on.on("request", (request) => {
      // A live connection never finishes, and nobody waits for it.
      if (request.resourceType() !== "eventsource") pending.add(request);
    });
    on.on("requestfinished", (request) => void pending.delete(request));
    on.on("requestfailed", (request: Request) => {
      pending.delete(request);
      // A navigation cancels what the previous page was still loading.
      if (request.failure()?.errorText !== "net::ERR_ABORTED")
        note("network", `${request.method()} ${request.url()} sem resposta`);
    });
    on.on("response", (response: Response) => {
      const status = response.status();
      const request = response.request();
      // The same connection, opened by fetch.
      if (/^text\/event-stream/.test(response.headers()["content-type"] ?? ""))
        pending.delete(request);
      if (status < 400) return;
      const type = request.resourceType();
      note("network", `${request.method()} ${response.url()} ${status}`);
      if (
        status >= 500 ||
        ([404, 410].includes(status) &&
          ["document", "script", "stylesheet", "xhr", "fetch"].includes(type))
      )
        signals.push({
          kind: "failed-request",
          detail: `${request.method()} ${addressOf(response.url())} ${status}`,
        });
    });
    on.on("pageerror", (error: Error) => {
      note("page-error", error.message);
      signals.push({
        kind: "page-error",
        detail: `${addressOf(on.url())} ${session.clean(error.message).split("\n")[0]!.slice(0, 200)}`,
      });
    });
    on.on("console", (message: ConsoleMessage) => {
      if (message.type() === "error") note("console", message.text());
    });
    on.on("dialog", (dialog) => {
      note("dialog", dialog.message());
      dialogs.push(session.clean(dialog.message()));
      void dialog.accept();
    });
    on.on("framenavigated", (frame) => {
      if (frame === on.mainFrame()) navigated = true;
    });
  };
  let dialogs: string[] = [];
  attach(open.page);
  // A link may open another tab, and a person follows it.
  open.context.on("page", attach);

  const snapshotOf = async () => {
    try {
      return await page.locator("body").ariaSnapshot({ timeout: 2_000 });
    } catch {
      // The page is being replaced; the next poll reads the new one.
      return null;
    }
  };
  const picture = async () =>
    (
      await page
        .screenshot({ animations: "disabled", caret: "hide", style: NEUTRAL })
        .catch(() => null)
    )?.toString("base64");

  /** Waits until the page stops changing. */
  const settle = async (before?: string) => {
    const began = Date.now();
    let last = await snapshotOf();
    let changed = last !== null && last !== before;
    for (;;) {
      await page.waitForTimeout(SETTLE.poll).catch(() => undefined);
      const now = await snapshotOf();
      const still = now !== null && now === last && pending.size === 0;
      changed ||= now !== null && now !== before;
      last = now ?? last;
      const elapsed = Date.now() - began;
      if (elapsed > SETTLE.most) break;
      if (still && elapsed > (changed ? SETTLE.least : SETTLE.silence)) break;
    }
    return { snapshot: last ?? "", changed };
  };

  return {
    events,
    page: () => page,
    settle,
    /** Signals seen since the last time, for instance while a page loaded. */
    take(): QaSignal[] {
      const taken = signals;
      signals = [];
      return taken;
    },
    /** Does something to an element and says what a person would perceive. */
    async during(
      element: Locator | null,
      name: string,
      expectsAnswer: boolean,
      action: () => Promise<unknown>,
    ): Promise<Observation> {
      signals = [];
      dialogs = [];
      if (element && expectsAnswer) {
        // What only follows the pointer or the focus is not an answer.
        await element.hover().catch(() => undefined);
        await element.focus().catch(() => undefined);
      }
      const address = page.url();
      const before = (await snapshotOf()) ?? "";
      const shot = expectsAnswer ? await picture() : undefined;
      const facts = element
        ? await element.evaluate((node, control) => {
            const holder = (node as Element).closest(control);
            const link = holder?.closest<HTMLAnchorElement>("a[href]");
            const submits = holder?.matches(
              "button:not([type=button], [type=reset]), input[type=submit], input[type=image]",
            );
            const { form } = (holder ?? {}) as HTMLButtonElement;
            const group = holder?.closest(
              "[role=group], [role=toolbar], [role=radiogroup]",
            );
            /** One of several, where the chosen one has nothing to do. */
            const chosen =
              holder?.matches(
                "input[type=radio]:checked, [role=radio][aria-checked=true], [role=tab][aria-selected=true], [aria-current]:not([aria-current=false])",
              ) ||
              (holder?.matches("[aria-pressed=true]") &&
                group?.querySelectorAll("[aria-pressed=true]").length === 1 &&
                group.querySelector("[aria-pressed=false]") !== null);
            const invalid = form?.querySelector<HTMLInputElement>(
              "input:invalid, select:invalid, textarea:invalid",
            );
            return {
              control: holder !== null,
              /**
               * Writing only needs the focus, and the link of the page that
               * is already open has nowhere to go.
               */
              quiet:
                Boolean(chosen) ||
                Boolean(
                  holder?.matches(
                    "label, textarea, select, [contenteditable], input:not([type=submit], [type=button], [type=checkbox], [type=radio], [type=image])",
                  ),
                ) ||
                link?.href === location.href,
              /** The browser itself shows this; the page cannot. */
              native:
                submits && form && !form.noValidate && invalid
                  ? invalid.validationMessage
                  : null,
            };
          }, CONTROL)
        : { control: true, quiet: true, native: null };
      navigated = false;
      await action();
      const { snapshot, changed } = await settle(before);
      let responded =
        changed ||
        page.url() !== address ||
        dialogs.length > 0 ||
        (expectsAnswer && facts.native !== null);
      if (!responded && expectsAnswer) responded = (await picture()) !== shot;
      const found = signals;
      signals = [];
      const at = addressOf(address);
      if (facts.native && expectsAnswer) dialogs.push(facts.native);
      if (expectsAnswer && !responded && facts.control && !facts.quiet)
        found.push({
          kind: "silent-action",
          detail: navigated
            ? `${at}: ${name} volta para a mesma tela`
            : `${at}: ${name}`,
        });
      if (expectsAnswer && responded && !facts.control)
        found.push({ kind: "no-semantics", detail: `${at}: ${name}` });
      const old = new Set(before.split("\n").map(textOf));
      for (const text of snapshot.split("\n").map(textOf))
        if (!old.has(text) && GENERIC_ERROR.test(text))
          found.push({ kind: "generic-error", detail: `${at}: ${text}` });
      return { signals: found, responded, snapshot, dialogs };
    },
  };
}
