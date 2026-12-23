import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";

const runId = "11111111-2222-4333-8444-555555555555";
const projectId = "exemplo";
const baseRef = "refs/remotes/origin/dev";
const baseCommit = "a".repeat(40);
const evaluatedCommit = "b".repeat(40);
const checksum = "c".repeat(64);
const referenceChecksum = "e".repeat(64);
const scenario = "checkout com carrinho válido";
const device = {
  name: "desktop-chrome",
  viewportWidth: 1440,
  viewportHeight: 900,
  pixelRatio: 1,
};
const visualReview = {
  id: "66666666-2222-4333-8444-555555555555",
  reviewRunId: runId,
  sourceRunId: "22222222-2222-4333-8444-555555555555",
  projectId,
  status: "findings",
  baseRef,
  baseCommit,
  evaluatedCommit,
  reviewer: {
    runId,
    runnerId: "review-runner",
    role: "reviewer",
    harness: "opencode",
    agent: "opencode-go/reviewer#low",
  },
  references: [
    {
      referenceId: "reference-2",
      referenceVersion: 2,
      projectId,
      scenario,
      device,
      source: "https://design.exemplo.fixture/v2",
      sourceKind: "prototype",
      format: "image/png",
      width: 640,
      height: 480,
      checksum: referenceChecksum,
    },
  ],
  captures: [
    {
      evidenceId: "55555555-2222-4333-8444-555555555555",
      runId: "22222222-2222-4333-8444-555555555555",
      scenario,
      device,
      steps: ["abrir catálogo"],
      expectedResult: "resumo visível",
      observedResult: "resumo visível",
      format: "image/png",
      width: 640,
      height: 480,
      bytes: 1234,
      checksum,
      role: "original",
      baseRef,
      baseCommit,
      evaluatedCommit,
      referenceId: "reference-2",
      referenceVersion: 2,
      referenceChecksum,
    },
  ],
  checks: [
    { kind: "format", scenario, device, checksum, status: "passed", detail: "ok" },
    { kind: "dimensions", scenario, device, checksum, status: "passed", detail: "ok" },
    { kind: "checksum", scenario, device, checksum, status: "passed", detail: "ok" },
    { kind: "binding", scenario, device, checksum, status: "passed", detail: "ok" },
  ],
  verdict: "findings",
  findings: [
    {
      severity: "high",
      referenceId: "reference-2",
      referenceVersion: 2,
      referenceChecksum,
      device,
      scenario,
      deviation: "botão de pagamento ausente",
      evidence: `captura 640×480 sha256 ${checksum}`,
    },
  ],
  bindingChecksum: "f".repeat(64),
  artifactChecksum: "9".repeat(64),
  rejectionReasons: [],
  failure: null,
  createdAt: "2026-12-18T12:00:00.000Z",
  updatedAt: "2026-12-18T12:00:02.000Z",
};

let server: ReturnType<typeof Bun.serve>;
let baseUrl = "";
const cliPath = path.join(import.meta.dir, "index.ts");

async function runCli(args: string[]) {
  const proc = Bun.spawn([process.execPath, cliPath, ...args], {
    env: { ...process.env, FACTORY_ORCHESTRATOR_URL: baseUrl },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [stdout, stderr, status] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  return { status, stdout, stderr };
}

beforeAll(() => {
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === `/api/runs/${runId}/visual-review`)
        return Response.json(visualReview);
      if (
        url.pathname === `/api/runs/${runId}/acceptance` &&
        request.method === "POST"
      ) {
        return Response.json({
          accepted: true,
          allowed: true,
          state: "delivery-accepted",
          stateLabel: "Entrega aceita",
          reasons: [],
          visualReview: {
            required: true,
            allowed: true,
            validity: "current",
            staleReason: null,
            reasons: [],
          },
          runId,
          projectId,
          base: null,
          proofs: [],
          integration: { allowed: false, reasons: [] },
        });
      }
      if (url.pathname === `/api/runs/${runId}`) {
        return Response.json({
          run: {
            id: runId,
            projectId,
            task: "automated-review",
            ticketRef: "VISUAL-88",
            prompt: "review",
            status: "succeeded",
            priority: 50,
            requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
            modelTier: "economy",
            assignedRunner: "review-runner",
            result: {},
            error: null,
            selection: null,
            triggerId: null,
            issueNumber: null,
            issueId: null,
            issueRepository: null,
            issueAuthor: null,
            sliceId: null,
            progressSeq: 0,
            fencingToken: 1,
            createdAt: "2026-12-18T12:00:00.000Z",
            startedAt: null,
            finishedAt: null,
            previousRunId: null,
            lineageKind: null,
          },
          artifacts: [],
          events: [],
          visualEvidence: visualReview.captures,
          visualReview,
        });
      }
      return Response.json({ error: "not found" }, { status: 404 });
    },
  });
  baseUrl = `http://127.0.0.1:${server.port}`;
});

afterAll(() => {
  server.stop(true);
});

const expectedTokens = [
  "Revisão visual: findings",
  "avaliado bbbbbbbbbbbb",
  "base refs/remotes/origin/dev@aaaaaaaaaaaa",
  "revisor review-runner",
  "referências 1",
  "capturas 1",
  "verificações 4/4",
  "achados 1",
  "referência v2 reference-2",
  "desktop-chrome 1440×900 @1x",
  scenario,
  "640×480",
  checksum,
  evaluatedCommit,
  "botão de pagamento ausente",
];

describe("visual review CLI", () => {
  test("run accept prints the acceptance state and visual gate summary on success", async () => {
    const result = await runCli(["run", "accept", runId]);
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain("Aceite concedido");
    expect(result.stdout).toContain("Estado de aceite: Entrega aceita");
    expect(result.stdout).toContain("revisão visual current");
  });

  test("run visual-review prints verdict, findings, references, device, scenario, checksum and binding", async () => {
    const result = await runCli(["run", "visual-review", runId]);
    expect(result.status).toBe(0);
    for (const token of expectedTokens) {
      expect(result.stdout, token).toContain(token);
    }
    const json = await runCli(["run", "visual-review", runId, "--json"]);
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout)).toMatchObject({
      verdict: "findings",
      findings: [{ referenceVersion: 2, scenario }],
    });
  });

  test("run show includes the visual review section", async () => {
    const result = await runCli(["run", "show", runId]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("Revisão visual:");
    expect(result.stdout).toContain("botão de pagamento ausente");
    expect(result.stdout).toContain("reference-2");
  });
});
