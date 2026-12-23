import {
  type SealedValue,
  SECRET_KINDS,
  sealSecret,
  type SecretBinding,
  type SecretKind,
  type SecretValue,
  secretValueProblem,
} from "@software-factory/vault/seal";
import { readFileSync } from "node:fs";

export interface SecretView extends SecretBinding {
  id: string;
  note: string | null;
  version: number;
  expiresAt: string | null;
  expiresInDays: number | null;
  state: "active" | "expiring" | "expired";
  grants: {
    id: string;
    task: string;
    runId: string | null;
    actions: string[];
    expiresAt: string;
    revokedAt: string | null;
    grantedBy: string;
  }[];
}

export interface VaultView {
  key: { keyId: string; publicKey: string } | null;
  unavailable: string | null;
  integrations: {
    id: string;
    name: string;
    purpose: string;
    secret: { kind: string };
    actions: {
      name: string;
      label: string;
      effect: string;
      costs: boolean;
      exposes: boolean;
    }[];
  }[];
  secrets: SecretView[];
}

export interface VaultUseView {
  at: string;
  secretName: string;
  environment: string;
  actor: string;
  runId: string | null;
  action: string;
  outcome: string;
  detail: string | null;
}

/** Reads one line without showing it. */
async function readHidden(label: string): Promise<string> {
  const { stdin, stderr } = process;
  stderr.write(`${label}: `);
  stdin.setRawMode(true);
  let typed = "";
  try {
    for await (const chunk of stdin)
      for (const character of String(chunk)) {
        if (character === "\r" || character === "\n") return typed;
        if (character === "\u0003") throw new Error("cancelado");
        typed =
          character === "\u007f" || character === "\b"
            ? typed.slice(0, -1)
            : typed + character;
      }
    return typed;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stderr.write("\n");
  }
}

/** Reads a value that must not stay in the shell's history. */
export const readUnseen = async (label: string): Promise<string> =>
  process.stdin.isTTY
    ? readHidden(label)
    : (await Bun.stdin.text()).replace(/\r?\n$/, "");

/**
 * Collects a value from files, the terminal or the standard input. Arguments
 * would leave it in the shell's history and in the list of processes.
 */
export async function readSecretValue(
  kind: SecretKind,
  options: { username?: string; file?: string },
): Promise<SecretValue> {
  const value: SecretValue = {};
  for (const { name, label, ...field } of SECRET_KINDS[kind].fields) {
    if ("public" in field) {
      if (!options.username) throw new Error("falta --username");
      value[name] = options.username;
    } else if ("file" in field) {
      if (!options.file) throw new Error("falta --file com o certificado");
      value[name] = readFileSync(options.file).toString("base64");
    } else if (options.file && kind !== "certificate")
      value[name] = readFileSync(options.file, "utf8").trim();
    else value[name] = await readUnseen(label);
  }
  const problem = secretValueProblem(kind, value);
  if (problem) throw new Error(problem);
  return value;
}

/** What the Orchestrator receives: the value leaves this machine sealed. */
export async function sealedRegistration(
  publicKey: string,
  binding: SecretBinding,
  value: SecretValue,
  options: { expiresAt: string | null; note?: string; replace: boolean },
): Promise<SecretBinding & typeof options & { sealed: SealedValue }> {
  return {
    projectId: binding.projectId,
    environment: binding.environment,
    name: binding.name,
    kind: binding.kind,
    integration: binding.integration,
    origins: binding.origins,
    ...options,
    sealed: await sealSecret(publicKey, binding, value),
  };
}

const day = (date: string) => date.slice(0, 10);

export function formatSecret(secret: SecretView): string {
  const warning = {
    active: "",
    expiring: `  VENCE EM ${secret.expiresInDays} DIAS`,
    expired: "  VENCIDO",
  }[secret.state];
  const active = secret.grants.filter(
    (grant) =>
      !grant.revokedAt && Date.parse(grant.expiresAt) > Date.now(),
  );
  return [
    `${secret.projectId}/${secret.environment}/${secret.name}  ${SECRET_KINDS[secret.kind].label}, versão ${secret.version}${warning}`,
    ...(secret.note ? [`  ${secret.note}`] : []),
    `  usado por ${secret.integration ?? (secret.kind === "variable" ? "processos do projeto" : "navegador")} em ${secret.origins.join(", ")}`,
    ...(active.length === 0
      ? ["  sem concessão: nenhum Run consegue usar"]
      : active.map(
          (grant) =>
            `  concessão ${grant.id}: ${grant.actions.join(", ")} para ${grant.runId ? `o Run ${grant.runId}` : `Runs de ${grant.task}`}, até ${day(grant.expiresAt)}, por ${grant.grantedBy}`,
        )),
  ].join("\n");
}

export const formatVaultUse = (use: VaultUseView): string =>
  `${use.at}  ${use.environment}/${use.secretName}  ${use.action}  ${
    { done: "feito", failed: "falhou", refused: "RECUSADO" }[use.outcome] ??
    use.outcome
  }  ${use.actor}${use.runId ? ` no Run ${use.runId}` : ""}${use.detail ? `  (${use.detail})` : ""}`;

const EFFECTS: Record<string, string> = {
  read: "leitura",
  write: "escrita",
  destructive: "destrutiva",
};

export const formatIntegration = (
  integration: VaultView["integrations"][number],
): string =>
  [
    `${integration.id}  ${integration.name}: ${integration.purpose}`,
    `  precisa de: ${SECRET_KINDS[integration.secret.kind as SecretKind].label.toLowerCase()}`,
    ...integration.actions.map(
      ({ name, label, effect, costs, exposes }) =>
        `  ${name}  ${EFFECTS[effect]}${costs ? ", pode gerar custo" : ""}${exposes ? ", muda o que está exposto na internet" : ""}  ${label}`,
    ),
  ].join("\n");
