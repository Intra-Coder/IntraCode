import { createAccessClient } from "@software-factory/access";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, realpathSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import type {
  PendingResourceSummary,
  RunnerManifestReport,
  RunnerOffer,
  RunReassignment,
  RunRequirements,
  SharedResourceReservation,
} from "@software-factory/core";
import { createClient } from "./client";
import { contextPathFor } from "./context";
import { createLocalPostgresAdapter, defaultRunDatabaseName } from "./database";
import type { PilotMcpClient } from "./pilot-mcp";

// Keep the fixture on a local PostgreSQL instance. IPv4 loopback also
// supports sandboxes where the default Unix socket cannot be opened.
export const pilotPgHost = process.env.FACTORY_PILOT_PG_HOST ?? "/tmp";

export const pilotPgPort = process.env.PGPORT ?? "5432";

export const pilotPgArgs = ["-h", pilotPgHost, "-p", pilotPgPort];

export const root = realpathSync(mkdtempSync(join(os.tmpdir(), "sf-pilot-")));

export const db = "sf_test_" + crypto.randomUUID().replaceAll("-", "");

export const legacyDb =
  "exemplo_test_pilot_unknown_" +
  crypto.randomUUID().replaceAll("-", "").slice(0, 12);

export const pilotPort = Number(
  process.env.FACTORY_PILOT_PORT ?? 14310,
);

export const pilotLockPort = Number(
  process.env.FACTORY_PILOT_LOCK_PORT ?? 14311,
);

export const url = `http://127.0.0.1:${pilotPort}`;

export const runnerHost = os.hostname().trim().toLowerCase();

export const markerLog = join(root, "opencode-invocations.log");

export const githubNumbers = { nextPull: 50 };

let nextCommentId = 1;

export const githubComments: Array<{
  id: string;
  issueNumber: number;
  body: string;
}> = [];

export const githubPulls: Array<{
  number: number;
  title: string;
  body: string;
  draft: boolean;
  state: string;
  html_url: string;
  head: { ref: string };
  base: { ref: string };
}> = [];

export const githubIssues: Array<{
  id: number;
  number: number;
  title: string;
  body: string;
}> = [];

export const githubSubIssues: Array<{ parent: number; id: number }> = [];

export const githubFixture = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const requestUrl = new URL(request.url);
    if (
      request.method === "GET" &&
      requestUrl.pathname === "/repos/acme/fixture/pulls"
    ) {
      const headParam = requestUrl.searchParams.get("head") ?? "";
      const branch = headParam.includes(":")
        ? headParam.slice(headParam.indexOf(":") + 1)
        : headParam;
      const base = requestUrl.searchParams.get("base");
      return Response.json(
        githubPulls.filter(
          (pull) =>
            pull.head.ref === branch && (!base || pull.base.ref === base),
        ),
      );
    }
    if (
      request.method === "POST" &&
      requestUrl.pathname === "/repos/acme/fixture/issues"
    ) {
      const { title, body } = (await request.json()) as Record<string, string>;
      const number = 900 + githubIssues.length;
      const issue = { id: 9_000 + number, number, title: title!, body: body! };
      githubIssues.push(issue);
      return Response.json(issue, { status: 201 });
    }
    const subIssueMatch = requestUrl.pathname.match(
      /^\/repos\/acme\/fixture\/issues\/(\d+)\/sub_issues$/,
    );
    if (request.method === "POST" && subIssueMatch) {
      const body = (await request.json()) as { sub_issue_id: number };
      githubSubIssues.push({
        parent: Number(subIssueMatch[1]),
        id: body.sub_issue_id,
      });
      return Response.json({}, { status: 201 });
    }
    const commentMatch = requestUrl.pathname.match(
      /^\/repos\/acme\/fixture\/issues\/(\d+)\/comments$/,
    );
    if (request.method === "POST" && commentMatch) {
      const body = (await request.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const comment = {
        id: String(nextCommentId++),
        issueNumber: Number(commentMatch[1]),
        body: String(body.body ?? ""),
      };
      githubComments.push(comment);
      return Response.json({ id: comment.id }, { status: 201 });
    }
    if (request.method === "GET" && commentMatch) {
      const issueNumber = Number(commentMatch[1]);
      return Response.json(
        githubComments
          .filter((comment) => comment.issueNumber === issueNumber)
          .map((comment) => ({
            id: comment.id,
            body: comment.body,
            user: { login: "fixture" },
          })),
      );
    }
    const pullMatch = requestUrl.pathname.match(
      /^\/repos\/acme\/fixture\/pulls\/(\d+)$/,
    );
    if (pullMatch) {
      const pull = githubPulls.find(
        (entry) => entry.number === Number(pullMatch[1]),
      );
      if (!pull) return new Response("not found", { status: 404 });
      if (request.method === "PATCH") {
        const body = (await request.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        if (typeof body.title === "string") pull.title = body.title;
        if (typeof body.body === "string") pull.body = body.body;
      }
      return Response.json(pull);
    }
    if (
      request.method === "POST" &&
      requestUrl.pathname === "/repos/acme/fixture/pulls"
    ) {
      const body = (await request.json().catch(() => ({}))) as Record<
        string,
        unknown
      >;
      const number = githubNumbers.nextPull++;
      const pull = {
        number,
        title: String(body.title ?? ""),
        body: String(body.body ?? ""),
        draft: body.draft === true,
        state: "open",
        html_url: `https://github.example/acme/fixture/pull/${number}`,
        head: { ref: String(body.head ?? "") },
        base: { ref: String(body.base ?? "") },
      };
      githubPulls.push(pull);
      return Response.json(pull, { status: 201 });
    }
    return new Response("not found", { status: 404 });
  },
});

