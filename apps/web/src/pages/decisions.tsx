import { useResource } from "../api";
import { Chevron, Glyph, type IconName, Tile } from "../icons";
import { CommandAnswer } from "../dispatcher";
import { OperationButton } from "../operations";
import { useProjects } from "../project";
import { runLink } from "../router";
import { environmentName } from "../secrets";
import type { Choice, Decision, DecisionsCenter } from "../types";
import {
  Empty,
  Fold,
  Group,
  Loaded,
  Page,
  Row,
  Section,
  Table,
  Time,
} from "../ui";
import { capital, count, operationName, reasonText } from "../words";

const ICONS: Record<string, IconName> = {
  "blocked-run": "i-ask",
  "ready-to-integrate": "i-merge",
  "secret-expiry": "i-key",
  "qa-hypothesis": "i-qa",
  "self-maintenance-approval": "i-gear",
  "dispatcher-command": "i-chat",
};

/** What a pending decision is called and why it waits, in a sentence. */
function describe(decision: Decision) {
  const { kind, workTitle, title, reason } = decision;
  switch (kind) {
    case "blocked-run":
      return {
        title: workTitle ?? title,
        text: <>O agente parou com uma dúvida: {reasonText(reason ?? "")}</>,
      };
    case "ready-to-integrate":
      return {
        title: workTitle ?? title,
        text: decision.actions.length
          ? "Pronta, testada e revisada. Espera a sua autorização para integrar."
          : "Pronta, testada e revisada. Neste projeto, quem integra é você, no GitHub.",
      };
    case "self-maintenance-approval":
      return {
        title: workTitle ?? title,
        text: "É uma mudança na própria IntraCode, então pede a sua aprovação.",
      };
    case "secret-expiry":
      return {
        title: title.replace(
          / \((\w+)\)$/,
          (_, name: string) => ` (${environmentName(name).toLowerCase()})`,
        ),
        text: `${capital(reason ?? "")}.`.replace("..", "."),
      };
    case "dispatcher-command":
      return { title, text: capital(reason ?? "") };
    default:
      return {
        title,
        text: reason
          ? `${capital(reasonText(reason))}.`.replace("..", ".")
          : "",
      };
  }
}

const linkOf = ({ kind, id, runId }: Decision) =>
  kind === "qa-hypothesis"
    ? `#/qa/${id.replace(/^qa:/, "")}`
    : kind === "secret-expiry"
      ? "#/vault"
      : runId
        ? runLink(runId)
        : undefined;

function Actions({ decision, all }: { decision: Decision; all?: boolean }) {
  const { id, kind, projectId, runId, operationId, actions } = decision;
  const about = describe(decision).title;
  const has = (action: string) => actions.includes(action);
  const decide = { decisionId: operationId ?? id };
  if (kind === "dispatcher-command")
    return <CommandAnswer id={id.replace(/^dispatcher:/, "")} about={about} />;
  return (
    <>
      {has("respond-to-blocked") && (
        <OperationButton
          kind="respond-to-blocked"
          projectId={projectId}
          input={{ runId, reason: "Resposta pelo painel" }}
          about={reasonText(decision.reason ?? about)}
          tone="fill"
        >
          Responder
        </OperationButton>
      )}
      {all && has("retry-blocked-run") && (
        <OperationButton
          kind="retry-blocked-run"
          projectId={projectId}
          input={{ runId }}
          about={about}
          ask={["reason"]}
        >
          Tentar de novo
        </OperationButton>
      )}
      {has("authorize-integration") && (
        <OperationButton
          kind="authorize-integration"
          projectId={projectId}
          input={{ runId }}
          about={about}
          tone="fill"
        >
          Autorizar
        </OperationButton>
      )}
      {has("confirm-qa") && (
        <OperationButton
          kind="confirm-qa"
          projectId={projectId}
          input={{ assessmentId: id.replace(/^qa:/, "") }}
          about={decision.reason}
          tone="fill"
        >
          Confirmar
        </OperationButton>
      )}
      {has("approve-decision") && (
        <OperationButton
          kind="approve-decision"
          projectId={projectId}
          input={decide}
          about={about}
          tone="fill"
        >
          Autorizar
        </OperationButton>
      )}
      {all && has("reject-decision") && (
        <OperationButton
          kind="reject-decision"
          projectId={projectId}
          input={decide}
          about={about}
        >
          Recusar
        </OperationButton>
      )}
      {all && has("cancel-operation") && operationId && (
        <OperationButton
          kind="cancel-operation"
          projectId={projectId}
          input={{ operationId }}
          about={about}
        >
          Descartar
        </OperationButton>
      )}
    </>
  );
}

