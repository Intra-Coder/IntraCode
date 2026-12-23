import {
  DECISION_OBSERVATION_MODE,
  isPlainObject,
  parseDecisionObservationConfig,
  validateApprovedReference,
  validateAutonomyPolicy,
  validateCapacityReservationTtlPolicy,
  validateMissionInput,
  validateQueuePriorityPolicy,
  validateReassignmentPolicy,
  validateResourceTtlPolicy,
  validateRetentionPolicy,
  validateReworkPolicy,
  validateSelectionDecisionPolicy,
  parseBrowsePolicy,
  parseSkillPolicy,
  validateSelectionPolicy,
  validateSelfMaintenancePolicy,
} from "@software-factory/core";
import { validateGitHubProjectConfig } from "@software-factory/github";
import { StoreError } from "@software-factory/store";
import { recordApprovedReferenceRejectedEvent } from "../approved-reference";
import { json } from "../http";
import { executeProjectPromotionRefusal } from "../integration-execution";
import { executeImplementationPauseOperation } from "../operations";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { runReconcile } from "../reconcile";
import { listProjectProofs } from "../run-views";
import { aggregateUsageRecords, summarizeUsageRecords } from "../usage";
import { ensureProjectIntegrationValidations } from "../validations";
import { decodeVisualEvidenceBase64 } from "../visual-evidence";

