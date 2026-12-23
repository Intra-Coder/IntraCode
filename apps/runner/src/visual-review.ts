import { createHash } from "node:crypto";
import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  VISUAL_REVIEW_REQUIRED_CHECKS,
  createVisualReviewArtifact,
  isPlainObject,
  parseVisualReviewArtifact,
  redactVisualReviewFindings,
  summarizeVisualReview,
  validateApprovedReference,
  validateReviewDecision,
  validateVisualCaptureContract,
  validateVisualEvidence,
  validateVisualEvidenceAgainstContract,
  validateVisualReviewArtifact,
  validateVisualReviewDecision,
  type ApprovedReferenceFormat,
  type ApprovedReferenceSourceKind,
  type ReviewDecision,
  type ReviewIdentity,
  type VisualCaptureContract,
  type VisualReviewArtifact,
  type VisualReviewCapture,
  type VisualReviewCheck,
  type VisualReviewCheckKind,
  type VisualReviewDecision,
  type VisualReviewExpectedReference,
  type VisualReviewFinding,
  type VisualReviewReference,
  type VisualReviewSummary,
  type VisualEvidenceDevice,
  type VisualEvidenceFormat,
  type VisualEvidenceMetadata,
} from "@software-factory/core";
import { extractReviewOutputObject } from "./review";

export const VISUAL_REVIEW_DIRNAME = "visual-review";
export const VISUAL_REVIEW_CONTEXT_FILE = "context.json";

export interface VisualReviewContextReference {
  referenceId: string;
  referenceVersion: number;
  projectId?: string;
  scenario: string;
  device: VisualEvidenceDevice;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  format: ApprovedReferenceFormat;
  width: number;
  height: number;
  bytes?: number;
  checksum: string;
  createdAt?: string;
}

export interface VisualReviewContextEvidence extends VisualEvidenceMetadata {
  id: string;
}

export interface VisualReviewContext {
  sourceRunId: string;
  projectId: string;
  captureContract: VisualCaptureContract;
  references: VisualReviewContextReference[];
  evidence: VisualReviewContextEvidence[];
  missingReferences: string[];
}

export interface VisualReviewPaths {
  directory: string;
  contextPath: string;
}

export interface MaterializedVisualReview extends VisualReviewPaths {
  evidenceFiles: Record<string, string>;
  referenceFiles: Record<string, string>;
  manifest: {
    sourceRunId: string;
    projectId: string;
    captureContract: VisualCaptureContract;
    references: Array<{
      referenceId: string;
      referenceVersion: number;
      scenario: string;
      device: VisualEvidenceDevice;
      checksum: string;
      file: string | null;
    }>;
    evidence: Array<{
      evidenceId: string;
      scenario: string;
      device: VisualEvidenceDevice;
      checksum: string;
      file: string | null;
    }>;
  };
}

export interface VisualReviewBinding {
  sourceRunId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}

export interface ParsedVisualReviewOutput {
  decision: ReviewDecision;
  visual: VisualReviewDecision | null;
}

function isCanonicalDirectory(root: string): boolean {
  try {
    const resolved = path.resolve(root);
    const stat = lstatSync(resolved);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
    return realpathSync(resolved) === resolved;
  } catch {
    return false;
  }
}

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  return (
    relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative)
  );
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeContextDevice(raw: unknown): VisualEvidenceDevice | null {
  if (!isPlainObject(raw)) return null;
  if (
    typeof raw.name !== "string" ||
    !raw.name.trim() ||
    typeof raw.viewportWidth !== "number" ||
    !Number.isSafeInteger(raw.viewportWidth) ||
    raw.viewportWidth <= 0 ||
    typeof raw.viewportHeight !== "number" ||
    !Number.isSafeInteger(raw.viewportHeight) ||
    raw.viewportHeight <= 0
  )
    return null;
  if (
    raw.pixelRatio !== undefined &&
    (typeof raw.pixelRatio !== "number" ||
      !Number.isFinite(raw.pixelRatio) ||
      raw.pixelRatio <= 0)
  )
    return null;
  return {
    name: raw.name.trim(),
    viewportWidth: raw.viewportWidth,
    viewportHeight: raw.viewportHeight,
    ...(typeof raw.pixelRatio === "number"
      ? { pixelRatio: raw.pixelRatio }
      : {}),
  };
}