export const githubBaseUrl = `http://127.0.0.1:${githubFixture.port}`;

export const env = {
  ...process.env,
  PORT: String(pilotPort),
  FACTORY_LOCK_PORT: String(pilotLockPort),
  FACTORY_RUNNER_ID: "fixture",
  FACTORY_RUNNER_PROFILE: "pilot-local",
  // Other work on this machine must not decide which Run is admitted.
  FACTORY_RUNNER_MARGINS: JSON.stringify({ maxLoadPerCpu: 1000 }),
  // Scripted Runners send one heartbeat and claim a few calls later, so this
  // leaves room for a busy machine. Scenarios about staleness wait for it.
  FACTORY_HEARTBEAT_TTL_MS: "4000",
  FACTORY_DEPENDENCY_PROBE_INTERVAL_MS: "600000",
  FACTORY_DATABASE_URL: `postgres:///${db}?${new URLSearchParams({
    host: pilotPgHost,
    port: pilotPgPort,
  })}`,
  FACTORY_ORCHESTRATOR_URL: url,
  FACTORY_GITHUB_API_URL: githubBaseUrl,
  FACTORY_GITHUB_TOKEN: "pilot-github-token",
  FACTORY_WORKSPACE_ROOT: join(root, "runtime"),
  FACTORY_POLL_MS: "150",
  FACTORY_RECONCILE_MS: "600000",
  FACTORY_RATCHET_TICK_MS: "250",
  FACTORY_OFFER_TTL_MS: "8000",
  FACTORY_PROGRESS_INTERVAL_MS: "100",
  FACTORY_OPENCODE_TIMEOUT_MS: "1500",
  FACTORY_TTL_WORKTREE_SECONDS: "60",
  FACTORY_TTL_TEMP_DIR_SECONDS: "60",
  FACTORY_TTL_CACHE_SECONDS: "3600",
  FACTORY_TTL_DATABASE_SECONDS: "60",
  FACTORY_TTL_PROCESS_SECONDS: "60",
  FACTORY_TTL_BROWSER_SECONDS: "60",
  FACTORY_TTL_LOCAL_SERVICE_SECONDS: "60",
  FACTORY_CACHE_BUDGET_MB: "1",
  FACTORY_CLEANUP_INTERVAL_MS: "150",
  FACTORY_RETENTION_INTERVAL_MS: "600000",
  FACTORY_CLEANUP_DISK_PRESSURE_MB: "1",
  FACTORY_PROVISION_RUN_DATABASE: "1",
  FACTORY_DECISION_MODEL_PROVIDER: "fixture",
  FACTORY_DECISION_MODEL_ID: "fixture-decision-model",
  FACTORY_DECISION_MODEL_VERSION: "1.0.0",
  FACTORY_DECISION_MODEL_FIXTURE_ALTERNATIVE: "high",
  FACTORY_DECISION_MODEL_FIXTURE_CONFIDENCE: "0.9",
  FACTORY_DECISION_MODEL_FIXTURE_COST_AMOUNT: "0.002",
  FACTORY_DECISION_MODEL_FIXTURE_COST_CURRENCY: "USD",
  FACTORY_DECISION_MODEL_COST_PER_CALL_USD: "0.0025",
  PATH: root + ":" + process.env.PATH,
};

