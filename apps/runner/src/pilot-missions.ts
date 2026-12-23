import assert from "node:assert/strict";
import { join } from "node:path";
import {
  claim,
  cli,
  client,
  create,
  detail,
  ensureHealthyRunner,
  type MissionView,
  models,
  postStatus,
  psqlValue,
  root,
  type RunDetail,
  type RunView,
  setStatus,
  status,
} from "./pilot-harness";

interface MissionDetailView extends MissionView {
  runs: RunView[];
}

export async function verifyMissionGrouping(): Promise<void> {
  await client.post("/api/projects", {
    id: "fixture-mission",
    name: "fixture-mission",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["mission-profile"],
      maxConcurrentRuns: 4,
    },
  });
  await client.post("/api/projects", {
    id: "fixture-mission-other",
    name: "fixture-mission-other",
    repoPath: join(root, "repo"),
    gitRemote: "local",
    policy: {
      autonomy: 0,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["mission-profile"],
      maxConcurrentRuns: 1,
    },
  });
  await ensureHealthyRunner("mission-runner", {
    profile: "mission-profile",
    host: "mission-host",
    tasks: ["explore"],
    reconciled: true,
  });
  const runCount = () => Number(psqlValue("SELECT count(*) FROM runs"));
  const cancelRun = async (runId: string) => {
    const claimed = await claim("mission-runner");
    assert.equal(claimed?.id, runId);
    await setStatus(runId, "mission-runner", "cancelled");
    await status(runId, "cancelled");
  };

  const missionId = "mission-76";
  const missionScope = {
    ticketRef: "Intra-Coder/IntraCode#76",
    objective: "group mission runs",
  };
  const createdCli = JSON.parse(
    cli(
      "mission",
      "create",
      "--id",
      missionId,
      "--name",
      "Mission 76",
      "--project",
      "fixture-mission",
      "--scope",
      JSON.stringify(missionScope),
      "--json",
    ),
  ) as MissionView;
  assert.equal(createdCli.id, missionId);
  assert.equal(createdCli.projectId, "fixture-mission");
  assert.equal(createdCli.name, "Mission 76");
  assert.deepEqual(createdCli.scope, missionScope);
  assert.equal(typeof createdCli.createdAt, "string");
  assert.equal(
    psqlValue(
      "SELECT scope->>'ticketRef' FROM missions WHERE id = 'mission-76'",
    ),
    "Intra-Coder/IntraCode#76",
  );

  const secondMission = await client.post<MissionView>("/api/missions", {
    id: "mission-76-b",
    projectId: "fixture-mission",
    name: "Mission 76 B",
    scope: {
      ticketRef: "Intra-Coder/IntraCode#76",
      component: "budget",
    },
  });
  assert.equal(secondMission.id, "mission-76-b");
  const otherProjectMission = await client.post<MissionView>("/api/missions", {
    id: "mission-76-other",
    projectId: "fixture-mission-other",
    name: "Other Mission",
  });
  assert.equal(otherProjectMission.projectId, "fixture-mission-other");

  const duplicateMission = await postStatus("/api/missions", {
    id: missionId,
    projectId: "fixture-mission",
    name: "Duplicate",
  });
  assert.equal(duplicateMission.status, 409);
  assert.equal(duplicateMission.body.error, "mission already exists");
  const missingProjectMission = await postStatus("/api/missions", {
    id: "mission-missing-project",
    projectId: "missing",
    name: "Missing",
  });
  assert.equal(missingProjectMission.status, 400);
  assert.equal(missingProjectMission.body.error, "project not found");
  const missionSecret = "mission-secret-token-value-123456";
  const secretMission = await postStatus("/api/missions", {
    projectId: "fixture-mission",
    name: "Secret",
    scope: { credential: `api_key=${missionSecret}` },
  });
  assert.equal(secretMission.status, 400);
  assert(String(secretMission.body.error).includes("secrets"));
  assert(!JSON.stringify(secretMission.body).includes(missionSecret));

  const missionListCli = JSON.parse(cli("missions", "--json")) as MissionView[];
  assert(missionListCli.some((mission) => mission.id === missionId));
  assert(!missionListCli.some((mission) => mission.name === "Secret"));
  const missionListText = cli("missions");
  assert(missionListText.includes(missionId));
  assert(missionListText.includes("Mission 76"));
  const missionListFiltered = JSON.parse(
    cli("missions", "--project", "fixture-mission", "--json"),
  ) as MissionView[];
  assert(
    missionListFiltered.every(
      (mission) => mission.projectId === "fixture-mission",
    ),
  );
  assert(missionListFiltered.some((mission) => mission.id === missionId));
  const missionShowBefore = JSON.parse(
    cli("mission", "show", missionId, "--json"),
  ) as MissionDetailView;
  assert.equal(missionShowBefore.runs.length, 0);
  const missionShowBeforeText = cli("mission", "show", missionId);
  assert(missionShowBeforeText.includes("name:       Mission 76"));
  assert(missionShowBeforeText.includes("Runs (0):"));
  const missionEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=mission.created&limit=100");
  const missionCreatedEvent = missionEvents.find(
    (event) => event.data.missionId === missionId,
  );
  assert(missionCreatedEvent);
  assert.equal(missionCreatedEvent.data.projectId, "fixture-mission");
  assert.equal(missionCreatedEvent.data.name, "Mission 76");
  assert.deepEqual(missionCreatedEvent.data.scopeKeys, [
    "objective",
    "ticketRef",
  ]);
  assert(!JSON.stringify(missionCreatedEvent).includes(missionSecret));

  const promptSecret = "MISSION_SECRET_PROMPT_76";
  const missionRun = await create("MISSION-76", "explore", 1, {
    projectId: "fixture-mission",
    prompt: promptSecret,
    missionId,
  });
  assert.equal(missionRun.missionId, missionId);
  const missionClaim = await claim("mission-runner");
  assert.equal(missionClaim?.id, missionRun.id);
  assert.equal(missionClaim?.missionId, missionId);
  await setStatus(missionRun.id, "mission-runner", "blocked");
  await status(missionRun.id, "blocked");
  const missionRunDetail = await detail(missionRun.id);
  assert.equal(missionRunDetail.run.missionId, missionId);
  assert.equal(missionRunDetail.mission?.id, missionId);
  assert.equal(missionRunDetail.mission?.name, "Mission 76");
  assert.equal(missionRunDetail.mission?.projectId, "fixture-mission");
  assert(
    missionRunDetail.events.some(
      (event) =>
        event.type === "run.created" && event.data.missionId === missionId,
    ),
  );
  const missionLinked = missionRunDetail.events.filter(
    (event) => event.type === "run.mission-linked",
  );
  assert.equal(missionLinked.length, 1);
  assert.equal(missionLinked[0]!.data.source, "create");
  assert.equal(missionLinked[0]!.data.missionId, missionId);
  assert(!JSON.stringify(missionRunDetail.events).includes(promptSecret));
  assert.equal(
    psqlValue(`SELECT mission_id FROM runs WHERE id = '${missionRun.id}'`),
    missionId,
  );
  const missionRunCliShow = cli("run", "show", missionRun.id);
  assert(missionRunCliShow.includes(`mission:    ${missionId} — Mission 76`));
  const missionRunCliJson = JSON.parse(
    cli("run", "show", missionRun.id, "--json"),
  ) as RunDetail;
  assert.equal(missionRunCliJson.run.missionId, missionId);
  assert.equal(missionRunCliJson.mission?.id, missionId);

  const cliClearRun = await create("MISSION-76-CLI-CLEAR", "explore", 1, {
    projectId: "fixture-mission",
    prompt: "cli clear mission prompt",
    missionId,
  });
  const cliClearClaim = await claim("mission-runner");
  assert.equal(cliClearClaim?.id, cliClearRun.id);
  await setStatus(cliClearRun.id, "mission-runner", "blocked");
  await status(cliClearRun.id, "blocked");
  const cliClearOutput = cli("run", "retry", cliClearRun.id, "--clear-mission");
  const cliClearId = /run:\s+([a-f0-9-]{36})/.exec(cliClearOutput)?.[1];
  assert(cliClearId);
  const cliClearDetail = await detail(cliClearId);
  assert.equal(cliClearDetail.run.missionId, null);
  assert.equal(cliClearDetail.mission, null);
  assert(
    !cliClearDetail.events.some((event) => event.type === "run.mission-linked"),
  );
  assert.equal(
    cliClearDetail.events.find((event) => event.type === "run.retry")?.data
      ?.missionId,
    undefined,
  );
  await cancelRun(cliClearId);

  const expectedMissionRunIds = [missionRun.id, cliClearRun.id].sort();
  const missionDetail = await client.get<MissionDetailView>(
    `/api/missions/${missionId}`,
  );
  assert(missionDetail.runs.some((run) => run.id === missionRun.id));
  assert(missionDetail.runs.some((run) => run.id === cliClearRun.id));
  assert(!missionDetail.runs.some((run) => run.id === cliClearId));
  const filteredMissionRuns = await client.get<RunView[]>(
    `/api/runs?missionId=${missionId}`,
  );
  assert.deepEqual(
    filteredMissionRuns.map((run) => run.id).sort(),
    expectedMissionRunIds,
  );
  assert(!filteredMissionRuns.some((run) => run.id === cliClearId));
  const runsCli = cli("runs", "--mission", missionId);
  assert(runsCli.includes(missionRun.id));
  assert(runsCli.includes(cliClearRun.id));
  assert(!runsCli.includes(cliClearId));
  assert(runsCli.includes(`mission:${missionId}`));
  const missionRunsCli = cli("mission", "runs", missionId);
  assert(missionRunsCli.includes(missionRun.id));
  assert(missionRunsCli.includes(cliClearRun.id));
  assert(!missionRunsCli.includes(cliClearId));
  const missionRunsCliJson = JSON.parse(
    cli("mission", "runs", missionId, "--json"),
  ) as RunView[];
  assert.deepEqual(
    missionRunsCliJson.map((run) => run.id).sort(),
    expectedMissionRunIds,
  );
  assert(!missionRunsCliJson.some((run) => run.id === cliClearId));
  const missionShowAfter = JSON.parse(
    cli("mission", "show", missionId, "--json"),
  ) as MissionDetailView;
  assert(missionShowAfter.runs.some((run) => run.id === missionRun.id));
  assert(missionShowAfter.runs.some((run) => run.id === cliClearRun.id));
  assert(!missionShowAfter.runs.some((run) => run.id === cliClearId));

  const beforeInvalid = runCount();
  const invalidCreate = await postStatus("/api/runs", {
    projectId: "fixture-mission",
    task: "explore",
    ticketRef: "MISSION-76-INVALID",
    prompt: "invalid mission link",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    missionId: "mission-missing",
  });
  assert.equal(invalidCreate.status, 400);
  assert.equal(invalidCreate.body.error, "mission not found");
  assert.equal(runCount(), beforeInvalid);
  const wrongProjectCreate = await postStatus("/api/runs", {
    projectId: "fixture-mission",
    task: "explore",
    ticketRef: "MISSION-76-WRONG-PROJECT",
    prompt: "wrong project mission link",
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    missionId: "mission-76-other",
  });
  assert.equal(wrongProjectCreate.status, 400);
  assert.equal(
    wrongProjectCreate.body.error,
    "mission belongs to another project",
  );
  assert.equal(runCount(), beforeInvalid);
  const invalidRetry = await postStatus(`/api/runs/${missionRun.id}/requeue`, {
    missionId: "mission-missing",
  });
  assert.equal(invalidRetry.status, 400);
  assert.equal(invalidRetry.body.error, "mission not found");
  assert.equal(runCount(), beforeInvalid);
  const wrongProjectRetry = await postStatus(
    `/api/runs/${missionRun.id}/requeue`,
    { missionId: "mission-76-other" },
  );
  assert.equal(wrongProjectRetry.status, 400);
  assert.equal(
    wrongProjectRetry.body.error,
    "mission belongs to another project",
  );
  assert.equal(runCount(), beforeInvalid);

  const overrideRun = await create("MISSION-76-OVERRIDE", "explore", 1, {
    projectId: "fixture-mission",
    prompt: "override mission prompt secret",
    missionId,
  });
  const overrideClaim = await claim("mission-runner");
  assert.equal(overrideClaim?.id, overrideRun.id);
  await setStatus(overrideRun.id, "mission-runner", "blocked");
  await status(overrideRun.id, "blocked");
  const overriddenRetry = await client.post<RunView>(
    `/api/runs/${overrideRun.id}/requeue`,
    { missionId: "mission-76-b" },
  );
  assert.equal(overriddenRetry.missionId, "mission-76-b");
  assert.equal(overriddenRetry.previousRunId, overrideRun.id);
  const overriddenDetail = await detail(overriddenRetry.id);
  assert.equal(overriddenDetail.mission?.id, "mission-76-b");
  assert(
    overriddenDetail.events.some(
      (event) =>
        event.type === "run.mission-linked" &&
        event.data.missionId === "mission-76-b" &&
        event.data.source === "retry",
    ),
  );
  await cancelRun(overriddenRetry.id);

  const unlinkedRun = await create("MISSION-76-UNLINKED", "explore", 1, {
    projectId: "fixture-mission",
    prompt: "unlinked mission prompt",
  });
  assert.equal(unlinkedRun.missionId, null);
  const unlinkedClaim = await claim("mission-runner");
  assert.equal(unlinkedClaim?.id, unlinkedRun.id);
  await setStatus(unlinkedRun.id, "mission-runner", "blocked");
  await status(unlinkedRun.id, "blocked");
  const unlinkedDetail = await detail(unlinkedRun.id);
  assert.equal(unlinkedDetail.run.missionId, null);
  assert.equal(unlinkedDetail.mission, null);
  assert(
    !unlinkedDetail.events.some((event) => event.type === "run.mission-linked"),
  );
  const linkedRetry = await client.post<RunView>(
    `/api/runs/${unlinkedRun.id}/requeue`,
    { missionId },
  );
  assert.equal(linkedRetry.missionId, missionId);
  const linkedRetryDetail = await detail(linkedRetry.id);
  assert(
    linkedRetryDetail.events.some(
      (event) =>
        event.type === "run.mission-linked" &&
        event.data.missionId === missionId &&
        event.data.source === "retry" &&
        event.data.previousRunId === unlinkedRun.id,
    ),
  );
  await cancelRun(linkedRetry.id);
  const plainParent = await create("MISSION-76-UNLINKED-PLAIN", "explore", 1, {
    projectId: "fixture-mission",
    prompt: "unlinked plain retry prompt",
  });
  const plainParentClaim = await claim("mission-runner");
  assert.equal(plainParentClaim?.id, plainParent.id);
  await setStatus(plainParent.id, "mission-runner", "blocked");
  await status(plainParent.id, "blocked");
  const plainRetry = await client.post<RunView>(
    `/api/runs/${plainParent.id}/requeue`,
    {},
  );
  assert.equal(plainRetry.missionId, null);
  const plainRetryDetail = await detail(plainRetry.id);
  assert(
    !plainRetryDetail.events.some(
      (event) => event.type === "run.mission-linked",
    ),
  );
  assert.deepEqual(
    plainRetryDetail.events.find((event) => event.type === "run.retry")?.data,
    { previousRunId: plainParent.id, kind: "retry" },
  );
  await cancelRun(plainRetry.id);

  const responded = await client.post<RunView>(
    `/api/runs/${missionRun.id}/respond`,
    { response: "continue mission work" },
  );
  assert.equal(responded.missionId, missionId);
  const respondedDetail = await detail(responded.id);
  assert(
    respondedDetail.events.some(
      (event) =>
        event.type === "run.mission-linked" &&
        event.data.missionId === missionId &&
        event.data.source === "human-response" &&
        event.data.previousRunId === missionRun.id,
    ),
  );
  assert(!JSON.stringify(respondedDetail.events).includes(promptSecret));
  await cancelRun(responded.id);

  const inheritedRetry = await client.post<RunView>(
    `/api/runs/${missionRun.id}/requeue`,
    {},
  );
  assert.equal(inheritedRetry.missionId, missionId);
  assert.equal(inheritedRetry.previousRunId, missionRun.id);
  const inheritedDetail = await detail(inheritedRetry.id);
  assert(
    inheritedDetail.events.some(
      (event) =>
        event.type === "run.mission-linked" &&
        event.data.missionId === missionId &&
        event.data.source === "retry" &&
        event.data.previousRunId === missionRun.id,
    ),
  );
  const inheritedRetryEvent = inheritedDetail.events.find(
    (event) => event.type === "run.retry",
  );
  assert.equal(inheritedRetryEvent?.data.missionId, missionId);
  assert(!JSON.stringify(inheritedDetail.events).includes(promptSecret));
  await cancelRun(inheritedRetry.id);

  const cliCreateOutput = cli(
    "run",
    "create",
    "--project",
    "fixture-mission",
    "--task",
    "explore",
    "--ticket",
    "MISSION-76-CLI",
    "--prompt",
    "mission cli prompt secret",
    "--model-tier",
    "economy",
    "--disk-mb",
    "1",
    "--memory-mb",
    "1",
    "--cpu-cores",
    "0.1",
    "--mission",
    "mission-76-b",
  );
  assert(cliCreateOutput.includes("mission:    mission-76-b"));
  const cliCreatedRun = await claim("mission-runner");
  assert(cliCreatedRun);
  assert.equal(cliCreatedRun.missionId, "mission-76-b");
  await setStatus(cliCreatedRun.id, "mission-runner", "blocked");
  await status(cliCreatedRun.id, "blocked");
  const cliRetryOutput = cli(
    "run",
    "retry",
    cliCreatedRun.id,
    "--mission",
    missionId,
  );
  assert(cliRetryOutput.includes(`mission:    ${missionId}`));
  const cliRetriedRuns = await client.get<RunView[]>(
    `/api/runs?missionId=${missionId}`,
  );
  const cliRetried = cliRetriedRuns.find(
    (run) => run.previousRunId === cliCreatedRun.id,
  );
  assert(cliRetried);
  assert.equal(cliRetried.missionId, missionId);
  await cancelRun(cliRetried.id);

  const missionDetailAfter = await client.get<MissionDetailView>(
    `/api/missions/${missionId}`,
  );
  assert(missionDetailAfter.runs.every((run) => run.missionId === missionId));
  assert(missionDetailAfter.runs.some((run) => run.id === missionRun.id));
  assert(missionDetailAfter.runs.some((run) => run.id === linkedRetry.id));
  const finalFiltered = await client.get<RunView[]>(
    `/api/runs?missionId=${missionId}`,
  );
  assert(finalFiltered.length >= 4);
  assert(finalFiltered.every((run) => run.missionId === missionId));
  assert(!finalFiltered.some((run) => run.id === unlinkedRun.id));
  const missionLinkedEvents = await client.get<
    Array<{ type: string; data: Record<string, unknown> }>
  >("/api/events?type=run.mission-linked&limit=1000");
  assert(
    missionLinkedEvents.some(
      (event) =>
        event.data.missionId === missionId && event.data.source === "create",
    ),
  );
  assert(!JSON.stringify(missionLinkedEvents).includes(promptSecret));
  assert(!JSON.stringify(missionLinkedEvents).includes(missionSecret));
}
