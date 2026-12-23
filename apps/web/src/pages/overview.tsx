import { useState } from "react";
import { useResource } from "../api";
import { Chevron, Glyph, Icon, type IconName } from "../icons";
import { OperationButton } from "../operations";
import { useProjects } from "../project";
import { runLink } from "../router";
import type { CostReport, DecisionsCenter, Status } from "../types";
import { Empty, Group, Loaded, money, Page, Row, Section, Time } from "../ui";
import {
  capital,
  CERTAINTY,
  count,
  isActive,
  lower,
  situation,
  taskName,
  WRITES,
} from "../words";
import {
  choiceLink,
  PendingList,
  toReview,
  useChoices,
  useWorkTitles,
} from "./decisions";

const today = new Intl.DateTimeFormat("pt-BR", {
  weekday: "long",
  day: "numeric",
  month: "long",
});
const monthName = new Intl.DateTimeFormat("pt-BR", { month: "long" });

/** When this device was last here, apart from the visit that is open. */
function lastVisit(): string | null {
  const now = Date.now();
  const seen = Number(localStorage.getItem("factory.seen") ?? 0);
  // Half an hour away starts a new visit.
  if (seen && now - seen > 30 * 60_000)
    localStorage.setItem("factory.visit", String(seen));
  localStorage.setItem("factory.seen", String(now));
  const visit = Number(localStorage.getItem("factory.visit") ?? 0);
  return visit ? new Date(visit).toISOString() : null;
}

function Card({
  icon,
  tone,
  title,
  when,
  href,
  say,
  children,
}: {
  icon: IconName;
  tone: string;
  title: string;
  when?: string;
  href: string;
  say: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <article className="card">
      <h3>
        <a className={`card-h c-${tone}`} href={href}>
          <Icon name={icon} />
          <b>{title}</b>
          {when && <span className="when">{when}</span>}
          <Chevron />
        </a>
      </h3>
      <p className="say">{say}</p>
      {children}
    </article>
  );
}

function MonthCost({ filter }: { filter: string }) {
  const now = new Date();
  const from = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const costs = useResource<CostReport>(
    `/api/costs?by=day&from=${from.toISOString()}${filter ? `&${filter}` : ""}`,
  ).data;
  const days = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0),
  ).getUTCDate();
  const month = monthName.format(now);
  const byDay = new Map(
    costs?.groups.map((group) => [
      Number(group.key.slice(8, 10)),
      group.expenseUsd,
    ]),
  );
  const most = Math.max(0.01, ...byDay.values());
  const unknown = costs?.summary.unknownAttempts ?? 0;
  const spentToday = byDay.get(now.getUTCDate()) ?? 0;
  return (
    <Card
      icon="i-cost"
      tone="orange"
      title="Custos"
      when={month}
      href="#/costs"
      say={
        !costs
          ? "Somando…"
          : spentToday > 0
            ? `${money(spentToday)} hoje até agora.`
            : "Nenhum gasto hoje até agora."
      }
    >
      <p className="figure">
        <b className="num">{money(costs?.summary.expenseUsd ?? null)}</b>
        <span className="f15 sec">em {month}</span>
      </p>
      <div className="chart">
        <div
          className="bars"
          role="img"
          aria-label={`Gasto por dia em ${month}. Os valores estão na tela Custos.`}
        >
          {Array.from({ length: days }, (_, index) => {
            const value = byDay.get(index + 1) ?? 0;
            return (
              <i
                key={index}
                className={
                  index + 1 === now.getUTCDate()
                    ? "now"
                    : value
                      ? undefined
                      : "z"
                }
                style={{ height: `${(value / most) * 100}%` }}
              />
            );
          })}
        </div>
        <div className="axis" aria-hidden="true">
          {[1, 8, 15, 22, 29]
            .filter((day) => day <= days)
            .map((day) => (
              <span key={day} style={{ gridColumn: day }}>
                {day}
              </span>
            ))}
        </div>
      </div>
      <p className="foot">
        {unknown > 0 ? (
          <>
            <Glyph name="s-unk" />
            <span>
              <b className="cl">Ninguém sabe</b> quanto{" "}
              {unknown === 1
                ? "custou uma das tentativas"
                : `custaram ${count(unknown, true)} tentativas`}
              . O total é um mínimo.
            </span>
          </>
        ) : (
          <span>Cada dia conta os trabalhos pedidos nele, em UTC.</span>
        )}
      </p>
    </Card>
  );
}

