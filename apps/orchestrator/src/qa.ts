import {
  isPlainObject,
  isTerminalRunStatus,
  judgeAssessment,
  judgeIntention,
  parseBrowsePolicy,
  QA_EXECUTIONS,
  type QaAssignment,
  type QaIntention,
  type QaPlan,
  type QaTrail,
  uncoveredCriteria,
  validateQaPlan,
} from "@software-factory/core";
import type {
  FactoryStore,
  QaAssessment,
  QaExecution,
} from "@software-factory/store";

const REQUIREMENTS = { diskMb: 2048, memoryMb: 1024, cpuCores: 1 };
const RETESTED = "retest-after-rework";

const PROPOSE = (criteria: readonly string[]) =>
  [
    "Explore a aplicação pela tela e proponha até 6 intenções: o que uma pessoa quer conseguir com ela.",
    criteria.length > 0
      ? `Critérios que elas devem provar, pela posição:\n${criteria.map((entry, index) => `${index + 1}. ${entry}`).join("\n")}`
      : "Não há Spec. Deduza do que o produto promete na tela; uma pessoa vai confirmar depois.",
    'Responda com um bloco ```json: {"intentions":[{"id":"nome-curto","goal":"objetivo na língua do domínio","criteria":[1],"start":"/","path":["cada ação esperada"],"maxDeviations":1,"result":[{"text":"texto exato que a tela mostra no fim"}],"phone":false}]}. O resultado não pode já estar visível no início.',
  ].join("\n\n");

async function addRun(
  store: FactoryStore,
  assessment: QaAssessment,
  intention: QaIntention | null,
  audits: boolean,
): Promise<void> {
  const source = assessment.sourceRunId
    ? await store.getRun(assessment.sourceRunId)
    : null;
  const run = await store.createRun({
    projectId: assessment.projectId,
    task: "qa",
    ticketRef: source?.ticketRef ?? "QA",
    prompt: intention
      ? `Objetivo da pessoa: ${intention.goal}`
      : PROPOSE(assessment.criteria),
    requirements: REQUIREMENTS,
    modelTier: "economy",
    missionId: source?.missionId ?? null,
  });
  await store.addQaExecution({
    assessmentId: assessment.id,
    runId: run.id,
    intentionId: intention?.id ?? null,
    audits,
  });
}

const ended = ({ runStatus }: QaExecution) =>
  isTerminalRunStatus(runStatus as Parameters<typeof isTerminalRunStatus>[0]);

const NOTHING: QaTrail = {
  outcome: "unfinished",
  steps: [],
  shortest: null,
  missed: null,
};

/** The latest answer of the part without an agent. */
export const auditOf = (executions: readonly QaExecution[]) =>
  executions.flatMap(({ report }) => report?.audit ?? []).at(-1);

/** What the evidence says so far, and which executions are still missing. */
export function judge(assessment: QaAssessment) {
  const { plan, executions, criteria, hypothesis } = assessment;
  const intentions = plan.intentions.map((intention) => {
    const own = executions.filter(
      ({ intentionId }) => intentionId === intention.id,
    );
    const trails = own
      .filter(ended)
      .map(({ report }) => report?.trail ?? NOTHING);
    const result = judgeIntention(intention, trails);
    const waiting = own.length - trails.length;
    const missing =
      own.length === 0
        ? QA_EXECUTIONS.required
        : result.needsAnother &&
            waiting === 0 &&
            own.length < QA_EXECUTIONS.attempts
          ? 1
          : 0;
    return { intention, result, waiting, missing };
  });
  const audits = executions.filter(({ audits }) => audits);
  const audit = auditOf(executions);
  const waiting = executions.some((execution) => !ended(execution));
  const missingAudit =
    !audit && !waiting && audits.length < QA_EXECUTIONS.required;
  const passed = new Set(audit?.passed);
  const verdict = judgeAssessment({
    intentions: intentions.map(({ intention, result }) => ({
      id: intention.id,
      hypothesis,
      result,
    })),
    findings: audit?.findings ?? [
      {
        id: "audit",
        kind: "audit-missing",
        blocking: true,
        repeated: false,
        address: "verificação automática",
        detail: "não terminou",
      },
    ],
    uncovered: uncoveredCriteria(criteria.length, {
      intentions: plan.intentions,
      checks: plan.checks.filter(({ id }) => passed.has(id)),
    }),
  });
  return { intentions, verdict, waiting, missingAudit };
}

