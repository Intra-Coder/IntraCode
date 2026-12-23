import { describe, expect, test } from "bun:test";
import {
  buildRunContext,
  runContextChecksum,
  serializeRunContext,
  type RunContextInput,
  type RunRequirements,
} from "@software-factory/core";
import {
  StoreError,
  type FactoryStore,
  type MissionRecord,
  type ProjectRecord,
  type RunContextArtifactRecord,
  type RunContextLifecycle,
  type RunRecord,
} from "@software-factory/store";
import { createOrchestratorFetch } from "./server";

const now = "2026-12-18T15:00:00.000Z";

function makeProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: "fixture",
    name: "Fixture",
    repoPath: "/repo",
    gitRemote: "local",
    baseBranch: "dev",
    policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
    github: {},
    createdAt: now,
    ...overrides,
  };
}

function makeRun(overrides: Partial<RunRecord> = {}): RunRecord {
  return {
    id: "11111111-1111-4111-8111-111111111111",
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-76",
    prompt: "read",
    status: "queued",
    priority: 50,
    requirements: {
      diskMb: 1,
      memoryMb: 1,
      cpuCores: 0.1,
    } satisfies RunRequirements,
    modelTier: "economy",
    assignedRunner: null,
    result: null,
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    missionId: null,
    progressSeq: 0,
    fencingToken: 0,
    createdAt: now,
    startedAt: null,
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
    ...overrides,
  };
}

class MissionStore {
  projects = new Map<string, ProjectRecord>();
  missions = new Map<string, MissionRecord>();
  runs = new Map<string, RunRecord>();
  artifacts = new Map<string, RunContextArtifactRecord>();
  events: Array<{
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    createdAt: string;
  }> = [];
  createRunInputs: Array<Record<string, unknown>> = [];
  requeueInputs: Array<Record<string, unknown>> = [];
  private facts = new Map<string, RunContextInput>();
  private sequence = 0;

  seedProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
    const project = makeProject(overrides);
    this.projects.set(project.id, project);
    return project;
  }

  seedMission(overrides: Partial<MissionRecord> = {}): MissionRecord {
    const mission: MissionRecord = {
      id: "mission-alpha",
      projectId: "fixture",
      name: "Mission Alpha",
      scope: { ticketRef: "TICKET-76" },
      createdAt: now,
      ...overrides,
    };
    this.missions.set(mission.id, mission);
    return mission;
  }

  seedRun(overrides: Partial<RunRecord> = {}): RunRecord {
    const run = makeRun(overrides);
    this.runs.set(run.id, run);
    return run;
  }

  seedRunWithContext(run: RunRecord): void {
    const facts: RunContextInput = {
      run: {
        id: run.id,
        task: run.task,
        ticketRef: run.ticketRef,
        prompt: run.prompt,
        createdAt: run.createdAt,
      },
      project: {
        id: run.projectId,
        name: "Fixture",
        baseBranch: "dev",
        policy: {
          autonomy: 0,
          allowedModels: ["provider/model#low"],
          maxAttempts: 2,
        },
      },
      base: { ref: "refs/remotes/origin/dev", commit: null },
      requirements: {
        diskMb: run.requirements.diskMb,
        memoryMb: run.requirements.memoryMb,
        cpuCores: run.requirements.cpuCores,
        sharedResources: run.requirements.sharedResources ?? [],
      },
      attempts: [],
      artifacts: [],
      delivery: { state: "pending", proof: null },
      cleanup: { state: "pending", worktreeRemoved: null },
      previousRun: null,
    };
    const context = buildRunContext(facts);
    const content = serializeRunContext(context);
    const checksum = runContextChecksum(content);
    this.facts.set(run.id, facts);
    this.artifacts.set(run.id, {
      id: crypto.randomUUID(),
      runId: run.id,
      kind: "run-context",
      path: "run-context.json",
      checksum,
      metadata: { version: context.version, checksum },
      createdAt: now,
      content,
    });
    this.events.push({
      runId: run.id,
      type: "context.packaged",
      data: { checksum },
      createdAt: now,
    });
  }

  async reconcile() {
    return { changed: false };
  }

  async getProject(id: string): Promise<ProjectRecord | null> {
    return this.projects.get(id) ? structuredClone(this.projects.get(id)!) : null;
  }

  async listProjects(): Promise<ProjectRecord[]> {
    return [...this.projects.values()].map((project) => structuredClone(project));
  }

  async getMission(id: string): Promise<MissionRecord | null> {
    const mission = this.missions.get(id);
    return mission ? structuredClone(mission) : null;
  }

  async listMissions(
    options: { projectId?: string } = {},
  ): Promise<MissionRecord[]> {
    return [...this.missions.values()]
      .filter(
        (mission) =>
          !options.projectId || mission.projectId === options.projectId,
      )
      .map((mission) => structuredClone(mission));
  }

  async createMission(input: {
    id: string;
    projectId: string;
    name: string;
    scope?: Record<string, unknown>;
  }): Promise<MissionRecord> {
    if (this.missions.has(input.id))
      throw new StoreError("mission-exists", "mission already exists");
    if (!this.projects.has(input.projectId))
      throw new StoreError("project-not-found", "project not found");
    const mission: MissionRecord = {
      id: input.id,
      projectId: input.projectId,
      name: input.name,
      scope: input.scope ?? {},
      createdAt: now,
    };
    this.missions.set(mission.id, mission);
    this.events.push({
      runId: null,
      type: "mission.created",
      data: {
        missionId: mission.id,
        projectId: mission.projectId,
        name: mission.name,
        scopeKeys: Object.keys(mission.scope).sort(),
      },
      createdAt: now,
    });
    return structuredClone(mission);
  }

  async getRun(id: string): Promise<RunRecord | null> {
    const run = this.runs.get(id);
    return run ? structuredClone(run) : null;
  }

  async listRuns(
    options: number | { limit?: number; missionId?: string } = {},
  ): Promise<RunRecord[]> {
    const limit = typeof options === "number" ? options : (options.limit ?? 50);
    const missionId =
      typeof options === "number" ? undefined : options.missionId;
    return [...this.runs.values()]
      .filter((run) => !missionId || run.missionId === missionId)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      .slice(0, limit)
      .map((run) => structuredClone(run));
  }

  async createRun(input: {
    projectId: string;
    task: RunRecord["task"];
    ticketRef: string;
    prompt: string;
    priority?: number;
    requirements: RunRequirements;
    modelTier?: RunRecord["modelTier"];
    sliceId?: string | null;
    missionId?: string | null;
  }): Promise<RunRecord> {
    this.createRunInputs.push(structuredClone(input));
    if (!this.projects.has(input.projectId))
      throw new StoreError("project-not-found", "project not found");
    if (input.missionId) {
      const mission = this.missions.get(input.missionId);
      if (!mission)
        throw new StoreError("mission-not-found", "mission not found");
      if (mission.projectId !== input.projectId)
        throw new StoreError(
          "mission-project-mismatch",
          "mission belongs to another project",
        );
    }
    const run = makeRun({
      id: crypto.randomUUID(),
      projectId: input.projectId,
      task: input.task,
      ticketRef: input.ticketRef,
      prompt: input.prompt,
      priority: input.priority ?? 50,
      requirements: input.requirements,
      modelTier: input.modelTier ?? "standard",
      sliceId: input.sliceId ?? null,
      missionId: input.missionId ?? null,
      createdAt: new Date(
        Date.parse(now) + ++this.sequence * 1000,
      ).toISOString(),
    });
    this.runs.set(run.id, run);
    await this.addEvent(run.id, "run.created", {
      task: run.task,
      ticketRef: run.ticketRef,
      requirements: run.requirements,
      modelTier: run.modelTier,
      sliceId: run.sliceId,
      ...(run.missionId ? { missionId: run.missionId } : {}),
    });
    if (run.missionId) {
      await this.addEvent(run.id, "run.mission-linked", {
        runId: run.id,
        projectId: run.projectId,
        missionId: run.missionId,
        source: "create",
      });
    }
    return structuredClone(run);
  }

  async requeueBlockedRun(
    runId: string,
    options: {
      kind?: "retry" | "human-response";
      response?: string;
      missionId?: string | null;
    } = {},
  ): Promise<RunRecord | null> {
    this.requeueInputs.push({ runId, options: structuredClone(options) });
    const parent = this.runs.get(runId);
    if (!parent || parent.status !== "blocked") return null;
    const kind = options.kind === "human-response" ? "human-response" : "retry";
    const missionId =
      options.missionId === undefined ? parent.missionId : options.missionId;
    if (missionId) {
      const mission = this.missions.get(missionId);
      if (!mission)
        throw new StoreError("mission-not-found", "mission not found");
      if (mission.projectId !== parent.projectId)
        throw new StoreError(
          "mission-project-mismatch",
          "mission belongs to another project",
        );
    }
    const existing = [...this.runs.values()].find(
      (run) => run.previousRunId === runId && run.lineageKind === kind,
    );
    if (existing) return structuredClone(existing);
    const retry = makeRun({
      ...parent,
      id: crypto.randomUUID(),
      status: "queued",
      assignedRunner: null,
      result: null,
      error: null,
      missionId: missionId ?? null,
      createdAt: new Date(Date.parse(now) + (++this.sequence + 1000) * 1000).toISOString(),
      startedAt: null,
      finishedAt: null,
      previousRunId: runId,
      lineageKind: kind,
    });
    this.runs.set(retry.id, retry);
    await this.addEvent(retry.id, kind === "retry" ? "run.retry" : "run.responded", {
      previousRunId: runId,
      kind,
      ...(missionId ? { missionId } : {}),
    });
    if (missionId) {
      await this.addEvent(retry.id, "run.mission-linked", {
        runId: retry.id,
        projectId: retry.projectId,
        missionId,
        source: kind,
        previousRunId: runId,
      });
    }
    return structuredClone(retry);
  }

  async addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    this.events.push({ runId, type, data: structuredClone(data), createdAt: now });
  }

  async listEvents(
    options: {
      runId?: string;
      types?: string[];
      type?: string;
      limit?: number;
    } = {},
  ) {
    return this.events
      .filter((event) => !options.runId || event.runId === options.runId)
      .filter(
        (event) =>
          (!options.types?.length && !options.type) ||
          (options.types?.includes(event.type) ?? false) ||
          event.type === options.type,
      )
      .slice(0, options.limit ?? 100)
      .map((event) => structuredClone(event));
  }

  async getEvents(runId: string) {
    return this.events
      .filter((event) => event.runId === runId)
      .reverse()
      .map((event) => structuredClone(event));
  }

  async listArtifacts() {
    return [];
  }

  async getRunContextArtifact(
    runId: string,
  ): Promise<RunContextArtifactRecord | null> {
    const artifact = this.artifacts.get(runId);
    return artifact ? structuredClone(artifact) : null;
  }

  async getRunContextLifecycle(runId: string): Promise<RunContextLifecycle> {
    let packagedChecksum: string | null = null;
    let finalizedChecksum: string | null = null;
    let previousChecksum: string | null = null;
    for (const event of this.events.filter((entry) => entry.runId === runId)) {
      if (
        event.type === "context.packaged" &&
        typeof event.data.checksum === "string"
      )
        packagedChecksum = event.data.checksum;
      if (
        event.type === "context.finalized" &&
        typeof event.data.checksum === "string"
      ) {
        finalizedChecksum = event.data.checksum;
        previousChecksum =
          typeof event.data.previousChecksum === "string"
            ? event.data.previousChecksum
            : null;
      }
    }
    return {
      packagedChecksum,
      finalizedChecksum,
      previousChecksum,
      finalized: finalizedChecksum !== null,
    };
  }

  async getRunContextFacts(runId: string): Promise<RunContextInput> {
    const facts = this.facts.get(runId);
    if (!facts) throw new StoreError("run-not-found", "run not found");
    return structuredClone(facts);
  }

  async getRunContextPackagingFacts(runId: string): Promise<RunContextInput> {
    return this.getRunContextFacts(runId);
  }

  async listCapacityReservations() {
    return [];
  }

  async listOffers() {
    return [];
  }

  async getConsumptionObservation() {
    return null;
  }

  async getRunReconciliation() {
    return null;
  }

  async listTriggers() {
    return [];
  }

  async listSlices() {
    return [];
  }

  async listProofs() {
    return [];
  }

  async listRunProofs() {
    return [];
  }
}

