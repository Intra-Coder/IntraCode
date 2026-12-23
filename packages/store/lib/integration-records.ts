import type { Pool } from "pg";
import {
  type AcceptedEnvironmentPublicationEvent,
  insertRunEnvironmentPublication,
  queryRunEnvironmentPublicationForRun,
  queryRunEnvironmentPublications,
  type RecordRunEnvironmentPublicationInput,
  rowToRunEnvironmentPublication,
  type RunEnvironmentPublicationRecord,
} from "./environment-publications";
import { insertIdempotentEvent } from "./events";
import {
  type CreateRunIntegrationIntentInput,
  finishRunIntegrationIntent,
  insertRunIntegrationIntent,
  queryRunIntegrationIntent,
  queryRunIntegrationIntents,
  type RunIntegrationIntentRecord,
  type RunIntegrationIntentStatus,
} from "./integration-intents";
import {
  type AcceptedIntegrationEvent,
  insertRunIntegration,
  queryRunIntegrationForRun,
  queryRunIntegrations,
  type RecordRunIntegrationInput,
  rowToRunIntegration,
  type RunIntegrationRecord,
} from "./integrations";
import {
  insertOperationRecord,
  insertOperationRecordEvent,
  isUuidValue,
  type OperationRecord,
  type RecordOperationInput,
} from "./operations";
import {
  observeProjectBaseInTransaction,
  type ProjectBaseObservationInput,
  type ProjectBaseObservationResult,
  type ProofRecord,
  rowToProof,
} from "./proofs";
import { StoreError } from "./store-error";

export async function acceptRunIntegration(
  pool: Pool,
  input: {
    integration: RecordRunIntegrationInput;
    operation: RecordOperationInput;
    events?: AcceptedIntegrationEvent[];
    intentOperationId?: string;
    baseObservation?: ProjectBaseObservationInput;
  },
): Promise<{
  integration: RunIntegrationRecord;
  operation: OperationRecord;
  deduplicated: boolean;
  baseObservation?: ProjectBaseObservationResult | null;
}> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const runRow = await client.query(
      "SELECT id FROM runs WHERE id = $1 FOR UPDATE",
      [input.integration.runId],
    );
    if (!runRow.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("integration-rejected", "run not found");
    }
    const existingResult = await client.query(
      "SELECT * FROM run_integrations WHERE run_id = $1 FOR UPDATE",
      [input.integration.runId],
    );
    if (existingResult.rows[0]) {
      const integration = rowToRunIntegration(existingResult.rows[0]);
      if (
        integration.branch !== input.integration.branch ||
        integration.baseRef !== input.integration.baseRef ||
        integration.baseCommit !== input.integration.baseCommit ||
        integration.evaluatedCommit !== input.integration.evaluatedCommit ||
        integration.integratedCommit !== input.integration.integratedCommit
      ) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "integration-conflict",
          "run already integrated with a different binding",
        );
      }
      const operation = await insertOperationRecord(client, {
        ...input.operation,
        runId: input.integration.runId,
        effectiveChoice: "deduplicate-integration",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          deduplicated: true,
          integrated: true,
          integrationId: integration.id,
          integratedCommit: integration.integratedCommit,
          branch: integration.branch,
          baseRef: integration.baseRef,
          baseCommit: integration.baseCommit,
          evaluatedCommit: integration.evaluatedCommit,
        },
      });
      await insertOperationRecordEvent(client, operation);
      if (input.intentOperationId) {
        await finishRunIntegrationIntent(client, input.intentOperationId, {
          status: "accepted",
          cleanup: input.integration.cleanup,
        });
      }
      await client.query("COMMIT");
      return { integration, operation, deduplicated: true };
    }
    const operation = await insertOperationRecord(client, {
      ...input.operation,
      runId: input.integration.runId,
      result: {
        ...input.operation.result,
        status: "accepted",
        integrated: true,
        integrationId:
          input.integration.id ?? input.operation.result.integrationId,
        integratedCommit: input.integration.integratedCommit,
        alreadyIntegrated: input.integration.alreadyIntegrated === true,
      },
    });
    const integration = await insertRunIntegration(client, {
      ...input.integration,
      operationId: input.integration.operationId ?? operation.id,
    });
    await insertOperationRecordEvent(client, operation);
    for (const event of input.events ?? []) {
      if (event.idempotencyKey) {
        await insertIdempotentEvent(client, {
          runId: event.runId,
          type: event.type,
          data: event.data,
          idempotencyKey: event.idempotencyKey,
        });
      } else {
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [event.runId, event.type, event.data],
        );
      }
    }
    if (input.intentOperationId) {
      await finishRunIntegrationIntent(client, input.intentOperationId, {
        status: "accepted",
        cleanup: input.integration.cleanup,
      });
    }
    let baseObservation: ProjectBaseObservationResult | null | undefined;
    if (input.baseObservation) {
      baseObservation = await observeProjectBaseInTransaction(
        client,
        input.baseObservation,
      );
      if (!baseObservation) {
        throw new StoreError("project-not-found", "project not found");
      }
    }
    await client.query("COMMIT");
    return {
      integration,
      operation,
      deduplicated: false,
      ...(input.baseObservation !== undefined ? { baseObservation } : {}),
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

export async function createRunIntegrationIntent(
  pool: Pool,
  input: CreateRunIntegrationIntentInput,
): Promise<RunIntegrationIntentRecord> {
  return insertRunIntegrationIntent(pool, input);
}

export async function getRunIntegrationIntent(
  pool: Pool,
  operationId: string,
): Promise<RunIntegrationIntentRecord | null> {
  return queryRunIntegrationIntent(pool, operationId);
}

export async function listRunIntegrationIntents(
  pool: Pool,
  options: {
    runId?: string;
    projectId?: string;
    status?: RunIntegrationIntentStatus;
    pendingCleanup?: boolean;
  } = {},
): Promise<RunIntegrationIntentRecord[]> {
  return queryRunIntegrationIntents(pool, options);
}

export async function getRunIntegrationForRun(
  pool: Pool,
  runId: string,
): Promise<RunIntegrationRecord | null> {
  if (!isUuidValue(runId)) return null;
  return queryRunIntegrationForRun(pool, runId.trim());
}

export async function listRunIntegrations(
  pool: Pool,
  options: { projectId?: string; runId?: string } = {},
): Promise<RunIntegrationRecord[]> {
  return queryRunIntegrations(pool, options);
}

export async function acceptRunEnvironmentPublication(
  pool: Pool,
  input: {
    publication: RecordRunEnvironmentPublicationInput;
    operation: RecordOperationInput;
    events?: AcceptedEnvironmentPublicationEvent[];
  },
): Promise<{
  publication: RunEnvironmentPublicationRecord;
  operation: OperationRecord;
  deduplicated: boolean;
}> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const runRow = await client.query(
      "SELECT id FROM runs WHERE id = $1 FOR UPDATE",
      [input.publication.runId],
    );
    if (!runRow.rows[0]) {
      await client.query("ROLLBACK");
      throw new StoreError("environment-publication-rejected", "run not found");
    }
    const existingResult = await client.query(
      "SELECT * FROM run_environment_publications WHERE run_id = $1 FOR UPDATE",
      [input.publication.runId],
    );
    if (existingResult.rows[0]) {
      const publication = rowToRunEnvironmentPublication(
        existingResult.rows[0],
      );
      if (publication.environment !== input.publication.environment) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "environment-publication-conflict",
          "run already published to another environment",
        );
      }
      if (publication.evaluatedCommit !== input.publication.evaluatedCommit) {
        await client.query("ROLLBACK");
        throw new StoreError(
          "environment-publication-conflict",
          "run already published for a different evaluated commit",
        );
      }
      const operation = await insertOperationRecord(client, {
        ...input.operation,
        runId: input.publication.runId,
        effectiveChoice: "deduplicate-publication",
        result: {
          ...input.operation.result,
          status: "deduplicated",
          deduplicated: true,
          published: true,
          publicationId: publication.id,
          environment: publication.environment,
          evaluatedCommit: publication.evaluatedCommit,
        },
      });
      await insertOperationRecordEvent(client, operation);
      await client.query("COMMIT");
      return { publication, operation, deduplicated: true };
    }
    const operation = await insertOperationRecord(client, {
      ...input.operation,
      runId: input.publication.runId,
      effectiveChoice: "authorize-publication",
      result: {
        ...input.operation.result,
        status: "accepted",
        published: true,
        publicationId:
          input.publication.id ?? input.operation.result.publicationId,
        environment: input.publication.environment,
        evaluatedCommit: input.publication.evaluatedCommit,
      },
    });
    const publication = await insertRunEnvironmentPublication(client, {
      ...input.publication,
      operationId: input.publication.operationId ?? operation.id,
    });
    await insertOperationRecordEvent(client, operation);
    for (const event of input.events ?? []) {
      if (event.idempotencyKey) {
        await insertIdempotentEvent(client, {
          runId: event.runId,
          type: event.type,
          data: event.data,
          idempotencyKey: event.idempotencyKey,
        });
      } else {
        await client.query(
          "INSERT INTO events (run_id, type, data) VALUES ($1, $2, $3)",
          [event.runId, event.type, event.data],
        );
      }
    }
    await client.query("COMMIT");
    return { publication, operation, deduplicated: false };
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

