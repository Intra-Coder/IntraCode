import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  APPROVED_REFERENCE_ALLOWED_FORMATS,
  APPROVED_REFERENCE_ARTIFACT_KIND,
  APPROVED_REFERENCE_MAX_BYTES,
  APPROVED_REFERENCE_MIN_HEIGHT,
  APPROVED_REFERENCE_MIN_WIDTH,
  APPROVED_REFERENCE_REFUSAL_REASONS,
  APPROVED_REFERENCE_SOURCE_KINDS,
  APPROVED_REFERENCE_VERSION,
  createApprovedReferenceMetadata,
  formatApprovedReferenceLine,
  validateApprovedReference,
  type ApprovedReferenceMetadata,
} from "../index";

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

function makePng(width: number, height: number): Uint8Array {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1)
    raw[row * (width * 4 + 1) + 1] = row % 256;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", deflateSync(raw)),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function makeJpeg(width: number, height: number): Uint8Array {
  const sof = Buffer.alloc(19);
  sof[0] = 0xff;
  sof[1] = 0xc0;
  sof.writeUInt16BE(17, 2);
  sof[4] = 8;
  sof.writeUInt16BE(height, 5);
  sof.writeUInt16BE(width, 7);
  sof[9] = 3;
  sof[10] = 1;
  sof[11] = 0x22;
  sof[12] = 0;
  sof[13] = 2;
  sof[14] = 0x11;
  sof[15] = 1;
  sof[16] = 3;
  sof[17] = 0x11;
  sof[18] = 1;
  return Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    sof,
    Buffer.from([0xff, 0xd9]),
  ]);
}

const projectId = "exemplo";

function validMetadata(
  bytes: Uint8Array = makePng(640, 480),
): ApprovedReferenceMetadata {
  return createApprovedReferenceMetadata({
    bytes,
    projectId,
    scenario: "checkout com carrinho válido",
    source: "https://design.exemplo.fixture/checkout-v2",
    sourceKind: "prototype",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });
}