export const createdDatabases = [db, legacyDb];

export const databaseAdapter = createLocalPostgresAdapter({
  connectionString: env.FACTORY_DATABASE_URL,
});

export const databaseExists = (name: string): boolean => {
  const inspection = databaseAdapter.inspect(name);
  if (!inspection.ok)
    throw new Error(`database inspection failed: ${inspection.reason}`);
  return inspection.exists;
};

/** The processes scenarios replace while the pilot runs. */
export const processes: {
  api: ReturnType<typeof start>;
  runner: ReturnType<typeof start>;
  mcp: PilotMcpClient | undefined;
  blockerPid: number | null;
  blockerProcess: ReturnType<typeof spawn> | undefined;
} = {
  // Both are started before the first scenario that uses them.
  api: undefined!,
  runner: undefined!,
  mcp: undefined,
  blockerPid: null,
  blockerProcess: undefined,
};

export const client = createClient(
  createAccessClient({ baseUrl: url, env: {} }),
);

/** Runners see an idle host; see pilot-idle-host.ts. */
const entryPoint = (name: string) => [
  ...(name === "runner"
    ? ["--preload", "./apps/runner/src/pilot-idle-host.ts"]
    : []),
  `apps/${name}/src/index.ts`,
];

export const start = (
  name: string,
  overrides: Record<string, string> = {},
  options: { stdio?: "inherit" | "ignore" } = {},
) =>
  spawn(process.execPath, entryPoint(name), {
    env: { ...env, ...overrides },
    stdio: options.stdio ?? "inherit",
  });

export const startWith = (name: string, overrides: Record<string, string>) =>
  spawn(process.execPath, entryPoint(name), {
    env: { ...env, ...overrides },
    stdio: "inherit",
  });

/** What the persistent authority recorded last, for a failure without a cause. */
export function reportRecentRuns(): void {
  try {
    console.error(
      psqlValue(
        `SELECT string_agg(line, E'\\n') FROM (
           SELECT concat_ws(' ', id, ticket_ref, task, status, assigned_runner, left(error, 200),
             (SELECT string_agg(type || '@' || round(extract(epoch FROM created_at - runs.created_at)::numeric, 1), ',' ORDER BY id) FROM (
                SELECT id, type, created_at FROM events WHERE run_id = runs.id ORDER BY id DESC LIMIT 12) recent)) AS line
           FROM runs ORDER BY greatest(created_at, started_at, finished_at) DESC LIMIT 6) latest`,
      ),
    );
  } catch {
    // The pilot stopped before its schema existed.
  }
}

export async function wait(check: () => Promise<boolean>) {
  const callsite = new Error().stack;
  for (let i = 0; i < 300; i++) {
    if (await check()) return;
    await Bun.sleep(100);
  }
  throw Error(`integration timeout at ${callsite}`);
}

/** Lets a scenario drive claims over HTTP without the real Runner competing. */
export async function stopFixtureRunner(): Promise<void> {
  processes.runner?.kill();
  await wait(
    async () =>
      !processes.runner ||
      processes.runner.exitCode !== null ||
      processes.runner.signalCode !== null,
  );
}

