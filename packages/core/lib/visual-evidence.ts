import { createHash } from "node:crypto";
import { isPlainObject } from "./context";
import { containsSensitiveText } from "./redaction";

export const VISUAL_EVIDENCE_ARTIFACT_KIND = "visual-evidence";
export const VISUAL_EVIDENCE_VERSION = 1;
export const VISUAL_EVIDENCE_ALLOWED_FORMATS = ["image/png", "image/jpeg"] as const;
export type VisualEvidenceFormat =
  (typeof VISUAL_EVIDENCE_ALLOWED_FORMATS)[number];
export const VISUAL_EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const VISUAL_EVIDENCE_MIN_WIDTH = 320;
export const VISUAL_EVIDENCE_MIN_HEIGHT = 240;
export const VISUAL_EVIDENCE_THUMBNAIL_KIND = "thumbnail" as const;
export const VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH = 280;
export const VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT = 210;
export const VISUAL_EVIDENCE_THUMBNAIL_MAX_BYTES = 2 * 1024 * 1024;

export const VISUAL_EVIDENCE_REFUSAL_REASONS = [
  "missing-metadata",
  "missing-field",
  "missing-image",
  "invalid-field",
  "derivative-not-original",
  "unsupported-format",
  "format-mismatch",
  "invalid-image",
  "size-exceeded",
  "size-mismatch",
  "dimensions-mismatch",
  "dimensions-too-small",
  "dimensions-too-large",
  "checksum-mismatch",
  "binding-mismatch",
  "contract-mismatch",
  "missing-capture",
  "secret-detected",
  "not-derived",
  "derivation-mismatch",
] as const;

export type VisualEvidenceRefusalReason =
  (typeof VISUAL_EVIDENCE_REFUSAL_REASONS)[number];

export interface VisualEvidenceDevice {
  name: string;
  viewportWidth: number;
  viewportHeight: number;
  pixelRatio?: number;
}

export interface VisualEvidenceMetadata {
  version: 1;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
}

export interface VisualEvidenceBinding {
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
}

export interface VisualEvidenceSummary {
  version: 1;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
  role: "original";
}

export interface VisualEvidenceInput {
  bytes: Uint8Array;
  runId: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  scenario: string;
  steps: string[];
  expectedResult: string;
  observedResult: string;
  device: VisualEvidenceDevice;
}

export interface VisualEvidenceThumbnailMetadata {
  version: 1;
  kind: "thumbnail";
  role: "derived";
  original: false;
  derivedFrom: string;
  format: VisualEvidenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
}

export interface VisualEvidenceThumbnailInput {
  bytes: Uint8Array;
  originalChecksum: string;
}

export interface VisualEvidenceThumbnailExpected {
  derivedFrom?: string;
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
}

export interface VisualEvidenceThumbnailValidationOptions {
  expected?: VisualEvidenceThumbnailExpected | null;
  maxWidth?: number;
  maxHeight?: number;
  maxBytes?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}

export type VisualEvidenceThumbnailValidation =
  | { ok: true; metadata: VisualEvidenceThumbnailMetadata }
  | { ok: false; reasons: VisualEvidenceRefusalReason[]; error: string };

export type ImageInspection =
  | {
      ok: true;
      format: VisualEvidenceFormat;
      width: number;
      height: number;
    }
  | { ok: false; error: string };

export type VisualEvidenceValidation =
  | {
      ok: true;
      metadata: VisualEvidenceMetadata;
      summary: VisualEvidenceSummary;
    }
  | { ok: false; reasons: VisualEvidenceRefusalReason[]; error: string };

export interface VisualEvidenceValidationOptions {
  expected?: VisualEvidenceBinding | null;
  maxBytes?: number;
  minWidth?: number;
  minHeight?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}

const SHA256_RE = /^[a-f0-9]{64}$/;
const COMMIT_RE = /^[a-f0-9]{40}$/;
const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const JPEG_SOF_MARKERS = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce,
  0xcf,
]);

