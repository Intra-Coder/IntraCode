import {
  sealSecret,
  SECRET_KINDS,
  type SecretKind,
  secretValueProblem,
  type SecretValue,
  WORKTREE_ORIGIN,
} from "@software-factory/vault/seal";
import { useState } from "react";
import { post, refresh, useResource } from "./api";
import { Glyph } from "./icons";
import {
  ACTOR,
  type Failure,
  failureOf,
  OperationButton,
  submitOperation,
} from "./operations";
import { useProjects } from "./project";
import { say } from "./toast";
import type { Integration, Run, Secret, SecretGrant, Vault } from "./types";
import {
  Button,
  Field,
  Fold,
  Group,
  Note,
  Options,
  Problem,
  Sheet,
  Time,
  Toggle,
} from "./ui";
import { capital, isActive, list, taskName } from "./words";

/** Lets the project's own processes in a work receive the value. */
export const PROCESS = "process";
const BROWSER = "browser";
export const LOCAL = [WORKTREE_ORIGIN];

export const ENVIRONMENTS = [
  { id: "test", label: "Teste", about: "Nada aqui é de verdade" },
  {
    id: "development",
    label: "Desenvolvimento",
    about: "Onde a equipe experimenta",
  },
  { id: "staging", label: "Homologação", about: "Cópia de produção" },
  {
    id: "production",
    label: "Produção",
    about: "Os trabalhos só podem ler; mudar algo é sempre recusado",
  },
] as const;
export const environmentName = (id: string) =>
  ENVIRONMENTS.find((entry) => entry.id === id)?.label ?? id;

export const useVault = () => {
  const { filter } = useProjects();
  return useResource<Vault>(`/api/vault${filter ? `?${filter}` : ""}`);
};

/** Why no value can be registered from here now, or null. */
export const vaultProblem = (vault: Vault | undefined) =>
  !vault
    ? null
    : !vault.key
      ? (vault.unavailable ?? "O Cofre está fechado.")
      : !globalThis.isSecureContext
        ? "Este endereço não é seguro, então o navegador não cifra valores. Abra o painel por HTTPS."
        : null;

export const VaultNote = ({ vault }: { vault: Vault | undefined }) => {
  const problem = vaultProblem(vault);
  return problem ? (
    <Note glyph="s-no">
      <p>
        <b>Não dá para guardar valores agora.</b> {problem}
      </p>
    </Note>
  ) : null;
};

export interface SecretDraft {
  kind: SecretKind;
  /** Words for this use, such as "Conta de teste". */
  title: string;
  projectId?: string;
  name?: string;
  nameLabel?: string;
  nameHint?: string;
  integration?: Integration;
  /** Fixed by the use; without it, the person chooses. */
  environment?: string;
  origins?: readonly string[];
  /** The value of this one is replaced; everything else stays. */
  replaces?: Secret;
  /** A public line about it, with its meaning. */
  noteLabel?: string;
  /** What to allow at once, and what that means for the person. */
  grant?: { actions: string[]; label: string; hint: string };
}