export async function waitUntil(
  check: () => Promise<boolean>,
  label: string,
  timeoutMs = 60000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await Bun.sleep(100);
  }
  throw Error(`integration timeout waiting for ${label}`);
}

export type RunnerRow = {
  id: string;
  name: string;
  kind: string;
  profile: string;
  host: string;
  workspaceRoot: string;
  capabilities: { tasks: string[] };
  measurementLimits: string[];
  margins: Record<string, number>;
  lastSeen: string | null;
  reconciliationRequired?: boolean;
  reconciledAt?: string | null;
  stage?: string;
  stageUpdatedAt?: string | null;
  stageReasons?: string[];
  stageValues?: Record<string, unknown>;
  recoveryVerifiedAt?: string | null;
  effectiveMaxConcurrentRuns?: number;
  effectiveMargins?: Record<string, number>;
  capacityReservations?: Array<{
    id: string;
    runId: string;
    runnerId: string;
    projectId: string;
    task: string;
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    state: string;
    acquiredAt: string;
    releasedAt: string | null;
  }>;
  pendingCapacityReservations?: number;
  manifestReports?: RunnerManifestReport[];
  manifestReportedAt?: string | null;
  health?: { status: string; ageMs: number | null; ttlMs: number };
  metrics: {
    stage?: string;
    measuredAt?: string;
    activeRuns?: number;
    availableMemoryMb?: number;
    activeProcesses?: number;
    dependencies?: Array<{ name: string; status: string }>;
    unmeasuredSignals?: string[];
    pendingResources?: PendingResourceSummary;
  };
};

export function eventCountFor(runId: string, type: string): number {
  const output = execFileSync(
    "psql",
    [
      ...pilotPgArgs,
      "-d",
      db,
      "-X",
      "-q",
      "-At",
      "-c",
      `SELECT count(*) FROM events WHERE run_id = '${runId}' AND type = '${type}'`,
    ],
    { encoding: "utf8" },
  ).trim();
  return Number(output);
}

export function globalEventCount(type: string): number {
  const output = execFileSync(
    "psql",
    [
      ...pilotPgArgs,
      "-d",
      db,
      "-X",
      "-q",
      "-At",
      "-c",
      `SELECT count(*) FROM events WHERE run_id IS NULL AND type = '${type}'`,
    ],
    { encoding: "utf8" },
  ).trim();
  return Number(output);
}

export const models = [
  "opencode-go/deepseek-v4.1-flash-fast",
  "opencode-go/deepseek-v4.1-flash",
];

interface RunSelectionView {
  selectedRunnerId: string | null;
  selectedRunnerName?: string | null;
  selectedProfile?: string | null;
  selectedFitRank?: number | null;
  selectedHeadroom?: number | null;
  evaluations?: Array<{
    runnerId: string;
    profile: string;
    eligible: boolean;
    selected: boolean;
    reasons: string[];
  }>;
  reasons?: string[];
  estimate?: {
    requested: { diskMb: number; memoryMb: number; cpuCores: number };
    estimated: { diskMb: number; memoryMb: number; cpuCores: number };
    factors: { diskMb: number; memoryMb: number; cpuCores: number };
    sampleCount: number;
    source: "request" | "history";
    history: Array<{
      runId: string;
      projectId: string;
      task: string;
      observed: { diskMb: number; memoryMb: number; cpuCores: number };
      observedAt: string;
    }>;
  } | null;
  capacityRejected?: boolean;
  evaluatedAt?: string;
}

export interface RunHolderView {
  runId: string;
  runnerId: string | null;
  fencingToken: number;
  active: boolean;
  offerId: string | null;
  offerState: string | null;
  leaseExpiresAt: string | null;
  capacityReservationId: string | null;
  capacityReservationState: string | null;
  expiresAt: string | null;
}

export interface MissionView {
  id: string;
  projectId: string;
  name: string;
  scope: Record<string, unknown>;
  createdAt: string;
}