export async function handleProjectRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, evaluationKnownSecrets, env, observeBase, baseAttempts } = ctx;
  const { request, url, path } = call;

  if (path === "/api/projects" && request.method === "GET") {
    return json(await store.listProjects());
  }
  if (path === "/api/projects" && request.method === "POST") {
    const body = (await request.json()) as {
      id: string;
      name: string;
      repoPath: string;
      gitRemote: string;
      baseBranch?: string;
      policy?: Record<string, unknown>;
      github?: unknown;
    };
    if (
      !Number.isInteger(body.policy?.autonomy) ||
      !Array.isArray(body.policy?.allowedModels)
    )
      return json({ error: "autonomy and allowedModels required" }, 400);
    if (
      body.policy &&
      Object.prototype.hasOwnProperty.call(body.policy, "decisionObservation")
    ) {
      return json(
        {
          error:
            "decisionObservation must be configured via /api/projects/:id/decision-observation",
        },
        400,
      );
    }
    if (
      body.policy &&
      Object.prototype.hasOwnProperty.call(body.policy, "decisionActivation")
    ) {
      return json(
        {
          error:
            "decisionActivation must be configured via /api/projects/:id/decision-activation",
        },
        400,
      );
    }
    let github: Record<string, unknown> | undefined;
    if (body.github !== undefined) {
      const validation = validateGitHubProjectConfig(body.github);
      if (!validation.ok) return json({ error: validation.error }, 400);
      github = validation.config as unknown as Record<string, unknown>;
    }
    const autonomyErrors = validateAutonomyPolicy(body.policy ?? {});
    if (autonomyErrors.length)
      return json({ error: autonomyErrors.join("; ") }, 400);
    const ttlErrors = validateResourceTtlPolicy(body.policy ?? {});
    if (ttlErrors.length) return json({ error: ttlErrors.join("; ") }, 400);
    const selectionErrors = validateSelectionPolicy(body.policy ?? {});
    if (selectionErrors.length)
      return json({ error: selectionErrors.join("; ") }, 400);
    const browse = parseBrowsePolicy(body.policy ?? {});
    if (!browse.ok) return json({ error: browse.errors.join("; ") }, 400);
    const skills = parseSkillPolicy(body.policy ?? {});
    if (!skills.ok) return json({ error: skills.errors.join("; ") }, 400);
    const selectionDecisionErrors = validateSelectionDecisionPolicy(
      body.policy ?? {},
    );
    if (selectionDecisionErrors.length)
      return json({ error: selectionDecisionErrors.join("; ") }, 400);
    const capacityTtlErrors = validateCapacityReservationTtlPolicy(
      body.policy ?? {},
    );
    if (capacityTtlErrors.length)
      return json({ error: capacityTtlErrors.join("; ") }, 400);
    const reassignmentErrors = validateReassignmentPolicy(body.policy ?? {});
    if (reassignmentErrors.length)
      return json({ error: reassignmentErrors.join("; ") }, 400);
    const queuePriorityErrors = validateQueuePriorityPolicy(body.policy ?? {});
    if (queuePriorityErrors.length)
      return json({ error: queuePriorityErrors.join("; ") }, 400);
    const reworkErrors = validateReworkPolicy(body.policy ?? {});
    if (reworkErrors.length)
      return json({ error: reworkErrors.join("; ") }, 400);
    const retentionErrors = validateRetentionPolicy(body.policy ?? {});
    if (retentionErrors.length)
      return json({ error: retentionErrors.join("; ") }, 400);
    const selfMaintenanceErrors = validateSelfMaintenancePolicy(
      body.policy ?? {},
    );
    if (selfMaintenanceErrors.length)
      return json({ error: selfMaintenanceErrors.join("; ") }, 400);
    const project = await store.upsertProject({
      ...body,
      baseBranch: body.baseBranch ?? "dev",
      github,
    });
    await store.addEvent(null, "project.upserted", {
      projectId: project.id,
    });
    return json(project, 201);
  }

  if (path === "/api/missions" && request.method === "GET") {
    const projectId = url.searchParams.get("projectId")?.trim() || undefined;
    return json(await store.listMissions({ projectId }));
  }
  if (path === "/api/missions" && request.method === "POST") {
    const body = (await request.json()) as unknown;
    const validation = validateMissionInput(body, evaluationKnownSecrets);
    if (!validation.ok) {
      return json({ error: validation.errors.join("; ") }, 400);
    }
    const draft = validation.value;
    const id = draft.id ?? crypto.randomUUID();
    if (typeof store.getProject === "function") {
      const project = await store.getProject(draft.projectId);
      if (!project) return json({ error: "project not found" }, 400);
    }
    if (
      typeof store.getMission === "function" &&
      (await store.getMission(id))
    ) {
      return json({ error: "mission already exists" }, 409);
    }
    try {
      const mission = await store.createMission({
        id,
        projectId: draft.projectId,
        name: draft.name,
        scope: draft.scope,
      });
      return json(mission, 201);
    } catch (error) {
      if (error instanceof StoreError) {
        if (error.code === "mission-exists")
          return json({ error: "mission already exists" }, 409);
        if (
          error.code === "project-not-found" ||
          error.code === "mission-invalid"
        )
          return json({ error: error.message }, 400);
      }
      throw error;
    }
  }
  const missionMatch = path.match(/^\/api\/missions\/([^/]+)$/);
  if (missionMatch && request.method === "GET") {
    const mission = await store.getMission(
      decodeURIComponent(missionMatch[1]!),
    );
    if (!mission) return json({ error: "mission not found" }, 404);
    const runs = await store.listRuns({
      limit: 200,
      missionId: mission.id,
    });
    const usage =
      typeof store.listAttemptUsage === "function"
        ? await store.listAttemptUsage({
            missionId: mission.id,
            limit: 10000,
            latest: true,
          })
        : [];
    return json({
      ...mission,
      runs: runs.filter((run) => run.missionId === mission.id),
      usage,
      usageSummary: summarizeUsageRecords(usage),
      usageAggregates: aggregateUsageRecords(usage),
    });
  }

  const projectPromotionMatch = path.match(
    /^\/api\/projects\/([^/]+)\/(promotion|promote-dev-to-main)$/,
  );
  if (projectPromotionMatch && request.method === "POST") {
    let body: unknown = {};
    try {
      body = await request.json();
    } catch {
      body = {};
    }
    const result = await executeProjectPromotionRefusal(ctx, {
      body: isPlainObject(body) ? body : {},
      projectId: decodeURIComponent(projectPromotionMatch[1]!),
      defaultSurface: "api",
    });
    return json(result.body, result.status);
  }

  const projectImplementationPauseMatch = path.match(
    /^\/api\/projects\/([^/]+)\/(pause-implementations|resume-implementations|implementations\/(?:pause|resume))$/,
  );
  if (projectImplementationPauseMatch && request.method === "POST") {
    const body = (await request.json()) as Record<string, unknown>;
    const suffix = projectImplementationPauseMatch[2] ?? "";
    const forcedKind = suffix.includes("resume")
      ? "resume-implementations"
      : "pause-implementations";
    const result = await executeImplementationPauseOperation({
      store,
      env,
      body: {
        ...(isPlainObject(body) ? body : {}),
        projectId: decodeURIComponent(projectImplementationPauseMatch[1]!),
      },
      defaultSurface: "api",
      forcedKind,
      knownSecrets: evaluationKnownSecrets,
    });
    return json(result.body, result.status);
  }

  const projectProofsMatch = path.match(/^\/api\/projects\/([^/]+)\/proofs$/);
  if (projectProofsMatch && request.method === "GET") {
    const existing = await store.getProject(projectProofsMatch[1]);
    if (!existing) return json({ error: "project not found" }, 404);
    await runReconcile(ctx, "project-proofs");
    const project = (await store.getProject(existing.id)) ?? existing;
    const proofs = await listProjectProofs(ctx, project.id);
    return json({
      projectId: project.id,
      base: project.baseSnapshot ?? null,
      proofs,
    });
  }

  const projectBaseCheckMatch = path.match(
    /^\/api\/projects\/([^/]+)\/base\/check$/,
  );
  if (projectBaseCheckMatch && request.method === "POST") {
    const project = await store.getProject(projectBaseCheckMatch[1]);
    if (!project) return json({ error: "project not found" }, 404);
    if (typeof store.observeProjectBase !== "function")
      return json({ error: "project base observation unavailable" }, 409);
    let observed: { ref: string; commit: string } | null = null;
    try {
      observed = await observeBase(project);
    } catch {
      observed = null;
    }
    if (!observed) return json({ error: "project base unavailable" }, 409);
    const result = await store.observeProjectBase({
      projectId: project.id,
      ref: observed.ref,
      commit: observed.commit,
      previousCommit: project.baseSnapshot?.commit ?? null,
    });
    if (!result) return json({ error: "project not found" }, 404);
    baseAttempts.set(project.id, Date.now());
    if (result.changed) {
      try {
        await ensureProjectIntegrationValidations(store, project.id, {
          env,
          trigger: "base-advanced",
        });
      } catch {
        // Validation scheduling is retried idempotently on later reads.
      }
    }
    return json(result);
  }

  const projectObservationMatch = path.match(
    /^\/api\/projects\/([^/]+)\/decision-observation$/,
  );
  if (projectObservationMatch) {
    const projectId = decodeURIComponent(projectObservationMatch[1]!);
    const project = await store.getProject(projectId);
    if (!project) return json({ error: "project not found" }, 404);
    if (request.method === "GET") {
      const config = project.decisionObservation ?? null;
      if (!config) {
        return json({ projectId, enabled: false, config: null });
      }
      const definition = await store.getDecisionDefinition(
        config.definitionId,
        config.definitionVersion,
      );
      return json({
        projectId,
        enabled: true,
        config,
        definition: definition
          ? {
              definitionId: definition.definitionId,
              version: definition.version,
              hash: definition.hash,
            }
          : null,
      });
    }
    if (request.method === "DELETE") {
      const previous = project.decisionObservation ?? null;
      const updated =
        typeof store.clearProjectDecisionObservation === "function"
          ? await store.clearProjectDecisionObservation(projectId)
          : null;
      if (!updated) {
        return json(
          { error: "project observation configuration unavailable" },
          409,
        );
      }
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "decision-observation.disabled",
          {
            projectId,
            mode: DECISION_OBSERVATION_MODE,
            ...(previous
              ? {
                  definitionId: previous.definitionId,
                  definitionVersion: previous.definitionVersion,
                }
              : {}),
          },
          `decision-observation:${projectId}:disabled:${previous?.definitionId ?? "none"}:${previous?.definitionVersion ?? 0}`,
        );
      }
      return json({ projectId, enabled: false, config: null });
    }
    if (request.method === "POST") {
      const parsed = parseDecisionObservationConfig(await request.json(), {
        knownSecrets: evaluationKnownSecrets,
      });
      if (!parsed.ok) {
        return json(
          {
            error: `invalid decision observation config: ${parsed.errors.join("; ")}`,
            reasons: parsed.reasons,
            errors: parsed.errors,
          },
          400,
        );
      }
      const definition = await store.getDecisionDefinition(
        parsed.config.definitionId,
        parsed.config.definitionVersion,
      );
      if (!definition) {
        return json({ error: "decision definition not found" }, 404);
      }
      const updated =
        typeof store.setProjectDecisionObservation === "function"
          ? await store.setProjectDecisionObservation(projectId, parsed.config)
          : null;
      if (!updated) {
        return json(
          { error: "project observation configuration unavailable" },
          409,
        );
      }
      if (typeof store.addEvent === "function") {
        await store.addEvent(
          null,
          "decision-observation.configured",
          {
            projectId,
            mode: DECISION_OBSERVATION_MODE,
            definitionId: parsed.config.definitionId,
            definitionVersion: parsed.config.definitionVersion,
            definitionHash: definition.hash,
          },
          `decision-observation:${projectId}:${parsed.config.definitionId}:${parsed.config.definitionVersion}:configured`,
        );
      }
      return json({
        projectId,
        enabled: true,
        config: parsed.config,
        definition: {
          definitionId: definition.definitionId,
          version: definition.version,
          hash: definition.hash,
        },
      });
    }
  }
  const projectReferenceOriginalMatch = path.match(
    /^\/api\/projects\/([^/]+)\/references\/([^/]+)\/original$/,
  );
  if (projectReferenceOriginalMatch && request.method === "GET") {
    const project = await store.getProject(projectReferenceOriginalMatch[1]!);
    if (!project) return json({ error: "project not found" }, 404);
    const original =
      typeof store.getApprovedReferenceOriginal === "function"
        ? await store.getApprovedReferenceOriginal(
            projectReferenceOriginalMatch[2]!,
          )
        : null;
    if (!original || original.record.projectId !== project.id)
      return json({ error: "approved reference original not found" }, 404);
    return new Response(new Uint8Array(original.bytes), {
      status: 200,
      headers: {
        "content-type": original.record.format,
        "content-length": String(original.bytes.byteLength),
        "x-content-sha256": original.record.checksum,
        "cache-control": "no-store",
      },
    });
  }
  const projectReferenceMatch = path.match(
    /^\/api\/projects\/([^/]+)\/references\/([^/]+)$/,
  );
  if (projectReferenceMatch && request.method === "GET") {
    const project = await store.getProject(projectReferenceMatch[1]!);
    if (!project) return json({ error: "project not found" }, 404);
    const record =
      typeof store.getApprovedReference === "function"
        ? await store.getApprovedReference(projectReferenceMatch[2]!)
        : null;
    if (!record || record.projectId !== project.id)
      return json({ error: "approved reference not found" }, 404);
    return json(record);
  }
  const projectReferencesMatch = path.match(
    /^\/api\/projects\/([^/]+)\/references$/,
  );
  if (projectReferencesMatch && request.method === "GET") {
    const project = await store.getProject(projectReferencesMatch[1]!);
    if (!project) return json({ error: "project not found" }, 404);
    const positiveIntQuery = (name: string): number | undefined | null => {
      const raw = url.searchParams.get(name);
      if (raw === null || raw === "") return undefined;
      const value = Number(raw);
      return Number.isSafeInteger(value) && value > 0 ? value : null;
    };
    const viewportWidth = positiveIntQuery("viewportWidth");
    const viewportHeight = positiveIntQuery("viewportHeight");
    if (viewportWidth === null || viewportHeight === null)
      return json(
        { error: "viewportWidth and viewportHeight must be positive integers" },
        400,
      );
    const records =
      typeof store.listApprovedReferences === "function"
        ? await store.listApprovedReferences({
            projectId: project.id,
            scenario: url.searchParams.get("scenario") ?? undefined,
            deviceName:
              url.searchParams.get("device") ??
              url.searchParams.get("deviceName") ??
              undefined,
            viewportWidth,
            viewportHeight,
          })
        : [];
    return json(records);
  }
  if (projectReferencesMatch && request.method === "POST") {
    const projectId = projectReferencesMatch[1]!;
    const project = await store.getProject(projectId);
    if (!project) return json({ error: "project not found" }, 404);
    let body: Record<string, unknown>;
    try {
      const parsedBody = await request.json();
      if (!isPlainObject(parsedBody))
        return json(
          { error: "approved reference body must be an object" },
          400,
        );
      body = parsedBody;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const bytes = decodeVisualEvidenceBase64(body.contentBase64);
    if (!bytes)
      return json(
        { error: "contentBase64 must be valid base64 image bytes" },
        400,
      );
    const validation = validateApprovedReference(
      { metadata: body.metadata, bytes },
      {
        expectedProjectId: project.id,
        knownSecrets: [env.FACTORY_GITHUB_TOKEN],
      },
    );
    if (!validation.ok) {
      await recordApprovedReferenceRejectedEvent(store, {
        projectId: project.id,
        reasons: validation.reasons,
      });
      return json(
        { error: validation.error, reasons: validation.reasons },
        422,
      );
    }
    try {
      const record =
        typeof store.recordApprovedReference === "function"
          ? await store.recordApprovedReference({
              projectId: project.id,
              metadata: validation.metadata,
              bytes,
            })
          : null;
      if (!record)
        return json({ error: "approved reference storage unavailable" }, 500);
      return json(record, 201);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : null;
      if (code === "approved-reference-rejected")
        return json({ error: "approved reference rejected" }, 409);
      if (code === "project-not-found")
        return json({ error: "project not found" }, 404);
      throw error;
    }
  }

  return null;
}
