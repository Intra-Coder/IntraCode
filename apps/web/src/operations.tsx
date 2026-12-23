import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useState,
} from "react";
import { ApiError, post, refresh, useResource } from "./api";
import { runLink, specLink } from "./router";
import { say } from "./toast";
import type { Catalog, OperationDefinition, Status } from "./types";
import { Button, Field, Group, Problem, Row, Sheet } from "./ui";
import { OPERATIONS, taskName } from "./words";

export interface OperationRequest {
  kind: string;
  projectId?: string;
  /** What it is about, in words, shown above the form. */
  about?: ReactNode;
  /** Already decided by the context; not asked. */
  input?: Record<string, unknown>;
  /** Starting values the operator can change. */
  suggested?: Record<string, string>;
  /** Optional inputs worth asking for here. */
  ask?: string[];
  /** What the sheet says, when the usual words do not fit this answer. */
  words?: { title: string; button: string; effect: string };
}

const Operate = createContext<(request: OperationRequest) => void>(() => {});

/** Opens the form of a structured operation. Every control goes through it. */
export const useOperate = () => useContext(Operate);

export function OperationButton({
  children,
  tone,
  big,
  label,
  ...request
}: OperationRequest & {
  children: ReactNode;
  tone?: "fill" | "gray" | "plain" | "danger";
  big?: boolean;
  /** Says which one, where the same button repeats on the screen. */
  label?: string;
}) {
  const operate = useOperate();
  return (
    <Button
      tone={tone}
      big={big}
      aria-label={label}
      onClick={() => operate(request)}
    >
      {children}
    </Button>
  );
}

const FIELD: Record<string, { label: string; long?: boolean; hint?: string }> =
  {
    projectId: { label: "Projeto" },
    task: { label: "O que fazer" },
    ticketRef: {
      label: "Referência",
      hint: "Uma Issue, como org/repo#123, ou um nome curto",
    },
    prompt: { label: "O pedido", long: true },
    priority: { label: "Prioridade", hint: "De 0 a 100. O padrão é 50." },
    modelTier: { label: "Nível do modelo" },
    message: {
      label: "O que você quer",
      long: true,
      hint: "Conte o resultado que espera, com as suas palavras.",
    },
    title: { label: "Título" },
    runnerId: { label: "Máquina" },
    model: { label: "Modelo" },
    reason: { label: "Motivo", long: true, hint: "Fica no registro." },
    content: {
      label: "Sua resposta",
      long: true,
      hint: "O agente lê isto antes de continuar.",
    },
    feedback: {
      label: "O que precisa mudar",
      long: true,
      hint: "Diga o que está errado e o que você esperava ver.",
    },
    file: { label: "Arquivo" },
    line: { label: "Linha" },
    decision: { label: "Sua decisão" },
    environment: { label: "Ambiente" },
    blocked: {
      label: "O que espera",
      hint: "slice:…, issue:org/repo#1 ou run:…",
    },
    blocker: {
      label: "Espera por",
      hint: "slice:…, issue:org/repo#1 ou run:…",
    },
    ref: { label: "Item", hint: "Versão do projeto que será medida" },
    pipeline: { label: "Esteira", hint: "O arquivo do fluxo, como ci.yml" },
    metric: { label: "O que medir" },
    hypothesis: {
      label: "Hipótese",
      long: true,
      hint: "A única mudança que vem depois e o que ela deve melhorar.",
    },
    commit: { label: "Commit da mudança", hint: "O identificador completo" },
  };
const CHOICE: Record<string, string> = {
  accept: "Aceitar",
  reject: "Recusar",
  archive: "Arquivar",
  economy: "Econômico",
  standard: "Padrão",
  premium: "O melhor disponível",
  wallSeconds: "Tempo de espera",
  runnerSeconds: "Tempo de máquina",
  queueSeconds: "Tempo de fila",
  setupSeconds: "Tempo de preparo",
};
const NUMERIC = new Set(["priority", "line"]);

/** Whoever has the panel open. With access control, the token says who. */
export const ACTOR = { id: "local-operator", surface: "web" };

/** Sends an operation as this panel's operator and reloads what it changed. */
export async function submitOperation(
  kind: string,
  projectId: string,
  input: Record<string, unknown>,
  confirmed = false,
): Promise<Record<string, unknown>> {
  const result = await post<Record<string, unknown>>("/api/operations", {
    kind,
    projectId,
    surface: "web",
    actor: ACTOR,
    input,
    ...(confirmed ? { confirmation: { confirmed: true, by: ACTOR.id } } : {}),
  });
  refresh();
  return result;
}

/** What an operation created, for the person to follow. */
export function createdBy(result: Record<string, unknown>) {
  const nested = result.result as Record<string, unknown> | undefined;
  const run = result.run as Record<string, unknown> | undefined;
  const runId = result.runId ?? run?.id ?? nested?.runId;
  if (typeof result.specId === "string")
    return { href: specLink(result.specId), label: "Abrir o plano" };
  return typeof runId === "string"
    ? { href: runLink(runId), label: "Abrir o trabalho" }
    : null;
}

