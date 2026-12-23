import {
  analyzeWorkGraph,
  findDependencyCycle,
  findPathConflict,
  isWorkRef,
  type WorkEdge,
  type WorkGraphAnalysis,
  type WorkNodeState,
  type WorkRef,
} from "@software-factory/core";
import type { Pool, PoolClient } from "pg";
import { StoreError } from "./store-error";

type Db = Pool | PoolClient;

export type WorkSource = "operation" | "github";

export const WORK_GRAPH_SCHEMA = `
  ALTER TABLE decomposition_slices
    ADD COLUMN IF NOT EXISTS paths jsonb NOT NULL DEFAULT '[]'::jsonb;
  CREATE TABLE IF NOT EXISTS work_dependencies (
    project_id text NOT NULL REFERENCES projects(id),
    blocked_ref text NOT NULL,
    blocker_ref text NOT NULL,
    source text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, blocked_ref, blocker_ref, source)
  );
  CREATE TABLE IF NOT EXISTS work_completions (
    project_id text NOT NULL REFERENCES projects(id),
    ref text NOT NULL,
    source text NOT NULL,
    reason text NOT NULL,
    completed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (project_id, ref, source)
  );
`;

export interface WorkGraphNodeRecord extends WorkNodeState {
  title: string | null;
  /** Other references to the same work, such as the Issue of a slice. */
  aliases: WorkRef[];
  paths: string[];
  /** Started and not finished: its paths are taken. */
  inProgress: boolean;
}

export interface WorkGraphRecord {
  projectId: string;
  nodes: WorkGraphNodeRecord[];
  edges: WorkEdge[];
  criticalPath: WorkGraphAnalysis["criticalPath"];
}

interface LoadedGraph extends WorkGraphRecord {
  canonical(ref: WorkRef): WorkRef;
}

const issueRef = (repository: string, number: number): WorkRef =>
  `issue:${repository}#${number}`;

// A version of a Spec that nobody approved is a proposal, not work.
const SLICE_IS_WORK = `NOT EXISTS (
  SELECT 1 FROM spec_turns t JOIN specs ON specs.id = t.spec_id
  WHERE t.run_id = s.run_id AND specs.approved_version IS DISTINCT FROM t.version
)`;

/**
 * Builds the graph of a project from what is already recorded: slice
 * dependencies, explicit edges, integrations and declared completions. Nothing
 * derived is stored, so a finished Run changes eligibility immediately.
 */