export function visualEvidenceChecksum(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function asBytes(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  return null;
}

function inspectPng(bytes: Uint8Array): ImageInspection {
  if (bytes.byteLength < 33) return { ok: false, error: "truncated png" };
  for (let index = 0; index < PNG_SIGNATURE.length; index += 1) {
    if (bytes[index] !== PNG_SIGNATURE[index])
      return { ok: false, error: "invalid png signature" };
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(8) < 13) return { ok: false, error: "invalid png ihdr" };
  const chunkType = String.fromCharCode(
    bytes[12]!,
    bytes[13]!,
    bytes[14]!,
    bytes[15]!,
  );
  if (chunkType !== "IHDR") return { ok: false, error: "missing png ihdr" };
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0)
    return { ok: false, error: "invalid png dimensions" };
  return { ok: true, format: "image/png", width, height };
}

function inspectJpeg(bytes: Uint8Array): ImageInspection {
  if (bytes.byteLength < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8)
    return { ok: false, error: "invalid jpeg signature" };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 2;
  while (offset + 1 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) {
      offset += 1;
      continue;
    }
    while (offset < bytes.byteLength && bytes[offset] === 0xff) offset += 1;
    if (offset >= bytes.byteLength) break;
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9) break;
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > bytes.byteLength) break;
    const segmentLength = view.getUint16(offset);
    if (segmentLength < 2 || offset + segmentLength > bytes.byteLength) break;
    if (JPEG_SOF_MARKERS.has(marker)) {
      if (segmentLength < 7) break;
      const height = view.getUint16(offset + 3);
      const width = view.getUint16(offset + 5);
      if (width <= 0 || height <= 0)
        return { ok: false, error: "invalid jpeg dimensions" };
      return { ok: true, format: "image/jpeg", width, height };
    }
    offset += segmentLength;
  }
  return { ok: false, error: "jpeg frame not found" };
}

export function inspectImageBytes(bytes: unknown): ImageInspection {
  const data = asBytes(bytes);
  if (!data || data.byteLength === 0)
    return { ok: false, error: "empty image" };
  if (
    data.byteLength >= PNG_SIGNATURE.length &&
    PNG_SIGNATURE.every((value, index) => data[index] === value)
  )
    return inspectPng(data);
  if (data.byteLength >= 2 && data[0] === 0xff && data[1] === 0xd8)
    return inspectJpeg(data);
  return { ok: false, error: "unsupported image bytes" };
}

