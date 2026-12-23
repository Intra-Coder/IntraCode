import {
  RETENTION_ITEM_KINDS,
  formatApprovedReferenceLine,
  formatBytes,
  formatPendingSummaryLines,
  formatRunnerSignals,
  formatVisualEvidenceDerivativeLine,
  formatVisualEvidenceLine,
  formatVisualReviewFindingLine,
  formatVisualReviewLine,
  type ApprovedReferenceLineView,
  type DecisionObservationMetrics,
  type DecisionObservationRecord,
  type PendingResourceSummary,
  type RetentionItemKind,
  type RetentionPolicy,
  type RetentionStatus,
  type VisualEvidenceLineView,
  type VisualReviewFinding,
  type VisualReviewLineView,
  type VisualReviewReference,
} from "@software-factory/core";

export type StatusVisualEvidenceView = VisualEvidenceLineView & {
  id?: string;
  derivatives?: Array<VisualEvidenceLineView & { id?: string }>;
};

export interface StatusVisualCaptureScenarioView {
  scenario?: unknown;
  device?: {
    name?: unknown;
    viewportWidth?: unknown;
    viewportHeight?: unknown;
    pixelRatio?: unknown;
  } | null;
  steps?: unknown;
  expectedResult?: unknown;
}

export interface StatusVisualCaptureContractView {
  version?: number;
  kind?: string;
  scenarios?: StatusVisualCaptureScenarioView[];
}

export interface StatusVisualCaptureCoverageView {
  required?: number;
  covered?: number;
  missingScenarios?: string[];
  complete?: boolean;
  reasons?: string[];
}

export function formatVisualCaptureContractLines(
  contract?: StatusVisualCaptureContractView | null,
  coverage?: StatusVisualCaptureCoverageView | null,
): string[] {
  if (
    !contract ||
    typeof contract !== "object" ||
    !Array.isArray(contract.scenarios) ||
    contract.scenarios.length === 0
  )
    return [];
  const lines = [
    `Contrato de captura visual (${contract.scenarios.length} cenário(s)):`,
  ];
  for (const scenario of contract.scenarios) {
    if (!scenario || typeof scenario !== "object") continue;
    const device =
      scenario.device && typeof scenario.device === "object"
        ? scenario.device
        : {};
    const ratio =
      typeof device.pixelRatio === "number" && device.pixelRatio > 0
        ? ` @${device.pixelRatio}x`
        : "";
    const steps = Array.isArray(scenario.steps)
      ? scenario.steps.filter((step): step is string => typeof step === "string")
      : [];
    lines.push(
      `- ${typeof scenario.scenario === "string" ? scenario.scenario : "—"} · dispositivo ${typeof device.name === "string" ? device.name : "—"} ${device.viewportWidth ?? "?"}×${device.viewportHeight ?? "?"}${ratio} · passos: ${steps.join(" → ") || "—"} · esperado: ${typeof scenario.expectedResult === "string" ? scenario.expectedResult : "—"}`,
    );
  }
  if (coverage && typeof coverage === "object") {
    const required = coverage.required ?? contract.scenarios.length;
    const covered = coverage.covered ?? 0;
    if (coverage.complete === true) {
      lines.push(`Cobertura: ${covered}/${required} · completo`);
    } else {
      const missing = Array.isArray(coverage.missingScenarios)
        ? coverage.missingScenarios
        : [];
      lines.push(
        `Cobertura: ${covered}/${required} · faltam ${missing.join(", ") || "—"}`,
      );
    }
  }
  return lines;
}

export type StatusApprovedReferenceView = ApprovedReferenceLineView & {
  id?: string;
};

export function formatApprovedReferencesLines(
  references?: StatusApprovedReferenceView[] | null,
): string[] {
  const items = Array.isArray(references)
    ? references.filter((entry) => entry && typeof entry === "object")
    : [];
  const lines = [`Referências aprovadas (${items.length}):`];
  for (const item of items) {
    lines.push(
      `- ${item.id ? `${item.id} ` : ""}${formatApprovedReferenceLine(item)}`,
    );
  }
  return lines;
}

export function formatVisualEvidenceLines(
  evidence?: StatusVisualEvidenceView[] | null,
): string[] {
  const items = Array.isArray(evidence)
    ? evidence.filter((entry) => entry && typeof entry === "object")
    : [];
  const lines = [`Evidências visuais (${items.length}):`];
  for (const item of items) {
    lines.push(
      `- ${item.id ? `${shortId(item.id)} ` : ""}${formatVisualEvidenceLine(item)}`,
    );
    const derivatives = Array.isArray(item.derivatives)
      ? item.derivatives.filter((entry) => entry && typeof entry === "object")
      : [];
    for (const derivative of derivatives) {
      lines.push(
        `  - ${derivative.id ? `${shortId(derivative.id)} ` : ""}${formatVisualEvidenceDerivativeLine(derivative)}`,
      );
    }
  }
  return lines;
}


export interface StatusVisualReviewCaptureView {
  evidenceId?: unknown;
  scenario?: unknown;
  device?: unknown;
  format?: unknown;
  width?: unknown;
  height?: unknown;
  checksum?: unknown;
  baseRef?: unknown;
  baseCommit?: unknown;
  evaluatedCommit?: unknown;
  referenceId?: unknown;
  referenceVersion?: unknown;
}

export type StatusVisualReviewView = VisualReviewLineView & {
  id?: string;
  status?: unknown;
  verdict?: unknown;
  references?: VisualReviewReference[];
  captures?: StatusVisualReviewCaptureView[];
  findings?: VisualReviewFinding[];
  [key: string]: unknown;
};

function visualReviewDeviceLabel(raw: unknown): string {
  const device =
    raw && typeof raw === "object"
      ? (raw as Record<string, unknown>)
      : {};
  const ratio =
    typeof device.pixelRatio === "number" && device.pixelRatio > 0
      ? ` @${device.pixelRatio}x`
      : "";
  return `${device.name ?? "—"} ${device.viewportWidth ?? "?"}×${device.viewportHeight ?? "?"}${ratio}`;
}

export function formatVisualReviewLines(
  review?: StatusVisualReviewView | null,
): string[] {
  if (!review || typeof review !== "object") return ["Revisão visual: —"];
  const lines = [`- ${formatVisualReviewLine(review)}`];
  const references = Array.isArray(review.references) ? review.references : [];
  for (const reference of references) {
    if (!reference || typeof reference !== "object") continue;
    lines.push(
      `  referência v${reference.referenceVersion ?? "?"} ${reference.referenceId ?? "—"} · cenário ${reference.scenario ?? "—"} · dispositivo ${visualReviewDeviceLabel(reference.device)} · ${reference.width ?? "?"}×${reference.height ?? "?"} · sha256 ${reference.checksum ?? "—"}`,
    );
  }
  const captures = Array.isArray(review.captures) ? review.captures : [];
  for (const capture of captures) {
    if (!capture || typeof capture !== "object") continue;
    lines.push(
      `  captura ${capture.scenario ?? "—"} · dispositivo ${visualReviewDeviceLabel(capture.device)} · ${capture.width ?? "?"}×${capture.height ?? "?"} · formato ${capture.format ?? "—"} · sha256 ${capture.checksum ?? "—"} · base ${capture.baseRef ?? "—"}@${capture.baseCommit ?? "—"} · commit ${capture.evaluatedCommit ?? "—"} · referência v${capture.referenceVersion ?? "?"} ${capture.referenceId ?? "—"}`,
    );
  }
  const findings = Array.isArray(review.findings) ? review.findings : [];
  for (const finding of findings) {
    lines.push(`  - ${formatVisualReviewFindingLine(finding)}`);
  }
  return lines;
}

export interface StatusRunnerMetrics {
  stage?: string;
  pending?: number;
  pendingResources?: PendingResourceSummary;
  freeDiskMb?: number;
  availableMemoryMb?: number;
  cpuCount?: number;
  load1?: number;
  [key: string]: unknown;
}

export interface StatusRunnerView {
  id: string;
  name: string;
  lastSeen: string;
  metrics?: StatusRunnerMetrics;
}

