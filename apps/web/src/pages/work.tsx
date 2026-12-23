import { useMemo } from "react";
import { useResource } from "../api";
import { Glyph } from "../icons";
import { useProjects } from "../project";
import { runLink, setQuery, useRoute } from "../router";
import type { Mission, Run, Status, Trigger } from "../types";
import {
  Empty,
  Group,
  Loaded,
  Page,
  Pick,
  Row,
  Search,
  Segments,
  Time,
} from "../ui";
import {
  capital,
  CERTAINTY,
  count,
  isActive,
  situation,
  stageName,
  STATUS_IDS,
  statusName,
  taskName,
} from "../words";

const useRunners = () => useResource<Status>("/api/status").data?.runners ?? [];

function RunRow({ run }: { run: Run }) {
  const { current, nameOf } = useProjects();
  const { glyph, text, certainty } = situation(run, useRunners());
  return (
    <Row
      mark={<Glyph name={glyph} />}
      title={run.title}
      text={
        <>
          {certainty && <b className="cl">{CERTAINTY[certainty].label}. </b>}
          {text}{" "}
          <span className="when">
            {taskName(run.task)}
            {!current && ` · ${nameOf(run.projectId)}`} ·{" "}
            <Time at={run.finishedAt ?? run.createdAt} />
          </span>
        </>
      }
      href={runLink(run.id)}
    />
  );
}

const COLUMNS = [
  { label: "Na fila", statuses: ["queued"] },
  { label: "Em andamento", statuses: ["assigned", "running"] },
  { label: "Espera você", statuses: ["blocked"] },
  { label: "Parou", statuses: ["failed", "cancelled", "expired"] },
  { label: "Terminou", statuses: ["succeeded"] },
];

function Board({ runs }: { runs: Run[] }) {
  return (
    <div
      className="board"
      role="region"
      aria-label="Quadro de trabalhos"
      tabIndex={0}
    >
      {COLUMNS.map(({ label, statuses }) => {
        const column = runs.filter(({ status }) => statuses.includes(status));
        return (
          <section key={label} aria-label={label}>
            <h2>
              {label} <span className="sec num">{column.length}</span>
            </h2>
            {column.map((run) => (
              <a key={run.id} className="bcard" href={runLink(run.id)}>
                <span className="t">{run.title}</span>
                <span className="s">
                  {taskName(run.task)}
                  {run.acceptance?.state &&
                    run.acceptance.state !== "run-closed" &&
                    ` · ${stageName(run.acceptance.state)}`}
                </span>
              </a>
            ))}
          </section>
        );
      })}
    </div>
  );
}

const ORIGINS: Record<string, string> = {
  issues: "Issue no GitHub",
  issue_comment: "Comentário no GitHub",
  pull_request: "PR no GitHub",
  "manual.ui": "Painel",
};

function Requests({ filter }: { filter: string }) {
  const triggers = useResource<Trigger[]>(
    `/api/triggers${filter ? `?${filter}` : ""}`,
  );
  const titles = useResource<Run[]>("/api/runs?limit=200").data;
  return (
    <Loaded resource={triggers}>
      {(data) =>
        data.length ? (
          <Group>
            {data.map((trigger) => {
              const run = titles?.find(({ id }) => id === trigger.runId);
              return (
                <Row
                  key={trigger.id}
                  title={run?.title ?? taskName(trigger.task)}
                  text={
                    <>
                      {ORIGINS[trigger.eventType] ?? trigger.labelOrCommand} ·{" "}
                      {trigger.author} · <Time at={trigger.createdAt} />
                      {!trigger.runId && ". Não virou trabalho."}
                    </>
                  }
                  href={trigger.runId ? runLink(trigger.runId) : undefined}
                />
              );
            })}
          </Group>
        ) : (
          <Empty>Nenhum pedido chegou ainda.</Empty>
        )
      }
    </Loaded>
  );
}

const VIEWS = [
  { id: "list", label: "Lista" },
  { id: "board", label: "Quadro" },
  { id: "triggers", label: "Pedidos" },
];

export function Work() {
  const route = useRoute();
  const { current, of, filter } = useProjects();
  const get = (name: string) => route.query.get(name) ?? "";
  const set = (name: string) => (value: string) =>
    setQuery(route, { [name]: value });
  const view = get("view") || "list";
  const mission = get("mission");
  const missions = useResource<Mission[]>("/api/missions").data ?? [];
  const runs = useResource<Run[]>(
    view === "triggers"
      ? null
      : `/api/runs?limit=200${mission ? `&missionId=${encodeURIComponent(mission)}` : ""}`,
  );
  // A turn with the Dispatcher runs as work, but nobody asked for its result.
  const mine = (runs.data ?? [])
    .filter(of)
    .filter((run) => run.task !== "dispatch" || get("task") === "dispatch");
  const [task, state, text] = [
    get("task"),
    get("status"),
    get("q").toLowerCase(),
  ];
  const visible = useMemo(
    () =>
      mine.filter(
        (run) =>
          (!task || run.task === task) &&
          (!state || run.status === state) &&
          (!text ||
            `${run.title} ${run.ticketRef} ${run.id} ${run.assignedRunner ?? ""}`
              .toLowerCase()
              .includes(text)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [runs.data, current?.id, task, state, text],
  );
  const active = mine.filter((run) => isActive(run.status)).length;
  const tasks = [...new Set(mine.map((run) => run.task))].sort();
  const projectMissions = missions.filter(of);
  return (
    <Page
      title="Trabalhos"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead={
        runs.data &&
        (active
          ? `${capital(count(active))} em andamento ou na fila.`
          : "Nada em andamento agora.")
      }
    >
      <div className="tools">
        <Segments
          label="Como ver"
          options={VIEWS}
          value={view}
          onSelect={set("view")}
        />
        {view !== "triggers" && (
          <>
            <Search
              label="Buscar trabalho"
              value={get("q")}
              onChange={set("q")}
            />
            <div className="picks">
              <Pick
                label="Tipo"
                value={task}
                onChange={set("task")}
                options={[
                  { value: "", label: "Todos os tipos" },
                  ...tasks.map((value) => ({ value, label: taskName(value) })),
                ]}
              />
              {view === "list" && (
                <Pick
                  label="Estado"
                  value={state}
                  onChange={set("status")}
                  options={[
                    { value: "", label: "Todos os estados" },
                    ...STATUS_IDS.map((value) => ({
                      value,
                      label: statusName(value),
                    })),
                  ]}
                />
              )}
              {projectMissions.length > 0 && (
                <Pick
                  label="Missão"
                  value={mission}
                  onChange={set("mission")}
                  options={[
                    { value: "", label: "Todas as missões" },
                    ...projectMissions.map(({ id, name }) => ({
                      value: id,
                      label: name,
                    })),
                  ]}
                />
              )}
            </div>
          </>
        )}
      </div>
      {view === "triggers" ? (
        <Requests filter={filter} />
      ) : (
        <Loaded resource={runs}>
          {() =>
            view === "board" ? (
              <Board runs={visible} />
            ) : visible.length ? (
              <Group lead="glyphs">
                {visible.map((run) => (
                  <RunRow key={run.id} run={run} />
                ))}
              </Group>
            ) : (
              <Empty>
                {mine.length
                  ? "Nenhum trabalho com estes filtros."
                  : "Nenhum trabalho ainda."}
              </Empty>
            )
          }
        </Loaded>
      )}
    </Page>
  );
}
