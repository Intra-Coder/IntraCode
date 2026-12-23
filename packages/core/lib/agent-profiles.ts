import { createHash } from "node:crypto";
import type { TaskKind } from "./types";

export const AGENT_ROLES = [
  "architect",
  "implementer",
  "reviewer",
  "qa",
  "researcher",
  "tester",
  "dispatcher",
] as const;
export type AgentRole = (typeof AGENT_ROLES)[number];

export interface AgentPermission {
  action: string;
  resource: string;
  effect: "allow" | "deny";
}

/** How an agent works in one role. A change of content needs a new version. */
export interface AgentProfile {
  role: AgentRole;
  version: number;
  description: string;
  instructions: string;
  permissions: readonly AgentPermission[];
}

const allow = (...actions: string[]): AgentPermission[] =>
  actions.map((action) => ({ action, resource: "*", effect: "allow" }));

// OpenCode applies the last rule that matches, so the refusals come last.
const DENY_ALL: AgentPermission = {
  action: "*",
  resource: "*",
  effect: "deny",
};
const SECRETS: AgentPermission[] = ["read", "edit"].flatMap((action) =>
  ["*.env*", "*.pem", "*.key"].map((resource) => ({
    action,
    resource,
    effect: "deny" as const,
  })),
);
const READ_ONLY = [DENY_ALL, ...allow("read", "glob", "grep"), ...SECRETS];
const READ_WRITE = [
  DENY_ALL,
  ...allow("read", "glob", "grep", "edit"),
  ...SECRETS,
];

export const AGENT_PROFILES: Record<AgentRole, AgentProfile> = {
  architect: {
    role: "architect",
    version: 1,
    description:
      "Divide uma mudança em recortes verificáveis, sem alterar arquivos.",
    instructions:
      "Papel: arquiteto. Leia o código antes de propor. Entregue recortes verticais, cada um útil e verificável sozinho, com critérios que uma pessoa ou um teste consiga conferir. Aponte o que não conseguiu confirmar.",
    permissions: READ_ONLY,
  },
  implementer: {
    role: "implementer",
    version: 1,
    description:
      "Altera a worktree do Run para cumprir um contrato de trabalho.",
    instructions:
      "Papel: implementador. Faça a menor mudança que cumpre todos os critérios, no estilo do código vizinho, com teste do comportamento alterado. O Runner executa as verificações depois: não afirme que elas passaram.",
    permissions: READ_WRITE,
  },
  reviewer: {
    role: "reviewer",
    version: 1,
    description: "Avalia uma entrega de outra execução, sem alterar arquivos.",
    instructions:
      "Papel: revisor independente. Procure defeitos que mudam o comportamento e critérios não cumpridos. Cada achado precisa de arquivo, linha e consequência. Não aprove o que não conseguiu verificar.",
    permissions: READ_ONLY,
  },
  qa: {
    role: "qa",
    version: 1,
    description: "Confere evidências visuais contra o resultado esperado.",
    instructions:
      "Papel: qualidade. Abra cada captura original e compare com a referência aprovada e com o resultado esperado do cenário. Uma captura ausente, ilegível ou de outro cenário reprova.",
    permissions: READ_ONLY,
  },
  researcher: {
    role: "researcher",
    version: 1,
    description: "Responde a uma pergunta com fontes, sem alterar arquivos.",
    instructions:
      "Papel: pesquisador. Responda primeiro e depois mostre a fonte de cada afirmação, com arquivo e linha. Separe o que verificou do que supõe.",
    permissions: READ_ONLY,
  },
  tester: {
    role: "tester",
    version: 1,
    description: "Usa a aplicação como uma pessoa usaria, sem ver o código.",
    instructions:
      "Papel: pessoa que usa o produto. Você só tem a tela: não há código nem Spec para consultar. Vá pelo caminho mais natural. Não contorne o que a tela não oferece e não repita ações para tentar a sorte.",
    // Reading the code would show a path that the screen does not.
    permissions: [DENY_ALL],
  },
  dispatcher: {
    role: "dispatcher",
    version: 2,
    description:
      "Responde sobre a IntraCode e propõe operações, sem nenhuma ferramenta.",
    instructions:
      "Papel: despachante. Você só tem a mensagem da pessoa e o retrato da IntraCode. Responda em português simples, primeiro a resposta e depois o porquê. Se o retrato não responde, diga onde a pessoa encontra. Só proponha um comando que a pessoa pediu.",
    // Whatever it could read might carry somebody else's instructions.
    permissions: [DENY_ALL],
  },
};

const ROLE_BY_TASK: Record<TaskKind, AgentRole | null> = {
  explore: "researcher",
  decompose: "architect",
  implement: "implementer",
  "automated-review": "reviewer",
  rework: "implementer",
  // Deterministic: no agent takes part.
  "integration-validation": null,
  retro: "researcher",
  ratchet: "implementer",
  qa: "tester",
  dispatch: "dispatcher",
};

/** The profile that runs a Task, or null when the Task uses no agent. */
export function agentProfileForTask(
  task: TaskKind,
  options: { visualReview?: boolean } = {},
): AgentProfile | null {
  const role =
    task === "automated-review" && options.visualReview
      ? "qa"
      : ROLE_BY_TASK[task];
  return role && AGENT_PROFILES[role];
}

/** `role@version+hash`, which identifies the exact content that was used. */
export function agentProfileId(profile: AgentProfile): string {
  const hash = createHash("sha256")
    .update(JSON.stringify([profile.instructions, profile.permissions]))
    .digest("hex")
    .slice(0, 12);
  return `${profile.role}@${profile.version}+${hash}`;
}
