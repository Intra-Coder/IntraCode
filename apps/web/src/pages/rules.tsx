import { useState } from "react";
import { useResource } from "../api";
import { type Failure, failureOf, OperationButton } from "../operations";
import { chooseProject, useProjects } from "../project";
import { saveProject } from "../project-form";
import { say } from "../toast";
import type { Project, Status } from "../types";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  money,
  Options,
  Page,
  Pick,
  Problem,
  Row,
  Section,
  Sheet,
  Toggle,
} from "../ui";
import { AUTONOMY, reasonText } from "../words";

type Policy = Project["policy"];

/** Numbers that a person changes, with the sentence that each one completes. */
const LIMITS = [
  {
    key: "maxAttemptCostUsd",
    title: "Gasto por tentativa",
    hint: "Em dólares. Acima disto a tentativa para.",
    step: "any",
    say: (value: number) => money(value),
  },
  {
    key: "maxAttempts",
    title: "Tentativas por trabalho",
    hint: "Quantas vezes um agente recomeça sozinho antes de parar.",
    say: String,
  },
  {
    key: "maxConcurrentRuns",
    title: "Trabalhos ao mesmo tempo",
    hint: "Neste projeto, somando todas as máquinas.",
    say: String,
  },
  {
    key: "maxReworkAttempts",
    title: "Correções seguidas",
    hint: "Depois disto, a entrega espera uma pessoa.",
    say: String,
  },
  {
    key: "reviewQueueThreshold",
    title: "Fila de revisão que segura construções",
    hint: "Com mais revisões que isto na fila, nada novo começa a ser construído.",
    say: String,
  },
] as const;

/** Rules this screen explains. The others are listed as they are written. */
const KNOWN = new Set([
  "autonomy",
  "allowedModels",
  "allowedBranches",
  "allowedEnvironments",
  "browse",
  "qa",
  "implementationPauseMode",
  "implementationPauseReason",
  ...LIMITS.map(({ key }) => key),
]);

const words = (value: unknown) =>
  Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];

function EditSheet({
  project,
  onClose,
}: {
  project: Project;
  onClose(): void;
}) {
  const { policy } = project;
  const [autonomy, setAutonomy] = useState(String(policy.autonomy ?? 0));
  const [models, setModels] = useState((policy.allowedModels ?? []).join("\n"));
  const [branches, setBranches] = useState(
    words(policy.allowedBranches).join("\n"),
  );
  const [numbers, setNumbers] = useState<Record<string, string>>(
    Object.fromEntries(
      LIMITS.map(({ key }) => [
        key,
        policy[key] === undefined ? "" : String(policy[key]),
      ]),
    ),
  );
  const browse = policy.browse ?? {};
  const [command, setCommand] = useState(browse.serve?.command ?? "");
  const [url, setUrl] = useState(browse.serve?.url ?? "");
  const [origins, setOrigins] = useState((browse.origins ?? []).join("\n"));
  const [proof, setProof] = useState(Boolean(policy.qa?.required));
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  async function send() {
    setSending(true);
    setFailure(null);
    const lines = (text: string) => text.split(/[\s,]+/).filter(Boolean);
    try {
      await saveProject(project.id, (before) => {
        const { required: _, ...qa } = before!.policy.qa ?? {};
        const next: Policy = {
          ...before!.policy,
          autonomy: Number(autonomy),
          allowedModels: lines(models),
          // An empty field removes the rule; it does not write a zero.
          allowedBranches: branches.trim() ? lines(branches) : undefined,
          browse:
            command.trim() || origins.trim()
              ? {
                  ...before!.policy.browse,
                  origins: lines(origins),
                  serve: command.trim()
                    ? { command: command.trim(), url: url.trim() }
                    : null,
                }
              : undefined,
          qa: proof
            ? { ...qa, required: true }
            : Object.keys(qa).length
              ? qa
              : undefined,
        };
        for (const { key } of LIMITS)
          next[key] = numbers[key]?.trim() ? Number(numbers[key]) : undefined;
        return { policy: next };
      });
      say("Regras salvas. Valem a partir do próximo trabalho.");
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title="Mudar as regras"
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={sending}>
          {sending ? "Salvando…" : "Salvar"}
        </button>
      }
    >
      {failure && <Problem {...failure} />}
      <Options
        legend="Até onde a IntraCode vai sozinha"
        name="autonomy"
        value={autonomy}
        onChange={setAutonomy}
        options={AUTONOMY.map((label, level) => ({
          id: String(level),
          label,
        }))}
      />
      <Field
        label="Modelos permitidos"
        kind="long"
        rows={3}
        required
        hint="Um por linha, no formato provedor/modelo#esforço."
        value={models}
        onChange={setModels}
      />
      {LIMITS.map(({ key, title, hint }) => (
        <Field
          key={key}
          label={title}
          hint={hint}
          optional
          kind="number"
          value={numbers[key]!}
          onChange={(value) => setNumbers((all) => ({ ...all, [key]: value }))}
        />
      ))}
      <Field
        label="Ramos onde pode integrar"
        kind="long"
        rows={2}
        optional
        value={branches}
        onChange={setBranches}
      />
      <Field
        label="Comando que põe o produto no ar"
        optional
        placeholder="bun run dev --port {port}"
        hint="Sem ele, os agentes e o QA não têm um navegador para usar o produto. {port} vira uma porta livre."
        value={command}
        onChange={setCommand}
      />
      {command.trim() && (
        <Field
          label="Endereço local do produto"
          required
          placeholder="http://localhost:{port}"
          value={url}
          onChange={setUrl}
        />
      )}
      <Field
        label="Outros endereços que podem ser abertos"
        kind="long"
        rows={2}
        optional
        placeholder="https://homologacao.example.com"
        value={origins}
        onChange={setOrigins}
      />
      <p className="lh">Qualidade</p>
      <Group>
        <Toggle
          label="Só integrar com a intenção provada"
          hint="Cada entrega precisa de uma avaliação de QA cumprida."
          checked={proof}
          onChange={setProof}
        />
      </Group>
    </Sheet>
  );
}