export interface RunView {
  id: string;
  projectId?: string;
  task?: string;
  ticketRef?: string;
  status: string;
  assignedRunner: string | null;
  error: string | null;
  result: Record<string, unknown> | null;
  requirements: RunRequirements;
  prompt: string;
  modelTier?: string;
  classification?: Record<string, any> | null;
  previousRunId: string | null;
  lineageKind: "retry" | "human-response" | null;
  missionId?: string | null;
  mission?: MissionView | null;
  reassignments?: RunReassignment[];
  createdAt: string;
  priority?: number;
  selection?: RunSelectionView | null;
  progressSeq?: number;
  fencingToken?: number;
  holder?: RunHolderView;
  startedAt?: string | null;
  finishedAt?: string | null;
  failure?: Record<string, any> | null;
}

export interface CapacityRow {
  id: string;
  runId: string;
  runnerId: string;
  projectId: string;
  task: string;
  diskMb: number;
  memoryMb: number;
  cpuCores: number;
  state: string;
  acquiredAt: string;
  expiresAt: string;
  version: number;
  ttlMs: number;
  expiredAt: string | null;
  releasedAt: string | null;
  fencingToken: number;
}

export interface PilotProofView {
  id: string;
  runId: string;
  projectId: string;
  kind: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity: string;
  staleReason: string | null;
  staleDetails?: Record<string, unknown>;
  evidence?: Array<{ kind: string; checksum: string }>;
  invalidatedAt?: string | null;
  invalidatedByCommit?: string | null;
}

interface PilotProofReadinessView {
  allowed: boolean;
  mode: string;
  reasons: string[];
  requiredKinds?: string[];
  missingKinds?: string[];
  staleProofs?: Array<{
    kind: string;
    reasons: string[];
    baseCommit?: string;
    evaluatedCommit?: string;
  }>;
  requiredAction: string | null;
  error?: string | null;
  state?: string | null;
  stateLabel?: string | null;
  states?: Array<{
    state: string;
    label: string;
    achieved: boolean;
    implemented: boolean;
    reason: string | null;
  }>;
  audit?: Record<string, any>;
}

export interface PilotProofEnvelope {
  runId: string;
  projectId: string;
  base: { ref: string; commit: string; observedAt?: string } | null;
  proofs: PilotProofView[];
  acceptance: PilotProofReadinessView;
  integration: PilotProofReadinessView;
}

export interface RunDetail {
  run: RunView;
  classification?: Record<string, any> | null;
  events: Array<{ type: string; data: Record<string, unknown> }>;
  artifacts: Array<Record<string, unknown>>;
  visualEvidence?: Array<Record<string, any>>;
  context: ContextEnvelope;
  mission?: MissionView | null;
  capacityReservations?: CapacityRow[];
  offers?: RunnerOffer[];
  holder?: RunHolderView;
  proofs?: PilotProofView[];
  acceptance?: PilotProofReadinessView;
  integration?: PilotProofReadinessView;
  reassignments?: RunReassignment[];
  consumption?: {
    runId: string;
    projectId: string;
    task: string;
    runnerId: string;
    diskMb: number;
    memoryMb: number;
    cpuCores: number;
    observedAt: string;
    measuredAt: string | null;
  } | null;
  reconciliation?: {
    runId: string;
    status: string;
    runnerId: string | null;
    fencingToken: number;
    runnerPresent: boolean;
    holder: RunHolderView;
    state: string;
    reasons: string[];
    manifestReports: Array<RunnerManifestReport & { runnerId: string }>;
    lastReport: (RunnerManifestReport & { runnerId: string }) | null;
  } | null;
  failure?: Record<string, any> | null;
  decisionObservation?: Record<string, any> | null;
}

export interface ClaimOfferView {
  run: RunView;
  offer: RunnerOffer;
}

interface ConfirmOfferView {
  run: RunView;
  offer: RunnerOffer;
  capacityReservation?: {
    id: string;
    state: string;
    [key: string]: unknown;
  } | null;
}

export type ReservationView = SharedResourceReservation;

