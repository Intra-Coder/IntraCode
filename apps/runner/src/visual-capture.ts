import {
  chmodSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  VISUAL_EVIDENCE_MAX_BYTES,
  VISUAL_EVIDENCE_REFUSAL_REASONS,
  evaluateVisualCaptureCoverage,
  inspectImageBytes,
  isGitCommitSha,
  isPlainObject,
  taskChangeNature,
  validateVisualCaptureContract,
  validateVisualEvidence,
  validateVisualEvidenceAgainstContract,
  visualEvidenceChecksum,
  type TaskKind,
  type VisualCaptureContract,
  type VisualEvidenceMetadata,
  type VisualEvidenceRefusalReason,
} from "@software-factory/core";
import { RunnerClientError, type RunnerClient } from "./client";

export const VISUAL_EVIDENCE_DIRNAME = "visual-evidence";
export const VISUAL_CAPTURE_MANIFEST = "manifest.json";
export const VISUAL_CAPTURE_CONTRACT_FILE = "visual-capture-contract.json";
export const VISUAL_CAPTURE_MAX_MANIFEST_BYTES = 1024 * 1024;

export interface VisualCapturePaths {
  directory: string;
  contractPath: string;
  manifestPath: string;
}

export interface VisualCaptureBinding {
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}

export interface CollectedVisualCapture {
  metadata: VisualEvidenceMetadata;
  bytes: Buffer;
}

export type VisualCaptureCollectionResult =
  | { ok: true; captures: CollectedVisualCapture[] }
  | {
      ok: false;
      reasons: VisualEvidenceRefusalReason[];
      missingScenarios?: string[];
      error: string;
    };

export type VisualCaptureDeliveryResult =
  | { ok: true; records: Array<Record<string, unknown>> }
  | {
      ok: false;
      reasons: string[];
      status?: number;
      error: string;
    };

export function resolveVisualCaptureEvaluatedCommit(input: {
  task?: unknown;
  baseCommit: string;
  codeDeliveryCommit?: string | null;
  resultCommit?: string | null;
}): string | null {
  if (isGitCommitSha(input.codeDeliveryCommit))
    return input.codeDeliveryCommit;
  if (isGitCommitSha(input.resultCommit)) return input.resultCommit;
  if (
    typeof input.task === "string" &&
    taskChangeNature(input.task as TaskKind) !== "write" &&
    isGitCommitSha(input.baseCommit)
  )
    return input.baseCommit;
  return null;
}

export function visualCapturePaths(runRoot: string): VisualCapturePaths {
  const directory = path.join(runRoot, VISUAL_EVIDENCE_DIRNAME);
  return {
    directory,
    contractPath: path.join(runRoot, VISUAL_CAPTURE_CONTRACT_FILE),
    manifestPath: path.join(directory, VISUAL_CAPTURE_MANIFEST),
  };
}

