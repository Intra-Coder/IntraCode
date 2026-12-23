import { useState } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import {
  type Failure,
  failureOf,
  OperationButton,
  submitOperation,
} from "../operations";
import { chooseProject, useProjects } from "../project";
import {
  LOCAL,
  PROCESS,
  SecretFold,
  type SecretDraft,
  SecretSheet,
  useVault,
  VaultNote,
} from "../secrets";
import { say } from "../toast";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  Loaded,
  Options,
  Page,
  Pick,
  Problem,
  Row,
  Section,
  Sheet,
  Time,
} from "../ui";
import { capital, count } from "../words";

interface Variables {
  variables: {
    name: string;
    kind: "plain" | "secret";
    value: string | null;
    secretId: string | null;
    expected: boolean;
    comment: string | null;
    updatedBy: string;
    updatedAt: string;
  }[];
  missing: { name: string; comment: string | null; example: string | null }[];
  expectedFrom: string | null;
}

interface Editing {
  name: string;
  value: string;
  /** Changing one keeps its name and its kind. */
  existing?: boolean;
  hint?: string | null;
}

const LOOKS_SECRET = /SECRET|TOKEN|PASSWORD|SENHA|KEY|CREDENTIAL|PRIVATE/i;

function VariableSheet({
  projectId,
  editing,
  onSecret,
  onClose,
}: {
  projectId: string;
  editing: Editing;
  onSecret(name: string): void;
  onClose(): void;
}) {
  const [name, setName] = useState(editing.name);
  const [value, setValue] = useState(editing.value);
  const [kind, setKind] = useState<"plain" | "secret">(
    !editing.existing && LOOKS_SECRET.test(editing.name) ? "secret" : "plain",
  );
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  async function send() {
    if (kind === "secret") return onSecret(name.trim());
    setSending(true);
    setFailure(null);
    try {
      await submitOperation("set-variable", projectId, {
        name: name.trim(),
        value,
        reason: "Definida pelo painel",
      });
      say("Variável salva. Vale a partir do próximo trabalho.");
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title={editing.existing ? editing.name : "Nova variável"}
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={sending}>
          {kind === "secret" ? "Continuar" : sending ? "Salvando…" : "Salvar"}
        </button>
      }
    >
      {editing.hint && <p className="quote">{editing.hint}</p>}
      {failure && <Problem {...failure} />}
      {!editing.existing && (
        <>
          <Field
            label="Nome"
            required
            placeholder="PAYMENT_PROVIDER"
            value={name}
            onChange={setName}
          />
          <Options
            legend="Quem vê o valor"
            name="kind"
            value={kind}
            onChange={setKind}
            options={[
              {
                id: "plain",
                label: "Todos",
                about: "O valor aparece aqui e para os agentes",
              },
              {
                id: "secret",
                label: "Só o projeto",
                about: "Vai para o Cofre e some daqui e dos registros",
              },
            ]}
          />
        </>
      )}
      {kind === "plain" && (
        <Field label="Valor" value={value} onChange={setValue} />
      )}
      {kind === "secret" && (
        <p className="foot">
          O agente escreve o código que recebe esta variável, então poderia ler
          o valor. Guarde aqui só chaves de teste, que dá para trocar.
        </p>
      )}
    </Sheet>
  );
}

