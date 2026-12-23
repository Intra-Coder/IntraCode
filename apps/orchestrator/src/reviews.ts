import {
  type AgentChoice,
  WRITE_TASKS,
  parseCodeDeliveryArtifact,
  redactSensitiveText,
  type TaskKind,
} from "@software-factory/core";
import type { FactoryStore, RunReviewRecord } from "@software-factory/store";
import { recordDeclaredChoices } from "./choice-operations";
import { inspectRunContext } from "./context";

function buildReviewPrompt(input: {
  sourceRunId: string;
  sourceTask: TaskKind;
  ticketRef: string;
  sourcePrompt: string;
  baseRef: string;
  baseCommit: string;
  evaluatedCommit: string;
  diffChecksum: string;
  contextChecksum: string;
  deliveryChecksum: string;
  choices: AgentChoice[];
  token: string | undefined;
}): string {
  const sourcePrompt =
    input.sourcePrompt.length > 4000
      ? `${input.sourcePrompt.slice(0, 4000)}\n[truncado]`
      : input.sourcePrompt;
  return redactSensitiveText(
    `Task automated-review, somente leitura. Revise o commit exato sem alterar o código revisado e sem reutilizar sessão do Harness. Produza artefatos de revisão estruturados.
Origem: Run ${input.sourceRunId} (task ${input.sourceTask}, ticket ${input.ticketRef}).
Contexto do Run de origem (checksum ${input.contextChecksum}): ${input.ticketRef}: ${sourcePrompt}
Vínculo exato: base ${input.baseRef}@${input.baseCommit}; commit avaliado ${input.evaluatedCommit}; diferencial ${input.diffChecksum}; evidência de entrega ${input.deliveryChecksum}.
Escolhas que o agente declarou ter feito sem esperar uma pessoa (é a palavra dele, confira no código): ${JSON.stringify(input.choices)}
Uma decisão que muda o comportamento, que a origem não pediu e que não está nessa lista é um achado.
Responda com um bloco JSON delimitado por \`\`\`json no formato {"verdict":"approved"|"findings","findings":[{"severity":"critical"|"high"|"medium"|"low"|"info","file":"...","line":1,"description":"...","evidence":"..."}]}. Use "approved" com findings vazio quando não houver achados; achados exigem severidade, arquivo/localização, descrição e evidência. Falha de ambiente não é achado funcional.`,
    [input.token],
  );
}

export async function ensureReviewScheduled(
  store: FactoryStore,
  sourceRunId: string,
  env: Record<string, string | undefined> = {},
): Promise<RunReviewRecord | null> {
  const candidate = store as FactoryStore & {
    getRunReviewForRun?: (runId: string) => Promise<RunReviewRecord | null>;
    createScheduledReview?: (input: {
      sourceRunId: string;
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
      baseRef: string;
      baseCommit: string;
      evaluatedCommit: string;
      diffChecksum: string;
      sourceContextChecksum: string;
      sourceDeliveryChecksum: string;
    }) => Promise<{
      review: RunReviewRecord;
      run: unknown;
      created: boolean;
    } | null>;
  };
  if (
    typeof candidate.getRunReviewForRun !== "function" ||
    typeof candidate.createScheduledReview !== "function"
  )
    return null;
  const existing = await candidate.getRunReviewForRun(sourceRunId);
  if (existing) {
    if (existing.status === "approved" || existing.status === "findings")
      return existing;
    if (existing.status === "scheduled") {
      const existingRun = await store.getRun(existing.reviewRunId);
      if (
        existingRun &&
        (existingRun.status === "queued" ||
          existingRun.status === "assigned" ||
          existingRun.status === "running")
      )
        return existing;
    }
    // Failed, blocked, environment-failure, invalid or dead scheduled reviews
    // are replaced by a fresh review Run/record bound to the same source.
  }
  const run = await store.getRun(sourceRunId);
  if (
    !run ||
    run.status !== "succeeded" ||
    !WRITE_TASKS.includes(run.task as TaskKind)
  )
    return null;
  const reportFailure = async (reason: string) => {
    try {
      await store.addEvent(
        sourceRunId,
        "review.scheduling_failed",
        { runId: sourceRunId, projectId: run.projectId, reason },
        `review:${sourceRunId}:scheduling_failed:${reason}`,
      );
    } catch {
      // Scheduling failure auditing is best effort.
    }
    return null;
  };
  const choices = await recordDeclaredChoices(store, run);
  const delivery = await store.recover(sourceRunId, "code-delivery");
  const deliveryContent = delivery?.content;
  const deliveryChecksum = delivery?.checksum;
  if (
    typeof deliveryContent !== "string" ||
    typeof deliveryChecksum !== "string"
  )
    return reportFailure("source-delivery-unavailable");
  const parsedDelivery = parseCodeDeliveryArtifact(deliveryContent);
  if (
    !parsedDelivery.ok ||
    parsedDelivery.contract.runId !== run.id ||
    parsedDelivery.contract.task !== run.task
  )
    return reportFailure("source-delivery-invalid");
  const contract = parsedDelivery.contract;
  const context = await inspectRunContext(store, run, { env });
  if (
    !context.available ||
    typeof context.content !== "string" ||
    typeof context.checksum !== "string" ||
    !context.context
  )
    return reportFailure("source-context-unavailable");
  const baseRef =
    run.baseSnapshot?.ref ??
    context.context.base.ref ??
    `refs/remotes/origin/${context.context.project.baseBranch}`;
  const prompt = buildReviewPrompt({
    sourceRunId: run.id,
    sourceTask: run.task,
    ticketRef: run.ticketRef,
    sourcePrompt: context.context.run.prompt,
    baseRef,
    baseCommit: contract.baseSha,
    evaluatedCommit: contract.commitSha,
    diffChecksum: contract.diffChecksum,
    contextChecksum: context.checksum,
    deliveryChecksum,
    choices,
    token: env.FACTORY_GITHUB_TOKEN,
  });
  const scheduled = await candidate.createScheduledReview({
    sourceRunId: run.id,
    prompt,
    requirements: {
      diskMb: run.requirements.diskMb,
      memoryMb: run.requirements.memoryMb,
      cpuCores: run.requirements.cpuCores,
    },
    modelTier: run.modelTier,
    priority: run.priority,
    sliceId: run.sliceId,
    baseRef,
    baseCommit: contract.baseSha,
    evaluatedCommit: contract.commitSha,
    diffChecksum: contract.diffChecksum,
    sourceContextChecksum: context.checksum,
    sourceDeliveryChecksum: deliveryChecksum,
  });
  return scheduled?.review ?? null;
}
