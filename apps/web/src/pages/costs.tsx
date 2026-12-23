import { useState } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import { useProjects } from "../project";
import { runLink, setQuery, useRoute } from "../router";
import type {
  CostBasis,
  CostReport,
  CostSummary,
  Mission,
  Status,
} from "../types";
import {
  Empty,
  Figures,
  Fold,
  Group,
  integer,
  Loaded,
  money,
  Note,
  Page,
  Pick,
  Row,
  Section,
  Segments,
  Table,
  Time,
} from "../ui";
import { type Certainty, CERTAINTY, count, minutes, taskName } from "../words";
import { useWorkTitles } from "./decisions";

const DAY = 86_400_000;
const PERIODS = [7, 30, 90];
/** Each way to split the money, and the filter that one line of it narrows. */
const VIEWS = [
  { id: "project", label: "Projeto", filter: "projectId" },
  { id: "mission", label: "Missão", filter: "missionId" },
  { id: "task", label: "Tipo", filter: "task" },
  { id: "model", label: "Modelo", filter: "model" },
  { id: "runner", label: "Máquina", filter: "runnerId" },
];

const BASIS: Record<CostBasis, { label: string; sure: Certainty }> = {
  actual: { label: "Cobrado de verdade", sure: "proven" },
  estimated: { label: "Estimado pelo preço de tabela", sure: "claimed" },
  allocated: { label: "Parte de uma assinatura", sure: "proven" },
  unknown: { label: "Sem valor conhecido", sure: "unknown" },
};
const PARTS = [
  { key: "actualUsd", label: "Cobrado", className: "p1" },
  { key: "estimatedUsd", label: "Estimado", className: "p2" },
  { key: "allocatedUsd", label: "Assinatura", className: "p3" },
] as const;

/** The smallest of 1, 2 or 5 times a power of ten that is not below. */
function niceCeiling(value: number): number {
  if (value <= 0) return 1;
  const power = 10 ** Math.floor(Math.log10(value));
  return [1, 2, 5, 10].find((step) => step * power >= value)! * power;
}

const dayLabel = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

function DailyExpense({ report, days }: { report: CostReport; days: number }) {
  const [active, setActive] = useState<string | null>(null);
  const byDay = new Map(report.groups.map((group) => [group.key, group]));
  const today = Math.floor(Date.now() / DAY) * DAY;
  const columns = Array.from({ length: days }, (_, index) => {
    const at = new Date(today - (days - 1 - index) * DAY);
    const key = at.toISOString().slice(0, 10);
    return { key, label: dayLabel.format(at), group: byDay.get(key) };
  });
  const top = niceCeiling(
    Math.max(0, ...report.groups.map(({ expenseUsd }) => expenseUsd)),
  );
  const shown = columns.find(({ key }) => key === active);
  return (
    <>
      <figure className="card daily">
        <ul className="legend" aria-label="Legenda">
          {PARTS.map(({ key, label, className }) => (
            <li key={key}>
              <i className={className} aria-hidden="true" />
              {label}
            </li>
          ))}
        </ul>
        <div className="plot" onPointerLeave={() => setActive(null)}>
          {[1, 0.5, 0].map((share) => (
            <span
              key={share}
              className="grid-line"
              style={{ bottom: `${share * 100}%` }}
            >
              {money(top * share)}
            </span>
          ))}
          <div className="day-columns" aria-hidden="true">
            {columns.map(({ key, group }) => (
              <div
                key={key}
                className={key === active ? "active" : undefined}
                onPointerEnter={() => setActive(key)}
                onPointerDown={() => setActive(key)}
              >
                {PARTS.toReversed().map(
                  ({ key: part, className }) =>
                    group &&
                    group[part] > 0 && (
                      <i
                        key={part}
                        className={className}
                        style={{ height: `${(group[part] / top) * 100}%` }}
                      />
                    ),
                )}
              </div>
            ))}
          </div>
        </div>
        <figcaption>
          <span>{columns[0]!.label}</span>
          <span className="num">
            {shown && (
              <>
                <b>{shown.label}</b>:{" "}
                {shown.group
                  ? PARTS.filter(({ key }) => shown.group![key] > 0)
                      .map(
                        ({ key, label }) =>
                          `${label.toLowerCase()} ${money(shown.group![key])}`,
                      )
                      .join(", ") || "sem valor conhecido"
                  : "nada"}
              </>
            )}
          </span>
          <span>{columns.at(-1)!.label}</span>
        </figcaption>
      </figure>
      <Group>
        <Fold title="Ver os dias em tabela">
          <Breakdown first="Dia" rows={report.groups} />
        </Fold>
      </Group>
    </>
  );
}