function orderedReasons(
  reasons: Set<VisualEvidenceRefusalReason>,
): VisualEvidenceRefusalReason[] {
  return VISUAL_EVIDENCE_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function collectionFailure(
  reasons: Set<VisualEvidenceRefusalReason>,
  options: { missingScenarios?: string[] } = {},
): VisualCaptureCollectionResult {
  const ordered = orderedReasons(reasons);
  return {
    ok: false,
    reasons: ordered,
    ...(options.missingScenarios
      ? { missingScenarios: options.missingScenarios }
      : {}),
    error: `invalid visual capture delivery: ${ordered.join(", ")}`,
  };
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

export function prepareVisualCaptureArea(
  runRoot: string,
  contract: VisualCaptureContract,
): VisualCapturePaths {
  const validated = validateVisualCaptureContract(contract);
  if (!validated.ok) throw new Error(validated.error);
  if (!isCanonicalDirectory(runRoot))
    throw new Error("unsafe visual capture area");
  const paths = visualCapturePaths(runRoot);
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  if (!isCanonicalDirectory(paths.directory))
    throw new Error("unsafe visual capture area");
  if (!isInside(runRoot, paths.directory))
    throw new Error("unsafe visual capture area");
  chmodSync(paths.directory, 0o700);
  const tmp = `${paths.contractPath}.${crypto.randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, `${JSON.stringify(validated.contract, null, 2)}\n`, {
      encoding: "utf8",
      mode: 0o600,
      flag: "wx",
    });
    chmodSync(tmp, 0o600);
    renameSync(tmp, paths.contractPath);
  } catch (error) {
    try {
      unlinkSync(tmp);
    } catch {
      // Temporary file may not exist.
    }
    throw error;
  }
  return paths;
}

export function renderVisualCapturePrompt(
  contract: VisualCaptureContract,
  paths: VisualCapturePaths,
  options: { browse?: boolean } = {},
): string {
  const scenarios = contract.scenarios
    .map((scenario) => {
      const ratio =
        scenario.device.pixelRatio !== undefined
          ? ` @${scenario.device.pixelRatio}x`
          : "";
      return `- ${scenario.scenario} | dispositivo ${scenario.device.name} ${scenario.device.viewportWidth}×${scenario.device.viewportHeight}${ratio} | passos: ${scenario.steps.join(" → ")} | resultado esperado: ${scenario.expectedResult}`;
    })
    .join("\n");
  return [
    `Contrato de captura visual obrigatório (${contract.scenarios.length} cenário(s)); leia também ${paths.contractPath}.`,
    ...(options.browse
      ? [
          "Para cada cenário, chame browse_open com o nome do cenário, siga os passos e chame browse_capture com o que a tela mostra.",
        ]
      : [
          "Para cada cenário obrigatório, grave a imagem original (PNG/JPEG, sem miniatura ou derivado) e registre os metadados no manifesto:",
          paths.manifestPath,
          `Arquivos de imagem devem ficar dentro de ${paths.directory} (fora da worktree), referenciados por caminho relativo no manifesto.`,
    'Formato do manifesto: {"version":1,"captures":[{"file":"<relativo>","metadata":{"scenario":"...","device":{"name":"...","viewportWidth":0,"viewportHeight":0,"pixelRatio":1},"steps":["..."],"expectedResult":"...","observedResult":"..."}}]}.',
        ]),
    "Cenários obrigatórios:",
    scenarios,
    "O Runner coleta os arquivos originais e o Orchestrator valida formato, dimensões, checksum, metadados, vínculo base/commit e cobertura dos cenários.",
  ].join("\n");
}

interface ManifestCaptureEntry {
  file?: unknown;
  metadata?: unknown;
}

export function collectVisualEvidence(input: {
  runRoot: string;
  contract: VisualCaptureContract;
  binding: VisualCaptureBinding;
  knownSecrets?: readonly (string | null | undefined)[];
}): VisualCaptureCollectionResult {
  const contractValidation = validateVisualCaptureContract(input.contract, {
    knownSecrets: input.knownSecrets,
  });
  if (!contractValidation.ok) {
    const reasons = new Set<VisualEvidenceRefusalReason>();
    if (contractValidation.reasons.includes("secret-detected"))
      reasons.add("secret-detected");
    reasons.add("contract-mismatch");
    return collectionFailure(reasons);
  }
  const contract = contractValidation.contract;
  const reasons = new Set<VisualEvidenceRefusalReason>();
  const { runRoot, binding } = input;
  const allScenarios = contract.scenarios.map((scenario) => scenario.scenario);
  if (!isCanonicalDirectory(runRoot))
    return collectionFailure(new Set<VisualEvidenceRefusalReason>(["invalid-field"]));
  const paths = visualCapturePaths(runRoot);

  let directoryStat;
  try {
    directoryStat = lstatSync(paths.directory);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      reasons.add("missing-capture");
      return collectionFailure(reasons, { missingScenarios: allScenarios });
    }
    reasons.add("invalid-field");
    return collectionFailure(reasons);
  }
  if (
    directoryStat.isSymbolicLink() ||
    !directoryStat.isDirectory() ||
    !isCanonicalDirectory(paths.directory) ||
    !isInside(runRoot, paths.directory)
  ) {
    reasons.add("invalid-field");
    return collectionFailure(reasons);
  }

  let manifestBytes: Buffer;
  try {
    const manifestStat = lstatSync(paths.manifestPath);
    if (manifestStat.isSymbolicLink() || !manifestStat.isFile()) {
      reasons.add("invalid-field");
      return collectionFailure(reasons);
    }
    if (manifestStat.size > VISUAL_CAPTURE_MAX_MANIFEST_BYTES) {
      reasons.add("size-exceeded");
      return collectionFailure(reasons);
    }
    const real = realpathSync(paths.manifestPath);
    if (real !== paths.manifestPath || !isInside(paths.directory, real)) {
      reasons.add("invalid-field");
      return collectionFailure(reasons);
    }
    manifestBytes = readFileSync(paths.manifestPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      reasons.add("missing-capture");
      return collectionFailure(reasons, { missingScenarios: allScenarios });
    }
    reasons.add("invalid-field");
    return collectionFailure(reasons);
  }

  let parsedManifest: unknown;
  try {
    parsedManifest = JSON.parse(manifestBytes.toString("utf8"));
  } catch {
    reasons.add("invalid-field");
    return collectionFailure(reasons);
  }
  if (
    !isPlainObject(parsedManifest) ||
    parsedManifest.version !== 1 ||
    !Array.isArray(parsedManifest.captures)
  ) {
    reasons.add("invalid-field");
    return collectionFailure(reasons);
  }

  const captures: CollectedVisualCapture[] = [];
  for (const rawEntry of parsedManifest.captures as ManifestCaptureEntry[]) {
    if (!isPlainObject(rawEntry)) {
      reasons.add("invalid-field");
      continue;
    }
    if (typeof rawEntry.file !== "string" || !rawEntry.file.trim()) {
      reasons.add("missing-field");
      continue;
    }
    const relativeFile = rawEntry.file;
    if (
      relativeFile.includes("\0") ||
      path.isAbsolute(relativeFile) ||
      path.normalize(relativeFile).startsWith("..") ||
      path.isAbsolute(path.normalize(relativeFile))
    ) {
      reasons.add("invalid-field");
      continue;
    }
    const resolved = path.resolve(paths.directory, relativeFile);
    if (!isInside(paths.directory, resolved)) {
      reasons.add("invalid-field");
      continue;
    }
    let fileStat;
    try {
      fileStat = lstatSync(resolved);
    } catch (error) {
      reasons.add(
        (error as NodeJS.ErrnoException).code === "ENOENT"
          ? "missing-image"
          : "invalid-field",
      );
      continue;
    }
    if (fileStat.isSymbolicLink() || !fileStat.isFile()) {
      reasons.add("invalid-field");
      continue;
    }
    if (fileStat.size > VISUAL_EVIDENCE_MAX_BYTES) {
      reasons.add("size-exceeded");
      continue;
    }
    let realFile: string;
    try {
      realFile = realpathSync(resolved);
    } catch {
      reasons.add("invalid-field");
      continue;
    }
    if (realFile !== resolved || !isInside(paths.directory, realFile)) {
      reasons.add("invalid-field");
      continue;
    }
    let bytes: Buffer;
    try {
      bytes = readFileSync(resolved);
    } catch {
      reasons.add("missing-image");
      continue;
    }

    if (rawEntry.metadata === undefined || rawEntry.metadata === null) {
      reasons.add("missing-metadata");
      continue;
    }
    if (!isPlainObject(rawEntry.metadata)) {
      reasons.add("missing-metadata");
      continue;
    }
    const raw = rawEntry.metadata;
    const inspection = inspectImageBytes(bytes);
    const checksum = visualEvidenceChecksum(bytes);
    const candidate: Record<string, unknown> = {
      ...raw,
      version: raw.version ?? 1,
      runId: raw.runId ?? binding.runId,
      baseRef: raw.baseRef ?? binding.baseRef,
      baseCommit: raw.baseCommit ?? binding.baseCommit,
      evaluatedCommit: raw.evaluatedCommit ?? binding.evaluatedCommit,
      format: raw.format ?? (inspection.ok ? inspection.format : undefined),
      width: raw.width ?? (inspection.ok ? inspection.width : undefined),
      height: raw.height ?? (inspection.ok ? inspection.height : undefined),
      bytes: raw.bytes ?? bytes.byteLength,
      checksum: raw.checksum ?? checksum,
      role: raw.role ?? "original",
    };
    const validation = validateVisualEvidence(
      { metadata: candidate, bytes },
      {
        expected: binding,
        knownSecrets: input.knownSecrets,
        maxBytes: VISUAL_EVIDENCE_MAX_BYTES,
      },
    );
    if (!validation.ok) {
      for (const reason of validation.reasons) reasons.add(reason);
      continue;
    }
    const contractMatch = validateVisualEvidenceAgainstContract(
      validation.metadata,
      contract,
    );
    if (!contractMatch.ok) {
      for (const reason of contractMatch.reasons) reasons.add(reason);
      continue;
    }
    captures.push({ metadata: validation.metadata, bytes });
  }

  if (reasons.size > 0) return collectionFailure(reasons);

  const coverage = evaluateVisualCaptureCoverage(
    contract,
    captures.map((capture) => capture.metadata),
    { expected: binding },
  );
  if (!coverage.ok) {
    for (const reason of coverage.reasons) reasons.add(reason);
    return collectionFailure(
      reasons,
      {
        missingScenarios: coverage.missing.map((scenario) => scenario.scenario),
      },
    );
  }
  return { ok: true, captures };
}

export async function deliverVisualCaptures(
  client: Pick<RunnerClient, "post">,
  input: {
    runId: string;
    runnerId: string;
    fencingToken?: number;
    captures: readonly CollectedVisualCapture[];
  },
): Promise<VisualCaptureDeliveryResult> {
  try {
    const response = await client.post<
      | { records?: Array<Record<string, unknown>> }
      | Array<Record<string, unknown>>
    >(`/api/runs/${input.runId}/visual-evidence/batch`, {
      runnerId: input.runnerId,
      ...(input.fencingToken !== undefined
        ? { fencingToken: input.fencingToken }
        : {}),
      captures: input.captures.map((capture) => ({
        metadata: capture.metadata,
        contentBase64: capture.bytes.toString("base64"),
      })),
    });
    const records = Array.isArray(response)
      ? response
      : Array.isArray(response?.records)
        ? response.records
        : [];
    return { ok: true, records };
  } catch (error) {
    if (error instanceof RunnerClientError) {
      const match = error.message.match(
        /invalid visual evidence:\s*([a-z0-9,\s-]+)/i,
      );
      const reasons = match
        ? match[1]!
            .split(",")
            .map((reason) => reason.trim())
            .filter(Boolean)
        : ["delivery-rejected"];
      return {
        ok: false,
        reasons: reasons.length > 0 ? reasons : ["delivery-rejected"],
        status: error.status,
        error: `visual capture delivery rejected: ${reasons.join(", ")}`,
      };
    }
    return {
      ok: false,
      reasons: ["delivery-unavailable"],
      error: "visual capture delivery unavailable",
    };
  }
}
