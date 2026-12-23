import { isPlainObject } from "./context";
import { findJsonObject } from "./final-answer";

/** A decision that an agent took so as not to stop. It is a claim. */
export interface AgentChoice {
  question: string;
  chosen: string;
  why: string;
  alternatives: string[];
  undoable: boolean;
}

export const MAX_CHOICES = 10;
const MAX_TEXT = 1_000;
const FIELDS = ["question", "chosen", "why", "alternatives", "undoable"];

const isText = (value: unknown): value is string =>
  typeof value === "string" &&
  value.trim().length > 0 &&
  value.length <= MAX_TEXT;

/** Reads the choices of a Run, all of them or none. */
export function parseChoices(
  raw: unknown,
): { ok: true; choices: AgentChoice[] } | { ok: false; error: string } {
  if (!Array.isArray(raw) || raw.length > MAX_CHOICES)
    return { ok: false, error: `choices must list up to ${MAX_CHOICES}` };
  const choices: AgentChoice[] = [];
  for (const [index, entry] of raw.entries()) {
    if (
      !isPlainObject(entry) ||
      !Object.keys(entry).every((key) => FIELDS.includes(key)) ||
      !isText(entry.question) ||
      !isText(entry.chosen) ||
      !isText(entry.why) ||
      typeof entry.undoable !== "boolean" ||
      !Array.isArray(entry.alternatives) ||
      entry.alternatives.length > MAX_CHOICES ||
      !entry.alternatives.every(isText)
    )
      return { ok: false, error: `choices[${index}] is invalid` };
    choices.push({
      question: entry.question.trim(),
      chosen: entry.chosen.trim(),
      why: entry.why.trim(),
      alternatives: entry.alternatives.map((text) => text.trim()),
      undoable: entry.undoable,
    });
  }
  return { ok: true, choices };
}

/**
 * Takes the declared choices out of an answer, and leaves a text that a person
 * can read in their place. `raw` is null when the agent declared none.
 */
export function extractChoices(text: string): { text: string; raw: unknown } {
  const raw = findJsonObject(text, "choices")?.choices ?? null;
  const parsed = parseChoices(raw);
  if (!parsed.ok) return { text, raw };
  const kept = text
    .replace(/```(?:json)?\s*([\s\S]*?)```/gi, (block, body: string) =>
      findJsonObject(body, "choices") ? "" : block,
    )
    .trim();
  return {
    text:
      parsed.choices.length === 0
        ? kept
        : `${kept}\n\nEscolhas feitas sem esperar:\n${parsed.choices
            .map(
              ({ question, chosen, why }) => `- ${question} ${chosen}. ${why}`,
            )
            .join("\n")}`,
    raw,
  };
}