const readFile = async (file: File) => {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

const DEFAULT_TASKS = ["implement", "rework", "qa"];
const GRANT_TASKS = [
  "implement",
  "rework",
  "qa",
  "explore",
  "automated-review",
  "integration-validation",
];

function Tasks({
  value,
  onChange,
}: {
  value: string[];
  onChange(value: string[]): void;
}) {
  return (
    <>
      <p className="lh">Quais trabalhos</p>
      <Group>
        {GRANT_TASKS.map((task) => (
          <Toggle
            key={task}
            label={taskName(task)}
            checked={value.includes(task)}
            onChange={(checked) =>
              onChange(
                checked
                  ? [...value, task]
                  : value.filter((entry) => entry !== task),
              )
            }
          />
        ))}
      </Group>
    </>
  );
}

const grantFor = (
  secret: Pick<Secret, "id" | "projectId">,
  { actions, ...input }: { actions: string[] } & Record<string, unknown>,
) =>
  submitOperation(
    "grant-secret",
    secret.projectId,
    {
      secretId: secret.id,
      actions: actions.join(","),
      reason: "Permitido pelo painel",
      ...input,
    },
    true,
  );

/**
 * Registers or replaces a value. It is sealed here, for the only key that can
 * open it, so neither the Orchestrator nor this panel can show it later.
 */
export function SecretSheet({
  draft,
  onClose,
}: {
  draft: SecretDraft;
  onClose(): void;
}) {
  const { projects, current } = useProjects();
  const vault = useVault().data;
  const { kind, replaces, integration } = draft;
  const [projectId, setProjectId] = useState(
    replaces?.projectId ??
      draft.projectId ??
      current?.id ??
      projects[0]?.id ??
      "",
  );
  const places = integration?.origins
    ? ENVIRONMENTS.filter(({ id }) => integration.origins![id])
    : ENVIRONMENTS;
  const [environment, setEnvironment] = useState<string>(
    replaces?.environment ?? draft.environment ?? places[0]!.id,
  );
  const [name, setName] = useState(replaces?.name ?? draft.name ?? "");
  const [address, setAddress] = useState("");
  const [value, setValue] = useState<SecretValue>({});
  const [note, setNote] = useState(replaces?.note ?? "");
  const [expires, setExpires] = useState("");
  const [allow, setAllow] = useState(!replaces && Boolean(draft.grant));
  const [tasks, setTasks] = useState(DEFAULT_TASKS);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);

  const origins =
    replaces?.origins ??
    draft.origins ??
    (integration?.origins?.[environment]
      ? [integration.origins[environment]]
      : address
          .split(/[\s,]+/)
          .map((entry) => entry.trim())
          .filter(Boolean));
  const asksAddress =
    !replaces && !draft.origins && !integration?.origins?.[environment];

  async function send() {
    const problem = secretValueProblem(kind, value);
    if (problem) {
      setFailure({ message: `${capital(problem)}.`, reasons: [] });
      return;
    }
    setSending(true);
    setFailure(null);
    const binding = {
      projectId,
      environment,
      name: name.trim(),
      kind,
      integration: integration?.id ?? replaces?.integration ?? null,
      origins,
    };
    let saved: Secret;
    try {
      saved = await post<Secret>("/api/vault/secrets", {
        actor: ACTOR,
        ...binding,
        sealed: await sealSecret(vault!.key!.publicKey, binding, value),
        expiresAt: expires ? new Date(expires).toISOString() : null,
        ...(draft.noteLabel ? { note: note.trim() || null } : {}),
        replace: Boolean(replaces),
      });
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
      return;
    }
    setValue({});
    try {
      if (allow && draft.grant)
        for (const task of tasks)
          await grantFor(saved, { actions: draft.grant.actions, task });
      say(
        replaces
          ? "Valor substituído. O anterior não vale mais."
          : "Guardado no Cofre. Dá para substituir, nunca para ler de volta.",
      );
    } catch (error) {
      say(
        `Guardado no Cofre, mas a permissão foi recusada: ${failureOf(error).message}`,
      );
    }
    refresh();
    onClose();
  }

  return (
    <Sheet
      title={replaces ? "Substituir o valor" : draft.title}
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button
          type="submit"
          className="go"
          disabled={sending || !vault || vaultProblem(vault) !== null}
        >
          {sending ? "Guardando…" : "Guardar"}
        </button>
      }
    >
      <VaultNote vault={vault} />
      <p className="quote">
        {replaces ? (
          <>
            <b>{replaces.name}</b>, em {environmentName(environment)}. As
            permissões continuam.
          </>
        ) : (
          (integration?.purpose ??
          "O valor é cifrado neste aparelho antes de sair. Depois, dá para substituir, nunca para ler.")
        )}
      </p>
      {failure && <Problem {...failure} />}
      {!replaces && !draft.projectId && projects.length > 1 && (
        <Field
          label="Projeto"
          kind="select"
          value={projectId}
          onChange={setProjectId}
          options={projects.map(({ id, name: label }) => ({
            value: id,
            label,
          }))}
        />
      )}
      {!replaces && !draft.environment && (
        <Options
          legend="Ambiente"
          name="environment"
          value={environment}
          onChange={setEnvironment}
          options={places}
        />
      )}
      {!replaces && !(draft.name && kind === "variable") && (
        <Field
          label={draft.nameLabel ?? "Nome"}
          hint={
            draft.nameHint ??
            "Letras minúsculas, números e hífen. É por este nome que os agentes pedem."
          }
          required
          value={name}
          onChange={setName}
        />
      )}
      {asksAddress && (
        <Field
          label="Endereços que podem receber o valor"
          hint="Um ou mais, como https://homologacao.example.com. O valor nunca vai para outro lugar."
          required
          value={address}
          onChange={setAddress}
        />
      )}
      {SECRET_KINDS[kind].fields.map((field) => {
        const file = "file" in field && field.file;
        const shown = "public" in field && field.public;
        const set = (text: string) =>
          setValue((all) => ({ ...all, [field.name]: text }));
        return file ? (
          <div className="fl" key={field.name}>
            <label className="lh" htmlFor="secret-file">
              {field.label}
            </label>
            <div className="field">
              <input
                id="secret-file"
                type="file"
                accept=".pfx,.p12"
                required
                onChange={async (event) => {
                  const chosen = event.target.files?.[0];
                  if (chosen) set(await readFile(chosen));
                }}
              />
            </div>
          </div>
        ) : (
          <Field
            key={field.name}
            label={replaces ? `${field.label}, novo valor` : field.label}
            required
            kind={field.name === "cookies" ? "long" : "text"}
            secret={!shown}
            value={value[field.name] ?? ""}
            onChange={set}
          />
        );
      })}
      {draft.noteLabel && (
        <Field
          label={draft.noteLabel}
          optional
          hint="Os agentes leem esta linha para escolher a conta. Não ponha segredos aqui."
          value={note}
          onChange={setNote}
        />
      )}
      <Field
        label="Vence em"
        kind="date"
        optional
        hint="A IntraCode avisa antes e para de usar no dia."
        value={expires}
        onChange={setExpires}
      />
      {!replaces && draft.grant && (
        <>
          <p className="lh">Permissão</p>
          <Group>
            <Toggle
              label={draft.grant.label}
              hint={draft.grant.hint}
              checked={allow}
              onChange={setAllow}
            />
          </Group>
          {allow && <Tasks value={tasks} onChange={setTasks} />}
        </>
      )}
    </Sheet>
  );
}

