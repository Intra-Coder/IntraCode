import type { GlyphName } from "./icons";
import type { Acceptance, Run, Runner } from "./types";

/**
 * The voice of the panel. The Orchestrator answers with codes; here each one
 * becomes a sentence. A code without a sentence is shown in plain letters.
 */

const spaced = (code: string) => code.replaceAll(/[-_.]/g, " ");
const said = (dictionary: Record<string, string>, code: string) =>
  dictionary[code] ?? spaced(code);

const TASKS: Record<string, string> = {
  explore: "Investigar",
  decompose: "Planejar",
  implement: "Construir",
  "automated-review": "Revisar",
  rework: "Corrigir",
  "integration-validation": "Conferir a integração",
  retro: "Aprender com os trabalhos",
  ratchet: "Reduzir dívida técnica",
  qa: "Avaliar com QA",
  dispatch: "Conversar com o Despachante",
};
export const taskName = (task: string) => said(TASKS, task);

const STATUSES: Record<string, string> = {
  queued: "Na fila",
  assigned: "Começando",
  running: "Em andamento",
  blocked: "Espera você",
  succeeded: "Terminou",
  failed: "Parou com erro",
  cancelled: "Cancelado",
  expired: "Interrompido",
};
export const statusName = (status: string) => said(STATUSES, status);
export const STATUS_IDS = Object.keys(STATUSES);
export const isActive = (status: string) =>
  ["queued", "assigned", "running"].includes(status);

const PROOFS: Record<string, string> = {
  delivery: "Entrega guardada",
  verification: "Verificações do projeto",
  review: "Revisão por outro agente",
  validation: "Conferência com a versão atual",
};
export const proofName = (kind: string) => said(PROOFS, kind);

const REASONS: Record<string, string> = {
  "missing-proof": "falta uma prova",
  "stale-proof": "uma prova venceu",
  "base-unobserved": "a IntraCode ainda não leu a versão atual do projeto",
  "base-advanced": "o projeto mudou depois da conferência",
  "base-ref-mismatch": "a conferência foi feita sobre outra linha do projeto",
  "evaluated-commit-mismatch": "a conferência foi feita em outra versão",
  "review-not-approved": "a revisão ainda não aprovou",
  "validation-not-valid": "a conferência com a versão atual não passou",
  "run-not-succeeded": "o trabalho não terminou bem",
  "run-open": "o trabalho ainda não terminou",
  "intention-not-proven": "o QA ainda não provou a intenção",
  "delivery-missing": "nada foi guardado ainda",
  "integration-missing": "ainda não foi integrada",
  "publication-missing": "ainda não foi publicada",
  "integration-commit-mismatch": "o que foi integrado é outra versão",
  "publication-commit-mismatch": "o que foi publicado é outra versão",
  "missing-visual-review": "falta a revisão das telas",
  "visual-review-not-approved": "a revisão das telas não aprovou",
  "visual-review-stale": "a revisão das telas venceu",
  "visual-review-captures-invalid": "as capturas das telas não valem",
  "visual-review-coverage-incomplete": "faltam telas na revisão",
  "visual-review-reference-mismatch":
    "a revisão das telas usou outra referência",
  "human-approval-missing": "falta a aprovação de uma pessoa",
  "source-delivery-unavailable": "a entrega de origem não está disponível",
  "quota-exhausted": "o limite de uso do modelo acabou",
  "rate-limit": "o modelo pediu para esperar",
  "model-not-found": "o modelo não está disponível",
  "api-failure": "o serviço do modelo falhou",
  "capacity-denied": "não havia máquina livre",
  "budget-exhausted": "o orçamento acabou",
  "budget-insufficient": "o orçamento não cobre este trabalho",
  "implementation-paused": "novas construções estão pausadas",
  "rework-limit-exhausted": "as tentativas de correção acabaram",
  "no-eligible-alternative": "não havia outro modelo permitido",
  "single-option": "só havia uma opção",
  "maintenance-budget-exhausted": "o orçamento da manutenção acabou",
  "maintenance-budget-insufficient":
    "o orçamento da manutenção não cobre este trabalho",
  "maintenance-capacity-exhausted": "já há manutenção demais ao mesmo tempo",
  "maintenance-budget-unconfigured":
    "ninguém definiu quanto a manutenção pode gastar",
  "maintenance-capacity-unconfigured":
    "ninguém definiu quantas manutenções cabem ao mesmo tempo",
};
/** A reason as part of a sentence: "a revisão ainda não aprovou". */
export const reasonText = (reason: string) =>
  reason.includes(" ") ? reason : said(REASONS, reason);

