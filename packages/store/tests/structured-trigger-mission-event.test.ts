import { describe, expect, test } from "bun:test";
import {
  FactoryStore,
  type RecordOperationInput,
  type StructuredTriggerInput,
} from "../index";

type Row = Record<string, unknown>;
type QueryResult = { rows: Row[] };

const CREATED_AT = "2026-12-18T15:00:00.000Z";

function parseJson(value: unknown): unknown {
  if (typeof value !== "string") return value ?? null;
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

function createFakeStore() {
  const events: Array<{
    runId: string | null;
    type: string;
    data: Row;
  }> = [];
  const missions = new Map<string, string>([["mission-76", "fixture"]]);
  const projectRow = {
    id: "fixture",
    name: "Fixture",
    repo_path: "/repo",
    git_remote: "local",
    base_branch: "dev",
    policy: {},
  };
  let runRow: Row | null = null;

  const query = async (
    sql: string,
    params: unknown[] = [],
  ): Promise<QueryResult> => {
    const text = sql.replace(/\s+/g, " ").trim();
    if (text === "BEGIN" || text === "COMMIT" || text === "ROLLBACK") {
      return { rows: [] };
    }
    if (text.startsWith("SELECT * FROM projects WHERE id = $1")) {
      return { rows: params[0] === "fixture" ? [projectRow] : [] };
    }
    if (text.startsWith("SELECT policy FROM projects WHERE id = $1")) {
      return { rows: [{ policy: {} }] };
    }
    if (text.startsWith("INSERT INTO triggers")) {
      const [
        id,
        projectId,
        triggerValue,
        task,
        author,
        identity,
        stateDigest,
        origin,
        lineage,
      ] = params;
      return {
        rows: [
          {
            id,
            project_id: projectId,
            repository: null,
            issue_number: null,
            issue_id: null,
            issue_author: null,
            event_type: "manual",
            trigger_value: triggerValue,
            task,
            author,
            identity,
            state_digest: stateDigest,
            status: "accepted",
            run_id: null,
            created_at: CREATED_AT,
            origin: parseJson(origin),
            lineage: parseJson(lineage),
          },
        ],
      };
    }
    if (text.startsWith("SELECT id, project_id FROM missions WHERE id = $1")) {
      const projectId = missions.get(String(params[0]));
      return {
        rows: projectId ? [{ id: params[0], project_id: projectId }] : [],
      };
    }
    if (text.startsWith("INSERT INTO runs")) {
      const [
        id,
        projectId,
        task,
        ticketRef,
        prompt,
        priority,
        requirements,
        modelTier,
        triggerId,
        paused,
        pauseError,
        pauseResult,
        pauseSelection,
        classification,
        sliceId,
        missionId,
        origin,
        lineage,
      ] = params;
      runRow = {
        id,
        project_id: projectId,
        task,
        ticket_ref: ticketRef,
        prompt,
        status: paused ? "blocked" : "queued",
        priority,
        requirements,
        model_tier: modelTier,
        trigger_id: triggerId,
        error: pauseError,
        result: parseJson(pauseResult),
        selection: parseJson(pauseSelection),
        classification: parseJson(classification),
        slice_id: sliceId,
        mission_id: missionId,
        origin: parseJson(origin),
        lineage: parseJson(lineage),
        issue_number: null,
        issue_id: null,
        issue_repository: null,
        issue_author: null,
        assigned_runner: null,
        progress_seq: 0,
        fencing_token: 0,
        created_at: CREATED_AT,
        started_at: null,
        finished_at: paused ? CREATED_AT : null,
        previous_run_id: null,
        lineage_kind: null,
      };
      return { rows: [] };
    }
    if (text.startsWith("UPDATE triggers SET run_id = $1 WHERE id = $2")) {
      return { rows: [] };
    }
    if (text === "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)") {
      events.push({
        runId: params[0] as string | null,
        type: String(params[1]),
        data: params[2] as Row,
      });
      return { rows: [] };
    }
    if (
      text ===
      "INSERT INTO events (run_id, type, data) VALUES (NULL, 'queue.regime-changed', $1)"
    ) {
      events.push({
        runId: null,
        type: "queue.regime-changed",
        data: params[0] as Row,
      });
      return { rows: [] };
    }
    if (text.startsWith("SELECT pg_advisory_xact_lock")) return { rows: [] };
    if (text.startsWith("DELETE FROM run_queues")) return { rows: [] };
    if (text.startsWith("INSERT INTO run_queues")) return { rows: [] };
    if (text.startsWith("SELECT * FROM queue_regimes")) return { rows: [] };
    if (text.startsWith("INSERT INTO queue_regimes")) {
      const [
        projectId,
        regime,
        implementationPaused,
        threshold,
        reviewQueueLength,
        reviewQueueByTask,
        pausedTasks,
        source,
        reason,
      ] = params;
      return {
        rows: [
          {
            project_id: projectId,
            regime,
            implementation_paused: implementationPaused,
            threshold,
            review_queue_length: reviewQueueLength,
            review_queue_by_task: parseJson(reviewQueueByTask),
            paused_tasks: parseJson(pausedTasks),
            source,
            reason,
            updated_at: CREATED_AT,
          },
        ],
      };
    }
    if (text.startsWith("SELECT * FROM runs WHERE id = $1")) {
      return { rows: runRow ? [runRow] : [] };
    }
    if (text.startsWith("INSERT INTO operations")) {
      const [
        id,
        projectId,
        kind,
        actor,
        input,
        decision,
        policies,
        alternatives,
        recommendation,
        effectiveChoice,
        result,
        cleanup,
        triggerId,
        runId,
        ,
        createdAt,
      ] = params;
      return {
        rows: [
          {
            id,
            project_id: projectId,
            kind,
            actor: parseJson(actor),
            input: parseJson(input),
            decision,
            policies: parseJson(policies),
            alternatives: parseJson(alternatives),
            recommendation:
              recommendation === null ? null : parseJson(recommendation),
            effective_choice: effectiveChoice,
            result: parseJson(result),
            cleanup: parseJson(cleanup),
            trigger_id: triggerId,
            run_id: runId,
            created_at: createdAt ?? CREATED_AT,
          },
        ],
      };
    }
    throw new Error(`unexpected SQL in structured trigger test fake: ${text}`);
  };

  const store = new FactoryStore("postgres:///sf_unused?host=/tmp");
  const client = { query, release: () => {} };
  (store as unknown as { pool: unknown }).pool = {
    connect: async () => client,
    query: async () => ({ rows: [] }),
    end: async () => {},
  };
  return { store, events };
}

function operationInput(id = "op-1"): RecordOperationInput {
  return {
    id,
    projectId: "fixture",
    kind: "create-trigger",
    actor: { id: "alice", surface: "api" },
    input: { task: "explore", ticketRef: "TICKET-76", prompt: "inspect" },
    decision: "accepted",
    policies: [],
    alternatives: [],
    recommendation: null,
    effectiveChoice: "create-trigger",
    result: { status: "accepted" },
    cleanup: { required: false, status: "not-required", actions: [] },
  };
}

function triggerInput(
  overrides: Partial<StructuredTriggerInput> = {},
): StructuredTriggerInput {
  return {
    projectId: "fixture",
    task: "explore",
    ticketRef: "TICKET-76",
    prompt: "inspect repository",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "standard",
    author: "alice",
    identity: "manual:fixture:test",
    stateDigest: "digest",
    operation: operationInput(),
    ...overrides,
  };
}

describe("structured trigger run.created event mission linkage", () => {
  test("includes missionId for a mission-linked run and keeps sanitization", async () => {
    const { store, events } = createFakeStore();
    try {
      const secret = "ghp_0123456789abcdefghijklmnopqrstuvwxyz";
      const accepted = await store.acceptStructuredTrigger(
        triggerInput({
          missionId: "mission-76",
          ticketRef: `TICKET-${secret}`,
          prompt: `inspect using ${secret}`,
          author: `alice-${secret}`,
          operation: operationInput("op-mission"),
        }),
      );
      expect(accepted.status).toBe("accepted");
      expect(accepted.run?.missionId).toBe("mission-76");
      const created = events.find((event) => event.type === "run.created");
      expect(created?.runId).toBe(accepted.runId);
      expect(created?.data.missionId).toBe("mission-76");
      expect(created?.data.ticketRef).toBe("TICKET-[redacted]");
      expect(accepted.run?.prompt).toBe("inspect using [redacted]");
      expect(accepted.trigger.author).toBe("alice-[redacted]");
      expect(JSON.stringify(events)).not.toContain(secret);
      const linked = events.find(
        (event) => event.type === "run.mission-linked",
      );
      expect(linked?.data.missionId).toBe("mission-76");
    } finally {
      await store.close();
    }
  });

  test("omits missionId for a run without a mission", async () => {
    const { store, events } = createFakeStore();
    try {
      const accepted = await store.acceptStructuredTrigger(
        triggerInput({
          ticketRef: "TICKET-77",
          operation: operationInput("op-unlinked"),
        }),
      );
      expect(accepted.status).toBe("accepted");
      expect(accepted.run?.missionId).toBeNull();
      const created = events.find((event) => event.type === "run.created");
      expect(created).toBeDefined();
      expect("missionId" in (created?.data ?? {})).toBe(false);
      expect(created?.data.missionId).toBeUndefined();
      expect(
        events.some((event) => event.type === "run.mission-linked"),
      ).toBe(false);
    } finally {
      await store.close();
    }
  });
});
