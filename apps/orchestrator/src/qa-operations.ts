import {
  parseBrowsePolicy,
  QA_CAUSES,
  type QaPlan,
  validateQaPlan,
} from "@software-factory/core";
import { parseGitHubProjectConfig } from "@software-factory/github";
import {
  type FactoryStore,
  type QaAssessment,
  StoreError,
} from "@software-factory/store";
import { advanceQa, auditOf, openAssessment, rejudge } from "./qa";
import type { ControlEffect, SpecContext } from "./spec-operations";

type Input = Record<string, unknown>;

const refuse = (reason: string) => new StoreError("operation-rejected", reason);

async function assessmentOf(
  store: FactoryStore,
  projectId: string,
  id: unknown,
): Promise<QaAssessment> {
  const found = await store.getQaAssessment({ id });
  if (found?.projectId !== projectId)
    throw refuse("a avaliação não existe neste projeto");
  return found;
}

async function sourceOf(
  store: FactoryStore,
  projectId: string,
  input: Input,
): Promise<string | null> {
  if (input.runId !== undefined) return String(input.runId);
  if (input.pullRequest === undefined) return null;
  const number = Number(input.pullRequest);
  const published = (await store.listRunPublications())
    .filter(
      (entry) => entry.projectId === projectId && entry.prNumber === number,
    )
    .at(-1);
  if (!published)
    throw refuse(`a IntraCode não entregou o PR ${number} neste projeto`);
  return published.runId;
}

/** The Spec named in the request, or the one the delivery came from. */
async function specOf(
  store: FactoryStore,
  projectId: string,
  specId: unknown,
  sourceRunId: string | null,
) {
  if (specId !== undefined) {
    const spec = await store.getSpec(specId);
    if (spec?.projectId !== projectId)
      throw refuse("a Spec não existe neste projeto");
    return spec;
  }
  const run = sourceRunId ? await store.getRun(sourceRunId) : null;
  if (!run?.missionId) return null;
  const specs = await store.listSpecs({ projectId });
  return specs.find(({ missionId }) => missionId === run.missionId) ?? null;
}

