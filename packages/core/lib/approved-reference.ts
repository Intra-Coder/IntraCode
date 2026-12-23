import { isPlainObject } from "./context";
import { containsSensitiveText } from "./redaction";
import {
  VISUAL_EVIDENCE_ALLOWED_FORMATS,
  VISUAL_EVIDENCE_MAX_BYTES,
  VISUAL_EVIDENCE_MIN_HEIGHT,
  VISUAL_EVIDENCE_MIN_WIDTH,
  inspectImageBytes,
  normalizeVisualEvidenceDevice,
  visualEvidenceChecksum,
  type VisualEvidenceFormat,
} from "./visual-evidence";

export const APPROVED_REFERENCE_ARTIFACT_KIND = "approved-reference";
export const APPROVED_REFERENCE_VERSION = 1;
export const APPROVED_REFERENCE_SOURCE_KINDS = [
  "prototype",
  "design-system",
] as const;
export type ApprovedReferenceSourceKind =
  (typeof APPROVED_REFERENCE_SOURCE_KINDS)[number];
export const APPROVED_REFERENCE_ALLOWED_FORMATS =
  VISUAL_EVIDENCE_ALLOWED_FORMATS;
export type ApprovedReferenceFormat = VisualEvidenceFormat;
export const APPROVED_REFERENCE_MAX_BYTES = VISUAL_EVIDENCE_MAX_BYTES;
export const APPROVED_REFERENCE_MIN_WIDTH = VISUAL_EVIDENCE_MIN_WIDTH;
export const APPROVED_REFERENCE_MIN_HEIGHT = VISUAL_EVIDENCE_MIN_HEIGHT;

export const APPROVED_REFERENCE_REFUSAL_REASONS = [
  "missing-metadata",
  "missing-field",
  "missing-image",
  "invalid-field",
  "unsupported-format",
  "format-mismatch",
  "invalid-image",
  "size-exceeded",
  "size-mismatch",
  "dimensions-mismatch",
  "dimensions-too-small",
  "checksum-mismatch",
  "project-mismatch",
  "secret-detected",
] as const;

export type ApprovedReferenceRefusalReason =
  (typeof APPROVED_REFERENCE_REFUSAL_REASONS)[number];

export interface ApprovedReferenceDevice {
  name: string;
  viewportWidth: number;
  viewportHeight: number;
  pixelRatio?: number;
}

export interface ApprovedReferenceMetadata {
  version: 1;
  projectId: string;
  scenario: string;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  device: ApprovedReferenceDevice;
  format: ApprovedReferenceFormat;
  width: number;
  height: number;
  bytes: number;
  checksum: string;
}

export interface ApprovedReferenceInput {
  bytes: Uint8Array;
  projectId: string;
  scenario: string;
  source: string;
  sourceKind: ApprovedReferenceSourceKind;
  device: ApprovedReferenceDevice;
}

export interface ApprovedReferenceValidationOptions {
  expectedProjectId?: string | null;
  maxBytes?: number;
  minWidth?: number;
  minHeight?: number;
  knownSecrets?: readonly (string | null | undefined)[];
}

export type ApprovedReferenceValidation =
  | { ok: true; metadata: ApprovedReferenceMetadata }
  | {
      ok: false;
      reasons: ApprovedReferenceRefusalReason[];
      error: string;
    };

const SHA256_RE = /^[a-f0-9]{64}$/;

function orderedReasons(
  reasons: Set<ApprovedReferenceRefusalReason>,
): ApprovedReferenceRefusalReason[] {
  return APPROVED_REFERENCE_REFUSAL_REASONS.filter((reason) =>
    reasons.has(reason),
  );
}