export interface StatusPublicationView {
  branch?: string;
  commitSha?: string;
  remoteCommitSha?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  status?: string;
  repository?: string | null;
  [key: string]: unknown;
}

export function formatPublicationSummary(
  publication?: StatusPublicationView | null,
): string {
  if (!publication) return "—";
  const parts: string[] = [];
  if (publication.branch) parts.push(`branch ${publication.branch}`);
  if (publication.commitSha)
    parts.push(`commit ${String(publication.commitSha).slice(0, 12)}`);
  if (publication.prNumber != null || publication.prUrl) {
    const number =
      publication.prNumber != null ? ` #${publication.prNumber}` : "";
    const url = publication.prUrl ? ` ${publication.prUrl}` : "";
    parts.push(`PR${number}${url}`);
  }
  if (publication.status && publication.status !== "published")
    parts.push(`status ${publication.status}`);
  return parts.length ? parts.join(" · ") : "—";
}

export interface StatusProofView {
  id?: string;
  kind?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  validity?: string;
  staleReason?: string | null;
  invalidatedByCommit?: string | null;
  staleDetails?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface StatusVisualReviewAcceptanceView {
  required?: boolean;
  allowed?: boolean;
  validity?: string | null;
  staleReason?: string | null;
  reasons?: string[];
  missingScenarios?: string[];
  [key: string]: unknown;
}

export interface StatusProofReadinessView {
  allowed?: boolean;
  mode?: string;
  reasons?: string[];
  requiredAction?: string | null;
  missingKinds?: string[];
  staleProofs?: Array<{ kind?: string; reasons?: string[] }>;
  visualReview?: StatusVisualReviewAcceptanceView | null;
  error?: string | null;
  [key: string]: unknown;
}

function formatVisualReviewGate(
  gate?: StatusVisualReviewAcceptanceView | null,
): string | null {
  if (!gate || gate.required === false) return null;
  if (gate.allowed === true) return "revisão visual current";
  if (gate.validity === "stale")
    return `revisão visual stale (${gate.staleReason ?? "stale"})`;
  if (
    Array.isArray(gate.reasons) &&
    gate.reasons.includes("missing-visual-review")
  )
    return "revisão visual ausente";
  const reasons = Array.isArray(gate.reasons) ? gate.reasons.join(", ") : "";
  return `revisão visual recusada${reasons ? ` (${reasons})` : ""}`;
}

function shortCommit(value: unknown): string {
  return typeof value === "string" && value.length > 0
    ? value.slice(0, 12)
    : "—";
}

function shortId(value: unknown): string {
  return typeof value === "string" && value.length > 0
    ? value.slice(0, 8)
    : "—";
}

export function formatProofStatusLine(proof: StatusProofView): string {
  const kind = proof.kind ?? "proof";
  const stale = proof.validity === "stale";
  const validity = stale ? "stale" : "current";
  const parts = [
    stale
      ? `${kind}: ${validity} (${proof.staleReason ?? "stale"})`
      : `${kind}: ${validity}`,
    `base ${proof.baseRef ?? "—"}@${shortCommit(proof.baseCommit)}`,
    `avaliado ${shortCommit(proof.evaluatedCommit)}`,
  ];
  const currentBaseCommit = proof.staleDetails?.currentBaseCommit;
  if (stale && typeof currentBaseCommit === "string" && currentBaseCommit)
    parts.push(`base atual ${shortCommit(currentBaseCommit)}`);
  else if (stale && proof.invalidatedByCommit)
    parts.push(`base atual ${shortCommit(proof.invalidatedByCommit)}`);
  return parts.join(" · ");
}

export function formatProofReadiness(
  mode: "acceptance" | "integration" | string,
  decision?: StatusProofReadinessView | null,
): string {
  const label = mode === "acceptance" ? "Aceite" : "Integração";
  if (!decision) return `${label}: indisponível`;
  if (decision.allowed === true)
    return `${label}: permitido · provas atuais`;
  const reasons = (decision.reasons ?? []).join(", ") || "não permitido";
  const parts = [`${label}: recusado · ${reasons}`];
  if (decision.requiredAction)
    parts.push(`ação ${decision.requiredAction}`);
  if (decision.missingKinds?.length)
    parts.push(`faltam ${decision.missingKinds.join(", ")}`);
  if (decision.staleProofs?.length)
    parts.push(
      `obsoletas ${decision.staleProofs
        .map(
          (entry) =>
            `${entry.kind ?? "prova"}(${(entry.reasons ?? []).join("+")})`,
        )
        .join(", ")}`,
    );
  return parts.join(" · ");
}

export interface DecisionDefinitionView {
  definitionId: string;
  version: number;
  hash: string;
  title?: string;
  description?: string | null;
  question?: string;
  alternatives?: Array<{
    id?: string;
    label?: string;
    description?: string | null;
  }>;
  thresholds?: Array<{
    id?: string;
    metric?: string;
    operator?: string;
    value?: number;
    description?: string | null;
  }>;
  usedAt?: string | null;
  createdAt?: string;
}

export function formatDecisionDefinitionSummary(
  definition: DecisionDefinitionView,
): string {
  return `${definition.definitionId} v${definition.version} · hash ${definition.hash.slice(0, 12)} · usado ${definition.usedAt ?? "—"}`;
}

export function formatDecisionDefinitionLines(
  definition: DecisionDefinitionView,
): string[] {
  const alternatives = (definition.alternatives ?? [])
    .map((alternative) => `${alternative.id ?? "?"} (${alternative.label ?? "?"})`)
    .join(", ");
  const thresholds = (definition.thresholds ?? [])
    .map(
      (threshold) =>
        `${threshold.id ?? "?"} ${threshold.metric ?? "?"} ${threshold.operator ?? "?"} ${threshold.value ?? "?"}`,
    )
    .join(", ");
  return [
    `${definition.definitionId} v${definition.version} · hash ${definition.hash} · usado ${definition.usedAt ?? "—"}`,
    `título: ${definition.title ?? "—"}`,
    `pergunta: ${definition.question ?? "—"}`,
    `alternativas: ${alternatives || "—"}`,
    `limiares: ${thresholds || "—"}`,
  ];
}

export interface DecisionObservationConfigView {
  projectId: string;
  enabled: boolean;
  config: {
    definitionId: string;
    definitionVersion: number;
  } | null;
  definition?: {
    definitionId: string;
    version: number;
    hash: string;
  } | null;
}

export interface DecisionActivationConfigView {
  projectId: string;
  enabled: boolean;
  config: {
    definitionId: string;
    definitionVersion: number;
    definitionHash: string;
    evaluationId: string;
    model: { id: string; version: string };
    decidedBy: string;
    reason: string | null;
    activatedAt: string;
  } | null;
  definition?: {
    definitionId: string;
    version: number;
    hash: string;
  } | null;
  evaluation?: {
    id: string;
    definition?: { id: string; version: number; hash: string };
    model?: { id: string; version: string };
  } | null;
}

export function formatDecisionActivationConfig(
  view: DecisionActivationConfigView,
): string {
  if (!view.enabled || !view.config) {
    return `Ativação de Modelo de decisão ${view.projectId}: desativada`;
  }
  const hash = view.definition?.hash ?? view.config.definitionHash;
  const reason = view.config.reason ? ` · motivo ${view.config.reason}` : "";
  return `Ativação de Modelo de decisão ${view.projectId}: ativa · definição ${view.config.definitionId} v${view.config.definitionVersion} · hash ${hash.slice(0, 12)} · avaliação ${view.config.evaluationId} · modelo ${view.config.model.id}@${view.config.model.version} · decidido por ${view.config.decidedBy}${reason}`;
}

export function formatDecisionObservationConfig(
  view: DecisionObservationConfigView,
): string {
  if (!view.enabled || !view.config) {
    return `Modo de observação ${view.projectId}: desativado`;
  }
  const hash = view.definition?.hash
    ? ` · hash ${view.definition.hash.slice(0, 12)}`
    : "";
  return `Modo de observação ${view.projectId}: ativo · definição ${view.config.definitionId} v${view.config.definitionVersion}${hash}`;
}

function formatCost(cost: DecisionObservationRecord["cost"]): string {
  if (!cost) return "—";
  return `${cost.amount} ${cost.currency}`;
}

function agreementLabel(record: DecisionObservationRecord): string {
  if (!record.agreement) return "—";
  if (!record.agreement.comparable) return record.agreement.basis;
  return record.agreement.agreed === true ? "true" : "false";
}

export function formatDecisionObservationSummary(
  record: DecisionObservationRecord,
): string {
  const model = record.model
    ? `${record.model.id}@${record.model.version}`
    : "—";
  const recommendation = record.recommendation?.recommendedAlternative ?? "—";
  const choice = `${record.effectiveChoice.modelTier}/${record.effectiveChoice.effort ?? "—"}`;
  return `${record.runId}  ${record.status.padEnd(9)}  ${record.definitionId} v${record.definitionVersion}  model=${model}  rec=${recommendation}  choice=${choice}  agreement=${agreementLabel(record)}  latency=${record.latencyMs ?? "—"}ms  cost=${formatCost(record.cost)}  failure=${record.failure?.reason ?? "—"}`;
}

export function formatDecisionObservationLines(
  record: DecisionObservationRecord,
): string[] {
  const model = record.model
    ? `${record.model.id}@${record.model.version}`
    : "—";
  const recommendation = record.recommendation
    ? `${record.recommendation.recommendedAlternative} (${Math.round(record.recommendation.confidence * 100)}%)`
    : "—";
  const choice = `${record.effectiveChoice.modelTier}/${record.effectiveChoice.effort ?? "—"}`;
  const choiceLabel =
    record.effectiveChoice.source === "decision-model"
      ? "escolha efetiva"
      : "escolha determinística";
  const failure = record.failure
    ? `${record.failure.reason}${record.failure.message ? ` — ${record.failure.message}` : ""}`
    : "—";
  return [
    `Observação: ${record.status} · modo=${record.mode} · definição ${record.definitionId} v${record.definitionVersion} · hash ${record.definitionHash.slice(0, 12)} · modelo ${model}`,
    `  recomendação ${recommendation} · ${choiceLabel} ${choice} · concordância ${agreementLabel(record)} · latência ${record.latencyMs ?? "—"}ms · custo ${formatCost(record.cost)}`,
    `  resultado ${record.outcome ? `${record.outcome.status}${record.outcome.successful ? " (sucesso)" : ""}` : "—"} · limpeza ${record.cleanup ? `${record.cleanup.state}${record.cleanup.worktreeRemoved === null ? "" : ` (worktree removida=${record.cleanup.worktreeRemoved ? "sim" : "não"})`}` : "—"} · falha ${failure}`,
  ];
}

export function formatDecisionObservationMetrics(
  metrics: DecisionObservationMetrics,
): string[] {
  const agreement = metrics.agreement;
  const rate =
    agreement.rate === null
      ? "—"
      : `${Math.round(agreement.rate * 10000) / 100}%`;
  const costs = Object.entries(metrics.cost.totalByCurrency)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currency, amount]) => `${currency}=${amount}`)
    .join(", ");
  const failures = Object.entries(metrics.failures.byReason)
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([reason, count]) => `${reason}=${count}`)
    .join(", ");
  return [
    `Observações: total=${metrics.total} · recomendadas=${metrics.recommended} · fallback=${metrics.fallback} · pendentes=${metrics.pending}`,
    `Concordância: ${agreement.agreed}/${agreement.comparable} (${rate}) · concordantes=${agreement.agreed} · divergentes=${agreement.disagreed}`,
    `Latência: amostras=${metrics.latency.samples} · média=${metrics.latency.averageMs ?? "—"}ms · máxima=${metrics.latency.maxMs ?? "—"}ms`,
    `Custo: reportado=${metrics.cost.reported}${costs ? ` · ${costs}` : ""}`,
    `Falhas: ${metrics.failures.total}${failures ? ` · ${failures}` : ""}`,
  ];
}

