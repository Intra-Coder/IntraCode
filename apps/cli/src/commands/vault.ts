import type { SecretBinding, SecretKind } from "@software-factory/vault/seal";
import { SECRET_KINDS } from "@software-factory/vault/seal";
import { request } from "../client";
import { actorIdFlag, type CommandCall, stringFlag } from "../flags";
import { printOperationExecution } from "../print";
import {
  formatIntegration,
  formatSecret,
  formatVaultUse,
  readSecretValue,
  sealedRegistration,
  type SecretView,
  type VaultUseView,
  type VaultView,
} from "../vault";
import type { OperationExecutionView } from "../views";

export async function handleVaultCommands({
  command,
  action,
  explicitId,
  flags,
}: CommandCall): Promise<number | null> {
  if (command !== "vault") return null;
  const json = flags.has("json");
  const show = <T>(data: T, text: (data: T) => string) => {
    console.log(json ? JSON.stringify(data, null, 2) : text(data));
    return 0;
  };
  const required = (key: string) => {
    const value = stringFlag(flags, key);
    if (!value) throw new Error(`vault ${action} requires --${key}`);
    return value;
  };
  const projectId = stringFlag(flags, "project");
  const query = projectId ? `?projectId=${encodeURIComponent(projectId)}` : "";
  const read = () => request<VaultView>("GET", `/api/vault${query}`);
  const actor = { id: actorIdFlag(flags), surface: "cli" };
  const keyOf = ({ key, unavailable }: VaultView) => {
    if (!key) throw new Error(unavailable ?? "o cofre não está disponível");
    return key;
  };
  /** A person names a secret the way it was registered. */
  const find = async (): Promise<{ vault: VaultView; secret: SecretView }> => {
    const environment = required("environment");
    required("project");
    const vault = await read();
    const secret = vault.secrets.find(
      ({ name, environment: at }) => name === explicitId && at === environment,
    );
    if (!secret)
      throw new Error(`não existe ${environment}/${explicitId ?? "NOME"}`);
    return { vault, secret };
  };
  const operate = async (kind: string, input: Record<string, unknown>) => {
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind,
        projectId: required("project"),
        actor,
        ...(flags.has("confirm")
          ? { confirmation: { confirmed: true, by: actor.id } }
          : {}),
        input: { ...input, reason: required("reason") },
      },
    );
    if (json) console.log(JSON.stringify(result, null, 2));
    else printOperationExecution(result);
    return 0;
  };

  switch (action) {
    case "list":
      return show(await read(), ({ key, unavailable, secrets }) =>
        [
          key ? `Chave do cofre: ${key.keyId}` : `Cofre parado: ${unavailable}`,
          ...(secrets.length > 0
            ? secrets.map(formatSecret)
            : ["Nenhum segredo cadastrado."]),
        ].join("\n"),
      );
    case "catalog":
      return show((await read()).integrations, (entries) =>
        entries.map(formatIntegration).join("\n"),
      );
    case "uses": {
      const run = stringFlag(flags, "run");
      const uses = await request<VaultUseView[]>(
        "GET",
        `/api/vault/uses?${new URLSearchParams({
          ...(projectId ? { projectId } : {}),
          ...(run ? { runId: run } : {}),
        })}`,
      );
      return show(uses, (entries) =>
        entries.length > 0
          ? entries.map(formatVaultUse).join("\n")
          : "Nenhum uso registrado.",
      );
    }
    case "add":
    case "replace": {
      const replace = action === "replace";
      const existing = replace ? await find() : null;
      const vault = existing?.vault ?? (await read());
      const key = keyOf(vault);
      const integration = stringFlag(flags, "integration") ?? null;
      const kind = existing?.secret.kind ?? required("kind");
      if (!Object.hasOwn(SECRET_KINDS, kind))
        throw new Error(
          `--kind deve ser ${Object.keys(SECRET_KINDS).join(", ")}`,
        );
      const binding: SecretBinding = existing?.secret ?? {
        projectId: required("project"),
        environment: required("environment"),
        name: explicitId ?? "",
        kind: kind as SecretKind,
        integration,
        origins: required("origin").split(","),
      };
      console.error(
        `Selando com a chave ${key.keyId}. Confira se é a que o Broker mostrou ao iniciar.`,
      );
      const value = await readSecretValue(binding.kind, {
        username: stringFlag(flags, "username"),
        file: stringFlag(flags, "file"),
      });
      const saved = await request<SecretView>("POST", "/api/vault/secrets", {
        ...(await sealedRegistration(key.publicKey, binding, value, {
          expiresAt: stringFlag(flags, "expires") ?? null,
          ...(flags.has("note")
            ? { note: stringFlag(flags, "note") ?? "" }
            : {}),
          replace,
        })),
        actor,
      });
      return show(saved, formatSecret);
    }
    case "rekey":
      return show(
        await request<{ keyId: string; resealed: number }>(
          "POST",
          "/api/vault/rekey",
          { actor },
        ),
        ({ keyId, resealed }) =>
          `${resealed} segredos selados de novo com a chave ${keyId}.`,
      );
    case "grant": {
      const { secret } = await find();
      return operate("grant-secret", {
        secretId: secret.id,
        actions: required("actions"),
        ...(stringFlag(flags, "run")
          ? { runId: required("run") }
          : { task: required("task") }),
        days: Number(stringFlag(flags, "days") ?? 1),
      });
    }
    case "revoke":
      return operate("revoke-secret-grant", { grantId: explicitId });
    case "retire":
      return operate("retire-secret", { secretId: (await find()).secret.id });
    default:
      return null;
  }
}
