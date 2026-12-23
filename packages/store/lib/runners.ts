import type { Pool, QueryResultRow } from "pg";
import {
  CAPACITY_STAGES,
  type CapacityPolicy,
  type CapacityStage,
  type CapacityStageValues,
  DEFAULT_CAPACITY_POLICY,
  DEFAULT_HEARTBEAT_TTL_MS,
  effectiveCapacityForStage,
  evaluateCapacityStage,
  evaluateHeartbeatHealth,
  normalizeManifestReports,
  RUNNER_SIGNALS,
  type RunnerCapabilities,
  type RunnerHeartbeat,
  type RunnerKind,
  type RunnerRegistration,
  type RunnerSignal,
  type RunnerSnapshot,
  TASK_KINDS,
} from "@software-factory/core";
import type { RunnerRecord } from "./run-records";

function stageDetails(value: unknown): {
  reasons: string[];
  values: CapacityStageValues | null;
  verification: Record<string, unknown> | null;
} {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return { reasons: [], values: null, verification: null };
  const record = value as Record<string, unknown>;
  return {
    reasons: Array.isArray(record.reasons)
      ? record.reasons.filter(
          (item): item is string => typeof item === "string",
        )
      : [],
    values:
      typeof record.values === "object" && record.values !== null
        ? (record.values as CapacityStageValues)
        : null,
    verification:
      typeof record.verification === "object" &&
      record.verification !== null &&
      !Array.isArray(record.verification)
        ? (record.verification as Record<string, unknown>)
        : null,
  };
}

export async function registerRunner(
  pool: Pool,
  registration: RunnerRegistration,
): Promise<RunnerRecord> {
  const result = await pool.query(
    `INSERT INTO runners
         (id, name, kind, profile, host, workspace_root, capabilities, measurement_limits, margins, metrics, last_seen)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, '{}'::jsonb, NULL)
       ON CONFLICT (id) DO UPDATE SET
         name = EXCLUDED.name,
         kind = EXCLUDED.kind,
         profile = EXCLUDED.profile,
         host = EXCLUDED.host,
         workspace_root = EXCLUDED.workspace_root,
         capabilities = EXCLUDED.capabilities,
         measurement_limits = EXCLUDED.measurement_limits,
         margins = EXCLUDED.margins
       RETURNING *`,
    [
      registration.id,
      registration.name,
      registration.kind,
      registration.profile,
      registration.host,
      registration.workspaceRoot,
      JSON.stringify(registration.capabilities),
      JSON.stringify(registration.measurementLimits),
      JSON.stringify(registration.margins),
    ],
  );
  return mapRunner(result.rows[0]);
}