export interface HistoricalCaseSetView {
  setId: string;
  version: number;
  hash: string;
  title?: string;
  description?: string | null;
  createdAt?: string;
  cases?: Array<{
    caseId?: string;
    runId?: string;
    input?: {
      ticket?: { ref?: string; title?: string };
      run?: { task?: string; status?: string };
    };
    outcome?: {
      status?: string;
      effectiveModelTier?: string;
      failureCategory?: string | null;
      failureCause?: string | null;
    };
  }>;
}

export function formatHistoricalCaseSetSummary(
  caseSet: HistoricalCaseSetView,
): string {
  return `${caseSet.setId} v${caseSet.version} · hash ${caseSet.hash.slice(0, 12)} · ${caseSet.cases?.length ?? 0} casos`;
}

export function formatHistoricalCaseSetLines(
  caseSet: HistoricalCaseSetView,
): string[] {
  const lines = [
    `${caseSet.setId} v${caseSet.version} · hash ${caseSet.hash} · ${caseSet.cases?.length ?? 0} casos`,
    `título: ${caseSet.title ?? "—"}`,
    `descrição: ${caseSet.description ?? "—"}`,
  ];
  for (const entry of caseSet.cases ?? []) {
    const outcome = entry.outcome ?? {};
    const failure =
      outcome.failureCategory != null
        ? `, ${outcome.failureCategory}/${outcome.failureCause ?? "—"}`
        : "";
    lines.push(
      `  ${entry.caseId ?? "?"} · ticket ${entry.input?.ticket?.ref ?? "—"} (${entry.input?.ticket?.title ?? "—"}) · ${entry.input?.run?.task ?? "—"}/${entry.input?.run?.status ?? "—"} → desfecho ${outcome.status ?? "—"} (tier ${outcome.effectiveModelTier ?? "—"}${failure})`,
    );
  }
  return lines;
}

export interface DecisionEvaluationSummaryView {
  totalCases?: number;
  recommendedCases?: number;
  failedCases?: number;
  failuresByReason?: Record<string, number>;
  agreement?: {
    comparableCases?: number;
    agreedCases?: number;
    agreementRate?: number | null;
  };
  latency?: { totalMs?: number; averageMs?: number; maxMs?: number };
  cost?: {
    currency?: string;
    measuredCases?: number;
    totalUsd?: number | null;
    averageUsd?: number | null;
  };
}

export interface DecisionEvaluationCaseView {
  caseId?: string;
  runId?: string;
  status?: string;
  recommendedAlternative?: string | null;
  alternativeLabel?: string | null;
  outcomeAlternative?: string | null;
  outcome?: { status?: string; effectiveModelTier?: string };
  agreed?: boolean | null;
  failure?: { reason?: string } | null;
  latencyMs?: number;
  costUsd?: number | null;
}

export interface DecisionEvaluationView {
  id: string;
  createdAt?: string;
  definition: { id?: string; version?: number; hash?: string };
  caseSet: { id?: string; version?: number; hash?: string };
  model: { id?: string; version?: string };
  cases?: DecisionEvaluationCaseView[];
  summary?: DecisionEvaluationSummaryView;
  advisoryOnly?: boolean;
  authorizesEffect?: boolean;
}

function formatAgreement(
  agreement: DecisionEvaluationSummaryView["agreement"],
): string {
  const rate = agreement?.agreementRate;
  if (rate === null || rate === undefined) return "—";
  return `${Math.round(rate * 100)}% (${agreement?.agreedCases ?? 0}/${agreement?.comparableCases ?? 0})`;
}

function formatEvaluationCost(
  cost: DecisionEvaluationSummaryView["cost"],
): string {
  if (!cost || cost.totalUsd === null || cost.totalUsd === undefined) return "—";
  const average =
    cost.averageUsd !== null && cost.averageUsd !== undefined
      ? ` (avg $${cost.averageUsd.toFixed(4)})`
      : "";
  return `$${cost.totalUsd.toFixed(4)}${average}`;
}

function formatEvaluationLatency(
  latency: DecisionEvaluationSummaryView["latency"],
): string {
  if (
    !latency ||
    latency.totalMs === undefined ||
    latency.averageMs === undefined ||
    latency.maxMs === undefined
  ) {
    return "—";
  }
  return `${latency.totalMs.toFixed(1)}ms (avg ${latency.averageMs.toFixed(1)}ms, max ${latency.maxMs.toFixed(1)}ms)`;
}