export async function getRunEnvironmentPublicationForRun(
  pool: Pool,
  runId: string,
): Promise<RunEnvironmentPublicationRecord | null> {
  if (!isUuidValue(runId)) return null;
  return queryRunEnvironmentPublicationForRun(pool, runId.trim());
}

export async function listRunEnvironmentPublications(
  pool: Pool,
  options: { projectId?: string; runId?: string } = {},
): Promise<RunEnvironmentPublicationRecord[]> {
  return queryRunEnvironmentPublications(pool, options);
}

export async function listRunProofs(
  pool: Pool,
  runId: string,
): Promise<ProofRecord[]> {
  if (!isUuidValue(runId)) return [];
  const result = await pool.query(
    "SELECT * FROM run_proofs WHERE run_id = $1 ORDER BY created_at, kind",
    [runId],
  );
  return result.rows.map(rowToProof);
}

export async function listProofs(
  pool: Pool,
  options: {
    projectId?: string;
    runId?: string;
    validity?: "current" | "stale";
  } = {},
): Promise<ProofRecord[]> {
  if (options.runId && !isUuidValue(options.runId)) return [];
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.projectId) {
    params.push(options.projectId);
    conditions.push(`project_id = $${params.length}`);
  }
  if (options.runId) {
    params.push(options.runId);
    conditions.push(`run_id = $${params.length}`);
  }
  if (options.validity) {
    params.push(options.validity);
    conditions.push(`validity = $${params.length}`);
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const result = await pool.query(
    `SELECT * FROM run_proofs ${where} ORDER BY created_at, kind`,
    params,
  );
  return result.rows.map(rowToProof);
}
