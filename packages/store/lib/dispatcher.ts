import type {
  DispatcherAnswer,
  DispatcherSnapshot,
  OperationKind,
  OperationSurface,
  RunStatus,
} from "@software-factory/core";
import type { Pool } from "pg";
import { toIsoString } from "./run-records";

export const DISPATCHER_SCHEMA = `
  CREATE TABLE IF NOT EXISTS dispatcher_turns (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    message text NOT NULL,
    actor text NOT NULL,
    surface text NOT NULL,
    run_id uuid UNIQUE REFERENCES runs(id) ON DELETE SET NULL,
    snapshot jsonb NOT NULL,
    reply text,
    error text,
    sources jsonb NOT NULL DEFAULT '[]',
    created_at timestamptz NOT NULL DEFAULT now(),
    ended_at timestamptz
  );
  CREATE INDEX IF NOT EXISTS dispatcher_turns_created_idx
    ON dispatcher_turns(created_at DESC);
  CREATE TABLE IF NOT EXISTS dispatcher_commands (
    id uuid PRIMARY KEY,
    turn_id uuid NOT NULL REFERENCES dispatcher_turns(id) ON DELETE CASCADE,
    position integer NOT NULL,
    kind text NOT NULL,
    project_id text,
    input jsonb,
    label text NOT NULL,
    detail text,
    state text NOT NULL,
    reason text,
    run_id uuid,
    decided_by text,
    decided_at timestamptz,
    UNIQUE (turn_id, position)
  );
`;

export interface DispatcherCommandRecord {
  id: string;
  kind: OperationKind | "unknown";
  /** Null, like `input`, when the command was refused before any Operation. */
  projectId: string | null;
  input: Record<string, unknown> | null;
  label: string;
  detail: string | null;
  state: "waiting" | "done" | "refused" | "discarded";
  reason: string | null;
  runId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
}

/** One message of a person, and what the Dispatcher answered. */
export interface DispatcherTurnRecord {
  id: string;
  projectId: string;
  message: string;
  actor: { id: string; surface: OperationSurface };
  at: string;
  runId: string | null;
  runStatus: RunStatus | null;
  snapshot: DispatcherSnapshot;
  reply: string | null;
  error: string | null;
  sources: { label: string; path: string }[];
  /** Null while the answer was not read yet. */
  endedAt: string | null;
  commands: DispatcherCommandRecord[];
}

/** What a command says if the Orchestrator stops halfway through it. */
const INTERRUPTED =
  "a execução foi interrompida; confira no Run antes de pedir de novo";

