import { useResource } from "../api";
import { Glyph, type GlyphName } from "../icons";
import { useProjects } from "../project";
import { runLink } from "../router";
import type { Runner, Status } from "../types";
import {
  Empty,
  Fold,
  Group,
  Loaded,
  Meter,
  money,
  Note,
  Page,
  Row,
  Section,
  short,
  Time,
} from "../ui";
import { capital, count, list, lower, reasonText, taskName } from "../words";
import { useWorkTitles } from "./decisions";

const HEALTH: Record<string, { label: string; glyph: GlyphName }> = {
  healthy: { label: "Respondendo", glyph: "s-ok" },
  degraded: { label: "Com pouca folga", glyph: "s-wait" },
  stale: { label: "Sem sinal", glyph: "s-unk" },
  offline: { label: "Fora do ar", glyph: "s-no" },
};
const KINDS: Record<string, string> = {
  dedicated: "só da IntraCode",
  personal: "computador de uma pessoa",
};
const gigabytes = (mb: number) =>
  `${(mb / 1024).toLocaleString("pt-BR", { maximumFractionDigits: 0 })} GB`;

function Machine({ runner, runs }: { runner: Runner; runs: string[] }) {
  const titles = useWorkTitles();
  const metrics = runner.metrics ?? {};
  const { label, glyph } = HEALTH[runner.health?.status ?? ""] ?? {
    label: "Estado desconhecido",
    glyph: "s-unk" as const,
  };
  const usage = (total: unknown, free: unknown) =>
    typeof total === "number" && typeof free === "number"
      ? { used: total - free, total }
      : null;
  const disk = usage(metrics.totalDiskMb, metrics.freeDiskMb);
  const memory = usage(metrics.totalMemoryMb, metrics.availableMemoryMb);
  return (
    <article className="card machine" aria-label={runner.name}>
      <h2>{runner.name}</h2>
      <p className="state">
        <Glyph name={glyph} />
        <span>
          <b className="cl">{label}</b>, vista <Time at={runner.lastSeen} ago />
          .
        </span>
      </p>
      <div className="meters">
        <Meter
          label="Trabalhos"
          used={runs.length}
          total={runner.effectiveMaxConcurrentRuns}
          text={`${runs.length} de ${runner.effectiveMaxConcurrentRuns}`}
        />
        {typeof metrics.load1 === "number" &&
          typeof metrics.cpuCount === "number" && (
            <Meter
              label="Processador"
              used={metrics.load1}
              total={metrics.cpuCount}
              text={`${metrics.load1.toLocaleString("pt-BR")} de ${metrics.cpuCount} núcleos`}
            />
          )}
        {memory && (
          <Meter
            label="Memória"
            {...memory}
            text={`${gigabytes(memory.used)} de ${gigabytes(memory.total)}`}
          />
        )}
        {disk && (
          <Meter
            label="Disco"
            {...disk}
            text={`${gigabytes(disk.used)} de ${gigabytes(disk.total)}`}
          />
        )}
      </div>
      <ul className="clist">
        {runs.map((id) => (
          <li key={id}>
            <a className="row" href={runLink(id)}>
              <span className="rt">
                <span className="t">{titles(id) ?? "Trabalho"}</span>
              </span>
              <svg className="chev" aria-hidden="true">
                <use href="#c-r" />
              </svg>
            </a>
          </li>
        ))}
      </ul>
      {runner.stage !== "normal" && (
        <Note glyph="s-wait">
          <p>
            Segura trabalhos novos para se recuperar
            {runner.stageReasons.length > 0 &&
              `: ${list(runner.stageReasons.map(reasonText))}`}
            .
          </p>
        </Note>
      )}
      <p className="foot">
        {runner.host} · {KINDS[runner.kind] ?? runner.kind}. Aceita:{" "}
        {list(runner.capabilities.tasks.map((task) => lower(taskName(task))))}.
      </p>
    </article>
  );
}

interface SkillUsage {
  projectId: string;
  id: string;
  version: string;
  checksum: string;
  runs: number;
  succeeded: number;
  accepted: number;
  lastUsedAt: string;
}

