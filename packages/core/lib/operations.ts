import {
  normalizeBranchName,
  resolveAutonomyLevel,
  type AutonomyLevel,
  type ChangeNature,
} from "./autonomy";
import { CI_METRICS } from "./ci-experiments";
import {
  minimumAutonomyForTask,
  taskChangeNature,
} from "./authorization";
import {
  containsSensitiveText,
  redactSensitiveText,
} from "./redaction";
import { RETRO_PROPOSAL_DECISION_ACTIONS } from "./retro-proposals";
import { TASK_KINDS, type TaskKind } from "./types";

export const OPERATION_SURFACES = ["api", "cli", "mcp", "web"] as const;

export type OperationSurface = (typeof OPERATION_SURFACES)[number];

export const OPERATION_KINDS = [
  "create-trigger",
  "respond-to-blocked",
  "approve-decision",
  "reject-decision",
  "retry-blocked-run",
  "cancel-operation",
  "pause-implementations",
  "resume-implementations",
  "authorize-integration",
  "authorize-publication",
  "promote-dev-to-main",
  "decide-retro-proposal",
  "set-work-dependency",
  "set-work-completion",
  "cancel-run",
  "redirect-run",
  "request-rework",
  "discuss-spec",
  "publish-spec",
  "dispatch-spec",
  "open-ci-experiment",
  "close-ci-experiment",
  "grant-secret",
  "revoke-secret-grant",
  "retire-secret",
  "set-variable",
  "remove-variable",
  "start-qa",
  "confirm-qa",
  "report-qa",
  "stop-qa",
  "review-choice",
] as const;

export type OperationKind = (typeof OPERATION_KINDS)[number];

export const OPERATION_DECISIONS = [
  "accepted",
  "blocked",
  "requires-confirmation",
] as const;

export type OperationDecision = (typeof OPERATION_DECISIONS)[number];

export interface OperationDefinition {
  kind: OperationKind;
  label: string;
  actor: "human";
  input: {
    required: readonly string[];
    optional: readonly string[];
    /** Required fields that must be non-empty JSON objects, never free text. */
    structured?: readonly string[];
    /** Closed set of accepted string values for input fields. */
    choices?: Record<string, readonly string[]>;
  };
  policies: readonly string[];
  minimumAutonomy: AutonomyLevel;
  changeNature: ChangeNature | "task";
  requiresConfirmation: boolean;
  irreversible: boolean;
  intendedEffect: string;
  resultFields: readonly string[];
  alwaysBlockedReason?: string;
}