const join = (items: string[]) =>
  items.length > 1
    ? `${items.slice(0, -1).join(", ")} e ${items.at(-1)}`
    : (items[0] ?? "");
export const reasonList = (reasons: readonly string[]) =>
  join([...new Set(reasons.map(reasonText))]);
export { join as list };

const REFUSALS: [RegExp, string][] = [
  [
    /no finished .*review/i,
    "Esta entrega ainda não tem uma revisão concluída.",
  ],
  [/no GitHub repository/i, "Este projeto não tem um repositório do GitHub."],
  [
    /only permits dev/i,
    "Os trabalhos só podem partir do ramo dev. Troque o ramo em Projetos.",
  ],
  [/insufficient autonomy/i, "A autonomia do projeto não permite isto."],
  [/confirmation (is )?required/i, "Falta a sua confirmação."],
  [/implementation.*paus/i, "Novas construções estão pausadas neste projeto."],
  [/not found/i, "A IntraCode não encontrou este item."],
  [/unauthori[sz]ed|token/i, "O acesso não foi aceito."],
  [/forbidden|not allowed/i, "Você não tem permissão para isto."],
  [/HTTP 5\d\d|Failed to fetch|network/i, "A IntraCode não respondeu."],
];
/** What the Orchestrator refused, in the operator's words when known. */
export const refusal = (message: string) =>
  REFUSALS.find(([pattern]) => pattern.test(message))?.[1] ?? null;

/** How sure one can be of something. The same three words on every screen. */
export const CERTAINTY = {
  proven: {
    glyph: "s-ok",
    label: "Provado",
    about: "conferido pela IntraCode",
  },
  claimed: {
    glyph: "s-claim",
    label: "Só o agente diz",
    about: "afirmado, sem prova",
  },
  unknown: { glyph: "s-unk", label: "Ninguém sabe", about: "sem informação" },
} as const satisfies Record<
  string,
  { glyph: GlyphName; label: string; about: string }
>;
export type Certainty = keyof typeof CERTAINTY;

export const minutes = (ms: number): string => {
  const total = Math.max(0, Math.round(ms / 60_000));
  if (total < 1) return "menos de 1 min";
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  if (hours < 48)
    return total % 60 ? `${hours} h ${total % 60} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} dias`;
};
export const since = (at: string) => minutes(Date.now() - Date.parse(at));

const clockOf = (date: Date) =>
  `${date.getHours()}h${String(date.getMinutes()).padStart(2, "0")}`;
const monthDay = new Intl.DateTimeFormat("pt-BR", {
  day: "numeric",
  month: "long",
});
/** "hoje às 8h47", "ontem às 22h31" or "3 de dezembro às 9h05". */
export function moment(at: string): string {
  const date = new Date(at);
  const day = (value: Date) =>
    new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(date)) / 86_400_000);
  const name =
    days === 0 ? "hoje" : days === 1 ? "ontem" : monthDay.format(date);
  return `${name} às ${clockOf(date)}`;
}

const COUNTS = [
  ["nenhum", "nenhuma"],
  ["um", "uma"],
  ["dois", "duas"],
  ...["três", "quatro", "cinco", "seis", "sete", "oito", "nove", "dez"].map(
    (word) => [word, word],
  ),
];
/** Small numbers in words, as people write them. */
export const count = (value: number, feminine = false) =>
  COUNTS[value]?.[feminine ? 1 : 0] ?? value.toLocaleString("pt-BR");
export const capital = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);
/** The same sentence after a colon or a comma. */
export const lower = (text: string) =>
  text.charAt(0).toLowerCase() + text.slice(1);

/** The path of a delivery, in the order in which it happens. */
export const STAGES: Record<string, { name: string; ahead: string }> = {
  "run-closed": {
    name: "Trabalho encerrado",
    ahead: "O agente ainda está trabalhando.",
  },
  "delivery-persisted": {
    name: "Entrega guardada",
    ahead: "A IntraCode guarda o resultado fora da máquina antes de limpar.",
  },
  "delivery-integrated": {
    name: "Integrada",
    ahead: "Entra na versão do projeto depois da sua autorização.",
  },
  "delivery-accepted": {
    name: "Aceita",
    ahead: "Todas as provas precisam valer sobre a versão atual do projeto.",
  },
  "delivery-published": {
    name: "Publicada",
    ahead: "Ir para as pessoas pede outra autorização sua.",
  },
};
export const stageName = (state: string) =>
  STAGES[state]?.name ?? spaced(state);

