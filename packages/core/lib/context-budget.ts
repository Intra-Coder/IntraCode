import type { RunLineageKind } from "./context";
import type { RunStatus } from "./types";

/**
 * What an agent receives, from the most stable to the most specific:
 * 0 rules of IntraCode, 1 role, 2 project, 3 work contract,
 * 4 evidence of earlier Runs, 5 material fetched on demand.
 */
export const CONTEXT_LAYERS = [
  "rules",
  "role",
  "project",
  "contract",
  "evidence",
  "on-demand",
] as const;
export type ContextLayer = (typeof CONTEXT_LAYERS)[number];

export interface ContextItem {
  id: string;
  layer: ContextLayer;
  text: string;
  /** Without it the work cannot be done correctly, so it is never paged. */
  required?: boolean;
}

export interface ContextBudgetReport {
  version: 1;
  budgetTokens: number;
  estimatedTokens: number;
  layers: Record<ContextLayer, number>;
  /** Items left out because an earlier one already says the same. */
  deduplicated: string[];
  /** Items written to files because they did not fit. */
  paged: string[];
}

export interface ContextPage {
  itemId: string;
  name: string;
  text: string;
}

export type ContextPlan =
  | {
      ok: true;
      prompt: string;
      pages: ContextPage[];
      report: ContextBudgetReport;
    }
  | { ok: false; reason: "context-over-budget"; report: ContextBudgetReport };

export const DEFAULT_CONTEXT_BUDGET_TOKENS = 24_000;
export const CONTEXT_PAGE_TOKENS = 4_000;

const BYTES_PER_TOKEN = 3.5;

/**
 * Estimates tokens without a tokenizer. It overestimates prose slightly; the
 * measured input tokens of each attempt show by how much.
 */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, "utf8") / BYTES_PER_TOKEN);
}

/** Splits at line ends, so that each page stays within `maxTokens`. */
function paginate(text: string, maxTokens: number): string[] {
  const maxLine = Math.floor((maxTokens * BYTES_PER_TOKEN) / 4);
  const pages: string[] = [];
  let page = "";
  for (const line of text.split("\n"))
    for (let start = 0; start === 0 || start < line.length; start += maxLine) {
      const part = line.slice(start, start + maxLine);
      const next = page ? `${page}\n${part}` : part;
      if (page && estimateTokens(next) > maxTokens) {
        pages.push(page);
        page = part;
      } else page = next;
    }
  return [...pages, page];
}

const normalize = (text: string): string => text.replace(/\s+/g, " ").trim();
/** Shorter texts repeat by chance. */
const MIN_DUPLICATE_LENGTH = 40;

/**
 * Orders items by layer, drops repeated ones and keeps the prompt inside the
 * budget. An optional item that does not fit becomes files, named by
 * `pagePath`, and the prompt only points at them. Required items that do not
 * fit refuse the plan.
 */
export function planContext(input: {
  items: readonly ContextItem[];
  budgetTokens?: number;
  pagePath(name: string): string;
}): ContextPlan {
  const budgetTokens = input.budgetTokens ?? DEFAULT_CONTEXT_BUDGET_TOKENS;
  const items = [...input.items]
    .filter((item) => item.text.trim())
    .sort(
      (a, b) =>
        CONTEXT_LAYERS.indexOf(a.layer) - CONTEXT_LAYERS.indexOf(b.layer),
    );
  const deduplicated: string[] = [];
  const kept: ContextItem[] = [];
  for (const item of items) {
    const text = normalize(item.text);
    if (
      text.length >= MIN_DUPLICATE_LENGTH &&
      kept.some((other) => normalize(other.text).includes(text))
    )
      deduplicated.push(item.id);
    else kept.push(item);
  }

  const layers = Object.fromEntries(
    CONTEXT_LAYERS.map((layer) => [layer, 0]),
  ) as Record<ContextLayer, number>;
  const paged: string[] = [];
  const pages: ContextPage[] = [];
  let estimatedTokens = kept
    .filter((item) => item.required)
    .reduce((sum, item) => sum + estimateTokens(item.text), 0);
  const parts: string[] = [];
  for (const item of kept) {
    let text = item.text;
    if (!item.required) {
      if (estimatedTokens + estimateTokens(text) > budgetTokens) {
        const contents = paginate(text, CONTEXT_PAGE_TOKENS);
        const names = contents.map((_, index) => `${item.id}-${index + 1}.md`);
        contents.forEach((content, index) =>
          pages.push({ itemId: item.id, name: names[index]!, text: content }),
        );
        paged.push(item.id);
        text = `${item.id}: conteúdo grande demais para este contexto. Leia só o que precisar em:\n${names.map((name) => `- ${input.pagePath(name)}`).join("\n")}`;
      }
      estimatedTokens += estimateTokens(text);
    }
    layers[item.layer] += estimateTokens(text);
    parts.push(text);
  }
  const report: ContextBudgetReport = {
    version: 1,
    budgetTokens,
    estimatedTokens,
    layers,
    deduplicated,
    paged,
  };
  return estimatedTokens > budgetTokens
    ? { ok: false, reason: "context-over-budget", report }
    : { ok: true, prompt: parts.join("\n\n"), pages, report };
}

/**
 * What a Run needs from the one before it to continue in a new context. It is
 * built from persisted facts, never from the conversation of the agent.
 */
export interface RunCheckpoint {
  runId: string;
  lineageKind: RunLineageKind;
  status: RunStatus;
  error: string | null;
  report: string | null;
}