export function parseVisualReviewContext(raw: unknown): VisualReviewContext {
  if (!isPlainObject(raw)) throw new Error("invalid visual review context");
  const sourceRunId = nonEmptyString(raw.sourceRunId);
  const projectId = nonEmptyString(raw.projectId);
  if (!sourceRunId || !projectId)
    throw new Error("invalid visual review context: binding");
  const contractValidation = validateVisualCaptureContract(raw.captureContract);
  if (!contractValidation.ok)
    throw new Error("invalid visual review context: capture contract");
  if (!Array.isArray(raw.references) || !Array.isArray(raw.evidence))
    throw new Error("invalid visual review context: lists");
  const references: VisualReviewContextReference[] = [];
  for (const entry of raw.references) {
    if (!isPlainObject(entry)) throw new Error("invalid visual review context: reference");
    const referenceId =
      nonEmptyString(entry.referenceId) ?? nonEmptyString(entry.id);
    const referenceVersion =
      typeof entry.referenceVersion === "number" &&
      Number.isSafeInteger(entry.referenceVersion) &&
      entry.referenceVersion > 0
        ? entry.referenceVersion
        : null;
    const scenario = nonEmptyString(entry.scenario);
    const device = normalizeContextDevice(entry.device);
    const source = nonEmptyString(entry.source);
    const sourceKind =
      entry.sourceKind === "prototype" || entry.sourceKind === "design-system"
        ? entry.sourceKind
        : null;
    const format =
      entry.format === "image/png" || entry.format === "image/jpeg"
        ? entry.format
        : null;
    const width =
      typeof entry.width === "number" && Number.isSafeInteger(entry.width)
        ? entry.width
        : null;
    const height =
      typeof entry.height === "number" && Number.isSafeInteger(entry.height)
        ? entry.height
        : null;
    const checksum = typeof entry.checksum === "string" ? entry.checksum : "";
    if (
      !referenceId ||
      !referenceVersion ||
      !scenario ||
      !device ||
      !source ||
      !sourceKind ||
      !format ||
      !width ||
      !height ||
      !/^[a-f0-9]{64}$/.test(checksum)
    )
      throw new Error("invalid visual review context: reference");
    references.push({
      referenceId,
      referenceVersion,
      projectId: nonEmptyString(entry.projectId) ?? projectId,
      scenario,
      device,
      source,
      sourceKind,
      format,
      width,
      height,
      ...(typeof entry.bytes === "number" ? { bytes: entry.bytes } : {}),
      checksum,
      ...(typeof entry.createdAt === "string"
        ? { createdAt: entry.createdAt }
        : {}),
    });
  }
  const evidence: VisualReviewContextEvidence[] = [];
  for (const entry of raw.evidence) {
    if (!isPlainObject(entry)) throw new Error("invalid visual review context: evidence");
    const id = nonEmptyString(entry.id);
    if (!id) throw new Error("invalid visual review context: evidence");
    evidence.push({
      ...(entry as unknown as VisualEvidenceMetadata),
      id,
    });
  }
  const missingReferences = Array.isArray(raw.missingReferences)
    ? raw.missingReferences.filter(
        (value): value is string => typeof value === "string",
      )
    : [];
  return {
    sourceRunId,
    projectId,
    captureContract: contractValidation.contract,
    references,
    evidence,
    missingReferences,
  };
}

export function visualReviewPaths(runRoot: string): VisualReviewPaths {
  const directory = path.join(runRoot, VISUAL_REVIEW_DIRNAME);
  return {
    directory,
    contextPath: path.join(directory, VISUAL_REVIEW_CONTEXT_FILE),
  };
}

function fileExtension(format: string): string {
  return format === "image/jpeg" ? "jpg" : "png";
}

