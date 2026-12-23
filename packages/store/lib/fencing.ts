import type { FencingRejectionReason } from "@software-factory/core";

export type FencingOperation =
  | "secret-use"
  | "status"
  | "artifact"
  | "event"
  | "permit"
  | "progress"
  | "confirm"
  | "usage";

export interface FencingRejectionDetails {
  runId: string;
  operation: FencingOperation;
  runnerId: string | null;
  presentedToken: number | null;
  reason: FencingRejectionReason;
  currentToken: number;
  currentRunnerId: string | null;
}

/**
 * Records a rejected fenced write. Only fixed metadata is persisted: never
 * request payloads, prompts, artifact content or credentials.
 */
export async function recordFencingRejection(
  client: { query: (text: string, values?: unknown[]) => Promise<unknown> },
  input: FencingRejectionDetails,
): Promise<void> {
  await client.query(
    "INSERT INTO events (run_id, type, data) VALUES ($1, 'fencing.rejected', $2)",
    [
      input.runId,
      {
        runId: input.runId,
        operation: input.operation,
        runnerId: input.runnerId,
        presentedToken: input.presentedToken,
        reason: input.reason,
        currentFencingToken: input.currentToken,
        currentRunnerId: input.currentRunnerId,
      },
    ],
  );
}
