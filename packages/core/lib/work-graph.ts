/**
 * One unit of work that can block another: `slice:<uuid>`,
 * `issue:<owner>/<repo>#<number>` or `run:<uuid>`.
 */
export type WorkRef = string;

export interface WorkNode {
  ref: WorkRef;
  /** The work was integrated, or a human declared it complete. */
  done: boolean;
}

/** `blocked` may only start after `blocker` is done. */
export interface WorkEdge {
  blocked: WorkRef;
  blocker: WorkRef;
}

export interface WorkNodeState extends WorkNode {
  /** Direct blockers that are not done. */
  blockedBy: WorkRef[];
  eligible: boolean;
  /** How many unfinished nodes wait for this one, directly or not. */
  unblocks: number;
  /** Nodes in the longest unfinished chain that starts here. */
  chainLength: number;
}

export interface WorkGraphAnalysis {
  nodes: WorkNodeState[];
  /** The longest unfinished chain, in execution order. */
  criticalPath: WorkRef[];
}

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const WORK_REF = new RegExp(
  `^(?:(?:slice|run):${UUID}|issue:[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+#[1-9][0-9]{0,9})$`,
);

export function isWorkRef(value: unknown): value is WorkRef {
  return typeof value === "string" && WORK_REF.test(value);
}

const group = (
  edges: readonly WorkEdge[],
  from: keyof WorkEdge,
  to: keyof WorkEdge,
): Map<WorkRef, WorkRef[]> => {
  const result = new Map<WorkRef, Set<WorkRef>>();
  for (const edge of edges)
    result.set(edge[from], (result.get(edge[from]) ?? new Set()).add(edge[to]));
  return new Map([...result].map(([ref, refs]) => [ref, [...refs].sort()]));
};

/**
 * Returns the cycle that `added` would close, as the chain of blockers from
 * `added.blocked` back to itself, or null when the graph stays acyclic.
 */
export function findDependencyCycle(
  edges: readonly WorkEdge[],
  added: WorkEdge,
): WorkRef[] | null {
  if (added.blocked === added.blocker) return [added.blocked, added.blocked];
  const blockers = group(edges, "blocked", "blocker");
  const cameFrom = new Map<WorkRef, WorkRef>([[added.blocker, added.blocked]]);
  const queue = [added.blocker];
  for (let ref = queue.shift(); ref !== undefined; ref = queue.shift()) {
    if (ref === added.blocked) break;
    for (const next of blockers.get(ref) ?? [])
      if (!cameFrom.has(next)) {
        cameFrom.set(next, ref);
        queue.push(next);
      }
  }
  if (!cameFrom.has(added.blocked)) return null;
  const chain = [added.blocked];
  let ref = cameFrom.get(added.blocked)!;
  while (ref !== added.blocked) {
    chain.unshift(ref);
    ref = cameFrom.get(ref)!;
  }
  return [added.blocked, ...chain];
}

/**
 * Computes eligibility, critical path and unblocking value. A node of a cycle
 * is never eligible, because one of its blockers can never finish.
 */
export function analyzeWorkGraph(input: {
  nodes: readonly WorkNode[];
  edges: readonly WorkEdge[];
}): WorkGraphAnalysis {
  const done = new Map(input.nodes.map((node) => [node.ref, node.done]));
  // A blocker nobody knows about cannot be proven done.
  for (const { blocked, blocker } of input.edges)
    for (const ref of [blocked, blocker])
      if (!done.has(ref)) done.set(ref, false);
  const open = input.edges.filter(
    ({ blocked, blocker }) => !done.get(blocked) && !done.get(blocker),
  );
  const blockers = group(open, "blocked", "blocker");
  const dependents = group(open, "blocker", "blocked");

  // Kahn's order visits every blocker before what it blocks, without recursion.
  const missing = new Map(
    [...done.keys()].map((ref) => [ref, blockers.get(ref)?.length ?? 0]),
  );
  const order = [...done.keys()]
    .filter((ref) => !done.get(ref) && missing.get(ref) === 0)
    .sort();
  for (let index = 0; index < order.length; index += 1)
    for (const next of dependents.get(order[index]!) ?? []) {
      missing.set(next, missing.get(next)! - 1);
      if (missing.get(next) === 0) order.push(next);
    }

  const downstream = new Map<WorkRef, Set<WorkRef>>();
  const chain = new Map<WorkRef, number>();
  const next = new Map<WorkRef, WorkRef>();
  for (const ref of [...order].reverse()) {
    const reached = new Set<WorkRef>();
    let longest = 0;
    for (const dependent of dependents.get(ref) ?? []) {
      reached.add(dependent);
      for (const further of downstream.get(dependent) ?? [])
        reached.add(further);
      const length = chain.get(dependent) ?? 0;
      if (length > longest) {
        longest = length;
        next.set(ref, dependent);
      }
    }
    downstream.set(ref, reached);
    chain.set(ref, longest + 1);
  }

  const criticalPath: WorkRef[] = [];
  let step: WorkRef | undefined = order
    .filter((ref) => !blockers.has(ref))
    .sort((a, b) => chain.get(b)! - chain.get(a)! || (a < b ? -1 : 1))[0];
  while (step !== undefined) {
    criticalPath.push(step);
    step = next.get(step);
  }

  return {
    nodes: [...done].map(([ref, isDone]) => ({
      ref,
      done: isDone,
      blockedBy: blockers.get(ref) ?? [],
      eligible: !isDone && !blockers.has(ref),
      unblocks: downstream.get(ref)?.size ?? 0,
      chainLength: chain.get(ref) ?? 0,
    })),
    criticalPath,
  };
}

const PATH_SEGMENTS = /^[A-Za-z0-9_@.[\]() -]+(?:\/[A-Za-z0-9_@.[\]() -]+)*$/;

/** A repository path without `..`, a leading slash or a glob; null if invalid. */
export function normalizeWorkPath(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const path = value.trim().replace(/^\.\//, "").replace(/\/+$/, "");
  if (!path || path.length > 300 || !PATH_SEGMENTS.test(path)) return null;
  return path.split("/").some((part) => part === "." || part === "..")
    ? null
    : path;
}

/** The first pair of paths where one is the other or contains it. */
export function findPathConflict(
  left: readonly string[],
  right: readonly string[],
): { left: string; right: string } | null {
  for (const a of left)
    for (const b of right)
      if (a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`))
        return { left: a, right: b };
  return null;
}
