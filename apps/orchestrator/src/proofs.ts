import { spawnSync } from "node:child_process";
import {
  evaluateProofReadiness,
  isGitCommitSha,
  isPlainObject,
  type CurrentProjectBase,
  type ProofReadinessDecision,
  type ProofReadinessMode,
  type ProofReadinessProof,
  type ProofReviewFacts,
  type ProofValidationFacts,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProjectRecord,
  ProofRecord,
  RunRecord,
} from "@software-factory/store";

export interface ObservedProjectBase {
  ref: string;
  commit: string;
}

export type ProjectBaseObserver = (
  project: ProjectRecord,
) => Promise<ObservedProjectBase | null>;

export interface EvaluationProofSource {
  id?: string;
  kind: ProofReadinessProof["kind"];
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  validity?: ProofReadinessProof["validity"];
  staleReason?: ProofReadinessProof["staleReason"];
}

export function projectBaseRefForBranch(baseBranch: string): string {
  return `refs/remotes/origin/${baseBranch}`;
}

export function parseLsRemoteCommit(
  output: string,
  branchRef: string,
): string | null {
  for (const line of output.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    if (ref === branchRef && isGitCommitSha(sha)) return sha;
  }
  return null;
}

/**
 * Reads the project's base branch from its configured remote without touching
 * the consumer checkout. Falls back to the project clone's remote-tracking ref
 * for local fixtures (`gitRemote: "local"` or absent).
 */
export async function observeProjectBaseFromGit(
  project: ProjectRecord,
): Promise<ObservedProjectBase | null> {
  const ref = projectBaseRefForBranch(project.baseBranch);
  const branchRef = `refs/heads/${project.baseBranch}`;
  const remote = typeof project.gitRemote === "string" ? project.gitRemote.trim() : "";
  if (remote && remote !== "local") {
    const result = spawnSync("git", ["ls-remote", remote, branchRef], {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    });
    const commit =
      result.status === 0 && typeof result.stdout === "string"
        ? parseLsRemoteCommit(result.stdout, branchRef)
        : null;
    return commit ? { ref, commit } : null;
  }
  if (!project.repoPath) return null;
  const result = spawnSync(
    "git",
    ["-C", project.repoPath, "rev-parse", "--verify", ref],
    {
      encoding: "utf8",
      timeout: 5000,
      stdio: ["ignore", "pipe", "ignore"],
    },
  );
  const value =
    result.status === 0 && typeof result.stdout === "string"
      ? result.stdout.trim()
      : "";
  return isGitCommitSha(value) ? { ref, commit: value } : null;
}

export async function monitorAllProjectBases(
  store: FactoryStore,
  observeBase: ProjectBaseObserver = observeProjectBaseFromGit,
): Promise<void> {
  if (
    typeof store.observeProjectBase !== "function" ||
    typeof store.listProjects !== "function"
  )
    return;
  let projects: ProjectRecord[];
  try {
    projects = await store.listProjects();
  } catch {
    return;
  }
  for (const project of projects) {
    try {
      const observed = await observeBase(project);
      if (!observed) continue;
      await store.observeProjectBase({
        projectId: project.id,
        ref: observed.ref,
        commit: observed.commit,
        previousCommit: project.baseSnapshot?.commit ?? null,
      });
    } catch {
      // Observation is best effort; explicit base checks surface failures.
    }
  }
}

export function projectCurrentBase(
  project: ProjectRecord | null | undefined,
): CurrentProjectBase | null {
  const snapshot = project?.baseSnapshot;
  if (
    !snapshot ||
    typeof snapshot.ref !== "string" ||
    snapshot.ref.length === 0 ||
    !isGitCommitSha(snapshot.commit)
  )
    return null;
  return { ref: snapshot.ref, commit: snapshot.commit };
}

export function expectedEvaluatedCommit(
  run: RunRecord,
  publication?: { commitSha?: unknown } | null,
): string | null {
  const result = isPlainObject(run.result) ? run.result : {};
  const codeDelivery = isPlainObject(result.codeDelivery)
    ? result.codeDelivery
    : null;
  const resultPublication = isPlainObject(result.publication)
    ? result.publication
    : null;
  for (const candidate of [
    publication?.commitSha,
    resultPublication?.commitSha,
    codeDelivery?.commitSha,
    result.commitSha,
  ]) {
    if (isGitCommitSha(candidate)) return candidate;
  }
  return null;
}

export function evaluateRunProofReadiness(input: {
  run: RunRecord;
  project: ProjectRecord | null;
  proofs: readonly (ProofRecord | EvaluationProofSource)[];
  publication?: { commitSha?: unknown } | null;
  mode: ProofReadinessMode;
  review?: ProofReviewFacts | null;
  validation?: ProofValidationFacts | null;
  requireReviewProof?: boolean;
}): ProofReadinessDecision {
  return evaluateProofReadiness({
    mode: input.mode,
    proofs: input.proofs.map((proof) => ({
      id: proof.id,
      kind: proof.kind,
      baseRef: proof.baseRef,
      baseCommit: proof.baseCommit,
      evaluatedCommit: proof.evaluatedCommit,
      validity: proof.validity,
      staleReason: proof.staleReason,
    })),
    currentBase: projectCurrentBase(input.project),
    expectedEvaluatedCommit: expectedEvaluatedCommit(
      input.run,
      input.publication,
    ),
    review: input.review ?? null,
    validation: input.validation ?? null,
    ...(input.requireReviewProof !== undefined
      ? { requireReviewProof: input.requireReviewProof }
      : {}),
  });
}
