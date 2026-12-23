import {
  WRITE_TASKS,
  redactSensitiveText,
  type ProofValidationFacts,
  type TaskKind,
} from "@software-factory/core";
import type {
  FactoryStore,
  ProofRecord,
  RunReviewRecord,
  RunValidationRecord,
} from "@software-factory/store";
import { projectCurrentBase } from "./proofs";

type ValidationStore = FactoryStore & {
  getRunValidationForRun?: (
    runId: string,
  ) => Promise<RunValidationRecord | null>;
  listRunValidations?: () => Promise<RunValidationRecord[]>;
  createScheduledIntegrationValidation?: (input: {
    sourceRunId: string;
    reviewRunId: string | null;
    branchOwnerRunId?: string;
    baseRef: string;
    baseCommit: string;
    evaluatedCommit: string;
    sourceBaseRef: string | null;
    sourceBaseCommit: string | null;
    trigger?: string;
    prompt: string;
    requirements: {
      diskMb: number;
      memoryMb: number;
      cpuCores: number;
      sharedResources?: string[];
    };
    modelTier: "economy" | "standard" | "premium";
    priority?: number;
    sliceId?: string | null;
  }) => Promise<{
    validation: RunValidationRecord;
    run: unknown;
    created: boolean;
  } | null>;
};

export function validationFacts(
  validation: RunValidationRecord | null | undefined,
): ProofValidationFacts | null {
  if (!validation) return null;
  return {
    validationRunId: validation.validationRunId,
    status: validation.status,
    verdict: validation.verdict,
    baseRef: validation.baseRef,
    baseCommit: validation.baseCommit,
    evaluatedCommit: validation.evaluatedCommit,
    conflictFiles: [...validation.conflictFiles],
  };
}

export function integrationProofsForRun(input: {
  runId: string;
  runProofs: readonly ProofRecord[];
  validation: RunValidationRecord | null;
  validationProofs?: readonly ProofRecord[];
  linkedReview?: RunReviewRecord | null;
  reviewProofs?: readonly ProofRecord[];
}): ProofRecord[] {
  const proofs = [...input.runProofs];
  const review = input.linkedReview ?? null;
  if (
    review &&
    review.reviewRunId !== input.runId &&
    !proofs.some(
      (proof) =>
        proof.kind === "review" && proof.runId === review.reviewRunId,
    )
  ) {
    for (const proof of input.reviewProofs ?? []) {
      if (proof.kind === "review" && proof.runId === review.reviewRunId)
        proofs.push(proof);
    }
  }
  const validation = input.validation;
  if (
    validation &&
    validation.validationRunId !== input.runId &&
    !proofs.some(
      (proof) =>
        proof.kind === "validation" &&
        proof.runId === validation.validationRunId,
    )
  ) {
    for (const proof of input.validationProofs ?? []) {
      if (
        proof.kind === "validation" &&
        proof.runId === validation.validationRunId
      )
        proofs.push(proof);
    }
  }
  return proofs;
}

function buildValidationPrompt(input: {
  sourceRun: {
    id: string;
    task: TaskKind;
    ticketRef: string;
  };
  review: RunReviewRecord;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  trigger: string;
  token: string | undefined;
}): string {
  return redactSensitiveText(
    `Task integration-validation, somente leitura. Valide a composição entre o commit aprovado e a base atual em worktree isolada, sem alterar o código. Produza artefato estruturado com veredito "valid" ou "conflict" e arquivos em conflito, se houver.
Origem: Run ${input.sourceRun.id} (task ${input.sourceRun.task}, ticket ${input.sourceRun.ticketRef}); revisão aprovada ${input.review.reviewRunId}.
Vínculo exato: base ${input.baseRef}@${input.baseCommit}; commit aprovado ${input.evaluatedCommit}; base da revisão ${input.review.baseRef}@${input.review.baseCommit}; gatilho ${input.trigger}.
Responda apenas com a validação determinística da composição; eventos e artefatos não devem conter segredos nem raciocínio privado.`,
    [input.token],
  );
}

async function getExistingValidation(
  store: ValidationStore,
  sourceRunId: string,
): Promise<RunValidationRecord | null> {
  if (typeof store.getRunValidationForRun === "function")
    return store.getRunValidationForRun(sourceRunId);
  if (typeof store.listRunValidations === "function") {
    const validations = await store.listRunValidations();
    return (
      validations
        .filter((entry) => entry.sourceRunId === sourceRunId)
        .sort((left, right) =>
          left.createdAt === right.createdAt
            ? right.id.localeCompare(left.id)
            : right.createdAt.localeCompare(left.createdAt),
        )[0] ?? null
    );
  }
  return null;
}