export const heartbeatSnapshot = (id: string, host = "fixture-host") => ({
  id,
  name: id,
  kind: "personal",
  host,
  workspaceRoot: join(root, "runtime"),
  totalDiskMb: 100000,
  freeDiskMb: 50000,
  totalMemoryMb: 8192,
  availableMemoryMb: 4096,
  swapUsedMb: 0,
  cpuCount: 4,
  load1: 0,
  load5: 0,
  load15: 0,
  activeRuns: 0,
  measuredAt: new Date().toISOString(),
});

export const registerRunner = (id: string, host = "fixture-host") =>
  client.post("/api/runners/heartbeat", heartbeatSnapshot(id, host));

export const markerInvocations = () =>
  existsSync(markerLog)
    ? readFileSync(markerLog, "utf8").split("\n").filter(Boolean).length
    : 0;

export const create = async (
  ticketRef: string,
  task = "explore",
  diskMb = 1,
  extra: {
    sharedResources?: string[];
    prompt?: string;
    projectId?: string;
    priority?: number;
    missionId?: string;
  } = {},
) => {
  const created = await client.post<RunView>("/api/runs", {
    projectId: extra.projectId ?? "fixture",
    ticketRef,
    task,
    modelTier: "economy",
    prompt: extra.prompt ?? "read",
    ...(extra.priority !== undefined ? { priority: extra.priority } : {}),
    ...(extra.missionId !== undefined ? { missionId: extra.missionId } : {}),
    requirements: {
      diskMb,
      memoryMb: 1,
      cpuCores: 0.1,
      ...(extra.sharedResources !== undefined
        ? { sharedResources: extra.sharedResources }
        : {}),
    },
  });
  createdDatabases.push(defaultRunDatabaseName(created.id));
  return created;
};

export const detail = (id: string) => client.get<RunDetail>(`/api/runs/${id}`);

export const reservations = (query = "state=active") =>
  client.get<ReservationView[]>(`/api/reservations?${query}`);

export const ensureHealthyRunner = async (
  runnerId: string,
  options: {
    profile?: string;
    tasks?: string[];
    host?: string;
    reconciled?: boolean;
  } = {},
) => {
  const now = new Date().toISOString();
  const name = `claim-${runnerId}`;
  const workspaceRoot = `/tmp/claim-${runnerId}`;
  const profile = options.profile ?? "claim-fixture";
  const host = options.host ?? "claim-host";
  await client.post("/api/runners", {
    id: runnerId,
    name,
    kind: "temporary",
    profile,
    host,
    workspaceRoot,
    capabilities: { tasks: options.tasks ?? ["explore"] },
    measurementLimits: [],
    margins: {},
  });
  await client.post("/api/runners/heartbeat", {
    id: runnerId,
    name,
    kind: "temporary",
    host,
    workspaceRoot,
    totalDiskMb: 200000,
    freeDiskMb: 150000,
    totalMemoryMb: 32768,
    availableMemoryMb: 16384,
    cpuCount: 8,
    load1: 0,
    load5: 0,
    load15: 0,
    activeRuns: 0,
    measuredAt: now,
    ...(options.reconciled ? { reconciled: true } : {}),
  });
};

export const refreshRunner = async (runnerId: string) => {
  const existing = (
    await client.get<
      Array<{
        id: string;
        name: string;
        kind: string;
        host: string;
        workspaceRoot: string;
      }>
    >("/api/runners")
  ).find((runner) => runner.id === runnerId);
  if (existing) {
    await client.post("/api/runners/heartbeat", {
      ...heartbeatSnapshot(runnerId, existing.host),
      name: existing.name,
      kind: existing.kind,
      workspaceRoot: existing.workspaceRoot,
      reconciled: true,
    });
  } else {
    await ensureHealthyRunner(runnerId, { reconciled: true });
  }
};

export const claimOffer = async (runnerId: string) => {
  await refreshRunner(runnerId);
  return client.post<ClaimOfferView | null>("/api/runs/claim", { runnerId });
};

export const confirmOffer = (runnerId: string, offerId: string) =>
  client.post<ConfirmOfferView>(`/api/offers/${offerId}/confirm`, {
    runnerId,
  });