export async function heartbeatRunner(
  pool: Pool,
  snapshot: RunnerHeartbeat | RunnerSnapshot,
  options: {
    heartbeatTtlMs?: number;
    reconciled?: boolean;
    recoveryVerified?: boolean;
  } = {},
): Promise<RunnerRecord> {
  const {
    reconciled: payloadReconciled,
    recoveryVerified: payloadRecoveryVerified,
    ...measurement
  } = snapshot as RunnerHeartbeat;
  const reconciled = options.reconciled ?? payloadReconciled;
  const recoveryVerified = options.recoveryVerified ?? payloadRecoveryVerified;
  const ttlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const now = new Date();
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      "SELECT * FROM runners WHERE id = $1 FOR UPDATE",
      [measurement.id],
    );
    const existing = existingResult.rows[0];
    const existingRunner = existing ? mapRunner(existing) : null;
    const previousStage: CapacityStage = existingRunner?.stage ?? "normal";
    const margins = existingRunner?.margins ?? DEFAULT_CAPACITY_POLICY;
    const declaredSignals = new Set<RunnerSignal>([
      ...(measurement.unmeasuredSignals ?? []),
      ...(existingRunner?.measurementLimits ?? []),
    ]);
    const stageSnapshot: RunnerSnapshot = {
      ...(measurement as RunnerSnapshot),
      unmeasuredSignals: RUNNER_SIGNALS.filter((signal) =>
        declaredSignals.has(signal),
      ),
    };
    const assessment = evaluateCapacityStage({
      snapshot: stageSnapshot,
      policy: margins,
      previousStage,
      recoveryVerified: recoveryVerified === true,
    });
    const stageChanged = assessment.stage !== previousStage;
    const lastSeen = existing?.last_seen
      ? new Date(existing.last_seen).toISOString()
      : null;
    const returningFromAbsence =
      existing !== undefined &&
      lastSeen !== null &&
      evaluateHeartbeatHealth(lastSeen, now, ttlMs).status === "stale";
    const wasRequired = existing?.reconciliation_required === true;
    const requiresReconciliation = wasRequired
      ? !reconciled
      : returningFromAbsence
        ? !reconciled
        : false;
    const reconciledAt =
      !requiresReconciliation &&
      (wasRequired || (returningFromAbsence && reconciled))
        ? now.toISOString()
        : (existing?.reconciled_at ?? null);
    const stageUpdatedAt =
      stageChanged || !existing
        ? now.toISOString()
        : existing.stage_updated_at
          ? new Date(existing.stage_updated_at).toISOString()
          : null;
    let recoveryVerifiedAt = existing?.recovery_verified_at
      ? new Date(existing.recovery_verified_at).toISOString()
      : null;
    if (assessment.stage === "emergency") recoveryVerifiedAt = null;
    else if (assessment.verificationAccepted)
      recoveryVerifiedAt = now.toISOString();
    const storedMetrics = {
      ...measurement,
      unmeasuredSignals: stageSnapshot.unmeasuredSignals,
      stage: assessment.stage,
    };
    const existingDetails = stageDetails(existing?.stage_details);
    const verification = assessment.verificationAccepted
      ? {
          verifiedBy: null,
          note: null,
          verifiedAt: now.toISOString(),
          source: "heartbeat",
        }
      : existingDetails.verification;
    const storedStageDetails = {
      baseStage: assessment.baseStage,
      reasons: assessment.reasons,
      values: assessment.values,
      ...(verification ? { verification } : {}),
    };
    const result = await client.query(
      `INSERT INTO runners
           (id, name, kind, profile, host, workspace_root, capabilities, measurement_limits, margins, metrics, last_seen, reconciliation_required, reconciled_at, capacity_stage, stage_updated_at, recovery_verified_at, stage_details)
         VALUES ($1, $2, $3, 'default', $4, $5, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, now(), $10, $11, $12::text, $13, $14, $15::jsonb)
         ON CONFLICT (id) DO UPDATE SET
           name = EXCLUDED.name,
           host = EXCLUDED.host,
           workspace_root = EXCLUDED.workspace_root,
           metrics = EXCLUDED.metrics,
           last_seen = now(),
           reconciliation_required = EXCLUDED.reconciliation_required,
           reconciled_at = EXCLUDED.reconciled_at,
           capacity_stage = EXCLUDED.capacity_stage,
           stage_updated_at = EXCLUDED.stage_updated_at,
           recovery_verified_at = EXCLUDED.recovery_verified_at,
           stage_details = EXCLUDED.stage_details
         RETURNING *`,
      [
        measurement.id,
        measurement.name,
        measurement.kind,
        measurement.host,
        measurement.workspaceRoot,
        JSON.stringify({ tasks: [...TASK_KINDS] }),
        JSON.stringify(measurement.unmeasuredSignals ?? []),
        JSON.stringify(DEFAULT_CAPACITY_POLICY),
        JSON.stringify(storedMetrics),
        requiresReconciliation,
        reconciledAt,
        assessment.stage,
        stageUpdatedAt,
        recoveryVerifiedAt,
        JSON.stringify(storedStageDetails),
      ],
    );
    if (stageChanged) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
        [
          "capacity.stage-changed",
          {
            runnerId: measurement.id,
            from: previousStage,
            to: assessment.stage,
            stage: assessment.stage,
            reason: assessment.reasons.join("; "),
            reasons: assessment.reasons,
            values: assessment.values,
            effectiveMaxConcurrentRuns: assessment.effectiveMaxConcurrentRuns,
            effectiveMargins: assessment.effectiveMargins,
            ...(assessment.verificationAccepted ? { verified: true } : {}),
          },
        ],
      );
    }
    if (returningFromAbsence && !wasRequired && requiresReconciliation) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
        [
          "runner.reconciliation-required",
          {
            runnerId: measurement.id,
            previousLastSeen: lastSeen,
            reason: "heartbeat-stale",
          },
        ],
      );
    }
    if (
      (wasRequired && !requiresReconciliation) ||
      (!wasRequired && returningFromAbsence && reconciled)
    ) {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
        [
          "runner.reconciled",
          {
            runnerId: measurement.id,
            reconciledAt,
          },
        ],
      );
    }
    await client.query("COMMIT");
    return mapRunner(result.rows[0]);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export async function verifyRunnerRecovery(
  pool: Pool,
  runnerId: string,
  input: { verifiedBy?: string; note?: string } = {},
  options: { heartbeatTtlMs?: number } = {},
): Promise<
  | { ok: true; runner: RunnerRecord }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
      reasons?: string[];
    }