function formatEvaluationFailures(
  failedCases: number | undefined,
  failuresByReason: Record<string, number> | undefined,
): string {
  const total = failedCases ?? 0;
  const entries = Object.entries(failuresByReason ?? {}).sort(([left], [right]) =>
    left.localeCompare(right),
  );
  if (!entries.length) return String(total);
  return `${total} (${entries.map(([reason, count]) => `${reason}=${count}`).join(",")})`;
}

function evaluationMetricsParts(
  view: Pick<DecisionEvaluationView, "summary"> & {
    agreement?: DecisionEvaluationSummaryView["agreement"];
    cost?: DecisionEvaluationSummaryView["cost"];
    latency?: DecisionEvaluationSummaryView["latency"];
    failures?: { total?: number; byReason?: Record<string, number> };
  },
): string {
  const agreement =
    view.agreement ?? view.summary?.agreement;
  const cost = view.cost ?? view.summary?.cost;
  const latency = view.latency ?? view.summary?.latency;
  const failures = view.failures
    ? formatEvaluationFailures(
        view.failures.total,
        view.failures.byReason,
      )
    : formatEvaluationFailures(
        view.summary?.failedCases,
        view.summary?.failuresByReason,
      );
  return `concordância ${formatAgreement(agreement)} · custo ${formatEvaluationCost(cost)} · latência ${formatEvaluationLatency(latency)} · falhas ${failures}`;
}

export function formatDecisionEvaluationSummary(
  evaluation: DecisionEvaluationView,
): string {
  return `${evaluation.id} · ${evaluation.model.id ?? "?"}@${evaluation.model.version ?? "?"} · def ${evaluation.definition.id ?? "?"} v${evaluation.definition.version ?? "?"} · conjunto ${evaluation.caseSet.id ?? "?"} v${evaluation.caseSet.version ?? "?"} · ${evaluationMetricsParts(evaluation)}`;
}

export function formatDecisionEvaluationLines(
  evaluation: DecisionEvaluationView,
): string[] {
  const lines = [
    `avaliação: ${evaluation.id} (${evaluation.createdAt ?? "—"})`,
    `modelo: ${evaluation.model.id ?? "?"}@${evaluation.model.version ?? "?"}`,
    `definição: ${evaluation.definition.id ?? "?"} v${evaluation.definition.version ?? "?"} · hash ${evaluation.definition.hash ?? "—"}`,
    `conjunto: ${evaluation.caseSet.id ?? "?"} v${evaluation.caseSet.version ?? "?"} · hash ${evaluation.caseSet.hash ?? "—"}`,
    `resumo: ${evaluationMetricsParts(evaluation)}`,
    `advisoryOnly: ${evaluation.advisoryOnly === false ? "não" : "sim"} · authorizesEffect: ${evaluation.authorizesEffect === true ? "sim" : "não"}`,
  ];
  for (const entry of evaluation.cases ?? []) {
    const recommendation =
      entry.recommendedAlternative === null ||
      entry.recommendedAlternative === undefined
        ? "—"
        : `${entry.recommendedAlternative}${entry.alternativeLabel ? ` (${entry.alternativeLabel})` : ""}`;
    const outcomeStatus = entry.outcome?.status ?? "—";
    const outcome = entry.outcomeAlternative
      ? `${outcomeStatus} (${entry.outcomeAlternative})`
      : outcomeStatus;
    const agreed =
      entry.agreed === true ? "sim" : entry.agreed === false ? "não" : "—";
    const status = entry.failure?.reason
      ? `${entry.status ?? "failed"}/${entry.failure.reason}`
      : entry.status ?? "—";
    const latency =
      entry.latencyMs === undefined
        ? "—"
        : `${entry.latencyMs.toFixed(1)}ms`;
    const cost =
      entry.costUsd === null || entry.costUsd === undefined
        ? ""
        : ` · custo $${entry.costUsd.toFixed(4)}`;
    lines.push(
      `  ${entry.caseId ?? "?"} · recomendação ${recommendation} · desfecho ${outcome} · concordância ${agreed} · ${status} · latência ${latency}${cost}`,
    );
  }
  return lines;
}

export interface DecisionEvaluationComparisonRow {
  evaluationId: string;
  createdAt?: string;
  definition: { id?: string; version?: number; hash?: string };
  caseSet?: { id?: string; version?: number; hash?: string };
  model: { id?: string; version?: string };
  totalCases?: number;
  recommendedCases?: number;
  agreement?: DecisionEvaluationSummaryView["agreement"];
  cost?: DecisionEvaluationSummaryView["cost"];
  latency?: DecisionEvaluationSummaryView["latency"];
  failures?: { total?: number; byReason?: Record<string, number> };
  advisoryOnly?: boolean;
  authorizesEffect?: boolean;
}

export interface DecisionEvaluationComparisonView {
  caseSet: { id: string; version?: number | null };
  evaluations: DecisionEvaluationComparisonRow[];
}

export function formatDecisionEvaluationComparisonRow(
  row: DecisionEvaluationComparisonRow,
): string {
  return `${row.evaluationId} · ${row.model.id ?? "?"}@${row.model.version ?? "?"} · def ${row.definition.id ?? "?"} v${row.definition.version ?? "?"} · ${evaluationMetricsParts({
    summary: undefined,
    agreement: row.agreement,
    cost: row.cost,
    latency: row.latency,
    failures: row.failures,
  })}`;
}

export function formatDecisionEvaluationComparison(
  comparison: DecisionEvaluationComparisonView,
): string[] {
  const lines = [
    `Comparação — conjunto ${comparison.caseSet.id} v${comparison.caseSet.version ?? "—"} (${comparison.evaluations.length} avaliações)`,
  ];
  if (!comparison.evaluations.length) {
    lines.push("Nenhuma avaliação registrada para este conjunto ainda.");
  } else {
    for (const row of comparison.evaluations)
      lines.push(formatDecisionEvaluationComparisonRow(row));
  }
  return lines;
}

export interface StatusAcceptanceStateView extends StatusProofReadinessView {
  state?: string | null;
  stateLabel?: string | null;
  states?: Array<{
    state?: string;
    label?: string;
    achieved?: boolean;
    implemented?: boolean;
    reason?: string | null;
  }>;
  [key: string]: unknown;
}

export function formatAcceptanceState(
  decision?: StatusAcceptanceStateView | null,
): string {
  if (!decision || !decision.state) return "Estado de aceite: —";
  const label = decision.stateLabel ?? decision.state;
  const parts = [`Estado de aceite: ${label} (${decision.state})`];
  if (decision.allowed === true) parts.push("permitido");
  else if (decision.allowed === false) {
    const reasons = (decision.reasons ?? []).join(", ");
    parts.push(`recusado${reasons ? ` · ${reasons}` : ""}`);
  }
  if (decision.missingKinds?.length)
    parts.push(`faltam ${decision.missingKinds.join(", ")}`);
  if (decision.requiredAction)
    parts.push(`ação ${decision.requiredAction}`);
  const visual = formatVisualReviewGate(decision.visualReview);
  if (visual) parts.push(visual);
  return parts.join(" · ");
}

export interface StatusReviewIdentityView {
  runId?: string;
  runnerId?: string;
  role?: string;
  harness?: string;
  agent?: string;
  [key: string]: unknown;
}

export interface StatusReviewView {
  status?: string;
  verdict?: string | null;
  sourceRunId?: string;
  reviewRunId?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  diffChecksum?: string;
  reviewer?: StatusReviewIdentityView | null;
  checks?: Array<{ status?: string; [key: string]: unknown }>;
  findings?: Array<{
    severity?: string;
    file?: string;
    line?: number | null;
    description?: string;
    evidence?: string;
    [key: string]: unknown;
  }>;
  rejectionReasons?: string[];
  failure?: { category?: string; cause?: string; [key: string]: unknown } | null;
  [key: string]: unknown;
}

