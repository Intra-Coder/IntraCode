import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { deflateSync } from "node:zlib";
import { join } from "node:path";
import type { spawn } from "node:child_process";
import {
  VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
  VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  inspectImageBytes,
} from "@software-factory/core";

type SpawnedProcess = ReturnType<typeof spawn>;

interface VisualRunDetail {
  run: {
    id: string;
    status: string;
    task?: string;
    result?: Record<string, any> | null;
  };
  events: Array<{ type: string; data: Record<string, unknown> }>;
  visualEvidence?: Array<Record<string, any>>;
  visualCaptureCoverage?: Record<string, unknown>;
}

export interface PilotVisualDeps {
  url: string;
  pilotLockPort: number;
  reviewBase: string;
  reviewCommit: string;
  reviewRepo: string;
  reviewRemote: string;
  githubBaseUrl: string;
  models: readonly string[];
  opencodeLogPath: string;
  rootDir: string;
  createdDatabases: string[];
  defaultRunDatabaseName: (runId: string) => string;
  startWith: (
    name: string,
    overrides: Record<string, string>,
  ) => SpawnedProcess;
  extraRunners: SpawnedProcess[];
  client: {
    get<T>(path: string): Promise<T>;
    post<T>(path: string, body: unknown): Promise<T>;
  };
  postStatus: (
    pathname: string,
    body: unknown,
  ) => Promise<{ status: number; body: any }>;
  detail: (id: string) => Promise<VisualRunDetail>;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  waitUntil: (
    check: () => Promise<boolean>,
    label: string,
    timeoutMs?: number,
  ) => Promise<void>;
  cli: (...args: string[]) => string;
  psql: (statement: string) => unknown;
  sqlLiteral: (value: string) => string;
  seedAssignedWithCapacity: (runId: string, runnerId: string) => void;
}

const visualCrc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const visualPngChunk = (type: string, data: Buffer): Buffer => {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(visualCrc32(body), 0);
  return Buffer.concat([length, body, crc]);
};

const makeVisualPng = (width: number, height: number): Buffer => {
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
    visualPngChunk("IHDR", ihdr),
    visualPngChunk("IDAT", deflateSync(raw)),
    visualPngChunk("IEND", Buffer.alloc(0)),
  ]);
};