const EFFECTS = {
  read: "só lê",
  write: "muda dados",
  destructive: "apaga dados",
} as const;

interface Possible {
  name: string;
  label: string;
  hint?: string;
  /** Too much for a whole kind of work: it needs one named work. */
  named: boolean;
}

function possibleActions(secret: Secret, vault: Vault): Possible[] {
  const service = vault.integrations.find(
    ({ id }) => id === secret.integration,
  );
  if (service)
    return service.actions
      .filter(
        ({ effect }) =>
          secret.environment !== "production" || effect === "read",
      )
      .map(({ name, label, effect, costs, exposes }) => ({
        name,
        label,
        hint: [
          EFFECTS[effect],
          costs && "pode gerar custo",
          exposes && "pode expor algo na internet",
        ]
          .filter(Boolean)
          .join(", "),
        named:
          secret.environment !== "test" &&
          Boolean(costs || exposes || effect === "destructive"),
      }));
  return [
    ...(secret.kind === "variable"
      ? []
      : [
          {
            name: BROWSER,
            label: "Usar no navegador do trabalho",
            hint: "o sistema digita; o agente não vê",
            named: false,
          },
        ]),
    ...(["variable", "credential"].includes(secret.kind) &&
    secret.origins.includes(WORKTREE_ORIGIN)
      ? [
          {
            name: PROCESS,
            label: "Entregar ao projeto enquanto ele roda",
            hint: "como variável de ambiente",
            named: false,
          },
        ]
      : []),
  ];
}