export const OPERATION_CATALOG: Record<OperationKind, OperationDefinition> = {
  "create-trigger": {
    kind: "create-trigger",
    label: "Criar Trigger",
    actor: "human",
    input: {
      required: ["task", "ticketRef"],
      optional: [
        "prompt",
        "priority",
        "requirements",
        "modelTier",
        "runnerId",
        "model",
        "sliceId",
        "author",
        "reason",
        "identity",
        "originKind",
        "sourceRunId",
        "sourceTriggerId",
        "decisionId",
      ],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "task",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar um Trigger persistido e um novo Run sujeito à autonomia do projeto, branch, natureza da alteração e regime de filas.",
    resultFields: [
      "status",
      "triggerId",
      "runId",
      "triggerIdentity",
      "deduplicated",
    ],
  },
  "respond-to-blocked": {
    kind: "respond-to-blocked",
    label: "Responder a bloqueio",
    actor: "human",
    input: {
      required: ["runId", "reason", "content"],
      optional: ["author"],
      structured: ["content"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "task",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar novo Trigger e novo Run vinculados ao Run bloqueado e ao pacote de contexto sem retomar o Run encerrado.",
    resultFields: ["status", "triggerId", "runId", "previousRunId"],
  },
  "approve-decision": {
    kind: "approve-decision",
    label: "Aprovar decisão",
    actor: "human",
    input: {
      required: ["decisionId", "reason"],
      optional: ["recommendation"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 2,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Registrar aprovação humana estruturada de uma decisão pendente com escolha efetiva separada da recomendação.",
    resultFields: ["status", "decisionId", "choice"],
  },
  "reject-decision": {
    kind: "reject-decision",
    label: "Rejeitar decisão",
    actor: "human",
    input: {
      required: ["decisionId", "reason"],
      optional: ["recommendation"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Registrar rejeição humana estruturada de uma decisão pendente com motivo auditável.",
    resultFields: ["status", "decisionId", "choice"],
  },
  "retry-blocked-run": {
    kind: "retry-blocked-run",
    label: "Repetir Run bloqueado",
    actor: "human",
    input: {
      required: ["runId"],
      optional: ["reason"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "task",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar novo Run com identidade própria e linhagem retry a partir de um Run bloqueado, preservando o Run original.",
    resultFields: ["status", "runId", "previousRunId", "lineageKind"],
  },
  "cancel-operation": {
    kind: "cancel-operation",
    label: "Cancelar operação",
    actor: "human",
    input: {
      required: ["operationId", "reason"],
      optional: [],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: true,
    intendedEffect:
      "Cancelar uma operação pendente sem aplicar seu efeito e registrar o motivo.",
    resultFields: ["status", "operationId", "cancelled"],
  },
  "pause-implementations": {
    kind: "pause-implementations",
    label: "Pausar implementações",
    actor: "human",
    input: {
      required: ["reason"],
      optional: ["projectId"],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 2,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Pausar explicitamente a admissão de Implement e Tasks de escrita equivalentes, mantendo revisão, Rework e Integration validation elegíveis.",
    resultFields: ["status", "projectId", "regime"],
  },
  "resume-implementations": {
    kind: "resume-implementations",
    label: "Retomar implementações",
    actor: "human",
    input: {
      required: ["reason"],
      optional: ["projectId"],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 2,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Retomar explicitamente a admissão normal de Implement e Tasks de escrita equivalentes.",
    resultFields: ["status", "projectId", "regime"],
  },
  "authorize-integration": {
    kind: "authorize-integration",
    label: "Autorizar integração",
    actor: "human",
    input: {
      required: ["runId"],
      optional: ["reason", "branch"],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 3,
    changeNature: "integration",
    requiresConfirmation: true,
    irreversible: true,
    intendedEffect:
      "Integrar em branch autorizada (dev) a entrega aprovada com Integração validada e provas atuais.",
    resultFields: [
      "status",
      "runId",
      "branch",
      "integrated",
      "integratedCommit",
      "validationRunId",
    ],
  },
  "authorize-publication": {
    kind: "authorize-publication",
    label: "Autorizar publicação",
    actor: "human",
    input: {
      required: ["runId", "environment"],
      optional: ["reason"],
    },
    policies: [
      "autonomy",
      "branch",
      "changeNature",
      "environment",
      "input",
      "confirmation",
    ],
    minimumAutonomy: 4,
    changeNature: "publication",
    requiresConfirmation: true,
    irreversible: true,
    intendedEffect:
      "Publicar em ambiente autorizado a entrega aceita, distinta do aceite e sujeita ao nível 4.",
    resultFields: ["status", "runId", "environment", "published"],
  },
  "promote-dev-to-main": {
    kind: "promote-dev-to-main",
    label: "Promover dev para main",
    actor: "human",
    input: {
      required: ["reason"],
      optional: ["runId", "branch"],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 4,
    changeNature: "integration",
    requiresConfirmation: true,
    irreversible: true,
    alwaysBlockedReason:
      "dev-to-main promotion is never automated; it remains human",
    intendedEffect:
      "Promover dev para main permanece decisão humana fora da IntraCode; a operação é sempre recusada.",
    resultFields: ["status", "blocked", "reason"],
  },
  "decide-retro-proposal": {
    kind: "decide-retro-proposal",
    label: "Decidir proposta Retro",
    actor: "human",
    input: {
      required: ["proposalId", "decision", "reason"],
      optional: ["recommendation"],
      choices: { decision: RETRO_PROPOSAL_DECISION_ACTIONS },
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 2,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Registrar decisão humana explícita (aceitar, rejeitar ou arquivar) sobre uma proposta Retro com motivo auditado; somente o aceite humano materializa Trigger e Run vinculados à proposta.",
    resultFields: [
      "status",
      "proposalId",
      "decision",
      "proposalStatus",
      "reason",
      "triggerId",
      "runId",
      "materializedWork",
    ],
  },
  "set-work-dependency": {
    kind: "set-work-dependency",
    label: "Definir dependência",
    actor: "human",
    input: {
      required: ["blocked", "blocker", "reason"],
      optional: ["present"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar ou remover (present: false) uma aresta de bloqueio entre recortes, Issues ou Runs; uma aresta que fecharia um ciclo é recusada.",
    resultFields: ["status", "blocked", "blocker", "present"],
  },
  "set-work-completion": {
    kind: "set-work-completion",
    label: "Declarar trabalho concluído",
    actor: "human",
    input: {
      required: ["ref", "reason"],
      optional: ["done"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Declarar que um recorte, Issue ou Run está concluído fora da IntraCode, ou retirar a declaração (done: false), liberando o que ele bloqueia.",
    resultFields: ["status", "ref", "done"],
  },
  "cancel-run": {
    kind: "cancel-run",
    label: "Cancelar Run",
    actor: "human",
    input: {
      required: ["runId", "reason"],
      optional: [],
    },
    policies: ["autonomy", "branch", "changeNature", "input", "confirmation"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: true,
    intendedEffect:
      "Encerrar um Run na fila ou em execução. O Runner perde a autoridade, interrompe o Harness e limpa com as provas habituais.",
    resultFields: ["status", "runId", "previousStatus"],
  },
  "redirect-run": {
    kind: "redirect-run",
    label: "Redirecionar Run",
    actor: "human",
    input: {
      required: ["runId", "reason"],
      optional: ["runnerId", "model"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Fixar, trocar ou liberar o Runner e o modelo de um Run que ainda está na fila.",
    resultFields: ["status", "runId", "dispatch"],
  },
  "request-rework": {
    kind: "request-rework",
    label: "Pedir Rework",
    actor: "human",
    input: {
      required: ["runId", "feedback", "reason"],
      optional: ["file", "line"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar um Rework da mesma entrega e do mesmo PR com o feedback de uma pessoa como achado.",
    resultFields: ["status", "runId", "reworkRunId", "attempt"],
  },
  "discuss-spec": {
    kind: "discuss-spec",
    label: "Planejar com o arquiteto",
    actor: "human",
    input: {
      required: ["message"],
      optional: ["specId", "title", "runnerId", "model"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Criar um Run Decompose somente leitura que responde e propõe a próxima versão da Spec.",
    resultFields: ["status", "specId", "runId"],
  },
  "publish-spec": {
    kind: "publish-spec",
    label: "Publicar Spec",
    actor: "human",
    input: { required: ["specId", "version"], optional: ["reason"] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Aprovar uma versão da Spec e publicá-la como Issue com uma sub-Issue por recorte.",
    resultFields: ["status", "specId", "version", "issue"],
  },
  "dispatch-spec": {
    kind: "dispatch-spec",
    label: "Despachar Spec",
    actor: "human",
    input: {
      required: ["specId", "version"],
      optional: ["runnerId", "model", "reason"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Aprovar uma versão da Spec e criar um Run Implement por recorte, na ordem das dependências.",
    resultFields: ["status", "specId", "version", "runs"],
  },
  "open-ci-experiment": {
    kind: "open-ci-experiment",
    label: "Abrir experimento de CI",
    actor: "human",
    input: {
      required: ["pipeline", "metric", "hypothesis"],
      optional: ["ref", "samples", "reason"],
      structured: ["samples"],
      choices: { metric: CI_METRICS },
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Guardar a medição atual da pipeline e a hipótese da única mudança que vem depois.",
    resultFields: ["status", "experimentId", "samples"],
  },
  "close-ci-experiment": {
    kind: "close-ci-experiment",
    label: "Fechar experimento de CI",
    actor: "human",
    input: {
      required: ["experimentId", "commit"],
      optional: ["ref", "samples", "reason"],
      structured: ["samples"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Comparar com a medição inicial, registrar o veredito e, se a mudança for recusada, criar um Run Implement que a desfaz.",
    resultFields: ["status", "experimentId", "verdict", "reasons", "revertRunId"],
  },
  "grant-secret": {
    kind: "grant-secret",
    label: "Conceder uso de segredo",
    actor: "human",
    input: {
      required: ["secretId", "actions", "reason"],
      optional: ["task", "runId", "days"],
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Permitir que Runs de uma Task, ou um único Run, façam as ações nomeadas com um segredo, até o prazo. Não vale pela superfície mcp.",
    resultFields: ["status", "grantId", "secretId", "actions", "expiresAt"],
  },
  "revoke-secret-grant": {
    kind: "revoke-secret-grant",
    label: "Revogar concessão de segredo",
    actor: "human",
    input: { required: ["grantId", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Encerrar uma concessão. O próximo uso já é recusado, mesmo em um Run em andamento.",
    resultFields: ["status", "grantId", "secretId"],
  },
  "retire-secret": {
    kind: "retire-secret",
    label: "Apagar segredo",
    actor: "human",
    input: { required: ["secretId", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: true,
    intendedEffect:
      "Apagar o valor de um segredo e encerrar as concessões dele. A auditoria fica.",
    resultFields: ["status", "secretId"],
  },
  "set-variable": {
    kind: "set-variable",
    label: "Definir variável de ambiente",
    actor: "human",
    input: { required: ["name", "value", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Dar uma variável legível aos processos do projeto que um Run inicia. Um valor secreto vai para o cofre. Não vale pela superfície mcp.",
    resultFields: ["status", "name"],
  },
  "remove-variable": {
    kind: "remove-variable",
    label: "Remover variável de ambiente",
    actor: "human",
    input: { required: ["name", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Deixar de entregar uma variável legível aos processos do projeto. Uma variável secreta é aposentada com retire-secret. Não vale pela superfície mcp.",
    resultFields: ["status", "name"],
  },
  "start-qa": {
    kind: "start-qa",
    label: "Avaliar com QA",
    actor: "human",
    input: { required: ["reason"], optional: ["runId", "pullRequest", "specId", "address", "plan"] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Avaliar uma entrega, um PR da IntraCode, um endereço do projeto ou a base: verificações automáticas e jornadas de agentes sem memória.",
    resultFields: ["status", "assessmentId"],
  },
  "confirm-qa": {
    kind: "confirm-qa",
    label: "Confirmar intenções",
    actor: "human",
    input: { required: ["assessmentId", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Dizer que as intenções propostas pelo agente são o que o produto deve fazer. A mesma evidência é julgada de novo.",
    resultFields: ["status", "assessmentId"],
  },
  "report-qa": {
    kind: "report-qa",
    label: "Pedir correção do QA",
    actor: "human",
    input: { required: ["assessmentId", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 2,
    changeNature: "control",
    requiresConfirmation: true,
    irreversible: false,
    intendedEffect:
      "Criar uma Issue reproduzível e um Rework da entrega reprovada. A entrega corrigida é avaliada de novo sozinha.",
    resultFields: ["status", "assessmentId", "issueNumber", "reworkRunId"],
  },
  "stop-qa": {
    kind: "stop-qa",
    label: "Parar avaliação de QA",
    actor: "human",
    input: { required: ["assessmentId", "reason"], optional: [] },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 0,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Encerrar uma avaliação sem veredito e cancelar os Runs dela.",
    resultFields: ["status", "assessmentId"],
  },
  "review-choice": {
    kind: "review-choice",
    label: "Revisar escolha do agente",
    actor: "human",
    input: {
      required: ["choiceId", "decision", "reason"],
      optional: ["answer"],
      choices: { decision: ["keep", "change"] },
    },
    policies: ["autonomy", "branch", "changeNature", "input"],
    minimumAutonomy: 1,
    changeNature: "control",
    requiresConfirmation: false,
    irreversible: false,
    intendedEffect:
      "Manter uma escolha que o agente fez sem esperar, ou trocá-la pela opção da pessoa: em um Rework, ou em um novo Run Implement se a entrega já foi integrada.",
    resultFields: ["status", "choiceId", "state", "resultRunId"],
  },
};

export interface OperationActor {
  id: string;
  surface: OperationSurface;
}

export type OperationActorInput =
  | string
  | {
      id?: unknown;
      surface?: unknown;
    }
  | null
  | undefined;

export interface OperationRecommendation {
  source: string;
  choice: string;
  rationale?: string;
  [key: string]: unknown;
}

export interface OperationCleanupAudit {
  required: boolean;
  status: "not-required" | "completed" | "pending" | "failed";
  actions: string[];
}

export interface OperationAlternative {
  option: OperationDecision;
  selected: boolean;
  reason: string | null;
}

export interface OperationPolicyCheck {
  name:
    | "actor"
    | "input"
    | "autonomy"
    | "branch"
    | "changeNature"
    | "environment"
    | "confirmation"
    | "evidence"
    | "prohibition";
  ok: boolean;
  reason: string | null;
  details: Record<string, unknown>;
}

export interface OperationAutonomyCheck extends OperationPolicyCheck {
  name: "autonomy";
  required: number;
  effective: number;
}

export interface OperationInputCheck extends OperationPolicyCheck {
  name: "input";
  missing: string[];
}

export interface OperationConfirmationCheck extends OperationPolicyCheck {
  name: "confirmation";
  required: boolean;
  confirmed: boolean;
  confirmedBy: string | null;
}

export type OperationConfirmationInput =
  | boolean
  | { confirmed?: unknown; by?: unknown }
  | null
  | undefined;

export interface OperationPolicyChecks {
  actor: OperationPolicyCheck;
  input: OperationInputCheck;
  autonomy: OperationAutonomyCheck;
  branch: OperationPolicyCheck;
  changeNature: OperationPolicyCheck;
  environment?: OperationPolicyCheck;
  confirmation: OperationConfirmationCheck;
  evidence?: OperationPolicyCheck;
  prohibition: OperationPolicyCheck;
}

export interface OperationEvidenceInput {
  ok: boolean;
  reason?: string | null;
  details?: Record<string, unknown>;
}

export interface OperationPolicyInput {
  kind: OperationKind;
  actor: OperationActorInput;
  input: Record<string, unknown>;
  projectId: string;
  policy: Record<string, unknown>;
  branch: string;
  task?: TaskKind | null;
  changeNature?: ChangeNature | null;
  confirmation?: OperationConfirmationInput;
  recommendation?: OperationRecommendation | Record<string, unknown> | null;
  evidence?: OperationEvidenceInput | null;
  prohibition?: {
    reason?: string | null;
    details?: Record<string, unknown> | null;
  } | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface OperationPolicyEvaluation {
  kind: OperationKind;
  projectId: string;
  actor: OperationActor;
  input: Record<string, unknown>;
  branch: string;
  changeNature: ChangeNature;
  task: TaskKind | null;
  definition: OperationDefinition;
  decision: OperationDecision;
  requiredAutonomy: number;
  effectiveAutonomy: number;
  checks: OperationPolicyChecks;
  policies: OperationPolicyCheck[];
  reasons: string[];
  recommendation: OperationRecommendation | null;
  alternatives: OperationAlternative[];
  effectiveChoice: string;
  result: Record<string, unknown>;
  cleanup: OperationCleanupAudit;
  intendedEffect: string;
}

export interface OperationAudit {
  id: string;
  projectId: string;
  kind: OperationKind;
  actor: OperationActor;
  input: Record<string, unknown>;
  decision: OperationDecision;
  policies: OperationPolicyCheck[];
  alternatives: OperationAlternative[];
  recommendation: OperationRecommendation | null;
  effectiveChoice: string;
  result: Record<string, unknown>;
  cleanup: OperationCleanupAudit;
  createdAt: string;
}

export interface BuildOperationAuditOptions {
  id?: string;
  createdAt?: string;
  effectiveChoice?: string;
  result?: Record<string, unknown>;
  cleanup?: OperationCleanupAudit;
  recommendation?: OperationRecommendation | Record<string, unknown> | null;
  knownSecrets?: readonly (string | null | undefined)[];
}

export interface OperationAuditValidation {
  ok: boolean;
  errors: string[];
}

const PRIVATE_REASONING_KEY =
  /^(reasoning|privateReasoning|chainOfThought|chain_of_thought|internalReasoning|hiddenReasoning|thoughts|analysis|analysisText|scratchpad|rawReasoning|modelReasoning|thought)$/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function sanitizeOperationValue<T>(
  value: T,
  knownSecrets: readonly (string | null | undefined)[] = [],
): T {
  if (typeof value === "string") {
    return redactSensitiveText(value, knownSecrets) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((entry) =>
      sanitizeOperationValue(entry, knownSecrets),
    ) as unknown as T;
  }
  // Database rows carry dates, which have no enumerable fields to copy.
  if (value instanceof Date) return value;
  if (isRecord(value)) {
    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (PRIVATE_REASONING_KEY.test(key)) continue;
      result[key] = sanitizeOperationValue(entry, knownSecrets);
    }
    return result as T;
  }
  return value;
}

function normalizeActor(
  raw: OperationActorInput,
  knownSecrets: readonly (string | null | undefined)[],
): { actor: OperationActor; error: string | null } {
  if (typeof raw === "string") {
    const id = redactSensitiveText(raw.trim(), knownSecrets);
    return id
      ? { actor: { id, surface: "api" }, error: null }
      : { actor: { id: "", surface: "api" }, error: "actor id is required" };
  }
  if (!isRecord(raw)) {
    return {
      actor: { id: "", surface: "api" },
      error: "actor is required",
    };
  }
  const rawId = typeof raw.id === "string" ? raw.id.trim() : "";
  const rawSurface = raw.surface === undefined ? "api" : raw.surface;
  const surfaceValid =
    typeof rawSurface === "string" &&
    (OPERATION_SURFACES as readonly string[]).includes(rawSurface);
  const id = redactSensitiveText(rawId, knownSecrets);
  if (!id) {
    return {
      actor: {
        id: "",
        surface: surfaceValid ? (rawSurface as OperationSurface) : "api",
      },
      error: "actor id is required",
    };
  }
  if (!surfaceValid) {
    return {
      actor: { id, surface: "api" },
      error: `invalid actor surface; expected one of ${OPERATION_SURFACES.join(", ")}`,
    };
  }
  return {
    actor: { id, surface: rawSurface as OperationSurface },
    error: null,
  };
}

function normalizeRecommendation(
  raw: unknown,
  knownSecrets: readonly (string | null | undefined)[],
): OperationRecommendation | null {
  if (!isRecord(raw)) return null;
  const sanitized = sanitizeOperationValue(raw, knownSecrets);
  if (
    typeof sanitized.source !== "string" ||
    !sanitized.source.trim() ||
    typeof sanitized.choice !== "string" ||
    !sanitized.choice.trim()
  )
    return null;
  return sanitized as OperationRecommendation;
}

interface NormalizedConfirmation {
  confirmed: boolean;
  by: string | null;
  error: string | null;
}

function normalizeConfirmation(
  raw: OperationPolicyInput["confirmation"],
  knownSecrets: readonly (string | null | undefined)[] = [],
): NormalizedConfirmation {
  if (raw === undefined || raw === null) {
    return { confirmed: false, by: null, error: null };
  }
  if (typeof raw === "boolean") {
    return raw
      ? {
          confirmed: false,
          by: null,
          error:
            "structured confirmation is required: use { confirmed: true, by }",
        }
      : { confirmed: false, by: null, error: null };
  }
  if (!isRecord(raw)) {
    return {
      confirmed: false,
      by: null,
      error:
        "structured confirmation is required: use { confirmed: true, by }",
    };
  }
  const rawBy = typeof raw.by === "string" ? raw.by.trim() : "";
  const by = rawBy ? redactSensitiveText(rawBy, knownSecrets) : "";
  if (raw.confirmed === true) {
    if (!by) {
      return {
        confirmed: false,
        by: null,
        error: "structured confirmation requires a non-empty by",
      };
    }
    return { confirmed: true, by, error: null };
  }
  if (raw.confirmed !== false && raw.confirmed !== undefined) {
    return {
      confirmed: false,
      by: by || null,
      error: "structured confirmation confirmed must be true",
    };
  }
  return { confirmed: false, by: by || null, error: null };
}

function isPresentField(value: unknown): boolean {
  return typeof value === "string"
    ? value.trim().length > 0
    : Number.isFinite(value);
}

function validateInput(
  definition: OperationDefinition,
  input: Record<string, unknown>,
  contextTask: TaskKind | null,
): { ok: boolean; reason: string | null; missing: string[]; task: TaskKind | null } {
  const structuredFields = definition.input.structured ?? [];
  const missing: string[] = [];
  const invalidStructured: string[] = [];
  for (const field of definition.input.required) {
    const value = input[field];
    if (structuredFields.includes(field)) {
      if (isRecord(value) && Object.keys(value).length > 0) continue;
      missing.push(field);
      if (value !== undefined && !isRecord(value))
        invalidStructured.push(
          `${field} must be a non-empty structured object, not free text`,
        );
      else if (value !== undefined)
        invalidStructured.push(`${field} must be a non-empty structured object`);
      continue;
    }
    if (!isPresentField(value)) missing.push(field);
  }
  const reasons: string[] = [];
  if (missing.length > 0)
    reasons.push(`missing required input: ${missing.join(", ")}`);
  reasons.push(...invalidStructured);
  for (const [field, allowed] of Object.entries(definition.input.choices ?? {})) {
    const value = input[field];
    if (value === undefined) continue;
    if (typeof value !== "string" || !allowed.includes(value)) {
      reasons.push(`${field} must be one of ${allowed.join(", ")}`);
    }
  }
  let task: TaskKind | null = null;
  if (definition.changeNature === "task" && input.task !== undefined) {
    if (
      typeof input.task === "string" &&
      (TASK_KINDS as readonly string[]).includes(input.task)
    ) {
      task = input.task as TaskKind;
    } else {
      reasons.push(
        `invalid task; expected one of ${TASK_KINDS.join(", ")}`,
      );
    }
  }
  if (
    definition.changeNature === "task" &&
    contextTask &&
    input.task !== undefined &&
    task !== contextTask
  ) {
    reasons.push(`task does not match persisted run task: ${contextTask}`);
  }
  return {
    ok: reasons.length === 0,
    reason: reasons.length ? reasons.join("; ") : null,
    missing,
    task,
  };
}

function resolveTask(
  definition: OperationDefinition,
  input: Record<string, unknown>,
  contextTask: TaskKind | null | undefined,
  inputTask: TaskKind | null,
): TaskKind | null {
  if (
    definition.changeNature === "task" &&
    typeof contextTask === "string" &&
    (TASK_KINDS as readonly string[]).includes(contextTask)
  )
    return contextTask as TaskKind;
  if (definition.changeNature === "task" && inputTask) return inputTask;
  return null;
}

function resolveChangeNature(
  definition: OperationDefinition,
  task: TaskKind | null,
  provided: ChangeNature | null | undefined,
): ChangeNature {
  if (definition.changeNature === "task") {
    return task ? taskChangeNature(task) : (provided ?? "control");
  }
  return definition.changeNature;
}

const TASK_SCOPED_OPERATIONS: readonly OperationKind[] = [
  "create-trigger",
  "respond-to-blocked",
  "retry-blocked-run",
];

function requiredAutonomyFor(
  definition: OperationDefinition,
  task: TaskKind | null,
): number {
  if (TASK_SCOPED_OPERATIONS.includes(definition.kind) && task) {
    return Math.max(definition.minimumAutonomy, minimumAutonomyForTask(task));
  }
  return definition.minimumAutonomy;
}

function resolveAllowedBranches(policy: Record<string, unknown>): string[] {
  const raw = policy.allowedBranches;
  if (
    Array.isArray(raw) &&
    raw.length > 0 &&
    raw.every(
      (entry) => typeof entry === "string" && entry.trim().length > 0,
    )
  ) {
    return raw.map((entry) => normalizeBranchName(entry as string));
  }
  return ["dev"];
}

function buildPolicyChecks(input: {
  definition: OperationDefinition;
  actorCheck: OperationPolicyCheck;
  inputCheck: OperationInputCheck;
  autonomyCheck: OperationAutonomyCheck;
  branchCheck: OperationPolicyCheck;
  changeNatureCheck: OperationPolicyCheck;
  environmentCheck: OperationPolicyCheck | null;
  confirmationCheck: OperationConfirmationCheck;
  evidenceCheck: OperationPolicyCheck | null;
  prohibitionCheck: OperationPolicyCheck;
}): OperationPolicyCheck[] {
  return [
    input.actorCheck,
    input.inputCheck,
    input.autonomyCheck,
    input.branchCheck,
    input.changeNatureCheck,
    ...(input.environmentCheck ? [input.environmentCheck] : []),
    input.confirmationCheck,
    ...(input.evidenceCheck ? [input.evidenceCheck] : []),
    ...(input.prohibitionCheck.reason !== null ||
    !input.prohibitionCheck.ok
      ? [input.prohibitionCheck]
      : []),
  ];
}

export function evaluateOperationPolicy(
  raw: OperationPolicyInput,
): OperationPolicyEvaluation {
  const definition = OPERATION_CATALOG[raw.kind];
  if (!definition) throw new Error(`unknown operation kind: ${raw.kind}`);
  const secrets = raw.knownSecrets ?? [];
  const rawInput = isRecord(raw.input) ? raw.input : {};
  const input = sanitizeOperationValue(rawInput, secrets);
  const normalizedActor = normalizeActor(raw.actor, secrets);
  const actorCheck: OperationPolicyCheck = {
    name: "actor",
    ok: normalizedActor.error === null,
    reason: normalizedActor.error,
    details: {
      id: normalizedActor.actor.id,
      surface: normalizedActor.actor.surface,
    },
  };

  const validatedInput = validateInput(
    definition,
    input,
    typeof raw.task === "string" &&
      (TASK_KINDS as readonly string[]).includes(raw.task)
      ? (raw.task as TaskKind)
      : null,
  );
  const inputCheck: OperationInputCheck = {
    name: "input",
    ok: validatedInput.ok,
    reason: validatedInput.reason,
    details: {
      required: [...definition.input.required],
      missing: validatedInput.missing,
    },
    missing: validatedInput.missing,
  };
  const task = resolveTask(
    definition,
    input,
    raw.task ?? null,
    definition.changeNature === "task" ? validatedInput.task : null,
  );
  const changeNature = resolveChangeNature(
    definition,
    task,
    raw.changeNature ?? null,
  );
  const branch = normalizeBranchName(raw.branch);
  const requiredAutonomy = requiredAutonomyFor(definition, task);
  const autonomyResolution = resolveAutonomyLevel(raw.policy, {
    branch,
    changeNature,
  });
  const autonomyOk =
    autonomyResolution.valid &&
    autonomyResolution.level >= requiredAutonomy &&
    autonomyResolution.level <= 4;
  const autonomyReason = autonomyOk
    ? null
    : !autonomyResolution.valid
      ? (autonomyResolution.reasons[0] ?? "invalid autonomy policy")
      : `insufficient autonomy: requires level ${requiredAutonomy}, effective level ${autonomyResolution.level}`;
  const autonomyCheck: OperationAutonomyCheck = {
    name: "autonomy",
    ok: autonomyOk,
    reason: autonomyReason,
    details: {
      required: requiredAutonomy,
      effective: autonomyResolution.level,
      baseline: autonomyResolution.baseline,
      branchOverride: autonomyResolution.branchOverride,
      natureOverride: autonomyResolution.natureOverride,
      changeNature,
      branch,
    },
    required: requiredAutonomy,
    effective: autonomyResolution.level,
  };

  const allowedBranches = resolveAllowedBranches(raw.policy);
  const customBranches =
    raw.policy.allowedBranches !== undefined &&
    Array.isArray(raw.policy.allowedBranches) &&
    raw.policy.allowedBranches.length > 0;
  const branchOk =
    allowedBranches.includes("*") || allowedBranches.includes(branch);
  const branchCheck: OperationPolicyCheck = {
    name: "branch",
    ok: branchOk,
    reason: branchOk
      ? null
      : customBranches
        ? `branch not allowed: ${branch}`
        : "local pilot only permits dev",
    details: { branch, allowedBranches },
  };

  const allowedNaturesRaw = raw.policy.allowedChangeNatures;
  let natureOk = true;
  let natureReason: string | null = null;
  if (allowedNaturesRaw !== undefined) {
    if (
      !Array.isArray(allowedNaturesRaw) ||
      allowedNaturesRaw.length === 0 ||
      !allowedNaturesRaw.every((value) => typeof value === "string")
    ) {
      natureOk = false;
      natureReason = "invalid allowedChangeNatures policy";
    } else if (!allowedNaturesRaw.includes(changeNature)) {
      natureOk = false;
      natureReason = "change nature not allowed";
    }
  }
  const changeNatureCheck: OperationPolicyCheck = {
    name: "changeNature",
    ok: natureOk,
    reason: natureReason,
    details: {
      changeNature,
      allowed: Array.isArray(allowedNaturesRaw)
        ? allowedNaturesRaw
        : null,
    },
  };

  let environmentCheck: OperationPolicyCheck | null = null;
  if (definition.kind === "authorize-publication") {
    const rawEnvironment =
      typeof input.environment === "string" ? input.environment.trim() : "";
    const rawAllowedEnvironments = raw.policy.allowedEnvironments;
    let allowedEnvironments = ["staging"];
    let environmentPolicyValid = true;
    if (rawAllowedEnvironments !== undefined) {
      if (
        Array.isArray(rawAllowedEnvironments) &&
        rawAllowedEnvironments.length > 0 &&
        rawAllowedEnvironments.every(
          (entry) => typeof entry === "string" && entry.trim().length > 0,
        )
      ) {
        allowedEnvironments = rawAllowedEnvironments.map((entry) =>
          (entry as string).trim(),
        );
      } else {
        allowedEnvironments = [];
        environmentPolicyValid = false;
      }
    }
    const environmentOk =
      environmentPolicyValid &&
      rawEnvironment.length > 0 &&
      (allowedEnvironments.includes("*") ||
        allowedEnvironments.includes(rawEnvironment));
    const environmentReason = environmentOk
      ? null
      : !environmentPolicyValid
        ? "invalid allowedEnvironments policy"
        : rawEnvironment.length === 0
          ? "environment is required"
          : `environment not authorized: ${rawEnvironment}`;
    environmentCheck = {
      name: "environment",
      ok: environmentOk,
      reason: environmentReason,
      details: {
        environment: rawEnvironment,
        allowedEnvironments,
      },
    };
  }
  const normalizedConfirmation = normalizeConfirmation(
    raw.confirmation,
    secrets,
  );
  const confirmed = normalizedConfirmation.confirmed;
  const confirmationRequired = definition.requiresConfirmation;
  const confirmationOk = !confirmationRequired || confirmed;
  const confirmationReason =
    confirmationRequired && !confirmed
      ? (normalizedConfirmation.error ?? "confirmation required")
      : null;
  const confirmationCheck: OperationConfirmationCheck = {
    name: "confirmation",
    ok: confirmationOk,
    reason: confirmationReason,
    details: {
      required: confirmationRequired,
      confirmed,
      confirmedBy: normalizedConfirmation.by,
      ...(normalizedConfirmation.error
        ? { error: normalizedConfirmation.error }
        : {}),
    },
    required: confirmationRequired,
    confirmed,
    confirmedBy: normalizedConfirmation.by,
  };
  const rawEvidence = raw.evidence ?? null;
  const evidenceCheck: OperationPolicyCheck | null =
    rawEvidence === null
      ? null
      : {
          name: "evidence",
          ok: rawEvidence.ok === true,
          reason:
            rawEvidence.ok === true
              ? null
              : typeof rawEvidence.reason === "string" &&
                  rawEvidence.reason.trim().length > 0
                ? rawEvidence.reason.trim()
                : "required evidence unavailable",
          details: isRecord(rawEvidence.details)
            ? sanitizeOperationValue(rawEvidence.details, secrets)
            : {},
        };
  const dynamicProhibitionReason =
    isRecord(raw.prohibition) &&
    typeof raw.prohibition.reason === "string" &&
    raw.prohibition.reason.trim().length > 0
      ? raw.prohibition.reason.trim()
      : null;
  const prohibitionReason =
    definition.alwaysBlockedReason ?? dynamicProhibitionReason;
  const prohibitionCheck: OperationPolicyCheck = {
    name: "prohibition",
    ok: prohibitionReason === null,
    reason: prohibitionReason,
    details:
      dynamicProhibitionReason !== null &&
      isRecord(raw.prohibition) &&
      isRecord(raw.prohibition.details)
        ? sanitizeOperationValue(raw.prohibition.details, secrets)
        : {},
  };

  const blockingReasons = [
    actorCheck.reason,
    inputCheck.reason,
    autonomyCheck.reason,
    branchCheck.reason,
    changeNatureCheck.reason,
    environmentCheck?.reason ?? null,
    evidenceCheck?.reason ?? null,
    prohibitionCheck.reason,
  ].filter((reason): reason is string => reason !== null);

  const decision: OperationDecision =
    blockingReasons.length > 0
      ? "blocked"
      : confirmationRequired && !confirmed
        ? "requires-confirmation"
        : "accepted";
  const confirmationFailureReason =
    normalizedConfirmation.error ?? "confirmation required";
  const reasons =
    blockingReasons.length > 0
      ? blockingReasons
      : decision === "requires-confirmation"
        ? [confirmationFailureReason]
        : [];
  const effectiveChoice =
    decision === "accepted" ? definition.kind : decision;
  const alternatives: OperationAlternative[] = OPERATION_DECISIONS.map(
    (option) => ({
      option,
      selected: option === decision,
      reason:
        option === decision
          ? (reasons[0] ?? null)
          : option === "requires-confirmation" &&
              confirmationRequired &&
              !confirmed
            ? confirmationFailureReason
            : blockingReasons[0] ??
              (confirmationRequired && !confirmed
                ? confirmationFailureReason
                : null),
    }),
  );
  const checks: OperationPolicyChecks = {
    actor: actorCheck,
    input: inputCheck,
    autonomy: autonomyCheck,
    branch: branchCheck,
    changeNature: changeNatureCheck,
    ...(environmentCheck ? { environment: environmentCheck } : {}),
    confirmation: confirmationCheck,
    ...(evidenceCheck ? { evidence: evidenceCheck } : {}),
    prohibition: prohibitionCheck,
  };
  const policies = buildPolicyChecks({
    definition,
    actorCheck,
    inputCheck,
    autonomyCheck,
    branchCheck,
    changeNatureCheck,
    environmentCheck,
    confirmationCheck,
    evidenceCheck,
    prohibitionCheck,
  });
  return {
    kind: definition.kind,
    projectId: raw.projectId,
    actor: normalizedActor.actor,
    input,
    branch,
    changeNature,
    task,
    definition,
    decision,
    requiredAutonomy,
    effectiveAutonomy: autonomyResolution.level,
    checks,
    policies,
    reasons,
    recommendation: normalizeRecommendation(raw.recommendation, secrets),
    alternatives,
    effectiveChoice,
    result: {
      status: decision,
      reason: reasons[0] ?? null,
    },
    cleanup: {
      required: false,
      status: "not-required",
      actions: [],
    },
    intendedEffect: definition.intendedEffect,
  };
}

export function buildOperationAudit(
  evaluation: OperationPolicyEvaluation,
  options: BuildOperationAuditOptions = {},
): OperationAudit {
  const secrets = options.knownSecrets ?? [];
  const actor = {
    ...evaluation.actor,
    id: redactSensitiveText(evaluation.actor.id, secrets),
  };
  const recommendation =
    options.recommendation !== undefined
      ? normalizeRecommendation(options.recommendation, secrets)
      : evaluation.recommendation
        ? normalizeRecommendation(evaluation.recommendation, secrets)
        : null;
  return {
    id: options.id ?? globalThis.crypto.randomUUID(),
    projectId: evaluation.projectId,
    kind: evaluation.kind,
    actor,
    input: sanitizeOperationValue(evaluation.input, secrets),
    decision: evaluation.decision,
    policies: sanitizeOperationValue(evaluation.policies, secrets),
    alternatives: sanitizeOperationValue(evaluation.alternatives, secrets),
    recommendation,
    effectiveChoice: redactSensitiveText(
      options.effectiveChoice ?? evaluation.effectiveChoice,
      secrets,
    ),
    result: sanitizeOperationValue(
      options.result ?? evaluation.result,
      secrets,
    ),
    cleanup: sanitizeOperationValue(
      options.cleanup ?? evaluation.cleanup,
      secrets,
    ),
    createdAt: options.createdAt ?? new Date().toISOString(),
  };
}

const REQUIRED_AUDIT_FIELDS = [
  "id",
  "projectId",
  "kind",
  "actor",
  "input",
  "decision",
  "policies",
  "alternatives",
  "recommendation",
  "effectiveChoice",
  "result",
  "cleanup",
  "createdAt",
] as const;

export function validateOperationAudit(
  audit: OperationAudit,
  options: { knownSecrets?: readonly (string | null | undefined)[] } = {},
): OperationAuditValidation {
  const errors: string[] = [];
  const secrets = options.knownSecrets ?? [];
  if (!isRecord(audit)) {
    return { ok: false, errors: ["audit must be an object"] };
  }
  const record = audit as unknown as Record<string, unknown>;
  for (const field of REQUIRED_AUDIT_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(record, field)) {
      errors.push(`missing audit field: ${field}`);
    }
  }
  if (typeof audit.id !== "string" || !audit.id.trim())
    errors.push("audit id must be a non-empty string");
  if (typeof audit.projectId !== "string" || !audit.projectId.trim())
    errors.push("projectId must be a non-empty string");
  if (!(OPERATION_KINDS as readonly string[]).includes(audit.kind))
    errors.push(`invalid operation kind: ${String(audit.kind)}`);
  if (
    !isRecord(audit.actor) ||
    typeof audit.actor.id !== "string" ||
    !audit.actor.id.trim()
  ) {
    errors.push("actor id must be a non-empty string");
  } else if (
    !(OPERATION_SURFACES as readonly string[]).includes(audit.actor.surface)
  ) {
    errors.push("actor surface is invalid");
  }
  if (!isRecord(audit.input)) errors.push("input must be an object");
  if (!(OPERATION_DECISIONS as readonly string[]).includes(audit.decision))
    errors.push(`invalid decision: ${String(audit.decision)}`);
  if (!Array.isArray(audit.policies)) errors.push("policies must be an array");
  if (!Array.isArray(audit.alternatives))
    errors.push("alternatives must be an array");
  if (
    audit.recommendation !== null &&
    (!isRecord(audit.recommendation) ||
      typeof audit.recommendation.source !== "string" ||
      typeof audit.recommendation.choice !== "string")
  ) {
    errors.push("recommendation must be null or contain source and choice");
  }
  if (
    typeof audit.effectiveChoice !== "string" ||
    !audit.effectiveChoice.trim()
  )
    errors.push("effectiveChoice must be a non-empty string");
  if (!isRecord(audit.result)) errors.push("result must be an object");
  if (
    !isRecord(audit.cleanup) ||
    typeof audit.cleanup.required !== "boolean" ||
    typeof audit.cleanup.status !== "string" ||
    !Array.isArray(audit.cleanup.actions)
  ) {
    errors.push(
      "cleanup must contain required, status and actions",
    );
  }
  if (typeof audit.createdAt !== "string" || !audit.createdAt.trim())
    errors.push("createdAt must be a non-empty string");

  const scan = (value: unknown, path: string): void => {
    if (typeof value === "string") {
      if (containsSensitiveText(value, secrets)) {
        errors.push(`audit contains secret at ${path}`);
      }
      return;
    }
    if (Array.isArray(value)) {
      value.forEach((entry, index) => scan(entry, `${path}[${index}]`));
      return;
    }
    if (!isRecord(value)) return;
    for (const [key, entry] of Object.entries(value)) {
      const nextPath = path ? `${path}.${key}` : key;
      if (PRIVATE_REASONING_KEY.test(key)) {
        errors.push(`private reasoning field not allowed at ${nextPath}`);
        continue;
      }
      scan(entry, nextPath);
    }
  };
  scan(audit, "");
  return { ok: errors.length === 0, errors };
}