const reached = (acceptance: Acceptance | null | undefined, state: string) =>
  acceptance?.states.some((entry) => entry.state === state && entry.achieved) ??
  false;

export const WRITES = ["implement", "rework", "ratchet"];

export interface Situation {
  glyph: GlyphName;
  /** A whole sentence about where the work is. */
  text: string;
  certainty: Certainty | null;
}

/** Where one Run is, and how sure IntraCode can be of it. */
export function situation(
  run: Run,
  runners: readonly Runner[] = [],
): Situation {
  const runner = runners.find(({ id }) => id === run.assignedRunner);
  const machine = runner?.name ?? run.assignedRunner;
  switch (run.status) {
    case "queued":
      return {
        glyph: "s-todo",
        text: run.dispatch?.runnerId
          ? `Na fila, à espera de ${run.dispatch.runnerId}.`
          : "Na fila, à espera de uma máquina.",
        certainty: null,
      };
    case "assigned":
    case "running":
      return ["stale", "offline"].includes(runner?.health?.status ?? "")
        ? {
            glyph: "s-unk",
            text: `Não dá para saber se continua: ${machine} não responde.`,
            certainty: "unknown",
          }
        : {
            glyph: "s-run",
            text: `Em andamento${machine ? ` em ${machine}` : ""}${run.startedAt ? ` há ${since(run.startedAt)}` : ""}.`,
            certainty: null,
          };
    case "blocked":
      return {
        glyph: "s-wait",
        text: "O agente parou com uma dúvida e espera a sua resposta.",
        certainty: null,
      };
    case "failed":
      return {
        glyph: "s-no",
        text: "Parou com erro.",
        certainty: null,
      };
    case "cancelled":
      return { glyph: "s-no", text: "Foi cancelado.", certainty: null };
    case "expired":
      return {
        glyph: "s-no",
        text: "Foi interrompido: a máquina deixou de responder.",
        certainty: null,
      };
  }
  const { acceptance } = run;
  const proven = (text: string): Situation => ({
    glyph: "s-ok",
    text,
    certainty: "proven",
  });
  if (reached(acceptance, "delivery-published")) return proven("Publicada.");
  if (reached(acceptance, "delivery-integrated"))
    return proven(
      reached(acceptance, "delivery-accepted")
        ? "Integrada e aceita."
        : "Integrada ao projeto.",
    );
  if (reached(acceptance, "delivery-accepted"))
    return proven("Pronta, testada e revisada.");
  if (reached(acceptance, "delivery-persisted"))
    return proven("A entrega está guardada.");
  return {
    glyph: "s-claim",
    text: WRITES.includes(run.task)
      ? "Terminou, segundo o agente. Falta conferir."
      : "Terminou. O resultado é o relato do agente.",
    certainty: "claimed",
  };
}