describe("approved reference contract", () => {
  test("accepts a reference image with verified format, dimensions, bytes and SHA-256", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    expect(metadata.version).toBe(APPROVED_REFERENCE_VERSION);
    expect(metadata.projectId).toBe(projectId);
    expect(metadata.scenario).toBe("checkout com carrinho válido");
    expect(metadata.source).toBe("https://design.exemplo.fixture/checkout-v2");
    expect(metadata.sourceKind).toBe("prototype");
    expect(metadata.format).toBe("image/png");
    expect(metadata.width).toBe(640);
    expect(metadata.height).toBe(480);
    expect(metadata.bytes).toBe(bytes.byteLength);
    expect(metadata.checksum).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );

    const result = validateApprovedReference({ metadata, bytes });
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.metadata).toEqual(metadata);

    expect(APPROVED_REFERENCE_ARTIFACT_KIND).toBe("approved-reference");
    expect(APPROVED_REFERENCE_SOURCE_KINDS).toEqual([
      "prototype",
      "design-system",
    ]);
    expect(APPROVED_REFERENCE_ALLOWED_FORMATS).toEqual([
      "image/png",
      "image/jpeg",
    ]);
    expect(APPROVED_REFERENCE_MIN_WIDTH).toBe(320);
    expect(APPROVED_REFERENCE_MIN_HEIGHT).toBe(240);
    expect(APPROVED_REFERENCE_MAX_BYTES).toBe(10 * 1024 * 1024);
    expect(APPROVED_REFERENCE_REFUSAL_REASONS).toContain(
      "checksum-mismatch",
    );
  });

  test("accepts concise JPEG design-system references with trimmed fields", () => {
    const bytes = makeJpeg(390, 844);
    const metadata = createApprovedReferenceMetadata({
      bytes,
      projectId: " exemplo ",
      scenario: " checkout mobile ",
      source: " design-system/checkout@v3 ",
      sourceKind: "design-system",
      device: {
        name: "mobile-safari",
        viewportWidth: 390,
        viewportHeight: 844,
        pixelRatio: 3,
      },
    });
    const result = validateApprovedReference({ metadata, bytes });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.metadata.projectId).toBe("exemplo");
      expect(result.metadata.scenario).toBe("checkout mobile");
      expect(result.metadata.source).toBe("design-system/checkout@v3");
      expect(result.metadata.sourceKind).toBe("design-system");
      expect(result.metadata.format).toBe("image/jpeg");
      expect(result.metadata.width).toBe(390);
      expect(result.metadata.height).toBe(844);
      expect(result.metadata.device.pixelRatio).toBe(3);
    }
  });

  test("rejects missing metadata, required fields and invalid source/device values", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const missing = validateApprovedReference({ metadata: null, bytes });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("missing-metadata");

    for (const field of [
      "version",
      "projectId",
      "scenario",
      "source",
      "sourceKind",
      "device",
      "format",
      "width",
      "height",
      "bytes",
      "checksum",
    ] as const) {
      const raw = { ...metadata } as Record<string, unknown>;
      delete raw[field];
      const result = validateApprovedReference({ metadata: raw, bytes });
      expect(result.ok, `missing ${field} should be rejected`).toBe(false);
      if (!result.ok) expect(result.reasons).toContain("missing-field");
    }
    for (const raw of [
      { ...metadata, sourceKind: "screenshot" },
      { ...metadata, sourceKind: null },
      { ...metadata, device: null },
      { ...metadata, device: { name: "", viewportWidth: 1440, viewportHeight: 900 } },
      { ...metadata, device: { name: "desktop", viewportWidth: 0, viewportHeight: 900 } },
      { ...metadata, device: { name: "desktop", viewportWidth: 1440 } },
      { ...metadata, device: { name: "desktop", viewportWidth: 1440, viewportHeight: 900, pixelRatio: 0 } },
    ]) {
      const result = validateApprovedReference({ metadata: raw, bytes });
      expect(result.ok).toBe(false);
    }
  });

  test("rejects invalid checksum, declared dimensions, format and image bytes", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);

    const checksum = validateApprovedReference({
      metadata: { ...metadata, checksum: "0".repeat(64) },
      bytes,
    });
    expect(checksum.ok).toBe(false);
    if (!checksum.ok) expect(checksum.reasons).toContain("checksum-mismatch");

    const malformed = validateApprovedReference({
      metadata: { ...metadata, checksum: "not-a-sha256" },
      bytes,
    });
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) expect(malformed.reasons).toContain("checksum-mismatch");

    const dimensions = validateApprovedReference({
      metadata: { ...metadata, width: 286, height: 174 },
      bytes,
    });
    expect(dimensions.ok).toBe(false);
    if (!dimensions.ok) expect(dimensions.reasons).toContain("dimensions-mismatch");

    const tinyBytes = makePng(286, 174);
    const tinyMetadata = {
      ...metadata,
      width: 286,
      height: 174,
      bytes: tinyBytes.byteLength,
      checksum: createHash("sha256").update(tinyBytes).digest("hex"),
    };
    const tiny = validateApprovedReference({ metadata: tinyMetadata, bytes: tinyBytes });
    expect(tiny.ok).toBe(false);
    if (!tiny.ok) expect(tiny.reasons).toContain("dimensions-too-small");

    const format = validateApprovedReference({
      metadata: { ...metadata, format: "image/gif" },
      bytes,
    });
    expect(format.ok).toBe(false);
    if (!format.ok) expect(format.reasons).toContain("unsupported-format");

    const formatMismatch = validateApprovedReference({
      metadata: { ...metadata, format: "image/jpeg" },
      bytes,
    });
    expect(formatMismatch.ok).toBe(false);
    if (!formatMismatch.ok) expect(formatMismatch.reasons).toContain("format-mismatch");

    const corrupt = validateApprovedReference({
      metadata,
      bytes: bytes.slice(0, 20),
    });
    expect(corrupt.ok).toBe(false);
  });

  test("rejects size outside limits, declared byte mismatch and missing image", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);

    const declaredSize = validateApprovedReference({
      metadata: { ...metadata, bytes: metadata.bytes + 1 },
      bytes,
    });
    expect(declaredSize.ok).toBe(false);
    if (!declaredSize.ok) expect(declaredSize.reasons).toContain("size-mismatch");

    const oversized = validateApprovedReference(
      { metadata, bytes },
      { maxBytes: 100 },
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.reasons).toContain("size-exceeded");

    const tooBigBytes = new Uint8Array(APPROVED_REFERENCE_MAX_BYTES + 1);
    const tooBig = validateApprovedReference({ metadata, bytes: tooBigBytes });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.reasons).toContain("size-exceeded");

    const missing = validateApprovedReference({ metadata });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("missing-image");
  });

  test("rejects wrong project binding and secrets without echoing them", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const mismatch = validateApprovedReference(
      { metadata, bytes },
      { expectedProjectId: "other-project" },
    );
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.reasons).toContain("project-mismatch");

    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const result = validateApprovedReference({
      metadata: { ...metadata, source: `https://x.test/?token=${secret}` },
      bytes,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons).toContain("secret-detected");
      expect(result.error).not.toContain(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });

  test("formats approved reference versions with identity, origin, dimensions and checksum", () => {
    const metadata = validMetadata();
    const line = formatApprovedReferenceLine({
      id: "11111111-2222-4333-8444-555555555555",
      referenceVersion: 2,
      ...metadata,
    });
    for (const token of [
      "v2",
      projectId,
      metadata.scenario,
      "prototype",
      metadata.source,
      "desktop-chrome",
      "1440×900",
      "640×480",
      "image/png",
      metadata.bytes,
      metadata.checksum,
    ]) {
      expect(line).toContain(String(token));
    }
    expect(formatApprovedReferenceLine({})).toContain("v?");
    expect(formatApprovedReferenceLine({})).toContain("—");
  });
});
