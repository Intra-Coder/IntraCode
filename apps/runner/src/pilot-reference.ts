import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { createApprovedReferenceMetadata } from "@software-factory/core";

export interface PilotReferenceDeps {
  url: string;
  rootDir: string;
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  cli: (...args: string[]) => string;
  cliRun: (args: string[]) => {
    status: number | null;
    stdout: string;
    stderr: string;
  };
  psql: (statement: string) => unknown;
  sqlLiteral: (value: string) => string;
}

const referenceCrc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const referencePngChunk = (type: string, data: Buffer): Buffer => {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(referenceCrc32(body), 0);
  return Buffer.concat([length, body, crc]);
};

const makeReferencePng = (
  width: number,
  height: number,
  variant = 0,
): Buffer => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let row = 0; row < height; row += 1) {
    raw[row * (width * 4 + 1) + 1] = (row + variant) % 256;
    raw[row * (width * 4 + 1) + 2] = variant % 256;
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    referencePngChunk("IHDR", ihdr),
    referencePngChunk("IDAT", deflateSync(raw)),
    referencePngChunk("IEND", Buffer.alloc(0)),
  ]);
};

export async function verifyApprovedReferencePilot(
  deps: PilotReferenceDeps,
): Promise<void> {
  const { url, rootDir, client, cli, cliRun, psql, sqlLiteral } = deps;
  const projectId = "fixture-review";
  const scenario = "checkout com carrinho válido";
  const source = "https://design.exemplo.fixture/checkout-v2";
  const secretToken = "pilot-github-token";

  const bytesV1 = makeReferencePng(640, 480, 1);
  const bytesV2 = makeReferencePng(800, 600, 2);
  const metadataV1 = createApprovedReferenceMetadata({
    bytes: bytesV1,
    projectId,
    scenario,
    source,
    sourceKind: "prototype",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });
  const metadataV2Base = createApprovedReferenceMetadata({
    bytes: bytesV2,
    projectId,
    scenario,
    source: "https://design.exemplo.fixture/checkout-v3",
    sourceKind: "prototype",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });

  const postReference = async (payload: Record<string, unknown>) => {
    const response = await fetch(
      `${url}/api/projects/${projectId}/references`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      },
    );
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any>,
    };
  };

  const first = await postReference({
    metadata: metadataV1,
    contentBase64: bytesV1.toString("base64"),
  });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const referenceV1Id = first.body.id as string;
  assert.equal(first.body.referenceVersion, 1);
  assert.equal(first.body.projectId, projectId);
  assert.equal(first.body.scenario, scenario);
  assert.equal(first.body.source, source);
  assert.equal(first.body.sourceKind, "prototype");
  assert.equal(first.body.format, "image/png");
  assert.equal(first.body.width, 640);
  assert.equal(first.body.height, 480);
  assert.equal(first.body.bytes, bytesV1.byteLength);
  assert.equal(
    first.body.checksum,
    createHash("sha256").update(bytesV1).digest("hex"),
  );
  assert.deepEqual(first.body.device, metadataV1.device);

  const retried = await postReference({
    metadata: metadataV1,
    contentBase64: bytesV1.toString("base64"),
  });
  assert.equal(retried.status, 201, JSON.stringify(retried.body));
  assert.equal(retried.body.id, referenceV1Id);
  assert.equal(retried.body.referenceVersion, 1);

  const tinyBytes = makeReferencePng(286, 174, 3);
  const tinyMetadata = createApprovedReferenceMetadata({
    bytes: tinyBytes,
    projectId,
    scenario,
    source,
    sourceKind: "prototype",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });
  const rejections: Array<{
    label: string;
    metadata: unknown;
    bytes?: Buffer;
    reason: string;
  }> = [
    {
      label: "invalid checksum",
      metadata: { ...metadataV1, checksum: "0".repeat(64) },
      reason: "checksum-mismatch",
    },
    {
      label: "invalid dimensions",
      metadata: { ...metadataV1, width: 286, height: 174 },
      reason: "dimensions-mismatch",
    },
    {
      label: "unsupported format",
      metadata: { ...metadataV1, format: "image/gif" },
      reason: "unsupported-format",
    },
    {
      label: "thumbnail dimensions",
      metadata: tinyMetadata,
      bytes: tinyBytes,
      reason: "dimensions-too-small",
    },
    {
      label: "project mismatch",
      metadata: { ...metadataV1, projectId: "other-project" },
      reason: "project-mismatch",
    },
    {
      label: "secret in origin",
      metadata: { ...metadataV1, source: `https://x.test/?token=${secretToken}` },
      reason: "secret-detected",
    },
  ];
  for (const entry of rejections) {
    const rejected = await postReference({
      metadata: entry.metadata,
      contentBase64: (entry.bytes ?? bytesV1).toString("base64"),
    });
    assert.equal(
      rejected.status,
      422,
      `${entry.label}: ${JSON.stringify(rejected.body)}`,
    );
    assert(
      Array.isArray(rejected.body.reasons) &&
        rejected.body.reasons.includes(entry.reason),
      `${entry.label}: ${JSON.stringify(rejected.body)}`,
    );
    assert(
      !JSON.stringify(rejected.body).includes(secretToken),
      `${entry.label}: rejection echoed secret`,
    );
  }
  const listAfterRejects = await client.get<Array<Record<string, any>>>(
    `/api/projects/${projectId}/references?scenario=${encodeURIComponent(scenario)}`,
  );
  assert.equal(listAfterRejects.length, 1);
  assert.equal(listAfterRejects[0]?.id, referenceV1Id);

  const second = await postReference({
    metadata: metadataV2Base,
    contentBase64: bytesV2.toString("base64"),
  });
  assert.equal(second.status, 201, JSON.stringify(second.body));
  const referenceV2Id = second.body.id as string;
  assert.notEqual(referenceV2Id, referenceV1Id);
  assert.equal(second.body.referenceVersion, 2);
  assert.equal(second.body.source, metadataV2Base.source);
  assert.equal(second.body.width, 800);
  assert.equal(second.body.height, 600);
  assert.equal(
    second.body.checksum,
    createHash("sha256").update(bytesV2).digest("hex"),
  );

  const versions = await client.get<Array<Record<string, any>>>(
    `/api/projects/${projectId}/references?scenario=${encodeURIComponent(scenario)}&device=desktop-chrome&viewportWidth=1440&viewportHeight=900`,
  );
  assert.deepEqual(
    versions.map((entry) => entry.referenceVersion),
    [1, 2],
  );
  assert.equal(versions[0]?.checksum, metadataV1.checksum);
  assert.equal(versions[1]?.checksum, metadataV2Base.checksum);
  assert.deepEqual(versions[0]?.device, metadataV1.device);

  const v1Metadata = await client.get<Record<string, any>>(
    `/api/projects/${projectId}/references/${referenceV1Id}`,
  );
  assert.equal(v1Metadata.referenceVersion, 1);
  assert.equal(v1Metadata.scenario, scenario);
  assert.equal(v1Metadata.source, source);
  assert.equal(v1Metadata.sourceKind, "prototype");
  assert.equal(v1Metadata.width, 640);
  assert.equal(v1Metadata.height, 480);
  assert.equal(v1Metadata.checksum, metadataV1.checksum);
  assert.equal(v1Metadata.createdAt, first.body.createdAt);

  for (const [referenceId, expectedBytes, expectedChecksum] of [
    [referenceV1Id, bytesV1, metadataV1.checksum],
    [referenceV2Id, bytesV2, metadataV2Base.checksum],
  ] as const) {
    const originalResponse = await fetch(
      `${url}/api/projects/${projectId}/references/${referenceId}/original`,
    );
    assert.equal(originalResponse.status, 200);
    assert.equal(originalResponse.headers.get("content-type"), "image/png");
    assert.equal(
      originalResponse.headers.get("x-content-sha256"),
      expectedChecksum,
    );
    const recovered = Buffer.from(await originalResponse.arrayBuffer());
    assert.equal(recovered.length, expectedBytes.length);
    assert.equal(Buffer.compare(recovered, expectedBytes), 0);
  }

  // PostgreSQL stores metadata and bytes in separate immutable tables.
  let mutationRejected = false;
  try {
    psql(
      `UPDATE approved_references SET width = 1 WHERE id = ${sqlLiteral(referenceV1Id)}`,
    );
  } catch {
    mutationRejected = true;
  }
  assert.equal(mutationRejected, true, "approved reference update must fail");
  const v1AfterMutation = await client.get<Record<string, any>>(
    `/api/projects/${projectId}/references/${referenceV1Id}`,
  );
  assert.equal(v1AfterMutation.width, 640);
  assert.equal(v1AfterMutation.checksum, metadataV1.checksum);

  const recordedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?types=approved-reference.recorded&limit=1000");
  const referenceRecorded = recordedEvents.filter(
    (event) => event.data.projectId === projectId,
  );
  assert(referenceRecorded.length >= 2);
  assert(
    referenceRecorded.some(
      (event) =>
        event.data.referenceId === referenceV1Id &&
        event.data.referenceVersion === 1 &&
        event.data.checksum === metadataV1.checksum,
    ),
  );
  assert(
    referenceRecorded.some(
      (event) =>
        event.data.referenceId === referenceV2Id &&
        event.data.referenceVersion === 2 &&
        event.data.checksum === metadataV2Base.checksum,
    ),
  );
  const rejectedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?types=approved-reference.rejected&limit=1000");
  const referenceRejected = rejectedEvents.filter(
    (event) => event.data.projectId === projectId,
  );
  assert(referenceRejected.length >= rejections.length);
  const eventsJson = JSON.stringify([referenceRecorded, referenceRejected]);
  assert(!eventsJson.includes(secretToken));
  assert(!eventsJson.includes(bytesV1.toString("base64")));
  assert(!eventsJson.includes(bytesV2.toString("base64")));

  // CLI lists versions, registers a new scoped version, rejects invalid
  // checksum/dimensions and recovers original bytes byte a byte.
  const cliListJson = JSON.parse(
    cli(
      "references",
      "--project",
      projectId,
      "--scenario",
      scenario,
      "--json",
    ),
  ) as Array<Record<string, any>>;
  assert.equal(cliListJson.length, 2);
  assert.deepEqual(
    cliListJson.map((entry) => entry.referenceVersion),
    [1, 2],
  );
  assert.equal(cliListJson[0]?.id, referenceV1Id);
  const cliListText = cli(
    "references",
    "--project",
    projectId,
    "--scenario",
    scenario,
  );
  for (const token of [
    "Referências aprovadas (2):",
    "v1",
    "v2",
    scenario,
    "desktop-chrome 1440×900",
    "640×480",
    "800×600",
    metadataV1.checksum,
    metadataV2Base.checksum,
    source,
  ]) {
    assert(
      cliListText.includes(token),
      `reference CLI list missing ${token}: ${cliListText}`,
    );
  }
  const cliShowJson = JSON.parse(
    cli(
      "reference",
      "show",
      referenceV1Id,
      "--project",
      projectId,
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(cliShowJson.id, referenceV1Id);
  assert.equal(cliShowJson.referenceVersion, 1);
  assert.equal(cliShowJson.checksum, metadataV1.checksum);

  const referenceFile = join(rootDir, "reference-mobile.png");
  const invalidReferenceFile = join(rootDir, "reference-tiny.png");
  const recoveredReferenceFile = join(rootDir, "reference-recovered.png");
  writeFileSync(referenceFile, bytesV2);
  writeFileSync(invalidReferenceFile, tinyBytes);
  const mobileAdded = JSON.parse(
    cli(
      "reference",
      "add",
      "--project",
      projectId,
      "--scenario",
      "mobile checkout",
      "--source",
      "design-system/checkout@v4",
      "--source-kind",
      "design-system",
      "--device",
      "mobile-safari",
      "--viewport",
      "390x844",
      "--pixel-ratio",
      "3",
      "--file",
      referenceFile,
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(mobileAdded.referenceVersion, 1);
  assert.equal(mobileAdded.projectId, projectId);
  assert.equal(mobileAdded.scenario, "mobile checkout");
  assert.equal(mobileAdded.sourceKind, "design-system");
  assert.equal(mobileAdded.source, "design-system/checkout@v4");
  assert.equal(mobileAdded.device.name, "mobile-safari");
  assert.equal(mobileAdded.device.viewportWidth, 390);
  assert.equal(mobileAdded.device.viewportHeight, 844);
  assert.equal(mobileAdded.device.pixelRatio, 3);
  assert.equal(mobileAdded.width, 800);
  assert.equal(mobileAdded.height, 600);
  assert.equal(mobileAdded.checksum, metadataV2Base.checksum);

  const mobileList = JSON.parse(
    cli(
      "references",
      "--project",
      projectId,
      "--scenario",
      "mobile checkout",
      "--json",
    ),
  ) as Array<Record<string, any>>;
  assert.equal(mobileList.length, 1);
  assert.equal(mobileList[0]?.id, mobileAdded.id);

  const invalidChecksumCli = cliRun([
    "reference",
    "add",
    "--project",
    projectId,
    "--scenario",
    "cli invalid checksum",
    "--source",
    "prototype/checkout",
    "--device",
    "desktop-chrome",
    "--viewport",
    "1440x900",
    "--file",
    referenceFile,
    "--checksum",
    "0".repeat(64),
  ]);
  assert.notEqual(invalidChecksumCli.status, 0);
  assert(
    invalidChecksumCli.stderr.includes("checksum-mismatch"),
    invalidChecksumCli.stderr,
  );
  const invalidDimensionsCli = cliRun([
    "reference",
    "add",
    "--project",
    projectId,
    "--scenario",
    "cli invalid dimensions",
    "--source",
    "prototype/checkout",
    "--device",
    "desktop-chrome",
    "--viewport",
    "1440x900",
    "--file",
    referenceFile,
    "--width",
    "286",
    "--height",
    "174",
  ]);
  assert.notEqual(invalidDimensionsCli.status, 0);
  assert(
    invalidDimensionsCli.stderr.includes("dimensions-mismatch"),
    invalidDimensionsCli.stderr,
  );
  const tinyCli = cliRun([
    "reference",
    "add",
    "--project",
    projectId,
    "--scenario",
    "cli tiny reference",
    "--source",
    "prototype/checkout",
    "--device",
    "desktop-chrome",
    "--viewport",
    "1440x900",
    "--file",
    invalidReferenceFile,
  ]);
  assert.notEqual(tinyCli.status, 0);
  assert(tinyCli.stderr.includes("dimensions-too-small"), tinyCli.stderr);
  for (const invalidScenario of [
    "cli invalid checksum",
    "cli invalid dimensions",
    "cli tiny reference",
  ]) {
    const invalidList = await client.get<Array<Record<string, any>>>(
      `/api/projects/${projectId}/references?scenario=${encodeURIComponent(invalidScenario)}`,
    );
    assert.equal(invalidList.length, 0);
  }

  const recoveredCli = cli(
    "reference",
    "original",
    referenceV1Id,
    "--project",
    projectId,
    "--output",
    recoveredReferenceFile,
  );
  assert(
    recoveredCli.includes(metadataV1.checksum),
    `reference CLI recovery missing checksum: ${recoveredCli}`,
  );
  const recoveredBytes = readFileSync(recoveredReferenceFile);
  assert.equal(recoveredBytes.length, bytesV1.length);
  assert.equal(Buffer.compare(recoveredBytes, bytesV1), 0);
  const recoveredJson = JSON.parse(
    cli(
      "reference",
      "original",
      referenceV1Id,
      "--project",
      projectId,
      "--output",
      recoveredReferenceFile,
      "--json",
    ),
  ) as Record<string, any>;
  assert.equal(recoveredJson.id, referenceV1Id);
  assert.equal(recoveredJson.recoveredChecksum, metadataV1.checksum);
  assert.equal(recoveredJson.recoveredBytes, bytesV1.byteLength);
  assert.equal(
    Buffer.compare(readFileSync(recoveredReferenceFile), bytesV1),
    0,
  );

  // The reference was registered and recovered without any Runner identity or
  // Runner process; metadata and bytes live only in Orchestrator PostgreSQL.
  const referencedProjects = await client.get<
    Array<Record<string, any>>
  >("/api/projects");
  assert(referencedProjects.some((project) => project.id === projectId));
}
