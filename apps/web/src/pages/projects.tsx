import { useState } from "react";
import { Tile } from "../icons";
import { type Failure, failureOf } from "../operations";
import { chooseProject, projectTone, useProjects } from "../project";
import { saveProject } from "../project-form";
import { say } from "../toast";
import type { Project } from "../types";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  Page,
  Problem,
  Section,
  Sheet,
} from "../ui";
import { AUTONOMY } from "../words";

const idOf = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

function ProjectSheet({
  project,
  onClose,
}: {
  project: Project | null;
  onClose(): void;
}) {
  const { projects } = useProjects();
  const [name, setName] = useState(project?.name ?? "");
  const [repoPath, setRepoPath] = useState(project?.repoPath ?? "");
  const [gitRemote, setGitRemote] = useState(project?.gitRemote ?? "");
  const [baseBranch, setBaseBranch] = useState(project?.baseBranch ?? "dev");
  const [repository, setRepository] = useState(
    project?.github?.repository ?? "",
  );
  const [models, setModels] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  async function send() {
    const id = project?.id ?? idOf(name);
    if (!project && projects.some((entry) => entry.id === id)) {
      setFailure({
        message: "Já existe um projeto com este nome.",
        reasons: [],
      });
      return;
    }
    setSending(true);
    setFailure(null);
    try {
      await saveProject(id, (before) => ({
        name: name.trim(),
        repoPath: repoPath.trim(),
        gitRemote: gitRemote.trim(),
        baseBranch: baseBranch.trim(),
        github: repository.trim()
          ? { ...before?.github, repository: repository.trim() }
          : (before?.github ?? null),
        policy: before?.policy ?? {
          autonomy: 2,
          allowedModels: models.split(/[\s,]+/).filter(Boolean),
          maxAttempts: 2,
        },
      }));
      if (!project) chooseProject(id);
      say(
        project
          ? "Projeto atualizado."
          : "Projeto criado. Confira as regras dele.",
        project ? null : { href: "#/rules", label: "Ver as regras" },
      );
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title={project ? project.name : "Novo projeto"}
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={sending}>
          {sending ? "Salvando…" : "Salvar"}
        </button>
      }
    >
      {failure && <Problem {...failure} />}
      <Field label="Nome" required value={name} onChange={setName} />
      <Field
        label="Pasta nas máquinas"
        required
        placeholder="/home/factory/projetos/loja"
        hint="Onde o repositório está clonado. Os trabalhos nunca mexem nesta pasta; cada um usa uma cópia própria."
        value={repoPath}
        onChange={setRepoPath}
      />
      <Field
        label="Endereço do Git"
        required
        placeholder="git@github.com:org/repo.git"
        value={gitRemote}
        onChange={setGitRemote}
      />
      <Field
        label="Ramo de onde os trabalhos partem"
        required
        hint="Por enquanto, só dev. Ele precisa existir no endereço do Git; levar para main é decisão sua."
        value={baseBranch}
        onChange={setBaseBranch}
      />
      <Field
        label="Repositório no GitHub"
        optional
        placeholder="org/repo"
        hint="Para abrir propostas de mudança, Issues e ler comentários."
        value={repository}
        onChange={setRepository}
      />
      {!project && (
        <Field
          label="Modelos permitidos"
          kind="long"
          rows={2}
          required
          placeholder="provedor/modelo#esforço"
          hint="Um por linha. Dá para mudar depois, em Regras."
          value={models}
          onChange={setModels}
        />
      )}
    </Sheet>
  );
}

export function Projects() {
  const { projects, current } = useProjects();
  const [editing, setEditing] = useState<Project | "new" | null>(null);
  return (
    <Page
      title="Projetos"
      lead="Os produtos em que a IntraCode trabalha. Cada um tem as suas regras, contas e chaves."
    >
      <div className="actions">
        <Button big tone="fill" onClick={() => setEditing("new")}>
          Novo projeto
        </Button>
      </div>
      <Section title="Todos">
        {projects.length ? (
          <Group lead="tiles">
            {projects.map((project) => (
              <Fold
                key={project.id}
                mark={<Tile icon="i-folder" tone={projectTone(project.id)} />}
                title={project.name}
                text={
                  project.id === current?.id && projects.length > 1
                    ? "É o que você está vendo"
                    : (project.github?.repository ?? "Sem GitHub")
                }
              >
                <p>
                  Parte de <code>{project.baseBranch}</code>, na pasta{" "}
                  <code>{project.repoPath}</code>.
                </p>
                <p>{AUTONOMY[project.policy.autonomy ?? 0]}.</p>
                <div className="dc-act">
                  {project.id !== current?.id && (
                    <Button
                      aria-label={`Ver só ${project.name}`}
                      onClick={() => chooseProject(project.id)}
                    >
                      Ver só este
                    </Button>
                  )}
                  <Button
                    aria-label={`Mudar ${project.name}`}
                    onClick={() => setEditing(project)}
                  >
                    Mudar
                  </Button>
                </div>
              </Fold>
            ))}
          </Group>
        ) : (
          <Empty>Nenhum projeto. Crie o primeiro.</Empty>
        )}
      </Section>
      {editing && (
        <ProjectSheet
          project={editing === "new" ? null : editing}
          onClose={() => setEditing(null)}
        />
      )}
    </Page>
  );
}