export function formatReviewStatusLine(
  review?: StatusReviewView | null,
): string {
  if (!review) return "Revisão: —";
  const status = review.verdict ?? review.status ?? "scheduled";
  const parts = [`Revisão: ${status}`];
  if (typeof review.evaluatedCommit === "string" && review.evaluatedCommit)
    parts.push(`avaliado ${shortCommit(review.evaluatedCommit)}`);
  if (typeof review.baseRef === "string" && review.baseRef)
    parts.push(
      `base ${review.baseRef}@${shortCommit(review.baseCommit)}`,
    );
  const reviewer = review.reviewer;
  if (reviewer && typeof reviewer === "object") {
    const actor = [reviewer.harness, reviewer.agent]
      .filter((value): value is string => typeof value === "string" && !!value)
      .join("/");
    parts.push(
      `revisor ${reviewer.runnerId ?? "—"}${actor ? ` (${actor})` : ""}`,
    );
  }
  if (Array.isArray(review.checks) && review.checks.length > 0) {
    const passed = review.checks.filter(
      (check) => check && check.status === "passed",
    ).length;
    parts.push(`verificações ${passed}/${review.checks.length}`);
  }
  if (Array.isArray(review.findings))
    parts.push(`achados ${review.findings.length}`);
  if (review.rejectionReasons?.length)
    parts.push(`motivos ${review.rejectionReasons.join(", ")}`);
  if (review.failure && typeof review.failure === "object") {
    const category = review.failure.category ?? "—";
    const cause = review.failure.cause ?? "—";
    parts.push(`falha ${category}/${cause}`);
  }
  if (typeof review.diffChecksum === "string" && review.diffChecksum)
    parts.push(`diff ${shortCommit(review.diffChecksum)}`);
  return parts.join(" · ");
}

export interface StatusValidationView {
  validationRunId?: string;
  sourceRunId?: string;
  reviewRunId?: string | null;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  sourceBaseRef?: string | null;
  sourceBaseCommit?: string | null;
  trigger?: string;
  conflictFiles?: string[];
  composedTree?: string | null;
  alreadyIntegrated?: boolean;
  requiredAction?: string | null;
  [key: string]: unknown;
}

export function formatValidationStatusLine(
  validation?: StatusValidationView | null,
): string {
  if (!validation) return "Validação: —";
  const status = validation.verdict ?? validation.status ?? "scheduled";
  const parts = [`Validação: ${status}`];
  if (validation.validationRunId)
    parts.push(`run ${shortId(validation.validationRunId)}`);
  if (validation.baseRef)
    parts.push(
      `base ${validation.baseRef}@${shortCommit(validation.baseCommit)}`,
    );
  if (validation.evaluatedCommit)
    parts.push(`avaliado ${shortCommit(validation.evaluatedCommit)}`);
  if (validation.trigger) parts.push(`gatilho ${validation.trigger}`);
  if (
    Array.isArray(validation.conflictFiles) &&
    validation.conflictFiles.length
  )
    parts.push(`conflitos ${validation.conflictFiles.join(", ")}`);
  const requiredAction =
    validation.requiredAction ??
    (validation.status === "conflict" ? "rework" : null);
  if (requiredAction) parts.push(`ação ${requiredAction}`);
  return parts.join(" · ");
}

export interface StatusIntegrationRecordView {
  branch?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  integratedCommit?: string;
  validationRunId?: string | null;
  status?: string;
  alreadyIntegrated?: boolean;
  cleanup?: {
    required?: boolean;
    status?: string;
    actions?: string[];
  };
  [key: string]: unknown;
}

export function formatIntegrationRecordLine(
  record?: StatusIntegrationRecordView | null,
): string {
  if (!record) return "Integração: não integrada";
  const parts = [`Integração: ${record.status ?? "integrated"}`];
  if (record.branch) parts.push(`branch ${record.branch}`);
  if (record.integratedCommit)
    parts.push(`commit ${shortCommit(record.integratedCommit)}`);
  if (record.evaluatedCommit)
    parts.push(`avaliado ${shortCommit(record.evaluatedCommit)}`);
  if (record.baseRef)
    parts.push(
      `base ${record.baseRef}@${shortCommit(record.baseCommit)}`,
    );
  if (record.validationRunId)
    parts.push(`validação ${shortId(record.validationRunId)}`);
  if (record.alreadyIntegrated === true) parts.push("já integrada");
  if (record.cleanup?.status) parts.push(`limpeza ${record.cleanup.status}`);
  return parts.join(" · ");
}

export interface StatusEnvironmentPublicationView {
  environment?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  status?: string;
  proofIds?: string[];
  cleanup?: {
    required?: boolean;
    status?: string;
    actions?: string[];
  };
  [key: string]: unknown;
}

export function formatEnvironmentPublicationLine(
  record?: StatusEnvironmentPublicationView | null,
): string {
  if (!record) return "Publicação: não publicada";
  const parts = [`Publicação: ${record.status ?? "published"}`];
  if (record.environment) parts.push(`ambiente ${record.environment}`);
  if (record.evaluatedCommit)
    parts.push(`commit ${shortCommit(record.evaluatedCommit)}`);
  if (record.baseRef)
    parts.push(`base ${record.baseRef}@${shortCommit(record.baseCommit)}`);
  if (Array.isArray(record.proofIds) && record.proofIds.length)
    parts.push(`provas ${record.proofIds.length}`);
  if (record.cleanup?.status) parts.push(`limpeza ${record.cleanup.status}`);
  return parts.join(" · ");
}

export interface StatusQueueView {
  projectId?: string;
  task?: string;
  status?: string;
  count?: number;
  updatedAt?: string;
  [key: string]: unknown;
}

export interface StatusQueueRegimeView {
  projectId?: string;
  regime?: string;
  implementationPaused?: boolean;
  threshold?: number;
  reviewQueueLength?: number;
  reviewQueueByTask?: Record<string, number>;
  pausedTasks?: string[];
  source?: string;
  reason?: string;
  updatedAt?: string;
  [key: string]: unknown;
}

export function formatQueueRegimeLine(
  regime: StatusQueueRegimeView,
): string {
  const paused =
    regime.implementationPaused === true || regime.regime === "paused";
  const parts = [
    `Fila ${regime.projectId ?? "—"}`,
    `regime ${regime.regime ?? (paused ? "paused" : "open")}`,
    `pausa de Implement ${paused ? "ativa" : "inativa"}`,
    `revisão/integração ${Number(regime.reviewQueueLength ?? 0)}/${Number(regime.threshold ?? 0)}`,
  ];
  if (Array.isArray(regime.pausedTasks) && regime.pausedTasks.length > 0)
    parts.push(`pausadas ${regime.pausedTasks.join(",")}`);
  if (typeof regime.source === "string" && regime.source)
    parts.push(`origem ${regime.source}`);
  if (typeof regime.reason === "string" && regime.reason)
    parts.push(`motivo ${regime.reason}`);
  return parts.join(" · ");
}

export function formatQueueLine(queue: StatusQueueView): string {
  return `${queue.projectId ?? "—"} · ${queue.task ?? "—"}/${queue.status ?? "—"}: ${Number(queue.count ?? 0)}`;
}

export interface StatusReworkView {
  id?: string;
  reviewRunId?: string;
  sourceRunId?: string;
  reworkRunId?: string | null;
  status?: string;
  attempt?: number;
  maxAttempts?: number;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  findings?: Array<Record<string, unknown>>;
  branchOwnerRunId?: string;
  commitSha?: string | null;
  publication?: StatusPublicationView | null;
  [key: string]: unknown;
}

export interface StatusLineageVisualReviewView {
  status?: unknown;
  verdict?: unknown;
  validity?: unknown;
  staleReason?: unknown;
  references?: Array<Record<string, unknown>>;
  captures?: Array<Record<string, unknown>>;
  findings?: unknown[];
  [key: string]: unknown;
}

export interface StatusLineageReviewStep {
  kind: "review";
  runId?: string;
  sourceRunId?: string;
  status?: string;
  verdict?: string | null;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  findings?: Array<Record<string, unknown>>;
  findingsCount?: number;
  reviewer?: StatusReviewIdentityView | null;
  visualReview?: StatusLineageVisualReviewView | null;
  [key: string]: unknown;
}

