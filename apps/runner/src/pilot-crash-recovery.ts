import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import {
  codeRestorationChecksum,
  evaluateTaskAuthorization,
} from "@software-factory/core";
import { readVerifiedContextCopy } from "./context";
import { defaultRunDatabaseName } from "./database";
import {
  claimOffer,
  cli,
  client,
  confirmOffer,
  context,
  type ContextEnvelope,
  contextFile,
  create,
  createdDatabases,
  detail,
  ensureHealthyRunner,
  models,
  postStatus,
  processes,
  psql,
  psqlRestorationStatement,
  psqlValue,
  rawEvent,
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
import type { RunSuccessFacts } from "./pilot-run-success";
import type { StartupFacts } from "./pilot-startup";
import {
  recordRestorationVerification,
  restoreCodeFromRecovery,
} from "./restoration";
import { readManifest, type RunManifest, treeFiles } from "./runtime";

function createRecoveryFixture(
  repoPath: string,
  baseCommit: string,
  label: string,
  options: { bundle?: boolean } = {},
) {
  const runtimeRoot = join(root, "runtime");
  const runId = crypto.randomUUID();
  const runRoot = join(runtimeRoot, "runs", runId);
  const worktreePath = join(runRoot, "worktree");
  const recoveryPath = join(runtimeRoot, "recovery", runId, "worktree");
  mkdirSync(recoveryPath, { recursive: true });
  cpSync(repoPath, recoveryPath, {
    recursive: true,
    filter: (src) => basename(src) !== ".git",
  });
  const secretContent = `TOP_SECRET_RESTORATION_${label}`;
  writeFileSync(join(recoveryPath, "notes.txt"), secretContent, {
    mode: 0o600,
  });
  let bundle:
    { path: string; checksum: string; bytes: number; head: string } | undefined;
  if (options.bundle) {
    const bundlePath = join(recoveryPath, ".factory-recovery.bundle");
    const content = `fixture bundle ${label}\n`;
    writeFileSync(bundlePath, content);
    bundle = {
      path: bundlePath,
      checksum: sha256(content),
      bytes: Buffer.byteLength(content),
      head: baseCommit,
    };
  }
  const files = treeFiles(recoveryPath);
  const checksum = codeRestorationChecksum(files, bundle?.checksum ?? null);
  const createdAt = new Date().toISOString();
  const recovery = {
    path: recoveryPath,
    checksum,
    reason: "fixture recovery",
    kind: "worktree" as const,
    relativePath: "worktree",
    baseCommit,
    files,
    ...(bundle ? { bundle } : {}),
    createdAt,
  };
  writeFileSync(
    join(recoveryPath, ".factory-recovery.json"),
    `${JSON.stringify({ ...recovery, source: worktreePath }, null, 2)}\n`,
  );
  const manifest: RunManifest = {
    version: 1,
    runnerId: "fixture",
    owner: "factory",
    runId,
    projectId: "fixture",
    repoPath,
    runRoot,
    worktreePath,
    baseCommit,
    phase: "failed",
    process: null,
    artifacts: [],
    deliveryProof: null,
    recovery,
    createdAt,
    updatedAt: "",
  };
  return {
    runId,
    runRoot,
    recoveryPath,
    manifest,
    secretContent,
    cleanup() {
      rmSync(join(runtimeRoot, "recovery", runId), {
        recursive: true,
        force: true,
      });
      rmSync(runRoot, { recursive: true, force: true });
    },
  };
}

const tamperContext = async (
  runId: string,
  mutate: (context: Record<string, any>) => void,
  options: { updateEvents?: boolean; recomputeChecksum?: boolean } = {},
) => {
  const envelope = await context(runId);
  assert.equal(envelope.available, true);
  const parsed = JSON.parse(envelope.content!) as Record<string, any>;
  mutate(parsed);
  const content = JSON.stringify(parsed);
  const checksum =
    options.recomputeChecksum === false ? envelope.checksum! : sha256(content);
  psql(
    `UPDATE artifacts SET content=${sqlLiteral(content)}, checksum=${sqlLiteral(checksum)} WHERE run_id=${sqlLiteral(runId)} AND kind='run-context'`,
  );
  if (options.updateEvents) {
    psql(
      `UPDATE events SET data = jsonb_set(data, '{checksum}', to_jsonb(${sqlLiteral(checksum)}::text)) WHERE run_id=${sqlLiteral(runId)} AND type IN ('context.packaged','context.finalized')`,
    );
  }
  return { content, checksum };
};

const runCount = () => Number(psqlValue("SELECT count(*) FROM runs"));

export async function verifyCrashRecovery(
  input: Pick<
    StartupFacts,
    | "fixtureRepo"
    | "fixtureHeadBefore"
    | "fixtureStatusBefore"
    | "blocked"
    | "blockedContext"
  > &
    Pick<RunSuccessFacts, "success">,
) {
  const {
    fixtureRepo,
    fixtureHeadBefore,
    fixtureStatusBefore,
    blocked,
    blockedContext,
    success,
  } = input;
  let restorationProofJson: string | undefined;
  const corruptRun = await create("capacity", "explore", 1e12);
  await status(corruptRun.id, "blocked");
  psql(
    `UPDATE artifacts SET content = content || ' ' WHERE run_id='${corruptRun.id}' AND kind='run-context'`,
  );
  const corruptEnvelope = await context(corruptRun.id);
  assert.equal(corruptEnvelope.available, false);
  assert.equal(corruptEnvelope.reason, "corrupt");
  assert.equal(corruptEnvelope.content, undefined);
  assert.equal(
    (await fetch(`${url}/api/runs/${corruptRun.id}/artifacts/run-context`))
      .status,
    404,
  );
  const corruptCli = cli(["run", "context", corruptRun.id, "--json"]);
  assert.notEqual(corruptCli.status, 0);
  assert.equal(
    (JSON.parse(corruptCli.stdout) as ContextEnvelope).reason,
    "corrupt",
  );
  const corruptRunsBefore = (await client.get<RunView[]>("/api/runs")).length;
  const corruptRequeue = await postStatus(
    `/api/runs/${corruptRun.id}/requeue`,
    {},
  );
  assert.equal(corruptRequeue.status, 409);
  assert.equal(corruptRequeue.body.reason, "corrupt");
  const corruptRespond = await postStatus(
    `/api/runs/${corruptRun.id}/respond`,
    { reason: "continue", content: { summary: "x" } },
  );
  assert.equal(corruptRespond.status, 409);
  assert.equal(corruptRespond.body.reason, "corrupt");
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    corruptRunsBefore,
  );
  assert.equal((await detail(corruptRun.id)).run.status, "blocked");

  const missingRun = await create("capacity", "explore", 1e12);
  await status(missingRun.id, "blocked");
  psql(
    `DELETE FROM artifacts WHERE run_id='${missingRun.id}' AND kind='run-context'`,
  );
  const missingEnvelope = await context(missingRun.id);
  assert.equal(missingEnvelope.available, false);
  assert.equal(missingEnvelope.reason, "missing");
  const missingCli = cli(["run", "context", missingRun.id, "--json"]);
  assert.notEqual(missingCli.status, 0);
  assert.equal(
    (JSON.parse(missingCli.stdout) as ContextEnvelope).reason,
    "missing",
  );
  const missingRunsBefore = (await client.get<RunView[]>("/api/runs")).length;
  const missingRequeue = await postStatus(
    `/api/runs/${missingRun.id}/requeue`,
    {},
  );
  assert.equal(missingRequeue.status, 409);
  assert.equal(missingRequeue.body.reason, "missing");
  const missingRespond = await postStatus(
    `/api/runs/${missingRun.id}/respond`,
    { reason: "continue", content: { summary: "x" } },
  );
  assert.equal(missingRespond.status, 409);
  assert.equal(missingRespond.body.reason, "missing");
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    missingRunsBefore,
  );
  assert.equal((await detail(missingRun.id)).run.status, "blocked");

  const lifecycleRun = await create("capacity", "explore", 1e12);
  await status(lifecycleRun.id, "blocked");
  psql(
    `DELETE FROM events WHERE run_id='${lifecycleRun.id}' AND type='context.packaged'`,
  );
  const lifecycleEnvelope = await context(lifecycleRun.id);
  assert.equal(lifecycleEnvelope.available, false);
  assert.equal(lifecycleEnvelope.reason, "divergent");
  const lifecycleRequeue = await postStatus(
    `/api/runs/${lifecycleRun.id}/requeue`,
    {},
  );
  assert.equal(lifecycleRequeue.status, 409);
  assert.equal(lifecycleRequeue.body.reason, "divergent");

  const versionRun = await create("capacity", "explore", 1e12);
  await status(versionRun.id, "blocked");
  psql(
    `UPDATE artifacts SET content = replace(content, '"version":1', '"version":2'), checksum = encode(sha256(convert_to(replace(content, '"version":1', '"version":2'),'UTF8')),'hex') WHERE run_id='${versionRun.id}' AND kind='run-context'`,
  );
  const versionEnvelope = await context(versionRun.id);
  assert.equal(versionEnvelope.available, false);
  assert.equal(versionEnvelope.reason, "unsupported-version");
  assert.equal(
    (await fetch(`${url}/api/runs/${versionRun.id}/artifacts/run-context`))
      .status,
    404,
  );
  const versionRunsBefore = (await client.get<RunView[]>("/api/runs")).length;
  const versionRequeue = await postStatus(
    `/api/runs/${versionRun.id}/requeue`,
    {},
  );
  assert.equal(versionRequeue.status, 409);
  assert.equal(versionRequeue.body.reason, "unsupported-version");
  const versionRespond = await postStatus(
    `/api/runs/${versionRun.id}/respond`,
    { reason: "continue", content: { summary: "x" } },
  );
  assert.equal(versionRespond.status, 409);
  assert.equal(versionRespond.body.reason, "unsupported-version");
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    versionRunsBefore,
  );
  assert.equal((await detail(versionRun.id)).run.status, "blocked");

  const divergentRun = await create("capacity", "explore", 1e12);
  await status(divergentRun.id, "blocked");
  const otherRunId = crypto.randomUUID();
  psql(
    `UPDATE artifacts SET content = replace(content, '${divergentRun.id}', '${otherRunId}'), checksum = encode(sha256(convert_to(replace(content, '${divergentRun.id}', '${otherRunId}'),'UTF8')),'hex') WHERE run_id='${divergentRun.id}' AND kind='run-context'`,
  );
  const divergentEnvelope = await context(divergentRun.id);
  assert.equal(divergentEnvelope.available, false);
  assert.equal(divergentEnvelope.reason, "divergent");
  assert.equal(
    (await fetch(`${url}/api/runs/${divergentRun.id}/artifacts/run-context`))
      .status,
    404,
  );
  const divergentRunsBefore = (await client.get<RunView[]>("/api/runs")).length;
  const divergentRequeue = await postStatus(
    `/api/runs/${divergentRun.id}/requeue`,
    {},
  );
  assert.equal(divergentRequeue.status, 409);
  assert.equal(divergentRequeue.body.reason, "divergent");
  const divergentRespond = await postStatus(
    `/api/runs/${divergentRun.id}/respond`,
    { reason: "continue", content: { summary: "x" } },
  );
  assert.equal(divergentRespond.status, 409);
  assert.equal(divergentRespond.body.reason, "divergent");
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    divergentRunsBefore,
  );
  assert.equal((await detail(divergentRun.id)).run.status, "blocked");

  const baseTamperRun = await create("capacity", "explore", 1e12);
  await status(baseTamperRun.id, "blocked");
  await tamperContext(
    baseTamperRun.id,
    (context) => {
      context.base.commit = "a".repeat(40);
    },
    { updateEvents: true },
  );
  const baseTamperEnvelope = await context(baseTamperRun.id);
  assert.equal(baseTamperEnvelope.available, false);
  assert.equal(baseTamperEnvelope.reason, "divergent");
  assert.equal(
    (await fetch(`${url}/api/runs/${baseTamperRun.id}/artifacts/run-context`))
      .status,
    404,
  );
  const baseTamperRunsBefore = (await client.get<RunView[]>("/api/runs"))
    .length;
  const baseTamperRequeue = await postStatus(
    `/api/runs/${baseTamperRun.id}/requeue`,
    {},
  );
  assert.equal(baseTamperRequeue.status, 409);
  assert.equal(baseTamperRequeue.body.reason, "divergent");
  const baseTamperRespond = await postStatus(
    `/api/runs/${baseTamperRun.id}/respond`,
    { reason: "continue", content: { summary: "x" } },
  );
  assert.equal(baseTamperRespond.status, 409);
  assert.equal(baseTamperRespond.body.reason, "divergent");
  assert.equal(
    (await client.get<RunView[]>("/api/runs")).length,
    baseTamperRunsBefore,
  );
  assert.equal((await detail(baseTamperRun.id)).run.status, "blocked");

  const terminalTamperRun = await create("capacity", "explore", 1e12);
  await status(terminalTamperRun.id, "blocked");
  await tamperContext(
    terminalTamperRun.id,
    (context) => {
      context.delivery.state = "persisted";
      context.delivery.proof = {
        artifactPersisted: true,
        changesPresent: false,
        commitPersisted: false,
        bundlePersisted: false,
      };
      context.cleanup.state = "cleaned";
      context.cleanup.worktreeRemoved = true;
    },
    { updateEvents: true },
  );
  const terminalTamperEnvelope = await context(terminalTamperRun.id);
  assert.equal(terminalTamperEnvelope.available, false);
  assert.equal(terminalTamperEnvelope.reason, "divergent");
  assert.equal(
    (
      await fetch(
        `${url}/api/runs/${terminalTamperRun.id}/artifacts/run-context`,
      )
    ).status,
    404,
  );

  const crash = await create("CRASH");
  await wait(async () => existsSync(join(runtime(crash.id), "tmp", "1.jsonl")));
  assert(existsSync(contextFile(crash.id)));
  const probeContent = "probe artifact\n";
  const probeChecksum = sha256(probeContent);
  const probeBody = {
    runnerId: "fixture",
    fencingToken: (await detail(crash.id)).run.fencingToken,
    kind: "probe",
    path: "probe.txt",
    checksum: probeChecksum,
    content: probeContent,
  };
  await client.post(`/api/runs/${crash.id}/artifacts`, probeBody);
  await client.post(`/api/runs/${crash.id}/artifacts`, probeBody);
  const probeEvents = (await detail(crash.id)).events.filter(
    (event) =>
      event.type === "artifact.recorded" && event.data.kind === "probe",
  );
  assert.equal(probeEvents.length, 1);
  const crashBefore = readManifest(runtime(crash.id));
  assert(crashBefore?.context);
  processes.runner.kill("SIGKILL");
  await wait(async () => processes.runner?.signalCode === "SIGKILL");
  processes.runner = start("runner");
  await status(crash.id, "failed");
  await wait(async () => {
    const envelope = await context(crash.id);
    return envelope.available && envelope.finalized === true;
  });
  assert(existsSync(join(runtime(crash.id), "worktree")));
  const crashManifest = readManifest(runtime(crash.id));
  assert(crashManifest);
  assert.equal(crashManifest.phase, "failed");
  assert.notEqual(crashManifest.cleanup?.outcome, "completed");
  const crashPreserved = crashManifest.cleanup?.preserved.find(
    (resource) => resource.kind === "worktree",
  );
  const crashContext = await context(crash.id);
  assert.equal(crashContext.available, true);
  assert.equal(crashContext.finalized, true);
  assert.equal(crashContext.checksum, sha256(crashContext.content!));
  assert.equal(crashContext.executionChecksum, crashBefore.context.checksum);
  assert.notEqual(crashContext.checksum, crashContext.executionChecksum);
  assert(existsSync(contextFile(crash.id)));
  assert.equal(
    sha256(readFileSync(contextFile(crash.id), "utf8")),
    crashContext.executionChecksum,
  );
  // The Runner marks the manifest synced only after the context is finalized.
  await wait(async () => readManifest(runtime(crash.id))?.synced === true);
  const crashAfter = readManifest(runtime(crash.id));
  assert(crashAfter?.synced);
  assert.equal(crashAfter.outcome?.status, "failed");
  assert.equal(
    (crashAfter.outcome?.result.restoration as { status?: string } | undefined)
      ?.status,
    "verified",
  );
  const crashRestorationEvent = (await detail(crash.id)).events.find(
    (event) =>
      event.type === "restoration.verified" && event.data.verified === true,
  );
  assert(crashRestorationEvent);
  assert.equal(crashAfter.worktreePath, join(runtime(crash.id), "worktree"));
  assert(existsSync(join(runtime(crash.id), "worktree")));
  assert.equal(crashAfter.context?.checksum, crashContext.executionChecksum);
  assert.equal(crashContext.context?.base?.commit, crashAfter.baseCommit);
  assert.equal(crashContext.context?.delivery?.state, "failed");
  assert(
    crashContext.context?.artifacts?.some(
      (artifact) =>
        artifact.kind === "probe" && artifact.checksum === probeChecksum,
    ),
  );
  assert(
    !crashContext.context?.artifacts?.some(
      (artifact) => artifact.kind === "run-context",
    ),
  );
  const crashDetail = await detail(crash.id);
  assert.equal(
    (crashDetail.run.result?.restoration as { status?: string } | undefined)
      ?.status,
    "verified",
  );
  assert.equal(
    crashDetail.events.filter((event) => event.type === "context.finalized")
      .length,
    1,
  );
  const crashCopyVerified = readVerifiedContextCopy(
    runtime(crash.id),
    { version: 1, checksum: crashContext.executionChecksum! },
    {
      runId: crash.id,
      projectId: "fixture",
      baseCommit: crashAfter.baseCommit!,
    },
  );
  assert(crashCopyVerified.ok);

  // Restoration proof against the real recovery copy: a valid restore
  // reproduces the base commit and recorded checksums; corrupt, incomplete
  // and different-base copies produce no proof. Even a verified proof does
  // not lift the pilot write refusal.
  const restorationPolicy = {
    autonomy: 4,
    allowedModels: models.map((model) => model + "#low"),
  };
  const crashRecoveryManifest = readManifest(runtime(crash.id))!;
  assert(crashRecoveryManifest.recovery);
  const crashPersistedBase = (await detail(crash.id)).run.result
    ?.baseCommit as string;
  assert.equal(crashPersistedBase, crashRecoveryManifest.baseCommit);
  const validRestoreTarget = join(root, "restores", `${crash.id}-valid`);
  const validRestoration = restoreCodeFromRecovery({
    manifest: crashRecoveryManifest,
    runtimeRoot: join(root, "runtime"),
    targetPath: validRestoreTarget,
    expectedBaseCommit: crashPersistedBase,
  });
  assert.equal(validRestoration.proof.verified, true);
  assert.deepEqual(validRestoration.proof.reasons, []);
  assert.equal(
    validRestoration.proof.observation?.baseCommit,
    crashRecoveryManifest.baseCommit,
  );
  assert.equal(
    validRestoration.proof.reference?.checksum,
    crashRecoveryManifest.recovery.checksum,
  );
  assert.equal(
    execFileSync("git", ["-C", validRestoreTarget, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    crashRecoveryManifest.baseCommit,
  );
  assert(existsSync(join(validRestoreTarget, "AGENTS.md")));
  const validAuthorization = evaluateTaskAuthorization({
    task: "implement",
    policy: restorationPolicy,
    base: "dev",
    restoration: validRestoration.proof,
  });
  assert.equal(validAuthorization.authorized, true);
  assert.equal(validAuthorization.checks.policy.ok, true);
  assert.equal(validAuthorization.checks.branch.ok, true);
  assert.equal(validAuthorization.checks.changeNature.ok, true);
  assert.equal(validAuthorization.checks.restoration.ok, true);
  assert.equal(validAuthorization.checks.resources.ok, true);

  // The Runner event endpoint only accepts execution events while the Run is
  // active and assigned to that Runner; a late event cannot mutate the
  // finalized context of the terminal crash Run.
  const crashToken = (await detail(crash.id)).run.fencingToken;
  const crashRestorationEventCount = (await detail(crash.id)).events.filter(
    (event) => event.type === "restoration.verified",
  ).length;
  const lateRestoration = await rawEvent(
    crash.id,
    "fixture",
    crashToken,
    "restoration.verified",
    {
      runnerId: "fixture",
      verified: true,
      status: "verified",
      reasons: [],
      expectedBaseCommit: crashRecoveryManifest.baseCommit,
    },
  );
  assert.equal(lateRestoration.status, 409);
  assert.equal(
    (await detail(crash.id)).events.filter(
      (event) => event.type === "restoration.verified",
    ).length,
    crashRestorationEventCount,
  );
  assert.equal((await context(crash.id)).checksum, crashContext.checksum);

  // Record restoration.verified proofs against a dedicated active Run assigned
  // to a temporary Runner so the fixture Runner cannot claim it.
  await client.post("/api/projects", {
    id: "fixture-restoration-events",
    name: "fixture-restoration-events",
    repoPath: fixtureRepo,
    gitRemote: "local",
    policy: {
      autonomy: 4,
      allowedModels: models.map((model) => model + "#low"),
      allowedRunnerProfiles: ["restoration-event-profile"],
      maxConcurrentRuns: 1,
    },
  });
  await ensureHealthyRunner("restoration-event-runner", {
    profile: "restoration-event-profile",
    tasks: ["explore"],
  });
  const restorationEventRun = await create("restoration-events", "explore", 1, {
    projectId: "fixture-restoration-events",
  });
  const restorationEventOffer = await claimOffer("restoration-event-runner");
  assert(restorationEventOffer);
  assert.equal(restorationEventOffer.run.id, restorationEventRun.id);
  const restorationEventConfirmed = await confirmOffer(
    "restoration-event-runner",
    restorationEventOffer.offer.id,
  );
  assert.equal(restorationEventConfirmed.run.status, "running");
  assert.equal(
    restorationEventConfirmed.run.assignedRunner,
    "restoration-event-runner",
  );
  const restorationEventToken = restorationEventConfirmed.run.fencingToken;

  await recordRestorationVerification(
    client,
    restorationEventRun.id,
    "restoration-event-runner",
    validRestoration.proof,
    restorationEventToken,
  );
  const validRestorationEvents = (
    await detail(restorationEventRun.id)
  ).events.filter(
    (event) =>
      event.type === "restoration.verified" && event.data.verified === true,
  );
  assert(validRestorationEvents.length >= 1);
  assert.equal(
    validRestorationEvents.at(-1)?.data.expectedBaseCommit,
    crashRecoveryManifest.baseCommit,
  );
  assert(
    !JSON.stringify(validRestorationEvents.at(-1)?.data).includes("AGENTS.md"),
  );

  // Created here because the repository under test may have a single commit.
  const differentBase = execFileSync(
    "git",
    [
      ...["-c", "user.name=pilot", "-c", "user.email=pilot@example.invalid"],
      ...["-C", fixtureRepo, "commit-tree", "HEAD^{tree}", "-m", "other base"],
    ],
    { encoding: "utf8" },
  ).trim();
  for (const scenario of [
    { name: "corrupt", expected: "corrupt" },
    { name: "incomplete", expected: "incomplete" },
    { name: "base-mismatch", expected: "base-mismatch" },
    { name: "bundle-corrupt", expected: "corrupt" },
    { name: "bundle-missing", expected: "incomplete" },
  ] as const) {
    const fixture = createRecoveryFixture(
      fixtureRepo,
      fixtureHeadBefore,
      scenario.name,
      { bundle: scenario.name.startsWith("bundle") },
    );
    try {
      if (scenario.name === "corrupt") {
        writeFileSync(
          join(fixture.recoveryPath, "notes.txt"),
          "tampered recovery copy",
        );
      } else if (scenario.name === "incomplete") {
        rmSync(join(fixture.recoveryPath, "notes.txt"));
      } else if (scenario.name === "bundle-corrupt") {
        writeFileSync(
          join(fixture.recoveryPath, ".factory-recovery.bundle"),
          "tampered bundle",
        );
      } else if (scenario.name === "bundle-missing") {
        rmSync(join(fixture.recoveryPath, ".factory-recovery.bundle"));
      }
      const manifest =
        scenario.name === "base-mismatch"
          ? { ...fixture.manifest, baseCommit: differentBase }
          : fixture.manifest;
      const restored = restoreCodeFromRecovery({
        manifest,
        runtimeRoot: join(root, "runtime"),
        targetPath: join(root, "restores", `${fixture.runId}-${scenario.name}`),
        expectedBaseCommit:
          scenario.name === "base-mismatch" ? differentBase : fixtureHeadBefore,
      });
      assert.equal(
        restored.proof.verified,
        false,
        `${scenario.name} restoration must not verify`,
      );
      assert(
        restored.proof.reasons.includes(scenario.expected),
        `${scenario.name} expected ${scenario.expected}, got ${restored.proof.reasons.join(",")}`,
      );
      const authorization = evaluateTaskAuthorization({
        task: "implement",
        policy: restorationPolicy,
        base: "dev",
        restoration: restored.proof,
      });
      assert.equal(authorization.authorized, false);
      assert.equal(authorization.checks.restoration.ok, false);
      assert(
        authorization.checks.restoration.reason?.includes(scenario.expected),
      );
      await recordRestorationVerification(
        client,
        restorationEventRun.id,
        "restoration-event-runner",
        restored.proof,
        restorationEventToken,
      );
      const events = (await detail(restorationEventRun.id)).events.filter(
        (event) =>
          event.type === "restoration.verified" &&
          event.data.verified === false &&
          (event.data.reasons as string[]).includes(scenario.expected),
      );
      assert(events.length >= 1);
      assert(
        !JSON.stringify(events.at(-1)?.data).includes(fixture.secretContent),
      );
      assert(!JSON.stringify(events.at(-1)?.data).includes("notes.txt"));
    } finally {
      fixture.cleanup();
    }
  }
  const restorationEventRelease = await postStatus(
    `/api/runs/${restorationEventRun.id}/status`,
    {
      runnerId: "restoration-event-runner",
      fencingToken: restorationEventToken,
      status: "cancelled",
      error: "fixture cleanup",
    },
  );
  assert.equal(restorationEventRelease.status, 200);

  // Seed a verified restoration proof into run.result: claims and permits
  // rehydrate it and authorize the write Task once all gates pass.
  processes.runner.kill("SIGKILL");
  await wait(async () => processes.runner?.signalCode === "SIGKILL");
  const proofJson = sqlLiteral(JSON.stringify(validRestoration.proof));
  restorationProofJson = proofJson;
  const seedRestoration = (runId: string) =>
    psqlRestorationStatement(
      `UPDATE runs SET result = COALESCE(result, '{}'::jsonb) || jsonb_build_object('restoration', ${proofJson}::jsonb) WHERE id = ${sqlLiteral(runId)}`,
    );
  const seededClaim = await client.post<RunView>("/api/runs", {
    projectId: "write-fixture",
    ticketRef: "write-seeded-claim",
    task: "implement",
    modelTier: "economy",
    prompt: "TOP_SECRET_SEEDED_WRITE_CLAIM",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  createdDatabases.push(defaultRunDatabaseName(seededClaim.id));
  seedRestoration(seededClaim.id);
  await ensureHealthyRunner("gate-runner", { tasks: ["implement"] });
  const seededClaimResult = await client.post<{ run?: RunView } | null>(
    "/api/runs/claim",
    { runnerId: "gate-runner" },
  );
  assert.equal(seededClaimResult?.run?.id, seededClaim.id);
  const seededClaimDetail = await detail(seededClaim.id);
  assert.equal(seededClaimDetail.run.status, "assigned");
  assert.equal(
    seededClaimDetail.events.filter((event) => event.type === "write.refused")
      .length,
    0,
  );
  assert(
    !JSON.stringify(seededClaimDetail.events).includes(
      "TOP_SECRET_SEEDED_WRITE_CLAIM",
    ),
  );
  const seededClaimRelease = await postStatus(
    `/api/runs/${seededClaim.id}/status`,
    {
      runnerId: "gate-runner",
      fencingToken: seededClaimDetail.run.fencingToken,
      status: "cancelled",
      error: "fixture cleanup",
    },
  );
  assert.equal(seededClaimRelease.status, 200);

  const seededPermit = await client.post<RunView>("/api/runs", {
    projectId: "write-fixture",
    ticketRef: "write-seeded-permit",
    task: "implement",
    modelTier: "economy",
    prompt: "TOP_SECRET_SEEDED_WRITE_PERMIT",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  createdDatabases.push(defaultRunDatabaseName(seededPermit.id));
  psqlRestorationStatement(
    `UPDATE runs SET status = 'assigned', assigned_runner = 'gate-runner', fencing_token = 1, result = jsonb_build_object('restoration', ${proofJson}::jsonb) WHERE id = ${sqlLiteral(seededPermit.id)}`,
  );
  psql(
    `INSERT INTO capacity_reservations (id, run_id, runner_id, project_id, task, disk_mb, memory_mb, cpu_cores, state, expires_at, version, ttl_ms, fencing_token)
     SELECT gen_random_uuid(), id, 'gate-runner', project_id, task, 1, 1, 0.1, 'active', now() + interval '60 seconds', 1, 60000, 1 FROM runs WHERE id = ${sqlLiteral(seededPermit.id)}`,
  );
  const seededPermitResult = await client.post<{
    candidate?: unknown;
    project?: { id: string };
  } | null>(`/api/runs/${seededPermit.id}/permit`, {
    runnerId: "gate-runner",
    fencingToken: 1,
    available: models,
    attempted: [],
  });
  assert(seededPermitResult?.candidate);
  assert.equal(seededPermitResult?.project?.id, "write-fixture");
  const seededPermitDetail = await detail(seededPermit.id);
  assert.equal(
    seededPermitDetail.events.filter((event) => event.type === "write.refused")
      .length,
    0,
  );
  assert(
    !JSON.stringify(seededPermitDetail.events).includes(
      "TOP_SECRET_SEEDED_WRITE_PERMIT",
    ),
  );
  const seededCleanup = await postStatus(
    `/api/runs/${seededPermit.id}/status`,
    {
      runnerId: "gate-runner",
      fencingToken: 1,
      status: "failed",
      error: "fixture cleanup",
      result: {},
    },
  );
  assert.equal(seededCleanup.status, 200);
  processes.runner = start("runner", { FACTORY_OPENCODE_TIMEOUT_MS: "15000" });

  async function crashedRun(
    modify: (runId: string) => void,
  ): Promise<{ run: RunView; originalCopy: string }> {
    const run = await create("CRASH");
    await wait(async () => existsSync(join(runtime(run.id), "tmp", "1.jsonl")));
    assert(existsSync(contextFile(run.id)));
    const originalCopy = readFileSync(contextFile(run.id), "utf8");
    processes.runner!.kill("SIGKILL");
    await wait(async () => processes.runner?.signalCode === "SIGKILL");
    modify(run.id);
    processes.runner = start("runner");
    await status(run.id, "failed");
    await wait(async () => readManifest(runtime(run.id))?.synced === true);
    const failure = await detail(run.id);
    assert.equal(failure.run.status, "failed");
    // Failure keeps the runtime: the cleanup record only preserves it.
    const failureCleanup = (
      failure.run.result as Record<string, unknown> | null
    )?.cleanup as { outcome?: string; worktreeRemoved?: boolean } | undefined;
    assert.equal(failureCleanup?.outcome, "blocked");
    assert.equal(failureCleanup?.worktreeRemoved, false);
    assert(existsSync(join(runtime(run.id), "worktree")));
    assert.equal(
      (failure.run.result as Record<string, unknown> | null)?.worktreePreserved,
      true,
    );
    const manifest = readManifest(runtime(run.id));
    assert(manifest?.synced);
    assert.equal(manifest.phase, "failed");
    assert.equal(manifest.outcome?.status, "failed");
    return { run, originalCopy };
  }

  const missingLocal = await crashedRun((runId) => {
    unlinkSync(contextFile(runId));
  });
  assert(!existsSync(contextFile(missingLocal.run.id)));
  assert(
    (await detail(missingLocal.run.id)).run.error?.includes("context missing"),
  );
  const missingLocalEnvelope = await context(missingLocal.run.id);
  assert.equal(missingLocalEnvelope.available, true);
  assert.equal(missingLocalEnvelope.finalized, true);

  const tamperedLocal = await crashedRun((runId) => {
    writeFileSync(
      contextFile(runId),
      readFileSync(contextFile(runId), "utf8") + "tampered",
      { mode: 0o600 },
    );
  });
  assert(
    readFileSync(contextFile(tamperedLocal.run.id), "utf8").endsWith(
      "tampered",
    ),
  );
  assert(
    (await detail(tamperedLocal.run.id)).run.error?.includes("context corrupt"),
  );
  const tamperedLocalEnvelope = await context(tamperedLocal.run.id);
  assert.equal(tamperedLocalEnvelope.available, true);
  assert.equal(tamperedLocalEnvelope.finalized, true);

  const corruptArtifact = await crashedRun((runId) => {
    psql(
      `UPDATE artifacts SET content = content || ' ' WHERE run_id='${runId}' AND kind='run-context'`,
    );
  });
  assert.equal(
    readFileSync(contextFile(corruptArtifact.run.id), "utf8"),
    corruptArtifact.originalCopy,
  );
  const corruptArtifactDetail = await detail(corruptArtifact.run.id);
  assert(corruptArtifactDetail.run.error?.includes("context corrupt"));
  const corruptArtifactEnvelope = await context(corruptArtifact.run.id);
  assert.equal(corruptArtifactEnvelope.available, false);
  assert.equal(corruptArtifactEnvelope.reason, "corrupt");
  assert.equal(
    corruptArtifactDetail.events.filter(
      (event) => event.type === "context.finalized",
    ).length,
    0,
  );
  assert(
    corruptArtifactDetail.events.some(
      (event) =>
        event.type === "context.packaging_failed" &&
        event.data.reason === "corrupt",
    ),
  );
  assert.equal(
    (
      await fetch(
        `${url}/api/runs/${corruptArtifact.run.id}/artifacts/run-context`,
      )
    ).status,
    404,
  );

  const divergentArtifact = await crashedRun((runId) => {
    const otherRunId = crypto.randomUUID();
    psql(
      `UPDATE artifacts SET content = replace(content, '${runId}', '${otherRunId}'), checksum = encode(sha256(convert_to(replace(content, '${runId}', '${otherRunId}'),'UTF8')),'hex') WHERE run_id='${runId}' AND kind='run-context'`,
    );
  });
  assert.equal(
    readFileSync(contextFile(divergentArtifact.run.id), "utf8"),
    divergentArtifact.originalCopy,
  );
  const divergentArtifactDetail = await detail(divergentArtifact.run.id);
  assert(divergentArtifactDetail.run.error?.includes("context divergent"));
  const divergentArtifactEnvelope = await context(divergentArtifact.run.id);
  assert.equal(divergentArtifactEnvelope.available, false);
  assert.equal(divergentArtifactEnvelope.reason, "divergent");
  assert.equal(
    divergentArtifactDetail.events.filter(
      (event) => event.type === "context.finalized",
    ).length,
    0,
  );
  assert(
    divergentArtifactDetail.events.some(
      (event) =>
        event.type === "context.packaging_failed" &&
        event.data.reason === "divergent",
    ),
  );
  assert.equal(
    (
      await fetch(
        `${url}/api/runs/${divergentArtifact.run.id}/artifacts/run-context`,
      )
    ).status,
    404,
  );

  const unsupportedArtifact = await crashedRun((runId) => {
    psql(
      `UPDATE artifacts SET content = replace(content, '"version":1', '"version":2'), checksum = encode(sha256(convert_to(replace(content, '"version":1', '"version":2'),'UTF8')),'hex') WHERE run_id='${runId}' AND kind='run-context'`,
    );
  });
  assert.equal(
    readFileSync(contextFile(unsupportedArtifact.run.id), "utf8"),
    unsupportedArtifact.originalCopy,
  );
  const unsupportedArtifactDetail = await detail(unsupportedArtifact.run.id);
  assert(
    unsupportedArtifactDetail.run.error?.includes(
      "context unsupported-version",
    ),
  );
  const unsupportedArtifactEnvelope = await context(unsupportedArtifact.run.id);
  assert.equal(unsupportedArtifactEnvelope.available, false);
  assert.equal(unsupportedArtifactEnvelope.reason, "unsupported-version");
  assert(
    unsupportedArtifactDetail.events.some(
      (event) =>
        event.type === "context.packaging_failed" &&
        event.data.reason === "unsupported-version",
    ),
  );
  assert.equal(
    (
      await fetch(
        `${url}/api/runs/${unsupportedArtifact.run.id}/artifacts/run-context`,
      )
    ).status,
    404,
  );

  const missingArtifact = await crashedRun((runId) => {
    psql(
      `DELETE FROM artifacts WHERE run_id='${runId}' AND kind='run-context'`,
    );
  });
  assert.equal(
    readFileSync(contextFile(missingArtifact.run.id), "utf8"),
    missingArtifact.originalCopy,
  );
  const missingArtifactDetail = await detail(missingArtifact.run.id);
  assert(missingArtifactDetail.run.error?.includes("context missing"));
  const missingArtifactEnvelope = await context(missingArtifact.run.id);
  assert.equal(missingArtifactEnvelope.runId, missingArtifact.run.id);
  assert.equal(missingArtifactEnvelope.available, false);
  assert.equal(missingArtifactEnvelope.reason, "missing");
  assert.equal(
    missingArtifactDetail.artifacts.some(
      (artifact) => artifact.kind === "run-context",
    ),
    false,
  );
  assert.equal(
    missingArtifactDetail.events.filter(
      (event) => event.type === "context.packaged",
    ).length,
    1,
  );
  assert.equal(
    missingArtifactDetail.events.filter(
      (event) => event.type === "context.finalized",
    ).length,
    0,
  );
  assert(
    missingArtifactDetail.events.some(
      (event) =>
        event.type === "context.packaging_failed" &&
        event.data.reason === "missing",
    ),
  );
  assert.equal(
    (
      await fetch(
        `${url}/api/runs/${missingArtifact.run.id}/artifacts/run-context`,
      )
    ).status,
    404,
  );

  const raceRunsBefore = runCount();
  const raceBlocked = await create("capacity", "explore", 1e12);
  await status(raceBlocked.id, "blocked");
  const runsBeforeRace = runCount();
  const [raceRetryA, raceRetryB] = await Promise.all([
    client.post<RunView>(`/api/runs/${raceBlocked.id}/requeue`, {}),
    client.post<RunView>(`/api/runs/${raceBlocked.id}/requeue`, {}),
  ]);
  assert.equal(raceRetryA.id, raceRetryB.id);
  assert.equal(raceRetryA.previousRunId, raceBlocked.id);
  assert.equal(runCount(), runsBeforeRace + 1);
  await status(raceRetryA.id, "blocked");
  const raceRetryDetail = await detail(raceRetryA.id);
  assert.equal(
    raceRetryDetail.events.filter((event) => event.type === "run.retry").length,
    1,
  );

  const [raceRespondA, raceRespondB] = await Promise.all([
    client.post<RunView>(`/api/runs/${raceBlocked.id}/respond`, {
      response: "concurrent response",
    }),
    client.post<RunView>(`/api/runs/${raceBlocked.id}/respond`, {
      response: "concurrent response",
    }),
  ]);
  assert.equal(raceRespondA.id, raceRespondB.id);
  assert.equal(runCount(), runsBeforeRace + 2);
  await status(raceRespondA.id, "blocked");
  const raceRespondDetail = await detail(raceRespondA.id);
  assert.equal(
    raceRespondDetail.events.filter((event) => event.type === "run.responded")
      .length,
    1,
  );
  assert(raceRunsBefore < runsBeforeRace);

  const preUpdateBlocked = await create("capacity", "explore", 1e12);
  await status(preUpdateBlocked.id, "blocked");
  const preUpdateContext = await context(preUpdateBlocked.id);
  assert.equal(preUpdateContext.available, true);
  const successContextBeforeProjectChange = await context(success.id);
  assert.equal(successContextBeforeProjectChange.available, true);
  assert.equal(successContextBeforeProjectChange.finalized, true);

  await client.post("/api/projects", {
    id: "fixture",
    name: "fixture-renamed",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "release",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
    },
  });
  const blockedAfterProjectChange = await context(blocked.id);
  assert.equal(blockedAfterProjectChange.available, true);
  assert.equal(blockedAfterProjectChange.checksum, blockedContext.checksum);
  assert.equal(blockedAfterProjectChange.context?.project?.name, "fixture");
  const successAfterProjectChange = await context(success.id);
  assert.equal(successAfterProjectChange.available, true);
  assert.equal(
    successAfterProjectChange.checksum,
    successContextBeforeProjectChange.checksum,
  );
  assert.equal(successAfterProjectChange.context?.project?.baseBranch, "dev");
  assert.equal(
    successAfterProjectChange.context?.base?.ref,
    "refs/remotes/origin/dev",
  );
  const preUpdateContextAfter = await context(preUpdateBlocked.id);
  assert.equal(preUpdateContextAfter.available, true);
  const successorAfterProjectChange = await client.post<RunView>(
    `/api/runs/${preUpdateBlocked.id}/requeue`,
    {},
  );
  assert.equal(successorAfterProjectChange.previousRunId, preUpdateBlocked.id);
  await status(successorAfterProjectChange.id, "blocked");
  const successorProjectContext = await context(successorAfterProjectChange.id);
  assert.equal(successorProjectContext.available, true);
  assert.equal(
    successorProjectContext.context?.project?.name,
    "fixture-renamed",
  );
  assert.equal(successorProjectContext.context?.project?.baseBranch, "release");
  assert.equal(
    successorProjectContext.context?.previousRun?.runId,
    preUpdateBlocked.id,
  );
  assert.equal(
    successorProjectContext.context?.previousRun?.contextChecksum,
    preUpdateContext.checksum,
  );
  const oldBlockedStillContext = await context(blocked.id);
  assert.equal(oldBlockedStillContext.available, true);
  assert.equal(oldBlockedStillContext.checksum, blockedContext.checksum);

  assert.equal(
    execFileSync("git", ["-C", fixtureRepo, "rev-parse", "HEAD"], {
      encoding: "utf8",
    }).trim(),
    fixtureHeadBefore,
  );
  assert.equal(
    execFileSync("git", ["-C", fixtureRepo, "status", "--porcelain"], {
      encoding: "utf8",
    }),
    fixtureStatusBefore,
  );
  await client.post("/api/projects", {
    id: "fixture",
    name: "fixture",
    repoPath: fixtureRepo,
    gitRemote: "local",
    baseBranch: "dev",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => model + "#low"),
    },
  });

  await tamperContext(
    success.id,
    (context) => {
      context.delivery.state = "failed";
    },
    { updateEvents: true },
  );
  const tamperedFinalEnvelope = await context(success.id);
  assert.equal(tamperedFinalEnvelope.available, false);
  assert.equal(tamperedFinalEnvelope.reason, "divergent");
  assert.equal(
    (await fetch(`${url}/api/runs/${success.id}/artifacts/run-context`)).status,
    404,
  );
  const tamperedFinalCli = cli(["run", "context", success.id, "--json"]);
  assert.notEqual(tamperedFinalCli.status, 0);
  assert.equal(
    (JSON.parse(tamperedFinalCli.stdout) as ContextEnvelope).reason,
    "divergent",
  );
  assert(crashPreserved?.recovery);
  assert(existsSync(crashPreserved.recovery.path));
  assert(crashPreserved.recovery.checksum.length > 0);
  assert(crashPreserved.recovery.reason.includes("recovery"));
  // No local commits: HEAD stays at the base commit, so no history bundle.
  assert.equal(crashPreserved.recovery.head, crashManifest.baseCommit);
  assert.equal(crashPreserved.recovery.bundle, undefined);

  return { restorationProofJson };
}

export type CrashRecoveryFacts = Awaited<
  ReturnType<typeof verifyCrashRecovery>
>;