const EVENTS: Record<string, string> = {
  "run.created": "O pedido chegou à IntraCode.",
  "run.classified": "A IntraCode avaliou o tamanho do pedido.",
  "selection.decided": "A IntraCode escolheu a máquina e o modelo.",
  "runner.selected": "A IntraCode escolheu a máquina.",
  "run.assigned": "Uma máquina recebeu o trabalho.",
  "run.running": "O agente começou.",
  "phase.changed": "O trabalho mudou de fase.",
  "harness.prepared": "O ambiente do agente ficou pronto.",
  "model.attempt": "O agente fez uma tentativa.",
  "model.failed": "Uma tentativa do modelo falhou.",
  "fallback.blocked": "Não havia outro modelo permitido.",
  "budget.checked": "O orçamento foi conferido.",
  "budget.reserved": "O custo previsto foi reservado.",
  "budget.reconciled": "O custo real foi registrado.",
  "budget.blocked": "O orçamento impediu a tentativa.",
  "quota.checked": "O limite do modelo foi conferido.",
  "quota.blocked": "O limite do modelo impediu a tentativa.",
  "capacity.reserved": "O espaço na máquina foi reservado.",
  "capacity.denied": "A máquina não tinha espaço.",
  "capacity.released": "O espaço na máquina foi liberado.",
  "usage.recorded": "O uso do modelo foi registrado.",
  "sandbox.finished": "Um comando isolado terminou.",
  "artifact.recorded": "Um arquivo foi guardado.",
  "artifact.verified": "A cópia guardada foi conferida.",
  "context.packaged": "O contexto foi guardado para continuar depois.",
  "context.finalized": "O contexto foi fechado.",
  "proof.recorded": "A IntraCode registrou uma prova.",
  "proof.invalidated": "Uma prova deixou de valer.",
  "restoration.verified":
    "A IntraCode conferiu que consegue refazer a entrega.",
  "publish.push_verified": "A entrega chegou ao GitHub.",
  "publish.pr_created": "A proposta de mudança foi aberta.",
  "publish.failed": "A entrega não chegou ao GitHub.",
  "publication.recorded": "A entrega foi registrada.",
  "acceptance.granted": "As provas bastam para o aceite.",
  "acceptance.refused": "Ainda faltam provas para o aceite.",
  "review.scheduled": "Outro agente vai revisar.",
  "review.recorded": "A revisão terminou.",
  "review.approved": "A revisão aprovou.",
  "rework.scheduled": "Uma correção foi pedida.",
  "rework.completed": "A correção terminou.",
  "validation.scheduled": "A IntraCode vai conferir com a versão atual.",
  "validation.valid": "A entrega combina com a versão atual.",
  "validation.conflict": "A entrega conflita com a versão atual.",
  "integration.granted": "A integração foi autorizada.",
  "integration.refused": "A integração foi recusada.",
  "integration.recorded": "A entrega entrou no projeto.",
  "run.blocked": "O agente parou com uma dúvida.",
  "run.responded": "Você respondeu.",
  "run.retry": "O trabalho foi repetido.",
  "run.reassigned": "O trabalho mudou de máquina.",
  "run.cancelled": "O trabalho foi cancelado.",
  "run.failed": "O trabalho parou com erro.",
  "run.succeeded": "O agente terminou.",
  "run.reconciled": "A IntraCode conferiu o estado do trabalho.",
  "cleanup.completed": "A máquina foi limpa.",
  "cleanup.blocked": "A limpeza esperou: havia algo ainda não guardado.",
  "cleanup.deferred": "A limpeza ficou para depois.",
  "recovery.preserved": "O que não terminou foi preservado.",
  "operation.recorded": "Uma decisão foi registrada.",
  "host.lost": "A máquina deixou de responder.",
  "secret.use": "Um segredo do Cofre foi usado.",
  "visual-review.approved": "A revisão das telas aprovou.",
  "visual-review.findings": "A revisão das telas encontrou diferenças.",
  "visual-evidence.recorded": "Uma captura de tela foi guardada.",
};
export const eventText = (type: string) => EVENTS[type] ?? null;

/** What each operation is called here, and what happens after it. */
export const OPERATIONS: Record<
  string,
  { title: string; button: string; effect: string }
