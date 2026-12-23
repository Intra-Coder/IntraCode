import { CI_MINIMUM_SAMPLES, type CiReport } from "@software-factory/core";
import {
  type CiExperimentView,
  formatCiExperiment,
  formatCiReport,
  measurePipeline,
} from "../ci";
import { request } from "../client";
import { type CommandCall, stringFlag } from "../flags";
import { checkSkills, formatSkillUsage, type SkillUsageView } from "../skills";

export async function handleCiCommands({ command, action, flags }: CommandCall): Promise<number | null> {
  if (command === "skills") {
    const project = stringFlag(flags, "project");
    const usage = await request<SkillUsageView[]>(
      "GET",
      `/api/skills${project ? `?projectId=${encodeURIComponent(project)}` : ""}`,
    );
    console.log(
      flags.has("json")
        ? JSON.stringify(usage, null, 2)
        : usage.map(formatSkillUsage).join("\n") ||
            "Nenhum Run usou skills ainda.",
    );
    return 0;
  }

  if (command === "skill" && action === "check") {
    const reports = checkSkills(
      stringFlag(flags, "path") ?? ".",
      stringFlag(flags, "base"),
    );
    if (flags.has("json")) console.log(JSON.stringify(reports, null, 2));
    else
      for (const { id, version, errors } of reports)
        console.log(
          errors.length === 0
            ? `ok   ${id} ${version}`
            : `FAIL ${id}: ${errors.join("; ")}`,
        );
    return reports.some(({ errors }) => errors.length > 0) ? 1 : 0;
  }

  if (command === "ci" && action === "measure") {
    const pipeline = stringFlag(flags, "command");
    const runs = Number(stringFlag(flags, "runs") ?? CI_MINIMUM_SAMPLES);
    if (!pipeline) throw new Error("ci measure requires --command");
    if (!Number.isSafeInteger(runs) || runs < 1)
      throw new Error("--runs must be a positive integer");
    console.log(JSON.stringify(measurePipeline(pipeline, runs), null, 2));
    return 0;
  }

  if (command === "ci" && (action === "list" || action === "report")) {
    const project = stringFlag(flags, "project");
    const workflow = stringFlag(flags, "pipeline");
    const params = new URLSearchParams(project ? { projectId: project } : {});
    if (action === "list") {
      const experiments = await request<CiExperimentView[]>(
        "GET",
        `/api/ci/experiments?${params}`,
      );
      console.log(
        flags.has("json")
          ? JSON.stringify(experiments, null, 2)
          : experiments.map(formatCiExperiment).join("\n") ||
              "Nenhum experimento ainda.",
      );
      return 0;
    }
    if (!project || !workflow)
      throw new Error("ci report requires --project and --pipeline");
    params.set("workflow", workflow);
    const branch = stringFlag(flags, "ref");
    if (branch) params.set("branch", branch);
    const report = await request<CiReport>("GET", `/api/ci/report?${params}`);
    console.log(
      flags.has("json")
        ? JSON.stringify(report, null, 2)
        : formatCiReport(report),
    );
    return 0;
  }

  return null;
}