export function createVisualEvidenceMetadata(
  input: VisualEvidenceInput,
): VisualEvidenceMetadata {
  const bytes = asBytes(input.bytes);
  if (!bytes) throw new Error("visual evidence bytes are required");
  const inspection = inspectImageBytes(bytes);
  if (!inspection.ok)
    throw new Error(`invalid visual evidence image: ${inspection.error}`);
  if (
    !(VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(
      inspection.format,
    )
  )
    throw new Error(`unsupported visual evidence format: ${inspection.format}`);
  return {
    version: VISUAL_EVIDENCE_VERSION,
    runId: input.runId,
    baseRef: input.baseRef,
    baseCommit: input.baseCommit,
    evaluatedCommit: input.evaluatedCommit,
    scenario: input.scenario,
    steps: [...input.steps],
    expectedResult: input.expectedResult,
    observedResult: input.observedResult,
    device: {
      name: input.device.name,
      viewportWidth: input.device.viewportWidth,
      viewportHeight: input.device.viewportHeight,
      ...(input.device.pixelRatio !== undefined
        ? { pixelRatio: input.device.pixelRatio }
        : {}),
    },
    format: inspection.format,
    width: inspection.width,
    height: inspection.height,
    bytes: bytes.byteLength,
    checksum: visualEvidenceChecksum(bytes),
    role: "original",
  };
}

function orderedReasons(
  reasons: Set<VisualEvidenceRefusalReason>,
): VisualEvidenceRefusalReason[] {
  return VISUAL_EVIDENCE_REFUSAL_REASONS.filter((reason) => reasons.has(reason));
}

function errorMessage(reasons: readonly VisualEvidenceRefusalReason[]): string {
  return `invalid visual evidence: ${reasons.join(", ")}`;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function positiveInteger(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : null;
}

export type VisualEvidenceDeviceRefusalReason =
  | "missing-field"
  | "invalid-field";

export interface VisualEvidenceDeviceNormalization {
  device: VisualEvidenceDevice | null;
  reasons: VisualEvidenceDeviceRefusalReason[];
}

export function normalizeVisualEvidenceDevice(
  raw: unknown,
): VisualEvidenceDeviceNormalization {
  const reasons = new Set<VisualEvidenceDeviceRefusalReason>();
  if (raw === undefined || raw === null) {
    reasons.add("missing-field");
    return { device: null, reasons: ["missing-field"] };
  }
  if (!isPlainObject(raw)) {
    reasons.add("invalid-field");
    return { device: null, reasons: ["invalid-field"] };
  }
  const rawName = raw.name;
  const nameMissing = rawName === undefined || rawName === null;
  const widthMissing =
    raw.viewportWidth === undefined || raw.viewportWidth === null;
  const heightMissing =
    raw.viewportHeight === undefined || raw.viewportHeight === null;
  if (nameMissing || widthMissing || heightMissing) reasons.add("missing-field");
  const name = nonEmptyString(raw.name);
  if (!nameMissing) {
    if (typeof rawName !== "string") reasons.add("invalid-field");
    else if (!name) reasons.add("missing-field");
  }
  const viewportWidth = positiveInteger(raw.viewportWidth);
  if (!widthMissing && !viewportWidth) reasons.add("invalid-field");
  const viewportHeight = positiveInteger(raw.viewportHeight);
  if (!heightMissing && !viewportHeight) reasons.add("invalid-field");
  let pixelRatio: number | undefined;
  if (raw.pixelRatio !== undefined) {
    if (
      typeof raw.pixelRatio !== "number" ||
      !Number.isFinite(raw.pixelRatio) ||
      raw.pixelRatio <= 0
    )
      reasons.add("invalid-field");
    else pixelRatio = raw.pixelRatio;
  }
  if (!name || !viewportWidth || !viewportHeight || reasons.size > 0)
    return {
      device: null,
      reasons: (["missing-field", "invalid-field"] as const).filter((reason) =>
        reasons.has(reason),
      ),
    };
  return {
    device: {
      name,
      viewportWidth,
      viewportHeight,
      ...(pixelRatio !== undefined ? { pixelRatio } : {}),
    },
    reasons: [],
  };
}

function normalizeDevice(
  raw: unknown,
  reasons: Set<VisualEvidenceRefusalReason>,
): VisualEvidenceDevice | null {
  const normalized = normalizeVisualEvidenceDevice(raw);
  for (const reason of normalized.reasons) reasons.add(reason);
  return normalized.device;
}

export function visualEvidenceDeviceMatches(
  expected: VisualEvidenceDevice,
  actual: VisualEvidenceDevice,
): boolean {
  if (
    expected.name !== actual.name ||
    expected.viewportWidth !== actual.viewportWidth ||
    expected.viewportHeight !== actual.viewportHeight
  )
    return false;
  if (expected.pixelRatio === undefined && actual.pixelRatio === undefined)
    return true;
  return expected.pixelRatio === actual.pixelRatio;
}

export function summarizeVisualEvidence(
  metadata: VisualEvidenceMetadata,
): VisualEvidenceSummary {
  return {
    version: metadata.version,
    runId: metadata.runId,
    baseRef: metadata.baseRef,
    baseCommit: metadata.baseCommit,
    evaluatedCommit: metadata.evaluatedCommit,
    scenario: metadata.scenario,
    steps: [...metadata.steps],
    expectedResult: metadata.expectedResult,
    observedResult: metadata.observedResult,
    device: { ...metadata.device },
    format: metadata.format,
    width: metadata.width,
    height: metadata.height,
    bytes: metadata.bytes,
    checksum: metadata.checksum,
    role: "original",
  };
}

export function validateVisualEvidence(
  input: {
    metadata?: unknown;
    bytes?: unknown;
  },
  options: VisualEvidenceValidationOptions = {},
): VisualEvidenceValidation {
  const reasons = new Set<VisualEvidenceRefusalReason>();
  const raw = input.metadata;
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing-metadata"],
      error: errorMessage(["missing-metadata"]),
    };
  }

  // Secret-bearing metadata is refused before any value can be echoed back.
  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    serialized = "";
  }
  if (serialized && containsSensitiveText(serialized, options.knownSecrets))
    reasons.add("secret-detected");

  if (raw.version !== VISUAL_EVIDENCE_VERSION) {
    if (raw.version === undefined) reasons.add("missing-field");
    else reasons.add("invalid-field");
  }

  const runId = nonEmptyString(raw.runId);
  if (raw.runId === undefined || raw.runId === null) reasons.add("missing-field");
  else if (!runId)
    reasons.add(typeof raw.runId === "string" ? "missing-field" : "invalid-field");

  const baseRef = nonEmptyString(raw.baseRef);
  if (raw.baseRef === undefined || raw.baseRef === null)
    reasons.add("missing-field");
  else if (!baseRef)
    reasons.add(typeof raw.baseRef === "string" ? "missing-field" : "invalid-field");

  const baseCommit = nonEmptyString(raw.baseCommit);
  if (raw.baseCommit === undefined || raw.baseCommit === null)
    reasons.add("missing-field");
  else if (!baseCommit || !COMMIT_RE.test(baseCommit))
    reasons.add("invalid-field");

  const evaluatedCommit = nonEmptyString(raw.evaluatedCommit);
  if (raw.evaluatedCommit === undefined || raw.evaluatedCommit === null)
    reasons.add("missing-field");
  else if (!evaluatedCommit || !COMMIT_RE.test(evaluatedCommit))
    reasons.add("invalid-field");

  const scenario = nonEmptyString(raw.scenario);
  if (raw.scenario === undefined || raw.scenario === null)
    reasons.add("missing-field");
  else if (!scenario)
    reasons.add(
      typeof raw.scenario === "string" ? "missing-field" : "invalid-field",
    );

  let steps: string[] | null = null;
  if (raw.steps === undefined || raw.steps === null) {
    reasons.add("missing-field");
  } else if (!Array.isArray(raw.steps)) {
    reasons.add("invalid-field");
  } else if (raw.steps.length === 0) {
    reasons.add("missing-field");
  } else {
    const normalized: string[] = [];
    let invalid = false;
    for (const entry of raw.steps) {
      const value = nonEmptyString(entry);
      if (!value) {
        invalid = true;
        break;
      }
      normalized.push(value);
    }
    if (invalid) reasons.add("invalid-field");
    else steps = normalized;
  }

  const expectedResult =
    raw.expectedResult === undefined || raw.expectedResult === null
      ? (reasons.add("missing-field"), null)
      : nonEmptyString(raw.expectedResult);
  if (
    raw.expectedResult !== undefined &&
    raw.expectedResult !== null &&
    !expectedResult
  )
    reasons.add(
      typeof raw.expectedResult === "string"
        ? "missing-field"
        : "invalid-field",
    );
  const observedResult =
    raw.observedResult === undefined || raw.observedResult === null
      ? (reasons.add("missing-field"), null)
      : nonEmptyString(raw.observedResult);
  if (
    raw.observedResult !== undefined &&
    raw.observedResult !== null &&
    !observedResult
  )
    reasons.add(
      typeof raw.observedResult === "string"
        ? "missing-field"
        : "invalid-field",
    );

  const device = normalizeDevice(raw.device, reasons);

  const format = nonEmptyString(raw.format);
  if (raw.format === undefined || raw.format === null)
    reasons.add("missing-field");
  else if (!format)
    reasons.add(typeof raw.format === "string" ? "missing-field" : "invalid-field");
  else if (
    !(VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(format)
  )
    reasons.add("unsupported-format");

  const width = positiveInteger(raw.width);
  if (raw.width === undefined || raw.width === null) reasons.add("missing-field");
  else if (!width) reasons.add("invalid-field");

  const height = positiveInteger(raw.height);
  if (raw.height === undefined || raw.height === null)
    reasons.add("missing-field");
  else if (!height) reasons.add("invalid-field");

  const declaredBytes =
    typeof raw.bytes === "number" &&
    Number.isSafeInteger(raw.bytes) &&
    raw.bytes >= 0
      ? raw.bytes
      : null;
  if (raw.bytes === undefined || raw.bytes === null)
    reasons.add("missing-field");
  else if (declaredBytes === null) reasons.add("invalid-field");

  const checksum = typeof raw.checksum === "string" ? raw.checksum : null;
  if (raw.checksum === undefined || raw.checksum === null)
    reasons.add("missing-field");
  else if (!checksum || !SHA256_RE.test(checksum))
    reasons.add("checksum-mismatch");

  if (raw.role === undefined || raw.role === null) {
    reasons.add("missing-field");
  } else if (raw.role !== "original") {
    reasons.add("derivative-not-original");
  }
  for (const key of [
    "derivedFrom",
    "derivativeOf",
    "derivedFromChecksum",
    "thumbnailOf",
  ] as const) {
    const value = raw[key];
    if (value !== undefined && value !== null && value !== "") {
      reasons.add("derivative-not-original");
    }
  }
  if (
    raw.original === false ||
    raw.derived === true ||
    raw.thumbnail === true ||
    raw.kind === "thumbnail" ||
    raw.kind === "derivative"
  ) {
    reasons.add("derivative-not-original");
  }

  const bytes = asBytes(input.bytes);
  if (!bytes || bytes.byteLength === 0) {
    reasons.add("missing-image");
  } else {
    const maxBytes = options.maxBytes ?? VISUAL_EVIDENCE_MAX_BYTES;
    if (
      bytes.byteLength > maxBytes ||
      (declaredBytes !== null && declaredBytes > maxBytes)
    )
      reasons.add("size-exceeded");
    if (declaredBytes !== null && declaredBytes !== bytes.byteLength)
      reasons.add("size-mismatch");
    const inspection = inspectImageBytes(bytes);
    if (!inspection.ok) {
      reasons.add("invalid-image");
    } else {
      if (format && (VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(format)) {
        if (inspection.format !== format) reasons.add("format-mismatch");
      }
      if (
        width &&
        height &&
        (inspection.width !== width || inspection.height !== height)
      )
        reasons.add("dimensions-mismatch");
      if (inspection.width < (options.minWidth ?? VISUAL_EVIDENCE_MIN_WIDTH))
        reasons.add("dimensions-too-small");
      if (inspection.height < (options.minHeight ?? VISUAL_EVIDENCE_MIN_HEIGHT))
        reasons.add("dimensions-too-small");
    }
    if (checksum && SHA256_RE.test(checksum)) {
      if (visualEvidenceChecksum(bytes) !== checksum)
        reasons.add("checksum-mismatch");
    }
  }

  const expected = options.expected;
  if (expected) {
    if (
      (expected.runId !== undefined && runId !== expected.runId) ||
      (expected.baseRef !== undefined && baseRef !== expected.baseRef) ||
      (expected.baseCommit !== undefined && baseCommit !== expected.baseCommit) ||
      (expected.evaluatedCommit !== undefined &&
        evaluatedCommit !== expected.evaluatedCommit)
    )
      reasons.add("binding-mismatch");
  }

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0)
    return { ok: false, reasons: ordered, error: errorMessage(ordered) };

  const metadata: VisualEvidenceMetadata = {
    version: VISUAL_EVIDENCE_VERSION,
    runId: runId!,
    baseRef: baseRef!,
    baseCommit: baseCommit!,
    evaluatedCommit: evaluatedCommit!,
    scenario: scenario!,
    steps: steps!,
    expectedResult: expectedResult!,
    observedResult: observedResult!,
    device: device!,
    format: format as VisualEvidenceFormat,
    width: width!,
    height: height!,
    bytes: declaredBytes!,
    checksum: checksum!,
    role: "original",
  };
  return {
    ok: true,
    metadata,
    summary: summarizeVisualEvidence(metadata),
  };
}