const proposalOf = (assessment: QaAssessment): QaPlan | null => {
  for (const { report } of assessment.executions) {
    const parsed = validateQaPlan(report?.proposal, assessment.criteria.length);
    if (parsed.ok && parsed.plan.intentions.length > 0) return parsed.plan;
  }
  return null;
};

/** One change at a time: two Runs may end together. */
const advancing = new Map<string, Promise<void>>();

/** Schedules what is missing, or ends the assessment. Repeatable. */
export function advanceQa(store: FactoryStore, id: string): Promise<void> {
  const next = (advancing.get(id) ?? Promise.resolve())
    .catch(() => undefined)
    .then(() => advance(store, id))
    .finally(() => {
      if (advancing.get(id) === next) advancing.delete(id);
    });
  advancing.set(id, next);
  return next;
}

async function advance(store: FactoryStore, id: string): Promise<void> {
  let assessment = await store.getQaAssessment({ id });
  if (assessment?.status !== "running") return;
  if (assessment.plan.intentions.length === 0) {
    const proposed = proposalOf(assessment);
    if (!proposed) {
      if (assessment.executions.some((execution) => !ended(execution))) return;
      if (assessment.executions.length < QA_EXECUTIONS.required)
        return addRun(
          store,
          assessment,
          null,
          assessment.executions.length === 0,
        );
    } else {
      const plan = {
        intentions: proposed.intentions,
        checks: assessment.plan.checks,
      };
      await store.updateQaAssessment(id, { plan });
      assessment = { ...assessment, plan };
    }
  }
  const { intentions, waiting, missingAudit } = judge(assessment);
  let audits = missingAudit;
  let added = false;
  for (const { intention, missing } of intentions)
    for (let index = 0; index < missing; index++) {
      await addRun(store, assessment, intention, audits);
      audits = false;
      added = true;
    }
  if (added || waiting) return;
  await end(store, assessment);
  await keepRegressions(store, id);
}

async function end(store: FactoryStore, assessment: QaAssessment) {
  const { intentions, verdict } = judge(assessment);
  await store.updateQaAssessment(assessment.id, {
    end: {
      verdict: verdict.verdict,
      outcome: {
        reasons: verdict.reasons,
        intentions: intentions.map(({ intention, result }) => ({
          id: intention.id,
          verdict: result.verdict,
          cause: result.cause,
          reasons: result.reasons,
        })),
      },
    },
  });
}

/** Reads the same evidence again, after a person confirmed the intentions. */
export async function rejudge(store: FactoryStore, id: string): Promise<void> {
  const assessment = await store.getQaAssessment({ id });
  if (assessment) await end(store, assessment);
}

/** What failed and now works becomes a test of every later assessment. */
async function keepRegressions(store: FactoryStore, id: string) {
  const current = await store.getQaAssessment({ id });
  const before =
    current?.retestOf &&
    (await store.getQaAssessment({ id: current.retestOf }));
  if (!before) return;
  for (const { id: intentionId, verdict } of current.outcome!.intentions) {
    const failed = before.outcome?.intentions.some(
      (entry) => entry.id === intentionId && entry.verdict === "failed",
    );
    const steps = current.executions
      .filter((execution) => execution.intentionId === intentionId)
      .flatMap(({ report }) => (report?.replay ? [report.replay] : []))
      .sort((left, right) => left.length - right.length)[0];
    const intention = current.plan.intentions.find(
      (entry) => entry.id === intentionId,
    );
    if (failed && verdict === "fulfilled" && steps && intention)
      await store.saveQaRegression({
        projectId: current.projectId,
        assessmentId: id,
        intention,
        steps,
      });
  }
}