async function load(db: Db, projectId: string): Promise<LoadedGraph> {
  const rows = async (sql: string) => (await db.query(sql, [projectId])).rows;
  // Sequential: inside a transaction there is a single connection.
  const slices = await rows(
    `SELECT id, run_id, slice_key, title, dependencies, paths, repository, github_issue_number
     FROM decomposition_slices s WHERE project_id = $1 AND ${SLICE_IS_WORK}`,
  );
  const explicit = await rows(
    "SELECT DISTINCT blocked_ref, blocker_ref FROM work_dependencies WHERE project_id = $1",
  );
  const completions = await rows(
    "SELECT DISTINCT ref FROM work_completions WHERE project_id = $1",
  );
  const runs = await rows(
    `SELECT r.id, r.task, r.status, r.slice_id, r.issue_repository, r.issue_number,
            (i.run_id IS NOT NULL) AS integrated
     FROM runs r LEFT JOIN run_integrations i ON i.run_id = r.id
     WHERE r.project_id = $1
       AND (i.run_id IS NOT NULL
         OR (r.slice_id IS NOT NULL AND r.task IN ('implement', 'rework')
             AND r.status IN ('assigned', 'running', 'succeeded'))
         OR EXISTS (SELECT 1 FROM work_dependencies d
                    WHERE d.project_id = r.project_id
                      AND ('run:' || r.id) IN (d.blocked_ref, d.blocker_ref)))`,
  );

  const sliceRef = (id: string): WorkRef => `slice:${id}`;
  const canonicalOf = new Map<WorkRef, WorkRef>();
  const byKey = new Map<string, WorkRef>();
  for (const slice of slices) {
    const ref = sliceRef(slice.id);
    byKey.set(`${slice.run_id} ${slice.slice_key}`, ref);
    if (slice.repository && slice.github_issue_number)
      canonicalOf.set(
        issueRef(slice.repository, slice.github_issue_number),
        ref,
      );
  }
  const canonical = (ref: WorkRef): WorkRef => canonicalOf.get(ref) ?? ref;

  const edges: WorkEdge[] = [];
  const seen = new Set<string>();
  const addEdge = (blocked: WorkRef, blocker: WorkRef) => {
    const edge = { blocked: canonical(blocked), blocker: canonical(blocker) };
    const key = `${edge.blocked} ${edge.blocker}`;
    if (edge.blocked === edge.blocker || seen.has(key)) return;
    seen.add(key);
    edges.push(edge);
  };
  for (const slice of slices)
    for (const key of slice.dependencies as string[])
      addEdge(
        sliceRef(slice.id),
        byKey.get(`${slice.run_id} ${key}`) ?? `slice:unknown-${key}`,
      );
  for (const { blocked_ref, blocker_ref } of explicit)
    addEdge(blocked_ref, blocker_ref);

  const done = new Set<WorkRef>(completions.map(({ ref }) => canonical(ref)));
  const inProgress = new Set<WorkRef>();
  for (const run of runs) {
    const refs = [`run:${run.id}`];
    if (run.slice_id) refs.push(sliceRef(run.slice_id));
    if (run.issue_repository && run.issue_number)
      refs.push(canonical(issueRef(run.issue_repository, run.issue_number)));
    const delivers = ["implement", "rework", "ratchet"].includes(run.task);
    if (run.integrated) for (const ref of refs) done.add(ref);
    else {
      if (run.status === "succeeded" && !delivers) done.add(refs[0]!);
      if (run.slice_id) inProgress.add(sliceRef(run.slice_id));
    }
  }

  const known = new Map<WorkRef, (typeof slices)[number] | null>(
    slices.map((slice) => [sliceRef(slice.id), slice]),
  );
  for (const { blocked, blocker } of edges)
    for (const ref of [blocked, blocker])
      if (!known.has(ref)) known.set(ref, null);
  const analysis = analyzeWorkGraph({
    nodes: [...known.keys()].map((ref) => ({ ref, done: done.has(ref) })),
    edges,
  });
  const aliases = new Map<WorkRef, WorkRef[]>();
  for (const [alias, ref] of canonicalOf)
    aliases.set(ref, [...(aliases.get(ref) ?? []), alias]);
  return {
    projectId,
    nodes: analysis.nodes.map((node) => {
      const slice = known.get(node.ref);
      return {
        ...node,
        title: slice ? `${slice.slice_key}: ${slice.title}` : null,
        aliases: aliases.get(node.ref) ?? [],
        paths: slice?.paths ?? [],
        inProgress: !node.done && inProgress.has(node.ref),
      };
    }),
    edges,
    criticalPath: analysis.criticalPath,
    canonical,
  };
}

export async function getWorkGraph(
  pool: Pool,
  projectId: string,
): Promise<WorkGraphRecord> {
  const { canonical: _, ...graph } = await load(pool, projectId);
  return graph;
}

export interface QueuedWork {
  id: string;
  project_id: string;
  task: string;
  slice_id: string | null;
  issue_repository: string | null;
  issue_number: number | null;
  priority: number;
  created_at: Date;
}

export interface WorkAdmission<T> {
  /** Highest priority first; ties go to the longest chain it holds back. */
  ordered: T[];
  /** Why a Run may not be offered now. */
  waiting: Map<string, { reason: string; details: string[] }>;
}