const Breakdown = ({
  first,
  rows,
  nameOf = (key) => key,
}: {
  first: string;
  rows: (CostSummary & { key: string })[];
  nameOf?(key: string): string;
}) => (
  <Table
    label={`Gasto por ${first.toLowerCase()}`}
    head={[
      first,
      "#Gasto",
      "#Cobrado",
      "#Estimado",
      "#Assinatura",
      "#Aceitas",
      "#Por entrega aceita",
      "#Sem valor",
      "#Se fosse pela API",
    ]}
  >
    {rows.map((row) => (
      <tr key={row.key}>
        <td>{nameOf(row.key)}</td>
        <td className="n">{money(row.expenseUsd)}</td>
        <td className="n">{money(row.actualUsd)}</td>
        <td className="n">{money(row.estimatedUsd)}</td>
        <td className="n">{money(row.allocatedUsd)}</td>
        <td className="n">{integer(row.acceptedDeliveries)}</td>
        <td className="n">{money(row.costPerAcceptedDeliveryUsd)}</td>
        <td className="n">{integer(row.unknownAttempts)}</td>
        <td className="n">{money(row.equivalentApiUsd)}</td>
      </tr>
    ))}
  </Table>
);

const percent = (rate: number | null) =>
  rate === null ? "—" : `${Math.round(rate * 100)}%`;

function Flow({ status }: { status: Status }) {
  const flow = status.flowMetrics?.summary;
  const reliability = status.reliabilityMetrics?.summary;
  const items = [
    ...(flow
      ? [
          {
            label: "Do pedido à integração",
            value:
              flow.timeToIntegrationMs === null
                ? "—"
                : minutes(flow.timeToIntegrationMs),
            note: `em ${flow.timeToIntegrationSamples} entregas`,
          },
          {
            label: "Aprovadas na primeira revisão",
            value: percent(flow.firstReviewApprovalRate),
            note: `${flow.firstReviewApproved} de ${flow.firstReviewReviewed}`,
          },
          {
            label: "Trabalhos por entrega aceita",
            value:
              flow.runsPerAcceptedDelivery?.toLocaleString("pt-BR", {
                maximumFractionDigits: 1,
              }) ?? "—",
          },
        ]
      : []),
    ...(reliability
      ? [
          {
            label: "Algo que funcionava e quebrou",
            value: integer(reliability.functionalRegressions),
            note: `em ${integer(reliability.runs)} trabalhos`,
          },
          {
            label: "Falhas de máquina ou rede",
            value: integer(reliability.infrastructureIncidents),
            note: `em ${integer(reliability.runs)} trabalhos`,
          },
        ]
      : []),
  ];
  return items.length ? (
    <Section
      title="Ritmo e confiança"
      aside="Todos os projetos, desde o início"
    >
      <Figures items={items} />
    </Section>
  ) : null;
}

