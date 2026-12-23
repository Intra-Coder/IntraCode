import type { Pool } from "pg";
import { ACCESS_TOKEN_SCHEMA } from "./access-tokens";
import { CI_EXPERIMENT_SCHEMA } from "./ci-experiments";
import { PRICE_SCHEMA } from "./costs";
import { SPEC_SCHEMA } from "./specs";
import { CHOICE_SCHEMA } from "./choices";
import { DISPATCHER_SCHEMA } from "./dispatcher";
import { QA_SCHEMA } from "./qa";
import { SETTINGS_SCHEMA } from "./settings";
import { VAULT_SCHEMA } from "./vault";
import { WORK_GRAPH_SCHEMA } from "./work-graph";

export async function initSchema(pool: Pool): Promise<void> {
  await pool.query(`
      CREATE TABLE IF NOT EXISTS projects (
        id text PRIMARY KEY,
        name text NOT NULL,
        repo_path text NOT NULL,
        git_remote text NOT NULL,
        base_branch text NOT NULL DEFAULT 'dev',
        policy jsonb NOT NULL DEFAULT '{}'::jsonb,
        github jsonb NOT NULL DEFAULT '{}'::jsonb,
        decision_observation jsonb,
        decision_activation jsonb,
        retro_config jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS github jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS decision_observation jsonb;
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS decision_activation jsonb;
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS retro_config jsonb;

      CREATE TABLE IF NOT EXISTS missions (
        id text PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        name text NOT NULL,
        scope jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS missions_project_idx ON missions(project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS runners (
        id text PRIMARY KEY,
        name text NOT NULL,
        kind text NOT NULL,
        profile text NOT NULL DEFAULT 'default',
        host text NOT NULL,
        workspace_root text NOT NULL,
        capabilities jsonb NOT NULL DEFAULT '{"tasks":[]}'::jsonb,
        measurement_limits jsonb NOT NULL DEFAULT '[]'::jsonb,
        margins jsonb NOT NULL DEFAULT '{}'::jsonb,
        metrics jsonb NOT NULL DEFAULT '{}'::jsonb,
        last_seen timestamptz,
        capacity_stage text NOT NULL DEFAULT 'normal',
        stage_updated_at timestamptz,
        recovery_verified_at timestamptz,
        stage_details jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS runs (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        task text NOT NULL,
        ticket_ref text NOT NULL,
        prompt text NOT NULL DEFAULT '',
        status text NOT NULL,
        priority integer NOT NULL DEFAULT 50,
        requirements jsonb NOT NULL,
        model_tier text NOT NULL DEFAULT 'standard',
        classification jsonb,
        assigned_runner text,
        result jsonb,
        error text,
        progress_seq integer NOT NULL DEFAULT 0,
        fencing_token bigint NOT NULL DEFAULT 0,
        project_name text,
        project_base_branch text,
        project_policy jsonb,
        base_ref text,
        base_commit text,
        visual_capture_contract jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        started_at timestamptz,
        finished_at timestamptz
      );

      CREATE TABLE IF NOT EXISTS artifacts (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        kind text NOT NULL,
        path text NOT NULL,
        checksum text,
        metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS visual_evidence (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        scenario text NOT NULL,
        device_name text NOT NULL,
        viewport_width integer NOT NULL,
        viewport_height integer NOT NULL,
        format text NOT NULL,
        width integer NOT NULL,
        height integer NOT NULL,
        bytes integer NOT NULL,
        checksum text NOT NULL,
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        metadata jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS visual_evidence_bytes (
        evidence_id uuid PRIMARY KEY REFERENCES visual_evidence(id) ON DELETE CASCADE,
        bytes bytea NOT NULL,
        checksum text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS visual_evidence_derivatives (
        id uuid PRIMARY KEY,
        evidence_id uuid NOT NULL REFERENCES visual_evidence(id) ON DELETE CASCADE,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        kind text NOT NULL,
        role text NOT NULL,
        derived_from text NOT NULL,
        format text NOT NULL,
        width integer NOT NULL,
        height integer NOT NULL,
        bytes integer NOT NULL,
        checksum text NOT NULL,
        metadata jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (evidence_id, kind)
      );

      CREATE TABLE IF NOT EXISTS visual_evidence_derivative_bytes (
        derivative_id uuid PRIMARY KEY REFERENCES visual_evidence_derivatives(id) ON DELETE CASCADE,
        bytes bytea NOT NULL,
        checksum text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS visual_evidence_run_idx
        ON visual_evidence(run_id, created_at);
      CREATE INDEX IF NOT EXISTS visual_evidence_project_idx
        ON visual_evidence(project_id, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS visual_evidence_identity_idx
        ON visual_evidence(run_id, checksum, scenario, device_name, viewport_width, viewport_height);
      CREATE INDEX IF NOT EXISTS visual_evidence_derivatives_run_idx
        ON visual_evidence_derivatives(run_id, created_at);

      CREATE TABLE IF NOT EXISTS approved_references (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        scenario text NOT NULL,
        device_name text NOT NULL,
        viewport_width integer NOT NULL,
        viewport_height integer NOT NULL,
        reference_version integer NOT NULL,
        source text NOT NULL,
        source_kind text NOT NULL,
        format text NOT NULL,
        width integer NOT NULL,
        height integer NOT NULL,
        bytes integer NOT NULL,
        checksum text NOT NULL,
        metadata jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS approved_reference_bytes (
        reference_id uuid PRIMARY KEY REFERENCES approved_references(id) ON DELETE CASCADE,
        bytes bytea NOT NULL,
        checksum text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE INDEX IF NOT EXISTS approved_references_project_idx
        ON approved_references(project_id, scenario, device_name, viewport_width, viewport_height, reference_version);
      CREATE UNIQUE INDEX IF NOT EXISTS approved_references_version_idx
        ON approved_references(project_id, scenario, device_name, viewport_width, viewport_height, reference_version);

      CREATE OR REPLACE FUNCTION reject_approved_reference_mutation()
      RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'approved references are immutable';
      END;
      $$ LANGUAGE plpgsql;
      DROP TRIGGER IF EXISTS approved_references_immutable ON approved_references;
      CREATE TRIGGER approved_references_immutable
        BEFORE UPDATE OR DELETE ON approved_references
        FOR EACH ROW EXECUTE FUNCTION reject_approved_reference_mutation();
      DROP TRIGGER IF EXISTS approved_reference_bytes_immutable ON approved_reference_bytes;
      CREATE TRIGGER approved_reference_bytes_immutable
        BEFORE UPDATE OR DELETE ON approved_reference_bytes
        FOR EACH ROW EXECUTE FUNCTION reject_approved_reference_mutation();

      CREATE TABLE IF NOT EXISTS events (
        id bigserial PRIMARY KEY,
        run_id uuid,
        type text NOT NULL,
        data jsonb NOT NULL DEFAULT '{}'::jsonb,
        idempotency_key text,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS triggers (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        repository text,
        issue_number integer,
        issue_id text,
        issue_author text,
        event_type text NOT NULL,
        trigger_value text NOT NULL,
        task text NOT NULL,
        author text NOT NULL,
        identity text NOT NULL UNIQUE,
        state_digest text NOT NULL,
        status text NOT NULL DEFAULT 'accepted',
        run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
        origin jsonb NOT NULL DEFAULT '{}'::jsonb,
        lineage jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS operations (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        kind text NOT NULL,
        actor jsonb NOT NULL DEFAULT '{}'::jsonb,
        input jsonb NOT NULL DEFAULT '{}'::jsonb,
        decision text NOT NULL,
        policies jsonb NOT NULL DEFAULT '[]'::jsonb,
        alternatives jsonb NOT NULL DEFAULT '[]'::jsonb,
        recommendation jsonb,
        effective_choice text NOT NULL,
        result jsonb NOT NULL DEFAULT '{}'::jsonb,
        cleanup jsonb NOT NULL DEFAULT '{}'::jsonb,
        trigger_id uuid REFERENCES triggers(id) ON DELETE SET NULL,
        run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS operations_project_idx
        ON operations(project_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS operations_kind_idx
        ON operations(kind, created_at DESC, id DESC);
      ALTER TABLE operations ADD COLUMN IF NOT EXISTS target_operation_id text;
      CREATE INDEX IF NOT EXISTS operations_target_idx
        ON operations(target_operation_id, created_at DESC, id DESC)
        WHERE target_operation_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS operations_resolution_unique
        ON operations(target_operation_id)
        WHERE decision = 'accepted' AND target_operation_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS blocked_comment_publications (
        run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        repository text NOT NULL,
        issue_number integer NOT NULL,
        status text NOT NULL,
        comment_id text,
        error text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS review_publications (
        review_run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        source_run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        repository text NOT NULL,
        target_type text NOT NULL,
        target_number integer NOT NULL,
        pr_url text,
        commit_sha text NOT NULL,
        verdict text NOT NULL,
        status text NOT NULL,
        comment_id text,
        error text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS review_publications_source_idx
        ON review_publications(source_run_id, updated_at);

      CREATE TABLE IF NOT EXISTS run_publications (
        run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        repository text,
        branch text NOT NULL,
        branch_owner_run_id uuid,
        base_branch text NOT NULL,
        base_sha text NOT NULL,
        commit_sha text NOT NULL,
        status text NOT NULL,
        remote_commit_sha text,
        pr_number integer,
        pr_url text,
        force_push boolean NOT NULL DEFAULT false,
        reason text,
        error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS decomposition_slices (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id),
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        repository text,
        issue_number integer,
        slice_key text NOT NULL,
        title text NOT NULL,
        description text NOT NULL,
        dependencies jsonb NOT NULL DEFAULT '[]'::jsonb,
        readiness_criteria jsonb NOT NULL DEFAULT '[]'::jsonb,
        github_issue_number integer,
        github_issue_id text,
        github_linked_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (run_id, slice_key)
      );

      CREATE TABLE IF NOT EXISTS decomposition_publications (
        run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        repository text NOT NULL,
        issue_number integer NOT NULL,
        mode text NOT NULL,
        status text NOT NULL,
        external_id text,
        error text,
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS shared_resource_reservations (
        id uuid PRIMARY KEY,
        resource_key text NOT NULL,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        runner_id text NOT NULL,
        scope text NOT NULL DEFAULT 'global',
        state text NOT NULL DEFAULT 'active',
        acquired_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        version integer NOT NULL DEFAULT 1,
        ttl_ms double precision NOT NULL DEFAULT 600000,
        fencing_token bigint NOT NULL DEFAULT 0,
        released_at timestamptz
      );

      CREATE TABLE IF NOT EXISTS capacity_reservations (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        runner_id text NOT NULL,
        project_id text NOT NULL,
        task text NOT NULL,
        disk_mb double precision NOT NULL,
        memory_mb double precision NOT NULL,
        cpu_cores double precision NOT NULL,
        state text NOT NULL DEFAULT 'pending',
        acquired_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL DEFAULT now(),
        version integer NOT NULL DEFAULT 1,
        ttl_ms double precision NOT NULL DEFAULT 60000,
        fencing_token bigint NOT NULL DEFAULT 0,
        expired_at timestamptz,
        released_at timestamptz
      );

      CREATE TABLE IF NOT EXISTS runner_offers (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        runner_id text NOT NULL,
        project_id text NOT NULL,
        task text NOT NULL,
        state text NOT NULL DEFAULT 'offered',
        lease_ms double precision NOT NULL,
        offered_at timestamptz NOT NULL DEFAULT now(),
        expires_at timestamptz NOT NULL,
        confirmed_at timestamptz,
        expired_at timestamptz,
        released_at timestamptz,
        fencing_token bigint NOT NULL DEFAULT 0
      );

      CREATE INDEX IF NOT EXISTS runs_status_idx ON runs(status, priority DESC, created_at);
      CREATE INDEX IF NOT EXISTS runs_project_idx ON runs(project_id, task, status);
      CREATE INDEX IF NOT EXISTS events_run_idx ON events(run_id, created_at);
      CREATE INDEX IF NOT EXISTS artifacts_run_idx ON artifacts(run_id);
      CREATE INDEX IF NOT EXISTS triggers_project_idx ON triggers(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS triggers_run_idx ON triggers(run_id);
      CREATE INDEX IF NOT EXISTS triggers_issue_idx ON triggers(repository, issue_number);
      CREATE INDEX IF NOT EXISTS decomposition_slices_run_idx ON decomposition_slices(run_id);
      CREATE INDEX IF NOT EXISTS decomposition_slices_issue_idx ON decomposition_slices(repository, issue_number);
      CREATE UNIQUE INDEX IF NOT EXISTS decomposition_slices_github_issue_idx ON decomposition_slices(repository, github_issue_number) WHERE github_issue_number IS NOT NULL;
      ALTER TABLE artifacts ADD COLUMN IF NOT EXISTS content text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS attempts text[] NOT NULL DEFAULT '{}';
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS trigger_id uuid;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS issue_number integer;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS issue_id text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS issue_repository text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS issue_author text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS slice_id uuid REFERENCES decomposition_slices(id) ON DELETE SET NULL;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS previous_run_id uuid REFERENCES runs(id);
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS lineage_kind text;
      ALTER TABLE triggers ALTER COLUMN repository DROP NOT NULL;
      ALTER TABLE triggers ALTER COLUMN issue_number DROP NOT NULL;
      ALTER TABLE triggers ALTER COLUMN issue_id DROP NOT NULL;
      ALTER TABLE triggers ALTER COLUMN issue_author DROP NOT NULL;
      ALTER TABLE triggers ADD COLUMN IF NOT EXISTS acted_at timestamptz;
      ALTER TABLE triggers ADD COLUMN IF NOT EXISTS origin jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE triggers ADD COLUMN IF NOT EXISTS lineage jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS origin jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS lineage jsonb;
      CREATE INDEX IF NOT EXISTS runs_issue_idx ON runs(issue_repository, issue_number);
      CREATE INDEX IF NOT EXISTS runs_slice_idx ON runs(slice_id);
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS project_name text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS project_base_branch text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS project_policy jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS base_ref text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS base_commit text;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS mission_id text REFERENCES missions(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS runs_mission_idx ON runs(mission_id, created_at DESC);
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS visual_capture_contract jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS selection jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS dispatch jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS classification jsonb;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS progress_seq integer NOT NULL DEFAULT 0;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0;
      ALTER TABLE runs ADD COLUMN IF NOT EXISTS reassignments jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE shared_resource_reservations ADD COLUMN IF NOT EXISTS ttl_ms double precision NOT NULL DEFAULT 600000;
      ALTER TABLE shared_resource_reservations ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0;
      ALTER TABLE capacity_reservations ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0;
      ALTER TABLE runner_offers ADD COLUMN IF NOT EXISTS fencing_token bigint NOT NULL DEFAULT 0;
      ALTER TABLE events ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS durable_kind ON artifacts(run_id,kind) WHERE content IS NOT NULL;
      DROP INDEX IF EXISTS runs_lineage_successor;
      DROP INDEX IF EXISTS runs_retry_successor;
      CREATE UNIQUE INDEX IF NOT EXISTS runs_lineage_active_successor ON runs(previous_run_id, lineage_kind)
        WHERE previous_run_id IS NOT NULL AND status IN ('queued','assigned','running');
      CREATE UNIQUE INDEX IF NOT EXISTS events_idempotency_key_idx ON events(idempotency_key) WHERE idempotency_key IS NOT NULL;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS profile text NOT NULL DEFAULT 'default';
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS capabilities jsonb NOT NULL DEFAULT '{"tasks":[]}'::jsonb;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS measurement_limits jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS margins jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS reconciliation_required boolean NOT NULL DEFAULT false;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS manifest_reports jsonb NOT NULL DEFAULT '[]'::jsonb;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS manifest_reported_at timestamptz;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS capacity_stage text NOT NULL DEFAULT 'normal';
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS stage_updated_at timestamptz;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS recovery_verified_at timestamptz;
      ALTER TABLE runners ADD COLUMN IF NOT EXISTS stage_details jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE runners ALTER COLUMN last_seen DROP NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS shared_resource_active_key
        ON shared_resource_reservations(resource_key) WHERE state = 'active';
      CREATE UNIQUE INDEX IF NOT EXISTS shared_resource_active_run_key
        ON shared_resource_reservations(run_id, resource_key) WHERE state = 'active';
      CREATE INDEX IF NOT EXISTS shared_resource_run_idx
        ON shared_resource_reservations(run_id, state);
      CREATE INDEX IF NOT EXISTS shared_resource_state_idx
        ON shared_resource_reservations(state, expires_at);
      ALTER TABLE capacity_reservations ADD COLUMN IF NOT EXISTS expires_at timestamptz;
      ALTER TABLE capacity_reservations ADD COLUMN IF NOT EXISTS version integer NOT NULL DEFAULT 1;
      ALTER TABLE capacity_reservations ADD COLUMN IF NOT EXISTS ttl_ms double precision NOT NULL DEFAULT 60000;
      ALTER TABLE capacity_reservations ADD COLUMN IF NOT EXISTS expired_at timestamptz;
      UPDATE capacity_reservations
        SET expires_at = COALESCE(
          expires_at,
          acquired_at + (ttl_ms * interval '1 millisecond')
        )
        WHERE expires_at IS NULL;
      ALTER TABLE capacity_reservations ALTER COLUMN expires_at SET DEFAULT now();
      ALTER TABLE capacity_reservations ALTER COLUMN expires_at SET NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS capacity_reservation_active_run
        ON capacity_reservations(run_id) WHERE state = 'active';
      CREATE UNIQUE INDEX IF NOT EXISTS capacity_reservation_pending_run
        ON capacity_reservations(run_id) WHERE state = 'pending';
      CREATE INDEX IF NOT EXISTS capacity_reservation_runner_state
        ON capacity_reservations(runner_id, state);
      CREATE INDEX IF NOT EXISTS capacity_reservation_project_state
        ON capacity_reservations(project_id, state);
      CREATE INDEX IF NOT EXISTS capacity_reservation_state_expires
        ON capacity_reservations(state, expires_at);
      CREATE UNIQUE INDEX IF NOT EXISTS runner_offer_offered_run
        ON runner_offers(run_id) WHERE state = 'offered';
      CREATE INDEX IF NOT EXISTS runner_offer_runner_state
        ON runner_offers(runner_id, state);
      CREATE INDEX IF NOT EXISTS runner_offer_state_expires
        ON runner_offers(state, expires_at);

      CREATE TABLE IF NOT EXISTS capacity_observations (
        run_id uuid PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL,
        task text NOT NULL,
        runner_id text NOT NULL,
        disk_mb double precision NOT NULL,
        memory_mb double precision NOT NULL,
        cpu_cores double precision NOT NULL,
        observed_at timestamptz NOT NULL DEFAULT now(),
        measured_at timestamptz
      );
      CREATE INDEX IF NOT EXISTS capacity_observation_project_task
        ON capacity_observations(project_id, task, observed_at DESC, run_id DESC);
      ALTER TABLE events ADD COLUMN IF NOT EXISTS idempotency_key text;
      CREATE UNIQUE INDEX IF NOT EXISTS events_idempotency_key_idx ON events(idempotency_key) WHERE idempotency_key IS NOT NULL;

      ALTER TABLE projects ADD COLUMN IF NOT EXISTS base_ref text;
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS base_commit text;
      ALTER TABLE projects ADD COLUMN IF NOT EXISTS base_observed_at timestamptz;

      CREATE TABLE IF NOT EXISTS run_proofs (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        kind text NOT NULL,
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        validity text NOT NULL DEFAULT 'current',
        stale_reason text,
        stale_details jsonb NOT NULL DEFAULT '{}'::jsonb,
        invalidated_at timestamptz,
        invalidated_by_commit text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (run_id, kind)
      );
      CREATE INDEX IF NOT EXISTS run_proofs_run_idx ON run_proofs(run_id);
      CREATE INDEX IF NOT EXISTS run_proofs_project_validity_idx
        ON run_proofs(project_id, validity);

      CREATE TABLE IF NOT EXISTS decision_definitions (
        id uuid PRIMARY KEY,
        definition_id text NOT NULL,
        version integer NOT NULL,
        hash text NOT NULL,
        title text NOT NULL,
        description text,
        question text NOT NULL,
        alternatives jsonb NOT NULL,
        thresholds jsonb NOT NULL DEFAULT '[]'::jsonb,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (definition_id, version),
        UNIQUE (definition_id, hash)
      );
      CREATE INDEX IF NOT EXISTS decision_definitions_definition_idx
        ON decision_definitions(definition_id, version DESC);

      CREATE TABLE IF NOT EXISTS decision_observations (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        status text NOT NULL DEFAULT 'pending',
        definition_id text NOT NULL,
        definition_version integer NOT NULL,
        definition_hash text NOT NULL,
        model jsonb,
        input jsonb NOT NULL,
        input_checksum text NOT NULL,
        policy jsonb NOT NULL,
        alternatives jsonb NOT NULL,
        recommendation jsonb,
        failure jsonb,
        effective_choice jsonb NOT NULL,
        outcome jsonb,
        cleanup jsonb,
        agreement jsonb,
        latency_ms double precision,
        cost jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        evaluated_at timestamptz,
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS decision_observations_project_idx
        ON decision_observations(project_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS decision_observations_definition_idx
        ON decision_observations(definition_id, definition_version);

      CREATE TABLE IF NOT EXISTS historical_case_sets (
        id uuid PRIMARY KEY,
        set_id text NOT NULL,
        version integer NOT NULL,
        hash text NOT NULL,
        title text NOT NULL,
        description text,
        cases jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (set_id, version),
        UNIQUE (set_id, hash)
      );
      CREATE INDEX IF NOT EXISTS historical_case_sets_set_idx
        ON historical_case_sets(set_id, version DESC);

      CREATE TABLE IF NOT EXISTS decision_evaluations (
        id uuid PRIMARY KEY,
        definition_id text NOT NULL,
        definition_version integer NOT NULL,
        definition_hash text NOT NULL,
        case_set_id text NOT NULL,
        case_set_version integer NOT NULL,
        case_set_hash text NOT NULL,
        model_id text NOT NULL,
        model_version text NOT NULL,
        cases jsonb NOT NULL,
        summary jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS decision_evaluations_case_set_idx
        ON decision_evaluations(case_set_id, case_set_version, created_at DESC);

      CREATE TABLE IF NOT EXISTS metric_definitions (
        id uuid PRIMARY KEY,
        definition_id text NOT NULL,
        version integer NOT NULL,
        hash text NOT NULL,
        content jsonb NOT NULL,
        used_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (definition_id, version),
        UNIQUE (definition_id, hash)
      );
      CREATE INDEX IF NOT EXISTS metric_definitions_definition_idx
        ON metric_definitions(definition_id, version DESC);

      CREATE TABLE IF NOT EXISTS metric_snapshots (
        id uuid PRIMARY KEY,
        definition_id text NOT NULL,
        definition_version integer NOT NULL,
        definition_hash text NOT NULL,
        scope_kind text NOT NULL,
        scope_id text,
        generated_at timestamptz NOT NULL,
        input_checksum text NOT NULL,
        result jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS metric_snapshots_scope_idx
        ON metric_snapshots(scope_kind, scope_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS metric_snapshots_definition_idx
        ON metric_snapshots(definition_id, definition_version, created_at DESC);

      CREATE TABLE IF NOT EXISTS budgets (
        scope text NOT NULL CHECK (scope IN ('run', 'project', 'mission', 'maintenance')),
        scope_id text NOT NULL,
        project_id text NOT NULL REFERENCES projects(id),
        limit_usd double precision NOT NULL CHECK (limit_usd >= 0),
        reserved_usd double precision NOT NULL DEFAULT 0 CHECK (reserved_usd >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (scope, scope_id)
      );
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          WHERE t.relname = 'budgets'
            AND c.conname = 'budgets_scope_check'
            AND pg_get_constraintdef(c.oid) LIKE '%maintenance%'
        ) THEN
          ALTER TABLE budgets DROP CONSTRAINT IF EXISTS budgets_scope_check;
          ALTER TABLE budgets ADD CONSTRAINT budgets_scope_check
            CHECK (scope IN ('run', 'project', 'mission', 'maintenance'));
        END IF;
      END
      $$;
      CREATE INDEX IF NOT EXISTS budgets_project_idx ON budgets(project_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS budget_reservations (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        mission_id text,
        attempt integer NOT NULL,
        runner_id text NOT NULL,
        spec text NOT NULL,
        amount_usd double precision NOT NULL CHECK (amount_usd >= 0),
        estimate jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS budget_reservations_run_idx
        ON budget_reservations(run_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS budget_reservations_project_idx
        ON budget_reservations(project_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS budget_reservations_mission_idx
        ON budget_reservations(mission_id, created_at ASC) WHERE mission_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS budget_debits (
        reservation_id uuid NOT NULL REFERENCES budget_reservations(id) ON DELETE CASCADE,
        scope text NOT NULL CHECK (scope IN ('run', 'project', 'mission', 'maintenance')),
        scope_id text NOT NULL,
        amount_usd double precision NOT NULL CHECK (amount_usd >= 0),
        remaining_before_usd double precision NOT NULL,
        remaining_after_usd double precision NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (reservation_id, scope, scope_id)
      );
      DO $$
      BEGIN
        IF NOT EXISTS (
          SELECT 1
          FROM pg_constraint c
          JOIN pg_class t ON t.oid = c.conrelid
          WHERE t.relname = 'budget_debits'
            AND c.conname = 'budget_debits_scope_check'
            AND pg_get_constraintdef(c.oid) LIKE '%maintenance%'
        ) THEN
          ALTER TABLE budget_debits DROP CONSTRAINT IF EXISTS budget_debits_scope_check;
          ALTER TABLE budget_debits ADD CONSTRAINT budget_debits_scope_check
            CHECK (scope IN ('run', 'project', 'mission', 'maintenance'));
        END IF;
      END
      $$;
      CREATE INDEX IF NOT EXISTS budget_debits_scope_idx
        ON budget_debits(scope, scope_id, created_at ASC);
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS actual_cost_usd double precision;
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS settled_usd double precision;
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS capped_usd double precision NOT NULL DEFAULT 0;
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS reconciliation_status text NOT NULL DEFAULT 'reserved';
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS reconciled_at timestamptz;
      ALTER TABLE budget_reservations ADD COLUMN IF NOT EXISTS estimate jsonb;

      CREATE TABLE IF NOT EXISTS attempt_usage (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        mission_id text,
        task text NOT NULL,
        attempt integer NOT NULL,
        runner_id text NOT NULL,
        harness text NOT NULL,
        provider text NOT NULL,
        model text NOT NULL,
        effort text,
        spec text NOT NULL,
        input_tokens integer NOT NULL DEFAULT 0,
        output_tokens integer NOT NULL DEFAULT 0,
        reasoning_tokens integer NOT NULL DEFAULT 0,
        cache_read_tokens integer NOT NULL DEFAULT 0,
        cache_write_tokens integer NOT NULL DEFAULT 0,
        total_tokens integer NOT NULL DEFAULT 0,
        cost_usd double precision CHECK (cost_usd IS NULL OR cost_usd >= 0),
        duration_ms double precision NOT NULL CHECK (duration_ms >= 0),
        outcome text NOT NULL,
        failure_cause text,
        reported_at timestamptz NOT NULL DEFAULT now(),
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (run_id, attempt)
      );
      ALTER TABLE attempt_usage ALTER COLUMN cost_usd DROP NOT NULL;
      CREATE INDEX IF NOT EXISTS attempt_usage_run_idx
        ON attempt_usage(run_id, attempt ASC);
      CREATE INDEX IF NOT EXISTS attempt_usage_project_history_idx
        ON attempt_usage(project_id, task, spec, reported_at DESC, run_id DESC, attempt DESC);
      CREATE INDEX IF NOT EXISTS attempt_usage_mission_idx
        ON attempt_usage(mission_id, reported_at DESC) WHERE mission_id IS NOT NULL;

      CREATE TABLE IF NOT EXISTS quotas (
        provider text NOT NULL,
        account text NOT NULL DEFAULT '*',
        model text NOT NULL DEFAULT '*',
        quota_window text NOT NULL CHECK (quota_window IN ('hour', 'day', 'week', 'month')),
        limit_units integer NOT NULL CHECK (limit_units >= 0),
        used_units integer NOT NULL DEFAULT 0 CHECK (used_units >= 0),
        window_started_at timestamptz NOT NULL,
        window_resets_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (provider, account, model, quota_window)
      );
      CREATE INDEX IF NOT EXISTS quotas_provider_idx
        ON quotas(provider, quota_window);

      CREATE TABLE IF NOT EXISTS quota_reservations (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        mission_id text,
        attempt integer NOT NULL,
        runner_id text NOT NULL,
        spec text NOT NULL,
        units integer NOT NULL CHECK (units >= 0),
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS quota_reservations_run_idx
        ON quota_reservations(run_id, created_at ASC);
      CREATE INDEX IF NOT EXISTS quota_reservations_project_idx
        ON quota_reservations(project_id, created_at ASC);

      CREATE TABLE IF NOT EXISTS quota_debits (
        reservation_id uuid NOT NULL REFERENCES quota_reservations(id) ON DELETE CASCADE,
        provider text NOT NULL,
        account text NOT NULL,
        model text NOT NULL,
        quota_window text NOT NULL CHECK (quota_window IN ('hour', 'day', 'week', 'month')),
        units integer NOT NULL CHECK (units >= 0),
        used_before_units integer NOT NULL,
        used_after_units integer NOT NULL,
        window_started_at timestamptz NOT NULL,
        window_resets_at timestamptz NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (reservation_id, provider, account, model, quota_window)
      );
      CREATE INDEX IF NOT EXISTS quota_debits_key_idx
        ON quota_debits(provider, account, model, quota_window, created_at ASC);

      CREATE TABLE IF NOT EXISTS maintenance_capacity_limits (
        project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        max_concurrent_runs integer NOT NULL CHECK (max_concurrent_runs >= 0),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS ratchet_configs (
        project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        enabled boolean NOT NULL DEFAULT true,
        interval_seconds integer NOT NULL CHECK (interval_seconds >= 1),
        max_files integer NOT NULL CHECK (max_files >= 1),
        max_changed_lines integer NOT NULL CHECK (max_changed_lines >= 1),
        last_triggered_at timestamptz,
        last_decision jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE IF NOT EXISTS ratchet_debt_items (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        item_key text NOT NULL,
        title text NOT NULL,
        description text NOT NULL,
        area text NOT NULL,
        paths jsonb NOT NULL DEFAULT '[]'::jsonb,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        priority integer NOT NULL DEFAULT 50,
        max_files integer NOT NULL CHECK (max_files >= 1),
        max_changed_lines integer NOT NULL CHECK (max_changed_lines >= 1),
        status text NOT NULL DEFAULT 'open'
          CHECK (status IN ('open', 'selected', 'completed', 'deferred')),
        selected_at timestamptz,
        selected_run_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (project_id, item_key)
      );
      CREATE INDEX IF NOT EXISTS ratchet_debt_items_project_idx
        ON ratchet_debt_items(project_id, status, priority DESC, created_at ASC);

      CREATE TABLE IF NOT EXISTS ratchet_selections (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
        debt_item_id uuid REFERENCES ratchet_debt_items(id) ON DELETE SET NULL,
        debt_item_key text,
        title text,
        status text NOT NULL CHECK (status IN ('selected', 'blocked', 'skipped')),
        reason text,
        trigger_source text NOT NULL CHECK (trigger_source IN ('clock', 'policy')),
        trigger_at timestamptz NOT NULL DEFAULT now(),
        scope jsonb,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        limits jsonb NOT NULL DEFAULT '{}'::jsonb,
        admission jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS ratchet_selections_project_idx
        ON ratchet_selections(project_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS ratchet_selections_run_idx
        ON ratchet_selections(run_id);

      CREATE TABLE IF NOT EXISTS retro_proposals (
        id uuid PRIMARY KEY,
        project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        contract_version integer NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        input_checksum text NOT NULL,
        payload jsonb NOT NULL,
        decision jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        decided_at timestamptz
      );
      ALTER TABLE retro_proposals ADD COLUMN IF NOT EXISTS decision jsonb;
      CREATE INDEX IF NOT EXISTS retro_proposals_project_status_idx
        ON retro_proposals(project_id, status, created_at DESC);
      CREATE INDEX IF NOT EXISTS retro_proposals_status_idx
        ON retro_proposals(status, created_at DESC);

      CREATE TABLE IF NOT EXISTS run_reviews (
        id uuid PRIMARY KEY,
        review_run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        source_run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        branch_owner_run_id uuid,
        project_id text NOT NULL REFERENCES projects(id),
        status text NOT NULL DEFAULT 'scheduled',
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        diff_checksum text NOT NULL,
        source_context_checksum text NOT NULL,
        source_delivery_checksum text NOT NULL,
        reviewer jsonb,
        verdict text,
        findings jsonb NOT NULL DEFAULT '[]'::jsonb,
        checks jsonb NOT NULL DEFAULT '[]'::jsonb,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        binding_checksum text,
        artifact_checksum text,
        rejection_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
        failure jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_reviews_project_idx
        ON run_reviews(project_id, created_at);
      CREATE INDEX IF NOT EXISTS run_reviews_status_idx
        ON run_reviews(status, updated_at);
      ALTER TABLE run_reviews DROP CONSTRAINT IF EXISTS run_reviews_source_run_id_key;
      ALTER TABLE run_reviews ADD COLUMN IF NOT EXISTS branch_owner_run_id uuid;
      CREATE INDEX IF NOT EXISTS run_reviews_source_idx
        ON run_reviews(source_run_id, created_at DESC, id DESC);

      CREATE TABLE IF NOT EXISTS run_validations (
        id uuid PRIMARY KEY,
        validation_run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        source_run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        review_run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
        branch_owner_run_id uuid,
        project_id text NOT NULL REFERENCES projects(id),
        status text NOT NULL DEFAULT 'scheduled',
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        source_base_ref text,
        source_base_commit text,
        trigger_kind text NOT NULL DEFAULT 'approved-candidate',
        conflict_files jsonb NOT NULL DEFAULT '[]'::jsonb,
        composed_tree text,
        already_integrated boolean NOT NULL DEFAULT false,
        verdict text,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        binding_checksum text,
        artifact_checksum text,
        rejection_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
        failure jsonb,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_validations_source_idx
        ON run_validations(source_run_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS run_validations_project_idx
        ON run_validations(project_id, created_at);
      CREATE INDEX IF NOT EXISTS run_validations_status_idx
        ON run_validations(status, updated_at);

      CREATE TABLE IF NOT EXISTS run_integrations (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        branch text NOT NULL,
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        integrated_commit text NOT NULL,
        already_integrated boolean NOT NULL DEFAULT false,
        validation_run_id uuid REFERENCES runs(id) ON DELETE SET NULL,
        operation_id uuid REFERENCES operations(id) ON DELETE SET NULL,
        actor jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'integrated',
        cleanup jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_integrations_project_idx
        ON run_integrations(project_id, created_at);

      CREATE TABLE IF NOT EXISTS run_integration_intents (
        operation_id uuid PRIMARY KEY,
        run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        branch text NOT NULL,
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        status text NOT NULL DEFAULT 'pending',
        workspace_path text,
        workspace_owned boolean NOT NULL DEFAULT false,
        cleanup_status text NOT NULL DEFAULT 'not-required',
        cleanup_actions jsonb NOT NULL DEFAULT '[]'::jsonb,
        actor jsonb NOT NULL DEFAULT '{}'::jsonb,
        error text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_integration_intents_status_idx
        ON run_integration_intents(status, updated_at);
      CREATE INDEX IF NOT EXISTS run_integration_intents_run_idx
        ON run_integration_intents(run_id, created_at DESC);

      CREATE TABLE IF NOT EXISTS run_environment_publications (
        id uuid PRIMARY KEY,
        run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        environment text NOT NULL,
        base_ref text NOT NULL DEFAULT '',
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        operation_id uuid REFERENCES operations(id) ON DELETE SET NULL,
        actor jsonb NOT NULL DEFAULT '{}'::jsonb,
        status text NOT NULL DEFAULT 'published',
        proof_ids jsonb NOT NULL DEFAULT '[]'::jsonb,
        evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
        cleanup jsonb NOT NULL DEFAULT '{}'::jsonb,
        created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_environment_publications_project_idx
        ON run_environment_publications(project_id, created_at);

      CREATE TABLE IF NOT EXISTS visual_reviews (
        id uuid PRIMARY KEY,
        review_run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        source_run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        status text NOT NULL DEFAULT 'scheduled',
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        reviewer jsonb,
        references_data jsonb NOT NULL DEFAULT '[]'::jsonb,
        captures jsonb NOT NULL DEFAULT '[]'::jsonb,
        checks jsonb NOT NULL DEFAULT '[]'::jsonb,
        verdict text,
        findings jsonb NOT NULL DEFAULT '[]'::jsonb,
        binding_checksum text,
        artifact_checksum text,
        rejection_reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
        failure jsonb,
        validity text NOT NULL DEFAULT 'current',
        stale_reason text,
        stale_details jsonb NOT NULL DEFAULT '{}'::jsonb,
        invalidated_at timestamptz,
        invalidated_by_commit text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE visual_reviews ADD COLUMN IF NOT EXISTS validity text NOT NULL DEFAULT 'current';
      ALTER TABLE visual_reviews ADD COLUMN IF NOT EXISTS stale_reason text;
      ALTER TABLE visual_reviews ADD COLUMN IF NOT EXISTS stale_details jsonb NOT NULL DEFAULT '{}'::jsonb;
      ALTER TABLE visual_reviews ADD COLUMN IF NOT EXISTS invalidated_at timestamptz;
      ALTER TABLE visual_reviews ADD COLUMN IF NOT EXISTS invalidated_by_commit text;
      CREATE INDEX IF NOT EXISTS visual_reviews_project_idx
        ON visual_reviews(project_id, created_at);
      CREATE INDEX IF NOT EXISTS visual_reviews_source_idx
        ON visual_reviews(source_run_id, created_at DESC, id DESC);
      CREATE INDEX IF NOT EXISTS visual_reviews_project_validity_idx
        ON visual_reviews(project_id, validity);

      CREATE TABLE IF NOT EXISTS run_queues (
        project_id text NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
        task text NOT NULL,
        status text NOT NULL,
        count integer NOT NULL DEFAULT 0,
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (project_id, task, status)
      );
      CREATE INDEX IF NOT EXISTS run_queues_project_idx
        ON run_queues(project_id);

      CREATE TABLE IF NOT EXISTS queue_regimes (
        project_id text PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
        regime text NOT NULL DEFAULT 'open',
        implementation_paused boolean NOT NULL DEFAULT false,
        threshold integer NOT NULL DEFAULT 2,
        review_queue_length integer NOT NULL DEFAULT 0,
        review_queue_by_task jsonb NOT NULL DEFAULT '{}'::jsonb,
        paused_tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
        source text NOT NULL DEFAULT 'threshold',
        reason text NOT NULL DEFAULT '',
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE IF NOT EXISTS run_reworks (
        id uuid PRIMARY KEY,
        review_run_id uuid NOT NULL UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        source_run_id uuid NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
        rework_run_id uuid UNIQUE REFERENCES runs(id) ON DELETE CASCADE,
        project_id text NOT NULL REFERENCES projects(id),
        status text NOT NULL DEFAULT 'scheduled',
        attempt integer NOT NULL,
        max_attempts integer NOT NULL,
        base_ref text NOT NULL,
        base_commit text NOT NULL,
        evaluated_commit text NOT NULL,
        findings jsonb NOT NULL DEFAULT '[]'::jsonb,
        branch_owner_run_id uuid NOT NULL REFERENCES runs(id),
        commit_sha text,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS run_reworks_project_idx
        ON run_reworks(project_id, created_at);
      CREATE INDEX IF NOT EXISTS run_reworks_status_idx
        ON run_reworks(status, updated_at);
      UPDATE run_reviews rr
        SET branch_owner_run_id = COALESCE(
          (SELECT rw.branch_owner_run_id FROM run_reworks rw
           WHERE rw.rework_run_id = rr.source_run_id),
          rr.source_run_id
        )
        WHERE rr.branch_owner_run_id IS NULL;
      ALTER TABLE run_publications ADD COLUMN IF NOT EXISTS branch_owner_run_id uuid;
      UPDATE run_publications SET branch_owner_run_id = run_id WHERE branch_owner_run_id IS NULL;
      DO $$
      BEGIN
        IF EXISTS (
          SELECT 1 FROM pg_class
          WHERE relname = 'run_publications_repository_branch_idx'
            AND relkind = 'i'
        ) THEN
          DROP INDEX run_publications_repository_branch_idx;
        END IF;
      END
      $$;
      CREATE UNIQUE INDEX IF NOT EXISTS run_publications_owner_branch_idx
        ON run_publications(repository, branch)
        WHERE repository IS NOT NULL AND branch_owner_run_id = run_id;

      CREATE TABLE IF NOT EXISTS retention_cleanups (
        id uuid PRIMARY KEY,
        item_kind text NOT NULL,
        item_id text NOT NULL,
        project_id text REFERENCES projects(id) ON DELETE SET NULL,
        run_id uuid,
        runner_id text,
        reason text NOT NULL,
        freed_bytes bigint NOT NULL DEFAULT 0,
        details jsonb NOT NULL DEFAULT '{}'::jsonb,
        cleaned_at timestamptz NOT NULL DEFAULT now()
      );
      ALTER TABLE retention_cleanups
        DROP CONSTRAINT IF EXISTS retention_cleanups_item_kind_item_id_key;
      CREATE UNIQUE INDEX IF NOT EXISTS retention_cleanups_scope_idx
        ON retention_cleanups(item_kind, item_id, COALESCE(runner_id, ''));
      CREATE INDEX IF NOT EXISTS retention_cleanups_project_idx
        ON retention_cleanups(project_id, cleaned_at DESC);
      CREATE TABLE IF NOT EXISTS retention_local_items (
        runner_id text NOT NULL,
        item_id text NOT NULL,
        item_kind text NOT NULL,
        project_id text,
        run_id uuid,
        owner text NOT NULL DEFAULT 'factory',
        shared boolean NOT NULL DEFAULT false,
        status text NOT NULL,
        expired boolean NOT NULL DEFAULT false,
        protected boolean NOT NULL DEFAULT false,
        approximate_bytes bigint NOT NULL DEFAULT 0,
        freed_bytes bigint NOT NULL DEFAULT 0,
        ttl_seconds double precision,
        age_seconds double precision,
        item_created_at timestamptz,
        reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
        reported_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (runner_id, item_id)
      );
      CREATE INDEX IF NOT EXISTS retention_local_items_project_idx
        ON retention_local_items(project_id);
    `);
  await pool.query(ACCESS_TOKEN_SCHEMA);
  await pool.query(WORK_GRAPH_SCHEMA);
  await pool.query(SPEC_SCHEMA);
  await pool.query(PRICE_SCHEMA);
  await pool.query(CI_EXPERIMENT_SCHEMA);
  await pool.query(VAULT_SCHEMA);
  await pool.query(SETTINGS_SCHEMA);
  await pool.query(QA_SCHEMA);
  await pool.query(DISPATCHER_SCHEMA);
  await pool.query(CHOICE_SCHEMA);
}
