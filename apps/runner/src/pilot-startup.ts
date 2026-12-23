import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { defaultRunDatabaseName } from "./database";
import {
  cli,
  client,
  context,
  create,
  createdDatabases,
  detail,
  env,
  markerLog,
  models,
  pilotPgHost,
  pilotPgPort,
  postStatus,
  processes,
  psql,
  psqlValue,
  root,
  runtime,
  type RunView,
  sha256,
  sqlLiteral,
  start,
  status,
  url,
  wait,
} from "./pilot-harness";
import { planAnswerFile } from "./pilot-planning";
import { createPilotMcpClient } from "./pilot-mcp";

export async function verifyStartup() {
  execFileSync("git", ["clone", "-q", "--no-local", ".", join(root, "repo")]);
  execFileSync("git", [
    "-C",
    join(root, "repo"),
    "update-ref",
    "refs/remotes/origin/dev",
    "HEAD",
  ]);
  const opencodeLog = join(root, "opencode.log");
  const fixtureRepo = join(root, "repo");
  const fixtureHeadBefore = execFileSync(
    "git",
    ["-C", fixtureRepo, "rev-parse", "HEAD"],
    { encoding: "utf8" },
  ).trim();
  const fixtureStatusBefore = execFileSync(
    "git",
    ["-C", fixtureRepo, "status", "--porcelain"],
    { encoding: "utf8" },
  );
  writeFileSync(
    join(root, "opencode"),
    `#!/bin/sh
echo "$*" >> ${JSON.stringify(opencodeLog)}
if [ "$1" = "--version" ]; then echo 2.5.0; exit; fi
printf '%s\\n' "$*" >> '${markerLog}'
if [ "$1" = models ]; then echo '${models.join("\n")}'; exit; fi
mkdir -p "$XDG_CACHE_HOME"
echo cache > "$XDG_CACHE_HOME/cache.bin"
# Like the real OpenCode/Bun binary, leave a native-module extraction in TMPDIR.
echo so > "$TMPDIR/.bun-fixture.so"
mkdir -p "$TMPDIR/opencode"
case "$*" in
  *Task\\ decompose*PLANEJAR-FRETE*)
    if echo "$*" | grep -q "30 dias"; then cat ${JSON.stringify(planAnswerFile("closed"))}
    else cat ${JSON.stringify(planAnswerFile("open"))}; fi
    exit 0;;
  *Task\\ implement*PLANEJAR-FRETE*)
    if echo "$*" | grep -q "recorte S1"; then echo frete > S1.txt; else echo tela > S2.txt; fi
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *Task\\ automated-review*ratchet:pilot-ratchet-small*)
    echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"approved\\",\\"findings\\":[]}"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *pilot-ratchet-small*)
    printf 'reduced debt\\n' > "$PWD/ratchet-debt.txt"
    echo '{"type":"text","part":{"type":"text","text":"ratchet small debt reduction"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *pilot-ratchet-large*)
    printf 'l1\\nl2\\nl3\\nl4\\nl5\\nl6\\n' > "$PWD/ratchet-debt.txt"
    echo '{"type":"text","part":{"type":"text","text":"ratchet oversized debt change"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *USAGE-OVERLIMIT*)
    echo '{"type":"text","part":{"type":"text","text":"partial"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"error","cost":5,"tokens":{"input":1000,"output":100,"reasoning":10,"cache":{"read":20,"write":5}}}}'
    echo insufficient_quota >&2
    exit 1;;
  *USAGE-FALLBACK*)
    case "$*" in
      *${models[0]}#low*)
        echo '{"type":"text","part":{"type":"text","text":"partial"}}'
        echo '{"type":"step_finish","part":{"type":"step-finish","reason":"error","cost":0.03,"tokens":{"input":100,"output":20,"reasoning":5,"cache":{"read":10,"write":2}}}}'
        echo model_not_found >&2
        exit 1;;
      *)
        echo '{"type":"text","part":{"type":"text","text":"fixture-usage"}}'
        echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop","cost":0.07,"tokens":{"input":300,"output":60,"reasoning":10,"cache":{"read":20,"write":4}}}}'
        exit 0;;
    esac;;
  *USAGE-SIMPLE*)
    echo '{"type":"text","part":{"type":"text","text":"fixture-usage-simple"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop","cost":0.02,"tokens":{"input":50,"output":5,"reasoning":0,"cache":{"read":0,"write":0}}}}'
    exit 0;;
  *RECALIBRATE*)
    dd if=/dev/zero of="$PWD/.recal-tmp" bs=1048576 count=64 2>/dev/null
    ${JSON.stringify(process.execPath)} -e 'const b=Buffer.alloc(64*1024*1024); b[0]=1; const end=Date.now()+1200; while(Date.now()<end){}'
    rm -f "$PWD/.recal-tmp"
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *PROGRESS-RENEW*)
    i=0
    while [ $i -lt 10 ]; do
      echo '{"type":"text","part":{"type":"text","text":"step '$i'"}}'
      sleep 0.12
      i=$((i+1))
    done
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *STEP-RENEW*)
    i=0
    while [ $i -lt 6 ]; do
      echo '{"type":"tool","part":{"type":"tool","tool":"read","state":"completed"}}'
      sleep 0.12
      i=$((i+1))
    done
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *AFTER-EXPIRY*)
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *CAPACITY-CRASH*)
    echo dirty > "$PWD/capacity-crash-dirty.txt"
    echo $$ > "$PWD/capacity-crash.pid"
    sleep 5;;
  *CAPACITY-SILENT*)
    echo dirty > "$PWD/capacity-silent-dirty.txt"
    echo $$ > "$PWD/capacity-silent.pid"
    while true; do echo tick >> "$PWD/capacity-silent-writes.log"; sleep 0.1; done;;
  *CAPACITY-OK*)
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *SILENT-WRITE*)
    echo dirty > "$PWD/silent-dirty.txt"
    echo $$ > "$PWD/silent.pid"
    while true; do echo tick >> "$PWD/silent-writes.log"; sleep 0.1; done;;
  *DECOMPOSE-INVALID*)
    echo '{"type":"text","part":{"type":"text","text":"not a valid decomposition plan"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *CANCEL-HOLD*)
    echo $$ > ${JSON.stringify(join(root, "cancel-hold.pid"))}
    while true; do sleep 0.1; done;;
  *FEEDBACK-APPROVED*)
    if echo "$*" | grep -q "Task automated-review"; then
      echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"approved\\",\\"findings\\":[]}"}}'
    else
      if echo "$*" | grep -q "o frete ficou de fora"; then printf 'frete\n' > frete.txt; fi
      echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    fi
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *REWORK-FIX*)
    if echo "$*" | grep -q "Task automated-review"; then
      if [ -f fixed.txt ]; then
        echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"approved\\",\\"findings\\":[]}"}}'
      else
        echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"findings\\",\\"findings\\":[{\\"severity\\":\\"high\\",\\"file\\":\\"fixed.txt\\",\\"line\\":1,\\"description\\":\\"arquivo fixed.txt ausente\\",\\"evidence\\":\\"verificação determinística\\"}]}"}}'
      fi
    else
      printf 'fixed\n' > fixed.txt
      echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    fi
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *REWORK-LIMIT*)
    if echo "$*" | grep -q "Task automated-review"; then
      echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"findings\\",\\"findings\\":[{\\"severity\\":\\"high\\",\\"file\\":\\"fixed.txt\\",\\"line\\":1,\\"description\\":\\"ainda falta correção\\",\\"evidence\\":\\"verificação determinística\\"}]}"}}'
    else
      printf 'partial\n' > partial.txt
      echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    fi
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *VISUAL-REVIEW-REWORK-CYCLE*)
    if echo "$*" | grep -q "Task automated-review"; then
      ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "visual-review-fixture.ts"))} "$*"
    else
      ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "visual-rework-fixture.ts"))} "$*"
      echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    fi
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *VISUAL-REVIEW-*)
    ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "visual-review-fixture.ts"))} "$*"
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *CAPTURE-*)
    printf 'implemented\n' > implemented.txt
    printf 'capture\n' > captured.txt
    ${JSON.stringify(process.execPath)} ${JSON.stringify(join(root, "capture-fixture.ts"))} "$*"
    echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *REVIEW-APPROVE*)
    echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"approved\\",\\"findings\\":[]}"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *REVIEW-FINDINGS*)
    echo '{"type":"text","part":{"type":"text","text":"{\\"verdict\\":\\"findings\\",\\"findings\\":[{\\"severity\\":\\"high\\",\\"file\\":\\"implemented.txt\\",\\"line\\":1,\\"description\\":\\"detalhe ausente\\",\\"evidence\\":\\"saída determinística\\"}]}"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *CRASH-DIRTY*)
    echo dirty > "$PWD/crash-dirty.txt"
    sleep 5;;
  *STALL-NOPROGRESS*)
    echo dirty > "$PWD/stalled-dirty.txt"
    sleep 5;;
  *SERVICE*)
    svc="$(dirname "$PWD")/service"
    mkdir -p "$svc"
    sleep 30 >/dev/null 2>&1 &
    echo $! > "$svc/pid"
    ;;
esac
case "$*" in
  *OWNED_DB*)
    psql -h '${pilotPgHost}' -p '${pilotPgPort}' -d "$FACTORY_RUN_DATABASE" -X -q -At -c "select 1" >/dev/null || exit 1
    ;;
  *BLOCKED_DB*)
    base="$(dirname "$(dirname "$(dirname "$FACTORY_RUN_ROOT")")")"
    printf '%s' "$FACTORY_RUN_DATABASE" > "$base/blocked-db.ready"
    while [ ! -f "$base/blocked-db.go" ]; do sleep 0.05; done
    ;;
  *MEET-*)
    # Ends only after the other Run also started, so one after the other hangs.
    case "$*" in *MEET-A*) self=a; other=b;; *) self=b; other=a;; esac
    echo $self > "meet-$self.txt"
    touch ${JSON.stringify(join(root, "meet-"))}$self
    while [ ! -f ${JSON.stringify(join(root, "meet-"))}$other ]; do sleep 0.05; done;;
  *ORCH_CRASH*) sleep 4;;
  *HOST_LOSS*) sleep 5;;
  *CRASH*) sleep 5;;
  *DENIED*) echo '403 forbidden' >&2; exit 1;;
  *HOLD-PORT*) sleep 5;;
  *FALLBACK-BLOCK*) echo '{"type":"error","error":{"code":"model_not_found","status":404}}'; exit 1;;
  *RUNNER-SAT-SWAP*)
    marker=${JSON.stringify(join(root, "runner-sat-swap.count"))}
    count=0
    if [ -f "$marker" ]; then count=$(cat "$marker"); fi
    if [ "$count" -eq 0 ]; then
      echo 1 > "$marker"
      echo '{"type":"error","error":{"code":"unknown_harness_failure"}}'
      exit 1
    fi
    echo 2 > "$marker"
    echo '{"type":"text","part":{"type":"text","text":"fixture-runner-sat-swap"}}'
    echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
    exit 0;;
  *RUNNER-SAT-BLOCK*)
    echo '{"type":"error","error":{"code":"unknown_harness_failure"}}'
    exit 1;;
  *flash-fast*) sleep 3;;
esac
echo '{"type":"text","part":{"type":"text","text":"fixture"}}'
echo '{"type":"step_finish","part":{"type":"step-finish","reason":"stop"}}'
`,
    { mode: 0o700 },
  );
  await wait(() =>
    client.get("/health").then(
      () => true,
      () => false,
    ),
  );
  assert.equal(processes.api.exitCode, null);
  processes.mcp = await createPilotMcpClient({ url, env });
  await client.post("/api/projects", {
    id: "fixture",
    name: "fixture",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: { autonomy: 0, allowedModels: models.map((x) => x + "#low") },
  });
  await client.post("/api/projects", {
    id: "fixture-ttl",
    name: "fixture-ttl",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((x) => x + "#low"),
      // 4s project / 8s host TTL keeps expiry observable while leaving room
      // for run setup, cleanup and artifact upload on slower hosts.
      sharedResourceTtlMs: 4000,
      sharedResourceTtlByScopeMs: { host: 8000 },
    },
  });
  processes.runner = start("runner");

  const blocked = await create("capacity", "explore", 1e12);
  await status(blocked.id, "blocked");
  assert(!existsSync(runtime(blocked.id)));
  const blockedDetail = await detail(blocked.id);
  const blockedArtifactsBefore = blockedDetail.artifacts;
  const blockedEventsBefore = blockedDetail.events;
  for (const forged of [
    "context.packaged",
    "context.finalized",
    "run.succeeded",
    "artifact.recorded",
  ]) {
    const rejected = await postStatus(`/api/runs/${blocked.id}/events`, {
      type: forged,
      data: { checksum: "f".repeat(64) },
    });
    assert.equal(rejected.status, 400);
  }
  const blockedContext = await context(blocked.id);
  assert.equal(blockedContext.available, true);
  assert.equal(blockedContext.version, 1);
  assert.equal(blockedContext.checksum, sha256(blockedContext.content!));
  assert.equal(blockedContext.context?.run.id, blocked.id);
  assert.equal(blockedDetail.run.assignedRunner, null);
  // Capacity-blocked Runs are never assigned, so no Runner may fetch context.
  for (const deniedPath of [
    `/api/runs/${blocked.id}/context?runnerId=fixture`,
    `/api/runs/${blocked.id}/artifacts/run-context?runnerId=fixture`,
    `/api/runs/${blocked.id}/context?runnerId=intruder`,
    `/api/runs/${blocked.id}/artifacts/run-context?runnerId=intruder`,
  ]) {
    const deniedResponse = await fetch(`${url}${deniedPath}`);
    assert.equal(deniedResponse.status, 403);
    const deniedBody = (await deniedResponse.json()) as Record<string, unknown>;
    assert.equal(deniedBody.error, "run context restricted to assigned runner");
    assert.equal("content" in deniedBody, false);
    assert.equal("context" in deniedBody, false);
    assert.equal("checksum" in deniedBody, false);
  }
  const packaged = blockedDetail.events.find(
    (event) => event.type === "context.packaged",
  );
  assert(packaged);
  assert.equal(packaged.data.version, 1);
  assert.equal(packaged.data.checksum, blockedContext.checksum);
  assert(!("content" in packaged.data));
  assert(!JSON.stringify(packaged.data).includes("read"));

  const retry = await client.post<RunView>(
    `/api/runs/${blocked.id}/requeue`,
    {},
  );
  assert.notEqual(blocked.id, retry.id);
  assert.equal(retry.previousRunId, blocked.id);
  assert.equal(retry.lineageKind, "retry");
  assert.equal(retry.prompt, blockedDetail.run.prompt);
  await status(retry.id, "blocked");
  await status(blocked.id, "blocked");
  const retryDetail = await detail(retry.id);
  const retryEvent = retryDetail.events.find(
    (event) => event.type === "run.retry",
  );
  assert(retryEvent);
  assert.deepEqual(retryEvent.data, {
    previousRunId: blocked.id,
    kind: "retry",
  });
  assert(!JSON.stringify(retryEvent.data).includes("read"));
  const retryContext = await context(retry.id);
  assert.equal(retryContext.available, true);
  assert.equal(retryContext.context?.previousRun?.runId, blocked.id);
  assert.equal(retryContext.context?.previousRun?.lineageKind, "retry");
  assert.equal(
    retryContext.context?.previousRun?.contextChecksum,
    blockedContext.checksum,
  );
  assert.equal(retryContext.context?.previousRun?.contextVersion, 1);
  assert.equal(retryContext.context?.previousRun?.status, "blocked");
  assert.equal(retryContext.context?.previousRun?.baseCommit, null);
  assert.equal(retryContext.context?.previousRun?.deliveryState, "blocked");
  assert.equal(retryContext.context?.previousRun?.cleanupState, "unknown");
  assert.deepEqual(retryContext.context?.previousRun?.artifactChecksums, []);
  const retryShowCli = cli(["run", "show", retry.id]);
  assert.equal(retryShowCli.status, 0);
  assert(retryShowCli.stdout.includes(`previous:   ${blocked.id}`));
  assert(retryShowCli.stdout.includes("lineage:    retry"));
  // The first successor already finished, so the lineage stays open.
  const secondRetry = await client.post<RunView>(
    `/api/runs/${blocked.id}/requeue`,
    {},
  );
  assert.notEqual(secondRetry.id, retry.id);
  assert.equal(secondRetry.previousRunId, blocked.id);
  assert.equal(secondRetry.lineageKind, "retry");
  await status(secondRetry.id, "blocked");
  assert.equal(
    (
      await postStatus(`/api/runs/${blocked.id}/events`, {
        runnerId: "fixture",
        type: "model.failed",
        data: { model: models[0], reason: "timeout" },
      })
    ).status,
    409,
  );

  const responseText = "Continue a investigação.";
  const policyRefused = await postStatus(`/api/runs/${blocked.id}/respond`, {
    reason: "human continuation",
    content: { summary: responseText },
  });
  assert.equal(policyRefused.status, 403);
  assert.equal(policyRefused.body.decision, "blocked");
  assert(String(policyRefused.body.error).includes("insufficient autonomy"));
  const blockedAfter = await detail(blocked.id);
  assert.equal(blockedAfter.run.status, "blocked");
  assert.equal(blockedAfter.run.prompt, blockedDetail.run.prompt);
  assert.deepEqual(blockedAfter.run.result, blockedDetail.run.result);
  assert.equal(blockedAfter.run.finishedAt, blockedDetail.run.finishedAt);
  assert.deepEqual(blockedAfter.artifacts, blockedArtifactsBefore);
  assert.deepEqual(blockedAfter.events, blockedEventsBefore);
  assert.equal((await context(blocked.id)).checksum, blockedContext.checksum);

  const deniedResponse = await postStatus("/api/runs", {
    projectId: "fixture",
    ticketRef: "policy",
    task: "implement",
    modelTier: "economy",
    prompt: "read",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(deniedResponse.status, 403);
  assert.equal(deniedResponse.body.decision, "blocked");
  assert(String(deniedResponse.body.error).includes("insufficient autonomy"));
  assert.equal(deniedResponse.body.operation.kind, "create-trigger");
  assert.equal(deniedResponse.body.operation.effectiveChoice, "blocked");
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM operations WHERE id = ${sqlLiteral(deniedResponse.body.operation.id)} AND decision = 'blocked' AND effective_choice = 'blocked'`,
    ),
    "1",
  );
  assert.equal(
    psqlValue(
      `SELECT count(*) FROM runs WHERE project_id = 'fixture' AND ticket_ref = 'policy' AND task = 'implement'`,
    ),
    "0",
  );

  // A write Task whose policy level allows write is still refused while the
  // restoration proof is missing; events record the five checks separately.
  const writeGateSecret = "TOP_SECRET_WRITE_GATE_PROMPT";
  // The predecessor received a model and reported neither delivery nor
  // restoration, as when its host is lost with uncommitted work.
  const writeGateFixture = (implementationPauseMode: string) =>
    client.post("/api/projects", {
      id: "write-fixture",
      name: "write-fixture",
      repoPath: fixtureRepo,
      gitRemote: "local",
      baseBranch: "dev",
      policy: {
        autonomy: 4,
        allowedModels: models.map((model) => model + "#low"),
        implementationPauseMode,
      },
    });
  await writeGateFixture("paused");
  const lostWrite = await client.post<RunView>("/api/runs", {
    projectId: "write-fixture",
    ticketRef: "write-gate",
    task: "implement",
    modelTier: "economy",
    prompt: writeGateSecret,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  assert.equal(lostWrite.status, "blocked");
  await status(lostWrite.id, "blocked");
  psql(
    `UPDATE runs SET attempts = ARRAY[${sqlLiteral(models[0] + "#low")}], result = NULL WHERE id = ${sqlLiteral(lostWrite.id)}`,
  );
  await writeGateFixture("auto");
  const writeGate = await client.post<RunView>(
    `/api/runs/${lostWrite.id}/requeue`,
    {},
  );
  createdDatabases.push(defaultRunDatabaseName(writeGate.id));
  await status(writeGate.id, "blocked");
  assert(!existsSync(runtime(writeGate.id)));
  const writeGateDetail = await detail(writeGate.id);
  const writeRefused = writeGateDetail.events.filter(
    (event) => event.type === "write.refused",
  );
  assert.equal(writeRefused.length, 1);
  assert.equal(writeRefused[0]!.data.task, "implement");
  assert.equal(writeRefused[0]!.data.changeNature, "write");
  assert.equal(writeRefused[0]!.data.pilotVersion, "0.2.0");
  assert(
    (writeRefused[0]!.data.reasons as string[]).includes(
      "code restoration proof missing",
    ),
  );
  const writeChecks = writeRefused[0]!.data.checks as any;
  assert.equal(writeChecks.policy.ok, true);
  assert.equal(writeChecks.branch.ok, true);
  assert.equal(writeChecks.changeNature.ok, true);
  assert.equal(writeChecks.restoration.ok, false);
  assert.equal(writeChecks.restoration.required, true);
  assert.equal(writeChecks.resources.ok, true);
  assert(String(writeChecks.restoration.reason).includes("missing"));
  assert(!JSON.stringify(writeGateDetail.events).includes(writeGateSecret));

  return {
    opencodeLog,
    fixtureRepo,
    fixtureHeadBefore,
    fixtureStatusBefore,
    blocked,
    blockedContext,
  };
}

export type StartupFacts = Awaited<ReturnType<typeof verifyStartup>>;
