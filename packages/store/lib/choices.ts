import type { AgentChoice } from "@software-factory/core";
import type { Pool } from "pg";
import { toIsoString } from "./run-records";

export const CHOICE_SCHEMA = `
  CREATE TABLE IF NOT EXISTS agent_choices (
    id uuid PRIMARY KEY,
    project_id text NOT NULL REFERENCES projects(id),
    run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    delivery_run_id uuid NOT NULL,
    position integer NOT NULL,
    question text NOT NULL,
    chosen text NOT NULL,
    why text NOT NULL,
    alternatives jsonb NOT NULL,
    undoable boolean NOT NULL,
    state text NOT NULL DEFAULT 'pending',
    answer text,
    reason text,
    reviewed_by text,
    reviewed_at timestamptz,
    result_run_id uuid,
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (run_id, position)
  );
  CREATE INDEX IF NOT EXISTS agent_choices_delivery_idx
    ON agent_choices(delivery_run_id);
`;

/** A choice that a Run declared, and what a person said about it. */
export interface AgentChoiceRecord extends AgentChoice {
  id: string;
  /** The Run that declared it. */
  runId: string;
  /** The last Run of the same delivery, which a change starts from. */
  latestRunId: string;
  projectId: string;
  at: string;
  /** Not for a person: a later Run of the delivery, or an earlier answer, covers it. */
  state: "pending" | "kept" | "changed" | "replaced";
  answer: string | null;
  reviewedBy: string | null;
  reviewedAt: string | null;
  /** What a change does, given where the delivery is now. */
  changeEffect: "rework" | "new-run";
  resultRunId: string | null;
}

/** Keeps the choices of a Run. Repeatable; returns how many are new. */
export async function recordChoices(
  pool: Pool,
  input: { runId: string; projectId: string; choices: AgentChoice[] },
): Promise<number> {
  let added = 0;
  for (const [position, choice] of input.choices.entries()) {
    const inserted = await pool.query(
      `WITH delivery AS (
         SELECT COALESCE((SELECT branch_owner_run_id FROM run_reworks
                          WHERE rework_run_id = $2 LIMIT 1), $2::uuid) AS id
       ), added AS (
         INSERT INTO agent_choices
           (id, project_id, run_id, delivery_run_id, position, question, chosen, why, alternatives, undoable, state)
         SELECT $1, $3, $2, delivery.id, $4, $5, $6, $7, $8, $9,
           -- The person already answered this, and the Rework obeyed.
           CASE WHEN EXISTS (
             SELECT 1 FROM agent_choices c WHERE c.delivery_run_id = delivery.id
               AND lower(c.question) = lower($5)
               AND lower(CASE c.state WHEN 'changed' THEN c.answer WHEN 'kept' THEN c.chosen END) = lower($6)
           ) THEN 'replaced' ELSE 'pending' END
         FROM delivery
         ON CONFLICT (run_id, position) DO NOTHING RETURNING delivery_run_id
       ), replaced AS (
         UPDATE agent_choices SET state = 'replaced'
         WHERE delivery_run_id = (SELECT delivery_run_id FROM added)
           AND run_id <> $2 AND state = 'pending' AND lower(question) = lower($5)
       )
       SELECT 1 FROM added`,
      [
        crypto.randomUUID(),
        input.runId,
        input.projectId,
        position,
        choice.question,
        choice.chosen,
        choice.why,
        JSON.stringify(choice.alternatives),
        choice.undoable,
      ],
    );
    added += inserted.rowCount ?? 0;
  }
  return added;
}

/** Newest first. `deliveryOf` gives all of the delivery a Run belongs to. */
export async function listChoices(
  pool: Pool,
  filter: {
    id?: unknown;
    projectId?: string;
    deliveryOf?: string;
    state?: AgentChoiceRecord["state"];
  } = {},
): Promise<AgentChoiceRecord[]> {
  const found = await pool.query(
    `SELECT c.*, COALESCE((
         SELECT w.rework_run_id FROM run_reworks w JOIN runs r ON r.id = w.rework_run_id
         WHERE w.branch_owner_run_id = c.delivery_run_id AND r.status = 'succeeded'
         ORDER BY r.finished_at DESC LIMIT 1), c.delivery_run_id) AS latest_run_id,
       EXISTS (
         SELECT 1 FROM run_integrations i WHERE i.run_id = c.delivery_run_id
           OR i.run_id IN (SELECT rework_run_id FROM run_reworks
                           WHERE branch_owner_run_id = c.delivery_run_id)) AS integrated
     FROM agent_choices c
     WHERE ($1::text IS NULL OR c.id::text = $1)
       AND ($2::text IS NULL OR c.project_id = $2)
       AND ($3::text IS NULL OR c.delivery_run_id = COALESCE(
         (SELECT branch_owner_run_id FROM run_reworks WHERE rework_run_id::text = $3 LIMIT 1), $3::uuid))
       AND ($4::text IS NULL OR c.state = $4)
     ORDER BY c.created_at DESC, c.position LIMIT 200`,
    [
      filter.id === undefined ? null : String(filter.id),
      filter.projectId ?? null,
      filter.deliveryOf ?? null,
      filter.state ?? null,
    ],
  );
  return found.rows.map((row) => ({
    id: row.id,
    runId: row.run_id,
    latestRunId: row.latest_run_id,
    projectId: row.project_id,
    question: row.question,
    chosen: row.chosen,
    why: row.why,
    alternatives: row.alternatives,
    undoable: row.undoable,
    at: toIsoString(row.created_at),
    state: row.state,
    answer: row.answer,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at && toIsoString(row.reviewed_at),
    changeEffect: row.integrated ? "new-run" : "rework",
    resultRunId: row.result_run_id,
  }));
}

/** Records a person's answer. False when the choice was no longer pending. */
export async function answerChoice(
  pool: Pool,
  input: {
    id: string;
    state: "kept" | "changed";
    answer: string | null;
    reason: string;
    actor: string;
    resultRunId: string | null;
  },
): Promise<boolean> {
  const answered = await pool.query(
    `UPDATE agent_choices SET state = $2, answer = $3, reason = $4,
       reviewed_by = $5, reviewed_at = now(), result_run_id = $6
     WHERE id = $1 AND state = 'pending'`,
    [
      input.id,
      input.state,
      input.answer,
      input.reason,
      input.actor,
      input.resultRunId,
    ],
  );
  return answered.rowCount === 1;
}