export async function createDispatcherTurn(
  pool: Pool,
  input: Pick<
    DispatcherTurnRecord,
    "projectId" | "message" | "actor" | "runId" | "snapshot"
  >,
): Promise<string> {
  const id = crypto.randomUUID();
  await pool.query(
    `INSERT INTO dispatcher_turns
       (id, project_id, message, actor, surface, run_id, snapshot)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      id,
      input.projectId,
      input.message,
      input.actor.id,
      input.actor.surface,
      input.runId,
      JSON.stringify(input.snapshot),
    ],
  );
  return id;
}

/** The latest turns, oldest first. */
export async function listDispatcherTurns(
  pool: Pool,
  filter: {
    id?: string;
    runId?: string;
    commandId?: string;
    projectId?: string;
    open?: true;
    waiting?: true;
    limit?: number;
  } = {},
): Promise<DispatcherTurnRecord[]> {
  const found = await pool.query(
    `SELECT t.*, r.status AS run_status, COALESCE((
       SELECT jsonb_agg(to_jsonb(c) ORDER BY c.position)
       FROM dispatcher_commands c WHERE c.turn_id = t.id), '[]') AS commands
     FROM dispatcher_turns t LEFT JOIN runs r ON r.id = t.run_id
     WHERE ($1::text IS NULL OR t.id::text = $1)
       AND ($2::text IS NULL OR t.run_id::text = $2)
       AND ($3::text IS NULL OR EXISTS (
         SELECT 1 FROM dispatcher_commands c
         WHERE c.turn_id = t.id AND c.id::text = $3))
       AND ($4::text IS NULL OR t.project_id = $4)
       AND (NOT $5::boolean OR t.ended_at IS NULL)
       AND (NOT $6::boolean OR EXISTS (
         SELECT 1 FROM dispatcher_commands c
         WHERE c.turn_id = t.id AND c.state = 'waiting'))
     ORDER BY t.created_at DESC, t.id LIMIT $7`,
    [
      filter.id ?? null,
      filter.runId ?? null,
      filter.commandId ?? null,
      filter.projectId ?? null,
      filter.open ?? false,
      filter.waiting ?? false,
      filter.limit ?? 100,
    ],
  );
  return found.rows.reverse().map((row) => ({
    id: row.id,
    projectId: row.project_id,
    message: row.message,
    actor: { id: row.actor, surface: row.surface },
    at: toIsoString(row.created_at),
    runId: row.run_id,
    runStatus: row.run_status,
    snapshot: row.snapshot,
    reply: row.reply,
    error: row.error,
    sources: row.sources,
    endedAt: row.ended_at && toIsoString(row.ended_at),
    commands: row.commands.map((command: Record<string, unknown>) => ({
      id: command.id,
      kind: command.kind,
      projectId: command.project_id,
      input: command.input,
      label: command.label,
      detail: command.detail,
      state: command.state,
      reason: command.reason,
      runId: command.run_id,
      decidedBy: command.decided_by,
      decidedAt: command.decided_at && toIsoString(command.decided_at),
    })),
  }));
}

/**
 * Keeps the answer once, and returns the ids of the commands that have to run
 * now. Null means that somebody else already kept it.
 */
export async function endDispatcherTurn(
  pool: Pool,
  id: string,
  end: DispatcherAnswer | { error: string },
): Promise<string[] | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const failed = "error" in end;
    const kept = await client.query(
      `UPDATE dispatcher_turns SET reply = $2, error = $3, sources = $4, ended_at = now()
       WHERE id = $1 AND ended_at IS NULL`,
      [
        id,
        failed ? null : end.reply,
        failed ? end.error : null,
        JSON.stringify(failed ? [] : end.sources),
      ],
    );
    const direct: string[] = [];
    for (const [position, command] of (kept.rowCount === 1 && !failed
      ? end.commands
      : []
    ).entries()) {
      const commandId = crypto.randomUUID();
      const accepted = command.refused === null ? command : null;
      if (accepted && !accepted.waits) direct.push(commandId);
      await client.query(
        `INSERT INTO dispatcher_commands
           (id, turn_id, position, kind, project_id, input, label, detail, state, reason)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          commandId,
          id,
          position,
          command.kind,
          accepted?.projectId ?? null,
          accepted && JSON.stringify(accepted.input),
          command.label,
          accepted?.detail ?? null,
          accepted?.waits ? "waiting" : "refused",
          accepted?.waits ? null : (command.refused ?? INTERRUPTED),
        ],
      );
    }
    await client.query("COMMIT");
    return kept.rowCount === 1 ? direct : null;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

/** Records a person's answer. False when the command waits for nobody. */
export async function decideDispatcherCommand(
  pool: Pool,
  input: { id: string; decision: "authorize" | "discard"; actor: string },
): Promise<boolean> {
  const authorized = input.decision === "authorize";
  const decided = await pool.query(
    `UPDATE dispatcher_commands
        SET state = $2, reason = $3, decided_by = $4, decided_at = now()
      WHERE id::text = $1 AND state = 'waiting'`,
    [
      input.id,
      authorized ? "refused" : "discarded",
      authorized ? INTERRUPTED : null,
      input.actor,
    ],
  );
  return decided.rowCount === 1;
}

/** Records what the Operation of a command answered. */
export async function finishDispatcherCommand(
  pool: Pool,
  input: { id: string; reason: string | null; runId: string | null },
): Promise<void> {
  await pool.query(
    "UPDATE dispatcher_commands SET state = $2, reason = $3, run_id = $4 WHERE id = $1",
    [
      input.id,
      input.reason === null ? "done" : "refused",
      input.reason,
      input.runId,
    ],
  );
}
