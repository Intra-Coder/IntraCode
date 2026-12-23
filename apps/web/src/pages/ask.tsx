import { useState } from "react";
import { useResource } from "../api";
import { Icon } from "../icons";
import {
  createdBy,
  type Failure,
  failureOf,
  submitOperation,
} from "../operations";
import { useProjects } from "../project";
import { say } from "../toast";
import type { Catalog, Status } from "../types";
import {
  Button,
  Field,
  Fold,
  Group,
  Options,
  Page,
  Problem,
  Section,
} from "../ui";
import { taskName } from "../words";

/** What a person asks for most; the other kinds are under "Outro tipo". */
const COMMON = [
  {
    id: "explore",
    about: "Um agente lê e responde. Nada muda no código.",
  },
  {
    id: "implement",
    about: "Um agente muda o código e abre uma proposta para revisão.",
  },
];
const OTHER = "other";

/** A short reference that people recognise, when they give none. */
const referenceOf = (text: string) =>
  text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .split("-")
    .filter(Boolean)
    .slice(0, 6)
    .join("-");

export function Ask() {
  const { projects, current } = useProjects();
  const status = useResource<Status>("/api/status").data;
  const catalog = useResource<Catalog>("/api/catalog").data;
  const [identity, setIdentity] = useState(() => crypto.randomUUID());
  const [prompt, setPrompt] = useState("");
  const [chosen, setChosen] = useState("");
  const [kind, setKind] = useState("explore");
  const [other, setOther] = useState("");
  const [reference, setReference] = useState("");
  const [runnerId, setRunnerId] = useState("");
  const [model, setModel] = useState("");
  const [priority, setPriority] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const project =
    current ?? projects.find(({ id }) => id === chosen) ?? projects[0];
  const task = kind === OTHER ? other : kind;

  async function send() {
    if (!project) return;
    setSending(true);
    setFailure(null);
    try {
      const result = await submitOperation("create-trigger", project.id, {
        task,
        ticketRef: reference.trim() || referenceOf(prompt) || `pedido-${task}`,
        prompt: prompt.trim(),
        ...(runnerId ? { runnerId } : {}),
        ...(model ? { model } : {}),
        ...(priority ? { priority: Number(priority) } : {}),
        identity: `web:${identity}`,
      });
      setPrompt("");
      setReference("");
      setIdentity(crypto.randomUUID());
      say(
        "Pedido recebido. Uma máquina começa assim que puder.",
        createdBy(result),
      );
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  }

  return (
    <Page
      title="Pedir algo"
      eyebrow={project?.name}
      lead="Conte o resultado que você espera. A IntraCode escolhe quem faz, a menos que você escolha."
    >
      <form
        className="narrow"
        onSubmit={(event) => {
          event.preventDefault();
          void send();
        }}
      >
        <Field
          label="O pedido"
          kind="long"
          rows={6}
          required
          placeholder="Quem abandona o carrinho recebe um e-mail no dia seguinte"
          value={prompt}
          onChange={setPrompt}
        />
        {!current && projects.length > 1 && (
          <Field
            label="Projeto"
            kind="select"
            value={project?.id ?? ""}
            onChange={setChosen}
            options={projects.map(({ id, name }) => ({
              value: id,
              label: name,
            }))}
          />
        )}
        <Options
          legend="O que fazer"
          name="task"
          value={kind}
          onChange={setKind}
          options={[
            ...COMMON.map(({ id, about }) => ({
              id,
              label: taskName(id),
              about,
            })),
            { id: OTHER, label: "Outro tipo" },
          ]}
        />
        {kind === OTHER && (
          <Field
            label="Tipo"
            kind="select"
            required
            value={other}
            onChange={setOther}
            options={[
              { value: "", label: "Escolha…" },
              ...(catalog?.tasks ?? [])
                .filter(({ task: name }) =>
                  COMMON.every(({ id }) => id !== name),
                )
                .map(({ task: name }) => ({
                  value: name,
                  label: taskName(name),
                })),
            ]}
          />
        )}
        <Group>
          <Fold
            title="Escolher máquina, modelo ou prioridade"
            text="Sem isto, a IntraCode escolhe pelo que já funcionou antes."
          >
            <Field
              label="Máquina"
              kind="select"
              optional
              value={runnerId}
              onChange={setRunnerId}
              options={[
                { value: "", label: "A IntraCode escolhe" },
                ...(status?.runners ?? []).map(({ id, name }) => ({
                  value: id,
                  label: name,
                })),
              ]}
            />
            <Field
              label="Modelo"
              kind="select"
              optional
              value={model}
              onChange={setModel}
              options={[
                { value: "", label: "A IntraCode escolhe" },
                ...(project?.policy.allowedModels ?? []).map((name) => ({
                  value: name,
                  label: name,
                })),
              ]}
            />
            <Field
              label="Prioridade"
              kind="number"
              optional
              hint="De 0 a 100. O padrão é 50."
              value={priority}
              onChange={setPriority}
            />
            <Field
              label="Referência"
              optional
              hint="Uma Issue, como org/repo#123, ou um nome curto."
              value={reference}
              onChange={setReference}
            />
          </Fold>
        </Group>
        {failure && <Problem {...failure} />}
        <div className="actions">
          <Button big tone="fill" type="submit" disabled={sending || !project}>
            {sending ? "Enviando…" : "Pedir"}
          </Button>
        </div>
      </form>
      <Section title="Outros começos">
        <ul className="group">
          <li>
            <a className="row top" href="#/planning">
              <Icon name="i-list" />
              <span className="rt">
                <span className="t">Planejar antes de construir</span>
                <span className="s">
                  Para algo grande: um agente propõe o plano e você aprova
                </span>
              </span>
            </a>
          </li>
          <li>
            <a className="row top" href="#/qa">
              <Icon name="i-qa" />
              <span className="rt">
                <span className="t">Avaliar o que já existe</span>
                <span className="s">
                  Agentes usam o produto e dizem se dá para cumprir cada
                  intenção
                </span>
              </span>
            </a>
          </li>
        </ul>
      </Section>
    </Page>
  );
}
