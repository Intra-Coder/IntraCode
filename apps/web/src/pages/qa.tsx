import { useState } from "react";
import { useResource } from "../api";
import { Glyph, type GlyphName } from "../icons";
import {
  type Failure,
  failureOf,
  OperationButton,
  submitOperation,
} from "../operations";
import { useProjects } from "../project";
import { runLink, specLink, useRoute } from "../router";
import { say } from "../toast";
import type { Spec } from "../types";
import {
  Button,
  Empty,
  Field,
  Fold,
  Group,
  Loaded,
  Note,
  Options,
  Page,
  PrivateMedia,
  Problem,
  Row,
  Section,
  Sheet,
  short,
  Time,
} from "../ui";
import { capital, count } from "../words";
import { useWorkTitles } from "./decisions";

type Verdict = "fulfilled" | "failed" | "inconclusive";

interface Signal {
  kind: string;
  detail: string;
}
interface Trail {
  outcome: "reached" | "gave-up" | "unfinished";
  steps: {
    action: string;
    target: string;
    signals: Signal[];
    picture: string | null;
  }[];
  shortest: number | null;
  missed: {
    lookedFor: string;
    reason: string;
    existsSomewhere: boolean | null;
    appearsOnReload: boolean;
  } | null;
}
interface Execution {
  runId: string;
  intentionId: string | null;
  audits: boolean;
  runStatus: string;
  report: {
    audit: {
      findings: { id: string; address: string; detail: string }[];
      pages: string[];
      passed: string[];
    } | null;
    trail: Trail | null;
  } | null;
  files: { name: string; contentType: string }[];
}
interface Assessment {
  id: string;
  projectId: string;
  sourceRunId: string | null;
  specId: string | null;
  retestOf: string | null;
  address: string | null;
  commitSha: string | null;
  criteria: string[];
  plan: {
    intentions: {
      id: string;
      goal: string;
      criteria: number[];
      path: string[];
      maxDeviations: number;
      phone: boolean;
    }[];
    checks: { id: string }[];
  } | null;
  hypothesis: boolean;
  status: "running" | "finished" | "stopped";
  verdict: Verdict | null;
  issueNumber: number | null;
  reworkRunId: string | null;
  createdBy: string;
  createdAt: string;
  executions: Execution[];
}
interface Judged {
  id: string;
  verdict: Verdict;
  cause: string | null;
  reasons: string[];
}
interface AssessmentDetail {
  signals: Record<string, string>;
  causes: Record<string, string>;
  assessment: Assessment;
  sofar: { verdict: Verdict; reasons: string[]; intentions: Judged[] };
}

const VERDICTS: Record<Verdict, { glyph: GlyphName; label: string }> = {
  fulfilled: { glyph: "s-ok", label: "Cumprida" },
  failed: { glyph: "s-no", label: "Reprovada" },
  inconclusive: { glyph: "s-unk", label: "Inconclusiva" },
};
/** An open question is not a doubt: someone is still looking at it. */
const stateOf = ({
  status,
  verdict,
}: Pick<Assessment, "status" | "verdict">) =>
  status === "running"
    ? ({ glyph: "s-run", label: "Em andamento" } as const)
    : status === "stopped" || !verdict
      ? ({ glyph: "s-todo", label: "Parada, sem veredito" } as const)
      : VERDICTS[verdict];

function useNames() {
  const titles = useWorkTitles();
  const specs = useResource<Spec[]>("/api/specs").data;
  return (entry: Assessment) =>
    titles(entry.sourceRunId ?? "") ??
    specs?.find(({ id }) => id === entry.specId)?.title ??
    entry.address ??
    "O produto como está hoje";
}

const SUBJECTS = [
  { id: "spec", label: "Um plano", about: "Os critérios dele viram intenções" },
  { id: "pull", label: "Uma proposta de mudança", about: "Pelo número do PR" },
  {
    id: "address",
    label: "Um endereço no ar",
    about: "Só os que o projeto permite navegar",
  },
  {
    id: "base",
    label: "O produto como está",
    about: "O agente propõe as intenções e você confirma",
  },
] as const;