export function Rules() {
  const { projects, current } = useProjects();
  const status = useResource<Status>("/api/status").data;
  const [editing, setEditing] = useState(false);
  const project = current ?? projects[0];
  if (!project)
    return (
      <Page title="Regras">
        <Empty>
          Nenhum projeto ainda.{" "}
          <a className="link" href="#/projects">
            Crie o primeiro
          </a>
          .
        </Empty>
      </Page>
    );
  const { policy } = project;
  const queue = status?.queueRegimes.find(
    ({ projectId }) => projectId === project.id,
  );
  const branches = words(policy.allowedBranches);
  const environments = words(policy.allowedEnvironments);
  const others = Object.entries(policy).filter(([key]) => !KNOWN.has(key));
  return (
    <Page
      title="Regras"
      eyebrow={project.name}
      lead={
        <>
          Até onde a IntraCode vai sozinha:{" "}
          <b>{AUTONOMY[policy.autonomy ?? 0]}.</b>
        </>
      }
      aside={
        !current && projects.length > 1 ? (
          <Pick
            label="Projeto"
            value={project.id}
            onChange={chooseProject}
            options={projects.map(({ id, name }) => ({
              value: id,
              label: name,
            }))}
          />
        ) : undefined
      }
    >
      <div className="actions">
        <Button big tone="fill" onClick={() => setEditing(true)}>
          Mudar as regras
        </Button>
        {queue && (
          <OperationButton
            big
            projectId={project.id}
            about={project.name}
            kind={
              queue.implementationPaused
                ? "resume-implementations"
                : "pause-implementations"
            }
          >
            {queue.implementationPaused
              ? "Retomar construções"
              : "Pausar construções"}
          </OperationButton>
        )}
      </div>
      {queue?.implementationPaused && (
        <p className="foot">
          Construções novas estão paradas: {reasonText(queue.reason)}.
        </p>
      )}
      <Section title="Limites">
        <Group>
          {LIMITS.map(({ key, title, hint, say: format }) => (
            <Row
              key={key}
              title={title}
              text={hint}
              value={
                typeof policy[key] === "number"
                  ? format(policy[key] as number)
                  : "Padrão"
              }
            />
          ))}
        </Group>
      </Section>
      <Section title="Quem pode trabalhar">
        <Group>
          {(policy.allowedModels ?? []).map((model) => (
            <Row key={model} title={<code>{model}</code>} />
          ))}
        </Group>
      </Section>
      <Section title="Onde pode mexer">
        <Group>
          <Row
            title="Ramos onde pode integrar"
            text={branches.length ? branches.join(", ") : "Nenhum definido"}
          />
          <Row
            title="Ambientes onde pode publicar"
            text={
              environments.length ? environments.join(", ") : "Nenhum definido"
            }
          />
          <Row
            title="Como o produto vai ao ar para teste"
            text={
              policy.browse?.serve ? (
                <code>{policy.browse.serve.command}</code>
              ) : (
                "Sem comando: os agentes não conseguem abrir o produto"
              )
            }
          />
          <Row
            title="Prova da intenção antes de integrar"
            value={policy.qa?.required ? "Exigida" : "Não exigida"}
          />
        </Group>
      </Section>
      {others.length > 0 && (
        <Section
          title="Regras avançadas"
          note="Mudam no servidor, pela linha de comando. Salvar aqui não as altera."
        >
          <Group>
            {others.map(([key, value]) => (
              <Fold key={key} title={<code>{key}</code>}>
                <pre className="pre">{JSON.stringify(value, null, 2)}</pre>
              </Fold>
            ))}
          </Group>
        </Section>
      )}
      {editing && (
        <EditSheet project={project} onClose={() => setEditing(false)} />
      )}
    </Page>
  );
}