/** Applies the graph to the queue inside the claim transaction. */
export async function admitQueuedWork<T extends QueuedWork>(
  client: PoolClient,
  queued: readonly T[],
): Promise<WorkAdmission<T>> {
  const graphs = new Map<string, LoadedGraph>();
  for (const { project_id } of queued)
    if (!graphs.has(project_id))
      graphs.set(project_id, await load(client, project_id));
  const waiting: WorkAdmission<T>["waiting"] = new Map();
  const weight = new Map<string, { chain: number; unblocks: number }>();
  for (const run of queued) {
    const graph = graphs.get(run.project_id)!;
    const byRef = new Map(graph.nodes.map((node) => [node.ref, node]));
    const refs: WorkRef[] = [`run:${run.id}`];
    // Reviews and Rework finish work that already started, so only the Task
    // that starts it waits for what blocks the slice or the Issue.
    if (run.task === "implement") {
      if (run.slice_id) refs.push(`slice:${run.slice_id}`);
      if (run.issue_repository && run.issue_number)
        refs.push(
          graph.canonical(issueRef(run.issue_repository, run.issue_number)),
        );
    }
    const nodes = refs.flatMap((ref) => byRef.get(ref) ?? []);
    weight.set(run.id, {
      chain: Math.max(0, ...nodes.map((node) => node.chainLength)),
      unblocks: Math.max(0, ...nodes.map((node) => node.unblocks)),
    });
    const blockedBy = [...new Set(nodes.flatMap((node) => node.blockedBy))];
    if (blockedBy.length > 0) {
      waiting.set(run.id, {
        reason: "blocked-by-dependency",
        details: blockedBy.map((ref) => `waits for ${ref}`),
      });
      continue;
    }
    const own = nodes.find((node) => node.paths.length > 0);
    if (!own) continue;
    for (const other of graph.nodes) {
      if (!other.inProgress || other.ref === own.ref) continue;
      const conflict = findPathConflict(own.paths, other.paths);
      if (!conflict) continue;
      waiting.set(run.id, {
        reason: "path-conflict",
        details: [
          `${conflict.left} conflicts with ${conflict.right} of ${other.ref}`,
        ],
      });
      break;
    }
  }
  const ordered = [...queued].sort((a, b) => {
    const left = weight.get(a.id)!;
    const right = weight.get(b.id)!;
    return (
      b.priority - a.priority ||
      right.chain - left.chain ||
      right.unblocks - left.unblocks ||
      a.created_at.getTime() - b.created_at.getTime()
    );
  });
  return { ordered, waiting };
}

