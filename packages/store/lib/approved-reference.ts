import type { QueryResultRow } from "pg";
import {
  APPROVED_REFERENCE_VERSION,
  isPlainObject,
  type ApprovedReferenceDevice,
  type ApprovedReferenceFormat,
  type ApprovedReferenceMetadata,
  type ApprovedReferenceSourceKind,
} from "@software-factory/core";

export interface ApprovedReferenceRecord extends ApprovedReferenceMetadata {
  id: string;
  referenceVersion: number;
  createdAt: string;
}

export interface ApprovedReferenceOriginalRecord {
  record: ApprovedReferenceRecord;
  bytes: Buffer;
}

export interface ApprovedReferenceListFilter {
  projectId: string;
  scenario?: string;
  deviceName?: string;
  viewportWidth?: number;
  viewportHeight?: number;
}

function toIsoTimestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function deviceFromRow(row: QueryResultRow): ApprovedReferenceDevice {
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

export function rowToApprovedReference(
  row: QueryResultRow,
): ApprovedReferenceRecord {
  const metadata = isPlainObject(row.metadata) ? row.metadata : {};
  return {
    id: String(row.id),
    referenceVersion: Number(row.reference_version),
    createdAt: toIsoTimestamp(row.created_at),
    version: APPROVED_REFERENCE_VERSION,
    projectId:
      typeof metadata.projectId === "string"
        ? metadata.projectId
        : String(row.project_id),
    scenario:
      typeof metadata.scenario === "string"
        ? metadata.scenario
        : String(row.scenario),
    source:
      typeof metadata.source === "string"
        ? metadata.source
        : String(row.source),
    sourceKind:
      typeof metadata.sourceKind === "string"
        ? (metadata.sourceKind as ApprovedReferenceSourceKind)
        : (String(row.source_kind) as ApprovedReferenceSourceKind),
    device: deviceFromRow(row),
    format: String(row.format) as ApprovedReferenceFormat,
    width: Number(row.width),
    height: Number(row.height),
    bytes: Number(row.bytes),
    checksum: String(row.checksum),
  };
}

export function approvedReferenceMetadata(
  record: ApprovedReferenceRecord,
): ApprovedReferenceMetadata {
  return {
    version: record.version,
    projectId: record.projectId,
    scenario: record.scenario,
    source: record.source,
    sourceKind: record.sourceKind,
    device: { ...record.device },
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
  };
}

export function approvedReferenceEventData(
  record: ApprovedReferenceRecord,
): Record<string, unknown> {
  return {
    referenceId: record.id,
    projectId: record.projectId,
    referenceVersion: record.referenceVersion,
    scenario: record.scenario,
    source: record.source,
    sourceKind: record.sourceKind,
    device: record.device,
    format: record.format,
    width: record.width,
    height: record.height,
    bytes: record.bytes,
    checksum: record.checksum,
  };
}