export function Variables() {
  const { projects, current } = useProjects();
  const project = current ?? projects[0];
  const vault = useVault();
  const variables = useResource<Variables>(
    project
      ? `/api/projects/${encodeURIComponent(project.id)}/variables`
      : null,
  );
  const [editing, setEditing] = useState<Editing | null>(null);
  const [secret, setSecret] = useState<SecretDraft | null>(null);
  const missing = variables.data?.missing ?? [];
  return (
    <Page
      title="Variáveis"
      eyebrow={project?.name}
      lead={
        <>
          O que o projeto recebe quando um trabalho o roda.{" "}
          {missing.length > 0 && (
            <b>
              {missing.length === 1
                ? "Falta uma"
                : `Faltam ${count(missing.length, true)}`}{" "}
              que o projeto pede.
            </b>
          )}
        </>
      }
      aside={
        !current && projects.length > 1 ? (
          <Pick
            label="Projeto"
            value={project?.id ?? ""}
            onChange={chooseProject}
            options={projects.map(({ id, name }) => ({
              value: id,
              label: name,
            }))}
          />
        ) : undefined
      }
    >
      <VaultNote vault={vault.data} />
      {project && (
        <div className="actions">
          <Button
            big
            tone="fill"
            onClick={() => setEditing({ name: "", value: "" })}
          >
            Nova variável
          </Button>
        </div>
      )}
      {missing.length > 0 && (
        <Section
          title="Faltam"
          aside={`Lidas de ${variables.data!.expectedFrom?.split(":").at(-1)}`}
        >
          <Group lead="glyphs">
            {missing.map((entry) => (
              <Row
                key={entry.name}
                mark={<Glyph name="s-todo" />}
                title={<code>{entry.name}</code>}
                text={
                  entry.comment ??
                  (entry.example
                    ? `Exemplo: ${entry.example}`
                    : "Sem descrição")
                }
                action={
                  entry.name.startsWith("SEED_") ? (
                    <a className="pill gray" href="#/accounts">
                      <span>Criar conta</span>
                    </a>
                  ) : (
                    <Button
                      aria-label={`Preencher ${entry.name}`}
                      onClick={() =>
                        setEditing({
                          name: entry.name,
                          value: "",
                          // Filled in, an example would be saved as the value.
                          hint: [
                            entry.comment,
                            entry.example && `Exemplo: ${entry.example}`,
                          ]
                            .filter(Boolean)
                            .join(". "),
                        })
                      }
                    >
                      Preencher
                    </Button>
                  )
                }
              />
            ))}
          </Group>
        </Section>
      )}
      <Section
        title="Definidas"
        note="Valem só dentro dos trabalhos da IntraCode, em ambiente de teste. As de produção continuam onde o projeto roda."
      >
        <Loaded resource={variables}>
          {(data) =>
            data.variables.length ? (
              <Group lead="glyphs">
                {data.variables.map((entry) => {
                  const stored = vault.data?.secrets.find(
                    ({ id }) => id === entry.secretId,
                  );
                  if (stored)
                    return (
                      <SecretFold
                        key={entry.name}
                        secret={stored}
                        vault={vault.data!}
                        about={entry.comment ?? "Guardada no Cofre"}
                      />
                    );
                  return (
                    <Fold
                      key={entry.name}
                      mark={<Glyph name="s-ok" />}
                      title={<code>{entry.name}</code>}
                      text={
                        entry.kind === "secret"
                          ? "Guardada no Cofre"
                          : entry.value || "Vazia"
                      }
                    >
                      {entry.comment && <p>{capital(entry.comment)}</p>}
                      <p>
                        Definida por {entry.updatedBy}{" "}
                        <Time at={entry.updatedAt} />.
                      </p>
                      <div className="dc-act">
                        <Button
                          onClick={() =>
                            setEditing({
                              name: entry.name,
                              value: entry.value ?? "",
                              existing: true,
                              hint: entry.comment,
                            })
                          }
                        >
                          Mudar
                        </Button>
                        <OperationButton
                          kind="remove-variable"
                          projectId={project!.id}
                          input={{
                            name: entry.name,
                            reason: "Removida pelo painel",
                          }}
                          about={entry.name}
                          tone="danger"
                        >
                          Remover
                        </OperationButton>
                      </div>
                    </Fold>
                  );
                })}
              </Group>
            ) : (
              <Empty>Nenhuma variável definida.</Empty>
            )
          }
        </Loaded>
      </Section>
      {editing && project && (
        <VariableSheet
          projectId={project.id}
          editing={editing}
          onClose={() => setEditing(null)}
          onSecret={(name) => {
            setEditing(null);
            setSecret({
              kind: "variable" as SecretDraft["kind"],
              title: name,
              name,
              projectId: project.id,
              environment: "test",
              origins: LOCAL,
              grant: {
                actions: [PROCESS],
                label: "Entregar ao projeto",
                hint: "Sem isto, nenhum trabalho recebe a variável. Vale por 30 dias.",
              },
            });
          }}
        />
      )}
      {secret && <SecretSheet draft={secret} onClose={() => setSecret(null)} />}
    </Page>
  );
}
