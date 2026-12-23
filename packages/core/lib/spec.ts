import { type QaPlan, validateQaPlan } from "./qa-plan";
import type { DecompositionSlice } from "./decomposition";

/** What a person and the architect agreed to build, before any code. */
export interface SpecDocument {
  goal: string;
  decisions: string[];
  criteria: string[];
  outOfScope: string[];
  /** What the architect still needs a person to answer. */
  questions: string[];
  /** Limits and invariants that hold for every criterion. */
  rules?: string[];
  /** How a person or a machine can tell that the criteria were met. */
  qa?: QaPlan;
}

export type SpecDocumentValidation =
  | { ok: true; document: SpecDocument }
  | { ok: false; error: string };

const MAX_ITEMS = 50;
const MAX_TEXT = 4_000;

export function validateSpecDocument(raw: unknown): SpecDocumentValidation {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw))
    return { ok: false, error: "spec must be an object" };
  const source = raw as Record<string, unknown>;
  const goal = typeof source.goal === "string" ? source.goal.trim() : "";
  if (!goal || goal.length > MAX_TEXT)
    return { ok: false, error: "spec.goal must be a short text" };
  const document: SpecDocument = {
    goal,
    decisions: [],
    criteria: [],
    outOfScope: [],
    questions: [],
  };
  for (const field of [
    "decisions",
    "criteria",
    "outOfScope",
    "questions",
  ] as const) {
    const value = source[field] ?? [];
    if (
      !Array.isArray(value) ||
      value.length > MAX_ITEMS ||
      !value.every(
        (entry) =>
          typeof entry === "string" &&
          entry.trim().length > 0 &&
          entry.length <= MAX_TEXT,
      )
    )
      return {
        ok: false,
        error: `spec.${field} must be a list of short texts`,
      };
    document[field] = value.map((entry: string) => entry.trim());
  }
  if (document.criteria.length === 0)
    return {
      ok: false,
      error: "spec requires at least one testable criterion",
    };
  if (source.rules !== undefined) {
    const { rules } = source;
    if (
      !Array.isArray(rules) ||
      rules.length > MAX_ITEMS ||
      !rules.every(
        (entry) =>
          typeof entry === "string" &&
          entry.trim().length > 0 &&
          entry.length <= MAX_TEXT,
      )
    )
      return { ok: false, error: "spec.rules must be a list of short texts" };
    document.rules = rules.map((entry: string) => entry.trim());
  }
  if (source.qa !== undefined && source.qa !== null) {
    const parsed = validateQaPlan(source.qa, document.criteria.length);
    if (!parsed.ok) return { ok: false, error: `spec.${parsed.error}` };
    document.qa = parsed.plan;
  }
  return { ok: true, document };
}

const list = (title: string, entries: readonly string[]): string =>
  entries.length === 0
    ? ""
    : `\n${title}:\n${entries.map((entry) => `- ${entry}`).join("\n")}`;

/**
 * One turn of a planning conversation. The current version already holds what
 * was agreed, so the architect receives it instead of the whole history.
 */
export function buildSpecPrompt(input: {
  title: string;
  current: {
    version: number;
    document: SpecDocument;
    slices: readonly DecompositionSlice[];
  } | null;
  lastReply: string | null;
  message: string;
}): string {
  const { title, current, lastReply, message } = input;
  return [
    `Planejamento "${title}". Você conversa com uma pessoa e mantém a Spec. Leia o código antes de responder.`,
    current
      ? `Spec atual (versão ${current.version}):\nObjetivo: ${current.document.goal}${list("Decisões", current.document.decisions)}${list("Critérios", current.document.criteria)}${list("Regras e limites", current.document.rules ?? [])}${list("Fora do escopo", current.document.outOfScope)}${list("Perguntas abertas", current.document.questions)}${current.document.qa ? `\nProvas: ${JSON.stringify(current.document.qa)}` : ""}\nRecortes atuais:\n${JSON.stringify(current.slices)}`
      : "Ainda não há Spec: proponha a primeira versão.",
    ...(lastReply ? [`Sua última resposta: ${lastReply}`] : []),
    `Mensagem da pessoa: ${message}`,
    'No mesmo objeto JSON de slices, inclua "reply" (resposta curta à pessoa) e "spec" com {"goal":"...","decisions":["..."],"criteria":["critério testável"],"outOfScope":["..."],"questions":["..."],"rules":["regra, limite ou invariante"],"qa":{...}}. Devolva a versão inteira, não só o que mudou. Deixe em questions apenas o que muda o plano e só uma pessoa pode decidir.',
    'Em "qa", prove cada critério. O que uma pessoa percebe na tela vira uma intenção: {"intentions":[{"id":"nome-curto","goal":"objetivo na língua do domínio, sem citar botões","criteria":[1],"start":"/","path":["cada ação esperada"],"maxDeviations":1,"result":[{"text":"texto que a tela mostra no fim"}],"phone":false}]}. O que só uma máquina vê vira uma verificação: {"checks":[{"id":"nome-curto","criteria":[2],"kind":"http","method":"GET","path":"/api/...","status":200,"schema":{"type":"object","required":["id"]}}]}. criteria usa a posição, a partir de 1.',
  ].join("\n\n");
}

/** The body of the GitHub Issue that carries an approved version. */
export function renderSpecIssue(input: {
  specId: string;
  version: number;
  document: SpecDocument;
}): string {
  const { document } = input;
  return `<!-- software-factory:spec id=${input.specId} version=${input.version} -->\n## Objetivo\n\n${document.goal}\n\n## Critérios de aceite\n\n${document.criteria.map((entry) => `- [ ] ${entry}`).join("\n")}\n${[
    ["Decisões", document.decisions],
    ["Regras e limites", document.rules ?? []],
    ["Fora do escopo", document.outOfScope],
    ["Perguntas abertas", document.questions],
  ]
    .filter(([, entries]) => entries!.length > 0)
    .map(
      ([title, entries]) =>
        `\n## ${title}\n\n${(entries as string[]).map((entry) => `- ${entry}`).join("\n")}\n`,
    )
    .join(
      "",
    )}${(document.qa?.intentions ?? []).length > 0 ? `\n## Intenções\n\n${document.qa!.intentions.map(({ goal, path, maxDeviations }) => `- ${goal} (${path.join(" → ")}; até ${maxDeviations} a mais)`).join("\n")}\n` : ""}`;
}