export function PendingList({
  decisions,
  all,
}: {
  decisions: Decision[];
  /** Shows every action and not only the main one. */
  all?: boolean;
}) {
  const { current, nameOf } = useProjects();
  if (!decisions.length)
    return <Empty>Nada espera por você. Os trabalhos seguem sozinhos.</Empty>;
  return (
    <Group lead="tiles">
      {decisions.map((decision) => {
        const { title, text } = describe(decision);
        return (
          <Row
            key={decision.id}
            mark={<Tile icon={ICONS[decision.kind] ?? "i-decide"} />}
            title={title}
            text={
              <>
                {text}{" "}
                <span className="when">
                  {!current && `${nameOf(decision.projectId)} · `}
                  {decision.createdAt && <Time at={decision.createdAt} ago />}
                </span>
              </>
            }
            href={linkOf(decision)}
            action={
              decision.actions.length ? (
                <Actions decision={decision} all={all} />
              ) : undefined
            }
          />
        );
      })}
    </Group>
  );
}

export const choiceLink = (id: string) => `#/choices/${encodeURIComponent(id)}`;

export const REVIEWED = {
  kept: "Mantida por você",
  changed: "Mudada por você",
  replaced: "O agente decidiu de novo em uma correção",
};
export const undoText = ({ undoable }: Choice) =>
  undoable
    ? "Dá para desfazer, segundo o agente."
    : "Não dá para desfazer sem perder algo, segundo o agente.";

/** A decision that an agent took, with what it chose and how to go back. */
export function ChoiceCard({
  choice,
  own,
}: {
  choice: Choice;
  /** On the page of its work, whose name is already in the title. */
  own?: boolean;
}) {
  const { current, nameOf } = useProjects();
  const runs = useWorkTitles();
  return (
    <li className="dcard">
      <p className="dc-top">
        <span>
          {!own &&
            `${current ? "" : `${nameOf(choice.projectId)} · `}${runs(choice.runId) ?? "Trabalho"} · `}
          <Time at={choice.at} />
        </span>
      </p>
      <a className="stretch dc-q" href={choiceLink(choice.id)}>
        {choice.question}
      </a>
      <p className="dc-a">
        <span className="k">Escolheu: </span>
        {choice.chosen}
      </p>
      {choice.state === "pending" ? (
        <>
          <p className="dc-undo">
            <svg className="i" aria-hidden="true">
              <use href="#i-undo" />
            </svg>
            <span>{undoText(choice)}</span>
          </p>
          <div className="dc-act">
            <KeepOrChange choice={choice} />
          </div>
        </>
      ) : (
        <p className="dc-undo">
          <Glyph name={choice.state === "kept" ? "s-kept" : "s-edit"} />
          <span>
            {REVIEWED[choice.state as keyof typeof REVIEWED]}
            {choice.answer && `: ${choice.answer}`}{" "}
            {choice.reviewedAt && <Time at={choice.reviewedAt} />}
          </span>
        </p>
      )}
      <Chevron />
    </li>
  );
}

export function KeepOrChange({
  choice,
  big,
}: {
  choice: Choice;
  big?: boolean;
}) {
  return (
    <>
      <OperationButton
        kind="review-choice"
        projectId={choice.projectId}
        input={{
          choiceId: choice.id,
          decision: "keep",
          reason: "Escolha mantida no painel",
        }}
        about={choice.chosen}
        words={{
          title: "Manter a decisão",
          button: "Manter",
          effect: "O trabalho segue como está, e a escolha passa a ser sua.",
        }}
        big={big}
      >
        Manter
      </OperationButton>
      <a
        className={big ? "btn sec ink" : "pill gray"}
        href={`${choiceLink(choice.id)}?change=1`}
      >
        <span>Mudar…</span>
      </a>
    </>
  );
}

/** Titles of recent work, for places that only know a Run by its ID. */
export function useWorkTitles() {
  const runs = useResource<{ id: string; title: string }[]>(
    "/api/runs?limit=200",
  ).data;
  return (id: string) => runs?.find((run) => run.id === id)?.title ?? null;
}

export const useChoices = () => {
  const { filter } = useProjects();
  return useResource<{ choices: Choice[] }>(
    `/api/choices${filter ? `?${filter}` : ""}`,
  );
};

/** What waits for a review, with what cannot be undone first. */
export const toReview = (choices: readonly Choice[] = []) =>
  choices
    .filter(({ state }) => state === "pending")
    .sort((a, b) => Number(a.undoable) - Number(b.undoable));

