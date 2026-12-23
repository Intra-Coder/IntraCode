import type { TaskKind } from "./types";

export const SECRET_ENVIRONMENTS = ["test", "staging", "production"] as const;
export type SecretEnvironment = (typeof SECRET_ENVIRONMENTS)[number];

/** A grant ends by itself, so that nobody has to remember it. */
export const MAX_SECRET_GRANT_DAYS = 30;
/** How long before its expiry a secret starts to warn. */
export const SECRET_EXPIRY_WARNING_DAYS = 30;

/** Permission a person gave to use one secret. */
export interface SecretGrant {
  id: string;
  secretId: string;
  /** Runs of this Task, or one Run only. */
  task: TaskKind;
  runId: string | null;
  /** Exact names; a grant never covers what it does not list. */
  actions: string[];
  expiresAt: string;
  revokedAt: string | null;
  reason: string;
  grantedBy: string;
  grantedAt: string;
}

export const SECRET_REFUSALS = {
  "run-not-active": "o Run não está mais em execução",
  "secret-expired": "o segredo venceu; substitua o valor",
  "production-is-read-only": "em produção só há leitura",
  "browser-runs-project-code":
    "este navegador abre código da worktree e só recebe segredos do ambiente test",
  "not-granted": "ninguém concedeu esta ação a este Run",
  "grant-revoked": "a concessão foi revogada",
  "grant-expired": "a concessão venceu",
  "external-text":
    "o pedido deste Run veio do GitHub; a concessão precisa nomear este Run",
  "needs-named-run":
    "esta ação gera custo, expõe algo ou destrói dados; a concessão precisa nomear este Run",
} as const;
export type SecretRefusal = keyof typeof SECRET_REFUSALS;

/** Whether a Run may do one action with one secret, at this moment. */
export function evaluateSecretUse(input: {
  run: { id: string; task: TaskKind; active: boolean; externalText: boolean };
  secret: { environment: SecretEnvironment; expiresAt: string | null };
  grants: readonly SecretGrant[];
  action: string;
  effect: "read" | "write" | "destructive";
  /** A grant for the whole Task is not enough for this action. */
  namedRun?: boolean;
  now: Date;
}):
  | { ok: true; grantId: string }
  | { ok: false; reason: SecretRefusal; grantId: string | null } {
  const { run, secret, now } = input;
  const passed = (at: string | null) =>
    at !== null && Date.parse(at) <= now.getTime();
  const refuse = (reason: SecretRefusal, grantId: string | null = null) =>
    ({ ok: false, reason, grantId }) as const;
  if (!run.active) return refuse("run-not-active");
  if (secret.environment === "production" && input.effect !== "read")
    return refuse("production-is-read-only");
  if (passed(secret.expiresAt)) return refuse("secret-expired");

  let closest: { reason: SecretRefusal; grantId: string } | null = null;
  for (const grant of input.grants) {
    if (
      grant.task !== run.task ||
      (grant.runId !== null && grant.runId !== run.id) ||
      !grant.actions.includes(input.action)
    )
      continue;
    const reason = grant.revokedAt
      ? "grant-revoked"
      : passed(grant.expiresAt)
        ? "grant-expired"
        : grant.runId !== null
          ? null
          : run.externalText
            ? "external-text"
            : input.namedRun
              ? "needs-named-run"
              : null;
    if (!reason) return { ok: true, grantId: grant.id };
    // A grant that still stands explains more than one that ended.
    if (!closest || ["external-text", "needs-named-run"].includes(reason))
      closest = { reason, grantId: grant.id };
  }
  return closest
    ? refuse(closest.reason, closest.grantId)
    : refuse("not-granted");
}