export function Overview() {
  const { of, current, filter, nameOf } = useProjects();
  const status = useResource<Status>("/api/status");
  const center = useResource<DecisionsCenter>("/api/decisions-center");
  const choices = useChoices().data?.choices;
  const titles = useWorkTitles();
  const [visit] = useState(lastVisit);
  const pending = center.data?.pendingDecisions.filter(of) ?? [];
  const review = toReview(choices);
  return (
    <Loaded resource={status}>
      {(data) => {
        const runs = data.recentRuns.filter(of);
        const active = runs.filter((run) => isActive(run.status));
        const waiting =
          (data.runsByStatus.queued ?? 0) +
          (data.runsByStatus.assigned ?? 0) +
          (data.runsByStatus.running ?? 0);
        const working = current ? active.length : waiting;
        const deliveries = runs.filter(
          (run) => run.status === "succeeded" && WRITES.includes(run.task),
        );
        const fresh = visit
          ? deliveries.filter(({ finishedAt }) => (finishedAt ?? "") > visit)
          : [];
        const troubled = data.runners.filter(({ health }) =>
          ["stale", "offline"].includes(health?.status ?? ""),
        );
        const busy = new Set(
          data.capacityReservations
            .filter(({ state }) => state === "active")
            .map(({ runnerId }) => runnerId),
        );
        const paused = data.queueRegimes
          .filter(of)
          .filter(({ implementationPaused }) => implementationPaused);
        const machines =
          data.runners.length === 0
            ? "Nenhuma máquina cadastrada."
            : `${capital(count(busy.size, true))} ${busy.size > 1 ? "trabalham" : "trabalha"}${
                troubled.length
                  ? ` e ${count(troubled.length, true)} ${troubled.length > 1 ? "estão" : "está"} sem sinal`
                  : ""
              }.`;
        return (
          <Page
            title="Resumo"
            eyebrow={today.format(new Date())}
            lead={
              <>
                {visit &&
                  (fresh.length
                    ? `Desde a sua última visita, ${count(fresh.length, true)} ${fresh.length > 1 ? "entregas terminaram" : "entrega terminou"}. `
                    : "Nada terminou desde a sua última visita. ")}
                {working > 0
                  ? `${capital(count(working))} ${working > 1 ? "trabalhos seguem" : "trabalho segue"} sem você. `
                  : "Nenhum trabalho está em andamento. "}
                <b>
                  {pending.length === 0
                    ? "Nada espera você agora."
                    : pending.length === 1
                      ? "Um espera uma resposta sua."
                      : `${capital(count(pending.length))} esperam uma resposta sua.`}
                </b>
              </>
            }
          >
            <Section title="Precisa de você" aside="Nada anda até a resposta">
              <Loaded resource={center}>
                {() => <PendingList decisions={pending.slice(0, 6)} />}
              </Loaded>
              {pending.length > 6 && (
                <p className="foot">
                  <a className="link" href="#/decisions">
                    Ver todas as {pending.length}
                  </a>
                </p>
              )}
            </Section>
            {review.length > 0 && (
              <Section
                title="Decidido sem você"
                aside="Para revisar quando puder"
                note="O agente não podia esperar e escolheu. O trabalho seguiu com a escolha; você pode manter ou mudar."
              >
                <Group lead="glyphs">
                  {review.slice(0, 5).map((choice) => (
                    <Row
                      key={choice.id}
                      mark={<Glyph name="s-fork" />}
                      title={choice.question}
                      text={
                        <>
                          Escolheu: {choice.chosen}{" "}
                          <span className="when">
                            {titles(choice.runId) ?? nameOf(choice.projectId)}
                          </span>
                        </>
                      }
                      href={choiceLink(choice.id)}
                    />
                  ))}
                </Group>
              </Section>
            )}
            <Section title="Hoje">
              <div className="cards">
                <Card
                  icon="i-clock"
                  tone="indigo"
                  title="Em andamento"
                  when="agora"
                  href="#/work"
                  say={
                    working
                      ? `${capital(count(working))} ${working > 1 ? "trabalhos seguem" : "trabalho segue"} sem você.`
                      : "Nada em andamento agora."
                  }
                >
                  {active.length > 0 && (
                    <ul className="clist">
                      {active.slice(0, 4).map((run) => {
                        const { glyph, text, certainty } = situation(
                          run,
                          data.runners,
                        );
                        return (
                          <li key={run.id}>
                            <div className="crow">
                              <Glyph name={glyph} />
                              <div className="rt">
                                <a className="t" href={runLink(run.id)}>
                                  {run.title}
                                </a>
                                <span className="s">
                                  {certainty && (
                                    <>
                                      <b className="cl">
                                        {CERTAINTY[certainty].label}
                                      </b>
                                      .{" "}
                                    </>
                                  )}
                                  {taskName(run.task)}. {text}
                                </span>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>
                <Card
                  icon="i-box"
                  tone="green"
                  title="Entregas recentes"
                  href="#/work?status=succeeded"
                  say={
                    deliveries.length
                      ? `${deliveries[0]!.title}: ${lower(situation(deliveries[0]!).text.split(". ")[0]!.replace(/\.?$/, "."))}`
                      : "Nenhuma entrega ainda."
                  }
                >
                  {deliveries.length > 0 && (
                    <ul className="clist">
                      {deliveries.slice(0, 4).map((run) => {
                        const { glyph, text, certainty } = situation(run);
                        return (
                          <li key={run.id}>
                            <div className="crow">
                              <Glyph name={glyph} />
                              <div className="rt">
                                <a className="t" href={runLink(run.id)}>
                                  {run.title}
                                </a>
                                <span className="s">
                                  <b className="cl">
                                    {certainty && CERTAINTY[certainty].label}
                                  </b>
                                  . {text} <Time at={run.finishedAt} />
                                </span>
                              </div>
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </Card>
                <MonthCost filter={filter} />
                <Card
                  icon="i-desk"
                  tone="teal"
                  title="Máquinas"
                  when={String(data.runners.length)}
                  href="#/fleet"
                  say={machines}
                >
                  <ul className="clist">
                    {data.runners.slice(0, 5).map((runner) => {
                      const lost = troubled.includes(runner);
                      return (
                        <li key={runner.id}>
                          <div className="crow">
                            <Glyph
                              name={
                                lost
                                  ? "s-unk"
                                  : busy.has(runner.id)
                                    ? "s-on"
                                    : "s-todo"
                              }
                            />
                            <div className="rt">
                              <span className="t">{runner.name}</span>
                              <span className="s">
                                {lost ? (
                                  <>
                                    <b className="cl">Sem sinal</b>, vista{" "}
                                    <Time at={runner.lastSeen} />
                                  </>
                                ) : busy.has(runner.id) ? (
                                  "Trabalhando"
                                ) : (
                                  "Livre"
                                )}
                              </span>
                            </div>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                </Card>
              </div>
            </Section>
            <Section
              title="Novas construções"
              note="Pausar segura só o que muda o código. Revisões, correções e integrações continuam."
            >
              {data.queueRegimes.filter(of).length ? (
                <Group>
                  {data.queueRegimes.filter(of).map((regime) => (
                    <Row
                      key={regime.projectId}
                      title={nameOf(regime.projectId)}
                      text={
                        regime.implementationPaused
                          ? "Pausadas. Nada novo começa a mudar o código."
                          : regime.reviewQueueLength > 0
                            ? `Andando. ${capital(count(regime.reviewQueueLength, true))} ${regime.reviewQueueLength > 1 ? "revisões esperam" : "revisão espera"} vez.`
                            : "Andando."
                      }
                      action={
                        <OperationButton
                          kind={
                            regime.implementationPaused
                              ? "resume-implementations"
                              : "pause-implementations"
                          }
                          projectId={regime.projectId}
                          about={nameOf(regime.projectId)}
                          label={`${regime.implementationPaused ? "Retomar" : "Pausar"} ${nameOf(regime.projectId)}`}
                          tone={paused.includes(regime) ? "fill" : "gray"}
                        >
                          {regime.implementationPaused ? "Retomar" : "Pausar"}
                        </OperationButton>
                      }
                    />
                  ))}
                </Group>
              ) : (
                <Empty>
                  Nenhum projeto ainda.{" "}
                  <a className="link" href="#/projects">
                    Cadastrar um projeto
                  </a>
                </Empty>
              )}
            </Section>
            {visit && (
              <p className="foot c">
                Você esteve aqui pela última vez <Time at={visit} />.
              </p>
            )}
          </Page>
        );
      }}
    </Loaded>
  );
}