interface OperationRecord {
  id: string;
  kind: string;
  projectId: string | null;
  decision: string;
  actor?: { id: string; surface: string } | null;
  createdAt: string;
}
const SURFACES: Record<string, string> = {
  web: "painel",
  cli: "terminal",
  mcp: "Despachante",
  github: "GitHub",
};

export function Decisions() {
  const { of, nameOf, current } = useProjects();
  const center = useResource<DecisionsCenter>("/api/decisions-center");
  const history = useResource<OperationRecord[]>("/api/operations?limit=50");
  const choices = useChoices();
  const pending = center.data?.pendingDecisions.filter(of) ?? [];
  const review = toReview(choices.data?.choices);
  const reviewed =
    choices.data?.choices.filter(({ state }) => state !== "pending") ?? [];
  const proposals =
    center.data?.retroProposals
      .filter(({ status }) => status === "pending")
      .filter(of) ?? [];
  return (
    <Page
      title="Decisões"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead={
        center.data && (
          <>
            <b>
              {capital(count(pending.length, true))}{" "}
              {pending.length > 1 ? "esperam" : "espera"} você.
            </b>{" "}
            {review.length > 0 &&
              `${pending.length ? "Outras " : ""}${count(review.length, true)} os agentes já tomaram, porque não podiam esperar.`}
          </>
        )
      }
    >
      <div className="dec-grid">
        <div className="dcol">
          <Section title="Esperando você">
            <p className="sub-lead">
              Nada anda nestes trabalhos até a sua resposta.
            </p>
            <Loaded resource={center}>
              {() => <PendingList decisions={pending} all />}
            </Loaded>
          </Section>
        </div>
        <div className="dcol">
          <Section title="Já decididas pelos agentes">
            <p className="sub-lead">
              Para revisar. O trabalho seguiu com a escolha; o que não dá para
              desfazer vem primeiro.
            </p>
            <Loaded resource={choices}>
              {() =>
                review.length ? (
                  <ul className="dcards">
                    {review.map((choice) => (
                      <ChoiceCard key={choice.id} choice={choice} />
                    ))}
                  </ul>
                ) : (
                  <Empty>Nenhuma escolha dos agentes espera revisão.</Empty>
                )
              }
            </Loaded>
          </Section>
        </div>
      </div>
      {proposals.length > 0 && (
        <Section
          title="Propostas para a IntraCode"
          note="A IntraCode olhou os trabalhos terminados e propôs mudanças no próprio jeito de trabalhar."
        >
          <Group>
            {proposals.map((proposal) => (
              <Row
                key={proposal.id}
                title={proposal.title ?? "Proposta sem título"}
                text={
                  <>
                    {nameOf(proposal.projectId)} ·{" "}
                    <Time at={proposal.createdAt} />
                  </>
                }
                action={
                  <OperationButton
                    kind="decide-retro-proposal"
                    projectId={proposal.projectId}
                    input={{ proposalId: proposal.id }}
                    about={proposal.title}
                  >
                    Decidir
                  </OperationButton>
                }
              />
            ))}
          </Group>
        </Section>
      )}
      <Section title="O que já foi decidido">
        <Group>
          {reviewed.length > 0 && (
            <Fold title="Escolhas revisadas por você" value={reviewed.length}>
              <ul className="dcards">
                {reviewed.map((choice) => (
                  <ChoiceCard key={choice.id} choice={choice} />
                ))}
              </ul>
            </Fold>
          )}
          <Fold
            title="Registro de decisões"
            text="Tudo o que foi pedido à IntraCode, por quem e por onde"
          >
            <Loaded resource={history}>
              {(operations) => (
                <Table
                  label="Registro de decisões"
                  head={["Decisão", "Resposta da IntraCode", "Quem", "Quando"]}
                >
                  {operations
                    .filter((entry) => !current || of(entry))
                    .map((entry) => (
                      <tr key={entry.id}>
                        <td>{operationName(entry.kind)}</td>
                        <td>
                          {entry.decision === "accepted"
                            ? "Aceita"
                            : entry.decision === "pending"
                              ? "Esperando"
                              : "Recusada"}
                        </td>
                        <td>
                          {entry.actor
                            ? `${entry.actor.id}, pelo ${SURFACES[entry.actor.surface] ?? entry.actor.surface}`
                            : "—"}
                        </td>
                        <td>
                          <Time at={entry.createdAt} />
                        </td>
                      </tr>
                    ))}
                </Table>
              )}
            </Loaded>
          </Fold>
        </Group>
      </Section>
    </Page>
  );
}