export interface StatusLineageReworkStep {
  kind: "rework";
  runId?: string | null;
  reviewRunId?: string;
  sourceRunId?: string;
  status?: string;
  attempt?: number;
  maxAttempts?: number;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  commitSha?: string | null;
  branchOwnerRunId?: string;
  publication?: StatusPublicationView | null;
  findings?: Array<Record<string, unknown>>;
  findingsCount?: number;
  captures?: Array<Record<string, unknown>>;
  visualCaptureContract?: {
    scenarios?: unknown[];
  } | null;
  [key: string]: unknown;
}

export interface StatusLineageCaptureStep {
  kind: "capture";
  id?: string;
  evidenceId?: string;
  runId?: string;
  scenario?: string;
  device?: unknown;
  format?: string;
  width?: number;
  height?: number;
  bytes?: number;
  checksum?: string;
  baseRef?: string;
  baseCommit?: string;
  evaluatedCommit?: string;
  role?: string;
  [key: string]: unknown;
}

export type StatusLineageStep =
  | StatusLineageReviewStep
  | StatusLineageReworkStep
  | StatusLineageCaptureStep;

export interface StatusLineageView {
  runId?: string;
  rootRunId?: string | null;
  attempts?: { used?: number; max?: number; exhausted?: boolean };
  steps?: StatusLineageStep[];
  [key: string]: unknown;
}

export function formatReworkStatusLine(
  rework?: StatusReworkView | null,
): string {
  if (!rework) return "Rework: —";
  const parts = [`Rework: ${rework.status ?? "—"}`];
  if (rework.attempt !== undefined)
    parts.push(`tentativa ${rework.attempt}/${rework.maxAttempts ?? "—"}`);
  if (rework.reviewRunId) parts.push(`revisão ${shortId(rework.reviewRunId)}`);
  if (rework.reworkRunId)
    parts.push(`run ${shortId(rework.reworkRunId)}`);
  if (rework.commitSha) parts.push(`commit ${shortCommit(rework.commitSha)}`);
  if (rework.evaluatedCommit)
    parts.push(`avaliado ${shortCommit(rework.evaluatedCommit)}`);
  if (Array.isArray(rework.findings))
    parts.push(`achados ${rework.findings.length}`);
  if (rework.publication)
    parts.push(formatPublicationSummary(rework.publication));
  return parts.join(" · ");
}

export function formatLineageSummary(
  lineage?: StatusLineageView | null,
): string {
  const steps = Array.isArray(lineage?.steps) ? lineage.steps : [];
  if (steps.length === 0) return "—";
  return steps
    .map((step) => {
      if (step.kind === "review") {
        const verdict = step.verdict ?? step.status ?? "—";
        const findings = Array.isArray(step.findings)
          ? step.findings.length
          : (step.findingsCount ?? 0);
        let summary = `revisão ${shortId(step.runId)}:${verdict}(${findings})`;
        const visual = step.visualReview;
        if (visual && typeof visual === "object") {
          const visualVerdict = visual.verdict ?? visual.status ?? "—";
          summary += ` · visual ${visualVerdict}`;
          if (typeof visual.validity === "string" && visual.validity)
            summary += ` (${visual.validity})`;
        }
        return summary;
      }
      if (step.kind === "capture") {
        const label = step.scenario ?? step.evidenceId ?? step.id ?? "—";
        const dimensions = `${step.width ?? "?"}×${step.height ?? "?"}`;
        const checksum =
          typeof step.checksum === "string" ? step.checksum.slice(0, 12) : "—";
        return `captura ${label} ${dimensions} ${checksum}`;
      }
      const run = step.runId ? shortId(step.runId) : "—";
      const attempt =
        step.attempt !== undefined
          ? ` ${step.attempt}/${step.maxAttempts ?? "—"}`
          : "";
      const commit = step.commitSha
        ? ` commit ${shortCommit(step.commitSha)}`
        : "";
      const captures =
        Array.isArray(step.captures) && step.captures.length > 0
          ? ` capturas ${step.captures.length}`
          : "";
      return `Rework ${run}:${step.status ?? "—"}${attempt}${commit}${captures}`;
    })
    .join(" → ");
}

export function formatReworkLineageLines(
  lineage?: StatusLineageView | null,
): string[] {
  const steps = Array.isArray(lineage?.steps) ? lineage.steps : [];
  if (steps.length === 0) return [];
  const lines: string[] = ["Linhagem:"];
  if (lineage?.attempts) {
    lines.push(
      `- tentativas ${lineage.attempts.used ?? 0}/${lineage.attempts.max ?? "—"}${lineage.attempts.exhausted ? " · esgotado" : ""}`,
    );
  }
  for (const step of steps) {
    if (step.kind === "review") {
      const findings = Array.isArray(step.findings)
        ? step.findings.length
        : (step.findingsCount ?? 0);
      const parts = [
        `- revisão ${shortId(step.runId)} ${step.verdict ?? step.status ?? "—"}`,
        `origem ${shortId(step.sourceRunId)}`,
        `avaliado ${shortCommit(step.evaluatedCommit)}`,
        `achados ${findings}`,
      ];
      const visual = step.visualReview;
      if (visual && typeof visual === "object") {
        const visualVerdict = visual.verdict ?? visual.status ?? "—";
        parts.push(`visual ${String(visualVerdict)}`);
        if (typeof visual.validity === "string" && visual.validity)
          parts.push(`validade ${visual.validity}`);
        if (typeof visual.staleReason === "string" && visual.staleReason)
          parts.push(`motivo ${visual.staleReason}`);
        const references = Array.isArray(visual.references)
          ? visual.references
          : [];
        if (references.length > 0) {
          parts.push(
            references
              .map(
                (reference) =>
                  `referência v${reference.referenceVersion ?? "?"} ${reference.referenceId ?? "—"}`,
              )
              .join(", "),
          );
        }
      }
      lines.push(parts.join(" · "));
      const visualFindings =
        visual && typeof visual === "object" && Array.isArray(visual.findings)
          ? visual.findings
          : [];
      for (const finding of visualFindings) {
        lines.push(`  - ${formatVisualReviewFindingLine(finding)}`);
      }
    } else if (step.kind === "capture") {
      lines.push(
        `- captura ${step.evidenceId ?? step.id ?? "—"} · cenário ${step.scenario ?? "—"} · dispositivo ${visualReviewDeviceLabel(step.device)} · ${step.width ?? "?"}×${step.height ?? "?"} · formato ${step.format ?? "—"} · sha256 ${step.checksum ?? "—"} · base ${step.baseRef ?? "—"}@${shortCommit(step.baseCommit)} · avaliado ${shortCommit(step.evaluatedCommit)}`,
      );
    } else {
      const parts = [
        `- Rework ${step.runId ? shortId(step.runId) : "—"}`,
        step.status ?? "—",
        `tentativa ${step.attempt ?? "—"}/${step.maxAttempts ?? "—"}`,
        `achado→Rework→commit→revisão`,
      ];
      if (step.commitSha) parts.push(`commit ${shortCommit(step.commitSha)}`);
      if (step.publication)
        parts.push(formatPublicationSummary(step.publication));
      const captures = Array.isArray(step.captures) ? step.captures : [];
      if (captures.length > 0) parts.push(`capturas ${captures.length}`);
      const scenarios = Array.isArray(step.visualCaptureContract?.scenarios)
        ? step.visualCaptureContract.scenarios.length
        : 0;
      if (scenarios > 0)
        parts.push(`contrato visual ${scenarios} cenário(s)`);
      lines.push(parts.join(" · "));
    }
  }
  return lines;
}

export interface StatusRetentionItemView {
  id: string;
  kind: RetentionItemKind;
  projectId?: string | null;
  runId?: string | null;
  runnerId?: string | null;
  source?: "orchestrator" | "runner";
  artifactKind?: string;
  status: RetentionStatus | "preserved" | "cleaned" | string;
  ttlSeconds?: number;
  ageSeconds?: number | null;
  expiresAt?: string | null;
  approximateBytes?: number;
  freedBytes?: number;
  reason?: string;
  reasons?: string[];
  [key: string]: unknown;
}

export interface StatusRetentionSummaryView {
  total: number;
  retained: number;
  protected: number;
  expirable: number;
  deferred: number;
  preserved?: number;
  cleaned?: number;
  approximateBytes: number;
  expirableBytes?: number;
  byKind?: Array<Record<string, unknown>>;
  [key: string]: unknown;
}

