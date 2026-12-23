import type { QaIntention } from "@software-factory/core";
import type { Locator, Page } from "playwright-core";
import { observe } from "./observer";
import type { RecordedStep } from "./playwright-test";
import { type BrowseTarget, type Device, find, type Session } from "./session";

export type PageAction = "click" | "fill" | "press" | "select" | "check";

const STEP_TIMEOUT_MS = 2_500;
export const PHONE = { viewportWidth: 390, viewportHeight: 844, phone: true };

/** Small valid files that a person could have at hand. */
const UPLOADS = {
  text: ["anotacoes.txt", "text/plain", "Arquivo de teste\n"],
  csv: ["planilha.csv", "text/csv", "nome,valor\nTeste,10\n"],
  image: [
    "foto.png",
    "image/png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
      "base64",
    ),
  ],
  pdf: [
    "documento.pdf",
    "application/pdf",
    "%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n",
  ],
} as const;
export type UploadKind = keyof typeof UPLOADS;

/** Something a journey did that can be done again without an agent. */
export type Operation =
  | { kind: "step"; step: RecordedStep; position?: number }
  | { kind: "upload"; target: BrowseTarget; file: UploadKind }
  | { kind: "back" }
  | { kind: "goto"; address: string };

export function attachFile(element: Locator, kind: UploadKind) {
  if (!Object.hasOwn(UPLOADS, kind))
    throw new Error(`o arquivo deve ser ${Object.keys(UPLOADS).join(", ")}`);
  const [name, mimeType, content] = UPLOADS[kind];
  return element.setInputFiles({
    name,
    mimeType,
    buffer: Buffer.from(content),
  });
}

export function perform(
  element: Locator,
  action: PageAction,
  value: string | undefined,
  device: Device | undefined,
): Promise<unknown> {
  switch (action) {
    case "click":
      return device?.phone ? element.tap() : element.click();
    case "check":
      return element.check();
    case "fill":
      return element.fill(value ?? "");
    case "press":
      return element.press(value ?? "");
    case "select":
      return element.selectOption(value ?? "");
  }
}

export async function showsResult(
  on: Page,
  { result }: Pick<QaIntention, "result">,
): Promise<boolean> {
  for (const target of result)
    if (
      !(await find(on, target)
        .filter({ visible: true })
        .first()
        .isVisible()
        .catch(() => false))
    )
      return false;
  return true;
}

/** Repeats operations from zero and says whether they reach the result. */
export async function replay(
  session: Session,
  intention: QaIntention,
  operations: readonly Operation[],
  values: ReadonlyMap<string, string> = new Map(),
): Promise<boolean> {
  const device = intention.phone ? PHONE : undefined;
  const fresh = await session.newPage(device);
  fresh.context.setDefaultTimeout(STEP_TIMEOUT_MS);
  const watcher = observe(session, fresh);
  try {
    await session.goto(
      fresh.page,
      new URL(intention.start, session.baseUrl).href,
    );
    await watcher.settle();
    for (const operation of operations) {
      const on = watcher.page();
      const element = (target: BrowseTarget, position?: number) => {
        const matches = find(on, target).filter({ visible: true });
        return position === undefined ? matches : matches.nth(position - 1);
      };
      if (operation.kind === "back") await on.goBack();
      else if (operation.kind === "goto")
        await session.goto(
          on,
          new URL(operation.address, session.baseUrl).href,
        );
      else if (operation.kind === "upload")
        await attachFile(element(operation.target), operation.file);
      else if (operation.step.kind === "secret")
        await element(operation.step.target).fill(
          values.get(operation.step.variable) ?? "",
        );
      else if (operation.step.kind === "act")
        await perform(
          element(operation.step.target, operation.position),
          operation.step.action,
          operation.step.value,
          device,
        );
      await watcher.settle();
      if (await showsResult(watcher.page(), intention)) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    await fresh.context.close();
  }
}

const SHORTENING = { together: 4, milliseconds: 120_000 };

/**
 * Removes what a trail did not need. When every removal breaks the journey,
 * the length is the application's and not the agent's. Returns null when
 * that could not be found out.
 */
export async function shorten(
  operations: readonly Operation[],
  works: (operations: readonly Operation[]) => Promise<boolean>,
): Promise<readonly Operation[] | null> {
  const deadline = Date.now() + SHORTENING.milliseconds;
  let best = operations;
  if (!(await works(best))) return null;
  for (;;) {
    // Going somewhere and coming back only makes sense removed together.
    const cuts = [1, 2].flatMap((size) =>
      best.length > size
        ? Array.from({ length: best.length - size + 1 }, (_, at) => ({
            at,
            size,
          }))
        : [],
    );
    const without = (gone: ReadonlySet<number>) =>
      best.filter((_, index) => !gone.has(index));
    const range = ({ at, size }: { at: number; size: number }) =>
      new Set(Array.from({ length: size }, (_, index) => at + index));
    const removable: { at: number; size: number }[] = [];
    const queue = [...cuts];
    await Promise.all(
      Array.from({ length: SHORTENING.together }, async () => {
        for (let cut; (cut = queue.shift()); ) {
          if (Date.now() > deadline) return;
          if (await works(without(range(cut)))) removable.push(cut);
        }
      }),
    );
    if (Date.now() > deadline) return null;
    if (removable.length === 0) return best;
    const all = without(new Set(removable.flatMap((cut) => [...range(cut)])));
    const [largest] = removable.sort((left, right) => right.size - left.size);
    best =
      all.length > 0 && removable.length > 1 && (await works(all))
        ? all
        : without(range(largest!));
  }
}