function StartSheet({ onClose }: { onClose(): void }) {
  const { projects, current } = useProjects();
  const specs = useResource<Spec[]>("/api/specs").data ?? [];
  const [chosen, setChosen] = useState("");
  const [subject, setSubject] =
    useState<(typeof SUBJECTS)[number]["id"]>("spec");
  const [value, setValue] = useState("");
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sending, setSending] = useState(false);
  const project =
    current ?? projects.find(({ id }) => id === chosen) ?? projects[0];
  const own = specs.filter(
    ({ projectId, currentVersion }) =>
      projectId === project?.id && currentVersion,
  );
  async function send() {
    setSending(true);
    setFailure(null);
    try {
      const result = await submitOperation("start-qa", project!.id, {
        reason: "Pedida pelo painel",
        ...(subject === "spec" ? { specId: value } : {}),
        ...(subject === "pull" ? { pullRequest: Number(value) } : {}),
        ...(subject === "address" ? { address: value.trim() } : {}),
      });
      const id =
        result.assessmentId ??
        (result.result as Record<string, unknown> | undefined)?.assessmentId;
      say(
        "A avaliação começou.",
        typeof id === "string"
          ? { href: `#/qa/${id}`, label: "Acompanhar" }
          : null,
      );
      onClose();
    } catch (error) {
      setFailure(failureOf(error));
      setSending(false);
    }
  }
  return (
    <Sheet
      title="Nova avaliação"
      onClose={onClose}
      onSubmit={() => void send()}
      action={
        <button type="submit" className="go" disabled={sending || !project}>
          {sending ? "Enviando…" : "Avaliar"}
        </button>
      }
    >
      <p className="quote">
        Agentes sem memória usam o produto como uma pessoa usaria. A IntraCode
        julga o que o navegador gravou, não o que eles contam.
      </p>
      {failure && <Problem {...failure} />}
      {!current && projects.length > 1 && (
        <Field
          label="Projeto"
          kind="select"
          value={project?.id ?? ""}
          onChange={setChosen}
          options={projects.map(({ id, name }) => ({ value: id, label: name }))}
        />
      )}
      <Options
        legend="O que avaliar"
        name="subject"
        value={subject}
        options={SUBJECTS}
        onChange={(id) => {
          setSubject(id);
          setValue("");
        }}
      />
      {subject === "spec" && (
        <Field
          label="Plano"
          kind="select"
          required
          value={value}
          onChange={setValue}
          options={[
            { value: "", label: own.length ? "Escolha…" : "Nenhum plano" },
            ...own.map(({ id, title }) => ({ value: id, label: title })),
          ]}
        />
      )}
      {subject === "pull" && (
        <Field
          label="Número do PR"
          kind="number"
          required
          value={value}
          onChange={setValue}
        />
      )}
      {subject === "address" && (
        <Field
          label="Endereço"
          required
          placeholder="https://homologacao.example.com"
          value={value}
          onChange={setValue}
        />
      )}
    </Sheet>
  );
}

function QaList() {
  const { filter, nameOf, current } = useProjects();
  const [starting, setStarting] = useState(false);
  const entries = useResource<{ assessments: Assessment[] }>(
    `/api/qa${filter ? `?${filter}` : ""}`,
  );
  const name = useNames();
  // Only the last word about each thing counts here.
  const all = entries.data?.assessments ?? [];
  const retested = new Set(all.map(({ retestOf }) => retestOf));
  const failing = all.filter(
    ({ id, verdict }) => verdict === "failed" && !retested.has(id),
  ).length;
  return (
    <Page
      title="QA"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead={
        <>
          As pessoas conseguem fazer o que vieram fazer?{" "}
          {entries.data &&
            all.length > 0 &&
            (failing ? (
              <b>
                {capital(count(failing, true))}{" "}
                {failing === 1 ? "avaliação reprovou" : "avaliações reprovaram"}{" "}
                e {failing === 1 ? "espera" : "esperam"} correção.
              </b>
            ) : (
              "Nenhuma reprovação em aberto."
            ))}
        </>
      }
    >
      <div className="actions">
        <Button big tone="fill" onClick={() => setStarting(true)}>
          Nova avaliação
        </Button>
      </div>
      <Section title="Avaliações">
        <Loaded resource={entries}>
          {({ assessments }) =>
            assessments.length === 0 ? (
              <Empty>Nenhuma avaliação ainda.</Empty>
            ) : (
              <Group lead="glyphs">
                {assessments.map((entry) => {
                  const { glyph, label } = stateOf(entry);
                  const intentions = entry.plan?.intentions.length;
                  return (
                    <Row
                      key={entry.id}
                      mark={<Glyph name={glyph} />}
                      title={name(entry)}
                      text={
                        <>
                          {label}
                          {entry.hypothesis &&
                            ", com intenções a confirmar"}.{" "}
                          <span className="when">
                            {!current && `${nameOf(entry.projectId)} · `}
                            {intentions &&
                              `${count(intentions, true)} ${intentions === 1 ? "intenção" : "intenções"} · `}
                            <Time at={entry.createdAt} />
                          </span>
                        </>
                      }
                      href={`#/qa/${entry.id}`}
                    />
                  );
                })}
              </Group>
            )
          }
        </Loaded>
      </Section>
      {starting && <StartSheet onClose={() => setStarting(false)} />}
    </Page>
  );
}

