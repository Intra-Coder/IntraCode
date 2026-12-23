import type { QueryResultRow } from "pg";
import {
  VISUAL_EVIDENCE_THUMBNAIL_KIND,
  VISUAL_EVIDENCE_VERSION,
  isPlainObject,
  type VisualEvidenceDevice,
  type VisualEvidenceFormat,
  type VisualEvidenceMetadata,
  type VisualEvidenceThumbnailMetadata,
} from "@software-factory/core";

export interface VisualEvidenceDerivativeRecord
  extends VisualEvidenceThumbnailMetadata {
  id: string;
  evidenceId: string;
  runId: string;
  projectId: string;
  createdAt: string;
}

export interface VisualEvidenceDerivativeContent {
  record: VisualEvidenceDerivativeRecord;
  bytes: Buffer;
}

export interface VisualEvidenceRecord extends VisualEvidenceMetadata {
  id: string;
  projectId: string;
  createdAt: string;
  derivatives?: VisualEvidenceDerivativeRecord[];
}

export interface VisualEvidenceOriginalRecord {
  record: VisualEvidenceRecord;
  bytes: Buffer;
}

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function deviceFromRow(row: QueryResultRow): VisualEvidenceDevice {
  const metadata = isPlainObject(row.metadata) ? row.metadata : {};
  const device = isPlainObject(metadata.device) ? metadata.device : {};
  return {
    name:
      typeof device.name === "string" ? device.name : String(row.device_name),
    viewportWidth:
      typeof device.viewportWidth === "number"
        ? device.viewportWidth
        : Number(row.viewport_width),
    viewportHeight:
      typeof device.viewportHeight === "number"
        ? device.viewportHeight
        : Number(row.viewport_height),
    ...(typeof device.pixelRatio === "number"
      ? { pixelRatio: device.pixelRatio }
      : {}),
  };
}

export function rowToVisualEvidence(
  row: QueryResultRow,
): VisualEvidenceRecord {
  const metadata = isPlainObject(row.metadata) ? row.metadata : {};
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    createdAt: toIsoTimestamp(row.created_at),
    version: VISUAL_EVIDENCE_VERSION,
    runId: String(row.run_id),
    baseRef:
      typeof metadata.baseRef === "string"
        ? metadata.baseRef
        : String(row.base_ref),
    baseCommit:
      typeof metadata.baseCommit === "string"
        ? metadata.baseCommit
        : String(row.base_commit),
    evaluatedCommit:
      typeof metadata.evaluatedCommit === "string"
        ? metadata.evaluatedCommit
        : String(row.evaluated_commit),
    scenario:
      typeof metadata.scenario === "string"
        ? metadata.scenario
        : String(row.scenario),
    steps: Array.isArray(metadata.steps)
      ? metadata.steps.filter((step): step is string => typeof step === "string")
      : [],
    expectedResult:
      typeof metadata.expectedResult === "string" ? metadata.expectedResult : "",
    observedResult:
      typeof metadata.observedResult === "string" ? metadata.observedResult : "",
    device: deviceFromRow(row),
    format: String(row.format) as VisualEvidenceFormat,
    width: Number(row.width),
    height: Number(row.height),
    bytes: Number(row.bytes),
    checksum: String(row.checksum),
    role: "original",
  };
}

export function rowToVisualEvidenceDerivative(
  row: QueryResultRow,
): VisualEvidenceDerivativeRecord {
  const metadata = isPlainObject(row.metadata) ? row.metadata : {};
  return {
    id: String(row.id),
    evidenceId: String(row.evidence_id),
    runId: String(row.run_id),
    projectId: String(row.project_id),
    createdAt: toIsoTimestamp(row.created_at),
    version: VISUAL_EVIDENCE_VERSION,
    kind: VISUAL_EVIDENCE_THUMBNAIL_KIND,
    role: "derived",
    original: false,
    derivedFrom:
      typeof metadata.derivedFrom === "string"
        ? metadata.derivedFrom
        : String(row.derived_from),
    format: String(row.format) as VisualEvidenceFormat,
    width: Number(row.width),
    height: Number(row.height),
    bytes: Number(row.bytes),
    checksum: String(row.checksum),
  };
}

export function visualEvidenceDerivativeMetadata(
  record: VisualEvidenceDerivativeRecord,
): VisualEvidenceThumbnailMetadata {
  return {
    version: record.version,
    kind: record.kind,
    role: record.role,
    original: record.original,
    derivedFrom: record.derivedFrom,
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
  };
}

export function visualEvidenceDerivativeEventData(
  record: VisualEvidenceDerivativeRecord,
): Record<string, unknown> {
  return {
    evidenceId: record.evidenceId,
    derivativeId: record.id,
    runId: record.runId,
    projectId: record.projectId,
    kind: record.kind,
    role: record.role,
    original: record.original,
    derivedFrom: record.derivedFrom,
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
  };
}

export function visualEvidenceMetadata(
  record: VisualEvidenceRecord,
): VisualEvidenceMetadata {
  return {
    version: record.version,
    runId: record.runId,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    scenario: record.scenario,
    steps: [...record.steps],
    expectedResult: record.expectedResult,
    observedResult: record.observedResult,
    device: { ...record.device },
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
    role: "original",
  };
}

export function visualEvidenceEventData(
  record: VisualEvidenceRecord,
): Record<string, unknown> {
  return {
    evidenceId: record.id,
    runId: record.runId,
    projectId: record.projectId,
    scenario: record.scenario,
    device: record.device,
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
    baseRef: record.baseRef,
    baseCommit: record.baseCommit,
    evaluatedCommit: record.evaluatedCommit,
    role: "original",
  };
}
