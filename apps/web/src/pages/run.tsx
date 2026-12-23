import { type ReactNode, useEffect, useRef, useState } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import { type FactoryEvent, useRunEvents } from "../live";
import { OperationButton } from "../operations";
import { useProjects } from "../project";
import { runLink } from "../router";
import type {
  Acceptance,
  Finding,
  Proof,
  Publication,
  Run,
  Status,
} from "../types";
import {
  Empty,
  Fold,
  Group,
  integer,
  Loaded,
  money,
  Page,
  PrivateMedia,
  Problem,
  Row,
  Search,
  Section,
  Segments,
  short,
  Time,
} from "../ui";
import {
  capital,
  CERTAINTY,
  type Certainty,
  eventText,
  isActive,
  minutes,
  proofName,
  reasonList,
  reasonText,
  situation,
  STAGES,
  taskName,
  WRITES,
} from "../words";
import { ChoiceCard, useChoices } from "./decisions";

interface VisualFinding {
  severity: string;
  scenario: string;
  device: { name: string };
  referenceVersion: number;
  deviation: string;
}

interface RunDetail {
  run: Run;
  acceptance: Acceptance | null;
  proofs: Proof[];
  publication: Publication | null;
  events: FactoryEvent[];
  artifacts: {
    id: string;
    kind: string;
    checksum: string;
    createdAt: string;
  }[];
  review: { verdict: string | null; findings: Finding[] } | null;
  lineage: { steps?: { runId: string; task?: string; status?: string }[] };
  usage: {
    id: string;
    attempt: number;
    provider: string | null;
    model: string;
    effort: string | null;
    tokens: Record<string, number | null> | null;
    costUsd: number | null;
    durationMs: number | null;
    outcome: string;
  }[];
  visualEvidence: {
    id: string;
    role: string;
    scenario: string | null;
    device: string | null;
    width: number;
    height: number;
  }[];
  visualReview: {
    reviewRunId: string;
    sourceRunId: string;
    status: string;
    verdict: string | null;
    validity: string;
    staleReason: string | null;
    baseRef: string;
    baseCommit: string;
    evaluatedCommit: string;
    references: { referenceId: string; referenceVersion: number }[];
    captures: unknown[];
    findings: VisualFinding[];
  } | null;
  failure: { category: string; cause: string; retryable: boolean } | null;
}

/** What the operator can do now. The Orchestrator still decides if it may. */
function Actions({ detail }: { detail: RunDetail }) {
  const { run, publication, acceptance } = detail;
  const common = {
    projectId: run.projectId,
    input: { runId: run.id },
    about: run.title,
    big: true,
  };
  const delivered = run.status === "succeeded" && WRITES.includes(run.task);
  const done = (state: string) =>
    acceptance?.states.some((entry) => entry.state === state && entry.achieved);
  const integrated = done("delivery-integrated");
  return (
    <div className="actions">
      {run.status === "blocked" && (
        <>
          <OperationButton
            kind="respond-to-blocked"
            tone="fill"
            {...common}
            input={{ runId: run.id, reason: "Resposta pelo painel" }}
            about={reasonText(run.error ?? run.title)}
          >
            Responder
          </OperationButton>
          <OperationButton
            kind="retry-blocked-run"
            ask={["reason"]}
            {...common}
          >
            Tentar de novo
          </OperationButton>
        </>
      )}
      {["failed", "cancelled", "expired"].includes(run.status) && (
        <OperationButton
          kind="create-trigger"
          projectId={run.projectId}
          big
          tone="fill"
          suggested={{
            task: run.task,
            ticketRef: run.ticketRef,
            prompt: run.prompt,
          }}
          ask={["prompt", "runnerId", "model"]}
        >
          Pedir de novo
        </OperationButton>
      )}
      {delivered && publication && !integrated && (
        <OperationButton kind="authorize-integration" tone="fill" {...common}>
          Autorizar integração
        </OperationButton>
      )}
      {integrated && !done("delivery-published") && (
        <OperationButton
          kind="authorize-publication"
          ask={["reason"]}
          {...common}
        >
          Publicar
        </OperationButton>
      )}
      {delivered && (
        <>
          <OperationButton
            kind="request-rework"
            ask={["file", "line"]}
            {...common}
          >
            Pedir correção
          </OperationButton>
          <OperationButton kind="start-qa" {...common}>
            Avaliar com QA
          </OperationButton>
        </>
      )}
      {run.status === "queued" && (
        <OperationButton
          kind="redirect-run"
          ask={["runnerId", "model"]}
          {...common}
        >
          Mudar máquina
        </OperationButton>
      )}
      {isActive(run.status) && (
        <OperationButton kind="cancel-run" {...common} tone="danger">
          Cancelar
        </OperationButton>
      )}
    </div>
  );
}