function Skills() {
  const { of, nameOf } = useProjects();
  const usage = useResource<SkillUsage[]>("/api/skills");
  return (
    <Section
      title="Habilidades dos agentes"
      note="São instruções prontas para um tipo de tarefa. Cada projeto diz quais aceita."
    >
      <Loaded resource={usage}>
        {(all) => {
          const entries = all.filter(of);
          return entries.length === 0 ? (
            <Empty>Nenhum trabalho usou uma habilidade ainda.</Empty>
          ) : (
            <Group>
              {entries.map((entry) => (
                <Fold
                  key={`${entry.projectId}/${entry.id}/${entry.checksum}`}
                  title={entry.id}
                  text={`${nameOf(entry.projectId)} · usada em ${count(entry.runs)} ${entry.runs === 1 ? "trabalho" : "trabalhos"}`}
                >
                  <p>
                    {capital(count(entry.succeeded))} terminaram bem e{" "}
                    {count(entry.accepted)} viraram entrega aceita. Último uso{" "}
                    <Time at={entry.lastUsedAt} />.
                  </p>
                  <p>
                    Versão {entry.version},{" "}
                    <code title={entry.checksum}>{short(entry.checksum)}</code>
                  </p>
                </Fold>
              ))}
            </Group>
          );
        }}
      </Loaded>
    </Section>
  );
}

interface Reservation {
  id: string;
  resourceKey: string;
  runId: string;
  runnerId: string;
  expiresAt: string;
}

/** Who holds what only one Run may use at a time. */
function SharedResources() {
  const titles = useWorkTitles();
  const held = useResource<Reservation[]>("/api/reservations?state=active");
  return (
    <Section
      title="Em uso exclusivo"
      note="Uma porta ou um banco que só um trabalho pode usar por vez."
    >
      <Loaded resource={held}>
        {(reservations) =>
          reservations.length === 0 ? (
            <Empty>Nada em uso exclusivo agora.</Empty>
          ) : (
            <Group>
              {reservations.map((reservation) => (
                <Row
                  key={reservation.id}
                  title={<code>{reservation.resourceKey}</code>}
                  text={
                    <>
                      {titles(reservation.runId) ?? "Um trabalho"}, em{" "}
                      {reservation.runnerId}, até{" "}
                      <Time at={reservation.expiresAt} />
                    </>
                  }
                  href={runLink(reservation.runId)}
                />
              ))}
            </Group>
          )
        }
      </Loaded>
    </Section>
  );
}

function Maintenance({
  limits,
}: {
  limits: NonNullable<Status["maintenance"]>["limits"];
}) {
  const { nameOf } = useProjects();
  return (
    <Section
      title="Manutenção da IntraCode"
      note="O que a IntraCode pode gastar para melhorar o próprio trabalho, separado do gasto do projeto."
    >
      <div className="cards">
        {limits.map(({ projectId, allowed, reason, budget, capacity }) => (
          <article key={projectId} className="card machine">
            <h3>{nameOf(projectId)}</h3>
            <p className="state">
              <Glyph name={allowed ? "s-ok" : "s-no"} />
              <span>{allowed ? "Permitida" : "Parada"}</span>
            </p>
            <div className="meters">
              {budget.limitUsd !== null && (
                <Meter
                  label="Orçamento"
                  used={budget.reservedUsd}
                  total={budget.limitUsd}
                  text={`${money(budget.reservedUsd)} de ${money(budget.limitUsd)}`}
                />
              )}
              {capacity.maxConcurrentRuns !== null && (
                <Meter
                  label="Trabalhos ao mesmo tempo"
                  used={capacity.activeRuns}
                  total={capacity.maxConcurrentRuns}
                  text={`${capacity.activeRuns} de ${capacity.maxConcurrentRuns}`}
                />
              )}
            </div>
            {reason && <p className="foot">{capital(reasonText(reason))}.</p>}
          </article>
        ))}
      </div>
    </Section>
  );
}

export function Fleet() {
  const { of } = useProjects();
  const status = useResource<Status>("/api/status");
  const limits = status.data?.maintenance?.limits.filter(of) ?? [];
  const lost =
    status.data?.runners.filter(({ health }) =>
      ["stale", "offline"].includes(health?.status ?? ""),
    ) ?? [];
  return (
    <Page
      title="Máquinas"
      lead={
        status.data &&
        (lost.length
          ? `${list(lost.map(({ name }) => name))} não ${lost.length > 1 ? "respondem" : "responde"}. As outras seguem trabalhando.`
          : status.data.runners.length
            ? "Todas respondem."
            : undefined)
      }
    >
      <Loaded resource={status}>
        {({ runners, capacityReservations }) =>
          runners.length ? (
            <div className="cards first">
              {runners.map((runner) => (
                <Machine
                  key={runner.id}
                  runner={runner}
                  runs={capacityReservations
                    .filter(
                      ({ runnerId, state }) =>
                        runnerId === runner.id && state === "active",
                    )
                    .map(({ runId }) => runId)}
                />
              ))}
            </div>
          ) : (
            <Empty>
              Nenhuma máquina cadastrada. Inicie uma com{" "}
              <code>bun run runner:dev</code>.
            </Empty>
          )
        }
      </Loaded>
      <SharedResources />
      {limits.length > 0 && <Maintenance limits={limits} />}
      <Skills />
    </Page>
  );
}