export interface Failure {
  message: string;
  reasons: string[];
}
export const failureOf = (error: unknown): Failure => ({
  message: error instanceof Error ? error.message : String(error),
  reasons: error instanceof ApiError ? error.reasons : [],
});

type Choices = { value: string; label: string }[];

function choicesFor(
  field: string,
  definition: OperationDefinition,
  projectId: string,
  status: Status | undefined,
  catalog: Catalog,
): Choices | null {
  const same = (value: string) => ({ value, label: value });
  switch (field) {
    case "projectId":
      return (status?.projects ?? []).map(({ id, name }) => ({
        value: id,
        label: name,
      }));
    case "task":
      return catalog.tasks.map(({ task }) => ({
        value: task,
        label: taskName(task),
      }));
    case "runnerId":
      return (status?.runners ?? []).map(({ id, name }) => ({
        value: id,
        label: name,
      }));
    case "model":
      return (
        status?.projects.find(({ id }) => id === projectId)?.policy
          .allowedModels ?? []
      ).map(same);
  }
  const values =
    field === "modelTier"
      ? ["economy", "standard", "premium"]
      : definition.input.choices?.[field];
  return (
    values?.map((value) => ({ value, label: CHOICE[value] ?? value })) ?? null
  );
}

function OperationSheet({
  request,
  definition,
  catalog,
  onClose,
}: {
  request: OperationRequest;
  definition: OperationDefinition;
  catalog: Catalog;
  onClose(): void;
}) {
  const status = useResource<Status>("/api/status").data;
  const fixed = request.input ?? {};
  const [values, setValues] = useState<Record<string, string>>({
    projectId: request.projectId ?? "",
    ...request.suggested,
  });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<Failure | null>(null);
  // One key per opened form: sending it twice creates one effect.
  const [identity] = useState(() => `web:${crypto.randomUUID()}`);
  const words = request.words ??
    OPERATIONS[request.kind] ?? {
      title: definition.label,
      button: "Enviar",
      effect: definition.intendedEffect,
    };

  const projectId = values.projectId ?? "";
  const required = definition.input.required.filter((name) => !(name in fixed));
  const fields = [
    ...(request.projectId ? [] : ["projectId"]),
    ...required,
    ...(request.ask ?? []),
  ];

  async function send() {
    setSending(true);
    setFailure(null);
    const input: Record<string, unknown> = { ...fixed };
    for (const name of fields) {
      const value = values[name]?.trim();
      if (name === "projectId" || !value) continue;
      input[name] = NUMERIC.has(name)
        ? Number(value)
        : definition.input.structured?.includes(name)
          ? { text: value }
          : value;
    }
    if (definition.input.optional.includes("identity"))
      input.identity ??= identity;
    try {
      const result = await submitOperation(
        request.kind,
        projectId,
        input,
        // The sheet named the effect, and the person pressed its button.
        definition.requiresConfirmation,
      );
      say("Feito. A IntraCode registrou a sua decisão.", createdBy(result));
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }

  return (
    <Sheet
      title={words.title}
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={sending}>
          {sending ? "Enviando…" : words.button}
        </button>
      }
    >
      {request.about && (
        <Group>
          <Row title={request.about} />
        </Group>
      )}
      <p className="quote">
        {words.effect}
        {definition.irreversible && <b> Não dá para desfazer.</b>}
      </p>
      {failure && <Problem {...failure} />}
      {fields.map((name) => {
        const { label, long, hint } = FIELD[name] ?? { label: name };
        const must = name === "projectId" || required.includes(name);
        const choices = choicesFor(
          name,
          definition,
          projectId,
          status,
          catalog,
        );
        return (
          <Field
            key={name}
            name={name}
            label={label}
            hint={hint}
            optional={!must}
            required={must}
            kind={
              choices
                ? "select"
                : long
                  ? "long"
                  : NUMERIC.has(name)
                    ? "number"
                    : "text"
            }
            rows={name === "reason" ? 2 : 5}
            options={
              choices
                ? [
                    {
                      value: "",
                      label: must ? "Escolha…" : "A IntraCode escolhe",
                    },
                    ...choices,
                  ]
                : undefined
            }
            value={values[name] ?? ""}
            onChange={(value) =>
              setValues((all) => ({ ...all, [name]: value }))
            }
          />
        );
      })}
    </Sheet>
  );
}

export function OperationProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<OperationRequest | null>(null);
  const catalog = useResource<Catalog>("/api/catalog").data;
  const operate = useCallback((next: OperationRequest) => setRequest(next), []);
  const definition = request && catalog?.operations[request.kind];
  const close = () => setRequest(null);
  return (
    <Operate value={operate}>
      {children}
      {request && definition && (
        <OperationSheet
          request={request}
          definition={definition}
          catalog={catalog}
          onClose={close}
        />
      )}
    </Operate>
  );
}