function errorMessage(
  reasons: readonly ApprovedReferenceRefusalReason[],
): string {
  return `invalid approved reference: ${reasons.join(", ")}`;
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

function normalizeDevice(
  raw: unknown,
  reasons: Set<ApprovedReferenceRefusalReason>,
): ApprovedReferenceDevice | null {
  const normalized = normalizeVisualEvidenceDevice(raw);
  for (const reason of normalized.reasons) reasons.add(reason);
  return normalized.device;
}

export function createApprovedReferenceMetadata(
  input: ApprovedReferenceInput,
): ApprovedReferenceMetadata {
  const bytes = input.bytes instanceof Uint8Array ? input.bytes : null;
  if (!bytes) throw new Error("approved reference bytes are required");
  const inspection = inspectImageBytes(bytes);
  if (!inspection.ok)
    throw new Error(`invalid approved reference image: ${inspection.error}`);
  if (
    !(APPROVED_REFERENCE_ALLOWED_FORMATS as readonly string[]).includes(
      inspection.format,
    )
  )
    throw new Error(
      `unsupported approved reference format: ${inspection.format}`,
    );
  return {
    version: APPROVED_REFERENCE_VERSION,
    projectId: input.projectId,
    scenario: input.scenario,
    source: input.source,
    sourceKind: input.sourceKind,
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
  };
}

export function validateApprovedReference(
  input: {
    metadata?: unknown;
    bytes?: unknown;
  },
  options: ApprovedReferenceValidationOptions = {},
): ApprovedReferenceValidation {
  const reasons = new Set<ApprovedReferenceRefusalReason>();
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

  if (raw.version !== APPROVED_REFERENCE_VERSION) {
    if (raw.version === undefined) reasons.add("missing-field");
    else reasons.add("invalid-field");
  }

  const projectId = nonEmptyString(raw.projectId);
  if (raw.projectId === undefined || raw.projectId === null)
    reasons.add("missing-field");
  else if (!projectId)
    reasons.add(
      typeof raw.projectId === "string" ? "missing-field" : "invalid-field",
    );

  const scenario = nonEmptyString(raw.scenario);
  if (raw.scenario === undefined || raw.scenario === null)
    reasons.add("missing-field");
  else if (!scenario)
    reasons.add(
      typeof raw.scenario === "string" ? "missing-field" : "invalid-field",
    );

  const source = nonEmptyString(raw.source);
  if (raw.source === undefined || raw.source === null) reasons.add("missing-field");
  else if (!source)
    reasons.add(typeof raw.source === "string" ? "missing-field" : "invalid-field");

  const sourceKind = nonEmptyString(raw.sourceKind);
  if (raw.sourceKind === undefined || raw.sourceKind === null)
    reasons.add("missing-field");
  else if (
    !sourceKind ||
    !(APPROVED_REFERENCE_SOURCE_KINDS as readonly string[]).includes(
      sourceKind,
    )
  )
    reasons.add("invalid-field");

  const device = normalizeDevice(raw.device, reasons);

  const format = nonEmptyString(raw.format);
  if (raw.format === undefined || raw.format === null)
    reasons.add("missing-field");
  else if (!format)
    reasons.add(typeof raw.format === "string" ? "missing-field" : "invalid-field");
  else if (
    !(APPROVED_REFERENCE_ALLOWED_FORMATS as readonly string[]).includes(format)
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
  if (raw.bytes === undefined || raw.bytes === null) reasons.add("missing-field");
  else if (declaredBytes === null) reasons.add("invalid-field");

  const checksum = typeof raw.checksum === "string" ? raw.checksum : null;
  if (raw.checksum === undefined || raw.checksum === null)
    reasons.add("missing-field");
  else if (!checksum || !SHA256_RE.test(checksum))
    reasons.add("checksum-mismatch");

  const bytes =
    input.bytes instanceof Uint8Array ? input.bytes : null;
  if (!bytes || bytes.byteLength === 0) {
    reasons.add("missing-image");
  } else {
    const maxBytes = options.maxBytes ?? APPROVED_REFERENCE_MAX_BYTES;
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
        (APPROVED_REFERENCE_ALLOWED_FORMATS as readonly string[]).includes(
          format,
        )
      ) {
        if (inspection.format !== format) reasons.add("format-mismatch");
      }
      if (
        width &&
        height &&
        (inspection.width !== width || inspection.height !== height)
      )
        reasons.add("dimensions-mismatch");
      if (inspection.width < (options.minWidth ?? APPROVED_REFERENCE_MIN_WIDTH))
        reasons.add("dimensions-too-small");
      if (inspection.height < (options.minHeight ?? APPROVED_REFERENCE_MIN_HEIGHT))
        reasons.add("dimensions-too-small");
    }
    if (checksum && SHA256_RE.test(checksum)) {
      if (visualEvidenceChecksum(bytes) !== checksum)
        reasons.add("checksum-mismatch");
    }
  }

  if (
    options.expectedProjectId !== undefined &&
    options.expectedProjectId !== null &&
    projectId !== options.expectedProjectId
  )
    reasons.add("project-mismatch");

  const ordered = orderedReasons(reasons);
  if (ordered.length > 0)
    return { ok: false, reasons: ordered, error: errorMessage(ordered) };

  const metadata: ApprovedReferenceMetadata = {
    version: APPROVED_REFERENCE_VERSION,
    projectId: projectId!,
    scenario: scenario!,
    source: source!,
    sourceKind: sourceKind as ApprovedReferenceSourceKind,
    device: device!,
    format: format as ApprovedReferenceFormat,
    width: width!,
    height: height!,
    bytes: declaredBytes!,
    checksum: checksum!,
  };
  return { ok: true, metadata };
}

export interface ApprovedReferenceLineView {
  id?: string;
  referenceVersion?: unknown;
  projectId?: unknown;
  scenario?: unknown;
  source?: unknown;
  sourceKind?: unknown;
  device?: unknown;
  format?: unknown;
  width?: unknown;
  height?: unknown;
  bytes?: unknown;
  checksum?: unknown;
}

function displayValue(value: unknown, fallback = "—"): string {
  if (value === undefined || value === null) return fallback;
  if (typeof value === "string") return value.trim() ? value : fallback;
  return String(value);
}

export function formatApprovedReferenceLine(
  reference: ApprovedReferenceLineView,
): string {
  const rawDevice = isPlainObject(reference.device) ? reference.device : {};
  const name = displayValue(rawDevice.name);
  const viewportWidth = displayValue(rawDevice.viewportWidth, "?");
  const viewportHeight = displayValue(rawDevice.viewportHeight, "?");
  const pixelRatio =
    typeof rawDevice.pixelRatio === "number" && rawDevice.pixelRatio > 0
      ? ` @${rawDevice.pixelRatio}x`
      : "";
  const version = displayValue(reference.referenceVersion, "?");
  const width = displayValue(reference.width, "?");
  const height = displayValue(reference.height, "?");
  return [
    `v${version}`,
    `projeto ${displayValue(reference.projectId)}`,
    `cenário ${displayValue(reference.scenario)}`,
    `origem ${displayValue(reference.sourceKind)} ${displayValue(reference.source)}`,
    `dispositivo ${name} ${viewportWidth}×${viewportHeight}${pixelRatio}`,
    `${width}×${height}`,
    `formato ${displayValue(reference.format)}`,
    `${displayValue(reference.bytes)} B`,
    `sha256 ${displayValue(reference.checksum)}`,
  ].join(" · ");
}
