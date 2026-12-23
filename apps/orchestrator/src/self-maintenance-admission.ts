import { realpathSync } from "node:fs";
import path from "node:path";
import {
  evaluateSelfMaintenanceAdmission,
  type SelfMaintenanceAdmissionReason,
} from "@software-factory/core";
import type { FactoryStore, ProjectRecord } from "@software-factory/store";

const CODE_ROOT = path.resolve(import.meta.dir, "../../..");

function samePlace(left: string, right: string): boolean {
  try {
    return realpathSync(left) === realpathSync(right);
  } catch {
    // The checkout of a project may exist only on the Runner's host.
    return false;
  }
}

/** Why a Run of this project may not start on this IntraCode, if any. */
export async function selfMaintenanceAdmission(
  store: FactoryStore,
  project: ProjectRecord,
): Promise<SelfMaintenanceAdmissionReason[]> {
  const budgets =
    typeof store.listBudgets === "function"
      ? await store.listBudgets({ scope: "project", scopeId: project.id })
      : [];
  return evaluateSelfMaintenanceAdmission({
    project,
    projectBudgetUsd: budgets[0]?.limitUsd ?? null,
    runsFromCheckout: samePlace(project.repoPath, CODE_ROOT),
  });
}
