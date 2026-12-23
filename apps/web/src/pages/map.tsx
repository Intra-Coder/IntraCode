import { useResource } from "../api";
import { Glyph, type GlyphName } from "../icons";
import { OperationButton } from "../operations";
import { chooseProject, useProjects } from "../project";
import type { WorkGraph } from "../types";
import { Empty, Fold, Group, Loaded, Page, Pick, Section } from "../ui";
import { capital, count, list } from "../words";

const NODE = { width: 220, height: 64, gapX: 56, gapY: 14 };
type Node = WorkGraph["nodes"][number];

const nameOf = (node: Node) => node.title ?? node.ref.replace(/^\w+:/, "");
const stateOf = (node: Node): { glyph: GlyphName; label: string } =>
  node.done
    ? { glyph: "s-ok", label: "Concluído" }
    : node.inProgress
      ? { glyph: "s-run", label: "Em andamento" }
      : node.eligible
        ? { glyph: "s-on", label: "Pronto para começar" }
        : {
            glyph: "s-todo",
            label: `Espera ${count(node.blockedBy.length)}`,
          };

/** Places each item one column after the last of its blockers. */
function layout(graph: WorkGraph) {
  const blockers = new Map<string, string[]>();
  for (const { blocked, blocker } of graph.edges)
    blockers.set(blocked, [...(blockers.get(blocked) ?? []), blocker]);
  const depth = new Map<string, number>();
  const measure = (ref: string): number => {
    const known = depth.get(ref);
    if (known !== undefined) return known;
    depth.set(ref, 0);
    const value = Math.max(
      0,
      ...(blockers.get(ref) ?? []).map((blocker) => measure(blocker) + 1),
    );
    depth.set(ref, value);
    return value;
  };
  const rows: number[] = [];
  return new Map(
    graph.nodes.map((node) => {
      const column = measure(node.ref);
      const row = rows[column] ?? 0;
      rows[column] = row + 1;
      return [
        node.ref,
        {
          x: column * (NODE.width + NODE.gapX),
          y: row * (NODE.height + NODE.gapY),
        },
      ] as const;
    }),
  );
}

function Drawing({ graph }: { graph: WorkGraph }) {
  const at = layout(graph);
  const points = [...at.values()];
  const width = Math.max(...points.map(({ x }) => x)) + NODE.width;
  const height = Math.max(...points.map(({ y }) => y)) + NODE.height;
  const critical = new Set(graph.criticalPath);
  return (
    <div
      className="graph"
      role="region"
      aria-label="Mapa das dependências"
      tabIndex={0}
    >
      <div style={{ width, height }}>
        <svg width={width} height={height} aria-hidden="true">
          {graph.edges.map(({ blocked, blocker }) => {
            const from = at.get(blocker);
            const to = at.get(blocked);
            if (!from || !to) return null;
            const [x1, y1, x2, y2] = [
              from.x + NODE.width,
              from.y + NODE.height / 2,
              to.x,
              to.y + NODE.height / 2,
            ];
            const middle = (x1 + x2) / 2;
            return (
              <path
                key={`${blocker}>${blocked}`}
                className={
                  critical.has(blocked) && critical.has(blocker)
                    ? "critical"
                    : undefined
                }
                d={`M${x1},${y1} C${middle},${y1} ${middle},${y2} ${x2},${y2}`}
              />
            );
          })}
        </svg>
        {graph.nodes.map((node) => {
          const { x, y } = at.get(node.ref)!;
          const { glyph, label } = stateOf(node);
          return (
            <div
              key={node.ref}
              className={critical.has(node.ref) ? "node critical" : "node"}
              style={{
                left: x,
                top: y,
                width: NODE.width,
                height: NODE.height,
              }}
            >
              <Glyph name={glyph} />
              <div className="rt">
                <span className="t">{nameOf(node)}</span>
                <span className="s">{label}</span>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

export function WorkMap() {
  const { projects, current } = useProjects();
  const project = current ?? projects[0];
  const graph = useResource<WorkGraph>(
    project
      ? `/api/projects/${encodeURIComponent(project.id)}/work-graph`
      : null,
  );
  const nodes = graph.data?.nodes ?? [];
  const ready = nodes.filter(
    ({ eligible, done, inProgress }) => eligible && !done && !inProgress,
  );
  const names = new Map(nodes.map((node) => [node.ref, nameOf(node)]));
  return (
    <Page
      title="Mapa"
      eyebrow={project?.name}
      lead={
        nodes.length
          ? `${capital(count(ready.length))} ${ready.length > 1 ? "itens podem" : "item pode"} começar agora. O caminho mais longo tem ${count(graph.data!.criticalPath.length)} ${graph.data!.criticalPath.length > 1 ? "itens" : "item"} por concluir.`
          : "O que depende do quê, e por onde dá para começar."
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
      {!project ? (
        <Empty>Nenhum projeto cadastrado.</Empty>
      ) : (
        <Loaded resource={graph}>
          {(data) =>
            data.nodes.length ? (
              <>
                <Section
                  title="Dependências"
                  aside="Da esquerda para a direita"
                  note="O contorno mais forte marca o caminho mais longo: é ele que define quando tudo termina."
                >
                  <Drawing graph={data} />
                </Section>
                <Section title="Em lista">
                  <Group lead="glyphs">
                    {data.nodes.map((node) => {
                      const { glyph, label } = stateOf(node);
                      return (
                        <Fold
                          key={node.ref}
                          mark={<Glyph name={glyph} />}
                          title={nameOf(node)}
                          text={label}
                        >
                          <p>
                            {node.blockedBy.length
                              ? `Espera por ${list(node.blockedBy.map((ref) => names.get(ref) ?? ref))}.`
                              : "Não espera por nada."}{" "}
                            {node.unblocks > 0 &&
                              `Quando terminar, libera ${count(node.unblocks)}.`}
                          </p>
                          <p>
                            <code>{node.ref}</code>
                          </p>
                          <p>
                            <OperationButton
                              kind="set-work-completion"
                              projectId={project.id}
                              input={{ ref: node.ref, done: !node.done }}
                              about={nameOf(node)}
                            >
                              {node.done
                                ? "Desmarcar como concluído"
                                : "Marcar como concluído"}
                            </OperationButton>
                          </p>
                        </Fold>
                      );
                    })}
                  </Group>
                </Section>
              </>
            ) : (
              <Empty>
                Este projeto ainda não tem partes nem dependências. Um plano
                aprovado cria as dele.
              </Empty>
            )
          }
        </Loaded>
      )}
      {project && (
        <div className="actions">
          <OperationButton
            kind="set-work-dependency"
            projectId={project.id}
            big
          >
            Criar dependência
          </OperationButton>
        </div>
      )}
    </Page>
  );
}
