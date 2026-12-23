import { request } from "../client";
import {
  type CommandCall,
  numberFlag,
  optionalNumberFlag,
  parseLevelMap,
  parseTaskMap,
  stringFlag,
} from "../flags";
import { printMission, printRunLine } from "../print";
import { skillRulesFrom } from "../skills";
import type { MissionDetailView, MissionView, RunView } from "../views";

export async function handleProjectCommands({ command, action, explicitId, flags }: CommandCall): Promise<number | null> {
  if (command === "projects" || (command === "project" && action === "list")) {
    const projects = await request<Array<Record<string, unknown>>>(
      "GET",
      "/api/projects",
    );
    console.log(JSON.stringify(projects, null, 2));
    return 0;
  }

  if (command === "project" && action === "add") {
    const id = stringFlag(flags, "id");
    const name = stringFlag(flags, "name");
    const repoPath = stringFlag(flags, "repo-path");
    const gitRemote = stringFlag(flags, "remote");
    if (!id || !name || !repoPath || !gitRemote) {
      throw new Error(
        "project add requires --id, --name, --repo-path and --remote",
      );
    }
    const models = stringFlag(flags, "allowed-models");
    if (!models)
      throw new Error("--allowed-models provider/model#effort required");
    const githubRepository = stringFlag(flags, "github-repo");
    const decompositionMode = stringFlag(flags, "github-decomposition");
    if (
      decompositionMode &&
      !["none", "comment", "sub-issues"].includes(decompositionMode)
    )
      throw new Error(
        "--github-decomposition must be none, comment or sub-issues",
      );
    const labelMap = parseTaskMap(
      stringFlag(flags, "github-labels"),
      "github-labels",
    );
    const commandMap = parseTaskMap(
      stringFlag(flags, "github-commands"),
      "github-commands",
    );
    if (
      (Object.keys(labelMap).length || Object.keys(commandMap).length) &&
      !githubRepository
    )
      throw new Error("--github-repo is required for GitHub triggers");
    const github = githubRepository
      ? {
          repository: githubRepository,
          allowedLabels: Object.keys(labelMap),
          allowedCommands: Object.keys(commandMap),
          authorizedAuthors: (stringFlag(flags, "github-authors") ?? "")
            .split(",")
            .map((login) => login.trim())
            .filter(Boolean),
          taskMapping: { ...labelMap, ...commandMap },
          publishDecomposition: decompositionMode ?? "none",
        }
      : undefined;
    const policy: Record<string, unknown> = {
      autonomy: numberFlag(flags, "autonomy", 2),
      allowedModels: models.split(","),
      maxAttempts: numberFlag(flags, "max-attempts", 2),
    };
    for (const [flag, key] of [
      ["forbidden-providers", "forbiddenProviders"],
      ["forbidden-models", "forbiddenModels"],
      ["allowed-harnesses", "allowedHarnesses"],
      ["forbidden-harnesses", "forbiddenHarnesses"],
      ["allowed-permissions", "allowedPermissions"],
      ["denied-permissions", "deniedPermissions"],
    ] as const) {
      const raw = stringFlag(flags, flag);
      if (raw === undefined) continue;
      policy[key] = raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    for (const [flag, key] of [
      ["privacy", "privacy"],
      ["min-quality", "minQuality"],
    ] as const) {
      const raw = stringFlag(flags, flag);
      if (raw !== undefined) policy[key] = raw.trim();
    }
    const allowedEfforts = stringFlag(flags, "allowed-efforts");
    if (allowedEfforts !== undefined) {
      policy.allowedEfforts = allowedEfforts
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    const maxAttemptCostUsd = optionalNumberFlag(
      flags,
      "max-attempt-cost-usd",
    );
    if (maxAttemptCostUsd !== undefined)
      policy.maxAttemptCostUsd = maxAttemptCostUsd;
    if (flags.has("allow-force-push")) policy.allowForcePush = true;
    const skills = stringFlag(flags, "skills");
    if (skills) policy.skills = skillRulesFrom(skills);
    const selfMaintenanceRepositories = stringFlag(
      flags,
      "self-maintenance-repo",
    );
    if (flags.has("self-maintenance") || selfMaintenanceRepositories) {
      policy.selfMaintenance = {
        enabled: flags.has("self-maintenance"),
        ...(selfMaintenanceRepositories
          ? {
              repositories: selfMaintenanceRepositories
                .split(",")
                .map((item) => item.trim())
                .filter(Boolean),
            }
          : {}),
      };
    }
    const ttlMs = optionalNumberFlag(flags, "resource-ttl-ms");
    if (ttlMs !== undefined) policy.sharedResourceTtlMs = ttlMs;
    const ttlByScope: Record<string, number> = {};
    for (const [scope, flag] of [
      ["host", "host-resource-ttl-ms"],
      ["project", "project-resource-ttl-ms"],
      ["global", "global-resource-ttl-ms"],
    ] as const) {
      const value = optionalNumberFlag(flags, flag);
      if (value !== undefined) ttlByScope[scope] = value;
    }
    if (Object.keys(ttlByScope).length)
      policy.sharedResourceTtlByScopeMs = ttlByScope;
    const capacityReservationTtlMs = optionalNumberFlag(
      flags,
      "capacity-reservation-ttl-ms",
    );
    if (capacityReservationTtlMs !== undefined)
      policy.capacityReservationTtlMs = capacityReservationTtlMs;
    const maxConcurrentRuns = optionalNumberFlag(flags, "max-concurrent-runs");
    if (maxConcurrentRuns !== undefined)
      policy.maxConcurrentRuns = maxConcurrentRuns;
    const maxReworkAttempts = optionalNumberFlag(
      flags,
      "max-rework-attempts",
    );
    if (maxReworkAttempts !== undefined)
      policy.maxReworkAttempts = maxReworkAttempts;
    const retentionTtl: Record<string, number> = {};
    for (const [flag, kind] of [
      ["artifact-ttl-seconds", "artifact"],
      ["recovery-copy-ttl-seconds", "recovery-copy"],
      ["run-result-ttl-seconds", "run-result"],
      ["recovery-area-ttl-seconds", "recovery-area"],
    ] as const) {
      const value = optionalNumberFlag(flags, flag);
      if (value === undefined) continue;
      if (value < 0) throw new Error(`--${flag} must be non-negative`);
      retentionTtl[kind] = value;
    }
    if (Object.keys(retentionTtl).length > 0)
      policy.retention = { ttlSeconds: retentionTtl };
    for (const [flag, key] of [
      ["allowed-runner-kinds", "allowedRunnerKinds"],
      ["allowed-runner-profiles", "allowedRunnerProfiles"],
      ["preferred-runner-profiles", "preferredRunnerProfiles"],
    ] as const) {
      const raw = stringFlag(flags, flag);
      if (raw === undefined) continue;
      policy[key] = raw
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    }
    const maxReassignments = optionalNumberFlag(flags, "max-reassignments");
    if (flags.has("reassign-orphan-runs") || maxReassignments !== undefined) {
      policy.reassignment = {
        enabled: true,
        ...(maxReassignments !== undefined ? { maxReassignments } : {}),
      };
    }
    const reviewQueueThreshold = optionalNumberFlag(
      flags,
      "review-queue-threshold",
    );
    if (reviewQueueThreshold !== undefined)
      policy.reviewQueueThreshold = reviewQueueThreshold;
    const implementationPauseMode = stringFlag(
      flags,
      "implementation-pause-mode",
    );
    if (implementationPauseMode !== undefined)
      policy.implementationPauseMode = implementationPauseMode;
    const autonomyByBranch = parseLevelMap(
      stringFlag(flags, "autonomy-by-branch"),
      "autonomy-by-branch",
    );
    if (autonomyByBranch !== undefined)
      policy.autonomyByBranch = autonomyByBranch;
    const autonomyByChangeNature = parseLevelMap(
      stringFlag(flags, "autonomy-by-change-nature"),
      "autonomy-by-change-nature",
    );
    if (autonomyByChangeNature !== undefined)
      policy.autonomyByChangeNature = autonomyByChangeNature;
    const allowedBranches = stringFlag(flags, "allowed-branches");
    if (allowedBranches !== undefined)
      policy.allowedBranches = allowedBranches
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    const allowedEnvironments = stringFlag(flags, "allowed-environments");
    if (allowedEnvironments !== undefined)
      policy.allowedEnvironments = allowedEnvironments
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    const allowedChangeNatures = stringFlag(
      flags,
      "allowed-change-natures",
    );
    if (allowedChangeNatures !== undefined)
      policy.allowedChangeNatures = allowedChangeNatures
        .split(",")
        .map((item) => item.trim())
        .filter(Boolean);
    const project = await request<Record<string, unknown>>(
      "POST",
      "/api/projects",
      {
        id,
        name,
        repoPath,
        gitRemote,
        baseBranch: stringFlag(flags, "base-branch") ?? "dev",
        policy,
        ...(github ? { github } : {}),
      },
    );
    console.log(JSON.stringify(project, null, 2));
    return 0;
  }

  if (command === "mission" && action === "create") {
    const project = stringFlag(flags, "project");
    const name = stringFlag(flags, "name");
    if (!project || !name) {
      throw new Error("mission create requires --name and --project");
    }
    const id = stringFlag(flags, "id");
    if (flags.has("id") && !id) {
      throw new Error("--id requires MISSION_ID");
    }
    let scope: Record<string, unknown> | undefined;
    if (flags.has("scope")) {
      const rawScope = stringFlag(flags, "scope");
      if (rawScope === undefined) {
        throw new Error("--scope requires a JSON object");
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawScope);
      } catch {
        throw new Error("--scope must be valid JSON");
      }
      if (
        typeof parsed !== "object" ||
        parsed === null ||
        Array.isArray(parsed)
      ) {
        throw new Error("--scope must be a JSON object");
      }
      scope = parsed as Record<string, unknown>;
    }
    const mission = await request<MissionView>(
      "POST",
      "/api/missions",
      {
        ...(id ? { id } : {}),
        projectId: project,
        name,
        ...(scope !== undefined ? { scope } : {}),
      },
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(mission, null, 2));
    } else {
      console.log(
        `Mission ${mission.id} · ${mission.name} · projeto ${mission.projectId} · escopo ${JSON.stringify(mission.scope)}`,
      );
    }
    return 0;
  }

  if (command === "missions" || (command === "mission" && action === "list")) {
    const project = stringFlag(flags, "project");
    const query = project
      ? `?projectId=${encodeURIComponent(project)}`
      : "";
    const missions = await request<MissionView[]>(
      "GET",
      `/api/missions${query}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(missions, null, 2));
    } else if (!missions.length) {
      console.log("Nenhuma missão ainda.");
    } else {
      for (const mission of missions) {
        console.log(
          `${mission.id}  ${mission.name}  projeto:${mission.projectId}  escopo:${JSON.stringify(mission.scope)}`,
        );
      }
    }
    return 0;
  }

  if (command === "mission" && action === "show") {
    const missionId = explicitId ?? stringFlag(flags, "id");
    if (!missionId) throw new Error("mission show requires MISSION_ID");
    const mission = await request<MissionDetailView>(
      "GET",
      `/api/missions/${encodeURIComponent(missionId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(mission, null, 2));
    } else {
      printMission(mission);
    }
    return 0;
  }

  if (command === "mission" && action === "runs") {
    const missionId = explicitId ?? stringFlag(flags, "id");
    if (!missionId) throw new Error("mission runs requires MISSION_ID");
    const runs = await request<RunView[]>(
      "GET",
      `/api/runs?missionId=${encodeURIComponent(missionId)}`,
    );
    if (flags.has("json")) {
      console.log(JSON.stringify(runs, null, 2));
    } else if (!runs.length) {
      console.log("Nenhum Run nessa missão ainda.");
    } else {
      for (const run of runs) printRunLine(run);
    }
    return 0;
  }

  return null;
}
