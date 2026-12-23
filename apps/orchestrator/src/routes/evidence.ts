import {
  containsSensitiveText,
  isPlainObject,
  validateVisualEvidence,
  VISUAL_EVIDENCE_THUMBNAIL_KIND,
  type VisualEvidenceRefusalReason,
} from "@software-factory/core";
import { authorizeContextDelivery, inspectRunContext } from "../context";
import { json } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";
import { reconcileWithBlockedComments } from "../reconcile";
import { fencingErrorResponse } from "../run-authority";
import {
  checkVisualEvidenceAgainstRunContract,
  decodeVisualEvidenceBase64,
  generateVisualEvidenceThumbnail,
  recordVisualEvidenceRejectedEvent,
  resolveRunCaptureContract,
  resolveRunVisualEvidenceBinding,
} from "../visual-evidence";

export async function handleEvidenceRoutes(
  ctx: OrchestratorContext,
  call: RouteCall,
): Promise<Response | null> {
  const { store, env, evaluationKnownSecrets } = ctx;
  const { request, url, path } = call;

  const visualThumbnailMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-evidence\/([^/]+)\/thumbnail$/,
  );
  if (visualThumbnailMatch && request.method === "GET") {
    const runId = visualThumbnailMatch[1]!;
    const evidenceId = visualThumbnailMatch[2]!;
    const original =
      typeof store.getVisualEvidenceOriginal === "function"
        ? await store.getVisualEvidenceOriginal(runId, evidenceId)
        : null;
    if (!original)
      return json({ error: "visual evidence original not found" }, 404);
    let content =
      typeof store.getVisualEvidenceDerivativeContent === "function"
        ? await store.getVisualEvidenceDerivativeContent(
            runId,
            evidenceId,
            VISUAL_EVIDENCE_THUMBNAIL_KIND,
          )
        : null;
    if (!content) {
      let generated;
      try {
        generated = await generateVisualEvidenceThumbnail(
          original.bytes,
          original.record.checksum,
        );
      } catch {
        return json(
          {
            error: "visual evidence thumbnail unavailable",
            reason: "thumbnail-generation-failed",
          },
          422,
        );
      }
      try {
        if (typeof store.recordVisualEvidenceDerivative === "function") {
          const record = await store.recordVisualEvidenceDerivative({
            runId,
            evidenceId,
            metadata: generated.metadata,
            bytes: generated.bytes,
          });
          content = { record, bytes: generated.bytes };
        } else {
          content = {
            record: {
              id: `thumbnail:${evidenceId}`,
              evidenceId,
              runId,
              projectId: original.record.projectId,
              createdAt: new Date().toISOString(),
              ...generated.metadata,
            },
            bytes: generated.bytes,
          };
        }
      } catch (error) {
        const code =
          error && typeof error === "object" && "code" in error
            ? (error as { code?: unknown }).code
            : null;
        if (code === "visual-evidence-derivative-rejected")
          return json({ error: "visual evidence thumbnail rejected" }, 409);
        throw error;
      }
    }
    const record = content.record;
    const thumbnailBytes = content.bytes;
    return new Response(new Uint8Array(thumbnailBytes), {
      status: 200,
      headers: {
        "content-type": record.format,
        "content-length": String(thumbnailBytes.byteLength),
        "x-content-sha256": record.checksum,
        "x-visual-evidence-role": record.role,
        "x-visual-evidence-kind": record.kind,
        "x-visual-evidence-original": "false",
        "x-visual-evidence-derived-from": record.derivedFrom,
        "x-visual-evidence-width": String(record.width),
        "x-visual-evidence-height": String(record.height),
        "x-visual-evidence-evidence-id": record.evidenceId,
        "cache-control": "no-store",
      },
    });
  }
  const visualOriginalMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-evidence\/([^/]+)\/original$/,
  );
  if (visualOriginalMatch && request.method === "GET") {
    const original =
      typeof store.getVisualEvidenceOriginal === "function"
        ? await store.getVisualEvidenceOriginal(
            visualOriginalMatch[1]!,
            visualOriginalMatch[2]!,
          )
        : null;
    if (!original)
      return json({ error: "visual evidence original not found" }, 404);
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
  const visualBatchMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-evidence\/batch$/,
  );
  if (visualBatchMatch && request.method === "POST") {
    const runId = visualBatchMatch[1]!;
    let body: Record<string, unknown>;
    try {
      const parsedBody = await request.json();
      if (!isPlainObject(parsedBody))
        return json(
          { error: "visual evidence batch body must be an object" },
          400,
        );
      body = parsedBody;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const runnerId =
      typeof body.runnerId === "string" && body.runnerId.trim().length > 0
        ? body.runnerId.trim()
        : null;
    if (!runnerId) return json({ error: "runnerId is required" }, 400);
    const run = await store.getRun(runId);
    if (!run) return json({ error: "run not found" }, 404);
    const rawCaptures = Array.isArray(body.captures) ? body.captures : null;
    if (!rawCaptures || rawCaptures.length === 0)
      return json({ error: "captures must be a non-empty array" }, 400);
    const captures: Array<{ metadata: unknown; bytes: Buffer }> = [];
    for (const raw of rawCaptures) {
      if (!isPlainObject(raw))
        return json(
          {
            error:
              "each capture must be an object with metadata and contentBase64",
          },
          400,
        );
      const bytes = decodeVisualEvidenceBase64(raw.contentBase64);
      if (!bytes)
        return json(
          { error: "contentBase64 must be valid base64 image bytes" },
          400,
        );
      captures.push({ metadata: raw.metadata, bytes });
    }
    let fencingToken = 0;
    if (typeof store.verifyFencingToken === "function") {
      const auth = await store.verifyFencingToken(runId, body.fencingToken, {
        operation: "artifact",
        runnerId,
      });
      if (!auth.ok) {
        if (auth.status === 404)
          return json(
            {
              error:
                "visual evidence rejected: run not active or authority expired",
            },
            409,
          );
        return fencingErrorResponse(auth);
      }
      fencingToken = auth.fencingToken;
    } else if (typeof body.fencingToken === "number") {
      fencingToken = body.fencingToken;
    }
    const expected = await resolveRunVisualEvidenceBinding(store, run);
    const captureContract = resolveRunCaptureContract(run);
    const knownSecrets = [env.FACTORY_GITHUB_TOKEN];
    const reasons: string[] = [];
    const addReason = (reason: string) => {
      if (!reasons.includes(reason)) reasons.push(reason);
    };
    const validatedCaptures: Array<{
      metadata: import("@software-factory/core").VisualEvidenceMetadata;
      bytes: Buffer;
    }> = [];
    for (const capture of captures) {
      if (!expected) {
        const structural = validateVisualEvidence(
          { metadata: capture.metadata, bytes: capture.bytes },
          { knownSecrets },
        );
        if (!structural.ok)
          for (const reason of structural.reasons) addReason(reason);
        else addReason("binding-mismatch");
        continue;
      }
      const validation = validateVisualEvidence(
        { metadata: capture.metadata, bytes: capture.bytes },
        { expected, knownSecrets },
      );
      if (!validation.ok) {
        for (const reason of validation.reasons) addReason(reason);
        continue;
      }
      const contractMatch = checkVisualEvidenceAgainstRunContract(
        validation.metadata,
        captureContract,
      );
      if (!contractMatch.ok) {
        for (const reason of contractMatch.reasons) addReason(reason);
        continue;
      }
      validatedCaptures.push({
        metadata: validation.metadata,
        bytes: capture.bytes,
      });
    }
    if (reasons.length > 0 || validatedCaptures.length !== captures.length) {
      const finalReasons = reasons.length > 0 ? reasons : ["binding-mismatch"];
      await recordVisualEvidenceRejectedEvent(store, {
        runId,
        reasons: finalReasons as VisualEvidenceRefusalReason[],
        runnerId,
      });
      return json(
        {
          error: `invalid visual evidence: ${finalReasons.join(", ")}`,
          reasons: finalReasons,
        },
        422,
      );
    }
    try {
      const records =
        typeof store.recordVisualEvidenceBatch === "function"
          ? await store.recordVisualEvidenceBatch({
              runId,
              runnerId,
              fencingToken,
              captures: validatedCaptures,
            })
          : null;
      if (!records)
        return json({ error: "visual evidence storage unavailable" }, 500);
      return json({ records }, 201);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : null;
      if (code === "visual-evidence-rejected")
        return json(
          {
            error:
              "visual evidence rejected: run not active or authority expired",
          },
          409,
        );
      throw error;
    }
  }
  const visualMetadataMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-evidence\/([^/]+)$/,
  );
  if (visualMetadataMatch && request.method === "GET") {
    const record =
      typeof store.getVisualEvidence === "function"
        ? await store.getVisualEvidence(
            visualMetadataMatch[1]!,
            visualMetadataMatch[2]!,
          )
        : null;
    return record
      ? json(record)
      : json({ error: "visual evidence not found" }, 404);
  }
  const visualCollectionMatch = path.match(
    /^\/api\/runs\/([^/]+)\/visual-evidence$/,
  );
  if (visualCollectionMatch && request.method === "GET") {
    const run = await store.getRun(visualCollectionMatch[1]!);
    if (!run) return json({ error: "run not found" }, 404);
    const records =
      typeof store.listVisualEvidence === "function"
        ? await store.listVisualEvidence(run.id)
        : [];
    return json(records);
  }
  if (visualCollectionMatch && request.method === "POST") {
    const runId = visualCollectionMatch[1]!;
    let body: Record<string, unknown>;
    try {
      const parsedBody = await request.json();
      if (!isPlainObject(parsedBody))
        return json({ error: "visual evidence body must be an object" }, 400);
      body = parsedBody;
    } catch {
      return json({ error: "invalid JSON body" }, 400);
    }
    const runnerId =
      typeof body.runnerId === "string" && body.runnerId.trim().length > 0
        ? body.runnerId.trim()
        : null;
    if (!runnerId) return json({ error: "runnerId is required" }, 400);
    const run = await store.getRun(runId);
    if (!run) return json({ error: "run not found" }, 404);
    let fencingToken = 0;
    if (typeof store.verifyFencingToken === "function") {
      const auth = await store.verifyFencingToken(runId, body.fencingToken, {
        operation: "artifact",
        runnerId,
      });
      if (!auth.ok) {
        if (auth.status === 404)
          return json(
            {
              error:
                "visual evidence rejected: run not active or authority expired",
            },
            409,
          );
        return fencingErrorResponse(auth);
      }
      fencingToken = auth.fencingToken;
    } else if (typeof body.fencingToken === "number") {
      fencingToken = body.fencingToken;
    }
    const bytes = decodeVisualEvidenceBase64(body.contentBase64);
    if (!bytes)
      return json(
        { error: "contentBase64 must be valid base64 image bytes" },
        400,
      );
    const reject = async (
      reasons: readonly VisualEvidenceRefusalReason[],
      error: string,
    ) => {
      await recordVisualEvidenceRejectedEvent(store, {
        runId,
        reasons,
        runnerId,
      });
      return json({ error, reasons: [...reasons] }, 422);
    };
    const expected = await resolveRunVisualEvidenceBinding(store, run);
    const knownSecrets = [env.FACTORY_GITHUB_TOKEN];
    if (!expected) {
      const structural = validateVisualEvidence(
        { metadata: body.metadata, bytes },
        { knownSecrets },
      );
      if (!structural.ok) return reject(structural.reasons, structural.error);
      return reject(
        ["binding-mismatch"],
        "invalid visual evidence: binding-mismatch",
      );
    }
    const validation = validateVisualEvidence(
      { metadata: body.metadata, bytes },
      { expected, knownSecrets },
    );
    if (!validation.ok) return reject(validation.reasons, validation.error);
    const captureContractMatch = checkVisualEvidenceAgainstRunContract(
      validation.metadata,
      resolveRunCaptureContract(run),
    );
    if (!captureContractMatch.ok)
      return reject(captureContractMatch.reasons, captureContractMatch.error);
    try {
      const record =
        typeof store.recordVisualEvidence === "function"
          ? await store.recordVisualEvidence({
              runId,
              runnerId,
              fencingToken,
              metadata: validation.metadata,
              bytes,
            })
          : null;
      if (!record)
        return json({ error: "visual evidence storage unavailable" }, 500);
      return json(record, 201);
    } catch (error) {
      const code =
        error && typeof error === "object" && "code" in error
          ? (error as { code?: unknown }).code
          : null;
      if (code === "visual-evidence-rejected")
        return json(
          {
            error:
              "visual evidence rejected: run not active or authority expired",
          },
          409,
        );
      throw error;
    }
  }

  const read = path.match(
    /^\/api\/runs\/([^/]+)\/artifacts\/(report|run-summary|decomposition|code-delivery|review|visual-review|integration-validation|run-context|ratchet-selection)$/,
  );
  if (read && request.method === "GET") {
    if (read[2] === "run-context") {
      const run = await store.getRun(read[1]);
      if (!run) return json({ error: "run not found" }, 404);
      if (
        authorizeContextDelivery(run, url.searchParams.get("runnerId")) !== null
      )
        return json(
          { error: "run context restricted to assigned runner" },
          403,
        );
      const envelope = await inspectRunContext(store, run, { env });
      if (!envelope.available || !envelope.content || !envelope.checksum)
        return json({ error: "no verified content" }, 404);
      return json({
        content: envelope.content,
        checksum: envelope.checksum,
      });
    }
    const artifact = await store.recover(read[1], read[2]);
    return artifact
      ? json(artifact)
      : json({ error: "no verified content" }, 404);
  }
  const artifactMatch = path.match(/^\/api\/runs\/([^/]+)\/artifacts$/);
  if (artifactMatch && request.method === "POST") {
    const body = (await request.json()) as {
      kind: string;
      content: string;
      runnerId: string;
      fencingToken?: unknown;
      path: string;
      checksum?: string;
      metadata?: Record<string, unknown>;
    };
    if (body.kind === "run-context") {
      return json({ error: "run-context is orchestrator-managed" }, 400);
    }
    if (
      typeof body.content !== "string" ||
      containsSensitiveText(body.content, evaluationKnownSecrets)
    ) {
      return json({ error: "artifact contains secret" }, 400);
    }
    if (typeof store.verifyFencingToken !== "function") {
      await reconcileWithBlockedComments(ctx, "artifact");
      const artifact = await store.addArtifact({
        ...body,
        fencingToken: 0,
        runId: artifactMatch[1],
      });
      return json(artifact, 201);
    }
    const fencingAuth = await store.verifyFencingToken(
      artifactMatch[1],
      body.fencingToken,
      { operation: "artifact", runnerId: body.runnerId },
    );
    if (!fencingAuth.ok) {
      if (fencingAuth.status === 404)
        return json(
          {
            error:
              "artifact rejected: run not active, checksum invalid or shared resource reservation expired",
          },
          409,
        );
      return fencingErrorResponse(fencingAuth);
    }
    await reconcileWithBlockedComments(ctx, "artifact");
    try {
      const artifact = await store.addArtifact({
        ...body,
        fencingToken: fencingAuth.fencingToken,
        runId: artifactMatch[1],
      });
      return json(artifact, 201);
    } catch (error) {
      if (
        error instanceof Error &&
        (error.message === "artifact rejected" ||
          ("code" in error && error.code === "artifact-rejected"))
      ) {
        const fenceAfter = await store.verifyFencingToken(
          artifactMatch[1],
          body.fencingToken,
          { operation: "artifact", runnerId: body.runnerId },
        );
        if (!fenceAfter.ok) {
          if (fenceAfter.status === 404)
            return json(
              {
                error:
                  "artifact rejected: run not active, checksum invalid or shared resource reservation expired",
              },
              409,
            );
          return fencingErrorResponse(fenceAfter);
        }
        return json(
          {
            error:
              "artifact rejected: run not active, checksum invalid or shared resource reservation expired",
          },
          409,
        );
      }
      throw error;
    }
  }

  return null;
}