async function inGraphTransaction<T>(
  pool: Pool,
  projectId: string,
  change: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Two edges written at once could close a cycle that neither sees.
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `work-graph:${projectId}`,
    ]);
    const result = await change(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

async function requireRef(
  client: PoolClient,
  projectId: string,
  ref: unknown,
): Promise<WorkRef> {
  if (!isWorkRef(ref))
    throw new StoreError(
      "work-ref-invalid",
      "a work reference must be slice:<uuid>, run:<uuid> or issue:<owner>/<repo>#<number>",
    );
  const [kind, id] = ref.split(":") as [string, string];
  if (kind === "issue") return ref;
  const table = kind === "slice" ? "decomposition_slices" : "runs";
  const found = await client.query(
    `SELECT 1 FROM ${table} WHERE id = $1::uuid AND project_id = $2`,
    [id, projectId],
  );
  if (!found.rows[0])
    throw new StoreError(
      "work-ref-invalid",
      `${ref} does not exist in this project`,
    );
  return ref;
}

async function insertEdge(
  client: PoolClient,
  projectId: string,
  edge: WorkEdge,
  source: WorkSource,
): Promise<void> {
  const graph = await load(client, projectId);
  const cycle = findDependencyCycle(graph.edges, {
    blocked: graph.canonical(edge.blocked),
    blocker: graph.canonical(edge.blocker),
  });
  if (cycle)
    throw new StoreError(
      "work-dependency-cycle",
      `dependency would close a cycle: ${cycle.join(" waits for ")}`,
    );
  await client.query(
    `INSERT INTO work_dependencies (project_id, blocked_ref, blocker_ref, source)
     VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
    [projectId, edge.blocked, edge.blocker, source],
  );
}

/** Adds or removes an edge declared by a person. A cycle is refused. */
export async function setWorkDependency(
  pool: Pool,
  input: {
    projectId: string;
    blocked: unknown;
    blocker: unknown;
    present: boolean;
  },
): Promise<WorkEdge> {
  const { projectId } = input;
  return inGraphTransaction(pool, projectId, async (client) => {
    const edge = {
      blocked: await requireRef(client, projectId, input.blocked),
      blocker: await requireRef(client, projectId, input.blocker),
    };
    if (input.present) await insertEdge(client, projectId, edge, "operation");
    else {
      const removed = await client.query(
        `DELETE FROM work_dependencies
         WHERE project_id = $1 AND blocked_ref = $2 AND blocker_ref = $3
           AND source = 'operation'`,
        [projectId, edge.blocked, edge.blocker],
      );
      if (removed.rowCount === 0)
        throw new StoreError(
          "work-dependency-not-found",
          "only a dependency declared by an operation can be removed; complete the blocker instead",
        );
    }
    return edge;
  });
}

/** Declares work complete, or withdraws that declaration, on a person's word. */
export async function setWorkCompletion(
  pool: Pool,
  input: { projectId: string; ref: unknown; done: boolean; reason: string },
): Promise<WorkRef> {
  return inGraphTransaction(pool, input.projectId, async (client) => {
    const ref = await requireRef(client, input.projectId, input.ref);
    await client.query(
      input.done
        ? `INSERT INTO work_completions (project_id, ref, source, reason)
           VALUES ($1, $2, 'operation', $3)
           ON CONFLICT (project_id, ref, source) DO UPDATE SET reason = EXCLUDED.reason`
        : `DELETE FROM work_completions
           WHERE project_id = $1 AND ref = $2 AND source = 'operation'`,
      input.done ? [input.projectId, ref, input.reason] : [input.projectId, ref],
    );
    return ref;
  });
}

export interface ObservedIssueWork {
  projectId: string;
  repository: string;
  /** Every open Issue, with the blockers its body declares. */
  open: ReadonlyArray<{ number: number; blockedBy: readonly WorkRef[] }>;
  /** Issues GitHub reports as closed because they were completed. */
  completed: readonly number[];
}

/**
 * Replaces what GitHub declares for the open Issues of a repository. An edge
 * that would close a cycle is skipped and returned.
 */
export async function syncIssueWork(
  pool: Pool,
  input: ObservedIssueWork,
): Promise<{ refused: WorkEdge[] }> {
  const { projectId, repository } = input;
  return inGraphTransaction(pool, projectId, async (client) => {
    const refs = input.open.map(({ number }) => issueRef(repository, number));
    const wanted = input.open.flatMap(({ number, blockedBy }) =>
      blockedBy.map((blocker) => ({
        blocked: issueRef(repository, number),
        blocker,
      })),
    );
    await client.query(
      `DELETE FROM work_dependencies
       WHERE project_id = $1 AND source = 'github' AND blocked_ref = ANY($2)
         AND (blocked_ref || ' ' || blocker_ref) <> ALL($3)`,
      [projectId, refs, wanted.map((edge) => `${edge.blocked} ${edge.blocker}`)],
    );
    // A reopened Issue is no longer complete.
    await client.query(
      `DELETE FROM work_completions
       WHERE project_id = $1 AND source = 'github' AND ref = ANY($2)`,
      [projectId, refs],
    );
    for (const number of input.completed)
      await client.query(
        `INSERT INTO work_completions (project_id, ref, source, reason)
         VALUES ($1, $2, 'github', 'issue closed as completed') ON CONFLICT DO NOTHING`,
        [projectId, issueRef(repository, number)],
      );
    const existing = await client.query(
      "SELECT blocked_ref, blocker_ref FROM work_dependencies WHERE project_id = $1 AND source = 'github'",
      [projectId],
    );
    const present = new Set(
      existing.rows.map((row) => `${row.blocked_ref} ${row.blocker_ref}`),
    );
    const refused: WorkEdge[] = [];
    for (const edge of wanted) {
      if (!isWorkRef(edge.blocker)) continue;
      if (present.has(`${edge.blocked} ${edge.blocker}`)) continue;
      try {
        await insertEdge(client, projectId, edge, "github");
      } catch (error) {
        if (
          !(error instanceof StoreError) ||
          error.code !== "work-dependency-cycle"
        )
          throw error;
        refused.push(edge);
      }
    }
    return { refused };
  });
}

/** Issues that block something and are not known to be complete. */
export async function listOpenIssueBlockers(
  pool: Pool,
  projectId: string,
  repository: string,
): Promise<number[]> {
  const result = await pool.query(
    `SELECT DISTINCT split_part(d.blocker_ref, '#', 2)::int AS number
     FROM work_dependencies d
     WHERE d.project_id = $1 AND starts_with(d.blocker_ref, $2)
       AND NOT EXISTS (SELECT 1 FROM work_completions c
                       WHERE c.project_id = d.project_id AND c.ref = d.blocker_ref)
     UNION
     SELECT github_issue_number FROM decomposition_slices s
     WHERE s.project_id = $1 AND s.repository = $3 AND s.github_issue_number IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM work_completions c
                       WHERE c.project_id = s.project_id
                         AND c.ref = 'issue:' || s.repository || '#' || s.github_issue_number)
     ORDER BY number`,
    [projectId, `issue:${repository}#`, repository],
  );
  return result.rows.map((row) => row.number);
}