const fileOf = (runId: string, name: string) =>
  `/api/qa/files/${encodeURIComponent(runId)}/${encodeURIComponent(name)}`;

function TrailView({
  execution,
  order,
  signals,
}: {
  execution: Execution;
  order: number;
  signals: Record<string, string>;
}) {
  const trail = execution.report?.trail;
  const video = execution.files.find(({ contentType }) =>
    contentType.startsWith("video/"),
  );
  const pictures = trail?.steps.filter(({ picture }) => picture) ?? [];
  const last = pictures.at(-1);
  return (
    <Fold
      mark={
        <Glyph
          name={
            !trail
              ? "s-run"
              : trail.outcome === "reached"
                ? "s-ok"
                : trail.outcome === "gave-up"
                  ? "s-no"
                  : "s-unk"
          }
        />
      }
      title={`${order}ª pessoa`}
      text={
        !trail
          ? "Ainda está usando o produto."
          : trail.outcome === "reached"
            ? `Conseguiu em ${count(trail.steps.length)} passos.`
            : trail.outcome === "gave-up"
              ? `Desistiu depois de ${count(trail.steps.length)} passos.`
              : "Não terminou."
      }
    >
      {trail?.missed && (
        <Note glyph="s-claim">
          <p>
            Procurava “{trail.missed.lookedFor}”. {trail.missed.reason}
          </p>
          {trail.missed.existsSomewhere !== null && (
            <p className="sec f13">
              {trail.missed.existsSomewhere
                ? "O controle existe em outra tela."
                : "Nenhuma tela tem este controle."}
              {trail.missed.appearsOnReload &&
                " O resultado apareceu ao abrir a página de novo."}
            </p>
          )}
        </Note>
      )}
      {trail && trail.steps.length > 0 && (
        <ol className="steps">
          {trail.steps.map((step, index) => (
            <li key={index}>
              {step.action} <b className="cl">{step.target}</b>
              {step.signals.map((signal) => (
                <span key={signal.kind + signal.detail} className="flaw">
                  <Glyph name="s-no" />
                  {capital(signals[signal.kind] ?? signal.kind)}:{" "}
                  {signal.detail}
                </span>
              ))}
            </li>
          ))}
        </ol>
      )}
      <div className={video && last ? "pair" : "pair one"}>
        {video && (
          <figure>
            <figcaption>Vídeo do uso inteiro</figcaption>
            <div className="ph">
              <PrivateMedia
                video
                path={fileOf(execution.runId, video.name)}
                alt={`Vídeo da ${order}ª pessoa`}
              />
            </div>
          </figure>
        )}
        {last && (
          <figure>
            <figcaption>Última tela</figcaption>
            <div className="ph">
              <PrivateMedia
                path={fileOf(execution.runId, last.picture!)}
                alt={`Última tela da ${order}ª pessoa`}
              />
            </div>
          </figure>
        )}
      </div>
      <p>
        <a className="link" href={runLink(execution.runId)}>
          Abrir o trabalho
        </a>
      </p>
    </Fold>
  );
}