const RETENTION_STATUS_LABELS: Record<string, string> = {
  retained: "retido",
  protected: "protegido",
  expirable: "expirável",
  deferred: "adiado",
  preserved: "preservado",
  cleaned: "limpo",
};

export function formatRetentionTtl(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return "—";
  if (seconds >= 86_400) return `${Math.floor(seconds / 86_400)}d`;
  if (seconds >= 3_600) return `${Math.floor(seconds / 3_600)}h`;
  if (seconds >= 60) return `${Math.floor(seconds / 60)}m`;
  return `${Math.floor(seconds)}s`;
}

export function formatRetentionPolicy(
  policy: Pick<RetentionPolicy, "ttlSeconds"> | null | undefined,
): string {
  if (!policy) return "Prazos: indisponíveis";
  return `Prazos: ${RETENTION_ITEM_KINDS.map((kind) => {
    const ttl = policy.ttlSeconds?.[kind];
    const seconds =
      typeof ttl === "number" && Number.isFinite(ttl) && ttl >= 0 ? ttl : 0;
    return `${kind}=${seconds}s (${formatRetentionTtl(seconds)})`;
  }).join(" · ")}`;
}

export function formatRetentionItem(item: StatusRetentionItemView): string {
  const label = RETENTION_STATUS_LABELS[String(item.status)] ?? String(item.status);
  const parts = [`[${label}] ${item.kind} ${shortId(item.id)}`];
  if (item.runId) parts.push(`run=${shortId(item.runId)}`);
  if (item.projectId) parts.push(`projeto=${item.projectId}`);
  if (item.runnerId) parts.push(`runner=${item.runnerId}`);
  if (item.artifactKind) parts.push(`artefato=${item.artifactKind}`);
  if (typeof item.ttlSeconds === "number")
    parts.push(
      `prazo=${item.ttlSeconds}s (${formatRetentionTtl(item.ttlSeconds)})`,
    );
  if (typeof item.ageSeconds === "number")
    parts.push(`idade=${formatRetentionTtl(item.ageSeconds)}`);
  if (typeof item.expiresAt === "string" && item.expiresAt)
    parts.push(`expira=${item.expiresAt}`);
  if (typeof item.approximateBytes === "number" && item.approximateBytes > 0)
    parts.push(`bytes=${formatBytes(item.approximateBytes)}`);
  if (typeof item.freedBytes === "number" && item.freedBytes > 0)
    parts.push(`liberado=${formatBytes(item.freedBytes)}`);
  if (typeof item.reason === "string" && item.reason)
    parts.push(`motivo=${item.reason}`);
  return parts.join(" · ");
}

export function formatRetentionSummary(
  summary: StatusRetentionSummaryView,
): string {
  return `Itens: total ${summary.total} · retidos ${summary.retained} · protegidos ${summary.protected} · expiráveis ${summary.expirable} · adiados ${summary.deferred} · preservados ${summary.preserved ?? 0} · limpos ${summary.cleaned ?? 0} · ${formatBytes(summary.approximateBytes)}`;
}

export interface StatusRunHolderView {
  fencingToken?: number;
  assignedRunner?: string | null;
  holder?: {
    runnerId?: string | null;
    fencingToken?: number;
    active?: boolean;
  } | null;
}

export function formatRunFencingSummary(run: StatusRunHolderView): string {
  const token = run.holder?.fencingToken ?? run.fencingToken;
  const runner = run.holder?.runnerId ?? run.assignedRunner ?? null;
  const active =
    typeof run.holder?.active === "boolean"
      ? ` · ativo=${run.holder.active ? "sim" : "não"}`
      : "";
  return `token=${token ?? "—"} · detentor=${runner ?? "—"}${active}`;
}

export interface StatusSelfMaintenanceView {
  runId?: string;
  projectId?: string;
  task?: string;
  ticketRef?: string;
  required?: boolean;
  decisionId?: string | null;
  status?: string;
  allowed?: boolean;
  reasons?: string[];
  requiredAction?: string | null;
  origin?: {
    projectId?: string;
    repository?: string | null;
    task?: string | null;
    runId?: string | null;
    baseRef?: string | null;
    baseCommit?: string | null;
    evaluatedCommit?: string | null;
    matchedBy?: string | null;
    policyVersion?: number;
  };
  humanApproval?: {
    required?: boolean;
    ok?: boolean;
    status?: string;
    decisionId?: string | null;
    operationId?: string | null;
    actorId?: string | null;
    reason?: string | null;
    decidedAt?: string | null;
  };
  independentReview?: {
    required?: boolean;
    ok?: boolean;
    status?: string | null;
    verdict?: string | null;
    evaluatedCommit?: string | null;
    baseRef?: string | null;
    baseCommit?: string | null;
    reason?: string | null;
  };
  actions?: string[];
  createdAt?: string;
  finishedAt?: string | null;
}

export function formatSelfMaintenanceStatus(
  state: StatusSelfMaintenanceView,
): string {
  const approval = state.humanApproval;
  const review = state.independentReview;
  const reviewLabel =
    review?.ok === true
      ? "aprovada"
      : (review?.status ?? review?.verdict ?? review?.reason ?? "pendente");
  const parts = [
    `Automanutenção: ${state.required === true ? "obrigatória" : "não obrigatória"}`,
    `status ${state.status ?? "—"}`,
    `revisão independente ${reviewLabel}`,
    `aprovação humana ${approval?.status ?? "—"}`,
  ];
  if (approval?.actorId) parts.push(`ator ${approval.actorId}`);
  if (approval?.operationId)
    parts.push(`operação ${shortId(approval.operationId)}`);
  if (approval?.reason) parts.push(`motivo ${approval.reason}`);
  if (state.decisionId) parts.push(`decisão ${state.decisionId}`);
  if (state.requiredAction) parts.push(`ação ${state.requiredAction}`);
  if (state.reasons?.length)
    parts.push(`motivos ${state.reasons.join(", ")}`);
  return parts.join(" · ");
}

export interface StatusDecisionsCenterView {
  generatedAt?: string;
  projectId?: string | null;
  counts?: Record<string, number>;
  blockedRuns?: Array<{
    runId?: string;
    projectId?: string;
    task?: string;
    ticketRef?: string;
    status?: string;
    reason?: string;
    reasonCode?: string | null;
    context?: {
      available?: boolean;
      version?: number;
      checksum?: string;
      reason?: string;
    };
    artifacts?: Array<{ kind?: string; checksum?: string | null }>;
    evidence?: Array<{
      kind?: string;
      checksum?: string;
      source?: string;
    }>;
    validation?: StatusValidationView | null;
    actions?: string[];
  }>;
  pendingDecisions?: Array<{
    id?: string;
    kind?: string;
    title?: string;
    status?: string;
    reason?: string;
    actions?: string[];
  }>;
  reviews?: Array<{
    reviewRunId?: string;
    sourceRunId?: string;
    status?: string;
    verdict?: string | null;
    evaluatedCommit?: string;
    findingsCount?: number;
    checksCount?: number;
    checksPassed?: number;
    reviewer?: StatusReviewIdentityView | null;
  }>;
  approvals?: Array<{
    operationId?: string;
    id?: string;
    kind?: string;
    label?: string;
    status?: string;
    decision?: string;
    effectiveChoice?: string;
    actor?: { id?: string; surface?: string };
    reason?: string | null;
    recommendation?: { source?: string; choice?: string } | null;
  }>;
  selfMaintenance?: StatusSelfMaintenanceView[];
  queues?: StatusQueueView[];
  queueRegimes?: StatusQueueRegimeView[];
  acceptance?: {
    states?: Array<{
      state?: string;
      label?: string;
      implemented?: boolean;
    }>;
    runs?: Array<{
      runId?: string;
      projectId?: string;
      task?: string;
      ticketRef?: string;
      status?: string;
      acceptance?: StatusAcceptanceStateView | null;
      environmentPublicationRecord?: StatusEnvironmentPublicationView | null;
      validation?: StatusValidationView | null;
    }>;
  };
}