function GrantSheet({
  secret,
  vault,
  onClose,
}: {
  secret: Secret;
  vault: Vault;
  onClose(): void;
}) {
  const possible = possibleActions(secret, vault);
  const [actions, setActions] = useState<string[]>([]);
  const [who, setWho] = useState<"task" | "run">("task");
  const [tasks, setTasks] = useState(DEFAULT_TASKS);
  const [runId, setRunId] = useState("");
  const [days, setDays] = useState("30");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const runs = useResource<Run[]>("/api/runs?limit=200").data ?? [];
  const open = runs.filter(
    (run) => run.projectId === secret.projectId && isActive(run.status),
  );
  const named = possible.some(
    (action) => action.named && actions.includes(action.name),
  );
  const target = named ? "run" : who;
  async function send() {
    setSending(true);
    setFailure(null);
    try {
      const input = { actions, days: Number(days) };
      if (target === "run") await grantFor(secret, { ...input, runId });
      else for (const task of tasks) await grantFor(secret, { ...input, task });
      say("Permissão registrada. Você pode retirá-la quando quiser.");
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title="Permitir o uso"
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button
          type="submit"
          className="go"
          disabled={
            sending ||
            !actions.length ||
            (target === "run" ? !runId : !tasks.length)
          }
        >
          {sending ? "Enviando…" : "Permitir"}
        </button>
      }
    >
      <p className="quote">
        <b>{secret.name}</b>, em {environmentName(secret.environment)}.{" "}
        {possible.some(({ name }) => name === PROCESS)
          ? "Entregue ao projeto, o valor fica ao alcance do código que o agente escreve: só use valores de teste."
          : "O agente usa pelo nome e nunca vê o valor."}
      </p>
      {failure && <Problem {...failure} />}
      <p className="lh">O que pode fazer</p>
      <Group>
        {possible.map((action) => (
          <Toggle
            key={action.name}
            label={action.label}
            hint={action.hint && capital(action.hint)}
            checked={actions.includes(action.name)}
            onChange={(checked) =>
              setActions((all) =>
                checked
                  ? [...all, action.name]
                  : all.filter((entry) => entry !== action.name),
              )
            }
          />
        ))}
      </Group>
      {named ? (
        <p className="foot">
          Fora do ambiente de teste, uma ação que gera custo, expõe algo ou
          apaga dados vale só para um trabalho escolhido por você.
        </p>
      ) : (
        <Options
          legend="Quem pode"
          name="who"
          value={who}
          onChange={setWho}
          options={[
            { id: "task", label: "Todos os trabalhos de alguns tipos" },
            { id: "run", label: "Um único trabalho" },
          ]}
        />
      )}
      {target === "run" ? (
        <Field
          label="Trabalho"
          kind="select"
          required
          value={runId}
          onChange={setRunId}
          hint={
            open.length
              ? "Só aparecem trabalhos na fila ou em andamento."
              : "Nenhum trabalho deste projeto está na fila ou em andamento."
          }
          options={[
            { value: "", label: "Escolha…" },
            ...open.map(({ id, title }) => ({ value: id, label: title })),
          ]}
        />
      ) : (
        <Tasks value={tasks} onChange={setTasks} />
      )}
      <Field
        label="Por quanto tempo"
        kind="select"
        value={days}
        onChange={setDays}
        options={[1, 7, 30].map((value) => ({
          value: String(value),
          label: value === 1 ? "1 dia" : `${value} dias`,
        }))}
      />
    </Sheet>
  );
}