export function Costs() {
  const route = useRoute();
  const { query } = route;
  const { projects, current, nameOf: projectName } = useProjects();
  const status = useResource<Status>("/api/status").data;
  const missions = useResource<Mission[]>("/api/missions").data;
  const titles = useWorkTitles();
  const days = Number(query.get("days") ?? 30);
  const view =
    query.get("view") ??
    (current || query.get("projectId") ? "model" : "project");
  const from = new Date((Math.floor(Date.now() / DAY) - days + 1) * DAY);

  const filter = new URLSearchParams({ from: from.toISOString() });
  if (current) filter.set("projectId", current.id);
  const filters = VIEWS.map((entry) => entry.filter).filter((name) =>
    query.get(name),
  );
  for (const name of filters) filter.set(name, query.get(name)!);
  const report = useResource<CostReport>(`/api/costs?by=${view}&${filter}`);
  const daily = useResource<CostReport>(`/api/costs?by=day&${filter}`);
  const nameOf = (name: string, key: string) =>
    !key
      ? "Sem missão"
      : name === "projectId"
        ? projectName(key)
        : name === "missionId"
          ? (missions?.find(({ id }) => id === key)?.name ?? key)
          : name === "task"
            ? taskName(key)
            : name === "runnerId"
              ? (status?.runners.find(({ id }) => id === key)?.name ?? key)
              : key;
  const split = VIEWS.find(({ id }) => id === view)!;
  const summary = report.data?.summary;

  return (
    <Page
      title="Custos"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead={
        summary && (
          <>
            <b>{money(summary.expenseUsd)}</b> nos últimos {days} dias, em{" "}
            {count(summary.runs)}{" "}
            {summary.runs === 1 ? "trabalho" : "trabalhos"}.{" "}
            {summary.costPerAcceptedDeliveryUsd !== null &&
              `Cada entrega aceita saiu por ${money(summary.costPerAcceptedDeliveryUsd)}.`}
          </>
        )
      }
    >
      <div className="tools">
        <div className="picks">
          <Pick
            label="Período"
            value={String(days)}
            onChange={(value) => setQuery(route, { days: value })}
            options={PERIODS.map((value) => ({
              value: String(value),
              label: `Últimos ${value} dias`,
            }))}
          />
          {!current && projects.length > 1 && (
            <Pick
              label="Projeto"
              value={query.get("projectId") ?? ""}
              onChange={(value) => setQuery(route, { projectId: value })}
              options={[
                { value: "", label: "Todos os projetos" },
                ...projects.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
          )}
          {filters
            .filter((name) => name !== "projectId")
            .map((name) => (
              <button
                key={name}
                type="button"
                className="pick chip"
                aria-label={`Remover o filtro ${nameOf(name, query.get(name)!)}`}
                onClick={() => setQuery(route, { [name]: "" })}
              >
                {nameOf(name, query.get(name)!)}
                <svg className="i" aria-hidden="true">
                  <use href="#i-x" />
                </svg>
              </button>
            ))}
        </div>
      </div>
      <Loaded resource={report}>
        {({ summary, groups, attempts }) =>
          summary.attempts === 0 ? (
            <Empty>Nenhum gasto neste período.</Empty>
          ) : (
            <>
              {summary.unknownAttempts > 0 && (
                <Note>
                  <p>
                    <b>Ninguém sabe</b> o valor de {summary.unknownAttempts} de{" "}
                    {summary.attempts} tentativas. O total é um mínimo.
                  </p>
                  <p className="sec f13">
                    Cadastre os preços no servidor com <code>price set</code> ou{" "}
                    <code>price import</code>.
                  </p>
                </Note>
              )}
              <Section
                title="Por dia"
                note="Cada dia conta os trabalhos pedidos nele, em UTC."
              >
                <Loaded resource={daily}>
                  {(data) => <DailyExpense report={data} days={days} />}
                </Loaded>
              </Section>
              <Section title="Onde o dinheiro foi">
                <Segments
                  label="Dividir por"
                  options={VIEWS}
                  value={view}
                  onSelect={(id) => setQuery(route, { view: id })}
                />
                <Group>
                  {groups.map((group) => (
                    <li key={group.key}>
                      <button
                        type="button"
                        className="row"
                        disabled={!group.key}
                        onClick={() =>
                          setQuery(route, { [split.filter]: group.key })
                        }
                      >
                        <span className="rt">
                          <span className="t">
                            {nameOf(split.filter, group.key)}
                          </span>
                          <span className="s">
                            {group.acceptedDeliveries > 0
                              ? `${integer(group.acceptedDeliveries)} aceitas, ${money(group.costPerAcceptedDeliveryUsd)} cada`
                              : "Nenhuma entrega aceita"}
                          </span>
                          <span className="share" aria-hidden="true">
                            <i
                              style={{
                                width: `${(group.expenseUsd / (summary.expenseUsd || 1)) * 100}%`,
                              }}
                            />
                          </span>
                        </span>
                        <span className="v num">{money(group.expenseUsd)}</span>
                      </button>
                    </li>
                  ))}
                  <Fold title="Ver tudo em tabela">
                    <Breakdown
                      first={split.label}
                      rows={groups}
                      nameOf={(key) => nameOf(split.filter, key)}
                    />
                  </Fold>
                </Group>
              </Section>
              <Section title="De onde vêm estes valores">
                <Figures
                  items={[
                    {
                      label: "Além das assinaturas",
                      value: money(summary.marginalUsd),
                      note: "o que não existiria sem estes trabalhos",
                    },
                    {
                      label: "Se fosse tudo pela API",
                      value: money(summary.equivalentApiUsd),
                      note: "só para comparar; não é gasto",
                    },
                    {
                      label: "Tokens lidos",
                      value: integer(
                        summary.tokens.input +
                          summary.tokens.cacheRead +
                          summary.tokens.cacheWrite,
                      ),
                      note: `${integer(summary.tokens.cacheRead)} vieram do cache e ${integer(summary.tokens.cacheWrite)} foram gravados nele`,
                    },
                    {
                      label: "Tokens escritos",
                      value: integer(
                        summary.tokens.output + summary.tokens.reasoning,
                      ),
                      note: `${integer(summary.tokens.reasoning)} de raciocínio`,
                    },
                  ]}
                />
              </Section>
              <Section title="As tentativas mais caras">
                <Group lead="glyphs">
                  {attempts.slice(0, 15).map((entry) => {
                    const { label, sure } = BASIS[entry.basis];
                    return (
                      <Row
                        key={`${entry.runId}-${entry.attempt}`}
                        mark={
                          <Glyph
                            name={CERTAINTY[sure].glyph}
                            label={CERTAINTY[sure].label}
                          />
                        }
                        title={titles(entry.runId) ?? taskName(entry.task)}
                        text={
                          <>
                            {label}.{" "}
                            <span className="when">
                              {entry.attempt}ª tentativa · {entry.model} ·{" "}
                              <Time at={entry.reportedAt} />
                            </span>
                          </>
                        }
                        value={money(entry.expenseUsd)}
                        href={runLink(entry.runId)}
                      />
                    );
                  })}
                </Group>
              </Section>
            </>
          )
        }
      </Loaded>
      {status && <Flow status={status} />}
    </Page>
  );
}