> {
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      "SELECT * FROM runners WHERE id = $1 FOR UPDATE",
      [runnerId],
    );
    if (!existingResult.rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "runner not found" };
    }
    const runner = mapRunner(existingResult.rows[0]);
    const now = new Date();
    const stale =
      evaluateHeartbeatHealth(runner.lastSeen, now, heartbeatTtlMs).status !==
      "healthy";
    const staleEmergency = stale && runner.stage === "emergency";
    if (runner.stage !== "recovery" && !staleEmergency) {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: `runner is not in recovery (stage ${runner.stage})`,
      };
    }
    const declaredSignals = new Set<RunnerSignal>([
      ...(runner.metrics.unmeasuredSignals ?? []),
      ...runner.measurementLimits,
    ]);
    const verificationSnapshot: RunnerSnapshot = {
      ...runner.metrics,
      unmeasuredSignals: RUNNER_SIGNALS.filter((signal) =>
        declaredSignals.has(signal),
      ),
    };
    const assessment = evaluateCapacityStage({
      snapshot: verificationSnapshot,
      policy: runner.margins,
      previousStage: "recovery",
      recoveryVerified: true,
    });
    if (assessment.stage !== "normal") {
      await client.query(
        "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
        [
          "capacity.recovery-denied",
          {
            runnerId,
            from: runner.stage,
            stage: assessment.stage,
            reasons: assessment.reasons,
            values: assessment.values,
          },
        ],
      );
      await client.query("COMMIT");
      return {
        ok: false,
        status: 409,
        error: `recovery verification failed: ${assessment.reasons.join("; ")}`,
        reasons: assessment.reasons,
      };
    }
    const verifiedAt = now.toISOString();
    const verification = {
      verifiedBy: input.verifiedBy ?? null,
      note: input.note ?? null,
      verifiedAt,
      ...(staleEmergency ? { staleReset: true } : {}),
    };
    const details = {
      baseStage: assessment.baseStage,
      reasons: assessment.reasons,
      values: assessment.values,
      verification,
    };
    const updated = await client.query(
      `UPDATE runners
         SET capacity_stage = 'normal',
             stage_updated_at = now(),
             recovery_verified_at = now(),
             stage_details = $2::jsonb,
             metrics = jsonb_set(COALESCE(metrics, '{}'::jsonb), '{stage}', '"normal"'::jsonb, true)
         WHERE id = $1
         RETURNING *`,
      [runnerId, JSON.stringify(details)],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
      [
        "capacity.stage-changed",
        {
          runnerId,
          from: runner.stage,
          to: "normal",
          stage: "normal",
          reason: staleEmergency ? "stale runner reset" : "recovery verified",
          reasons: assessment.reasons,
          values: assessment.values,
          effectiveMaxConcurrentRuns: assessment.effectiveMaxConcurrentRuns,
          effectiveMargins: assessment.effectiveMargins,
          verified: true,
          ...(staleEmergency ? { staleReset: true } : {}),
          verification,
        },
      ],
    );
    await client.query("COMMIT");
    return { ok: true, runner: mapRunner(updated.rows[0]) };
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

export async function resetStaleRunnerStage(
  pool: Pool,
  runnerId: string,
  input: { resetBy?: string; note?: string } = {},
  options: { heartbeatTtlMs?: number } = {},
): Promise<
  | { ok: true; runner: RunnerRecord }
  | {
      ok: false;
      status: 404 | 409;
      error: string;
    }