const active = (grant: SecretGrant) =>
  !grant.revokedAt && Date.parse(grant.expiresAt) > Date.now();

/** One stored value: who may use it, until when, and how to change that. */
export function SecretFold({
  secret,
  vault,
  title,
  about,
  noteLabel,
}: {
  secret: Secret;
  vault: Vault;
  title?: string;
  about?: string;
  noteLabel?: string;
}) {
  const [sheet, setSheet] = useState<"replace" | "grant" | null>(null);
  const grants = secret.grants.filter(active);
  const actions = possibleActions(secret, vault);
  const labelOf = (name: string) =>
    actions.find((action) => action.name === name)?.label ?? name;
  const service = vault.integrations.find(
    ({ id }) => id === secret.integration,
  );
  const expiry =
    secret.state === "expired"
      ? "Venceu"
      : secret.expiresInDays === null
        ? null
        : secret.expiresInDays === 0
          ? "Vence hoje"
          : `Vence em ${secret.expiresInDays} ${secret.expiresInDays === 1 ? "dia" : "dias"}`;
  return (
    <>
      <Fold
        mark={
          <Glyph
            name={
              secret.state === "expired"
                ? "s-no"
                : secret.state === "expiring"
                  ? "s-wait"
                  : grants.length
                    ? "s-ok"
                    : "s-todo"
            }
          />
        }
        title={
          title ??
          (secret.kind === "variable" ? (
            <code>{secret.name}</code>
          ) : (
            secret.name
          ))
        }
        text={[
          about ??
            `${service?.name ?? SECRET_KINDS[secret.kind as SecretKind].label}, ${environmentName(secret.environment).toLowerCase()}`,
          secret.note,
          secret.state !== "active" && expiry,
          grants.length ? null : "ainda sem permissão de uso",
        ]
          .filter(Boolean)
          .join(" · ")}
      >
        <p>
          Guardado por {secret.registeredBy}{" "}
          <Time at={secret.replacedAt ?? secret.registeredAt} />, versão{" "}
          {secret.version}.{" "}
          {secret.state === "active" && expiry && `${expiry}.`}
        </p>
        {!secret.origins.includes(WORKTREE_ORIGIN) && (
          <p>Só vai para {list(secret.origins)}.</p>
        )}
        {grants.length > 0 && (
          <ul className="sub">
            {grants.map((grant) => (
              <li key={grant.id}>
                <span>
                  <b>
                    {grant.runId
                      ? "Um trabalho"
                      : grant.task
                        ? taskName(grant.task)
                        : "Todos"}
                  </b>
                  : {list(grant.actions.map(labelOf)).toLowerCase()}. Até{" "}
                  <Time at={grant.expiresAt} />.
                </span>
                <OperationButton
                  kind="revoke-secret-grant"
                  projectId={secret.projectId}
                  input={{ grantId: grant.id }}
                  about={secret.name}
                  tone="plain"
                >
                  Retirar
                </OperationButton>
              </li>
            ))}
          </ul>
        )}
        <div className="dc-act">
          <Button onClick={() => setSheet("grant")}>Permitir o uso</Button>
          <Button onClick={() => setSheet("replace")}>
            Substituir o valor
          </Button>
          <OperationButton
            kind="retire-secret"
            projectId={secret.projectId}
            input={{ secretId: secret.id }}
            about={secret.name}
            tone="danger"
          >
            Apagar
          </OperationButton>
        </div>
      </Fold>
      {sheet === "replace" && (
        <SecretSheet
          draft={{
            kind: secret.kind as SecretKind,
            title: "Substituir o valor",
            replaces: secret,
            integration: service,
            noteLabel,
          }}
          onClose={() => setSheet(null)}
        />
      )}
      {sheet === "grant" && (
        <GrantSheet
          secret={secret}
          vault={vault}
          onClose={() => setSheet(null)}
        />
      )}
    </>
  );
}