> = {
  "create-trigger": {
    title: "Novo trabalho",
    button: "Pedir",
    effect: "A IntraCode escolhe a máquina e o modelo, se você não escolher.",
  },
  "respond-to-blocked": {
    title: "Responder",
    button: "Enviar resposta",
    effect:
      "Um novo trabalho continua de onde o outro parou, com a sua resposta.",
  },
  "retry-blocked-run": {
    title: "Tentar de novo",
    button: "Tentar de novo",
    effect: "Um novo trabalho repete este, sem uma resposta sua.",
  },
  "approve-decision": {
    title: "Autorizar",
    button: "Autorizar",
    effect: "A sua autorização fica registrada e o pedido segue.",
  },
  "reject-decision": {
    title: "Recusar",
    button: "Recusar",
    effect: "O pedido é encerrado sem efeito.",
  },
  "cancel-operation": {
    title: "Descartar o pedido",
    button: "Descartar",
    effect: "O pedido é encerrado sem efeito.",
  },
  "pause-implementations": {
    title: "Pausar novas construções",
    button: "Pausar",
    effect:
      "Nada novo começa a mudar o código. Revisões, correções e integrações continuam.",
  },
  "resume-implementations": {
    title: "Retomar construções",
    button: "Retomar",
    effect: "A fila volta a andar.",
  },
  "authorize-integration": {
    title: "Autorizar integração",
    button: "Autorizar",
    effect:
      "A entrega entra na versão de desenvolvimento do projeto. Publicar é outra decisão sua.",
  },
  "authorize-publication": {
    title: "Autorizar publicação",
    button: "Publicar",
    effect: "A entrega aceita vai para o ambiente escolhido.",
  },
  "decide-retro-proposal": {
    title: "Decidir a proposta",
    button: "Decidir",
    effect: "A IntraCode guarda a decisão e só age se você aceitar.",
  },
  "set-work-dependency": {
    title: "Nova dependência",
    button: "Criar",
    effect: "O item bloqueado só começa quando o outro terminar.",
  },
  "set-work-completion": {
    title: "Marcar como concluído",
    button: "Marcar",
    effect: "O que dependia deste item pode começar.",
  },
  "cancel-run": {
    title: "Cancelar trabalho",
    button: "Cancelar trabalho",
    effect: "A máquina para o agente e limpa o que ele deixou.",
  },
  "redirect-run": {
    title: "Mudar máquina ou modelo",
    button: "Mudar",
    effect: "Vale enquanto o trabalho está na fila.",
  },
  "request-rework": {
    title: "Pedir correção",
    button: "Enviar",
    effect:
      "A IntraCode abre uma correção com o seu pedido. O que já está guardado continua guardado.",
  },
  "discuss-spec": {
    title: "Novo planejamento",
    button: "Enviar",
    effect:
      "Um agente lê o projeto e responde com um plano. Nada muda no código.",
  },
  "publish-spec": {
    title: "Publicar o plano no GitHub",
    button: "Publicar",
    effect: "O plano vira uma Issue, com outra para cada parte.",
  },
  "dispatch-spec": {
    title: "Começar o plano",
    button: "Começar",
    effect: "Cada parte vira um trabalho, na ordem das dependências.",
  },
  "open-ci-experiment": {
    title: "Novo experimento",
    button: "Medir e começar",
    effect: "A IntraCode guarda a medição de hoje para comparar depois.",
  },
  "close-ci-experiment": {
    title: "Medir de novo",
    button: "Medir e decidir",
    effect:
      "A IntraCode compara com a medição inicial. Se piorou, abre um trabalho que desfaz a mudança.",
  },
  "grant-secret": {
    title: "Permitir o uso",
    button: "Permitir",
    effect:
      "Os trabalhos escolhidos podem usar este segredo até o prazo. Você pode retirar antes.",
  },
  "revoke-secret-grant": {
    title: "Retirar a permissão",
    button: "Retirar",
    effect: "O próximo uso já é recusado, mesmo em um trabalho em andamento.",
  },
  "retire-secret": {
    title: "Apagar do Cofre",
    button: "Apagar",
    effect:
      "O valor é apagado e as permissões acabam. O registro de uso continua.",
  },
  "start-qa": {
    title: "Avaliar com QA",
    button: "Avaliar",
    effect:
      "Agentes usam o produto como uma pessoa usaria. A IntraCode julga o que o navegador gravou.",
  },
  "confirm-qa": {
    title: "Confirmar as intenções",
    button: "São estas",
    effect:
      "A IntraCode julga de novo a mesma evidência, agora contra o que você confirmou.",
  },
  "report-qa": {
    title: "Pedir a correção",
    button: "Pedir",
    effect:
      "A IntraCode abre uma Issue com os passos e uma correção. Depois, avalia de novo.",
  },
  "stop-qa": {
    title: "Parar a avaliação",
    button: "Parar",
    effect: "A avaliação termina sem veredito.",
  },
  "review-choice": {
    title: "Rever a decisão",
    button: "Enviar",
    effect: "O agente segue com a escolha que você mantiver ou mudar.",
  },
  "set-variable": {
    title: "Variável",
    button: "Salvar",
    effect: "Vale a partir do próximo trabalho deste projeto.",
  },
  "remove-variable": {
    title: "Remover variável",
    button: "Remover",
    effect: "O próximo trabalho já começa sem ela.",
  },
};
export const operationName = (kind: string) =>
  OPERATIONS[kind]?.title ?? spaced(kind);

/** What IntraCode may do in a project, by level. */
export const AUTONOMY = [
  "Explora e recomenda, sem mudar nada",
  "Constrói e abre a proposta de mudança",
  "Também revisa, corrige e prepara a integração",
  "Também integra, com a sua autorização",
  "Também publica, com a sua autorização",
];
