import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import type { spawn } from "node:child_process";
import {
  codeRestorationChecksum,
  createApprovedReferenceMetadata,
  createCodeDeliveryContract,
  createVisualCaptureContract,
  createVisualEvidenceMetadata,
  evaluateCodeRestoration,
  parseCodeDeliveryArtifact,
  summarizeCodeDelivery,
} from "@software-factory/core";

type SpawnedProcess = ReturnType<typeof spawn>;

export interface PilotVisualReviewDeps {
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
  detail: (id: string) => Promise<Record<string, any>>;
  wait: (check: () => Promise<boolean>) => Promise<void>;
  waitUntil: (
    check: () => Promise<boolean>,
    label: string,
    timeoutMs?: number,
  ) => Promise<void>;
  cli: (...args: any[]) => any;
  psql: (statement: string) => unknown;
  sqlLiteral: (value: string) => string;
  seedAssignedWithCapacity: (runId: string, runnerId: string) => void;
}

const sha256 = (value: string | Uint8Array) =>
  createHash("sha256").update(value).digest("hex");

const fixtureRestorationProof = (baseCommit: string) => {
  const files = [
    {
      path: "implemented.txt",
      checksum: sha256("fixture\n"),
      bytes: 8,
    },
  ];
  const checksum = codeRestorationChecksum(files);
  return evaluateCodeRestoration({
    expectedBaseCommit: baseCommit,
    reference: { baseCommit, checksum, files },
    observation: { present: true, baseCommit, files, checksum },
  });
};

const visualReviewCrc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1)
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const visualReviewPngChunk = (type: string, data: Buffer): Buffer => {
  const typeBytes = Buffer.from(type, "ascii");
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([typeBytes, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(visualReviewCrc32(body), 0);
  return Buffer.concat([length, body, crc]);
};

const makeVisualReviewPng = (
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
    visualReviewPngChunk("IHDR", ihdr),
    visualReviewPngChunk("IDAT", deflateSync(raw)),
    visualReviewPngChunk("IEND", Buffer.alloc(0)),
  ]);
};

