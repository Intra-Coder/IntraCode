import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import {
  VISUAL_EVIDENCE_ALLOWED_FORMATS,
  VISUAL_EVIDENCE_ARTIFACT_KIND,
  VISUAL_EVIDENCE_MAX_BYTES,
  VISUAL_EVIDENCE_MIN_HEIGHT,
  VISUAL_EVIDENCE_MIN_WIDTH,
  VISUAL_EVIDENCE_REFUSAL_REASONS,
  VISUAL_EVIDENCE_THUMBNAIL_KIND,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
  VISUAL_EVIDENCE_VERSION,
  createVisualEvidenceMetadata,
  createVisualEvidenceThumbnailMetadata,
  formatVisualEvidenceDerivativeLine,
  formatVisualEvidenceLine,
  inspectImageBytes,
  validateVisualEvidence,
  validateVisualEvidenceThumbnail,
  visualEvidenceChecksum,
  type VisualEvidenceBinding,
  type VisualEvidenceMetadata,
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
  const signature = Buffer.from([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  ]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (width * 4 + 1)] = 0;
    raw[row * (width * 4 + 1) + 1] = row % 256;
    raw[row * (width * 4 + 1) + width * 4] = 0x7f;
  }
  return Buffer.concat([
    signature,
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
  // three components with sampling factors and quantization tables.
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

const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const runId = "11111111-2222-4333-8444-555555555555";
const binding: VisualEvidenceBinding = {
  runId,
  baseRef,
  baseCommit,
  evaluatedCommit,
};

function validMetadata(
  bytes: Uint8Array = makePng(640, 480),
): VisualEvidenceMetadata {
  return createVisualEvidenceMetadata({
    bytes,
    runId,
    baseRef,
    baseCommit,
    evaluatedCommit,
    scenario: "checkout com carrinho válido",
    steps: [
      "abrir o catálogo",
      "adicionar item ao carrinho",
      "abrir o checkout",
    ],
    expectedResult: "resumo do pedido e botão de pagamento visíveis",
    observedResult: "resumo e botão de pagamento renderizados",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });
}

describe("visual evidence contract", () => {
  test("accepts an original PNG with complete metadata, real dimensions, SHA-256 and exact binding", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    expect(metadata.version).toBe(VISUAL_EVIDENCE_VERSION);
    expect(metadata.role).toBe("original");
    expect(metadata.format).toBe("image/png");
    expect(metadata.width).toBe(640);
    expect(metadata.height).toBe(480);
    expect(metadata.bytes).toBe(bytes.byteLength);
    expect(metadata.checksum).toBe(visualEvidenceChecksum(bytes));

    const result = validateVisualEvidence({ metadata, bytes }, { expected: binding });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.metadata).toEqual(metadata);
      expect(result.summary.checksum).toBe(metadata.checksum);
      expect(result.summary.width).toBe(640);
      expect(result.summary.height).toBe(480);
    }
    expect(VISUAL_EVIDENCE_ARTIFACT_KIND).toBe("visual-evidence");
    expect(VISUAL_EVIDENCE_ALLOWED_FORMATS).toEqual(["image/png", "image/jpeg"]);
    expect(VISUAL_EVIDENCE_MIN_WIDTH).toBe(320);
    expect(VISUAL_EVIDENCE_MIN_HEIGHT).toBe(240);
    expect(VISUAL_EVIDENCE_MAX_BYTES).toBe(10 * 1024 * 1024);
  });

  test("inspects PNG and JPEG dimensions from the real bytes", () => {
    expect(inspectImageBytes(makePng(640, 480))).toMatchObject({
      ok: true,
      format: "image/png",
      width: 640,
      height: 480,
    });
    expect(inspectImageBytes(makeJpeg(1280, 720))).toMatchObject({
      ok: true,
      format: "image/jpeg",
      width: 1280,
      height: 720,
    });
    expect(inspectImageBytes(new Uint8Array([1, 2, 3])).ok).toBe(false);
    expect(inspectImageBytes(makePng(640, 480).slice(0, 16)).ok).toBe(false);
    const jpeg = validMetadata(makeJpeg(1280, 720));
    expect(jpeg.format).toBe("image/jpeg");
    expect(jpeg.width).toBe(1280);
    expect(jpeg.height).toBe(720);
  });

  test("rejects missing metadata and every required field", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const missing = validateVisualEvidence({ metadata: null, bytes });
    expect(missing.ok).toBe(false);
    if (!missing.ok) expect(missing.reasons).toContain("missing-metadata");

    for (const field of [
      "version",
      "runId",
      "baseRef",
      "baseCommit",
      "evaluatedCommit",
      "scenario",
      "steps",
      "expectedResult",
      "observedResult",
      "device",
      "format",
      "width",
      "height",
      "bytes",
      "checksum",
      "role",
    ] as const) {
      const raw = { ...metadata } as Record<string, unknown>;
      delete raw[field];
      const result = validateVisualEvidence({ metadata: raw, bytes });
      expect(result.ok, `missing ${field} should be rejected`).toBe(false);
      if (!result.ok) expect(result.reasons).toContain("missing-field");
    }
    for (const device of [
      { name: "", viewportWidth: 1440, viewportHeight: 900 },
      { name: "desktop", viewportWidth: 0, viewportHeight: 900 },
      { name: "desktop", viewportWidth: 1440 },
    ]) {
      const result = validateVisualEvidence({
        metadata: { ...metadata, device },
        bytes,
      });
      expect(result.ok).toBe(false);
    }
    for (const steps of [[], [" "], [1]]) {
      const result = validateVisualEvidence({
        metadata: { ...metadata, steps },
        bytes,
      });
      expect(result.ok).toBe(false);
    }
  });

  test("rejects unsupported formats, declared/real dimension divergence and format mismatch", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);

    const unsupported = validateVisualEvidence({
      metadata: { ...metadata, format: "image/gif" },
      bytes,
    });
    expect(unsupported.ok).toBe(false);
    if (!unsupported.ok)
      expect(unsupported.reasons).toContain("unsupported-format");

    const dimensions = validateVisualEvidence({
      metadata: { ...metadata, width: 286, height: 174 },
      bytes,
    });
    expect(dimensions.ok).toBe(false);
    if (!dimensions.ok)
      expect(dimensions.reasons).toContain("dimensions-mismatch");

    const mismatch = validateVisualEvidence({
      metadata: { ...metadata, format: "image/jpeg" },
      bytes,
    });
    expect(mismatch.ok).toBe(false);
    if (!mismatch.ok) expect(mismatch.reasons).toContain("format-mismatch");

    const corrupt = validateVisualEvidence({
      metadata,
      bytes: bytes.slice(0, 20),
    });
    expect(corrupt.ok).toBe(false);
  });

  test("rejects size outside limits, declared byte mismatch and invalid checksum", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);

    const declaredSize = validateVisualEvidence({
      metadata: { ...metadata, bytes: metadata.bytes + 1 },
      bytes,
    });
    expect(declaredSize.ok).toBe(false);
    if (!declaredSize.ok) expect(declaredSize.reasons).toContain("size-mismatch");

    const oversized = validateVisualEvidence(
      { metadata: { ...metadata, bytes: VISUAL_EVIDENCE_MAX_BYTES }, bytes },
      { maxBytes: 100 },
    );
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expect(oversized.reasons).toContain("size-exceeded");

    const tooBigBytes = new Uint8Array(VISUAL_EVIDENCE_MAX_BYTES + 1);
    const tooBig = validateVisualEvidence({ metadata, bytes: tooBigBytes });
    expect(tooBig.ok).toBe(false);
    if (!tooBig.ok) expect(tooBig.reasons).toContain("size-exceeded");

    const checksum = validateVisualEvidence({
      metadata: { ...metadata, checksum: "0".repeat(64) },
      bytes,
    });
    expect(checksum.ok).toBe(false);
    if (!checksum.ok) expect(checksum.reasons).toContain("checksum-mismatch");

    const malformedChecksum = validateVisualEvidence({
      metadata: { ...metadata, checksum: "not-a-sha256" },
      bytes,
    });
    expect(malformedChecksum.ok).toBe(false);
    if (!malformedChecksum.ok)
      expect(malformedChecksum.reasons).toContain("checksum-mismatch");

    expect(createHash("sha256").update(bytes).digest("hex")).toBe(
      metadata.checksum,
    );
  });

  test("rejects thumbnails and derivative artifacts as original evidence", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    for (const raw of [
      { ...metadata, role: "thumbnail" },
      { ...metadata, role: "derived" },
      { ...metadata, role: "original", derivedFrom: metadata.checksum },
      { ...metadata, role: "original", derivativeOf: "original-id" },
      { ...metadata, role: "original", thumbnail: true },
      { ...metadata, role: "original", derived: true },
      { ...metadata, role: "original", original: false },
      { ...metadata, role: "original", kind: "thumbnail" },
    ]) {
      const result = validateVisualEvidence({ metadata: raw, bytes });
      expect(result.ok).toBe(false);
      if (!result.ok)
        expect(result.reasons).toContain("derivative-not-original");
    }

    const tinyBytes = makePng(286, 174);
    const tinyMetadata = createVisualEvidenceMetadata({
      bytes: tinyBytes,
      runId,
      baseRef,
      baseCommit,
      evaluatedCommit,
      scenario: "home",
      steps: ["abrir"],
      expectedResult: "home",
      observedResult: "home",
      device: { name: "desktop", viewportWidth: 1440, viewportHeight: 900 },
    });
    const tiny = validateVisualEvidence({
      metadata: tinyMetadata,
      bytes: tinyBytes,
    });
    expect(tiny.ok).toBe(false);
    if (!tiny.ok) expect(tiny.reasons).toContain("dimensions-too-small");
  });

  test("requires exact run, base ref, base commit and evaluated commit binding", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    for (const expected of [
      { ...binding, runId: "99999999-9999-4999-8999-999999999999" },
      { ...binding, baseRef: "refs/remotes/origin/main" },
      { ...binding, baseCommit: "c".repeat(40) },
      { ...binding, evaluatedCommit: "d".repeat(40) },
    ]) {
      const result = validateVisualEvidence({ metadata, bytes }, { expected });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reasons).toContain("binding-mismatch");
    }
    const malformed = validateVisualEvidence({
      metadata: { ...metadata, evaluatedCommit: "not-a-sha" },
      bytes,
    });
    expect(malformed.ok).toBe(false);
  });

  test("rejects metadata containing secrets and credentials without echoing them", () => {
    const bytes = makePng(640, 480);
    const metadata = validMetadata(bytes);
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const result = validateVisualEvidence({
      metadata: { ...metadata, scenario: `token ${secret}` },
      bytes,
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reasons).toContain("secret-detected");
      expect(result.error).not.toContain(secret);
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  });

  test("derives a thumbnail as a separate non-original artifact with its own dimensions, checksum and original link", () => {
    const originalBytes = makePng(640, 480);
    const original = validMetadata(originalBytes);
    const thumbnailBytes = makePng(280, 210);
    const thumbnail = createVisualEvidenceThumbnailMetadata({
      bytes: thumbnailBytes,
      originalChecksum: original.checksum,
    });
    expect(VISUAL_EVIDENCE_THUMBNAIL_KIND).toBe("thumbnail");
    expect(VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH).toBe(280);
    expect(VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT).toBe(210);
    expect(thumbnail).toMatchObject({
      version: 1,
      kind: "thumbnail",
      role: "derived",
      original: false,
      derivedFrom: original.checksum,
      format: "image/png",
      width: 280,
      height: 210,
      bytes: thumbnailBytes.byteLength,
      checksum: visualEvidenceChecksum(thumbnailBytes),
    });
    expect(thumbnail.checksum).not.toBe(original.checksum);

    const accepted = validateVisualEvidenceThumbnail(
      { metadata: thumbnail, bytes: thumbnailBytes },
      { expected: { derivedFrom: original.checksum } },
    );
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.metadata).toEqual(thumbnail);

    for (const raw of [
      { ...thumbnail, role: "original" },
      { ...thumbnail, original: true },
      { ...thumbnail, kind: "original" },
      { ...thumbnail, derivedFrom: "" },
    ]) {
      const rejected = validateVisualEvidenceThumbnail({
        metadata: raw,
        bytes: thumbnailBytes,
      });
      expect(rejected.ok).toBe(false);
    }
    const wrongSource = validateVisualEvidenceThumbnail(
      { metadata: thumbnail, bytes: thumbnailBytes },
      { expected: { derivedFrom: original.checksum.replace(/^./, "f") } },
    );
    expect(wrongSource.ok).toBe(false);
    if (!wrongSource.ok)
      expect(wrongSource.reasons).toContain("derivation-mismatch");
    const tooLargeBytes = makePng(281, 210);
    const tooLarge = validateVisualEvidenceThumbnail({
      metadata: createVisualEvidenceThumbnailMetadata({
        bytes: tooLargeBytes,
        originalChecksum: original.checksum,
      }),
      bytes: tooLargeBytes,
    });
    expect(tooLarge.ok).toBe(false);
    if (!tooLarge.ok) expect(tooLarge.reasons).toContain("dimensions-too-large");
    const secret = "ghp_abcdefghijklmnopqrstuvwxyz123456";
    const secretThumbnail = validateVisualEvidenceThumbnail(
      {
        metadata: { ...thumbnail, derivedFrom: `token ${secret}` },
        bytes: thumbnailBytes,
      },
      { knownSecrets: [secret] },
    );
    expect(secretThumbnail.ok).toBe(false);
    if (!secretThumbnail.ok) {
      expect(secretThumbnail.reasons).toContain("secret-detected");
      expect(JSON.stringify(secretThumbnail)).not.toContain(secret);
    }
  });

  test("refuses a thumbnail as original evidence even when derivative metadata is stripped", () => {
    const originalBytes = makePng(640, 480);
    const original = validMetadata(originalBytes);
    const thumbnailBytes = makePng(280, 210);
    const thumbnail = createVisualEvidenceThumbnailMetadata({
      bytes: thumbnailBytes,
      originalChecksum: original.checksum,
    });

    const derivativeAsOriginal = validateVisualEvidence({
      metadata: thumbnail,
      bytes: thumbnailBytes,
    });
    expect(derivativeAsOriginal.ok).toBe(false);
    if (!derivativeAsOriginal.ok)
      expect(derivativeAsOriginal.reasons).toContain("derivative-not-original");

    const forgedBytesMetadata = validateVisualEvidence({
      metadata: {
        ...original,
        width: thumbnail.width,
        height: thumbnail.height,
        bytes: thumbnail.bytes,
        checksum: thumbnail.checksum,
      },
      bytes: thumbnailBytes,
    });
    expect(forgedBytesMetadata.ok).toBe(false);
    if (!forgedBytesMetadata.ok)
      expect(forgedBytesMetadata.reasons).toContain("dimensions-too-small");

    const forgedOriginalMetadata = validateVisualEvidence({
      metadata: {
        ...original,
        bytes: thumbnail.bytes,
        checksum: thumbnail.checksum,
      },
      bytes: thumbnailBytes,
    });
    expect(forgedOriginalMetadata.ok).toBe(false);
    if (!forgedOriginalMetadata.ok) {
      expect(forgedOriginalMetadata.reasons).toContain("dimensions-mismatch");
      expect(forgedOriginalMetadata.reasons).toContain("dimensions-too-small");
    }
  });

  test("formats visual evidence with resolution, scenario, device, checksum and binding", () => {
    const metadata = validMetadata();
    const line = formatVisualEvidenceLine(metadata);
    expect(line).toContain("640×480");
    expect(line).toContain(metadata.scenario);
    expect(line).toContain("desktop-chrome");
    expect(line).toContain("1440×900");
    expect(line).toContain(metadata.checksum);
    expect(line).toContain(baseRef);
    expect(line).toContain(baseCommit);
    expect(line).toContain(evaluatedCommit);
    expect(line).toContain("original · 640×480");

    const thumbnail = createVisualEvidenceThumbnailMetadata({
      bytes: makePng(280, 210),
      originalChecksum: metadata.checksum,
    });
    const derivativeLine = formatVisualEvidenceDerivativeLine(thumbnail);
    expect(derivativeLine).toContain("derivada (não original)");
    expect(derivativeLine).toContain("miniatura");
    expect(derivativeLine).toContain("280×210");
    expect(derivativeLine).toContain(thumbnail.checksum);
    expect(derivativeLine).toContain(`derivada de ${metadata.checksum}`);
    expect(formatVisualEvidenceLine(thumbnail)).toContain(
      "derivada (não original)",
    );
    expect(VISUAL_EVIDENCE_REFUSAL_REASONS).toContain("missing-field");
  });
});
