import type { Page } from "playwright-core";
import { addressOf, hashRoute } from "./observer";
import type { Device, Session } from "./session";

const MAX_PAGES = 30;
/** Pages of one kind say the same thing; two are enough. */
const MAX_ALIKE = 2;

/**
 * Follows the links of the application, each page in a clean profile. Two
 * records of one kind count as one kind of page.
 */
export async function crawl(
  session: Session,
  starts: readonly string[],
  device: Device | undefined,
  visit: (page: Page, url: string, from: string | null) => Promise<void>,
): Promise<void> {
  const { origin } = new URL(session.baseUrl);
  const queue = starts.map((url) => ({
    url: new URL(url, session.baseUrl).href,
    from: null as string | null,
  }));
  const seen = new Set(queue.map(({ url }) => url));
  const alike = new Map<string, number>();
  for (let visited = 0; queue.length > 0 && visited < MAX_PAGES; ) {
    const { url, from } = queue.shift()!;
    const kind = addressOf(url);
    const times = alike.get(kind) ?? 0;
    if (from !== null && times >= MAX_ALIKE) continue;
    alike.set(kind, times + 1);
    visited++;
    const { context, page } = await session.newPage(device);
    try {
      await visit(page, url, from);
      const links = await page
        .locator("a[href]")
        .evaluateAll((nodes) =>
          nodes.map((node) => (node as HTMLAnchorElement).href),
        );
      for (const link of links) {
        const next = new URL(link);
        if (!hashRoute(next.hash)) next.hash = "";
        if (next.origin !== origin || seen.has(next.href)) continue;
        seen.add(next.href);
        queue.push({ url: next.href, from: kind });
      }
    } finally {
      await context.close();
    }
  }
}

/** Names of every control that the application shows without acting. */
export async function crawlControls(
  session: Session,
  starts: readonly string[],
  device?: Device,
): Promise<string[]> {
  const names = new Set<string>();
  await crawl(session, starts, device, async (page, url) => {
    await session.goto(page, url);
    const snapshot = await page.locator("body").ariaSnapshot();
    for (const [, name] of snapshot.matchAll(
      /- (?:button|link|textbox|checkbox|radio|combobox|switch|tab|menuitem) "((?:[^"\\]|\\.)*)"/g,
    ))
      names.add(name!);
  });
  return [...names];
}

/** Words that name the kind of control, or only join others. */
const KIND =
  /^(botao|botoes|link|campo|menu|icone|opcao|aba|tela|pagina|lista|item|button|field|para|por|que|com|uma?|sem|seu|sua|dos?|das?)$/;
const wordsOf = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !KIND.test(word));

/**
 * Whether some control says what the agent looked for. Null when only part
 * of it was found, because then nobody can tell.
 */
export function existsIn(
  controls: readonly string[],
  lookedFor: readonly string[],
): boolean | null {
  const names = controls.map((name) => new Set(wordsOf(name)));
  const wanted = lookedFor.map(wordsOf).filter((words) => words.length > 0);
  if (wanted.length === 0) return null;
  if (
    wanted.some((words) =>
      names.some((name) => words.every((word) => name.has(word))),
    )
  )
    return true;
  return wanted.flat().some((word) => names.some((name) => name.has(word)))
    ? null
    : false;
}
