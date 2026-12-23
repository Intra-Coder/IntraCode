import { describe, expect, test } from "bun:test";
import {
  DELIVERY_FLOW_DEFINITION_CONTENT_V1,
  DELIVERY_FLOW_DEFINITION_V1,
  METRIC_DEFINITION_IDS,
  RELIABILITY_DEFINITION_CONTENT_V1,
  RELIABILITY_DEFINITION_V1,
  buildMetricDefinition,
  isMetricDefinitionId,
  metricDefinitionHash,
  parseMetricDefinitionRegistration,
  planMetricDefinitionVersion,
  validateMetricDefinitionContent,
} from "../index";

describe("generic versioned metric definition registry", () => {
  test("dispatches validation and hashing by known definition id", () => {
    expect([...METRIC_DEFINITION_IDS]).toEqual(["delivery-flow", "reliability"]);
    expect(isMetricDefinitionId("delivery-flow")).toBe(true);
    expect(isMetricDefinitionId("reliability")).toBe(true);
    expect(isMetricDefinitionId("unknown")).toBe(false);

    const delivery = validateMetricDefinitionContent(
      DELIVERY_FLOW_DEFINITION_CONTENT_V1,
    );
    expect(delivery).toMatchObject({ ok: true });
    if (delivery.ok) {
      expect(delivery.content.id).toBe("delivery-flow");
      expect(metricDefinitionHash(delivery.content, 1)).toBe(
        DELIVERY_FLOW_DEFINITION_V1.hash,
      );
    }
    const reliability = validateMetricDefinitionContent(
      RELIABILITY_DEFINITION_CONTENT_V1,
    );
    expect(reliability).toMatchObject({ ok: true });
    if (reliability.ok) {
      expect(reliability.content.id).toBe("reliability");
      expect(metricDefinitionHash(reliability.content, 1)).toBe(
        RELIABILITY_DEFINITION_V1.hash,
      );
    }
    expect(
      validateMetricDefinitionContent({
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
        id: "unknown",
      }),
    ).toMatchObject({ ok: false });
    expect(validateMetricDefinitionContent(null)).toMatchObject({ ok: false });
    expect(validateMetricDefinitionContent([])).toMatchObject({ ok: false });
  });

  test("parses registrations and plans new versions per definition id", () => {
    const parsedReliability = parseMetricDefinitionRegistration({
      ...RELIABILITY_DEFINITION_CONTENT_V1,
      version: 2,
    });
    expect(parsedReliability).toMatchObject({ ok: true, requestedVersion: 2 });
    if (parsedReliability.ok) {
      expect(parsedReliability.content.id).toBe("reliability");
    }
    expect(
      parseMetricDefinitionRegistration({
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        version: -1,
      }),
    ).toMatchObject({ ok: false });
    expect(
      parseMetricDefinitionRegistration({
        ...DELIVERY_FLOW_DEFINITION_CONTENT_V1,
        id: "unknown",
      }),
    ).toMatchObject({ ok: false });

    const builtReliability = buildMetricDefinition(
      RELIABILITY_DEFINITION_CONTENT_V1,
      1,
    );
    expect(builtReliability.hash).toBe(RELIABILITY_DEFINITION_V1.hash);

    const planned = planMetricDefinitionVersion({
      content: RELIABILITY_DEFINITION_CONTENT_V1,
      existing: [DELIVERY_FLOW_DEFINITION_V1, RELIABILITY_DEFINITION_V1],
    });
    expect(planned).toMatchObject({
      ok: true,
      action: "existing",
      definition: { id: "reliability", version: 1 },
    });
    const changed = planMetricDefinitionVersion({
      content: {
        ...RELIABILITY_DEFINITION_CONTENT_V1,
        title: "Métricas de confiabilidade (v2)",
      },
      existing: [DELIVERY_FLOW_DEFINITION_V1, RELIABILITY_DEFINITION_V1],
    });
    expect(changed.ok).toBe(true);
    if (changed.ok) {
      expect(changed.action).toBe("created");
      expect(changed.definition.id).toBe("reliability");
      expect(changed.definition.version).toBe(2);
      expect(changed.definition.hash).not.toBe(RELIABILITY_DEFINITION_V1.hash);
    }
    expect(
      planMetricDefinitionVersion({
        content: RELIABILITY_DEFINITION_CONTENT_V1,
        existing: [DELIVERY_FLOW_DEFINITION_V1, RELIABILITY_DEFINITION_V1],
        requestedVersion: 3,
      }),
    ).toMatchObject({ ok: false, reason: "version-conflict" });
    expect(
      planMetricDefinitionVersion({
        content: RELIABILITY_DEFINITION_CONTENT_V1,
        existing: [RELIABILITY_DEFINITION_V1],
        requestedVersion: 0,
      }),
    ).toMatchObject({ ok: false, reason: "invalid-version" });
  });
});