export async function ensureIntegrationValidationScheduled(
  store: FactoryStore,
  sourceRunId: string,
  options: {
    env?: Record<string, string | undefined>;
    trigger?: string;
  } = {},
): Promise<RunValidationRecord | null> {
  const candidate = store as ValidationStore;
  if (
    typeof store.getRunReviewForRun !== "function" ||
    typeof candidate.createScheduledIntegrationValidation !== "function"
  )
    return null;
  const review = await store.getRunReviewForRun(sourceRunId);
  if (
    !review ||
    review.status !== "approved" ||
    review.verdict !== "approved"
  )
    return null;
  const reviewSourceRunId = review.sourceRunId;
  const run = await store.getRun(reviewSourceRunId);
  if (
    !run ||
    run.status !== "succeeded" ||
    !WRITE_TASKS.includes(run.task as TaskKind)
  )
    return null;
  const project =
    typeof store.getProject === "function"
      ? await store.getProject(run.projectId)
      : null;
  const currentBase = projectCurrentBase(project) ?? {
    ref: review.baseRef,
    commit: review.baseCommit,
  };
  if (!currentBase.ref || !currentBase.commit) return null;
  const existing = await getExistingValidation(store, reviewSourceRunId);
  if (
    existing &&
    existing.baseRef === currentBase.ref &&
    existing.baseCommit === currentBase.commit &&
    existing.evaluatedCommit === review.evaluatedCommit
  ) {
    if (existing.status === "valid" || existing.status === "conflict")
      return existing;
    if (existing.status === "scheduled") {
      const existingRun = await store.getRun(existing.validationRunId);
      if (
        existingRun &&
        (existingRun.status === "queued" ||
          existingRun.status === "assigned" ||
          existingRun.status === "running")
      )
        return existing;
    }
  }
  const trigger =
    options.trigger ??
    (existing &&
    (existing.baseCommit !== currentBase.commit ||
      existing.baseRef !== currentBase.ref)
      ? "base-advanced"
      : "approved-candidate");
  const env = options.env ?? {};
  const prompt = buildValidationPrompt({
    sourceRun: {
      id: run.id,
      task: run.task as TaskKind,
      ticketRef: run.ticketRef,
    },
    review,
    baseRef: currentBase.ref,
    baseCommit: currentBase.commit,
    evaluatedCommit: review.evaluatedCommit,
    trigger,
    token: env.FACTORY_GITHUB_TOKEN,
  });
  const scheduled = await candidate.createScheduledIntegrationValidation({
    sourceRunId: reviewSourceRunId,
    reviewRunId: review.reviewRunId,
    branchOwnerRunId: review.branchOwnerRunId ?? review.sourceRunId,
    baseRef: currentBase.ref,
    baseCommit: currentBase.commit,
    evaluatedCommit: review.evaluatedCommit,
    sourceBaseRef: review.baseRef,
    sourceBaseCommit: review.baseCommit,
    trigger,
    prompt,
    requirements: {
      diskMb: run.requirements.diskMb,
      memoryMb: run.requirements.memoryMb,
      cpuCores: run.requirements.cpuCores,
    },
    modelTier: run.modelTier,
    priority: run.priority,
    sliceId: run.sliceId,
  });
  return scheduled?.validation ?? null;
}

export async function ensureValidationForReviewRun(
  store: FactoryStore,
  reviewRunId: string,
  env: Record<string, string | undefined> = {},
): Promise<RunValidationRecord | null> {
  if (typeof store.getRunReviewForRun !== "function") return null;
  const review = await store.getRunReviewForRun(reviewRunId);
  if (
    !review ||
    review.reviewRunId !== reviewRunId ||
    review.status !== "approved" ||
    review.verdict !== "approved"
  )
    return null;
  return ensureIntegrationValidationScheduled(store, review.sourceRunId, {
    env,
    trigger: "approved-candidate",
  });
}

export async function ensureProjectIntegrationValidations(
  store: FactoryStore,
  projectId: string,
  options: {
    env?: Record<string, string | undefined>;
    trigger?: string;
  } = {},
): Promise<RunValidationRecord[]> {
  if (typeof store.listRunReviews !== "function") return [];
  const reviews = await store.listRunReviews();
  const seen = new Set<string>();
  const scheduled: RunValidationRecord[] = [];
  for (const review of reviews) {
    if (
      review.projectId !== projectId ||
      review.status !== "approved" ||
      review.verdict !== "approved" ||
      seen.has(review.sourceRunId)
    )
      continue;
    seen.add(review.sourceRunId);
    try {
      const validation = await ensureIntegrationValidationScheduled(
        store,
        review.sourceRunId,
        options,
      );
      if (validation) scheduled.push(validation);
    } catch {
      // Validation scheduling is retried idempotently on later reads.
    }
  }
  return scheduled;
}

export async function ensureAllProjectIntegrationValidations(
  store: FactoryStore,
  env: Record<string, string | undefined> = {},
): Promise<void> {
  if (typeof store.listRunReviews !== "function") return;
  let reviews: RunReviewRecord[];
  try {
    reviews = await store.listRunReviews();
  } catch {
    return;
  }
  const projectIds = new Set<string>();
  for (const review of reviews) {
    if (review.status === "approved" && review.verdict === "approved")
      projectIds.add(review.projectId);
  }
  for (const projectId of projectIds) {
    await ensureProjectIntegrationValidations(store, projectId, { env });
  }
}
