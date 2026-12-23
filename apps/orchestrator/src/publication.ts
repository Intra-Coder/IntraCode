import { createHash } from "node:crypto";
import {
  PUBLICATION_STATUSES,
  REPOSITORY_NAME_PATTERN,
  canTransitionPublication,
  evaluatePublicationPolicy,
  isPlainObject,
  parseCodeDeliveryArtifact,
  redactSensitiveText,
  taskChangeNature,
  type PublicationStatus,
} from "@software-factory/core";
import {
  StoreError,
  type FactoryStore,
  type ProjectRecord,
  type RunPublicationRecord,
  type RunRecord,
} from "@software-factory/store";
import { evaluateRatchetPublicationScope } from "./ratchet";

const COMMIT_PATTERN = /^[a-f0-9]{40}$/;

export class PublicationRequestError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = "PublicationRequestError";
    this.status = status;
  }
}

function projectRepository(project: ProjectRecord): string | null {
  if (!isPlainObject(project.github)) return null;
  const repository = project.github.repository;
  if (typeof repository !== "string") return null;
  const trimmed = repository.trim();
  return REPOSITORY_NAME_PATTERN.test(trimmed) ? trimmed : null;
}

function hashKey(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export async function recordRunPublication(
  store: FactoryStore,
  run: RunRecord,
  project: ProjectRecord,
  raw: unknown,
  env: Record<string, string | undefined> = {},
): Promise<RunPublicationRecord> {
  if (!isPlainObject(raw))
    throw new PublicationRequestError(400, "publication body must be an object");
  const token = env.FACTORY_GITHUB_TOKEN;
  const runnerId = raw.runnerId;
  if (typeof runnerId !== "string" || !runnerId.trim())
    throw new PublicationRequestError(400, "runnerId is required");
  if (
    typeof raw.status !== "string" ||
    !(PUBLICATION_STATUSES as readonly string[]).includes(raw.status)
  )
    throw new PublicationRequestError(
      400,
      `invalid publication status; expected one of ${PUBLICATION_STATUSES.join(", ")}`,
    );
  const status = raw.status as PublicationStatus;
  if (taskChangeNature(run.task) !== "write")
    throw new PublicationRequestError(
      409,
      "only write tasks can publish code",
    );
  for (const field of ["branch", "baseBranch", "baseSha", "commitSha"] as const) {
    if (typeof raw[field] !== "string" || !(raw[field] as string).trim())
      throw new PublicationRequestError(400, `${field} is required`);
  }
  const branch = redactSensitiveText((raw.branch as string).trim(), [token]);
  const baseBranch = redactSensitiveText(
    (raw.baseBranch as string).trim(),
    [token],
  );
  const baseSha = (raw.baseSha as string).trim();
  const commitSha = (raw.commitSha as string).trim();
  if (!COMMIT_PATTERN.test(baseSha))
    throw new PublicationRequestError(400, "invalid baseSha");
  if (!COMMIT_PATTERN.test(commitSha))
    throw new PublicationRequestError(400, "invalid commitSha");
  if (raw.forcePush !== undefined && typeof raw.forcePush !== "boolean")
    throw new PublicationRequestError(400, "forcePush must be boolean");
  if (raw.repository !== undefined && raw.repository !== null && typeof raw.repository !== "string")
    throw new PublicationRequestError(400, "invalid repository");
  const rawRepository =
    typeof raw.repository === "string" ? raw.repository.trim() : null;
  if (rawRepository !== null && rawRepository !== "" && !REPOSITORY_NAME_PATTERN.test(rawRepository))
    throw new PublicationRequestError(400, "invalid repository");
  const configuredRepository = projectRepository(project);
  const repository =
    rawRepository === "" ? null : rawRepository ?? configuredRepository;

  if (status !== "failed") {
    if (!configuredRepository)
      throw new PublicationRequestError(
        409,
        "project has no GitHub repository configured for publication",
      );
    if (repository !== configuredRepository)
      throw new PublicationRequestError(
        400,
        "publication repository does not match project GitHub repository",
      );
  } else if (
    configuredRepository &&
    repository !== null &&
    repository !== configuredRepository
  ) {
    throw new PublicationRequestError(
      400,
      "publication repository does not match project GitHub repository",
    );
  }

  if (status !== "failed" && run.task === "ratchet") {
    const candidate = store as FactoryStore & {
      recover?: (
        runId: string,
        kind: string,
      ) => Promise<{ content?: string | null } | null>;
    };
    if (typeof candidate.recover === "function") {
      const artifact = await candidate.recover(run.id, "code-delivery");
      if (!artifact || typeof artifact.content !== "string")
        throw new PublicationRequestError(
          409,
          "ratchet code delivery artifact required before publication",
        );
      const parsed = parseCodeDeliveryArtifact(artifact.content);
      if (!parsed.ok)
        throw new PublicationRequestError(409, parsed.error);
      const evaluation = await evaluateRatchetPublicationScope(
        store,
        run,
        parsed.contract.diff,
      );
      if (evaluation && !evaluation.ok)
        throw new PublicationRequestError(
          409,
          `ratchet scope violation: ${evaluation.reasons.join(", ")}`,
        );
    }
  }


  let branchOwnerRunId = run.id;
  if (run.task === "rework") {
    const candidate = store as FactoryStore & {
      getRunReworkForRun?: (
        id: string,
      ) => Promise<{ reworkRunId: string | null; branchOwnerRunId: string } | null>;
    };
    const rework =
      typeof candidate.getRunReworkForRun === "function"
        ? await candidate.getRunReworkForRun(run.id)
        : null;
    if (!rework || rework.reworkRunId !== run.id)
      throw new PublicationRequestError(
        409,
        "rework publication requires rework lineage",
      );
    branchOwnerRunId = rework.branchOwnerRunId;
  }
  const decision = evaluatePublicationPolicy({
    runId: run.id,
    branchOwnerRunId,
    baseBranch,
    branch,
    baseSha,
    commitSha,
    policy: project.policy ?? {},
  });

  const existing =
    typeof store.getRunPublication === "function"
      ? await store.getRunPublication(run.id)
      : null;
  const effectiveForcePush =
    raw.forcePush === true || existing?.forcePush === true;
  const reason =
    status === "failed"
      ? redactSensitiveText(
          typeof raw.reason === "string" && raw.reason.trim()
            ? raw.reason.trim()
            : "publish-failed",
          [token],
        )
      : null;
  const error =
    status === "failed" && typeof raw.error === "string"
      ? redactSensitiveText(raw.error.trim(), [token])
      : null;

  if (status !== "failed") {
    if (!decision.allowed)
      throw new PublicationRequestError(400, decision.error ?? "publication refused");
    const persistedBase =
      run.projectSnapshot?.baseBranch ?? project.baseBranch;
    if (persistedBase && baseBranch !== persistedBase)
      throw new PublicationRequestError(
        400,
        `publication refused: base-branch (persisted Run base is ${persistedBase})`,
      );
    if (effectiveForcePush && !decision.forcePushAllowed)
      throw new PublicationRequestError(
        400,
        "forcePush requires allowForcePush policy on the Run's own branch",
      );
  }

  if (
    existing &&
    (existing.branch !== branch ||
      existing.commitSha !== commitSha ||
      existing.baseSha !== baseSha ||
      existing.baseBranch !== baseBranch ||
      (existing.repository !== null &&
        repository !== null &&
        existing.repository !== repository))
  ) {
    if (status === "failed") {
      await store.addEvent(
        run.id,
        "publish.failed",
        {
          runId: run.id,
          projectId: run.projectId,
          repository,
          branch,
          baseBranch,
          baseSha,
          commitSha,
          reason,
          error,
          conflict: "publication-conflict",
        },
        `publish:${run.id}:failed:${hashKey(`${reason ?? ""}|${error ?? ""}|conflict`)}`,
      );
    }
    throw new PublicationRequestError(
      409,
      "publication conflict: branch/Run/commit link changed",
    );
  }

  if (status === "pushed") {
    if (
      !existing ||
      !canTransitionPublication(
        existing.status as PublicationStatus,
        "pushed",
      )
    ) {
      if (existing?.status === "published")
        throw new PublicationRequestError(
          409,
          `cannot record push from publication status ${existing.status}`,
        );
      throw new PublicationRequestError(
        409,
        "prepared link required before push verification",
      );
    }
  }
  if (status === "published") {
    if (
      !existing ||
      !canTransitionPublication(
        existing.status as PublicationStatus,
        "published",
      )
    )
      throw new PublicationRequestError(
        409,
        "push verified link required before PR creation",
      );
    if (effectiveForcePush && !decision.forcePushAllowed)
      throw new PublicationRequestError(
        400,
        "forcePush requires allowForcePush policy on the Run's own branch",
      );
  }
  if (status === "prepared" && existing?.status === "published")
    throw new PublicationRequestError(
      409,
      "published publication link is final",
    );
  if (status === "prepared" && existing?.status === "pushed")
    throw new PublicationRequestError(
      409,
      "publication already has verified push",
    );

  if (status === "pushed" || status === "published") {
    const remoteCommitSha =
      typeof raw.remoteCommitSha === "string" ? raw.remoteCommitSha.trim() : "";
    if (remoteCommitSha !== commitSha)
      throw new PublicationRequestError(
        409,
        "remote commit does not match persisted commit",
      );
  }
  let prNumber: number | null = null;
  let prUrl: string | null = null;
  if (status === "published") {
    const candidate = raw.prNumber;
    if (
      typeof candidate !== "number" ||
      !Number.isSafeInteger(candidate) ||
      candidate < 1
    )
      throw new PublicationRequestError(400, "prNumber is required");
    if (typeof raw.prUrl !== "string" || !raw.prUrl.trim())
      throw new PublicationRequestError(400, "prUrl is required");
    prNumber = candidate;
    prUrl = redactSensitiveText(raw.prUrl.trim(), [token]);
    if (!/^https?:\/\//.test(prUrl))
      throw new PublicationRequestError(400, "prUrl must be an http(s) URL");
  }
  const remoteCommitSha =
    status === "pushed" || status === "published"
      ? commitSha
      : typeof raw.remoteCommitSha === "string"
        ? raw.remoteCommitSha.trim()
        : null;

  let record: RunPublicationRecord;
  try {
    record = await store.saveRunPublication({
      runId: run.id,
      runnerId,
      repository,
      branch,
      branchOwnerRunId,
      baseBranch,
      baseSha,
      commitSha,
      status,
      remoteCommitSha,
      prNumber,
      prUrl,
      forcePush: effectiveForcePush,
      reason,
      error,
    });
  } catch (saveError) {
    if (
      saveError instanceof StoreError &&
      (saveError.code === "publication-conflict" ||
        saveError.code === "publication-rejected")
    )
      throw new PublicationRequestError(409, saveError.message);
    throw saveError;
  }

  const eventBase = {
    runId: run.id,
    projectId: run.projectId,
    repository: record.repository,
    branch: record.branch,
    branchOwnerRunId: record.branchOwnerRunId,
    baseBranch: record.baseBranch,
    baseSha: record.baseSha,
    commitSha: record.commitSha,
  };
  if (record.status === "pushed") {
    await store.addEvent(
      run.id,
      "publish.push_verified",
      {
        ...eventBase,
        remoteCommitSha: record.remoteCommitSha,
        forcePush: record.forcePush,
      },
      `publish:${run.id}:push:${record.commitSha}:${record.remoteCommitSha}`,
    );
  } else if (record.status === "published") {
    await store.addEvent(
      run.id,
      "publish.pr_created",
      {
        ...eventBase,
        remoteCommitSha: record.remoteCommitSha,
        prNumber: record.prNumber,
        prUrl: record.prUrl,
        draft: true,
        forcePush: record.forcePush,
      },
      `publish:${run.id}:pr:${record.prNumber}:${record.commitSha}`,
    );
  } else if (record.status === "failed") {
    await store.addEvent(
      run.id,
      "publish.failed",
      {
        ...eventBase,
        reason: record.reason,
        error: record.error,
      },
      `publish:${run.id}:failed:${record.commitSha}:${hashKey(`${record.reason ?? ""}|${record.error ?? ""}`)}`,
    );
  }
  return record;
}