export const claim = async (runnerId: string) => {
  const claimed = await claimOffer(runnerId);
  if (!claimed) return null;
  const confirmed = await confirmOffer(runnerId, claimed.offer.id);
  return confirmed.run;
};

export const context = (id: string) =>
  client.get<ContextEnvelope>(`/api/runs/${id}/context`);

const TERMINAL_CONTEXT_EVENTS = new Set([
  "context.packaged",
  "context.finalized",
  "context.packaging_failed",
]);

export const status = (id: string, value: string) =>
  wait(async () => {
    const current = await detail(id);
    if (current.run.status !== value) return false;
    if (
      !["failed", "blocked", "cancelled", "expired", "succeeded"].includes(
        value,
      )
    )
      return true;
    // Terminal transitions that commit the status transaction before packaging
    // the context (e.g. claim/conflict blocks) are only fully observable after
    // the context lifecycle event is recorded.
    return current.events.some((event) =>
      TERMINAL_CONTEXT_EVENTS.has(event.type),
    );
  });

export const runtime = (id: string) => join(root, "runtime", "runs", id);

export const runtimeIn = (rootPath: string, id: string) =>
  join(rootPath, "runs", id);

const unknownId = crypto.randomUUID();

export const unknownDir = join(root, "runtime", "runs", unknownId);

export const unknownMarker = join(unknownDir, "exemplo_test_legacy.txt");

export const unknownContent = "unknown resource must stay intact";

const runFencingToken = async (runId: string): Promise<number | undefined> => {
  const response = await fetch(`${url}/api/runs/${runId}`);
  if (!response.ok) return undefined;
  const body = (await response.json()) as RunDetail;
  return body.run.fencingToken;
};

export const setStatus = async (
  runId: string,
  runnerId: string,
  value: string,
) => {
  const fencingToken = await runFencingToken(runId);
  return client.post<RunView>(`/api/runs/${runId}/status`, {
    runnerId,
    status: value,
    ...(fencingToken !== undefined ? { fencingToken } : {}),
  });
};

export const rawStatus = async (
  runId: string,
  runnerId: string,
  value: string,
  fencingToken?: number | null,
) => {
  const token =
    fencingToken === undefined ? await runFencingToken(runId) : fencingToken;
  return fetch(`${url}/api/runs/${runId}/status`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId,
      status: value,
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
    }),
  });
};

export const rawArtifact = async (
  runId: string,
  runnerId: string,
  kind: string,
  fencingToken?: number | null,
) => {
  const content = `${kind}-payload-${runId}`;
  const token =
    fencingToken === undefined ? await runFencingToken(runId) : fencingToken;
  return fetch(`${url}/api/runs/${runId}/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId,
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
      kind,
      path: `/tmp/${kind}.txt`,
      content,
      checksum: createHash("sha256").update(content).digest("hex"),
    }),
  });
};

export const rawProgress = async (
  runId: string,
  runnerId: string,
  progress: { kind: string; seq: number; phase?: string },
  fencingToken?: number | null,
) => {
  const token =
    fencingToken === undefined ? await runFencingToken(runId) : fencingToken;
  return fetch(`${url}/api/runs/${runId}/progress`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId,
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
      progress,
    }),
  });
};

export const rawEvent = async (
  runId: string,
  runnerId: string | null,
  fencingToken: number | null | undefined,
  type: string,
  data: Record<string, unknown> = {},
) => {
  const token =
    fencingToken === undefined ? await runFencingToken(runId) : fencingToken;
  return fetch(`${url}/api/runs/${runId}/events`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      ...(runnerId !== null ? { runnerId } : {}),
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
      type,
      data,
    }),
  });
};

export const rawPermit = async (
  runId: string,
  runnerId: string,
  fencingToken: number | null | undefined,
  extra: Record<string, unknown> = {},
) => {
  const token =
    fencingToken === undefined ? await runFencingToken(runId) : fencingToken;
  return fetch(`${url}/api/runs/${runId}/permit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId,
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
      ...extra,
    }),
  });
};