export async function materializeVisualReviewContext(input: {
  runRoot: string;
  context: VisualReviewContext;
  fetchBytes: (pathname: string) => Promise<Uint8Array>;
}): Promise<MaterializedVisualReview> {
  const { runRoot, context } = input;
  if (!isCanonicalDirectory(runRoot))
    throw new Error("unsafe visual review area");
  const paths = visualReviewPaths(runRoot);
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  if (
    !isCanonicalDirectory(paths.directory) ||
    !isInside(runRoot, paths.directory)
  )
    throw new Error("unsafe visual review area");
  chmodSync(paths.directory, 0o700);
  const evidenceFiles: Record<string, string> = {};
  const referenceFiles: Record<string, string> = {};
  const manifestEvidence: MaterializedVisualReview["manifest"]["evidence"] = [];
  for (let index = 0; index < context.evidence.length; index += 1) {
    const item = context.evidence[index]!;
    let bytes: Uint8Array;
    try {
      bytes = await input.fetchBytes(
        `/api/runs/${context.sourceRunId}/visual-evidence/${item.id}/original`,
      );
    } catch {
      throw new Error(`visual review evidence unavailable: ${item.id}`);
    }
    if (!bytes || bytes.byteLength === 0)
      throw new Error(`visual review evidence unavailable: ${item.id}`);
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== item.checksum)
      throw new Error("visual review evidence checksum mismatch");
    const name = `evidence-${index}.${fileExtension(item.format)}`;
    const file = path.join(paths.directory, name);
    writeFileSync(file, bytes, { mode: 0o600 });
    chmodSync(file, 0o600);
    evidenceFiles[item.id] = file;
    manifestEvidence.push({
      evidenceId: item.id,
      scenario: item.scenario,
      device: item.device,
      checksum: item.checksum,
      file,
    });
  }
  const manifestReferences: MaterializedVisualReview["manifest"]["references"] =
    [];
  for (let index = 0; index < context.references.length; index += 1) {
    const reference = context.references[index]!;
    let bytes: Uint8Array;
    try {
      bytes = await input.fetchBytes(
        `/api/projects/${context.projectId}/references/${reference.referenceId}/original`,
      );
    } catch {
      throw new Error(
        `visual review reference unavailable: ${reference.referenceId}`,
      );
    }
    if (!bytes || bytes.byteLength === 0)
      throw new Error(
        `visual review reference unavailable: ${reference.referenceId}`,
      );
    const checksum = createHash("sha256").update(bytes).digest("hex");
    if (checksum !== reference.checksum)
      throw new Error("visual review reference checksum mismatch");
    const name = `reference-${index}.${fileExtension(reference.format)}`;
    const file = path.join(paths.directory, name);
    writeFileSync(file, bytes, { mode: 0o600 });
    chmodSync(file, 0o600);
    referenceFiles[reference.referenceId] = file;
    manifestReferences.push({
      referenceId: reference.referenceId,
      referenceVersion: reference.referenceVersion,
      scenario: reference.scenario,
      device: reference.device,
      checksum: reference.checksum,
      file,
    });
  }
  const manifest: MaterializedVisualReview["manifest"] = {
    sourceRunId: context.sourceRunId,
    projectId: context.projectId,
    captureContract: context.captureContract,
    references: manifestReferences,
    evidence: manifestEvidence,
  };
  const tmp = `${paths.contextPath}.${crypto.randomUUID()}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(manifest, null, 2)}\n`, {
    encoding: "utf8",
    mode: 0o600,
  });
  chmodSync(tmp, 0o600);
  renameSync(tmp, paths.contextPath);
  return {
    ...paths,
    evidenceFiles,
    referenceFiles,
    manifest,
  };
}