export async function verifyVisualEvidencePilot(
  deps: PilotVisualDeps,
): Promise<void> {
  const {
    url,
    pilotLockPort,
    reviewBase,
    reviewCommit,
    reviewRepo,
    reviewRemote,
    githubBaseUrl,
    models,
    opencodeLogPath,
    rootDir,
    createdDatabases,
    defaultRunDatabaseName,
    startWith,
    extraRunners,
    client,
    postStatus,
    detail,
    wait,
    waitUntil,
    cli,
    psql,
    sqlLiteral,
    seedAssignedWithCapacity,
  } = deps;
  const visualRuntimeRoot = join(rootDir, "runtime-visual");
  const visualRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "visual-runner",
    FACTORY_RUNNER_NAME: "Visual Runner",
    FACTORY_RUNNER_PROFILE: "review-profile",
    FACTORY_RUNNER_HOST: "visual-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "retro",
    FACTORY_WORKSPACE_ROOT: visualRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 41),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
  });
  extraRunners.push(visualRunner);
  await wait(async () => {
    const entries = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = entries.find((runner) => runner.id === "visual-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });
  const visualRun = await client.post<{ id: string }>("/api/runs", {
    projectId: "fixture-review",
    ticketRef: "VISUAL-84",
    task: "implement",
    modelTier: "economy",
    prompt: "captura visual original",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  createdDatabases.push(defaultRunDatabaseName(visualRun.id));
  seedAssignedWithCapacity(visualRun.id, "visual-runner");
  const visualRunning = await postStatus(`/api/runs/${visualRun.id}/status`, {
    runnerId: "visual-runner",
    fencingToken: 1,
    status: "running",
    result: {
      baseCommit: reviewBase,
      baseRef: "refs/remotes/origin/dev",
      commitSha: reviewCommit,
      model: "producer/model-review#low",
    },
  });
  assert.equal(
    visualRunning.status,
    200,
    JSON.stringify(visualRunning.body),
  );
  const visualBytes = makeVisualPng(640, 480);
  const visualChecksum = createHash("sha256").update(visualBytes).digest("hex");
  const visualMetadata = createVisualEvidenceMetadata({
    bytes: visualBytes,
    runId: visualRun.id,
    baseRef: "refs/remotes/origin/dev",
    baseCommit: reviewBase,
    evaluatedCommit: reviewCommit,
    scenario: "checkout com carrinho válido",
    steps: ["abrir catálogo", "adicionar item", "abrir checkout"],
    expectedResult: "resumo do pedido e botão de pagamento visíveis",
    observedResult: "resumo e botão renderizados em 640×480",
    device: {
      name: "desktop-chrome",
      viewportWidth: 1440,
      viewportHeight: 900,
      pixelRatio: 1,
    },
  });
  const visualBase64 = visualBytes.toString("base64");
  const postVisual = async (payload: Record<string, unknown>) => {
    const response = await fetch(`${url}/api/runs/${visualRun.id}/visual-evidence`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, any>,
    };
  };
  const acceptedVisual = await postVisual({
    runnerId: "visual-runner",
    fencingToken: 1,
    metadata: visualMetadata,
    contentBase64: visualBase64,
  });
  assert.equal(
    acceptedVisual.status,
    201,
    JSON.stringify(acceptedVisual.body),
  );
  const visualEvidenceId = acceptedVisual.body.id as string;
  assert.equal(acceptedVisual.body.width, 640);
  assert.equal(acceptedVisual.body.height, 480);
  assert.equal(acceptedVisual.body.checksum, visualChecksum);
  assert.equal(acceptedVisual.body.baseCommit, reviewBase);
  assert.equal(acceptedVisual.body.evaluatedCommit, reviewCommit);
  assert.equal(acceptedVisual.body.scenario, visualMetadata.scenario);
  assert.equal(acceptedVisual.body.device.name, "desktop-chrome");
  const retriedVisual = await postVisual({
    runnerId: "visual-runner",
    fencingToken: 1,
    metadata: visualMetadata,
    contentBase64: visualBase64,
  });
  assert.equal(retriedVisual.status, 201);
  assert.equal(retriedVisual.body.id, visualEvidenceId);

  const visualSecretToken = "pilot-github-token";
  const visualRejections: Array<{
    label: string;
    metadata: unknown;
    expectedReason: string;
  }> = [
    {
      label: "missing metadata",
      metadata: undefined,
      expectedReason: "missing-metadata",
    },
    {
      label: "missing scenario",
      metadata: { ...visualMetadata, scenario: "" },
      expectedReason: "missing-field",
    },
    {
      label: "unsupported format",
      metadata: { ...visualMetadata, format: "image/gif" },
      expectedReason: "unsupported-format",
    },
    {
      label: "dimensions mismatch",
      metadata: { ...visualMetadata, width: 286, height: 174 },
      expectedReason: "dimensions-mismatch",
    },
    {
      label: "thumbnail as original",
      metadata: { ...visualMetadata, role: "thumbnail" },
      expectedReason: "derivative-not-original",
    },
    {
      label: "invalid checksum",
      metadata: { ...visualMetadata, checksum: "0".repeat(64) },
      expectedReason: "checksum-mismatch",
    },
    {
      label: "oversized metadata",
      metadata: { ...visualMetadata, bytes: 10 * 1024 * 1024 + 1 },
      expectedReason: "size-exceeded",
    },
    {
      label: "binding mismatch",
      metadata: { ...visualMetadata, evaluatedCommit: "c".repeat(40) },
      expectedReason: "binding-mismatch",
    },
    {
      label: "secret in metadata",
      metadata: {
        ...visualMetadata,
        scenario: `token ${visualSecretToken}`,
      },
      expectedReason: "secret-detected",
    },
  ];
  for (const entry of visualRejections) {
    const rejected = await postVisual({
      runnerId: "visual-runner",
      fencingToken: 1,
      ...(entry.metadata !== undefined ? { metadata: entry.metadata } : {}),
      contentBase64: visualBase64,
    });
    assert.equal(
      rejected.status,
      422,
      `${entry.label}: ${JSON.stringify(rejected.body)}`,
    );
    assert(
      Array.isArray(rejected.body.reasons) &&
        rejected.body.reasons.includes(entry.expectedReason),
      `${entry.label}: ${JSON.stringify(rejected.body)}`,
    );
  }
  const visualListAfterRejects = await client.get<
    Array<Record<string, any>>
  >(`/api/runs/${visualRun.id}/visual-evidence`);
  assert.equal(visualListAfterRejects.length, 1);
  assert.equal(visualListAfterRejects[0]?.id, visualEvidenceId);

  // Thumbnail is generated on demand as a separate derived artifact and is
  // never presented as the original capture.
  const visualThumbnailUrl = `${url}/api/runs/${visualRun.id}/visual-evidence/${visualEvidenceId}/thumbnail`;
  const visualThumbnailResponse = await fetch(visualThumbnailUrl);
  assert.equal(visualThumbnailResponse.status, 200);
  assert.equal(visualThumbnailResponse.headers.get("content-type"), "image/png");
  const visualThumbnailBytes = Buffer.from(
    await visualThumbnailResponse.arrayBuffer(),
  );
  const visualThumbnailChecksum = createHash("sha256")
    .update(visualThumbnailBytes)
    .digest("hex");
  assert.equal(
    visualThumbnailResponse.headers.get("x-content-sha256"),
    visualThumbnailChecksum,
  );
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-role"),
    "derived",
  );
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-kind"),
    "thumbnail",
  );
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-original"),
    "false",
  );
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-derived-from"),
    visualChecksum,
  );
  assert.notEqual(visualThumbnailChecksum, visualChecksum);
  assert.notEqual(Buffer.compare(visualThumbnailBytes, visualBytes), 0);
  const visualThumbnailInspection = inspectImageBytes(visualThumbnailBytes);
  assert(visualThumbnailInspection.ok);
  assert.equal(visualThumbnailInspection.format, "image/png");
  assert(visualThumbnailInspection.width <= VISUAL_EVIDENCE_THUMBNAIL_MAX_WIDTH);
  assert(
    visualThumbnailInspection.height <= VISUAL_EVIDENCE_THUMBNAIL_MAX_HEIGHT,
  );
  assert(visualThumbnailInspection.width < 640);
  assert(visualThumbnailInspection.height < 480);
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-width"),
    String(visualThumbnailInspection.width),
  );
  assert.equal(
    visualThumbnailResponse.headers.get("x-visual-evidence-height"),
    String(visualThumbnailInspection.height),
  );
  const visualThumbnailRetry = await fetch(visualThumbnailUrl);
  assert.equal(visualThumbnailRetry.status, 200);
  assert.equal(
    visualThumbnailRetry.headers.get("x-content-sha256"),
    visualThumbnailChecksum,
  );
  assert.equal(
    Buffer.compare(
      Buffer.from(await visualThumbnailRetry.arrayBuffer()),
      visualThumbnailBytes,
    ),
    0,
  );
  const visualMetadataWithThumbnail = await client.get<Record<string, any>>(
    `/api/runs/${visualRun.id}/visual-evidence/${visualEvidenceId}`,
  );
  assert.equal(visualMetadataWithThumbnail.role, "original");
  assert.equal(visualMetadataWithThumbnail.checksum, visualChecksum);
  assert.equal(visualMetadataWithThumbnail.width, 640);
  assert.equal(visualMetadataWithThumbnail.height, 480);
  assert.equal(visualMetadataWithThumbnail.derivatives?.length, 1);
  const visualThumbnailRecord =
    visualMetadataWithThumbnail.derivatives?.[0] ?? {};
  assert.equal(visualThumbnailRecord.evidenceId, visualEvidenceId);
  assert.equal(visualThumbnailRecord.kind, "thumbnail");
  assert.equal(visualThumbnailRecord.role, "derived");
  assert.equal(visualThumbnailRecord.original, false);
  assert.equal(visualThumbnailRecord.derivedFrom, visualChecksum);
  assert.equal(visualThumbnailRecord.format, "image/png");
  assert.equal(visualThumbnailRecord.width, visualThumbnailInspection.width);
  assert.equal(visualThumbnailRecord.height, visualThumbnailInspection.height);
  assert.equal(visualThumbnailRecord.bytes, visualThumbnailBytes.length);
  assert.equal(visualThumbnailRecord.checksum, visualThumbnailChecksum);

  const visualThumbnailAsOriginal = await postVisual({
    runnerId: "visual-runner",
    fencingToken: 1,
    metadata: {
      ...visualMetadata,
      ...visualThumbnailRecord,
      scenario: visualMetadata.scenario,
      steps: visualMetadata.steps,
      expectedResult: visualMetadata.expectedResult,
      observedResult: visualMetadata.observedResult,
      device: visualMetadata.device,
      runId: visualMetadata.runId,
      baseRef: visualMetadata.baseRef,
      baseCommit: visualMetadata.baseCommit,
      evaluatedCommit: visualMetadata.evaluatedCommit,
    },
    contentBase64: visualThumbnailBytes.toString("base64"),
  });
  assert.equal(
    visualThumbnailAsOriginal.status,
    422,
    JSON.stringify(visualThumbnailAsOriginal.body),
  );
  assert(
    visualThumbnailAsOriginal.body.reasons?.includes("derivative-not-original"),
  );
  const visualStrippedThumbnailAsOriginal = await postVisual({
    runnerId: "visual-runner",
    fencingToken: 1,
    metadata: {
      ...visualMetadata,
      width: visualThumbnailInspection.width,
      height: visualThumbnailInspection.height,
      bytes: visualThumbnailBytes.length,
      checksum: visualThumbnailChecksum,
    },
    contentBase64: visualThumbnailBytes.toString("base64"),
  });
  assert.equal(
    visualStrippedThumbnailAsOriginal.status,
    422,
    JSON.stringify(visualStrippedThumbnailAsOriginal.body),
  );
  assert(
    visualStrippedThumbnailAsOriginal.body.reasons?.includes(
      "dimensions-too-small",
    ),
  );
  const visualListAfterThumbnailRejections = await client.get<
    Array<Record<string, any>>
  >(`/api/runs/${visualRun.id}/visual-evidence`);
  assert.equal(visualListAfterThumbnailRejections.length, 1);
  assert.equal(
    visualListAfterThumbnailRejections[0]?.derivatives?.length,
    1,
  );
  const visualOriginalAfterThumbnail = await fetch(
    `${url}/api/runs/${visualRun.id}/visual-evidence/${visualEvidenceId}/original`,
  );
  assert.equal(visualOriginalAfterThumbnail.status, 200);
  assert.equal(
    visualOriginalAfterThumbnail.headers.get("x-content-sha256"),
    visualChecksum,
  );
  assert.equal(
    Buffer.compare(
      Buffer.from(await visualOriginalAfterThumbnail.arrayBuffer()),
      visualBytes,
    ),
    0,
  );

  const visualDetailBeforeLoss = await detail(visualRun.id);
  const visualEventTypes = visualDetailBeforeLoss.events.map(
    (event) => event.type,
  );
  for (const type of [
    "visual-evidence.recorded",
    "visual-evidence.validated",
    "visual-evidence.rejected",
    "visual-evidence.derived",
  ]) {
    assert(visualEventTypes.includes(type), `missing visual event ${type}`);
  }
  const visualEvents = visualDetailBeforeLoss.events.filter((event) =>
    event.type.startsWith("visual-evidence."),
  );
  assert.equal(
    visualEvents.filter((event) => event.type === "visual-evidence.recorded")
      .length,
    1,
  );
  assert.equal(
    visualEvents.filter((event) => event.type === "visual-evidence.validated")
      .length,
    1,
  );
  const visualEventsJson = JSON.stringify(visualEvents);
  assert(!visualEventsJson.includes(visualSecretToken));
  assert(!visualEventsJson.includes("ghp_"));
  assert(
    visualEvents.some(
      (event) =>
        event.type === "visual-evidence.validated" &&
        event.data.checksum === visualChecksum &&
        event.data.width === 640 &&
        event.data.height === 480,
    ),
  );
  const visualDerivedEvent = visualEvents.find(
    (event) => event.type === "visual-evidence.derived",
  );
  assert(visualDerivedEvent);
  assert.equal(visualDerivedEvent.data.role, "derived");
  assert.equal(visualDerivedEvent.data.original, false);
  assert.equal(visualDerivedEvent.data.kind, "thumbnail");
  assert.equal(visualDerivedEvent.data.derivedFrom, visualChecksum);
  assert.equal(visualDerivedEvent.data.checksum, visualThumbnailChecksum);
  assert.equal(
    visualDerivedEvent.data.width,
    visualThumbnailInspection.width,
  );
  assert.equal(
    visualDerivedEvent.data.height,
    visualThumbnailInspection.height,
  );
  assert.equal(
    visualEvents.filter((event) => event.type === "visual-evidence.derived")
      .length,
    1,
  );

  // Runner loss: stop the Runner process, remove it and expire the capacity
  // authority. The Run closes, but the original bytes and metadata remain.
  visualRunner.kill("SIGKILL");
  await wait(
    async () =>
      visualRunner.exitCode !== null || visualRunner.signalCode !== null,
  );
  psql(
    `DELETE FROM runners WHERE id = 'visual-runner';
     UPDATE capacity_reservations
       SET expires_at = now() - interval '1 second'
       WHERE run_id = ${sqlLiteral(visualRun.id)} AND state = 'active';`,
  );
  let visualAfterLoss: VisualRunDetail | null = null;
  await waitUntil(async () => {
    visualAfterLoss = await detail(visualRun.id);
    return ["blocked", "failed", "cancelled", "expired"].includes(
      visualAfterLoss.run.status,
    );
  }, "visual evidence run closed after runner loss");
  assert.notEqual(visualAfterLoss!.run.status, "running");
  assert.equal(visualAfterLoss!.visualEvidence?.length, 1);
  assert.equal(
    visualAfterLoss!.visualEvidence?.[0]?.checksum,
    visualChecksum,
  );
  assert.equal(visualAfterLoss!.visualEvidence?.[0]?.role, "original");
  assert.equal(
    visualAfterLoss!.visualEvidence?.[0]?.derivatives?.[0]?.role,
    "derived",
  );
  const visualThumbnailAfterLoss = await fetch(visualThumbnailUrl);
  assert.equal(visualThumbnailAfterLoss.status, 200);
  assert.equal(
    visualThumbnailAfterLoss.headers.get("x-visual-evidence-role"),
    "derived",
  );
  assert.equal(
    visualThumbnailAfterLoss.headers.get("x-content-sha256"),
    visualThumbnailChecksum,
  );
  assert.equal(
    Buffer.compare(
      Buffer.from(await visualThumbnailAfterLoss.arrayBuffer()),
      visualThumbnailBytes,
    ),
    0,
  );
  const visualOriginalResponse = await fetch(
    `${url}/api/runs/${visualRun.id}/visual-evidence/${visualEvidenceId}/original`,
  );
  assert.equal(visualOriginalResponse.status, 200);
  assert.equal(visualOriginalResponse.headers.get("content-type"), "image/png");
  assert.equal(
    visualOriginalResponse.headers.get("x-content-sha256"),
    visualChecksum,
  );
  const recoveredVisualBytes = Buffer.from(
    await visualOriginalResponse.arrayBuffer(),
  );
  assert.equal(recoveredVisualBytes.length, visualBytes.length);
  assert.equal(Buffer.compare(recoveredVisualBytes, visualBytes), 0);
  const visualMetadataResponse = await client.get<Record<string, any>>(
    `/api/runs/${visualRun.id}/visual-evidence/${visualEvidenceId}`,
  );
  assert.equal(visualMetadataResponse.scenario, visualMetadata.scenario);
  assert.deepEqual(visualMetadataResponse.steps, visualMetadata.steps);
  assert.equal(
    visualMetadataResponse.expectedResult,
    visualMetadata.expectedResult,
  );
  assert.equal(
    visualMetadataResponse.observedResult,
    visualMetadata.observedResult,
  );
  assert.equal(visualMetadataResponse.device.name, "desktop-chrome");
  assert.equal(visualMetadataResponse.baseRef, "refs/remotes/origin/dev");
  assert.equal(visualMetadataResponse.baseCommit, reviewBase);
  assert.equal(visualMetadataResponse.evaluatedCommit, reviewCommit);
  const visualCliText = cli("run", "visual-evidence", visualRun.id);
  for (const token of [
    "original · 640×480",
    visualMetadata.scenario,
    "desktop-chrome",
    "1440×900",
    visualChecksum,
    "refs/remotes/origin/dev",
    reviewBase,
    reviewCommit,
    "derivada (não original)",
    "miniatura",
    `${visualThumbnailInspection.width}×${visualThumbnailInspection.height}`,
    visualThumbnailChecksum,
    `derivada de ${visualChecksum}`,
  ]) {
    assert(
      visualCliText.includes(token),
      `visual CLI missing ${token}: ${visualCliText}`,
    );
  }
  const visualCliJson = JSON.parse(
    cli("run", "visual-evidence", visualRun.id, "--json"),
  ) as Array<Record<string, any>>;
  assert.equal(visualCliJson.length, 1);
  assert.equal(visualCliJson[0]?.checksum, visualChecksum);
  assert.equal(visualCliJson[0]?.derivatives?.[0]?.role, "derived");
  assert.equal(visualCliJson[0]?.derivatives?.[0]?.original, false);
  assert.equal(
    visualCliJson[0]?.derivatives?.[0]?.checksum,
    visualThumbnailChecksum,
  );
  assert.equal(
    visualCliJson[0]?.derivatives?.[0]?.derivedFrom,
    visualChecksum,
  );
  const visualShowCli = cli("run", "show", visualRun.id);
  assert(visualShowCli.includes("Evidências visuais (1):"));
  assert(visualShowCli.includes("original · 640×480"));
  assert(visualShowCli.includes(visualMetadata.scenario));
  assert(visualShowCli.includes("desktop-chrome"));
  assert(visualShowCli.includes(visualChecksum));
  assert(visualShowCli.includes(reviewBase));
  assert(visualShowCli.includes(reviewCommit));
  assert(visualShowCli.includes("derivada (não original)"));
  assert(visualShowCli.includes(visualThumbnailChecksum));
  assert(visualShowCli.includes(`derivada de ${visualChecksum}`));
  const visualRuns = await client.get<Array<Record<string, any>>>("/api/runs");
  const listedVisualRun = visualRuns.find(
    (entry) => entry.id === visualRun.id,
  );
  assert(listedVisualRun);
  assert.equal(listedVisualRun.visualEvidence?.length, 1);
  assert.equal(listedVisualRun.visualEvidence?.[0]?.checksum, visualChecksum);
  assert.equal(listedVisualRun.visualEvidence?.[0]?.role, "original");
  assert.equal(
    listedVisualRun.visualEvidence?.[0]?.derivatives?.[0]?.role,
    "derived",
  );
  const visualStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusVisualRun = visualStatus.recentRuns.find(
    (entry) => entry.id === visualRun.id,
  );
  assert(statusVisualRun);
  assert.equal(statusVisualRun.visualEvidence?.length, 1);
  assert.equal(
    statusVisualRun.visualEvidence?.[0]?.derivatives?.[0]?.checksum,
    visualThumbnailChecksum,
  );

  // Ticket #87: the capture contract travels in the Run to the Harness, the
  // Runner collects originals/metadata from the authorized area and delivers
  // them to the Orchestrator, which validates and persists or refuses them.
  const captureFixtureScript = [
    'import { mkdirSync, readFileSync, writeFileSync } from "node:fs";',
    'import path from "node:path";',
    'import { deflateSync } from "node:zlib";',
    'const prompt = process.argv[2] ?? "";',
    'const contractPath = process.env.FACTORY_VISUAL_CAPTURE_CONTRACT ?? "";',
    'const evidenceDir = process.env.FACTORY_VISUAL_EVIDENCE_DIR ?? "";',
    'if (!contractPath || !evidenceDir) process.exit(2);',
    'const contract = JSON.parse(readFileSync(contractPath, "utf8"));',
    'const first = contract.scenarios[0];',
    'if (!prompt.includes(first.scenario) || !prompt.includes(first.device.name) || !prompt.includes(String(first.device.viewportWidth)) || !prompt.includes(first.expectedResult) || !prompt.includes(first.steps[0])) process.exit(3);',
    'const crc32 = (bytes) => { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; };',
    'const chunk = (type, data) => { const typeBytes = Buffer.from(type, "ascii"); const length = Buffer.alloc(4); length.writeUInt32BE(data.length, 0); const body = Buffer.concat([typeBytes, data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0); return Buffer.concat([length, body, crc]); };',
    'const makePng = (width, height) => { const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((width * 4 + 1) * height); for (let row = 0; row < height; row += 1) raw[row * (width * 4 + 1) + 1] = row % 256; return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); };',
    'mkdirSync(evidenceDir, { recursive: true });',
    'const mode = ["MISSING_CAPTURE", "PARTIAL", "TINY", "THUMB", "MISSING_METADATA", "WRONG_COMMIT", "CONTRACT_MISMATCH"].find((candidate) => prompt.includes("CAPTURE-" + candidate)) ?? "OK";',
    'if (mode === "MISSING_CAPTURE") process.exit(0);',
    'const captures = [];',
    'const scenarios = mode === "PARTIAL" ? contract.scenarios.slice(0, 1) : contract.scenarios;',
    'for (let index = 0; index < scenarios.length; index += 1) {',
    '  const scenario = scenarios[index];',
    '  const file = "capture-" + index + ".png";',
    '  const bytes = mode === "TINY" && index === 0 ? makePng(286, 174) : makePng(640, 480);',
    '  writeFileSync(path.join(evidenceDir, file), bytes);',
    '  let metadata = { scenario: scenario.scenario, device: scenario.device, steps: scenario.steps, expectedResult: scenario.expectedResult, observedResult: "observado: " + scenario.scenario };',
    '  if (index === 0 && mode === "THUMB") metadata = { ...metadata, role: "thumbnail" };',
    '  if (index === 0 && mode === "WRONG_COMMIT") metadata = { ...metadata, evaluatedCommit: "c".repeat(40) };',
    '  if (index === 0 && mode === "CONTRACT_MISMATCH") metadata = { ...metadata, expectedResult: "resultado divergente" };',
    '  captures.push(mode === "MISSING_METADATA" && index === 0 ? { file } : { file, metadata });',
    '}',
    'writeFileSync(path.join(evidenceDir, "manifest.json"), JSON.stringify({ version: 1, captures }));',
  ].join("\n");
  writeFileSync(join(rootDir, "capture-fixture.ts"), captureFixtureScript, {
    mode: 0o600,
  });

  const captureContract = createVisualCaptureContract({
    version: 1,
    scenarios: [
      {
        scenario: "checkout com carrinho válido",
        device: {
          name: "desktop-chrome",
          viewportWidth: 1440,
          viewportHeight: 900,
          pixelRatio: 1,
        },
        steps: ["abrir catálogo", "adicionar item", "abrir checkout"],
        expectedResult: "resumo do pedido visível",
      },
      {
        scenario: "checkout vazio",
        device: {
          name: "mobile-safari",
          viewportWidth: 390,
          viewportHeight: 844,
          pixelRatio: 2,
        },
        steps: ["abrir carrinho vazio"],
        expectedResult: "mensagem de carrinho vazio visível",
      },
    ],
  });
  const captureProjectId = "fixture-visual-capture";
  // Earlier scenarios integrate into the review remote; a new write Run starts
  // from the base it holds now.
  const captureBase = execFileSync(
    "git",
    ["ls-remote", reviewRemote, "refs/heads/dev"],
    { encoding: "utf8" },
  ).split("\t")[0]!;
  await client.post("/api/projects", {
    id: captureProjectId,
    name: captureProjectId,
    repoPath: reviewRepo,
    gitRemote: reviewRemote,
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["capture-profile"],
      maxConcurrentRuns: 1,
      verificationCommands: [
        { name: "implemented-file", command: "test -f implemented.txt" },
      ],
    },
    github: {
      repository: "acme/fixture",
      allowedLabels: [],
      allowedCommands: [],
      taskMapping: {},
      publishDecomposition: "none",
    },
  });
  const createCaptureRun = async (marker: string) => {
    const run = await client.post<{ id: string }>("/api/runs", {
      projectId: captureProjectId,
      ticketRef: `CAPTURE-${marker}`,
      task: "implement",
      modelTier: "economy",
      prompt: `CAPTURE-${marker} captura visual original`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
      captureContract,
    });
    createdDatabases.push(defaultRunDatabaseName(run.id));
    return run.id;
  };
  const acceptedCaptureRunId = await createCaptureRun("OK");
  const refusalCases: Array<{
    marker: string;
    reason: string;
    missingScenarios?: string[];
  }> = [
    { marker: "MISSING_CAPTURE", reason: "missing-capture", missingScenarios: ["checkout com carrinho válido", "checkout vazio"] },
    { marker: "PARTIAL", reason: "missing-capture", missingScenarios: ["checkout vazio"] },
    { marker: "TINY", reason: "dimensions-too-small" },
    { marker: "THUMB", reason: "derivative-not-original" },
    { marker: "MISSING_METADATA", reason: "missing-metadata" },
    { marker: "WRONG_COMMIT", reason: "binding-mismatch" },
    { marker: "CONTRACT_MISMATCH", reason: "contract-mismatch" },
  ];
  const refusalRuns: Array<{
    runId: string;
    reason: string;
    missingScenarios?: string[];
  }> = [];
  for (const entry of refusalCases) {
    refusalRuns.push({
      runId: await createCaptureRun(entry.marker),
      reason: entry.reason,
      missingScenarios: entry.missingScenarios,
    });
  }
  const directCaptureRun = await client.post<{ id: string }>("/api/runs", {
    projectId: captureProjectId,
    ticketRef: "CAPTURE-DIRECT-REFUSAL",
    task: "implement",
    modelTier: "economy",
    prompt: "captura direta sem entrega",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    captureContract,
  });
  createdDatabases.push(defaultRunDatabaseName(directCaptureRun.id));
  seedAssignedWithCapacity(directCaptureRun.id, "direct-capture-runner");
  const directRunning = await postStatus(
    `/api/runs/${directCaptureRun.id}/status`,
    {
      runnerId: "direct-capture-runner",
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        commitSha: reviewCommit,
      },
    },
  );
  assert.equal(directRunning.status, 200, JSON.stringify(directRunning.body));
  const directRefusal = await postStatus(
    `/api/runs/${directCaptureRun.id}/status`,
    {
      runnerId: "direct-capture-runner",
      fencingToken: 1,
      status: "succeeded",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        commitSha: reviewCommit,
      },
    },
  );
  assert.equal(directRefusal.status, 422, JSON.stringify(directRefusal.body));
  assert(
    Array.isArray(directRefusal.body.reasons) &&
      directRefusal.body.reasons.includes("missing-capture"),
  );
  assert.deepEqual(directRefusal.body.missingScenarios, [
    "checkout com carrinho válido",
    "checkout vazio",
  ]);
  const directClosed = await postStatus(
    `/api/runs/${directCaptureRun.id}/status`,
    {
      runnerId: "direct-capture-runner",
      fencingToken: 1,
      status: "cancelled",
      error: "fixture cleanup",
    },
  );
  assert.equal(directClosed.status, 200);

  const captureRuntimeRoot = join(rootDir, "runtime-visual-capture");
  const captureRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "capture-runner",
    FACTORY_RUNNER_NAME: "Capture Runner",
    FACTORY_RUNNER_PROFILE: "capture-profile",
    FACTORY_RUNNER_HOST: "capture-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "implement",
    FACTORY_WORKSPACE_ROOT: captureRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 42),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
    FACTORY_GITHUB_API_URL: githubBaseUrl,
    FACTORY_GITHUB_TOKEN: "pilot-github-token",
  });
  extraRunners.push(captureRunner);
  await wait(async () => {
    const entries = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = entries.find((runner) => runner.id === "capture-runner");
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });

  let acceptedCaptureDetail: VisualRunDetail | null = null;
  await waitUntil(async () => {
    acceptedCaptureDetail = await detail(acceptedCaptureRunId);
    return ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
      acceptedCaptureDetail.run.status,
    );
  }, "visual capture accepted run terminal");
  assert.equal(
    acceptedCaptureDetail!.run.status,
    "succeeded",
    JSON.stringify(acceptedCaptureDetail!.run),
  );
  for (const entry of refusalRuns) {
    let refusalDetail: VisualRunDetail | null = null;
    await waitUntil(async () => {
      refusalDetail = await detail(entry.runId);
      return ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
        refusalDetail.run.status,
      );
    }, `visual capture refusal ${entry.reason} terminal`);
    assert.equal(
      refusalDetail!.run.status,
      "blocked",
      `${entry.reason}: ${JSON.stringify(refusalDetail!.run)}`,
    );
    const visualCaptureResult = refusalDetail!.run.result?.visualCapture as
      | { ok?: boolean; reasons?: string[]; missingScenarios?: string[] }
      | undefined;
    assert.equal(visualCaptureResult?.ok, false);
    assert(
      Array.isArray(visualCaptureResult?.reasons) &&
        visualCaptureResult!.reasons!.includes(entry.reason),
      `${entry.reason}: ${JSON.stringify(refusalDetail!.run.result)}`,
    );
    if (entry.missingScenarios) {
      assert.deepEqual(
        visualCaptureResult?.missingScenarios,
        entry.missingScenarios,
      );
    }
    const refusedEvidence = await client.get<Array<Record<string, any>>>(
      `/api/runs/${entry.runId}/visual-evidence`,
    );
    assert.equal(refusedEvidence.length, 0);
  }

  const captureOpencodeLog = readFileSync(opencodeLogPath, "utf8");
  for (const token of [
    "Contrato de captura visual obrigatório",
    "checkout com carrinho válido",
    "desktop-chrome",
    "1440×900",
    "abrir catálogo",
    "resumo do pedido visível",
    "mobile-safari",
    "390×844",
  ]) {
    assert(
      captureOpencodeLog.includes(token),
      `harness prompt missing capture contract token ${token}`,
    );
  }

  const acceptedDetail = await detail(acceptedCaptureRunId);
  assert.equal(acceptedDetail.run.task, "implement");
  assert.equal(acceptedDetail.visualEvidence?.length, 2);
  assert.equal(acceptedDetail.visualCaptureCoverage?.complete, true);
  assert.equal(acceptedDetail.visualCaptureCoverage?.covered, 2);
  assert.equal(
    (acceptedDetail.run as Record<string, any>).visualCaptureContract
      ?.scenarios?.length,
    2,
  );
  const expectedCaptureBytes = makeVisualPng(640, 480);
  const expectedCaptureChecksum = createHash("sha256")
    .update(expectedCaptureBytes)
    .digest("hex");
  const evidenceByScenario = new Map(
    acceptedDetail.visualEvidence!.map((entry) => [entry.scenario, entry]),
  );
  for (const scenario of captureContract.scenarios) {
    const evidence = evidenceByScenario.get(scenario.scenario);
    assert(evidence, `missing accepted capture for ${scenario.scenario}`);
    assert.equal(evidence.width, 640);
    assert.equal(evidence.height, 480);
    assert.equal(evidence.format, "image/png");
    assert.equal(evidence.checksum, expectedCaptureChecksum);
    assert.equal(evidence.device.name, scenario.device.name);
    assert.equal(evidence.device.viewportWidth, scenario.device.viewportWidth);
    assert.equal(evidence.device.viewportHeight, scenario.device.viewportHeight);
    assert.deepEqual(evidence.steps, scenario.steps);
    assert.equal(evidence.expectedResult, scenario.expectedResult);
    assert.equal(evidence.baseRef, "refs/remotes/origin/dev");
    assert.equal(evidence.baseCommit, captureBase);
    assert.match(String(evidence.evaluatedCommit), /^[a-f0-9]{40}$/);
    assert.notEqual(evidence.evaluatedCommit, reviewBase);
  }
  const evaluatedCaptureCommit = acceptedDetail.visualEvidence![0]!
    .evaluatedCommit as string;
  const acceptedEvidenceId = acceptedDetail.visualEvidence![0]!.id as string;

  // The original Runner is gone; the accepted original bytes and metadata
  // must remain recoverable from the Orchestrator.
  captureRunner.kill("SIGKILL");
  await wait(
    async () =>
      captureRunner.exitCode !== null || captureRunner.signalCode !== null,
  );
  const captureOriginalResponse = await fetch(
    `${url}/api/runs/${acceptedCaptureRunId}/visual-evidence/${acceptedEvidenceId}/original`,
  );
  assert.equal(captureOriginalResponse.status, 200);
  assert.equal(
    captureOriginalResponse.headers.get("content-type"),
    "image/png",
  );
  assert.equal(
    captureOriginalResponse.headers.get("x-content-sha256"),
    expectedCaptureChecksum,
  );
  const recoveredCaptureBytes = Buffer.from(
    await captureOriginalResponse.arrayBuffer(),
  );
  assert.equal(Buffer.compare(recoveredCaptureBytes, expectedCaptureBytes), 0);

  const captureRunsList = await client.get<Array<Record<string, any>>>(
    "/api/runs",
  );
  const listedCaptureRun = captureRunsList.find(
    (entry) => entry.id === acceptedCaptureRunId,
  );
  assert(listedCaptureRun);
  assert.equal(listedCaptureRun.visualEvidence?.length, 2);
  assert.equal(listedCaptureRun.visualCaptureCoverage?.complete, true);
  const captureStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusCaptureRun = captureStatus.recentRuns.find(
    (entry) => entry.id === acceptedCaptureRunId,
  );
  assert(statusCaptureRun);
  assert.equal(statusCaptureRun.visualEvidence?.length, 2);
  assert.equal(statusCaptureRun.visualCaptureCoverage?.complete, true);

  const captureCliText = cli("run", "show", acceptedCaptureRunId);
  for (const token of [
    "Contrato de captura visual (2 cenário(s)):",
    "Cobertura: 2/2 · completo",
    "checkout com carrinho válido",
    "desktop-chrome 1440×900 @1x",
    "abrir catálogo → adicionar item → abrir checkout",
    "esperado: resumo do pedido visível",
    "640×480",
    "desktop-chrome",
    expectedCaptureChecksum,
    "refs/remotes/origin/dev",
    captureBase,
    evaluatedCaptureCommit,
  ]) {
    assert(
      captureCliText.includes(token),
      `capture CLI missing ${token}: ${captureCliText}`,
    );
  }
  const captureCliJson = JSON.parse(
    cli("run", "show", acceptedCaptureRunId, "--json"),
  ) as Record<string, any>;
  assert.equal(captureCliJson.run.visualCaptureContract?.scenarios?.length, 2);
  assert.equal(captureCliJson.visualCaptureCoverage?.complete, true);
  assert.equal(captureCliJson.visualEvidence?.length, 2);
  const captureEvidenceCli = cli(
    "run",
    "visual-evidence",
    acceptedCaptureRunId,
  );
  for (const token of [
    "640×480",
    "checkout com carrinho válido",
    "desktop-chrome",
    "1440×900",
    expectedCaptureChecksum,
    captureBase,
    evaluatedCaptureCommit,
  ]) {
    assert(
      captureEvidenceCli.includes(token),
      `capture visual-evidence CLI missing ${token}: ${captureEvidenceCli}`,
    );
  }

  // The capture project is intentionally restricted to `capture-profile` with
  // only `implement` capability, so its succeeded capture Run auto-schedules
  // an `automated-review` Run that no Runner can claim. `claimNextRun` selects
  // the single global queue head, so that unprocessable Run would block every
  // later pilot scenario. Finalize the scheduled review records (so a later
  // detail/read never reschedules it) and cancel the queued review Run(s)
  // without touching production claim semantics.
  const captureProjectLiteral = sqlLiteral(captureProjectId);
  psql(
    `UPDATE run_reviews
       SET status = 'findings',
           verdict = 'findings',
           findings = '[]'::jsonb,
           rejection_reasons = '[]'::jsonb,
           failure = NULL,
           updated_at = now()
     WHERE project_id = ${captureProjectLiteral}
       AND status NOT IN ('approved', 'findings');
     DELETE FROM visual_reviews
     WHERE project_id = ${captureProjectLiteral};
     UPDATE runs
       SET status = 'cancelled',
           error = 'fixture visual capture cleanup: project has no automated-review runner',
           finished_at = COALESCE(finished_at, now())
     WHERE project_id = ${captureProjectLiteral}
       AND task = 'automated-review'
       AND status IN ('queued', 'assigned', 'running');`,
  );
  await detail(acceptedCaptureRunId);
  // The detail read retries integration validation for the finalized review
  // record; cancel that queued run too because capture-profile only supports
  // implement and an unclaimable queue head would block later pilots.
  psql(
    `UPDATE runs
       SET status = 'cancelled',
           error = 'fixture visual capture cleanup: project has no automated-review runner',
           finished_at = COALESCE(finished_at, now())
     WHERE project_id = ${captureProjectLiteral}
       AND task = 'integration-validation'
       AND status IN ('queued', 'assigned', 'running');`,
  );
  const captureRunsAfterCleanup = await client.get<
    Array<Record<string, any>>
  >("/api/runs");
  assert.equal(
    captureRunsAfterCleanup.some(
      (entry) =>
        entry.projectId === captureProjectId &&
        ["automated-review", "integration-validation"].includes(entry.task) &&
        ["queued", "assigned", "running"].includes(entry.status),
    ),
    false,
  );
}