export function createVisualEvidenceThumbnailMetadata(
  input: VisualEvidenceThumbnailInput,
): VisualEvidenceThumbnailMetadata {
  const bytes = asBytes(input.bytes);
  if (!bytes) throw new Error("visual evidence thumbnail bytes are required");
  const inspection = inspectImageBytes(bytes);
  if (!inspection.ok)
    throw new Error(`invalid visual evidence thumbnail: ${inspection.error}`);
  if (
    !(VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(
      inspection.format,
    )
  )
    throw new Error(
      `unsupported visual evidence thumbnail format: ${inspection.format}`,
    );
  return {
    version: VISUAL_EVIDENCE_VERSION,
    kind: VISUAL_EVIDENCE_THUMBNAIL_KIND,
    role: "derived",
    original: false,
    derivedFrom: input.originalChecksum,
    format: inspection.format,
    width: inspection.width,
    height: inspection.height,
    bytes: bytes.byteLength,
    checksum: visualEvidenceChecksum(bytes),
  };
}

export function validateVisualEvidenceThumbnail(
  input: {
    metadata?: unknown;
    bytes?: unknown;
  },
  options: VisualEvidenceThumbnailValidationOptions = {},
): VisualEvidenceThumbnailValidation {
  const reasons = new Set<VisualEvidenceRefusalReason>();
  const raw = input.metadata;
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      reasons: ["missing-metadata"],
      error: errorMessage(["missing-metadata"]),
    };
  }

  let serialized = "";
  try {
    serialized = JSON.stringify(raw);
  } catch {
    serialized = "";
  }
  if (serialized && containsSensitiveText(serialized, options.knownSecrets))
    reasons.add("secret-detected");

  if (raw.version !== VISUAL_EVIDENCE_VERSION) {
    if (raw.version === undefined) reasons.add("missing-field");
    else reasons.add("invalid-field");
  }

  if (raw.kind === undefined || raw.kind === null) reasons.add("missing-field");
  else if (raw.kind !== VISUAL_EVIDENCE_THUMBNAIL_KIND)
    reasons.add("invalid-field");

  if (raw.role === undefined || raw.role === null) reasons.add("missing-field");
  else if (raw.role !== "derived") reasons.add("not-derived");

  if (raw.original === undefined || raw.original === null)
    reasons.add("missing-field");
  else if (raw.original === true) reasons.add("not-derived");
  else if (raw.original !== false) reasons.add("invalid-field");

  const derivedFrom = nonEmptyString(raw.derivedFrom);
  if (raw.derivedFrom === undefined || raw.derivedFrom === null)
    reasons.add("missing-field");
  else if (!derivedFrom || !SHA256_RE.test(derivedFrom))
    reasons.add("invalid-field");

  const format = nonEmptyString(raw.format);
  if (raw.format === undefined || raw.format === null)
    reasons.add("missing-field");
  else if (!format)
    reasons.add(typeof raw.format === "string" ? "missing-field" : "invalid-field");
  else if (
    !(VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(format)
  )
    reasons.add("unsupported-format");

  const width = positiveInteger(raw.width);
  if (raw.width === undefined || raw.width === null) reasons.add("missing-field");
  else if (!width) reasons.add("invalid-field");

  const height = positiveInteger(raw.height);
  if (raw.height === undefined || raw.height === null)
    reasons.add("missing-field");
  else if (!height) reasons.add("invalid-field");

  const maxWidth =
    options.maxWidth ??
    options.expected?.maxWidth ??
    VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH;
  const maxHeight =
    options.maxHeight ??
    options.expected?.maxHeight ??
    VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT;
  if ((width && width > maxWidth) || (height && height > maxHeight))
    reasons.add("dimensions-too-large");

  const declaredBytes =
    typeof raw.bytes === "number" &&
    Number.isSafeInteger(raw.bytes) &&
    raw.bytes >= 0
      ? raw.bytes
      : null;
  if (raw.bytes === undefined || raw.bytes === null) reasons.add("missing-field");
  else if (declaredBytes === null) reasons.add("invalid-field");

  const checksum = typeof raw.checksum === "string" ? raw.checksum : null;
  if (raw.checksum === undefined || raw.checksum === null)
    reasons.add("missing-field");
  else if (!checksum || !SHA256_RE.test(checksum))
    reasons.add("checksum-mismatch");

  const bytes = asBytes(input.bytes);
  if (!bytes || bytes.byteLength === 0) {
    reasons.add("missing-image");
  } else {
    const maxBytes =
      options.maxBytes ??
      options.expected?.maxBytes ??
      VISUAL_EVIDENCE_THUMBNAIL_MAX_BYTES;
    if (
      bytes.byteLength > maxBytes ||
      (declaredBytes !== null && declaredBytes > maxBytes)
    )
      reasons.add("size-exceeded");
    if (declaredBytes !== null && declaredBytes !== bytes.byteLength)
      reasons.add("size-mismatch");
    const inspection = inspectImageBytes(bytes);
    if (!inspection.ok) {
      reasons.add("invalid-image");
    } else {
      if (
        format &&
        (VISUAL_EVIDENCE_ALLOWED_FORMATS as readonly string[]).includes(format)
      ) {
        if (inspection.format !== format) reasons.add("format-mismatch");
      }
      if (
        (width && inspection.width !== width) ||
        (height && inspection.height !== height)
      )
        reasons.add("dimensions-mismatch");
      if (
        inspection.width > (options.expected?.maxWidth ?? maxWidth) ||
        inspection.height > (options.expected?.maxHeight ?? maxHeight)
      )
        reasons.add("dimensions-too-large");
    }
    if (checksum && SHA256_RE.test(checksum)) {
      if (visualEvidenceChecksum(bytes) !== checksum)
        reasons.add("checksum-mismatch");
    }
  }

  const expected = options.expected;
  if (expected?.derivedFrom && derivedFrom !== expected.derivedFrom)
    reasons.add("derivation-mismatch");

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0)
    return { ok: false, reasons: ordered, error: errorMessage(ordered) };

  return {
    ok: true,
    metadata: {
      version: VISUAL_EVIDENCE_VERSION,
      kind: VISUAL_EVIDENCE_THUMBNAIL_KIND,
      role: "derived",
      original: false,
      derivedFrom: derivedFrom!,
      format: format as VisualEvidenceFormat,
      width: width!,
      height: height!,
      bytes: declaredBytes!,
      checksum: checksum!,
    },
  };
}

