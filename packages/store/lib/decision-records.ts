import type { Pool } from "pg";
import {
  type DecisionModelDefinitionContent,
  type DecisionObservationAgreement,
  type DecisionObservationRecord,
  type HistoricalCaseSetContent,
  planDecisionDefinitionVersion,
  planHistoricalCaseSetVersion,
} from "@software-factory/core";
import {
  type DecisionDefinitionRecord,
  decisionDefinitionRecordToModel,
  rowToDecisionDefinition,
} from "./decision-definitions";
import {
  type CreateDecisionObservationInput,
  type DecisionObservationListOptions,
  type RecordDecisionObservationEvaluationInput,
  type RecordDecisionObservationOutcomeInput,
  rowToDecisionObservation,
} from "./decision-observations";
import {
  type CreateDecisionEvaluationInput,
  type DecisionEvaluationRecord,
  type HistoricalCaseSetRecord,
  historicalCaseSetRecordToModel,
  type ListDecisionEvaluationsOptions,
  type ListHistoricalCaseSetsOptions,
  rowToDecisionEvaluation,
  rowToHistoricalCaseSet,
} from "./historical-evaluations";
import { StoreError } from "./store-error";

export async function createDecisionDefinition(
  pool: Pool,
  input: {
    content: DecisionModelDefinitionContent;
    requestedVersion?: number | null;
  },
): Promise<{ definition: DecisionDefinitionRecord; created: boolean }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `decision-definition:${input.content.id}`,
    ]);
    const existingResult = await client.query(
      `SELECT * FROM decision_definitions
         WHERE definition_id = $1
         ORDER BY version ASC`,
      [input.content.id],
    );
    const existingRecords = existingResult.rows.map(rowToDecisionDefinition);
    const plan = planDecisionDefinitionVersion({
      content: input.content,
      existing: existingRecords.map(decisionDefinitionRecordToModel),
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "decision-definition-invalid"
          : "decision-definition-conflict",
        plan.error,
      );
    }
    if (plan.action === "existing") {
      const record = existingRecords.find(
        (entry) => entry.version === plan.definition.version,
      );
      if (!record) {
        throw new StoreError(
          "decision-definition-not-found",
          "decision definition version not found",
        );
      }
      await client.query("COMMIT");
      return { definition: record, created: false };
    }
    const inserted = await client.query(
      `INSERT INTO decision_definitions
          (id, definition_id, version, hash, title, description, question,
           alternatives, thresholds)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb)
         RETURNING *`,
      [
        crypto.randomUUID(),
        plan.definition.id,
        plan.definition.version,
        plan.definition.hash,
        plan.definition.title,
        plan.definition.description,
        plan.definition.question,
        JSON.stringify(plan.definition.alternatives),
        JSON.stringify(plan.definition.thresholds),
      ],
    );
    await client.query("COMMIT");
    return {
      definition: rowToDecisionDefinition(inserted.rows[0]),
      created: true,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listDecisionDefinitions(
  pool: Pool,
  options: {
    definitionId?: string;
    latest?: boolean;
    limit?: number;
  } = {},
): Promise<DecisionDefinitionRecord[]> {
  const params: unknown[] = [];
  let where = "";
  if (options.definitionId) {
    params.push(options.definitionId);
    where = `WHERE definition_id = $${params.length}`;
  }
  const rawLimit = options.limit ?? 500;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
    : 500;
  params.push(limit);
  const result = options.latest
    ? await pool.query(
        `SELECT DISTINCT ON (definition_id) *
           FROM decision_definitions
           ${where}
           ORDER BY definition_id ASC, version DESC
           LIMIT $${params.length}`,
        params,
      )
    : await pool.query(
        `SELECT * FROM decision_definitions
           ${where}
           ORDER BY definition_id ASC, version ASC
           LIMIT $${params.length}`,
        params,
      );
  return result.rows.map(rowToDecisionDefinition);
}

export async function getDecisionDefinition(
  pool: Pool,
  definitionId: string,
  version?: number,
): Promise<DecisionDefinitionRecord | null> {
  if (version !== undefined) {
    const result = await pool.query(
      `SELECT * FROM decision_definitions
         WHERE definition_id = $1 AND version = $2`,
      [definitionId, version],
    );
    return result.rows[0] ? rowToDecisionDefinition(result.rows[0]) : null;
  }
  const result = await pool.query(
    `SELECT * FROM decision_definitions
       WHERE definition_id = $1
       ORDER BY version DESC
       LIMIT 1`,
    [definitionId],
  );
  return result.rows[0] ? rowToDecisionDefinition(result.rows[0]) : null;
}

export async function markDecisionDefinitionUsed(
  pool: Pool,
  definitionId: string,
  version: number,
): Promise<DecisionDefinitionRecord | null> {
  const result = await pool.query(
    `UPDATE decision_definitions
       SET used_at = COALESCE(used_at, now())
       WHERE definition_id = $1 AND version = $2
       RETURNING *`,
    [definitionId, version],
  );
  return result.rows[0] ? rowToDecisionDefinition(result.rows[0]) : null;
}

export async function createDecisionObservation(
  pool: Pool,
  input: CreateDecisionObservationInput,
): Promise<{ record: DecisionObservationRecord; created: boolean }> {
  const id = crypto.randomUUID();
  const inserted = await pool.query(
    `INSERT INTO decision_observations
        (id, run_id, project_id, status, definition_id, definition_version,
         definition_hash, model, input, input_checksum, policy, alternatives,
         effective_choice)
       VALUES ($1, $2, $3, 'pending', $4, $5, $6, $7::jsonb, $8::jsonb, $9,
         $10::jsonb, $11::jsonb, $12::jsonb)
       ON CONFLICT (run_id) DO NOTHING
       RETURNING *`,
    [
      id,
      input.runId,
      input.projectId,
      input.definitionId,
      input.definitionVersion,
      input.definitionHash,
      input.model ? JSON.stringify(input.model) : null,
      JSON.stringify(input.input),
      input.inputChecksum,
      JSON.stringify(input.policy),
      JSON.stringify(input.alternatives),
      JSON.stringify(input.effectiveChoice),
    ],
  );
  if (inserted.rows[0]) {
    return {
      record: rowToDecisionObservation(inserted.rows[0]),
      created: true,
    };
  }
  const existing = await getDecisionObservation(pool, input.runId);
  if (!existing) {
    throw new StoreError(
      "decision-observation-not-found",
      "decision observation could not be created",
    );
  }
  return { record: existing, created: false };
}

export async function getDecisionObservation(
  pool: Pool,
  runId: string,
): Promise<DecisionObservationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM decision_observations WHERE run_id = $1",
    [runId],
  );
  return result.rows[0] ? rowToDecisionObservation(result.rows[0]) : null;
}