/** After a Run ends: the assessment goes on, or its rework is retested. */
export async function followRun(
  store: FactoryStore,
  run: { id: string; status: string; task: string },
) {
  if (run.task === "qa") {
    const assessment = await store.getQaAssessment({ runId: run.id });
    if (assessment) await advanceQa(store, assessment.id);
  }
  if (run.task === "rework" && run.status === "succeeded") {
    const failed = await store.getQaAssessment({ reworkRunId: run.id });
    if (!failed) return;
    const created = await openAssessment(store, {
      ...failed,
      sourceRunId: run.id,
      retestOf: failed.id,
      createdBy: RETESTED,
    });
    if (!created.ok) throw new Error(created.error);
  }
}

function deliveredCommit(result: unknown): string | null {
  if (!isPlainObject(result)) return null;
  const { codeDelivery, commitSha } = result;
  const commit =
    (isPlainObject(codeDelivery) ? codeDelivery.commitSha : null) ?? commitSha;
  return typeof commit === "string" ? commit : null;
}

type NewAssessment = Parameters<FactoryStore["createQaAssessment"]>[0];

/** Creates an assessment of what a source delivered, with its first Runs. */
export async function openAssessment(
  store: FactoryStore,
  input: Omit<NewAssessment, "commitSha">,
): Promise<{ ok: true; id: string | null } | { ok: false; error: string }> {
  const project = await store.getProject(input.projectId);
  const policy = parseBrowsePolicy(project?.policy ?? {});
  if (!policy.ok || !policy.browse)
    return {
      ok: false,
      error: "o projeto precisa de policy.browse para o QA abrir a aplicação",
    };
  if (input.address && !policy.browse.origins.includes(input.address))
    return {
      ok: false,
      error: `${input.address} não está em policy.browse.origins`,
    };
  if (!input.address && !policy.browse.serve)
    return {
      ok: false,
      error: "sem policy.browse.serve, diga em address qual ambiente avaliar",
    };
  const source = input.sourceRunId
    ? await store.getRun(input.sourceRunId)
    : null;
  const commit = deliveredCommit(source?.result);
  if (
    input.sourceRunId &&
    (source?.projectId !== input.projectId ||
      source.status !== "succeeded" ||
      !commit)
  )
    return { ok: false, error: "o Run não tem uma entrega para avaliar" };
  const id = await store.createQaAssessment({
    ...input,
    commitSha: commit,
  });
  if (id) await advanceQa(store, id);
  return { ok: true, id };
}

/**
 * With `policy.qa.required`, a delivery is integrated only after its latest
 * assessment, about this very commit, says that people get what they came for.
 */
export async function intentionsProven(
  store: FactoryStore,
  policy: unknown,
  delivery: { runId: string; commit: string | null },
): Promise<boolean> {
  const qa = isPlainObject(policy) && isPlainObject(policy.qa) ? policy.qa : {};
  // Anything but an explicit "no" asks for the proof.
  if (qa.required === undefined || qa.required === false) return true;
  const latest = await store.getQaAssessment({ deliveredBy: delivery.runId });
  return (
    latest?.verdict === "fulfilled" &&
    !latest.hypothesis &&
    latest.commitSha === delivery.commit
  );
}

/** What a Runner receives for one Run of an assessment. */
export async function assignmentOf(
  store: FactoryStore,
  runId: string,
): Promise<QaAssignment | null> {
  const assessment = await store.getQaAssessment({ runId });
  const execution = assessment?.executions.find(
    (entry) => entry.runId === runId,
  );
  if (!assessment || !execution) return null;
  const { sourceRunId, plan } = assessment;
  const publication = sourceRunId
    ? await store.getRunPublication(sourceRunId)
    : null;
  return {
    assessmentId: assessment.id,
    commit: assessment.commitSha,
    branches: [
      ...new Set(
        [
          publication?.branch,
          publication?.branchOwnerRunId &&
            `factory/run/${publication.branchOwnerRunId}`,
          sourceRunId && `factory/run/${sourceRunId}`,
        ].filter((entry): entry is string => Boolean(entry)),
      ),
    ],
    address: assessment.address,
    audit: execution.audits
      ? {
          starts: [
            ...new Set(["/", ...plan.intentions.map(({ start }) => start)]),
          ],
          checks: plan.checks,
          // They change data, so only the worktree's own application may.
          regressions: assessment.address
            ? []
            : await store.listQaRegressions(assessment.projectId),
        }
      : null,
    intention:
      plan.intentions.find(({ id }) => id === execution.intentionId) ?? null,
  };
}