function Detail({ signals, causes, assessment, sofar }: AssessmentDetail) {
  const { nameOf } = useProjects();
  const name = useNames();
  const { glyph, label } = stateOf(assessment);
  const { plan, criteria, executions, status, verdict } = assessment;
  const running = status === "running";
  /** Reasons start with the name of an intention; the reader knows its goal. */
  const inWords = (reason: string) => {
    const goal = plan?.intentions.find(({ id }) =>
      reason.startsWith(`${id}: `),
    );
    return goal
      ? `“${capital(goal.goal)}”: ${reason.slice(goal.id.length + 2)}`
      : capital(reason);
  };
  const input = { assessmentId: assessment.id };
  const audit = executions.find(({ report }) => report?.audit)?.report?.audit;
  const asked = {
    projectId: assessment.projectId,
    input,
    about: name(assessment),
  };
  return (
    <Page
      question
      title={name(assessment)}
      eyebrow={`QA · ${nameOf(assessment.projectId)}`}
      lead={
        <span className="verdict">
          <Glyph name={glyph} />
          <span>
            <b className="cl">{label}.</b>{" "}
            {running
              ? "O que está abaixo ainda pode mudar."
              : status === "finished" && sofar.reasons.length > 0
                ? `${sofar.reasons.map(inWords).join(". ")}.`
                : verdict === "fulfilled" &&
                  "Todos os critérios têm prova, e as pessoas chegaram ao resultado."}
          </span>
        </span>
      }
    >
      <div className="actions">
        {verdict === "failed" && !assessment.reworkRunId && (
          <OperationButton big tone="fill" kind="report-qa" {...asked}>
            Pedir a correção
          </OperationButton>
        )}
        {assessment.hypothesis && status === "finished" && (
          <OperationButton
            big
            tone={verdict === "failed" ? "gray" : "fill"}
            kind="confirm-qa"
            {...asked}
          >
            Confirmar as intenções
          </OperationButton>
        )}
        {running && (
          <OperationButton big kind="stop-qa" {...asked}>
            Parar
          </OperationButton>
        )}
      </div>
      {assessment.hypothesis && (
        <Note glyph="s-claim">
          <p>
            <b>Estas intenções são um palpite do agente.</b> Ninguém disse que o
            produto deve fazer isto. Confirme se estiverem certas.
          </p>
        </Note>
      )}
      {!plan ? (
        <Empty>O agente ainda está propondo o que avaliar.</Empty>
      ) : (
        plan.intentions.map((intention) => {
          const judged = sofar.intentions.find(({ id }) => id === intention.id);
          const own = executions.filter(
            ({ intentionId }) => intentionId === intention.id,
          );
          const open = running && judged?.verdict === "inconclusive";
          const state = open || !judged ? null : VERDICTS[judged.verdict];
          return (
            <Section
              key={intention.id}
              title={capital(intention.goal)}
              aside={intention.phone ? "No celular" : undefined}
              note={
                intention.criteria.length > 0 &&
                `Prova: ${intention.criteria
                  .map((position) => criteria[position - 1])
                  .filter(Boolean)
                  .join(" · ")}`
              }
            >
              <Group lead="glyphs">
                <Row
                  mark={<Glyph name={state?.glyph ?? "s-run"} />}
                  title={state?.label ?? "Em andamento"}
                  text={
                    judged && !open
                      ? [
                          judged.cause &&
                            capital(causes[judged.cause] ?? judged.cause),
                          ...judged.reasons.map(capital),
                        ]
                          .filter(Boolean)
                          .join(". ") ||
                        `O caminho esperado tem ${count(intention.path.length)} passos.`
                      : "Pelo menos duas pessoas independentes precisam concordar."
                  }
                />
                {own.map((execution, index) => (
                  <TrailView
                    key={execution.runId}
                    execution={execution}
                    order={index + 1}
                    signals={signals}
                  />
                ))}
              </Group>
            </Section>
          );
        })
      )}
      <Section
        title="Verificação automática"
        note="Contratos, erros do servidor, acessibilidade e layout, sem agente nenhum."
      >
        {audit ? (
          audit.findings.length ? (
            <Group lead="glyphs">
              {audit.findings.map((finding) => (
                <Row
                  key={finding.id}
                  mark={<Glyph name="s-no" />}
                  title={capital(finding.detail)}
                  text={finding.address}
                />
              ))}
            </Group>
          ) : (
            <Group lead="glyphs">
              <Row
                mark={<Glyph name="s-ok" />}
                title="Nada de errado"
                text={`${capital(count(audit.pages.length, true))} ${audit.pages.length === 1 ? "tela vista" : "telas vistas"} e ${count(audit.passed.length)} ${audit.passed.length < 2 ? "contrato conferido" : "contratos conferidos"}`}
              />
            </Group>
          )
        ) : (
          <Empty>{running ? "Ainda não terminou." : "Não terminou."}</Empty>
        )}
      </Section>
      <Section title="Sobre esta avaliação">
        <Group>
          <Row
            title="Pedida por"
            value={assessment.createdBy}
            text={<Time at={assessment.createdAt} />}
          />
          {assessment.commitSha && (
            <Row
              title="Versão avaliada"
              value={<code>{short(assessment.commitSha)}</code>}
            />
          )}
          {assessment.specId && (
            <Row title="Plano de origem" href={specLink(assessment.specId)} />
          )}
          {assessment.sourceRunId && (
            <Row
              title="Entrega avaliada"
              href={runLink(assessment.sourceRunId)}
            />
          )}
          {assessment.retestOf && (
            <Row
              title="Avaliação anterior"
              href={`#/qa/${assessment.retestOf}`}
            />
          )}
          {assessment.issueNumber && (
            <Row title="Issue aberta" value={`#${assessment.issueNumber}`} />
          )}
          {assessment.reworkRunId && (
            <Row
              title="Correção pedida"
              href={runLink(assessment.reworkRunId)}
            />
          )}
        </Group>
      </Section>
    </Page>
  );
}

function QaPage({ id }: { id: string }) {
  const detail = useResource<AssessmentDetail>(
    `/api/qa/${encodeURIComponent(id)}`,
  );
  return <Loaded resource={detail}>{(data) => <Detail {...data} />}</Loaded>;
}

export function Qa() {
  const { id } = useRoute();
  return id ? <QaPage key={id} id={id} /> : <QaList />;
}
