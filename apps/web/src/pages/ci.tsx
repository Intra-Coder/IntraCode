import { useResource } from "../api";
import { Glyph } from "../icons";
import { OperationButton } from "../operations";
import { useProjects } from "../project";
import { runLink } from "../router";
import { Empty, Loaded, Page, Section, Time } from "../ui";
import { capital } from "../words";

interface Experiment {
  id: string;
  projectId: string;
  pipeline: string;
  metric: string;
  hypothesis: string;
  commit: string | null;
  revertRunId: string | null;
  openedAt: string;
  verdict: {
    verdict: "accepted" | "rejected";
    change: number;
    reasons: string[];
    baseline: { median: Record<string, number | null> };
    candidate: { median: Record<string, number | null> };
  } | null;
}

const seconds = (value: number | null | undefined) =>
  value === null || value === undefined
    ? "—"
    : `${value.toLocaleString("pt-BR", { maximumFractionDigits: 1 })} s`;

/** Why a verdict was reached, said by the Orchestrator in a fixed form. */
function reasonInWords(reason: string) {
  const tests = /^tests went from (\d+) to (\d+|unknown)$/.exec(reason);
  if (tests)
    return tests[2] === "unknown"
      ? `Antes rodavam ${tests[1]} testes; depois, ninguém sabe quantos.`
      : `Antes rodavam ${tests[1]} testes; depois, só ${tests[2]}.`;
  const missing = /^checks no longer run: (.+)$/.exec(reason);
  if (missing) return `Deixou de rodar: ${missing[1]}.`;
  return `${capital(reason)}.`;
}

export function Ci() {
  const { of, nameOf, current } = useProjects();
  const experiments = useResource<Experiment[]>("/api/ci/experiments");
  const entries = experiments.data?.filter(of) ?? [];
  const open = entries.filter(({ verdict }) => !verdict).length;
  return (
    <Page
      title="Esteira de testes"
      eyebrow={current?.name ?? "Todos os projetos"}
      lead="Cada mudança na esteira é um experimento: a IntraCode mede antes, mede depois e desfaz o que piorou."
    >
      <div className="actions">
        <OperationButton
          kind="open-ci-experiment"
          projectId={current?.id}
          tone="fill"
          ask={["ref"]}
          big
        >
          Novo experimento
        </OperationButton>
      </div>
      <Section
        title="Experimentos"
        aside={
          open
            ? `${open} em aberto`
            : entries.length
              ? "Todos decididos"
              : undefined
        }
      >
        <Loaded resource={experiments}>
          {() =>
            entries.length === 0 ? (
              <Empty>
                Nenhum experimento ainda. Comece um antes de mudar a esteira,
                para ter com o que comparar.
              </Empty>
            ) : (
              <ul className="dcards">
                {entries.map((entry) => {
                  const { verdict } = entry;
                  const accepted = verdict?.verdict === "accepted";
                  return (
                    <li key={entry.id} className="dcard">
                      <p className="dc-top">
                        <span>
                          {entry.pipeline}
                          {!current && ` · ${nameOf(entry.projectId)}`} ·{" "}
                          <Time at={entry.openedAt} />
                        </span>
                      </p>
                      <p className="dc-q">{entry.hypothesis}</p>
                      {verdict ? (
                        <>
                          <p className="dc-undo">
                            <Glyph name={accepted ? "s-ok" : "s-no"} />
                            <span>
                              <b>{accepted ? "Ficou melhor" : "Recusada"}.</b>{" "}
                              Foi de{" "}
                              {seconds(verdict.baseline.median[entry.metric])}{" "}
                              para{" "}
                              {seconds(verdict.candidate.median[entry.metric])}.{" "}
                              {verdict.reasons.map(reasonInWords).join(" ")}
                            </span>
                          </p>
                          {entry.revertRunId && (
                            <p className="dc-act">
                              <a
                                className="pill plain"
                                href={runLink(entry.revertRunId)}
                              >
                                <span>Ver o trabalho que desfaz</span>
                              </a>
                            </p>
                          )}
                        </>
                      ) : (
                        <div className="dc-act">
                          <OperationButton
                            kind="close-ci-experiment"
                            projectId={entry.projectId}
                            input={{ experimentId: entry.id }}
                            about={entry.hypothesis}
                            ask={["ref"]}
                            tone="fill"
                          >
                            Medir de novo
                          </OperationButton>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )
          }
        </Loaded>
      </Section>
    </Page>
  );
}