> {
  const heartbeatTtlMs = options.heartbeatTtlMs ?? DEFAULT_HEARTBEAT_TTL_MS;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const existingResult = await client.query(
      "SELECT * FROM runners WHERE id = $1 FOR UPDATE",
      [runnerId],
    );
    if (!existingResult.rows[0]) {
      await client.query("ROLLBACK");
      return { ok: false, status: 404, error: "runner not found" };
    }
    const runner = mapRunner(existingResult.rows[0]);
    const now = new Date();
    const health = evaluateHeartbeatHealth(
      runner.lastSeen,
      now,
      heartbeatTtlMs,
    );
    if (health.status === "healthy") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: "runner heartbeat is healthy; use recovery verification",
      };
    }
    if (runner.stage !== "emergency" && runner.stage !== "recovery") {
      await client.query("ROLLBACK");
      return {
        ok: false,
        status: 409,
        error: `runner is not in emergency or recovery (stage ${runner.stage})`,
      };
    }
    const verifiedAt = now.toISOString();
    const verification = {
      verifiedBy: input.resetBy ?? null,
      note: input.note ?? null,
      verifiedAt,
      staleReset: true,
    };
    const details = {
      baseStage: "normal",
      reasons: ["stale runner reset"],
      values: runner.stageValues,
      verification,
    };
    const effective = effectiveCapacityForStage("normal", runner.margins);
    const updated = await client.query(
      `UPDATE runners
         SET capacity_stage = 'normal',
             stage_updated_at = now(),
             recovery_verified_at = now(),
             stage_details = $2::jsonb,
             metrics = jsonb_set(COALESCE(metrics, '{}'::jsonb), '{stage}', '"normal"'::jsonb, true)
         WHERE id = $1
         RETURNING *`,
      [runnerId, JSON.stringify(details)],
    );
    await client.query(
      "INSERT INTO events (run_id, type, data) VALUES (NULL, $1, $2)",
      [
        "capacity.stage-changed",
        {
          runnerId,
          from: runner.stage,
          to: "normal",
          stage: "normal",
          reason: "stale runner reset",
          reasons: ["stale runner reset"],
          values: runner.stageValues,
          effectiveMaxConcurrentRuns: effective.effectiveMaxConcurrentRuns,
          effectiveMargins: effective.effectiveMargins,
          verified: false,
          staleReset: true,
          verification,
        },
      ],
    );
    await client.query("COMMIT");
    return { ok: true, runner: mapRunner(updated.rows[0]) };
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

export async function listRunners(pool: Pool): Promise<RunnerRecord[]> {
  const result = await pool.query("SELECT * FROM runners ORDER BY name");
  return result.rows.map((row) => mapRunner(row));
}

export async function getRunner(
  pool: Pool,
  id: string,
): Promise<RunnerRecord | null> {
  const result = await pool.query("SELECT * FROM runners WHERE id = $1", [id]);
  return result.rows[0] ? mapRunner(result.rows[0]) : null;
}

export function mapRunner(row: QueryResultRow): RunnerRecord {
  const rawMetrics: Record<string, unknown> =
    row.metrics && typeof row.metrics === "object" ? row.metrics : {};
  const stage: CapacityStage =
    typeof row.capacity_stage === "string" &&
    CAPACITY_STAGES.includes(row.capacity_stage as CapacityStage)
      ? (row.capacity_stage as CapacityStage)
      : typeof rawMetrics.stage === "string" &&
          CAPACITY_STAGES.includes(rawMetrics.stage as CapacityStage)
        ? (rawMetrics.stage as CapacityStage)
        : "normal";
  const metrics = { ...rawMetrics, stage } as RunnerSnapshot;
  const capabilities =
    row.capabilities &&
    Array.isArray(row.capabilities.tasks) &&
    row.capabilities.tasks.length > 0
      ? (row.capabilities as RunnerCapabilities)
      : { tasks: [...TASK_KINDS] };
  const margins = {
    ...DEFAULT_CAPACITY_POLICY,
    ...(row.margins && typeof row.margins === "object" ? row.margins : {}),
  } as CapacityPolicy;
  const details = stageDetails(row.stage_details);
  return {
    id: row.id,
    name: row.name,
    kind: row.kind as RunnerKind,
    profile: typeof row.profile === "string" ? row.profile : "default",
    host: row.host,
    workspaceRoot: row.workspace_root,
    capabilities,
    measurementLimits: Array.isArray(row.measurement_limits)
      ? (row.measurement_limits as RunnerSignal[])
      : [],
    margins,
    metrics,
    lastSeen: row.last_seen ? new Date(row.last_seen).toISOString() : null,
    reconciliationRequired: row.reconciliation_required === true,
    reconciledAt: row.reconciled_at
      ? new Date(row.reconciled_at).toISOString()
      : null,
    manifestReports: (() => {
      const parsed = normalizeManifestReports(row.manifest_reports ?? []);
      return parsed.ok ? parsed.value : [];
    })(),
    manifestReportedAt: row.manifest_reported_at
      ? new Date(row.manifest_reported_at).toISOString()
      : null,
    stage,
    stageUpdatedAt: row.stage_updated_at
      ? new Date(row.stage_updated_at).toISOString()
      : null,
    recoveryVerifiedAt: row.recovery_verified_at
      ? new Date(row.recovery_verified_at).toISOString()
      : null,
    stageReasons: details.reasons,
    stageValues: details.values,
  };
}