export async function listDecisionObservations(
  pool: Pool,
  options: DecisionObservationListOptions = {},
): Promise<DecisionObservationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id::text = $${params.length}`);
  }
  if (options.definitionId) {
    params.push(options.definitionId);
    conditions.push(`definition_id = $${params.length}`);
  }
  if (options.modelId) {
    params.push(options.modelId);
    conditions.push(`model->>'id' = $${params.length}`);
  }
  if (options.status) {
    params.push(options.status);
    conditions.push(`status = $${params.length}`);
  }
  const rawLimit = options.limit ?? 500;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 5000)
    : 500;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM decision_observations
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToDecisionObservation);
}

export async function recordDecisionObservationEvaluation(
  pool: Pool,
  runId: string,
  input: RecordDecisionObservationEvaluationInput,
): Promise<DecisionObservationRecord | null> {
  const result = await pool.query(
    `UPDATE decision_observations
       SET status = $2,
           model = $3::jsonb,
           recommendation = $4::jsonb,
           failure = $5::jsonb,
           latency_ms = $6,
           cost = $7::jsonb,
           evaluated_at = now(),
           updated_at = now()
       WHERE run_id = $1 AND status = 'pending'
       RETURNING *`,
    [
      runId,
      input.status,
      input.model ? JSON.stringify(input.model) : null,
      input.recommendation ? JSON.stringify(input.recommendation) : null,
      input.failure ? JSON.stringify(input.failure) : null,
      input.latencyMs,
      input.cost ? JSON.stringify(input.cost) : null,
    ],
  );
  return result.rows[0] ? rowToDecisionObservation(result.rows[0]) : null;
}

export async function recordDecisionObservationOutcome(
  pool: Pool,
  runId: string,
  input: RecordDecisionObservationOutcomeInput,
): Promise<DecisionObservationRecord | null> {
  const result = await pool.query(
    `UPDATE decision_observations
       SET effective_choice = $2::jsonb,
           outcome = $3::jsonb,
           cleanup = $4::jsonb,
           agreement = $5::jsonb,
           updated_at = now()
       WHERE run_id = $1
       RETURNING *`,
    [
      runId,
      JSON.stringify(input.effectiveChoice),
      JSON.stringify(input.outcome),
      JSON.stringify(input.cleanup),
      input.agreement ? JSON.stringify(input.agreement) : null,
    ],
  );
  return result.rows[0] ? rowToDecisionObservation(result.rows[0]) : null;
}

export async function recordDecisionObservationAgreement(
  pool: Pool,
  runId: string,
  agreement: DecisionObservationAgreement | null,
): Promise<DecisionObservationRecord | null> {
  const result = await pool.query(
    `UPDATE decision_observations
       SET agreement = $2::jsonb,
           updated_at = now()
       WHERE run_id = $1
       RETURNING *`,
    [runId, agreement ? JSON.stringify(agreement) : null],
  );
  return result.rows[0] ? rowToDecisionObservation(result.rows[0]) : null;
}

export async function createHistoricalCaseSet(
  pool: Pool,
  input: {
    content: HistoricalCaseSetContent;
    requestedVersion?: number | null;
  },
): Promise<{ caseSet: HistoricalCaseSetRecord; created: boolean }> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      `historical-case-set:${input.content.id}`,
    ]);
    const existingResult = await client.query(
      `SELECT * FROM historical_case_sets
         WHERE set_id = $1
         ORDER BY version ASC`,
      [input.content.id],
    );
    const existingRecords = existingResult.rows.map(rowToHistoricalCaseSet);
    const plan = planHistoricalCaseSetVersion({
      content: input.content,
      existing: existingRecords.map(historicalCaseSetRecordToModel),
      requestedVersion: input.requestedVersion ?? null,
    });
    if (!plan.ok) {
      throw new StoreError(
        plan.reason === "invalid-version"
          ? "historical-case-set-invalid"
          : "historical-case-set-conflict",
        plan.error,
      );
    }
    if (plan.action === "existing") {
      const record = existingRecords.find(
        (entry) => entry.version === plan.caseSet.version,
      );
      if (!record) {
        throw new StoreError(
          "historical-case-set-not-found",
          "historical case set version not found",
        );
      }
      await client.query("COMMIT");
      return { caseSet: record, created: false };
    }
    const inserted = await client.query(
      `INSERT INTO historical_case_sets
          (id, set_id, version, hash, title, description, cases)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING *`,
      [
        crypto.randomUUID(),
        plan.caseSet.id,
        plan.caseSet.version,
        plan.caseSet.hash,
        plan.caseSet.title,
        plan.caseSet.description,
        JSON.stringify(plan.caseSet.cases),
      ],
    );
    await client.query("COMMIT");
    return {
      caseSet: rowToHistoricalCaseSet(inserted.rows[0]),
      created: true,
    };
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Transaction already closed.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function listHistoricalCaseSets(
  pool: Pool,
  options: ListHistoricalCaseSetsOptions = {},
): Promise<HistoricalCaseSetRecord[]> {
  const params: unknown[] = [];
  let where = "";
  if (options.setId) {
    params.push(options.setId);
    where = `WHERE set_id = $${params.length}`;
  }
  const rawLimit = options.limit ?? 500;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
    : 500;
  params.push(limit);
  const result = options.latest
    ? await pool.query(
        `SELECT DISTINCT ON (set_id) *
           FROM historical_case_sets
           ${where}
           ORDER BY set_id ASC, version DESC
           LIMIT $${params.length}`,
        params,
      )
    : await pool.query(
        `SELECT * FROM historical_case_sets
           ${where}
           ORDER BY set_id ASC, version ASC
           LIMIT $${params.length}`,
        params,
      );
  return result.rows.map(rowToHistoricalCaseSet);
}

export async function getHistoricalCaseSet(
  pool: Pool,
  setId: string,
  version?: number,
): Promise<HistoricalCaseSetRecord | null> {
  if (version !== undefined) {
    const result = await pool.query(
      `SELECT * FROM historical_case_sets
         WHERE set_id = $1 AND version = $2`,
      [setId, version],
    );
    return result.rows[0] ? rowToHistoricalCaseSet(result.rows[0]) : null;
  }
  const result = await pool.query(
    `SELECT * FROM historical_case_sets
       WHERE set_id = $1
       ORDER BY version DESC
       LIMIT 1`,
    [setId],
  );
  return result.rows[0] ? rowToHistoricalCaseSet(result.rows[0]) : null;
}

export async function createDecisionEvaluation(
  pool: Pool,
  input: CreateDecisionEvaluationInput,
): Promise<DecisionEvaluationRecord> {
  const inserted = await pool.query(
    `INSERT INTO decision_evaluations
        (id, definition_id, definition_version, definition_hash,
         case_set_id, case_set_version, case_set_hash,
         model_id, model_version, cases, summary)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb)
       RETURNING *`,
    [
      crypto.randomUUID(),
      input.definition.id,
      input.definition.version,
      input.definition.hash,
      input.caseSet.id,
      input.caseSet.version,
      input.caseSet.hash,
      input.model.id,
      input.model.version,
      JSON.stringify(input.cases),
      JSON.stringify(input.summary),
    ],
  );
  return rowToDecisionEvaluation(inserted.rows[0]);
}

export async function getDecisionEvaluation(
  pool: Pool,
  id: string,
): Promise<DecisionEvaluationRecord | null> {
  const result = await pool.query(
    "SELECT * FROM decision_evaluations WHERE id::text = $1",
    [id],
  );
  return result.rows[0] ? rowToDecisionEvaluation(result.rows[0]) : null;
}

export async function listDecisionEvaluations(
  pool: Pool,
  options: ListDecisionEvaluationsOptions = {},
): Promise<DecisionEvaluationRecord[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const add = (column: string, value: unknown, cast?: string) => {
    params.push(value);
    conditions.push(`${column} = $${params.length}${cast ? `::${cast}` : ""}`);
  };
  if (options.caseSetId) add("case_set_id", options.caseSetId);
  if (options.caseSetVersion !== undefined)
    add("case_set_version", options.caseSetVersion);
  if (options.definitionId) add("definition_id", options.definitionId);
  if (options.definitionVersion !== undefined)
    add("definition_version", options.definitionVersion);
  if (options.modelId) add("model_id", options.modelId);
  if (options.modelVersion) add("model_version", options.modelVersion);
  const rawLimit = options.limit ?? 200;
  const limit = Number.isFinite(rawLimit)
    ? Math.min(Math.max(Math.trunc(rawLimit), 1), 1000)
    : 200;
  params.push(limit);
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM decision_evaluations
       ${where}
       ORDER BY created_at DESC, id DESC
       LIMIT $${params.length}`,
    params,
  );
  return result.rows.map(rowToDecisionEvaluation);
}