export interface VisualEvidenceLineView {
  id?: string;
  width?: unknown;
  height?: unknown;
  scenario?: unknown;
  device?: unknown;
  format?: unknown;
  bytes?: unknown;
  checksum?: unknown;
  baseRef?: unknown;
  baseCommit?: unknown;
  evaluatedCommit?: unknown;
  role?: unknown;
  kind?: unknown;
  original?: unknown;
  derivedFrom?: unknown;
  derivatives?: unknown;
}

export function formatVisualEvidenceLine(
  evidence: VisualEvidenceLineView,
): string {
  const roleLabel =
    evidence.role === "derived" || evidence.original === false
      ? "derivada (não original)"
      : "original";
  const width = evidence.width ?? "?";
  const height = evidence.height ?? "?";
  const scenario =
    typeof evidence.scenario === "string" && evidence.scenario.trim()
      ? evidence.scenario
      : "—";
  const rawDevice = isPlainObject(evidence.device) ? evidence.device : {};
  const name =
    typeof rawDevice.name === "string" && rawDevice.name.trim()
      ? rawDevice.name
      : "—";
  const viewportWidth = rawDevice.viewportWidth ?? "?";
  const viewportHeight = rawDevice.viewportHeight ?? "?";
  const pixelRatio =
    typeof rawDevice.pixelRatio === "number" && rawDevice.pixelRatio > 0
      ? ` @${rawDevice.pixelRatio}x`
      : "";
  const checksum =
    typeof evidence.checksum === "string" ? evidence.checksum : "—";
  const baseRef = typeof evidence.baseRef === "string" ? evidence.baseRef : "—";
  const baseCommit =
    typeof evidence.baseCommit === "string" ? evidence.baseCommit : "—";
  const evaluatedCommit =
    typeof evidence.evaluatedCommit === "string"
      ? evidence.evaluatedCommit
      : "—";
  const format =
    typeof evidence.format === "string" ? ` · formato ${evidence.format}` : "";
  return `${roleLabel} · ${width}×${height}${format} · ${scenario} · dispositivo ${name} ${viewportWidth}×${viewportHeight}${pixelRatio} · sha256 ${checksum} · base ${baseRef}@${baseCommit} · commit ${evaluatedCommit}`;
}

export function formatVisualEvidenceDerivativeLine(
  evidence: VisualEvidenceLineView,
): string {
  const width = evidence.width ?? "?";
  const height = evidence.height ?? "?";
  const kindLabel =
    evidence.kind === VISUAL_EVIDENCE_THUMBNAIL_KIND ? "miniatura" : "derivada";
  const format =
    typeof evidence.format === "string" ? ` · formato ${evidence.format}` : "";
  const checksum =
    typeof evidence.checksum === "string" ? evidence.checksum : "—";
  const derivedFrom =
    typeof evidence.derivedFrom === "string" ? evidence.derivedFrom : "—";
  return `derivada (não original) · ${kindLabel} · ${width}×${height}${format} · sha256 ${checksum} · derivada de ${derivedFrom}`;
}