export async function verifyVisualReviewPilot(
  deps: PilotVisualReviewDeps,
): Promise<void> {
  const {
    url,
    pilotLockPort,
    reviewBase,
    reviewCommit,
    reviewRepo,
    githubBaseUrl,
    models,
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

  // Fixture harness: reads the visual review prompt, verifies it carries the
  // reference version/device/scenario and original file paths, then emits the
  // combined review + visual JSON decision.
  const fixtureScript = [
    'import { readFileSync, existsSync } from "node:fs";',
    'const prompt = process.argv[2] ?? "";',
    'const ref = prompt.match(/referência aprovada v(\\d+) \\(([0-9a-f-]{36}), sha256 ([a-f0-9]{64})\\) \\| arquivo: ([^\\n]+)/);',
    'const cap = prompt.match(/- cenário ([^|]+) \\| dispositivo ([^ ]+) (\\d+)×(\\d+)(?: @([\\d.]+)x)? \\| captura original sha256 ([a-f0-9]{64}) \\| arquivo: ([^\\n]+)/);',
    'if (!ref || !cap) process.exit(4);',
    'const referenceId = ref[2];',
    'const referenceVersion = Number(ref[1]);',
    'const referenceChecksum = ref[3];',
    'const referenceFile = ref[4].trim();',
    'const scenario = cap[1].trim();',
    'const device = { name: cap[2], viewportWidth: Number(cap[3]), viewportHeight: Number(cap[4]), ...(cap[5] ? { pixelRatio: Number(cap[5]) } : {}) };',
    'const evidenceChecksum = cap[6];',
    'const evidenceFile = cap[7].trim();',
    'if (!referenceFile || !evidenceFile || !existsSync(referenceFile) || !existsSync(evidenceFile)) process.exit(5);',
    'if (!prompt.includes("formato, dimensões, checksum e vínculo")) process.exit(6);',
    'const deviation = prompt.includes("VISUAL-REVIEW-DEVIATION") || (prompt.includes("VISUAL-REVIEW-REWORK-CYCLE") && !prompt.includes("task rework"));',
    'const visual = deviation ? { verdict: "findings", findings: [{ severity: "high", referenceId, referenceVersion, referenceChecksum, scenario, device, deviation: "botão de pagamento ausente na captura", evidence: "captura 640×480 sha256 " + evidenceChecksum }] } : { verdict: "approved", findings: [] };',
    'const decision = { verdict: "approved", findings: [], visual };',
    'const text = "```json\\n" + JSON.stringify(decision) + "\\n```";',
    'console.log(JSON.stringify({ type: "text", part: { type: "text", text } }));',
  ].join("\n");
  writeFileSync(join(rootDir, "visual-review-fixture.ts"), fixtureScript, {
    mode: 0o600,
  });

  const reworkFixtureScript = [
    'import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";',
    'import path from "node:path";',
    'import { deflateSync } from "node:zlib";',
    'const crc32 = (bytes) => { let crc = 0xffffffff; for (const byte of bytes) { crc ^= byte; for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0); } return (crc ^ 0xffffffff) >>> 0; };',
    'const chunk = (type, data) => { const typeBytes = Buffer.from(type, "ascii"); const length = Buffer.alloc(4); length.writeUInt32BE(data.length, 0); const body = Buffer.concat([typeBytes, data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body), 0); return Buffer.concat([length, body, crc]); };',
    'const makePng = (width, height, variant = 0) => { const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4); ihdr[8] = 8; ihdr[9] = 6; const raw = Buffer.alloc((width * 4 + 1) * height); for (let row = 0; row < height; row += 1) { raw[row * (width * 4 + 1) + 1] = (row + variant) % 256; raw[row * (width * 4 + 1) + 2] = variant % 256; } return Buffer.concat([Buffer.from([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]); };',
    'const contractPath = process.env.FACTORY_VISUAL_CAPTURE_CONTRACT;',
    'const evidenceDir = process.env.FACTORY_VISUAL_EVIDENCE_DIR;',
    'if (!contractPath || !evidenceDir) process.exit(4);',
    'const contract = JSON.parse(readFileSync(contractPath, "utf8"));',
    'mkdirSync(evidenceDir, { recursive: true });',
    'const captures = [];',
    'contract.scenarios.forEach((scenario, index) => {',
    '  const file = "capture-" + index + ".png";',
    '  writeFileSync(path.join(evidenceDir, file), makePng(640, 480, 70 + index));',
    '  captures.push({ file, metadata: { scenario: scenario.scenario, device: scenario.device, steps: scenario.steps, expectedResult: scenario.expectedResult, observedResult: "corrigido: " + scenario.scenario } });',
    '});',
    'writeFileSync(path.join(evidenceDir, "manifest.json"), JSON.stringify({ version: 1, captures }, null, 2) + "\\n");',
    'if (!existsSync("implemented.txt")) process.exit(5);',
    'writeFileSync("implemented.txt", readFileSync("implemented.txt", "utf8") + "\\nfixed visually\\n");',
  ].join("\n");
  writeFileSync(join(rootDir, "visual-rework-fixture.ts"), reworkFixtureScript, {
    mode: 0o600,
  });

  const projectId = "fixture-visual-review";
  // Dedicated remote for this project so the base stays at reviewBase until
  // this scenario explicitly advances it (prior pilot flows advance
  // reviewRemote's dev branch).
  const visualReviewRemote = join(rootDir, "remote-visual-review.git");
  execFileSync("git", ["init", "--bare", "-q", visualReviewRemote]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "push",
    "-q",
    visualReviewRemote,
    `${reviewBase}:refs/heads/dev`,
  ]);
  const scenarioDesktop = "checkout com carrinho válido";
  const scenarioMobile = "checkout vazio";
  const deviceDesktop = {
    name: "desktop-chrome",
    viewportWidth: 1440,
    viewportHeight: 900,
    pixelRatio: 1,
  };
  const deviceMobile = {
    name: "mobile-safari",
    viewportWidth: 390,
    viewportHeight: 844,
    pixelRatio: 2,
  };
  const captureContract = createVisualCaptureContract({
    version: 1,
    scenarios: [
      {
        scenario: scenarioDesktop,
        device: deviceDesktop,
        steps: ["abrir catálogo", "adicionar item", "abrir checkout"],
        expectedResult: "resumo do pedido visível",
      },
      {
        scenario: scenarioMobile,
        device: deviceMobile,
        steps: ["abrir carrinho vazio"],
        expectedResult: "mensagem de carrinho vazio visível",
      },
    ],
  });

  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: reviewRepo,
    gitRemote: visualReviewRemote,
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["visual-review-profile", "validation-profile"],
      maxConcurrentRuns: 2,
      maxReworkAttempts: 2,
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

  const referenceBytesDesktop = makeVisualReviewPng(640, 480, 11);
  const referenceBytesMobile = makeVisualReviewPng(640, 480, 12);
  const registerReference = async (
    scenario: string,
    device: Record<string, unknown>,
    bytes: Buffer,
    source: string,
    targetProjectId = projectId,
  ) => {
    const metadata = createApprovedReferenceMetadata({
      bytes,
      projectId: targetProjectId,
      scenario,
      source,
      sourceKind: "prototype",
      device: device as never,
    });
    const response = await fetch(
      `${url}/api/projects/${targetProjectId}/references`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          metadata,
          contentBase64: bytes.toString("base64"),
        }),
      },
    );
    assert.equal(
      response.status,
      201,
      `reference ${scenario}: ${await response.clone().text()}`,
    );
    return (await response.json()) as Record<string, any>;
  };
  const referenceDesktop = await registerReference(
    scenarioDesktop,
    deviceDesktop,
    referenceBytesDesktop,
    "https://design.exemplo.fixture/checkout-v1",
  );
  const referenceMobile = await registerReference(
    scenarioMobile,
    deviceMobile,
    referenceBytesMobile,
    "https://design.exemplo.fixture/cart-empty-v1",
  );
  assert.equal(referenceDesktop.referenceVersion, 1);
  assert.equal(referenceMobile.referenceVersion, 1);

  const reviewRuntimeRoot = join(rootDir, "runtime-visual-review");
  const reviewRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "visual-review-runner",
    FACTORY_RUNNER_NAME: "Visual Review Runner",
    FACTORY_RUNNER_PROFILE: "visual-review-profile",
    FACTORY_RUNNER_HOST: "visual-review-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "automated-review",
    FACTORY_WORKSPACE_ROOT: reviewRuntimeRoot,
    FACTORY_LOCK_PORT: String(pilotLockPort + 36),
    FACTORY_OPENCODE_TIMEOUT_MS: "15000",
    FACTORY_GITHUB_API_URL: githubBaseUrl,
    FACTORY_GITHUB_TOKEN: "pilot-github-token",
  });
  extraRunners.push(reviewRunner);
  await wait(async () => {
    const entries = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = entries.find(
      (runner) => runner.id === "visual-review-runner",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });

  const reviewDiff = execFileSync(
    "git",
    [
      "-C",
      reviewRepo,
      "diff",
      "--no-color",
      "--no-ext-diff",
      `${reviewBase}..${reviewCommit}`,
    ],
    { encoding: "utf8" },
  );
  const uploadArtifact = async (
    runId: string,
    runnerId: string,
    fencingToken: number,
    kind: string,
    content: string,
    path: string,
  ) => {
    const response = await fetch(`${url}/api/runs/${runId}/artifacts`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        runnerId,
        fencingToken,
        kind,
        path,
        content,
        checksum: sha256(content),
        metadata: {},
      }),
    });
    assert.equal(
      response.status,
      201,
      `artifact ${kind}: ${await response.clone().text()}`,
    );
  };

  const createInterfaceRun = async (
    ticketRef: string,
    options: {
      projectId?: string;
      restoration?: unknown;
      evidenceVariantBase?: number;
    } = {},
  ): Promise<{ sourceRunId: string; evidence: Array<Record<string, any>> }> => {
    const runProjectId = options.projectId ?? projectId;
    const variantBase = options.evidenceVariantBase ?? 21;
    const created = await client.post<{ id: string }>("/api/runs", {
      projectId: runProjectId,
      ticketRef,
      task: "implement",
      modelTier: "economy",
      prompt: `${ticketRef} interface com evidências visuais`,
      requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
      captureContract,
    });
    createdDatabases.push(defaultRunDatabaseName(created.id));
    const writerId = "visual-review-writer";
    seedAssignedWithCapacity(created.id, writerId);
    const running = await postStatus(`/api/runs/${created.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "running",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        commitSha: reviewCommit,
        model: "producer/model-review#low",
      },
    });
    assert.equal(running.status, 200, JSON.stringify(running.body));

    const scenarioEvidence: Array<{
      scenario: string;
      device: Record<string, unknown>;
      steps: string[];
      expectedResult: string;
      bytes: Buffer;
      checksum: string;
      metadata: Record<string, any>;
    }> = [
      {
        scenario: scenarioDesktop,
        device: deviceDesktop,
        steps: captureContract.scenarios[0]!.steps,
        expectedResult: captureContract.scenarios[0]!.expectedResult,
        bytes: makeVisualReviewPng(640, 480, variantBase),
        checksum: sha256(makeVisualReviewPng(640, 480, variantBase)),
        metadata: {},
      },
      {
        scenario: scenarioMobile,
        device: deviceMobile,
        steps: captureContract.scenarios[1]!.steps,
        expectedResult: captureContract.scenarios[1]!.expectedResult,
        bytes: makeVisualReviewPng(390, 844, variantBase + 1),
        checksum: sha256(makeVisualReviewPng(390, 844, variantBase + 1)),
        metadata: {},
      },
    ];
    for (const entry of scenarioEvidence) {
      entry.metadata = createVisualEvidenceMetadata({
        bytes: entry.bytes,
        runId: created.id,
        baseRef: "refs/remotes/origin/dev",
        baseCommit: reviewBase,
        evaluatedCommit: reviewCommit,
        scenario: entry.scenario,
        steps: entry.steps,
        expectedResult: entry.expectedResult,
        observedResult: `observado: ${entry.scenario}`,
        device: entry.device as never,
      });
      const response = await fetch(
        `${url}/api/runs/${created.id}/visual-evidence`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            runnerId: writerId,
            fencingToken: 1,
            metadata: entry.metadata,
            contentBase64: entry.bytes.toString("base64"),
          }),
        },
      );
      assert.equal(
        response.status,
        201,
        `visual evidence ${entry.scenario}: ${await response.clone().text()}`,
      );
    }

    const reportContent = `# implement report ${ticketRef}\n`;
    const summaryContent =
      JSON.stringify(
        {
          runId: created.id,
          task: "implement",
          baseCommit: reviewBase,
          commitSha: reviewCommit,
          model: "producer/model-review#low",
        },
        null,
        2,
      ) + "\n";
    const contract = createCodeDeliveryContract({
      runId: created.id,
      task: "implement",
      baseSha: reviewBase,
      commitSha: reviewCommit,
      diff: reviewDiff,
      checks: [
        {
          name: "implemented-file",
          command: "test -f implemented.txt",
          source: "runner",
          status: "passed",
          exitCode: 0,
          timedOut: false,
          outputChecksum: sha256("ok\n"),
          durationMs: 1,
        },
      ],
      evidence: [
        {
          kind: "diff",
          checksum: sha256(reviewDiff),
          bytes: Buffer.byteLength(reviewDiff),
        },
        {
          kind: "report",
          checksum: sha256(reportContent),
          bytes: Buffer.byteLength(reportContent),
        },
        {
          kind: "run-summary",
          checksum: sha256(summaryContent),
          bytes: Buffer.byteLength(summaryContent),
        },
      ],
    });
    const contractContent = `${JSON.stringify(contract, null, 2)}\n`;
    await uploadArtifact(
      created.id,
      writerId,
      1,
      "report",
      reportContent,
      "deliverable.md",
    );
    await uploadArtifact(
      created.id,
      writerId,
      1,
      "run-summary",
      summaryContent,
      "run-summary.json",
    );
    await uploadArtifact(
      created.id,
      writerId,
      1,
      "code-delivery",
      contractContent,
      "code-delivery.json",
    );
    const succeeded = await postStatus(`/api/runs/${created.id}/status`, {
      runnerId: writerId,
      fencingToken: 1,
      status: "succeeded",
      result: {
        baseCommit: reviewBase,
        baseRef: "refs/remotes/origin/dev",
        commitSha: reviewCommit,
        model: "producer/model-review#low",
        codeDelivery: summarizeCodeDelivery(contract),
        ...(options.restoration !== undefined
          ? { restoration: options.restoration }
          : {}),
      },
    });
    assert.equal(
      succeeded.status,
      200,
      `source success failed: ${JSON.stringify(succeeded.body)}`,
    );
    assert.equal(succeeded.body.status, "succeeded");
    return { sourceRunId: created.id, evidence: scenarioEvidence };
  };

  // Approval path: independent read-only automated-review Run compares the
  // persisted originals against approved reference v1 for each scenario/device.
  const approved = await createInterfaceRun("VISUAL-REVIEW-APPROVE");
  let approvedVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${approved.sourceRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    approvedVisual = (await response.json()) as Record<string, any>;
    return approvedVisual.status === "approved" || approvedVisual.status === "invalid" || approvedVisual.status === "failed";
  }, "visual review approval");
  assert.equal(
    approvedVisual!.status,
    "approved",
    JSON.stringify(approvedVisual),
  );
  assert.equal(approvedVisual!.verdict, "approved");
  assert.equal(approvedVisual!.findings.length, 0);
  assert.equal(approvedVisual!.references.length, 2);
  assert.deepEqual(
    approvedVisual!.references.map((ref: Record<string, any>) => [
      ref.referenceVersion,
      ref.scenario,
      ref.device.name,
    ]),
    [
      [1, scenarioDesktop, "desktop-chrome"],
      [1, scenarioMobile, "mobile-safari"],
    ],
  );
  assert.equal(approvedVisual!.captures.length, 2);
  assert.equal(approvedVisual!.checks.length, 8);
  assert(
    approvedVisual!.checks.every(
      (check: Record<string, any>) => check.status === "passed",
    ),
  );
  for (const evidence of approved.evidence) {
    const capture = approvedVisual!.captures.find(
      (entry: Record<string, any>) =>
        entry.scenario === evidence.scenario,
    ) as Record<string, any> | undefined;
    assert(capture, `missing capture ${evidence.scenario}`);
    assert.equal(capture.width, evidence.metadata.width);
    assert.equal(capture.height, evidence.metadata.height);
    assert.equal(capture.format, evidence.metadata.format);
    assert.equal(capture.checksum, evidence.checksum);
    assert.equal(capture.device.name, (evidence.device as any).name);
    assert.equal(capture.baseRef, "refs/remotes/origin/dev");
    assert.equal(capture.baseCommit, reviewBase);
    assert.equal(capture.evaluatedCommit, reviewCommit);
    assert.equal(capture.referenceVersion, 1);
    assert.equal(
      capture.referenceChecksum,
      evidence.scenario === scenarioDesktop
        ? referenceDesktop.checksum
        : referenceMobile.checksum,
    );
  }
  const approvedReview = await client.get<Record<string, any>>(
    `/api/runs/${approved.sourceRunId}/review`,
  );
  const reviewRunId = approvedReview.reviewRunId as string;
  assert.notEqual(reviewRunId, approved.sourceRunId);
  assert.equal(approvedReview.status, "approved");
  assert.equal(approvedReview.visualReview.status, "approved");
  assert.equal(
    approvedReview.visualReviewContext.references.length,
    2,
  );
  const reviewDetail = await detail(reviewRunId);
  assert.equal(reviewDetail.run.task, "automated-review");
  assert.equal(reviewDetail.run.assignedRunner, "visual-review-runner");
  assert.equal(reviewDetail.run.status, "succeeded");
  assert(
    reviewDetail.artifacts.some(
      (artifact: Record<string, unknown>) => artifact.kind === "visual-review",
    ),
  );
  const visualArtifact = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${reviewRunId}/artifacts/visual-review`,
  );
  assert.equal(sha256(visualArtifact.content), visualArtifact.checksum);
  const reviewEvents = reviewDetail.events.map(
    (event: Record<string, any>) => event.type,
  );
  for (const type of [
    "visual-review.scheduled",
    "visual-review.recorded",
    "visual-review.approved",
  ]) {
    assert(reviewEvents.includes(type), `missing visual event ${type}`);
  }
  assert(
    !JSON.stringify(reviewDetail.events).includes("pilot-github-token"),
  );

  const approvedCli = cli("run", "visual-review", approved.sourceRunId);
  for (const token of [
    "Revisão visual: approved",
    "referência v1",
    scenarioDesktop,
    scenarioMobile,
    "desktop-chrome 1440×900 @1x",
    "mobile-safari 390×844 @2x",
    "640×480",
    "390×844",
    referenceDesktop.checksum,
    referenceMobile.checksum,
    reviewBase,
    reviewCommit,
  ]) {
    assert(
      approvedCli.includes(token),
      `visual review CLI missing ${token}: ${approvedCli}`,
    );
  }
  const approvedCliJson = JSON.parse(
    cli("run", "visual-review", approved.sourceRunId, "--json"),
  ) as Record<string, any>;
  assert.equal(approvedCliJson.verdict, "approved");
  assert.equal(approvedCliJson.captures.length, 2);
  const approvedShowCli = cli("run", "show", reviewRunId);
  assert(approvedShowCli.includes("Revisão visual:"));
  assert(approvedShowCli.includes("referência v1"));

  const reviewRuns = await client.get<Array<Record<string, any>>>("/api/runs");
  const listedApproved = reviewRuns.find(
    (entry) => entry.id === approved.sourceRunId,
  );
  assert(listedApproved?.visualReview);
  assert.equal(listedApproved.visualReview.verdict, "approved");
  const reviewStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusApproved = reviewStatus.recentRuns.find(
    (entry) => entry.id === approved.sourceRunId,
  );
  assert(statusApproved?.visualReview);
  assert.equal(statusApproved.visualReview.verdict, "approved");

  // Ticket #92: acceptance of an interface delivery requires the current
  // approved visual review with covered scenarios and valid original captures.
  const approvedProofs = await client.get<Record<string, any>>(
    `/api/runs/${approved.sourceRunId}/proofs`,
  );
  assert.equal(
    approvedProofs.acceptance.allowed,
    true,
    JSON.stringify(approvedProofs.acceptance),
  );
  assert.equal(approvedProofs.acceptance.state, "delivery-accepted");
  assert.equal(approvedProofs.acceptance.visualReview.allowed, true);
  assert.equal(approvedProofs.acceptance.visualReview.validity, "current");
  assert.equal(
    approvedProofs.acceptance.visualReview.reviewRunId,
    reviewRunId,
  );
  const acceptedVisual = await client.post<Record<string, any>>(
    `/api/runs/${approved.sourceRunId}/acceptance`,
    {},
  );
  assert.equal(acceptedVisual.accepted, true, JSON.stringify(acceptedVisual));
  assert.equal(acceptedVisual.state, "delivery-accepted");
  assert.equal(acceptedVisual.visualReview.allowed, true);
  assert.equal(acceptedVisual.visualReview.validity, "current");
  const acceptedVisualShow = cli("run", "show", approved.sourceRunId);
  assert(
    acceptedVisualShow.includes("Estado de aceite: Entrega aceita"),
    acceptedVisualShow,
  );
  assert(
    acceptedVisualShow.includes("revisão visual current"),
    acceptedVisualShow,
  );
  const acceptedVisualReviewCli = cli(
    "run",
    "visual-review",
    approved.sourceRunId,
  );
  assert(
    acceptedVisualReviewCli.includes("validade current"),
    acceptedVisualReviewCli,
  );
  const acceptedVisualAcceptCli = cli([
    "run",
    "accept",
    approved.sourceRunId,
  ]);
  assert.equal(acceptedVisualAcceptCli.status, 0);
  assert(
    acceptedVisualAcceptCli.stdout.includes("Aceite concedido"),
    acceptedVisualAcceptCli.stdout,
  );

  // Ticket #92: a new version of the approved reference marks the prior visual
  // review stale with reason and audit event, blocking acceptance of the old
  // delivery and requiring Rework or a new execution.
  const referenceDesktopV2 = await registerReference(
    scenarioDesktop,
    deviceDesktop,
    makeVisualReviewPng(640, 480, 31),
    "https://design.exemplo.fixture/checkout-v2",
  );
  assert.equal(referenceDesktopV2.referenceVersion, 2);
  assert.notEqual(referenceDesktopV2.id, referenceDesktop.id);
  const staleReferenceReview = await client.get<Record<string, any>>(
    `/api/runs/${approved.sourceRunId}/visual-review`,
  );
  assert.equal(staleReferenceReview.status, "approved");
  assert.equal(staleReferenceReview.validity, "stale");
  assert.equal(staleReferenceReview.staleReason, "reference-version-changed");
  assert.equal(staleReferenceReview.staleDetails?.previousReferenceVersion, 1);
  assert.equal(staleReferenceReview.staleDetails?.currentReferenceVersion, 2);
  assert.equal(staleReferenceReview.staleDetails?.currentReferenceId, referenceDesktopV2.id);
  const staleReferenceDetail = await detail(approved.sourceRunId);
  assert(
    staleReferenceDetail.events.some(
      (event: Record<string, any>) =>
        event.type === "visual-review.invalidated" &&
        event.data.reason === "reference-version-changed" &&
        event.data.visualReviewId === staleReferenceReview.id &&
        event.data.previousReferenceVersion === 1 &&
        event.data.currentReferenceVersion === 2 &&
        event.data.currentReferenceId === referenceDesktopV2.id &&
        event.data.currentReferenceChecksum === referenceDesktopV2.checksum,
    ),
    JSON.stringify(staleReferenceDetail.events),
  );
  assert(
    !JSON.stringify(staleReferenceDetail.events).includes("pilot-github-token"),
  );
  const staleReferenceRefusal = await postStatus(
    `/api/runs/${approved.sourceRunId}/acceptance`,
    {},
  );
  assert.equal(staleReferenceRefusal.status, 409);
  assert.equal(staleReferenceRefusal.body.accepted, false);
  assert.equal(staleReferenceRefusal.body.state, "delivery-persisted");
  assert(
    staleReferenceRefusal.body.reasons.includes("visual-review-stale"),
    JSON.stringify(staleReferenceRefusal.body),
  );
  assert.equal(staleReferenceRefusal.body.requiredAction, "rework");
  assert.equal(staleReferenceRefusal.body.visualReview.validity, "stale");
  assert.equal(
    staleReferenceRefusal.body.visualReview.staleReason,
    "reference-version-changed",
  );
  assert.equal(
    staleReferenceRefusal.body.visualReview.reviewRunId,
    reviewRunId,
  );
  const staleReferenceShow = cli("run", "show", approved.sourceRunId);
  assert(
    staleReferenceShow.includes("Estado de aceite: Entrega persistida"),
    staleReferenceShow,
  );
  assert(staleReferenceShow.includes("visual-review-stale"), staleReferenceShow);
  assert(
    staleReferenceShow.includes(
      "revisão visual stale (reference-version-changed)",
    ),
    staleReferenceShow,
  );
  const staleReferenceVisualCli = cli(
    "run",
    "visual-review",
    approved.sourceRunId,
  );
  assert(
    staleReferenceVisualCli.includes("validade stale"),
    staleReferenceVisualCli,
  );
  assert(
    staleReferenceVisualCli.includes("motivo reference-version-changed"),
    staleReferenceVisualCli,
  );
  const staleReferenceAcceptCli = cli([
    "run",
    "accept",
    approved.sourceRunId,
  ]);
  assert.notEqual(staleReferenceAcceptCli.status, 0);
  assert(
    staleReferenceAcceptCli.stderr.includes("visual-review-stale") &&
      staleReferenceAcceptCli.stderr.includes("rework"),
    staleReferenceAcceptCli.stderr,
  );
  const staleReferenceStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusStaleReference = staleReferenceStatus.recentRuns.find(
    (entry) => entry.id === approved.sourceRunId,
  );
  assert(statusStaleReference?.visualReview);
  assert.equal(statusStaleReference.visualReview.validity, "stale");
  assert.equal(
    statusStaleReference.visualReview.staleReason,
    "reference-version-changed",
  );
  assert.equal(statusStaleReference.acceptance.visualReview.validity, "stale");
  assert(
    (statusStaleReference.acceptanceEvents ?? []).some(
      (event: Record<string, any>) =>
        event.type === "acceptance.refused" &&
        event.data.visualReview?.staleReason === "reference-version-changed",
    ),
  );

  // Ticket #92: a second interface delivery approved with the latest reference
  // versions (desktop v2, mobile v1) is accepted before the base advances.
  const baseApproved = await createInterfaceRun("VISUAL-REVIEW-ACCEPTANCE-BASE");
  let baseApprovedVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${baseApproved.sourceRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    baseApprovedVisual = (await response.json()) as Record<string, any>;
    return (
      baseApprovedVisual.status === "approved" ||
      baseApprovedVisual.status === "invalid" ||
      baseApprovedVisual.status === "failed"
    );
  }, "visual review acceptance base approval");
  assert.equal(
    baseApprovedVisual!.status,
    "approved",
    JSON.stringify(baseApprovedVisual),
  );
  assert.deepEqual(
    baseApprovedVisual!.references
      .map((reference: Record<string, any>) => [
        reference.referenceVersion,
        reference.scenario,
        reference.device.name,
      ])
      .sort((left: unknown[], right: unknown[]) =>
        String(left[1]).localeCompare(String(right[1])),
      ),
    [
      [2, scenarioDesktop, "desktop-chrome"],
      [1, scenarioMobile, "mobile-safari"],
    ].sort((left, right) => String(left[1]).localeCompare(String(right[1]))),
  );
  const baseAccepted = await client.post<Record<string, any>>(
    `/api/runs/${baseApproved.sourceRunId}/acceptance`,
    {},
  );
  assert.equal(baseAccepted.accepted, true, JSON.stringify(baseAccepted));
  assert.equal(baseAccepted.visualReview.validity, "current");
  // Ticket #96: a visual deviation finding triggers a Rework Run that receives
  // the capture contract, produces new original captures bound to the new
  // commit, and triggers a new independent visual review with a new reviewer
  // identity and current reference. Prior captures and reviews remain
  // auditable and stale, never authorizing acceptance.
  const reworkProjectId = "fixture-visual-rework";
  const visualReworkRemote = join(rootDir, "remote-visual-rework.git");
  execFileSync("git", ["init", "--bare", "-q", visualReworkRemote]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "push",
    "-q",
    visualReworkRemote,
    `${reviewBase}:refs/heads/dev`,
  ]);
  await client.post("/api/projects", {
    id: reworkProjectId,
    name: reworkProjectId,
    repoPath: reviewRepo,
    gitRemote: visualReworkRemote,
    baseBranch: "dev",
    policy: {
      autonomy: 4,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["visual-review-profile", "visual-rework-profile", "validation-profile"],
      maxConcurrentRuns: 3,
      maxReworkAttempts: 2,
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
  const reworkReferenceDesktop = await registerReference(
    scenarioDesktop,
    deviceDesktop,
    makeVisualReviewPng(640, 480, 41),
    "https://design.exemplo.fixture/rework-checkout-v1",
    reworkProjectId,
  );
  const reworkReferenceMobile = await registerReference(
    scenarioMobile,
    deviceMobile,
    makeVisualReviewPng(640, 480, 42),
    "https://design.exemplo.fixture/rework-cart-empty-v1",
    reworkProjectId,
  );
  assert.equal(reworkReferenceDesktop.projectId, reworkProjectId);
  assert.equal(reworkReferenceMobile.projectId, reworkProjectId);

  const reworkRunner = startWith("runner", {
    FACTORY_RUNNER_ID: "visual-rework-runner",
    FACTORY_RUNNER_NAME: "Visual Rework Runner",
    FACTORY_RUNNER_PROFILE: "visual-rework-profile",
    FACTORY_RUNNER_HOST: "visual-rework-host",
    FACTORY_RUNNER_KIND: "dedicated",
    FACTORY_RUNNER_TASKS: "rework",
    FACTORY_WORKSPACE_ROOT: join(rootDir, "runtime-visual-rework"),
    FACTORY_LOCK_PORT: String(pilotLockPort + 37),
    FACTORY_OPENCODE_TIMEOUT_MS: "20000",
    FACTORY_GITHUB_API_URL: githubBaseUrl,
    FACTORY_GITHUB_TOKEN: "pilot-github-token",
  });
  extraRunners.push(reworkRunner);
  await wait(async () => {
    const entries = await client.get<
      Array<{
        id: string;
        health?: { status?: string };
        reconciliationRequired?: boolean;
      }>
    >("/api/runners");
    const entry = entries.find(
      (runner) => runner.id === "visual-rework-runner",
    );
    return (
      entry?.health?.status === "healthy" &&
      entry.reconciliationRequired === false
    );
  });

  const cycleSource = await createInterfaceRun(
    "VISUAL-REVIEW-REWORK-CYCLE",
    {
      projectId: reworkProjectId,
      restoration: fixtureRestorationProof(reviewBase),
      evidenceVariantBase: 51,
    },
  );
  let cycleInitialVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${cycleSource.sourceRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    cycleInitialVisual = (await response.json()) as Record<string, any>;
    return ["findings", "approved", "invalid", "failed"].includes(
      cycleInitialVisual.status,
    );
  }, "visual rework initial review", 90000);
  assert.equal(
    cycleInitialVisual!.status,
    "findings",
    JSON.stringify(cycleInitialVisual),
  );
  assert.equal(cycleInitialVisual!.verdict, "findings");
  assert.equal(cycleInitialVisual!.findings.length, 1);
  assert.equal(
    cycleInitialVisual!.findings[0].referenceId,
    reworkReferenceDesktop.id,
  );
  assert.equal(cycleInitialVisual!.findings[0].referenceVersion, 1);

  let cycleRework: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${cycleSource.sourceRunId}/rework`,
    );
    if (response.status !== 200) return false;
    cycleRework = (await response.json()) as Record<string, any>;
    return typeof cycleRework.reworkRunId === "string";
  }, "visual rework scheduled", 90000);
  const cycleReworkRunId = cycleRework!.reworkRunId as string;
  assert.equal(cycleRework!.attempt, 1);
  assert.equal(cycleRework!.maxAttempts, 2);
  assert(
    cycleRework!.findings.some(
      (finding: Record<string, any>) =>
        String(finding.file).startsWith("visual:") &&
        String(finding.description).includes(reworkReferenceDesktop.id),
    ),
    JSON.stringify(cycleRework!.findings),
  );

  let cycleReworkDetail: Record<string, any> | null = null;
  await waitUntil(async () => {
    cycleReworkDetail = await detail(cycleReworkRunId);
    return ["succeeded", "failed", "blocked", "cancelled", "expired"].includes(
      cycleReworkDetail.run.status,
    );
  }, "visual rework terminal", 90000);
  assert.equal(
    cycleReworkDetail!.run.status,
    "succeeded",
    JSON.stringify(cycleReworkDetail!.run),
  );
  assert.equal(cycleReworkDetail!.run.task, "rework");
  assert.equal(
    cycleReworkDetail!.run.assignedRunner,
    "visual-rework-runner",
  );
  assert.equal(
    cycleReworkDetail!.run.visualCaptureContract?.scenarios?.length,
    2,
  );

  const reworkDelivery = await client.get<{ content: string; checksum: string }>(
    `/api/runs/${cycleReworkRunId}/artifacts/code-delivery`,
  );
  assert.equal(sha256(reworkDelivery.content), reworkDelivery.checksum);
  const parsedReworkDelivery = parseCodeDeliveryArtifact(
    reworkDelivery.content,
  );
  assert(parsedReworkDelivery.ok);
  const reworkContract = parsedReworkDelivery.contract;
  const reworkCommit = reworkContract.commitSha;
  assert.equal(reworkContract.task, "rework");
  assert.equal(reworkContract.baseSha, reviewBase);
  assert.notEqual(reworkCommit, reviewCommit);

  const newEvidence = await client.get<Array<Record<string, any>>>(
    `/api/runs/${cycleReworkRunId}/visual-evidence`,
  );
  assert.equal(newEvidence.length, 2);
  const oldChecksums = new Set(
    cycleSource.evidence.map((entry) => entry.checksum as string),
  );
  const newChecksums = new Set(
    newEvidence.map((entry) => entry.checksum as string),
  );
  assert.equal(newChecksums.size, 2);
  for (const entry of newEvidence) {
    assert.equal(entry.baseRef, "refs/remotes/origin/dev");
    assert.equal(entry.baseCommit, reviewBase);
    assert.equal(entry.evaluatedCommit, reworkCommit);
    assert.equal(entry.role, "original");
    assert.equal(entry.format, "image/png");
    assert(!oldChecksums.has(entry.checksum));
    assert(entry.width >= 640);
    assert(entry.height >= 480);
    const originalResponse = await fetch(
      `${url}/api/runs/${cycleReworkRunId}/visual-evidence/${entry.id}/original`,
    );
    assert.equal(originalResponse.status, 200);
    const recovered = Buffer.from(await originalResponse.arrayBuffer());
    assert.equal(sha256(recovered), entry.checksum);
  }
  const newEvidenceByScenario = new Map(
    newEvidence.map((entry) => [entry.scenario, entry]),
  );
  assert.equal(
    newEvidenceByScenario.get(scenarioDesktop)?.device?.name,
    "desktop-chrome",
  );
  assert.equal(
    newEvidenceByScenario.get(scenarioMobile)?.device?.name,
    "mobile-safari",
  );

  const oldEvidenceList = await client.get<Array<Record<string, any>>>(
    `/api/runs/${cycleSource.sourceRunId}/visual-evidence`,
  );
  assert.equal(oldEvidenceList.length, 2);
  for (const entry of oldEvidenceList) {
    assert.equal(entry.evaluatedCommit, reviewCommit);
    assert(oldChecksums.has(entry.checksum));
    const originalResponse = await fetch(
      `${url}/api/runs/${cycleSource.sourceRunId}/visual-evidence/${entry.id}/original`,
    );
    assert.equal(originalResponse.status, 200);
    const recovered = Buffer.from(await originalResponse.arrayBuffer());
    assert.equal(sha256(recovered), entry.checksum);
  }

  let oldCycleVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${cycleSource.sourceRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    oldCycleVisual = (await response.json()) as Record<string, any>;
    return oldCycleVisual.validity === "stale";
  }, "visual rework old review stale", 90000);
  assert.equal(oldCycleVisual!.status, "findings");
  assert.equal(oldCycleVisual!.verdict, "findings");
  assert.equal(oldCycleVisual!.validity, "stale");
  assert.equal(oldCycleVisual!.staleReason, "evaluated-commit-mismatch");
  assert.equal(oldCycleVisual!.invalidatedByCommit, reworkCommit);
  assert.equal(
    oldCycleVisual!.staleDetails?.previousEvaluatedCommit,
    reviewCommit,
  );
  assert.equal(
    oldCycleVisual!.staleDetails?.currentEvaluatedCommit,
    reworkCommit,
  );
  assert.equal(oldCycleVisual!.staleDetails?.reworkRunId, cycleReworkRunId);
  assert.equal(oldCycleVisual!.findings.length, 1);
  assert.equal(oldCycleVisual!.captures.length, 2);
  assert(
    oldCycleVisual!.captures.every((capture: Record<string, any>) =>
      oldChecksums.has(capture.checksum),
    ),
  );
  const oldCycleDetail = await detail(cycleSource.sourceRunId);
  assert(
    oldCycleDetail.events.some(
      (event: Record<string, any>) =>
        event.type === "visual-review.invalidated" &&
        event.data.reason === "evaluated-commit-mismatch" &&
        event.data.previousEvaluatedCommit === reviewCommit &&
        event.data.currentEvaluatedCommit === reworkCommit &&
        event.data.reworkRunId === cycleReworkRunId &&
        event.data.invalidatedByCommit === reworkCommit,
    ),
    JSON.stringify(oldCycleDetail.events),
  );
  assert(
    !JSON.stringify(oldCycleDetail.events).includes("pilot-github-token"),
  );
  const oldCycleAcceptance = await postStatus(
    `/api/runs/${cycleSource.sourceRunId}/acceptance`,
    {},
  );
  assert.equal(oldCycleAcceptance.status, 409);
  assert.equal(oldCycleAcceptance.body.accepted, false);
  assert.notEqual(oldCycleAcceptance.body.state, "delivery-accepted");
  assert(
    oldCycleAcceptance.body.reasons.includes("visual-review-stale") ||
      oldCycleAcceptance.body.reasons.includes("visual-review-not-approved"),
    JSON.stringify(oldCycleAcceptance.body),
  );
  assert.equal(oldCycleAcceptance.body.visualReview.validity, "stale");

  let cycleNextVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${cycleReworkRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    cycleNextVisual = (await response.json()) as Record<string, any>;
    return ["approved", "findings", "invalid", "failed", "environment-failure"].includes(
      cycleNextVisual.status,
    );
  }, "visual rework new review", 90000);
  assert.equal(
    cycleNextVisual!.status,
    "approved",
    JSON.stringify(cycleNextVisual),
  );
  const newReviewRunId = cycleNextVisual!.reviewRunId as string;
  assert.equal(cycleNextVisual!.verdict, "approved");
  assert.equal(cycleNextVisual!.sourceRunId, cycleReworkRunId);
  assert.notEqual(newReviewRunId, oldCycleVisual!.reviewRunId);
  assert.notEqual(newReviewRunId, cycleReworkRunId);
  assert.equal(cycleNextVisual!.validity, "current");
  assert.equal(cycleNextVisual!.findings.length, 0);
  assert.equal(cycleNextVisual!.reviewer.runId, newReviewRunId);
  assert.equal(cycleNextVisual!.reviewer.runnerId, "visual-review-runner");
  assert.equal(cycleNextVisual!.reviewer.role, "reviewer");
  assert.equal(cycleNextVisual!.references.length, 2);
  for (const reference of cycleNextVisual!.references) {
    assert.equal(reference.referenceVersion, 1);
    assert.equal(reference.projectId, reworkProjectId);
    assert.equal(
      reference.referenceId,
      reference.scenario === scenarioDesktop
        ? reworkReferenceDesktop.id
        : reworkReferenceMobile.id,
    );
  }
  assert.equal(cycleNextVisual!.captures.length, 2);
  for (const capture of cycleNextVisual!.captures) {
    assert.equal(capture.runId, cycleReworkRunId);
    assert.equal(capture.baseRef, "refs/remotes/origin/dev");
    assert.equal(capture.baseCommit, reviewBase);
    assert.equal(capture.evaluatedCommit, reworkCommit);
    assert(newChecksums.has(capture.checksum));
  }
  assert.equal(cycleNextVisual!.checks.length, 8);
  assert(
    cycleNextVisual!.checks.every(
      (check: Record<string, any>) => check.status === "passed",
    ),
  );
  const newReviewDetail = await detail(newReviewRunId);
  assert.equal(newReviewDetail.run.task, "automated-review");
  assert.equal(newReviewDetail.run.status, "succeeded");
  assert.equal(newReviewDetail.run.assignedRunner, "visual-review-runner");
  assert.notEqual(newReviewDetail.run.id, cycleSource.sourceRunId);
  assert.notEqual(newReviewDetail.run.id, cycleReworkRunId);
  assert(
    newReviewDetail.artifacts.some(
      (artifact: Record<string, any>) => artifact.kind === "visual-review",
    ),
  );
  const newReviewArtifact = await client.get<{
    content: string;
    checksum: string;
  }>(`/api/runs/${newReviewRunId}/artifacts/visual-review`);
  assert.equal(sha256(newReviewArtifact.content), newReviewArtifact.checksum);
  const newReviewRecorded = newReviewDetail.events.find(
    (event: Record<string, any>) => event.type === "review.recorded",
  );
  assert(newReviewRecorded);
  assert.equal(newReviewRecorded.data.producer?.runId, cycleSource.sourceRunId);
  assert.equal(newReviewRecorded.data.reworkAuthor?.runId, cycleReworkRunId);
  assert.equal(newReviewRecorded.data.reviewer?.runId, newReviewRunId);
  assert(
    !JSON.stringify(newReviewDetail.events).includes("pilot-github-token"),
  );

  const cycleReworkAfter = await client.get<Record<string, any>>(
    `/api/runs/${cycleSource.sourceRunId}/rework`,
  );
  assert.equal(cycleReworkAfter.status, "completed");
  assert.equal(cycleReworkAfter.attempt, 1);
  assert.equal(cycleReworkAfter.maxAttempts, 2);
  assert.equal(cycleReworkAfter.commitSha, reworkCommit);
  assert.equal(cycleReworkAfter.captures?.length, 2);
  assert.equal(cycleReworkAfter.visualCaptureContract?.scenarios?.length, 2);
  assert.equal(cycleReworkAfter.publication?.status, "published");
  assert.equal(
    cycleReworkAfter.publication?.branch,
    `factory/run/${cycleSource.sourceRunId}`,
  );
  assert.equal(cycleReworkAfter.publication?.commitSha, reworkCommit);

  const cycleLineage = await client.get<Record<string, any>>(
    `/api/runs/${cycleSource.sourceRunId}/lineage`,
  );
  assert.deepEqual(
    cycleLineage.steps.map((step: Record<string, any>) => step.kind),
    ["review", "rework", "capture", "capture", "review"],
  );
  assert.equal(cycleLineage.rootRunId, cycleSource.sourceRunId);
  assert.equal(cycleLineage.attempts.used, 1);
  assert.equal(cycleLineage.attempts.max, 2);
  assert.equal(cycleLineage.attempts.exhausted, false);
  assert.equal(cycleLineage.steps[0].runId, oldCycleVisual!.reviewRunId);
  assert.equal(
    cycleLineage.steps[0].visualReview?.staleReason,
    "evaluated-commit-mismatch",
  );
  assert.equal(cycleLineage.steps[0].visualReview?.findings?.length, 1);
  assert.equal(cycleLineage.steps[1].runId, cycleReworkRunId);
  assert.equal(cycleLineage.steps[1].commitSha, reworkCommit);
  assert.equal(cycleLineage.steps[1].captures?.length, 2);
  assert.equal(
    cycleLineage.steps[1].visualCaptureContract?.scenarios?.length,
    2,
  );
  const captureSteps = cycleLineage.steps.filter(
    (step: Record<string, any>) => step.kind === "capture",
  );
  assert.equal(captureSteps.length, 2);
  for (const capture of captureSteps) {
    assert.equal(capture.runId, cycleReworkRunId);
    assert.equal(capture.baseRef, "refs/remotes/origin/dev");
    assert.equal(capture.baseCommit, reviewBase);
    assert.equal(capture.evaluatedCommit, reworkCommit);
    assert(newChecksums.has(capture.checksum));
    assert.equal(capture.role, "original");
    assert.equal(capture.width, 640);
    assert.equal(capture.height, 480);
  }
  assert.equal(cycleLineage.steps[4].runId, newReviewRunId);
  assert.equal(cycleLineage.steps[4].verdict, "approved");
  assert.equal(cycleLineage.steps[4].visualReview?.status, "approved");
  assert.equal(cycleLineage.steps[4].visualReview?.validity, "current");
  assert.equal(
    cycleLineage.steps[4].visualReview?.references?.[0]?.projectId,
    reworkProjectId,
  );
  assert.equal(cycleLineage.steps[4].visualReview?.captures?.length, 2);
  const reworkLineage = await client.get<Record<string, any>>(
    `/api/runs/${cycleReworkRunId}/lineage`,
  );
  assert.equal(reworkLineage.steps.length, 5);
  const newReviewLineage = await client.get<Record<string, any>>(
    `/api/runs/${newReviewRunId}/lineage`,
  );
  assert.equal(newReviewLineage.steps.length, 5);

  const cycleLineageCli = cli(
    "run",
    "lineage",
    cycleSource.sourceRunId,
  );
  for (const token of [
    "captura",
    scenarioDesktop,
    "desktop-chrome 1440×900 @1x",
    "visual findings",
    "validade stale",
    "motivo evaluated-commit-mismatch",
    "visual approved",
    "validade current",
    "referência v1",
    newEvidenceByScenario.get(scenarioDesktop)!.checksum,
    reworkCommit.slice(0, 12),
  ]) {
    assert(
      cycleLineageCli.includes(token),
      `visual rework lineage CLI missing ${token}: ${cycleLineageCli}`,
    );
  }
  const cycleReworkShowCli = cli("run", "show", cycleReworkRunId);
  for (const token of [
    "Rework:",
    "Linhagem:",
    "captura",
    "Contrato de captura visual",
    "Revisão visual: approved",
    newEvidenceByScenario.get(scenarioDesktop)!.checksum,
    reworkCommit.slice(0, 12),
  ]) {
    assert(
      cycleReworkShowCli.includes(token),
      `visual rework show CLI missing ${token}: ${cycleReworkShowCli}`,
    );
  }

  const cycleStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusCycleSource = cycleStatus.recentRuns.find(
    (entry) => entry.id === cycleSource.sourceRunId,
  );
  assert(statusCycleSource?.lineage?.steps?.length === 5);

  const cycleProofs = await client.get<Record<string, any>>(
    `/api/runs/${cycleReworkRunId}/proofs`,
  );
  assert.equal(
    cycleProofs.acceptance.allowed,
    true,
    JSON.stringify(cycleProofs.acceptance),
  );
  assert.equal(cycleProofs.acceptance.state, "delivery-accepted");
  assert.equal(cycleProofs.acceptance.visualReview.allowed, true);
  assert.equal(cycleProofs.acceptance.visualReview.validity, "current");
  assert.equal(
    cycleProofs.acceptance.visualReview.reviewRunId,
    newReviewRunId,
  );
  const cycleAccepted = await client.post<Record<string, any>>(
    `/api/runs/${cycleReworkRunId}/acceptance`,
    {},
  );
  assert.equal(
    cycleAccepted.accepted,
    true,
    JSON.stringify(cycleAccepted),
  );
  assert.equal(cycleAccepted.state, "delivery-accepted");
  assert.equal(cycleAccepted.visualReview.allowed, true);
  assert.equal(cycleAccepted.visualReview.validity, "current");
  assert.equal(cycleAccepted.audit.commit, reworkCommit);
  assert.equal(cycleAccepted.audit.producer.runId, cycleSource.sourceRunId);
  assert.equal(cycleAccepted.audit.reworkAuthor.runId, cycleReworkRunId);
  assert.equal(cycleAccepted.audit.reviewer.runId, newReviewRunId);
  const cycleAcceptedCli = cli("run", "show", cycleReworkRunId);
  assert(
    cycleAcceptedCli.includes("Estado de aceite: Entrega aceita"),
    cycleAcceptedCli,
  );
  assert(
    cycleAcceptedCli.includes("revisão visual current"),
    cycleAcceptedCli,
  );

  // Deviation path: structured finding points to reference/version, device,
  // scenario, deviation, severity and evidence, blocking approval.
  const deviation = await createInterfaceRun("VISUAL-REVIEW-DEVIATION");
  let deviationVisual: Record<string, any> | null = null;
  await waitUntil(async () => {
    const response = await fetch(
      `${url}/api/runs/${deviation.sourceRunId}/visual-review`,
    );
    if (response.status !== 200) return false;
    deviationVisual = (await response.json()) as Record<string, any>;
    return deviationVisual.status === "findings" || deviationVisual.status === "invalid" || deviationVisual.status === "failed";
  }, "visual review deviation");
  assert.equal(
    deviationVisual!.status,
    "findings",
    JSON.stringify(deviationVisual),
  );
  assert.equal(deviationVisual!.verdict, "findings");
  assert.equal(deviationVisual!.findings.length, 1);
  const deviationFinding = deviationVisual!.findings[0]!;
  assert.equal(deviationFinding.severity, "high");
  assert.equal(deviationFinding.referenceId, referenceDesktopV2.id);
  assert.equal(deviationFinding.referenceVersion, 2);
  assert.equal(deviationFinding.referenceChecksum, referenceDesktopV2.checksum);
  assert.equal(deviationFinding.scenario, scenarioDesktop);
  assert.equal(deviationFinding.device.name, "desktop-chrome");
  assert.equal(deviationFinding.device.viewportWidth, 1440);
  assert.equal(deviationFinding.device.viewportHeight, 900);
  assert.equal(
    deviationFinding.deviation,
    "botão de pagamento ausente na captura",
  );
  assert(
    String(deviationFinding.evidence).includes(deviation.evidence[0]!.checksum),
  );
  const deviationReview = await client.get<Record<string, any>>(
    `/api/runs/${deviation.sourceRunId}/review`,
  );
  assert.equal(deviationReview.status, "findings");
  assert.equal(deviationReview.visualReview.status, "findings");
  const mappedFinding = deviationReview.findings.find(
    (finding: Record<string, any>) =>
      finding.file === `visual:${scenarioDesktop}`,
  );
  assert(mappedFinding, JSON.stringify(deviationReview.findings));
  assert.equal(mappedFinding.severity, "high");
  assert(
    mappedFinding.description.includes("referência") &&
      mappedFinding.description.includes("desktop-chrome") &&
      mappedFinding.description.includes(scenarioDesktop),
  );
  const deviationDetail = await detail(deviationReview.reviewRunId);
  assert(
    deviationDetail.events.some(
      (event: Record<string, any>) => event.type === "visual-review.findings",
    ),
  );
  assert(
    !JSON.stringify(deviationDetail.events).includes("pilot-github-token"),
  );
  const deviationCli = cli("run", "visual-review", deviation.sourceRunId);
  for (const token of [
    "Revisão visual: findings",
    "achado high",
    `referência v2 ${referenceDesktopV2.id}`,
    "desktop-chrome 1440×900",
    scenarioDesktop,
    "botão de pagamento ausente na captura",
  ]) {
    assert(
      deviationCli.includes(token),
      `deviation CLI missing ${token}: ${deviationCli}`,
    );
  }
  const deviationStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusDeviation = deviationStatus.recentRuns.find(
    (entry) => entry.id === deviation.sourceRunId,
  );
  assert(statusDeviation?.visualReview);

  const deviationProofs = await client.get<Record<string, any>>(
    `/api/runs/${deviation.sourceRunId}/proofs`,
  );
  assert.equal(deviationProofs.acceptance.allowed, false);
  assert(
    deviationProofs.acceptance.reasons.includes("visual-review-not-approved"),
    JSON.stringify(deviationProofs.acceptance),
  );

  // Ticket #92: advancing the project base marks the current visual review
  // stale with reason base-advanced and audit event, refusing acceptance of the
  // old composition and requiring a new execution or Rework.
  const visualBaseWorktree = join(
    rootDir,
    "visual-review-base-advance-worktree",
  );
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "add",
    "--detach",
    visualBaseWorktree,
    reviewBase,
  ]);
  writeFileSync(
    join(visualBaseWorktree, "VISUAL-BASE-ADVANCE.txt"),
    "base advanced after visual acceptance\n",
  );
  execFileSync("git", ["-C", visualBaseWorktree, "add", "-A"]);
  execFileSync("git", [
    "-C",
    visualBaseWorktree,
    "-c",
    "user.name=IntraCode",
    "-c",
    "user.email=factory@software-factory.invalid",
    "commit",
    "-qm",
    "fixture: advance visual base",
  ]);
  const advancedVisualBase = execFileSync(
    "git",
    ["-C", visualBaseWorktree, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  assert.notEqual(advancedVisualBase, reviewBase);
  execFileSync("git", [
    "-C",
    visualBaseWorktree,
    "push",
    "-q",
    visualReviewRemote,
    "HEAD:refs/heads/dev",
  ]);
  execFileSync("git", [
    "-C",
    reviewRepo,
    "worktree",
    "remove",
    "--force",
    visualBaseWorktree,
  ]);
  const staleBaseRefusal = await postStatus(
    `/api/runs/${baseApproved.sourceRunId}/acceptance`,
    {},
  );
  assert.equal(staleBaseRefusal.status, 409);
  assert.equal(staleBaseRefusal.body.accepted, false);
  assert.equal(staleBaseRefusal.body.state, "delivery-persisted");
  assert(staleBaseRefusal.body.reasons.includes("visual-review-stale"));
  assert(staleBaseRefusal.body.reasons.includes("stale-proof"));
  assert.equal(staleBaseRefusal.body.requiredAction, "rework");
  assert.equal(staleBaseRefusal.body.visualReview.validity, "stale");
  assert.equal(
    staleBaseRefusal.body.visualReview.staleReason,
    "base-advanced",
  );
  const staleBaseDetail = await detail(baseApproved.sourceRunId);
  assert(
    staleBaseDetail.events.some(
      (event: Record<string, any>) =>
        event.type === "visual-review.invalidated" &&
        event.data.reason === "base-advanced" &&
        event.data.previousBaseCommit === reviewBase &&
        event.data.currentBaseCommit === advancedVisualBase &&
        event.data.invalidatedByCommit === advancedVisualBase,
    ),
    JSON.stringify(staleBaseDetail.events),
  );
  assert(
    staleBaseDetail.events.some(
      (event: Record<string, any>) =>
        event.type === "proof.invalidated" &&
        event.data.reason === "base-advanced",
    ),
  );
  const staleBaseVisual = await client.get<Record<string, any>>(
    `/api/runs/${baseApproved.sourceRunId}/visual-review`,
  );
  assert.equal(staleBaseVisual.status, "approved");
  assert.equal(staleBaseVisual.validity, "stale");
  assert.equal(staleBaseVisual.staleReason, "base-advanced");
  assert.equal(staleBaseVisual.staleDetails?.currentBaseCommit, advancedVisualBase);
  assert.equal(staleBaseVisual.invalidatedByCommit, advancedVisualBase);
  const staleBaseShow = cli("run", "show", baseApproved.sourceRunId);
  assert(staleBaseShow.includes("visual-review-stale"), staleBaseShow);
  assert(
    staleBaseShow.includes("revisão visual stale (base-advanced)"),
    staleBaseShow,
  );
  const staleBaseStatus = await client.get<{
    recentRuns: Array<Record<string, any>>;
  }>("/api/status");
  const statusStaleBase = staleBaseStatus.recentRuns.find(
    (entry) => entry.id === baseApproved.sourceRunId,
  );
  assert.equal(statusStaleBase?.visualReview?.validity, "stale");
  assert.equal(statusStaleBase?.visualReview?.staleReason, "base-advanced");
  const baseAdvancedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=project.base-advanced&limit=100");
  assert(
    baseAdvancedEvents.some(
      (event) =>
        event.data.projectId === projectId &&
        event.data.baseCommit === advancedVisualBase,
    ),
  );

  // The deviation scenario records a findings review that schedules a Rework
  // Run, but this project intentionally has no rework Runner. Cancel it so the
  // unclaimable queue head cannot block later validation pilots.
  psql(
    `UPDATE runs
       SET status = 'cancelled',
           error = 'fixture visual review cleanup: project has no rework runner',
           finished_at = COALESCE(finished_at, now())
     WHERE project_id = ${sqlLiteral(projectId)}
       AND task = 'rework'
       AND status IN ('queued', 'assigned', 'running');`,
  );
}