export function readMaterializedVisualReviewFiles(
  materialized: MaterializedVisualReview,
): {
  evidenceBytes: Record<string, Buffer>;
  referenceBytes: Record<string, Buffer>;
} {
  const evidenceBytes: Record<string, Buffer> = {};
  for (const [id, file] of Object.entries(materialized.evidenceFiles)) {
    evidenceBytes[id] = readFileSync(file);
  }
  const referenceBytes: Record<string, Buffer> = {};
  for (const [id, file] of Object.entries(materialized.referenceFiles)) {
    referenceBytes[id] = readFileSync(file);
  }
  return { evidenceBytes, referenceBytes };
}

export function renderVisualReviewPrompt(
  context: VisualReviewContext,
  materialized: MaterializedVisualReview,
): string {
  const references = materialized.manifest.references
    .map((reference) => {
      const device = reference.device;
      const ratio =
        device.pixelRatio !== undefined ? ` @${device.pixelRatio}x` : "";
      return `- cenário ${reference.scenario} | dispositivo ${device.name} ${device.viewportWidth}×${device.viewportHeight}${ratio} | referência aprovada v${reference.referenceVersion} (${reference.referenceId}, sha256 ${reference.checksum}) | arquivo: ${reference.file ?? "indisponível"}`;
    })
    .join("\n");
  const evidence = materialized.manifest.evidence
    .map((entry) => {
      const device = entry.device;
      const ratio =
        device.pixelRatio !== undefined ? ` @${device.pixelRatio}x` : "";
      return `- cenário ${entry.scenario} | dispositivo ${device.name} ${device.viewportWidth}×${device.viewportHeight}${ratio} | captura original sha256 ${entry.checksum} | arquivo: ${entry.file ?? "indisponível"}`;
    })
    .join("\n");
  return [
    `Revisão visual independente contra referência aprovada (${context.captureContract.scenarios.length} cenário(s)); contexto em ${materialized.contextPath}.`,
    "Leia as capturas originais e a versão da referência aprovada do mesmo cenário/dispositivo (arquivos fora da worktree) e aponte desvios estruturados.",
    "Referências aprovadas usadas:",
    references || "- nenhuma referência aprovada disponível",
    "Capturas originais persistidas:",
    evidence || "- nenhuma captura original persistida",
    "Verificações determinísticas obrigatórias: formato, dimensões, checksum e vínculo ao commit/base.",
    'Responda com o JSON de revisão incluindo também "visual": {"verdict":"approved"|"findings","findings":[{"severity":"critical"|"high"|"medium"|"low"|"info","referenceId":"...","referenceVersion":1,"scenario":"...","device":{"name":"...","viewportWidth":0,"viewportHeight":0},"deviation":"...","evidence":"..."}]}. Use "approved" com findings vazio quando não houver desvio bloqueante; desvios bloqueantes usam severidade critical ou high e exigem referência/versão, dispositivo, cenário, desvio e evidência.',
  ].join("\n");
}

export function parseVisualReviewOutput(
  text: string,
): ParsedVisualReviewOutput {
  const raw = extractReviewOutputObject(text);
  const decision = validateReviewDecision(raw);
  if (!decision.ok) throw new Error(decision.error);
  const rawObject = isPlainObject(raw) ? raw : {};
  if (rawObject.visual === undefined || rawObject.visual === null)
    return { decision: decision.decision, visual: null };
  const visual = validateVisualReviewDecision(rawObject.visual);
  if (!visual.ok) throw new Error(visual.error);
  return { decision: decision.decision, visual: visual.decision };
}

function removeUndefined<T extends Record<string, unknown>>(value: T): T {
  return Object.fromEntries(
    Object.entries(value).filter(([, entry]) => entry !== undefined),
  ) as T;
}

export interface FinalizedVisualReview {
  artifact: VisualReviewArtifact;
  summary: VisualReviewSummary;
  artifactContent: string;
}