export const rawArtifactWithContent = async (input: {
  runId: string;
  runnerId: string;
  fencingToken: number | null | undefined;
  kind: string;
  content: string;
}) => {
  const token =
    input.fencingToken === undefined
      ? await runFencingToken(input.runId)
      : input.fencingToken;
  return fetch(`${url}/api/runs/${input.runId}/artifacts`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      runnerId: input.runnerId,
      ...(token !== null && token !== undefined ? { fencingToken: token } : {}),
      kind: input.kind,
      path: `/tmp/${input.kind}.txt`,
      content: input.content,
      checksum: createHash("sha256").update(input.content).digest("hex"),
    }),
  });
};

export const contextFile = (id: string) => contextPathFor(runtime(id));

export const sha256 = (content: string) =>
  createHash("sha256").update(content, "utf8").digest("hex");

export const sqlLiteral = (value: string) => `'${value.replaceAll("'", "''")}'`;

export const psql = (statement: string) =>
  execFileSync(
    "psql",
    [...pilotPgArgs, "-d", db, "-v", "ON_ERROR_STOP=1", "-c", statement],
    { stdio: "pipe" },
  );

// A restoration proof describes the complete Git tree and can exceed the
// operating system's argument limit. Feed these single statements on stdin.
export const psqlRestorationStatement = (statement: string) =>
  execFileSync(
    "psql",
    [...pilotPgArgs, "-d", db, "-v", "ON_ERROR_STOP=1", "-f", "-"],
    { input: statement, stdio: "pipe" },
  );

export const psqlValue = (statement: string) =>
  execFileSync(
    "psql",
    [...pilotPgArgs, "-d", db, "-X", "-q", "-At", "-c", statement],
    { encoding: "utf8" },
  ).trim();

export function cli(args: string[]): {
  status: number | null;
  stdout: string;
  stderr: string;
};

export function cli(...args: string[]): string;

export function cli(...input: Array<string | string[]>): any {
  const args = Array.isArray(input[0]) ? input[0] : (input as string[]);
  if (Array.isArray(input[0])) {
    const result = spawnSync(
      process.execPath,
      ["apps/cli/src/index.ts", ...args],
      { env, encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    );
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
    };
  }
  return execFileSync(process.execPath, ["apps/cli/src/index.ts", ...args], {
    env,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
}

export const postStatus = async (pathname: string, body: unknown) => {
  const response = await fetch(`${url}${pathname}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: await response.json() };
};

export interface ContextEnvelope {
  runId: string;
  available: boolean;
  version?: number;
  checksum?: string;
  content?: string;
  finalized?: boolean;
  executionChecksum?: string;
  context?: {
    version: number;
    kind?: string;
    run: {
      id: string;
      prompt: string;
      task?: string;
      ticketRef?: string;
    };
    project?: { id: string; name: string; baseBranch: string };
    base?: { ref: string | null; commit: string | null };
    attempts?: Array<{
      attempt: number;
      model: string;
      effort: string | null;
      outcome: "failed" | "succeeded" | "selected" | null;
      fallbackReason: string | null;
    }>;
    artifacts?: Array<{ kind: string; path: string; checksum: string }>;
    delivery?: {
      state: string;
      proof: {
        artifactPersisted: boolean;
        changesPresent: boolean;
        commitPersisted: boolean;
        bundlePersisted: boolean;
      } | null;
      requiredArtifacts: string[];
    };
    cleanup?: {
      state: string;
      worktreeRemoved: boolean | null;
      reasons: string[];
    };
    recovery?: {
      references: Array<{
        kind: string;
        artifactKind: string | null;
        checksum: string | null;
        path: string | null;
      }>;
    };
    previousRun: {
      runId: string;
      lineageKind: string;
      contextVersion: number | null;
      contextChecksum: string | null;
      status?: string;
      baseCommit?: string | null;
      deliveryState?: string;
      cleanupState?: string;
      artifactChecksums?: Array<{ kind: string; checksum: string }>;
    } | null;
  };
  reason?: string;
}

export const extraRunners: Array<ReturnType<typeof start>> = [];
