import { useState } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import {
  type Failure,
  failureOf,
  OperationButton,
  submitOperation,
} from "../operations";
import { useProjects } from "../project";
import { runLink, specLink, useRoute } from "../router";
import type { Run, Spec, SpecTurn } from "../types";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  Loaded,
  Note,
  Page,
  Problem,
  Row,
  Section,
  Time,
} from "../ui";
import { count, isActive, list, situation } from "../words";

const stateOf = (spec: Spec) =>
  spec.missionId
    ? ({ glyph: "s-run", label: "Em construção" } as const)
    : spec.approvedVersion
      ? ({ glyph: "s-ok", label: "Aprovado" } as const)
      : isActive(spec.turns.at(-1)?.runStatus ?? "")
        ? ({
            glyph: "s-run",
            label: "O arquiteto está lendo o projeto",
          } as const)
        : ({ glyph: "s-wait", label: "Em conversa" } as const);

function SpecList() {
  const { of, nameOf, current } = useProjects();
  const specs = useResource<Spec[]>("/api/specs");
  return (
    <Page
      title="Planejar"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead="Conte o que você quer. Um agente lê o projeto e devolve um plano com critérios; nada muda no código até você aprovar."
    >
      <div className="actions">
        <OperationButton
          tone="fill"
          big
          kind="discuss-spec"
          projectId={current?.id}
          ask={["title", "runnerId", "model"]}
        >
          Novo planejamento
        </OperationButton>
      </div>
      <Section title="Planos">
        <Loaded resource={specs}>
          {(all) => {
            const mine = all.filter(of);
            return mine.length === 0 ? (
              <Empty>Nenhum plano ainda.</Empty>
            ) : (
              <Group lead="glyphs">
                {mine.map((spec) => {
                  const { glyph, label } = stateOf(spec);
                  return (
                    <Row
                      key={spec.id}
                      mark={<Glyph name={glyph} />}
                      title={spec.title}
                      text={
                        <>
                          {label}.{" "}
                          <span className="when">
                            {!current && `${nameOf(spec.projectId)} · `}
                            {count(spec.turns.length, true)}{" "}
                            {spec.turns.length === 1 ? "mensagem" : "mensagens"}{" "}
                            · <Time at={spec.createdAt} />
                          </span>
                        </>
                      }
                      href={specLink(spec.id)}
                    />
                  );
                })}
              </Group>
            );
          }}
        </Loaded>
      </Section>
    </Page>
  );
}

function Turn({ turn }: { turn: SpecTurn }) {
  const waiting = isActive(turn.runStatus ?? "");
  return (
    <li className="turn">
      <div className="msg me">
        <span className="sr">{turn.actor}: </span>
        <p>{turn.message}</p>
      </div>
      <div className="msg ag">
        <span className="sr">Arquiteto: </span>
        <p>
          {turn.reply ??
            (turn.document
              ? "Atualizei o plano."
              : waiting
                ? turn.runStatus === "queued"
                  ? "Esperando uma máquina…"
                  : "Lendo o projeto…"
                : "Não consegui responder. Envie a mensagem de novo.")}
        </p>
        <p className="sec f13">
          <Time at={turn.createdAt} />
          {turn.runId && (
            <>
              {" · "}
              <a className="link" href={runLink(turn.runId)}>
                Ver o trabalho
              </a>
            </>
          )}
        </p>
      </div>
    </li>
  );
}

function Composer({ spec }: { spec: Spec }) {
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const waiting = isActive(spec.turns.at(-1)?.runStatus ?? "");
  async function send() {
    setSending(true);
    setFailure(null);
    try {
      await submitOperation("discuss-spec", spec.projectId, {
        specId: spec.id,
        message,
      });
      setMessage("");
    } catch (error) {
      setFailure(failureOf(error));
    } finally {
      setSending(false);
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void send();
      }}
    >
      <Field
        label="Mensagem ao arquiteto"
        kind="long"
        rows={3}
        required
        value={message}
        placeholder="Responda ou peça uma mudança no plano"
        onChange={setMessage}
      />
      {failure && <Problem {...failure} />}
      <Button type="submit" tone="fill" disabled={sending || waiting}>
        {waiting ? "Esperando o arquiteto" : "Enviar"}
      </Button>
    </form>
  );
}

const Items = ({ title, items }: { title: string; items: string[] }) =>
  items.length === 0 ? null : (
    <Section title={title}>
      <Group>
        {items.map((item) => (
          <Row key={item} title={item} />
        ))}
      </Group>
    </Section>
  );