async function request(
  handler: (request: Request) => Promise<Response>,
  method: "GET" | "POST",
  pathname: string,
  body?: unknown,
): Promise<{ status: number; body: any }> {
  const response = await handler(
    new Request(`http://127.0.0.1:4310${pathname}`, {
      method,
      ...(body === undefined
        ? {}
        : {
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
    }),
  );
  return { status: response.status, body: await response.json() };
}

function fetchFor(store: MissionStore) {
  return createOrchestratorFetch(store as unknown as FactoryStore, {});
}

describe("mission API", () => {
  test("creates, lists and inspects a persisted mission with scope", async () => {
    const store = new MissionStore();
    store.seedProject();
    const fetch = fetchFor(store);

    const created = await request(fetch, "POST", "/api/missions", {
      id: "mission-alpha",
      projectId: "fixture",
      name: "Mission Alpha",
      scope: {
        ticketRef: "Intra-Coder/IntraCode#76",
        objective: "Group runs under common budget",
      },
    });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({
      id: "mission-alpha",
      projectId: "fixture",
      name: "Mission Alpha",
      scope: {
        ticketRef: "Intra-Coder/IntraCode#76",
        objective: "Group runs under common budget",
      },
    });
    expect(typeof created.body.createdAt).toBe("string");

    const listed = await request(fetch, "GET", "/api/missions");
    expect(listed.status).toBe(200);
    expect(listed.body).toEqual([created.body]);

    const filtered = await request(
      fetch,
      "GET",
      "/api/missions?projectId=other",
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body).toEqual([]);

    const run = store.seedRun({
      id: "22222222-2222-4222-8222-222222222222",
      missionId: "mission-alpha",
    });
    const detail = await request(
      fetch,
      "GET",
      "/api/missions/mission-alpha",
    );
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({
      id: "mission-alpha",
      projectId: "fixture",
      name: "Mission Alpha",
    });
    expect(detail.body.runs.map((entry: RunRecord) => entry.id)).toEqual([
      run.id,
    ]);

    const missing = await request(fetch, "GET", "/api/missions/unknown");
    expect(missing.status).toBe(404);

    const events = await request(
      fetch,
      "GET",
      "/api/events?type=mission.created",
    );
    expect(events.status).toBe(200);
    expect(events.body).toHaveLength(1);
    expect(events.body[0].data).toMatchObject({
      missionId: "mission-alpha",
      projectId: "fixture",
      name: "Mission Alpha",
      scopeKeys: ["objective", "ticketRef"],
    });
  });

  test("refuses invalid mission creation without echoing secrets", async () => {
    const store = new MissionStore();
    store.seedProject();
    store.seedMission();
    const fetch = fetchFor(store);

    for (const [body, expected] of [
      [{ projectId: "fixture" }, "name"],
      [{ projectId: "fixture", name: "Mission", scope: [] }, "scope"],
      [{ projectId: "missing", name: "Mission" }, "project not found"],
      [
        { id: "mission-alpha", projectId: "fixture", name: "Mission" },
        "mission already exists",
      ],
    ] as const) {
      const response = await request(fetch, "POST", "/api/missions", body);
      expect(response.status).toBe(
        expected === "mission already exists" ? 409 : 400,
      );
      expect(String(response.body.error)).toContain(expected);
    }
    expect(store.missions.size).toBe(1);

    const secret = "sk-1234567890abcdef1234567890abcdef";
    const secretResponse = await request(fetch, "POST", "/api/missions", {
      projectId: "fixture",
      name: "Mission",
      scope: { token: `Bearer ${secret}` },
    });
    expect(secretResponse.status).toBe(400);
    expect(String(secretResponse.body.error)).toContain("secrets");
    expect(JSON.stringify(secretResponse.body)).not.toContain(secret);
    expect(store.missions.size).toBe(1);

    const generated = await request(fetch, "POST", "/api/missions", {
      projectId: "fixture",
      name: "Generated Mission",
    });
    expect(generated.status).toBe(201);
    expect(typeof generated.body.id).toBe("string");
    expect(generated.body.id.length).toBeGreaterThan(0);
    expect(generated.body.scope).toEqual({});
  });

  test("links a Run to an existing mission on creation and refuses invalid links", async () => {
    const store = new MissionStore();
    store.seedProject();
    store.seedProject({ id: "other" });
    store.seedMission();
    const fetch = fetchFor(store);
    const requirements = { diskMb: 1, memoryMb: 1, cpuCores: 0.1 };

    const created = await request(fetch, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "TICKET-76",
      prompt: "mission secret prompt",
      requirements,
      missionId: "mission-alpha",
    });
    expect(created.status).toBe(201);
    expect(created.body.missionId).toBe("mission-alpha");
    expect(store.createRunInputs.at(-1)).toMatchObject({
      missionId: "mission-alpha",
    });
    const events = await request(
      fetch,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(events.status).toBe(200);
    expect(events.body.mission).toMatchObject({
      id: "mission-alpha",
      projectId: "fixture",
    });
    expect(
      events.body.events.filter(
        (event: { type: string }) => event.type === "run.mission-linked",
      ),
    ).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          missionId: "mission-alpha",
          source: "create",
        }),
      }),
    ]);
    expect(
      (await request(fetch, "GET", "/api/runs?missionId=mission-alpha")).body,
    ).toHaveLength(1);

    const before = store.createRunInputs.length;
    const missing = await request(fetch, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "TICKET-76",
      prompt: "read",
      requirements,
      missionId: "mission-missing",
    });
    expect(missing.status).toBe(400);
    expect(missing.body.error).toBe("mission not found");
    expect(store.createRunInputs).toHaveLength(before);

    const wrongProject = await request(fetch, "POST", "/api/runs", {
      projectId: "other",
      task: "explore",
      ticketRef: "TICKET-76",
      prompt: "read",
      requirements,
      missionId: "mission-alpha",
    });
    expect(wrongProject.status).toBe(400);
    expect(wrongProject.body.error).toBe(
      "mission belongs to another project",
    );
    expect(store.createRunInputs).toHaveLength(before);

    const invalidType = await request(fetch, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "TICKET-76",
      prompt: "read",
      requirements,
      missionId: 42,
    });
    expect(invalidType.status).toBe(400);
    expect(store.createRunInputs).toHaveLength(before);
  });

  test("mission detail route percent-decodes IDs containing colon", async () => {
    const store = new MissionStore();
    store.seedProject();
    store.seedMission({
      id: "exemplo:ticket-76",
      name: "Colon Mission",
    });
    store.seedRun({
      id: "colon-run",
      missionId: "exemplo:ticket-76",
    });
    const fetch = fetchFor(store);
    const detail = await request(
      fetch,
      "GET",
      `/api/missions/${encodeURIComponent("exemplo:ticket-76")}`,
    );
    expect(detail.status).toBe(200);
    expect(detail.body.id).toBe("exemplo:ticket-76");
    expect(detail.body.runs.map((run: RunRecord) => run.id)).toEqual([
      "colon-run",
    ]);
  });

  test("Runs without a mission keep the existing creation and listing behavior", async () => {
    const store = new MissionStore();
    store.seedProject();
    store.seedMission();
    store.seedRun({
      id: "linked-run",
      missionId: "mission-alpha",
    });
    store.seedRun({ id: "plain-run", missionId: null });
    const fetch = fetchFor(store);

    const created = await request(fetch, "POST", "/api/runs", {
      projectId: "fixture",
      task: "explore",
      ticketRef: "PLAIN",
      prompt: "read",
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    });
    expect(created.status).toBe(201);
    expect(created.body.missionId).toBeNull();
    expect(store.createRunInputs.at(-1)?.missionId).toBeUndefined();
    const createdDetail = await request(
      fetch,
      "GET",
      `/api/runs/${created.body.id}`,
    );
    expect(createdDetail.body.mission).toBeNull();
    expect(
      createdDetail.body.events.some(
        (event: { type: string }) => event.type === "run.mission-linked",
      ),
    ).toBe(false);

    const all = await request(fetch, "GET", "/api/runs");
    expect(all.status).toBe(200);
    expect(all.body.map((run: RunRecord) => run.id).sort()).toEqual(
      ["linked-run", "plain-run", created.body.id].sort(),
    );
    const filtered = await request(
      fetch,
      "GET",
      "/api/runs?missionId=mission-alpha",
    );
    expect(filtered.status).toBe(200);
    expect(filtered.body.map((run: RunRecord) => run.id)).toEqual([
      "linked-run",
    ]);
  });

  test("retry inherits, overrides or clears a mission and refuses nonexistent links", async () => {
    const store = new MissionStore();
    store.seedProject();
    store.seedProject({ id: "other" });
    store.seedMission();
    store.seedMission({ id: "mission-beta", name: "Mission Beta" });
    store.seedMission({
      id: "mission-other",
      projectId: "other",
      name: "Other Mission",
    });
    const fetch = fetchFor(store);
    const seedBlocked = (missionId: string | null) => {
      const parent = store.seedRun({
        id: crypto.randomUUID(),
        status: "blocked",
        missionId,
        finishedAt: now,
      });
      store.seedRunWithContext(parent);
      return parent;
    };

    const inheritedParent = seedBlocked("mission-alpha");
    const inherited = await request(
      fetch,
      "POST",
      `/api/runs/${inheritedParent.id}/requeue`,
      {},
    );
    expect(inherited.status).toBe(200);
    expect(inherited.body.missionId).toBe("mission-alpha");
    expect(store.requeueInputs.at(-1)).toMatchObject({
      runId: inheritedParent.id,
      options: {
        kind: "retry",
        id: expect.any(String),
        classification: expect.any(Object),
        modelTier: "economy",
      },
    });
    expect(store.requeueInputs.at(-1)?.options).not.toHaveProperty(
      "missionId",
    );
    const inheritedDetail = await request(
      fetch,
      "GET",
      `/api/runs/${inherited.body.id}`,
    );
    expect(
      inheritedDetail.body.events.find(
        (event: { type: string }) => event.type === "run.retry",
      )?.data,
    ).toMatchObject({
      previousRunId: inheritedParent.id,
      kind: "retry",
      missionId: "mission-alpha",
    });
    expect(
      inheritedDetail.body.events.filter(
        (event: { type: string }) => event.type === "run.mission-linked",
      ),
    ).toEqual([
      expect.objectContaining({
        data: expect.objectContaining({
          missionId: "mission-alpha",
          source: "retry",
          previousRunId: inheritedParent.id,
        }),
      }),
    ]);

    const overrideParent = seedBlocked("mission-alpha");
    const overridden = await request(
      fetch,
      "POST",
      `/api/runs/${overrideParent.id}/requeue`,
      { missionId: "mission-beta" },
    );
    expect(overridden.status).toBe(200);
    expect(overridden.body.missionId).toBe("mission-beta");
    expect(store.requeueInputs.at(-1)).toMatchObject({
      runId: overrideParent.id,
      options: {
        kind: "retry",
        missionId: "mission-beta",
        modelTier: "economy",
      },
    });

    const linkedParent = seedBlocked(null);
    const linked = await request(
      fetch,
      "POST",
      `/api/runs/${linkedParent.id}/requeue`,
      { missionId: "mission-alpha" },
    );
    expect(linked.status).toBe(200);
    expect(linked.body.missionId).toBe("mission-alpha");

    const unlinkedParent = seedBlocked("mission-alpha");
    const unlinked = await request(
      fetch,
      "POST",
      `/api/runs/${unlinkedParent.id}/requeue`,
      { missionId: null },
    );
    expect(unlinked.status).toBe(200);
    expect(unlinked.body.missionId).toBeNull();
    expect(store.requeueInputs.at(-1)).toMatchObject({
      runId: unlinkedParent.id,
      options: {
        kind: "retry",
        missionId: null,
        modelTier: "economy",
      },
    });
    const unlinkedDetail = await request(
      fetch,
      "GET",
      `/api/runs/${unlinked.body.id}`,
    );
    expect(
      unlinkedDetail.body.events.some(
        (event: { type: string }) => event.type === "run.mission-linked",
      ),
    ).toBe(false);
    expect(
      unlinkedDetail.body.events.find(
        (event: { type: string }) => event.type === "run.retry",
      )?.data,
    ).toEqual({ previousRunId: unlinkedParent.id, kind: "retry" });

    const invalidParent = seedBlocked("mission-alpha");
    const runsBeforeInvalid = store.runs.size;
    for (const [missionId, expected] of [
      ["mission-missing", "mission not found"],
      ["mission-other", "mission belongs to another project"],
      [42, "missionId must be a non-empty string"],
    ] as const) {
      const response = await request(
        fetch,
        "POST",
        `/api/runs/${invalidParent.id}/requeue`,
        { missionId },
      );
      expect(response.status).toBe(400);
      expect(String(response.body.error)).toContain(expected);
      expect(store.runs.size).toBe(runsBeforeInvalid);
      expect(
        store.requeueInputs.some(
          (entry) => entry.runId === invalidParent.id,
        ),
      ).toBe(false);
    }

    const plainParent = seedBlocked(null);
    const plain = await request(
      fetch,
      "POST",
      `/api/runs/${plainParent.id}/requeue`,
      {},
    );
    expect(plain.status).toBe(200);
    expect(plain.body.missionId).toBeNull();
    expect(store.requeueInputs.at(-1)).toMatchObject({
      runId: plainParent.id,
      options: {
        kind: "retry",
        id: expect.any(String),
        classification: expect.any(Object),
        modelTier: "economy",
      },
    });
    expect(store.requeueInputs.at(-1)?.options).not.toHaveProperty(
      "missionId",
    );
  });
});