export function finalizeVisualReviewArtifact(input: {
  runId: string;
  reviewer: ReviewIdentity;
  binding: VisualReviewBinding;
  context: VisualReviewContext;
  evidenceBytes: Record<string, Uint8Array>;
  referenceBytes: Record<string, Uint8Array>;
  decision: VisualReviewDecision;
  knownSecrets?: readonly (string | null | undefined)[];
}): FinalizedVisualReview {
  const { context, binding } = input;
  const expectedReferences: VisualReviewExpectedReference[] = [];
  const references: VisualReviewReference[] = [];
  for (const reference of context.references) {
    const bytes = input.referenceBytes[reference.referenceId];
    if (!bytes || bytes.byteLength === 0)
      throw new Error(
        `invalid visual review reference: reference bytes unavailable for ${reference.referenceId}`,
      );
    const metadata = {
      version: 1,
      projectId: reference.projectId ?? context.projectId,
      scenario: reference.scenario,
      source: reference.source,
      sourceKind: reference.sourceKind,
      device: reference.device,
      format: reference.format,
      width: reference.width,
      height: reference.height,
      bytes: bytes.byteLength,
      checksum: reference.checksum,
    };
    const validation = validateApprovedReference(
      { metadata, bytes },
      { expectedProjectId: context.projectId },
    );
    if (!validation.ok)
      throw new Error(
        `invalid visual review reference: ${validation.reasons.join(", ")}`,
      );
    const normalized: VisualReviewReference = {
      referenceId: reference.referenceId,
      referenceVersion: reference.referenceVersion,
      projectId: reference.projectId ?? context.projectId,
      scenario: reference.scenario,
      device: { ...reference.device },
      source: reference.source,
      sourceKind: reference.sourceKind,
      format: reference.format,
      width: reference.width,
      height: reference.height,
      checksum: reference.checksum,
    };
    references.push(normalized);
    expectedReferences.push({
      ...normalized,
      bytes,
    });
  }
  const captures: VisualReviewCapture[] = [];
  const checks: VisualReviewCheck[] = [];
  const persistedEvidence: Array<{
    id: string;
    metadata: VisualEvidenceMetadata;
    bytes?: Uint8Array;
  }> = [];
  for (const evidence of context.evidence) {
    const reference = references.find(
      (entry) =>
        entry.scenario === evidence.scenario &&
        entry.device.name === evidence.device.name &&
        entry.device.viewportWidth === evidence.device.viewportWidth &&
        entry.device.viewportHeight === evidence.device.viewportHeight,
    );
    if (!reference)
      throw new Error(
        `invalid visual review: reference-missing for ${evidence.scenario}`,
      );
    const bytes = input.evidenceBytes[evidence.id];
    if (!bytes || bytes.byteLength === 0)
      throw new Error(
        `invalid visual review: evidence bytes unavailable for ${evidence.id}`,
      );
    const metadata: VisualEvidenceMetadata = removeUndefined({
      version: evidence.version,
      runId: evidence.runId,
      baseRef: evidence.baseRef,
      baseCommit: evidence.baseCommit,
      evaluatedCommit: evidence.evaluatedCommit,
      scenario: evidence.scenario,
      steps: [...evidence.steps],
      expectedResult: evidence.expectedResult,
      observedResult: evidence.observedResult,
      device: { ...evidence.device },
      format: evidence.format,
      width: evidence.width,
      height: evidence.height,
      bytes: evidence.bytes,
      checksum: evidence.checksum,
      role: evidence.role,
    });
    persistedEvidence.push({ id: evidence.id, metadata, bytes });
    const validation = validateVisualEvidence(
      { metadata, bytes },
      {
        expected: {
          runId: binding.sourceRunId,
          baseRef: binding.baseRef,
          baseCommit: binding.baseCommit,
          evaluatedCommit: binding.evaluatedCommit,
        },
        knownSecrets: input.knownSecrets,
      },
    );
    const contractMatch = validateVisualEvidenceAgainstContract(
      metadata,
      context.captureContract,
    );
    const reasons = new Set<string>(
      validation.ok ? [] : validation.reasons,
    );
    if (!contractMatch.ok) reasons.add("contract-mismatch");
    const failed = (kinds: readonly string[]) =>
      kinds.some((kind) => reasons.has(kind));
    const checkStatus = (
      kind: VisualReviewCheckKind,
    ): VisualReviewCheck => {
      const failedForKind =
        kind === "format"
          ? failed([
              "unsupported-format",
              "format-mismatch",
              "invalid-image",
              "missing-image",
              "derivative-not-original",
            ])
          : kind === "dimensions"
            ? failed(["dimensions-mismatch", "dimensions-too-small"])
            : kind === "checksum"
              ? failed(["checksum-mismatch", "size-mismatch", "size-exceeded"])
              : failed([
                  "binding-mismatch",
                  "contract-mismatch",
                  "derivative-not-original",
                  "missing-metadata",
                  "missing-field",
                  "invalid-field",
                ]);
      return {
        kind,
        scenario: metadata.scenario,
        device: { ...metadata.device },
        checksum: metadata.checksum,
        status: failedForKind ? "failed" : "passed",
        detail: failedForKind
          ? `${kind} failed: ${[...reasons].join(", ")}`
          : `${kind} ok`,
      };
    };
    for (const kind of VISUAL_REVIEW_REQUIRED_CHECKS)
      checks.push(checkStatus(kind));
    captures.push({
      evidenceId: evidence.id,
      runId: metadata.runId,
      scenario: metadata.scenario,
      device: { ...metadata.device },
      steps: [...metadata.steps],
      expectedResult: metadata.expectedResult,
      observedResult: metadata.observedResult,
      format: metadata.format,
      width: metadata.width,
      height: metadata.height,
      bytes: metadata.bytes,
      checksum: metadata.checksum,
      role: "original",
      baseRef: metadata.baseRef,
      baseCommit: metadata.baseCommit,
      evaluatedCommit: metadata.evaluatedCommit,
      referenceId: reference.referenceId,
      referenceVersion: reference.referenceVersion,
      referenceChecksum: reference.checksum,
    });
  }
  const findings: VisualReviewFinding[] = redactVisualReviewFindings(
    input.decision.findings,
    input.knownSecrets,
  ).map((finding) => {
    const reference = references.find(
      (entry) =>
        entry.referenceId === finding.referenceId &&
        entry.referenceVersion === finding.referenceVersion,
    );
    return {
      ...finding,
      ...(reference ? { referenceChecksum: reference.checksum } : {}),
    };
  });
  const reviewer: ReviewIdentity = {
    ...input.reviewer,
    runId: input.runId,
    role: "reviewer",
  };
  const artifact = createVisualReviewArtifact({
    sourceRunId: binding.sourceRunId,
    baseRef: binding.baseRef,
    baseCommit: binding.baseCommit,
    evaluatedCommit: binding.evaluatedCommit,
    reviewer,
    references,
    captures,
    checks,
    verdict: input.decision.verdict,
    findings,
  });
  const validated = validateVisualReviewArtifact(artifact, {
    expectedBinding: {
      sourceRunId: binding.sourceRunId,
      baseRef: binding.baseRef,
      baseCommit: binding.baseCommit,
      evaluatedCommit: binding.evaluatedCommit,
    },
    projectId: context.projectId,
    captureContract: context.captureContract,
    expectedReferences,
    persistedEvidence,
    expectedReviewer: {
      runId: input.runId,
      runnerId: reviewer.runnerId,
      harness: reviewer.harness,
      agent: reviewer.agent,
    },
    knownSecrets: input.knownSecrets,
  });
  if (!validated.ok) throw new Error(validated.error);
  const artifactContent = `${JSON.stringify(validated.review, null, 2)}\n`;
  return {
    artifact: validated.review,
    summary: summarizeVisualReview(validated.review),
    artifactContent,
  };
}

export function validateStagedVisualReview(input: {
  content: string;
  runId: string;
}): {
  artifact: VisualReviewArtifact;
  summary: VisualReviewSummary;
  artifactContent: string;
} {
  const parsed = parseVisualReviewArtifact(input.content);
  if (!parsed.ok) throw new Error(parsed.error);
  if (parsed.review.reviewer.runId !== input.runId)
    throw new Error("visual review run mismatch");
  return {
    artifact: parsed.review,
    summary: parsed.summary,
    artifactContent: input.content,
  };
}
