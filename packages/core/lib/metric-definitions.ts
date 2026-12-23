import { isRecord } from "./decision-helpers";
import {
  DELIVERY_FLOW_DEFINITION_ID,
  buildDeliveryFlowMetricDefinition,
  deliveryFlowMetricDefinitionHash,
  parseDeliveryFlowMetricDefinitionRegistration,
  planDeliveryFlowMetricDefinitionVersion,
  validateDeliveryFlowMetricDefinitionContent,
  type DeliveryFlowDefinitionVersionPlan,
  type DeliveryFlowMetricDefinition,
  type DeliveryFlowMetricDefinitionContent,
  type DeliveryFlowMetricDefinitionRegistration,
  type DeliveryFlowMetricDefinitionValidation,
  type DeliveryFlowMetricValues,
  type DeliveryFlowMetricsResult,
} from "./delivery-metrics";
import {
  RELIABILITY_DEFINITION_ID,
  buildReliabilityMetricDefinition,
  parseReliabilityMetricDefinitionRegistration,
  planReliabilityMetricDefinitionVersion,
  reliabilityMetricDefinitionHash,
  validateReliabilityMetricDefinitionContent,
  type ReliabilityDefinitionVersionPlan,
  type ReliabilityMetricDefinition,
  type ReliabilityMetricDefinitionContent,
  type ReliabilityMetricDefinitionRegistration,
  type ReliabilityMetricDefinitionValidation,
  type ReliabilityMetricValues,
  type ReliabilityMetricsResult,
} from "./reliability-metrics";

export const METRIC_DEFINITION_IDS = [
  DELIVERY_FLOW_DEFINITION_ID,
  RELIABILITY_DEFINITION_ID,
] as const;
export type MetricDefinitionId = (typeof METRIC_DEFINITION_IDS)[number];

export type AnyMetricDefinitionContent =
  | DeliveryFlowMetricDefinitionContent
  | ReliabilityMetricDefinitionContent;
export type AnyMetricDefinition =
  | DeliveryFlowMetricDefinition
  | ReliabilityMetricDefinition;
export type AnyMetricDefinitionRegistration =
  | DeliveryFlowMetricDefinitionRegistration
  | ReliabilityMetricDefinitionRegistration;
export type AnyMetricDefinitionValidation =
  | DeliveryFlowMetricDefinitionValidation
  | ReliabilityMetricDefinitionValidation;
export type AnyMetricDefinitionVersionPlan =
  | DeliveryFlowDefinitionVersionPlan
  | ReliabilityDefinitionVersionPlan;
export type AnyMetricValues = DeliveryFlowMetricValues | ReliabilityMetricValues;
export type AnyMetricsResult = DeliveryFlowMetricsResult | ReliabilityMetricsResult;

export function isMetricDefinitionId(
  value: unknown,
): value is MetricDefinitionId {
  return (
    typeof value === "string" &&
    (METRIC_DEFINITION_IDS as readonly string[]).includes(value)
  );
}

export function validateMetricDefinitionContent(
  raw: unknown,
): AnyMetricDefinitionValidation {
  if (!isRecord(raw)) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: ["definition must be an object"],
    };
  }
  if (!isMetricDefinitionId(raw.id)) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: [
        `$.id must be one of ${METRIC_DEFINITION_IDS.join(", ")}`,
      ],
    };
  }
  if (raw.id === DELIVERY_FLOW_DEFINITION_ID) {
    return validateDeliveryFlowMetricDefinitionContent(raw);
  }
  return validateReliabilityMetricDefinitionContent(raw);
}

export function parseMetricDefinitionRegistration(
  raw: unknown,
): AnyMetricDefinitionRegistration {
  if (!isRecord(raw)) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: ["definition must be an object"],
    };
  }
  if (!isMetricDefinitionId(raw.id)) {
    return {
      ok: false,
      reasons: ["invalid-definition"],
      errors: [
        `$.id must be one of ${METRIC_DEFINITION_IDS.join(", ")}`,
      ],
    };
  }
  if (raw.id === DELIVERY_FLOW_DEFINITION_ID) {
    return parseDeliveryFlowMetricDefinitionRegistration(raw);
  }
  return parseReliabilityMetricDefinitionRegistration(raw);
}

export function buildMetricDefinition(
  content: AnyMetricDefinitionContent,
  version: number,
): AnyMetricDefinition {
  if (!isMetricDefinitionId(content.id)) {
    throw new Error(
      `unknown metric definition id: ${String((content as { id?: unknown }).id)}`,
    );
  }
  if (content.id === DELIVERY_FLOW_DEFINITION_ID) {
    return buildDeliveryFlowMetricDefinition(
      content as DeliveryFlowMetricDefinitionContent,
      version,
    );
  }
  return buildReliabilityMetricDefinition(
    content as ReliabilityMetricDefinitionContent,
    version,
  );
}

export function metricDefinitionHash(
  content: AnyMetricDefinitionContent,
  version: number,
): string {
  if (content.id === DELIVERY_FLOW_DEFINITION_ID) {
    return deliveryFlowMetricDefinitionHash(
      content as DeliveryFlowMetricDefinitionContent,
      version,
    );
  }
  if (content.id === RELIABILITY_DEFINITION_ID) {
    return reliabilityMetricDefinitionHash(
      content as ReliabilityMetricDefinitionContent,
      version,
    );
  }
  throw new Error(
    `unknown metric definition id: ${String((content as { id?: unknown }).id)}`,
  );
}

export function planMetricDefinitionVersion(input: {
  content: AnyMetricDefinitionContent;
  existing: readonly AnyMetricDefinition[];
  requestedVersion?: number | null;
}): AnyMetricDefinitionVersionPlan {
  const id = input.content.id;
  if (!isMetricDefinitionId(id)) {
    throw new Error(`unknown metric definition id: ${String(id)}`);
  }
  if (id === DELIVERY_FLOW_DEFINITION_ID) {
    const existing = input.existing.filter(
      (entry): entry is DeliveryFlowMetricDefinition =>
        entry.id === DELIVERY_FLOW_DEFINITION_ID,
    );
    return planDeliveryFlowMetricDefinitionVersion({
      content: input.content as DeliveryFlowMetricDefinitionContent,
      existing,
      requestedVersion: input.requestedVersion,
    });
  }
  const existing = input.existing.filter(
    (entry): entry is ReliabilityMetricDefinition =>
      entry.id === RELIABILITY_DEFINITION_ID,
  );
  return planReliabilityMetricDefinitionVersion({
    content: input.content as ReliabilityMetricDefinitionContent,
    existing,
    requestedVersion: input.requestedVersion,
  });
}