function Slices({ spec }: { spec: Spec }) {
  const runs = useResource<Run[]>("/api/runs?limit=200").data ?? [];
  const slices = spec.slices ?? [];
  const names = new Map(slices.map(({ key, title }) => [key, title]));
  if (!slices.length) return null;
  return (
    <Section
      title="Partes"
      aside={`${slices.length}`}
      note="Cada parte vira um trabalho. Uma parte só começa quando as de que ela depende terminam."
    >
      <Group lead="glyphs">
        {slices.map((slice) => {
          const run = runs.find(({ sliceId }) => sliceId === slice.id);
          const where = run && situation(run);
          return (
            <Fold
              key={slice.id}
              mark={<Glyph name={where?.glyph ?? "s-todo"} />}
              title={slice.title}
              text={where?.text ?? "Ainda não começou."}
            >
              <ul className="bullets">
                {slice.readinessCriteria.map((criterion) => (
                  <li key={criterion}>{criterion}</li>
                ))}
              </ul>
              {slice.dependencies.length > 0 && (
                <p>
                  Depois de{" "}
                  {list(slice.dependencies.map((key) => names.get(key) ?? key))}
                  .
                </p>
              )}
              {slice.githubIssueNumber && (
                <p>Issue #{slice.githubIssueNumber}</p>
              )}
              {run && (
                <p>
                  <a className="link" href={runLink(run.id)}>
                    Abrir o trabalho
                  </a>
                </p>
              )}
            </Fold>
          );
        })}
      </Group>
    </Section>
  );
}

function SpecDetail({ spec }: { spec: Spec }) {
  const { projects, nameOf } = useProjects();
  const turn = spec.turns.find(
    ({ version }) => version === spec.currentVersion,
  );
  const document = turn?.document;
  const questions = document?.questions ?? [];
  const project = projects.find(({ id }) => id === spec.projectId);
  const fixed = { specId: spec.id, version: spec.currentVersion };
  const { label } = stateOf(spec);
  return (
    <Page
      question
      title={spec.title}
      eyebrow={`Plano · ${nameOf(spec.projectId)}`}
      lead={
        <>
          <b>{label}.</b>{" "}
          {document &&
            `Versão ${spec.currentVersion}${spec.issue ? `, na Issue ${spec.issue.repository}#${spec.issue.number}` : ""}.`}
        </>
      }
    >
      {document && questions.length === 0 && (
        <div className="actions">
          {!spec.missionId && (
            <OperationButton
              tone="fill"
              big
              kind="dispatch-spec"
              projectId={spec.projectId}
              input={fixed}
              about={spec.title}
              ask={["runnerId", "model"]}
            >
              Aprovar e começar
            </OperationButton>
          )}
          {project?.github?.repository && !spec.issue && (
            <OperationButton
              big
              kind="publish-spec"
              projectId={spec.projectId}
              input={fixed}
              about={spec.title}
            >
              Publicar no GitHub
            </OperationButton>
          )}
        </div>
      )}
      {questions.length > 0 && (
        <Note glyph="s-wait">
          <p>
            <b>O arquiteto precisa saber antes de você aprovar:</b>
          </p>
          <ul className="bullets">
            {questions.map((question) => (
              <li key={question}>{question}</li>
            ))}
          </ul>
        </Note>
      )}
      <div className="run-grid">
        <div className="run-main">
          {document ? (
            <>
              <Section title="Objetivo">
                <Group>
                  <Row title={document.goal} />
                </Group>
              </Section>
              <Items title="Quando está pronto" items={document.criteria} />
              <Slices spec={spec} />
              <Items title="Decisões do plano" items={document.decisions} />
              <Items title="Fica de fora" items={document.outOfScope} />
            </>
          ) : (
            <Empty>O plano aparece aqui depois da primeira resposta.</Empty>
          )}
        </div>
        <div className="run-side">
          <Section title="Conversa">
            <ol className="conversation">
              {spec.turns.map((entry) => (
                <Turn key={entry.version} turn={entry} />
              ))}
            </ol>
            {spec.approvedVersion === null ? (
              <Composer spec={spec} />
            ) : (
              <p className="foot">
                {spec.approvedBy} aprovou a versão {spec.approvedVersion}. Para
                mudar o plano, comece outro planejamento.
              </p>
            )}
          </Section>
        </div>
      </div>
    </Page>
  );
}

function SpecPage({ id }: { id: string }) {
  const spec = useResource<Spec>(`/api/specs/${encodeURIComponent(id)}`);
  return (
    <Loaded resource={spec}>{(data) => <SpecDetail spec={data} />}</Loaded>
  );
}

export function Planning() {
  const { id } = useRoute();
  return id ? <SpecPage key={id} id={id} /> : <SpecList />;
}