export function formatDecisionsCenter(
  view: StatusDecisionsCenterView,
): string[] {
  const blockedRuns = view.blockedRuns ?? [];
  const pendingDecisions = view.pendingDecisions ?? [];
  const reviews = view.reviews ?? [];
  const approvals = view.approvals ?? [];
  const selfMaintenance = view.selfMaintenance ?? [];
  const queues = view.queues ?? [];
  const regimes = view.queueRegimes ?? [];
  const acceptanceStates = view.acceptance?.states ?? [];
  const acceptanceRuns = view.acceptance?.runs ?? [];
  const counts = view.counts ?? {};
  const lines: string[] = [
    `Central de decisões — ${view.generatedAt ?? "—"} · projeto ${view.projectId ?? "todos"}`,
    `Bloqueados: ${counts.blockedRuns ?? blockedRuns.length} · Decisões pendentes: ${counts.pendingDecisions ?? pendingDecisions.length} · Revisões: ${counts.reviews ?? reviews.length} · Aprovações: ${counts.approvals ?? approvals.length} · Filas: ${counts.queues ?? queues.length}`,
  ];

  if (blockedRuns.length === 0) {
    lines.push("Runs bloqueados: nenhum");
  } else {
    lines.push(`Runs bloqueados (${blockedRuns.length}):`);
    for (const run of blockedRuns) {
      const reasonCode = run.reasonCode ? ` (${run.reasonCode})` : "";
      lines.push(
        `- run ${shortId(run.runId)} [${run.task ?? "—"}] ${run.ticketRef ?? "—"} · ${run.status ?? "blocked"} · motivo: ${run.reason ?? "—"}${reasonCode}`,
      );
      const context = run.context;
      if (context?.available === true) {
        const details = [
          context.version !== undefined ? `v${context.version}` : null,
          context.checksum ? shortCommit(context.checksum) : null,
        ]
          .filter(Boolean)
          .join(" · ");
        lines.push(
          `  contexto: disponível${details ? ` (${details})` : ""}`,
        );
      } else {
        lines.push(
          `  contexto: indisponível${context?.reason ? ` (${context.reason})` : ""}`,
        );
      }
      const artifacts = run.artifacts ?? [];
      lines.push(
        `  artefatos: ${
          artifacts.length
            ? artifacts
                .map(
                  (artifact) =>
                    `${artifact.kind ?? "artifact"}:${shortCommit(artifact.checksum)}`,
                )
                .join(", ")
            : "nenhum"
        }`,
      );
      const evidence = run.evidence ?? [];
      lines.push(
        `  evidências: ${
          evidence.length
            ? evidence
                .map(
                  (entry) =>
                    `${entry.source ?? "evidence"}:${entry.kind ?? "evidence"}:${shortCommit(entry.checksum)}`,
                )
                .join(", ")
            : "nenhuma"
        }`,
      );
      lines.push(
        `  ações: ${(run.actions ?? []).join(", ") || "—"}`,
      );
      if (run.validation) {
        lines.push(`  ${formatValidationStatusLine(run.validation)}`);
      }
    }
  }

  if (pendingDecisions.length === 0) {
    lines.push("Decisões pendentes: nenhuma");
  } else {
    lines.push(`Decisões pendentes (${pendingDecisions.length}):`);
    for (const decision of pendingDecisions) {
      lines.push(
        `- ${decision.id ?? "—"} · ${decision.kind ?? "decision"} · ${decision.title ?? "—"} · status ${decision.status ?? "pending"} · motivo: ${decision.reason ?? "—"} · ações: ${(decision.actions ?? []).join(", ") || "—"}`,
      );
    }
  }

  if (reviews.length === 0) {
    lines.push("Revisões: nenhuma");
  } else {
    lines.push(`Revisões (${reviews.length}):`);
    for (const review of reviews) {
      const reviewer = review.reviewer
        ? ` · revisor ${review.reviewer.runnerId ?? "—"}`
        : "";
      lines.push(
        `- revisão ${shortId(review.reviewRunId)} · origem ${shortId(review.sourceRunId)} · ${review.verdict ?? review.status ?? "—"} (${review.status ?? "—"}) · avaliado ${shortCommit(review.evaluatedCommit)} · achados ${review.findingsCount ?? 0} · verificações ${review.checksPassed ?? 0}/${review.checksCount ?? 0}${reviewer}`,
      );
    }
  }

  if (approvals.length === 0) {
    lines.push("Aprovações: nenhuma");
  } else {
    lines.push(`Aprovações (${approvals.length}):`);
    for (const approval of approvals) {
      const recommendation = approval.recommendation
        ? ` · recomendação ${approval.recommendation.source ?? "—"}:${approval.recommendation.choice ?? "—"}`
        : "";
      lines.push(
        `- ${shortId(approval.operationId ?? approval.id)} · ${approval.label ?? approval.kind ?? "—"} (${approval.kind ?? "—"}) · status ${approval.status ?? "—"} · decisão ${approval.decision ?? "—"} · escolha ${approval.effectiveChoice ?? "—"} · ator ${approval.actor?.id ?? "—"} · motivo ${approval.reason ?? "—"}${recommendation}`,
      );
    }
  }

  if (selfMaintenance.length === 0) {
    lines.push("Automanutenção: nenhuma");
  } else {
    lines.push(`Automanutenção (${selfMaintenance.length}):`);
    for (const entry of selfMaintenance) {
      lines.push(
        `- run ${shortId(entry.runId)} [${entry.task ?? "—"}] ${entry.ticketRef ?? "—"} · ${formatSelfMaintenanceStatus(entry)}`,
      );
    }
  }

  if (queues.length === 0) {
    lines.push("Filas por tipo/estado: nenhuma");
  } else {
    lines.push("Filas por tipo/estado:");
    for (const queue of queues) lines.push(`  ${formatQueueLine(queue)}`);
  }
  if (regimes.length > 0) {
    lines.push("Regime das filas:");
    for (const regime of regimes)
      lines.push(`  ${formatQueueRegimeLine(regime)}`);
  }

  lines.push("Estados de aceite:");
  for (const entry of acceptanceStates) {
    lines.push(
      `- ${entry.label ?? entry.state ?? "—"} (${entry.state ?? "—"}) · ${entry.implemented === true ? "implementado" : "não implementado"}`,
    );
  }

  if (acceptanceRuns.length === 0) {
    lines.push("Aceite dos Runs: nenhum");
  } else {
    lines.push(`Aceite dos Runs (${acceptanceRuns.length}):`);
    for (const run of acceptanceRuns) {
      const publication = run.environmentPublicationRecord
        ? ` · ${formatEnvironmentPublicationLine(run.environmentPublicationRecord)}`
        : "";
      const validation = run.validation
        ? ` · ${formatValidationStatusLine(run.validation)}`
        : "";
      lines.push(
        `- run ${shortId(run.runId)} [${run.task ?? "—"}] ${run.ticketRef ?? "—"} · ${run.status ?? "—"} · ${formatAcceptanceState(run.acceptance)}${publication}${validation}`,
      );
    }
  }
  return lines;
}

export function formatRunnerStatus(runner: StatusRunnerView): string[] {
  const metrics = runner.metrics ?? {};
  const freeDisk = Number(metrics.freeDiskMb ?? 0) / 1024;
  const availableMemory = Number(metrics.availableMemoryMb ?? 0) / 1024;
  const cpu = Number(metrics.cpuCount ?? 1);
  const load = Number(metrics.load1 ?? 0) / cpu;
  const stage =
    typeof metrics.stage === "string" && metrics.stage ? metrics.stage : "—";
  const lines = [
    `Runner ${runner.name} [${runner.id}] · estágio ${stage} · disco ${freeDisk.toFixed(1)} GiB · memória ${availableMemory.toFixed(1)} GiB · load/CPU ${load.toFixed(2)} · visto ${runner.lastSeen}`,
  ];
  const pendingResources = metrics.pendingResources;
  if (pendingResources && typeof pendingResources === "object") {
    lines.push(
      ...formatPendingSummaryLines(pendingResources).map((line) => `  ${line}`),
    );
  } else {
    lines.push(`  Pendências: ${Number(metrics.pending ?? 0)}`);
  }
  lines.push(`  Sinais: ${formatRunnerSignals(metrics)}`);
  return lines;
}