/** The five states of a delivery: where it stopped, and what is missing. */
function Path({ acceptance, run }: { acceptance: Acceptance; run: Run }) {
  const at = acceptance.states.findIndex(({ achieved }) => !achieved);
  const missing = reasonList(acceptance.reasons);
  return (
    <Section
      title="Caminho da entrega"
      aside={
        at < 0
          ? "Chegou ao fim"
          : `Passo ${at + 1} de ${acceptance.states.length}`
      }
    >
      <ol className="group glyphs steps" aria-label="Estados de aceite">
        {acceptance.states.map(({ state, label, achieved }, index) => {
          const { name, ahead } = STAGES[state] ?? { name: label, ahead: "" };
          const here = index === at;
          return (
            <li
              key={state}
              className={`row ${here ? "cur" : achieved ? "" : "todo"}`}
              aria-current={here ? "step" : undefined}
            >
              <Glyph
                name={
                  achieved
                    ? "s-ok"
                    : here
                      ? isActive(run.status)
                        ? "s-run"
                        : "s-wait"
                      : "s-todo"
                }
                label={achieved ? "Provado" : here ? "Está aqui" : "Ainda não"}
              />
              <div className="rt">
                <span className="t">{name}</span>
                {!achieved && <span className="s">{ahead}</span>}
                {here && missing && !isActive(run.status) && (
                  <p className="why">
                    {acceptance.allowed ? "Falta: " : "O que impede: "}
                    {missing}.
                  </p>
                )}
              </div>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

interface Fact {
  title: string;
  text: ReactNode;
  detail?: ReactNode;
}

const Facts = ({ sure, facts }: { sure: Certainty; facts: Fact[] }) =>
  facts.length === 0 ? null : (
    <>
      <p className="gh">
        <b>{CERTAINTY[sure].label}</b> · {CERTAINTY[sure].about}
      </p>
      <Group lead="glyphs">
        {facts.map(({ title, text, detail }) =>
          detail ? (
            <Fold
              key={title}
              mark={<Glyph name={CERTAINTY[sure].glyph} />}
              title={title}
              text={text}
            >
              {detail}
            </Fold>
          ) : (
            <Row
              key={title}
              mark={<Glyph name={CERTAINTY[sure].glyph} />}
              title={title}
              text={text}
            />
          ),
        )}
      </Group>
    </>
  );

/** What is proven, what only the agent says, and what nobody knows. */
function Known({ detail }: { detail: RunDetail }) {
  const { run, proofs, acceptance, usage } = detail;
  const { titleOf } = PROOF_WORDS;
  const proven = proofs
    .filter(({ validity }) => validity === "current")
    .map((proof) => ({
      title: titleOf(proof.kind),
      text: PROOF_WORDS.about[proof.kind] ?? "Registrada pela IntraCode.",
      detail: (
        <p>
          Vale para a versão <code>{short(proof.evaluatedCommit)}</code>.
        </p>
      ),
    }));
  const claimed =
    run.status === "succeeded" && WRITES.includes(run.task)
      ? [
          {
            title: "“Fiz o que foi pedido”",
            text: "É o relato do agente ao encerrar. As provas acima são o que a IntraCode conferiu.",
          },
        ]
      : [];
  const unknown: Fact[] = [
    ...proofs
      .filter(({ validity }) => validity !== "current")
      .map((proof) => ({
        title: `${titleOf(proof.kind)} venceu`,
        text: `${capital(reasonText(proof.staleReason ?? "stale-proof"))}.`,
      })),
    ...(acceptance?.missingKinds ?? [])
      .filter((kind) => !proofs.some((proof) => proof.kind === kind))
      .map((kind) => ({
        title: titleOf(kind),
        text: "Ainda não foi feita.",
      })),
    ...(usage.some(({ costUsd }) => costUsd === null)
      ? [
          {
            title: "O custo exato",
            text: "Uma das tentativas veio sem valor.",
          },
        ]
      : []),
  ];
  if (!proven.length && !claimed.length && !unknown.length) return null;
  return (
    <Section title="O que se sabe">
      <Facts sure="proven" facts={proven} />
      <Facts sure="claimed" facts={claimed} />
      <Facts sure="unknown" facts={unknown} />
    </Section>
  );
}
const PROOF_WORDS = {
  titleOf: proofName,
  about: {
    delivery: "O resultado está guardado fora da máquina e pode ser refeito.",
    verification: "Rodadas pela IntraCode, não pelo agente.",
    review: "Quem revisou não escreveu o código.",
    validation: "A entrega combina com a versão atual do projeto.",
  } as Record<string, string>,
};

const summary = (data: Record<string, unknown>) =>
  Object.entries(data)
    .filter(([, value]) =>
      ["string", "number", "boolean"].includes(typeof value),
    )
    .map(([key, value]) => `${key}=${String(value)}`)
    .join("  ");

const clock = (at: string) =>
  new Date(at).toLocaleTimeString("pt-BR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

function Log({ events }: { events: FactoryEvent[] }) {
  const [query, setQuery] = useState("");
  const [follow, setFollow] = useState(true);
  const box = useRef<HTMLDivElement>(null);
  const needle = query.toLowerCase();
  const visible = events.filter(
    (event) =>
      !needle ||
      `${event.type} ${eventText(event.type) ?? ""} ${JSON.stringify(event.data)}`
        .toLowerCase()
        .includes(needle),
  );
  useEffect(() => {
    if (follow) box.current?.scrollTo(0, box.current.scrollHeight);
  }, [follow, visible.length]);
  return (
    <>
      <Search label="Filtrar o registro" value={query} onChange={setQuery} />
      <label className="check">
        <input
          type="checkbox"
          checked={follow}
          onChange={(event) => setFollow(event.target.checked)}
        />
        <span>Acompanhar o fim</span>
      </label>
      <div
        className="events"
        role="log"
        aria-label="Registro do trabalho"
        tabIndex={0}
        ref={box}
      >
        {visible.map((event) => (
          <details key={event.id}>
            <summary>
              <time dateTime={event.createdAt}>{clock(event.createdAt)}</time>
              <span>
                {eventText(event.type) ?? <code>{event.type}</code>}{" "}
                <span className="sec f13">{summary(event.data)}</span>
              </span>
            </summary>
            <pre>
              {event.type} {JSON.stringify(event.data, null, 2)}
            </pre>
          </details>
        ))}
      </div>
    </>
  );
}

interface DiffFile {
  path: string;
  additions: number;
  deletions: number;
  patch: string | null;
}

function Diff({ runId }: { runId: string }) {
  const diff = useResource<{ files: DiffFile[] }>(`/api/runs/${runId}/diff`);
  if (diff.error && !diff.data)
    return <p>As mudanças não estão disponíveis: {diff.error}</p>;
  return (
    <Loaded resource={diff}>
      {({ files }) =>
        files.length ? (
          files.map((file) => (
            <details key={file.path} className="file" open={files.length <= 8}>
              <summary>
                <code>{file.path}</code>
                <span className="num">
                  <span className="added">+{file.additions}</span>{" "}
                  <span className="removed">−{file.deletions}</span>
                </span>
              </summary>
              {file.patch === null ? (
                <p>Arquivo binário ou grande demais para mostrar.</p>
              ) : (
                <pre
                  className="diff"
                  tabIndex={0}
                  aria-label={`Mudanças em ${file.path}`}
                >
                  {file.patch.split("\n").map((line, index) => (
                    <span
                      key={index}
                      className={
                        { "@": "hunk", "+": "added", "-": "removed" }[
                          line[0] ?? ""
                        ]
                      }
                    >
                      {line}
                      {"\n"}
                    </span>
                  ))}
                </pre>
              )}
            </details>
          ))
        ) : (
          <p>A entrega não mudou arquivos.</p>
        )
      }
    </Loaded>
  );
}

const SEVERITY: Record<string, string> = {
  critical: "Grave",
  high: "Importante",
  medium: "Média",
  low: "Pequena",
  blocker: "Impede a entrega",
};
const severityName = (value: string) =>
  SEVERITY[value.toLowerCase()] ?? capital(value);

function Reviews({ detail }: { detail: RunDetail }) {
  const { run, review, visualReview, publication } = detail;
  const comments = useResource<{
    feedback: {
      id: number;
      author: string;
      file: string | null;
      line: number | null;
      body: string;
    }[];
  }>(publication?.prNumber ? `/api/runs/${run.id}/pr-feedback` : null);
  if (!review && !visualReview && !publication?.prNumber) return null;
  const place = (file: string | null, line: number | null) =>
    file && (
      <code>
        {file}
        {line !== null && `:${line}`}
      </code>
    );
  return (
    <>
      {review && (
        <Section
          title="Revisão"
          aside={
            review.verdict === "approved"
              ? "Aprovada"
              : review.verdict
                ? "Encontrou problemas"
                : "Em andamento"
          }
        >
          {review.findings.length ? (
            <Group>
              {review.findings.map((finding, index) => (
                <Row
                  key={index}
                  title={finding.description}
                  text={
                    <>
                      {severityName(finding.severity)} ·{" "}
                      {place(finding.file, finding.line)}
                    </>
                  }
                />
              ))}
            </Group>
          ) : (
            <p className="sub-lead">
              Outro agente revisou e não deixou problema em aberto.
            </p>
          )}
        </Section>
      )}
      {visualReview && (
        <Section
          title="Revisão das telas"
          aside={
            visualReview.validity !== "current"
              ? "Vencida"
              : visualReview.verdict === "approved"
                ? "Aprovada"
                : visualReview.verdict
                  ? "Encontrou diferenças"
                  : "Em andamento"
          }
        >
          <p className="sub-lead">
            {visualReview.validity !== "current" &&
              `${capital(reasonText(visualReview.staleReason ?? "visual-review-stale"))}. `}
            {visualReview.captures.length > 0 &&
              `Comparou ${integer(visualReview.captures.length)} capturas com ${integer(visualReview.references.length)} referências. `}
            Vale para a versão{" "}
            <code>{short(visualReview.evaluatedCommit)}</code>.
          </p>
          <Group>
            {visualReview.findings.map((finding, index) => (
              <Row
                key={index}
                title={finding.deviation}
                text={`${severityName(finding.severity)} · ${finding.scenario} · ${finding.device.name} · referência ${finding.referenceVersion}`}
              />
            ))}
            <Row
              title={
                run.id === visualReview.reviewRunId
                  ? "A entrega revisada"
                  : "O trabalho de revisão"
              }
              href={runLink(
                run.id === visualReview.reviewRunId
                  ? visualReview.sourceRunId
                  : visualReview.reviewRunId,
              )}
            />
          </Group>
        </Section>
      )}
      {publication?.prNumber && (
        <Section title="Comentários no GitHub">
          <Loaded resource={comments}>
            {({ feedback }) =>
              feedback.length ? (
                <Group>
                  {feedback.map((comment) => (
                    <Row
                      key={comment.id}
                      title={comment.body}
                      text={
                        <>
                          {comment.author} {place(comment.file, comment.line)}
                        </>
                      }
                      action={
                        <OperationButton
                          kind="request-rework"
                          projectId={run.projectId}
                          input={{ runId: run.id }}
                          about={run.title}
                          ask={["file", "line"]}
                          suggested={{
                            feedback: comment.body,
                            file: comment.file ?? "",
                            line: comment.line?.toString() ?? "",
                            reason: `Comentário ${comment.id} do PR #${publication.prNumber}`,
                          }}
                        >
                          Pedir correção
                        </OperationButton>
                      }
                    />
                  ))}
                </Group>
              ) : (
                <Empty>Ninguém comentou a proposta de mudança.</Empty>
              )
            }
          </Loaded>
        </Section>
      )}
    </>
  );
}

const ROLES: Record<string, string> = {
  before: "Antes",
  after: "Depois",
  reference: "Referência",
  capture: "Como ficou",
  current: "Como ficou",
};

function Shots({ detail }: { detail: RunDetail }) {
  const { run, visualEvidence } = detail;
  const devices = [
    ...new Set(visualEvidence.map(({ device }) => device ?? "Tela")),
  ];
  const [device, setDevice] = useState(devices[0]);
  if (!visualEvidence.length) return null;
  const shown = visualEvidence.filter(
    (item) => (item.device ?? "Tela") === device,
  );
  return (
    <Section title="Telas">
      <div className="shots">
        {devices.length > 1 && (
          <Segments
            label="Aparelho das capturas"
            options={devices.map((id) => ({ id, label: id }))}
            value={device!}
            onSelect={setDevice}
          />
        )}
        <div className={shown.length > 1 ? "pair" : "pair one"}>
          {shown.map((item) => (
            <figure key={item.id}>
              <figcaption>
                {ROLES[item.role] ?? capital(item.role)}
                {item.scenario && ` · ${item.scenario}`}
              </figcaption>
              <div className="ph">
                <PrivateMedia
                  path={`/api/runs/${run.id}/visual-evidence/${item.id}/original`}
                  alt={`${ROLES[item.role] ?? item.role}: ${item.scenario ?? run.title}, em ${item.device ?? "uma tela"} de ${item.width} por ${item.height}`}
                />
              </div>
            </figure>
          ))}
        </div>
      </div>
    </Section>
  );
}

const OUTCOMES: Record<string, string> = {
  succeeded: "Terminou",
  success: "Terminou",
  failed: "Não terminou",
  error: "Não terminou",
};

function Cost({ detail }: { detail: RunDetail }) {
  const { run, usage } = detail;
  const runners = useResource<Status>("/api/status").data?.runners ?? [];
  const known = usage.filter(({ costUsd }) => costUsd !== null);
  const total = known.reduce((sum, { costUsd }) => sum + costUsd!, 0);
  const machine =
    runners.find(({ id }) => id === run.assignedRunner)?.name ??
    run.assignedRunner;
  return (
    <Section title="Custo e duração">
      <Group lead="kv">
        <Row
          title="Duração"
          value={
            run.startedAt
              ? minutes(
                  Date.parse(run.finishedAt ?? new Date().toISOString()) -
                    Date.parse(run.startedAt),
                )
              : "Não começou"
          }
        />
        <Row
          title="Custo"
          value={
            usage.length === 0
              ? "Nenhum ainda"
              : known.length === 0
                ? "Ninguém sabe"
                : `${known.length < usage.length ? "ao menos " : ""}${money(total)}`
          }
        />
        {usage.length > 0 && (
          <Fold title="Tentativas" value={usage.length}>
            <ul className="sub">
              {usage.map((entry) => (
                <li key={entry.id}>
                  <span>
                    <b>{entry.attempt}ª tentativa</b>
                    {entry.durationMs !== null &&
                      `, ${minutes(entry.durationMs)}`}
                    . {OUTCOMES[entry.outcome] ?? reasonText(entry.outcome)}.
                    <br />
                    <code>
                      {entry.model}
                      {entry.effort && ` · ${entry.effort}`}
                    </code>
                    <br />
                    {integer(entry.tokens?.input)} tokens lidos,{" "}
                    {integer(entry.tokens?.output)} escritos
                  </span>
                  <span className="v num">{money(entry.costUsd)}</span>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        <ModelChoice run={run} />
        <Row title="Máquina" value={machine ?? "A definir"} />
      </Group>
    </Section>
  );
}

/** Why the first model was preferred over the others that would also do. */
function ModelChoice({ run }: { run: Run }) {
  const telemetry = run.selection?.decision?.telemetry;
  if (!telemetry || telemetry.reason === "single-option") return null;
  return (
    <Fold title="Por que este modelo">
      <p>
        {telemetry.applied
          ? "Neste projeto, foi o que entregou por menos em trabalhos deste tipo."
          : `Ainda não há ${telemetry.minimumDeliveries} entregas com custo conhecido por modelo, então valeu a ordem padrão.`}
      </p>
      <ul className="sub">
        {telemetry.evidence.map((entry) => (
          <li key={entry.spec}>
            <span>
              <code>{entry.spec}</code>
              <br />
              {entry.accepted} de {entry.deliveries} entregas aceitas
            </span>
            <span className="v num">{money(entry.costPerAcceptedUsd)}</span>
          </li>
        ))}
      </ul>
    </Fold>
  );
}

const ARTIFACTS: Record<string, string> = {
  "git-bundle": "Cópia do código",
  diff: "Mudanças",
  patch: "Mudanças",
  log: "Registro do agente",
  report: "Relato do agente",
  context: "Contexto para continuar",
};

function Details({
  detail,
  events,
}: {
  detail: RunDetail;
  events: FactoryEvent[];
}) {
  const { run, publication, artifacts, lineage } = detail;
  const steps = lineage?.steps ?? [];
  return (
    <Section title="Detalhes">
      <Group lead="kv">
        <Fold title="O pedido, inteiro">
          <p className="pre">{run.prompt}</p>
        </Fold>
        <Row title="Referência" value={run.ticketRef} />
        <Row title="Pedido" value={<Time at={run.createdAt} />} />
        {publication && (
          <li>
            <div className="row">
              <span className="rt">
                <span className="t">Proposta de mudança</span>
              </span>
              <span className="v">
                {publication.prUrl ? (
                  <a
                    className="link"
                    href={publication.prUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    PR #{publication.prNumber}
                  </a>
                ) : (
                  <code>{publication.branch}</code>
                )}
              </span>
            </div>
          </li>
        )}
        {steps.length > 1 && (
          <Fold title="Trabalhos ligados a este" value={steps.length}>
            <ul className="sub">
              {steps.map((step) => (
                <li key={step.runId}>
                  <span>
                    {step.runId === run.id ? (
                      <b>{taskName(step.task ?? "")}, este</b>
                    ) : (
                      <a className="link" href={runLink(step.runId)}>
                        {taskName(step.task ?? "")}
                      </a>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        {artifacts.length > 0 && (
          <Fold title="Arquivos guardados" value={artifacts.length}>
            <ul className="sub">
              {artifacts.map((artifact) => (
                <li key={artifact.id}>
                  <span>
                    <b>{ARTIFACTS[artifact.kind] ?? artifact.kind}</b>
                    <br />
                    <code title={artifact.checksum}>
                      {artifact.checksum.slice(0, 16)}
                    </code>
                  </span>
                  <span className="v">
                    <Time at={artifact.createdAt} />
                  </span>
                </li>
              ))}
            </ul>
          </Fold>
        )}
        <Row title="Identificador" text={<code>{run.id}</code>} />
      </Group>
      <Group>
        <Fold
          title="Registro"
          value={events.length}
          open={isActive(run.status)}
        >
          <Log events={events} />
        </Fold>
      </Group>
    </Section>
  );
}

function Decided({ runId }: { runId: string }) {
  const choices =
    useChoices().data?.choices.filter((choice) => choice.runId === runId) ?? [];
  if (!choices.length) return null;
  return (
    <Section
      title="Decisões do agente"
      aside={`${choices.length} neste trabalho`}
      note="O agente não podia esperar por você e escolheu. O trabalho seguiu com a escolha."
    >
      <ul className="dcards">
        {choices.map((choice) => (
          <ChoiceCard key={choice.id} choice={choice} own />
        ))}
      </ul>
    </Section>
  );
}

export function RunPage({ id }: { id: string }) {
  const detail = useResource<RunDetail>(`/api/runs/${encodeURIComponent(id)}`);
  const events = useRunEvents(id, detail.data?.events);
  const { nameOf } = useProjects();
  const runners = useResource<Status>("/api/status").data?.runners;
  return (
    <Loaded resource={detail}>
      {(data) => {
        const { run, acceptance, failure } = data;
        const { text, certainty } = situation({ ...run, acceptance }, runners);
        const delivers = WRITES.includes(run.task);
        return (
          <Page
            question
            title={run.title}
            eyebrow={`${taskName(run.task)} · ${nameOf(run.projectId)}`}
            lead={
              <>
                {certainty && <b>{CERTAINTY[certainty].label}. </b>}
                {text}{" "}
                {run.finishedAt && (
                  <>
                    Encerrou <Time at={run.finishedAt} />.
                  </>
                )}
              </>
            }
          >
            {run.status === "blocked" && run.error ? (
              <blockquote className="ask-q">{reasonText(run.error)}</blockquote>
            ) : (
              (run.error || failure) && (
                <Problem
                  message={reasonText(run.error ?? failure!.cause)}
                  reasons={
                    failure
                      ? [
                          failure.cause !== run.error
                            ? reasonText(failure.cause)
                            : "",
                          failure.retryable
                            ? "Pedir de novo pode resolver."
                            : "Pedir de novo sem mudar algo não resolve.",
                        ].filter(Boolean)
                      : []
                  }
                />
              )
            )}
            <Actions detail={data} />
            <div className="run-grid">
              <div className="run-main">
                {delivers && acceptance && (
                  <Path acceptance={acceptance} run={run} />
                )}
                <Decided runId={run.id} />
                <Known detail={data} />
                <Reviews detail={data} />
                {data.publication && (
                  <Section title="O que mudou no código">
                    <Diff runId={run.id} />
                  </Section>
                )}
              </div>
              <div className="run-side">
                <Shots detail={data} />
                <Cost detail={data} />
                <Details detail={data} events={events} />
              </div>
            </div>
          </Page>
        );
      }}
    </Loaded>
  );
}
