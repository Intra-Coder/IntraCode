import type { PoolClient } from "pg";

export async function insertIdempotentEvent(
  client: PoolClient,
  input: {
    runId: string | null;
    type: string;
    data: Record<string, unknown>;
    idempotencyKey: string;
  },
): Promise<void> {
  await client.query(
    `INSERT INTO events (run_id, type, data, idempotency_key)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING`,
    [input.runId, input.type, input.data, input.idempotencyKey],
  );
}