/** An Issue that a person, or an agent, can reproduce without asking. */
export function renderQaIssue(assessment: QaAssessment): string {
  const { outcome, plan, executions } = assessment;
  const audit = auditOf(executions);
  const failed = outcome!.intentions.filter(
    ({ verdict }) => verdict === "failed",
  );
  return [
    `<!-- software-factory:qa id=${assessment.id} -->`,
    `Avaliação ${assessment.id}${assessment.commitSha ? `, commit ${assessment.commitSha}` : ""}.`,
    ...failed.map(({ id, cause, reasons }) => {
      const intention = plan.intentions.find((entry) => entry.id === id)!;
      const trail = executions
        .filter((entry) => entry.intentionId === id)
        .flatMap(({ report }) => (report?.trail ? [report.trail] : []))
        .find(({ steps }) => steps.some(({ signals }) => signals.length > 0));
      return [
        `## ${intention.goal}`,
        `Causa: ${QA_CAUSES[cause as keyof typeof QA_CAUSES]}`,
        reasons.map((reason) => `- ${reason}`).join("\n"),
        `Como reproduzir, a partir de \`${intention.start}\`:`,
        (trail?.steps ?? [])
          .map(
            ({ action, target }, index) => `${index + 1}. ${action} ${target}`,
          )
          .join("\n") || "1. procurar a ação; ela não está na tela",
        `Esperado: ${intention.result.map((target) => target.text ?? target.name ?? target.label).join(", ")} aparece na tela em ${intention.path.length} ações.`,
      ].join("\n\n");
    }),
    ...(audit?.findings.some(({ blocking, repeated }) => blocking && repeated)
      ? [
          `## Verificação automática\n\n${audit.findings
            .filter(({ blocking, repeated }) => blocking && repeated)
            .map(({ address, detail }) => `- \`${address}\`: ${detail}`)
            .join("\n")}`,
        ]
      : []),
  ].join("\n\n");
}

const reporting = new Set<string>();

export const QA_EFFECTS = {
  "start-qa": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { surface, actorId }: SpecContext,
  ): Promise<ControlEffect> => {
    const sourceRunId = await sourceOf(store, projectId, input);
    const spec = await specOf(store, projectId, input.specId, sourceRunId);
    const document = spec?.turns.find(
      ({ version }) => version === spec.currentVersion,
    )?.document;
    const criteria = document?.criteria ?? [];
    let plan: QaPlan = document?.qa ?? { intentions: [], checks: [] };
    if (input.plan !== undefined) {
      const parsed = validateQaPlan(input.plan, criteria.length);
      if (!parsed.ok) throw refuse(parsed.error);
      ({ plan } = parsed);
    }
    let address: string | null = null;
    if (input.address !== undefined) {
      if (!URL.canParse(String(input.address)))
        throw refuse("address precisa ser um endereço, como https://…");
      address = new URL(String(input.address)).origin;
    }
    const opened = await openAssessment(store, {
      projectId,
      sourceRunId,
      specId: spec?.id ?? null,
      retestOf: null,
      address,
      criteria,
      plan,
      // Only a person says what the product should do: by approving the Spec,
      // or by writing the plan. A request through MCP may come from an agent.
      hypothesis:
        input.plan === undefined
          ? !document?.qa?.intentions.length || spec?.approvedVersion === null
          : surface === "mcp",
      createdBy: actorId,
    });
    if (!opened.ok) throw refuse(opened.error);
    return {
      choice: "qa-started",
      ...(sourceRunId ? { runId: sourceRunId } : {}),
      result: { assessmentId: opened.id },
    };
  },
  "confirm-qa": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { surface }: SpecContext,
  ): Promise<ControlEffect> => {
    if (surface === "mcp")
      throw refuse("só uma pessoa confirma intenções, pelo painel ou pela CLI");
    const { id, plan, hypothesis, status } = await assessmentOf(
      store,
      projectId,
      input.assessmentId,
    );
    if (!hypothesis) throw refuse("estas intenções já foram confirmadas");
    if (plan.intentions.length === 0)
      throw refuse("o agente ainda não propôs intenções");
    await store.updateQaAssessment(id, { hypothesis: false });
    if (status === "finished") await rejudge(store, id);
    else await advanceQa(store, id);
    return { choice: "qa-confirmed", result: { assessmentId: id } };
  },
  "report-qa": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
    { github }: SpecContext,
  ): Promise<ControlEffect> => {
    const assessment = await assessmentOf(store, projectId, input.assessmentId);
    const { id, sourceRunId } = assessment;
    if (assessment.verdict !== "failed")
      throw refuse("só uma avaliação reprovada gera correção");
    if (reporting.has(id))
      throw refuse("esta avaliação já está sendo relatada");
    reporting.add(id);
    try {
      const body = renderQaIssue(assessment);
      const project = await store.getProject(projectId);
      const repository = parseGitHubProjectConfig(project?.github)?.repository;
      let { issueNumber, reworkRunId } = assessment;
      if (!issueNumber && github && repository) {
        const issue = await github.createIssue({
          repository,
          title: `QA: ${assessment.outcome!.reasons[0]!.slice(0, 120)}`,
          body,
        });
        issueNumber = issue.number;
        await store.updateQaAssessment(id, { issueNumber });
      }
      if (!reworkRunId && sourceRunId) {
        const browse = parseBrowsePolicy(project?.policy ?? {});
        const testDir = browse.ok ? browse.browse?.testDir : null;
        const rework = await store.requestRework({
          runId: sourceRunId,
          projectId,
          findings: [
            {
              severity: "high",
              file: ".",
              line: null,
              description: `${body}\n\nCorrija a causa na tela ou na função e inclua um teste de cada defeito${testDir ? ` em ${testDir}` : ""}. Não mude o teste para aceitar o defeito.`,
              evidence: `Avaliação de QA ${id}`,
            },
          ],
        });
        reworkRunId = rework.reworkRunId;
        await store.updateQaAssessment(id, { reworkRunId: reworkRunId! });
      }
      if (!issueNumber && !reworkRunId)
        throw refuse(
          "sem GitHub configurado e sem entrega de origem, não há onde pedir a correção",
        );
      return {
        choice: "qa-reported",
        ...(reworkRunId ? { runId: reworkRunId } : {}),
        result: { assessmentId: id, issueNumber, reworkRunId },
      };
    } finally {
      reporting.delete(id);
    }
  },
  "stop-qa": async (
    store: FactoryStore,
    projectId: string,
    input: Input,
  ): Promise<ControlEffect> => {
    const { id, executions } = await assessmentOf(
      store,
      projectId,
      input.assessmentId,
    );
    if (!(await store.updateQaAssessment(id, { stop: true })))
      throw refuse("a avaliação já terminou");
    for (const { runId, runStatus } of executions)
      if (["queued", "assigned", "running"].includes(runStatus))
        await store
          .cancelRun({ runId, projectId, reason: String(input.reason) })
          .catch((error: unknown) => {
            // It ended in the meantime.
            if (!(error instanceof StoreError)) throw error;
          });
    return { choice: "qa-stopped", result: { assessmentId: id } };
  },
};
