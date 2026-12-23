import {
  type SecretBinding,
  WORKTREE_ORIGIN,
} from "@software-factory/vault/seal";
import { readFileSync } from "node:fs";
import { request } from "../client";
import { actorIdFlag, type CommandCall, stringFlag } from "../flags";
import { printOperationExecution } from "../print";
import {
  readSecretValue,
  readUnseen,
  sealedRegistration,
  type SecretView,
  type VaultView,
} from "../vault";
import type { OperationExecutionView } from "../views";

interface VariablesView {
  variables: {
    name: string;
    kind: "plain" | "secret";
    value: string | null;
    secretId: string | null;
    comment: string | null;
  }[];
  missing: { name: string; comment: string | null; example: string | null }[];
  expectedFrom: string | null;
}

interface SettingsView {
  editable: boolean;
  reason: string | null;
  settings: {
    name: string;
    group: string;
    default: string | null;
    value: string | null;
    secret: boolean;
    isSet: boolean;
    editable: boolean;
    reason: string | null;
    pending: boolean;
  }[];
}

const formatVariables = (view: VariablesView): string =>
  [
    ...view.variables.map(
      ({ name, kind, value }) =>
        `${name}=${kind === "secret" ? "[no cofre]" : value}`,
    ),
    ...view.missing.map(
      ({ name, comment, example }) =>
        `FALTA ${name}${comment ? `  ${comment}` : ""}${example ? `  (exemplo: ${example})` : ""}`,
    ),
    view.expectedFrom
      ? `Nomes esperados: ${view.expectedFrom}`
      : "O projeto não tem .env.example na branch base.",
  ].join("\n");

const formatSettings = ({ reason, settings }: SettingsView): string =>
  [
    ...(reason ? [`Somente leitura: ${reason}`] : []),
    ...settings.map((setting) => {
      const value = setting.isSet
        ? (setting.value ?? "[definido]")
        : (setting.default ?? "[sem valor]");
      return `${setting.name}=${value}${setting.pending ? "  VALE NO PRÓXIMO INÍCIO" : ""}${setting.reason ? `  (fixo: ${setting.reason})` : ""}`;
    }),
  ].join("\n");

/** Variables of a project (`env`) and settings of IntraCode (`settings`). */
export async function handleEnvironmentCommands({
  command,
  action,
  explicitId: name,
  flags,
}: CommandCall): Promise<number | null> {
  if (command !== "env" && command !== "settings") return null;
  const show = <T>(data: T, text: (data: T) => string) => {
    console.log(flags.has("json") ? JSON.stringify(data, null, 2) : text(data));
    return 0;
  };
  const actor = { id: actorIdFlag(flags), surface: "cli" };
  if (action !== "list" && !name)
    throw new Error(`${command} ${action} requires a NAME`);

  if (command === "settings") {
    const read = () => request<SettingsView>("GET", "/api/factory/settings");
    const change = async (value: string | null) =>
      show(
        await request<SettingsView>("POST", "/api/factory/settings", {
          name,
          value,
          actor,
        }),
        ({ settings, ...rest }) =>
          formatSettings({
            ...rest,
            settings: settings.filter((setting) => setting.name === name),
          }),
      );
    switch (action) {
      case "list":
        return show(await read(), formatSettings);
      case "set": {
        const value = stringFlag(flags, "value");
        const secret = (await read()).settings.some(
          (setting) => setting.name === name && setting.secret,
        );
        if (secret && value !== undefined)
          throw new Error(
            `${name} é um segredo: envie pela entrada padrão, não por --value`,
          );
        return change(value ?? (await readUnseen(name!)));
      }
      case "clear":
        return change(null);
      default:
        return null;
    }
  }

  const projectId = stringFlag(flags, "project");
  if (!projectId) throw new Error(`env ${action} requires --project`);
  const reason = stringFlag(flags, "reason");
  const read = () =>
    request<VariablesView>(
      "GET",
      `/api/projects/${encodeURIComponent(projectId)}/variables`,
    );
  const operate = async (kind: string, input: Record<string, unknown>) => {
    if (!reason) throw new Error(`env ${action} requires --reason`);
    const result = await request<OperationExecutionView>(
      "POST",
      "/api/operations",
      {
        kind,
        projectId,
        actor,
        ...(flags.has("confirm")
          ? { confirmation: { confirmed: true, by: actor.id } }
          : {}),
        input: { ...input, reason },
      },
    );
    if (flags.has("json")) console.log(JSON.stringify(result, null, 2));
    else printOperationExecution(result);
    return 0;
  };
  switch (action) {
    case "list":
      return show(await read(), formatVariables);
    case "set": {
      const file = stringFlag(flags, "file");
      if (!flags.has("secret")) {
        const value =
          stringFlag(flags, "value") ??
          (file ? readFileSync(file, "utf8").replace(/\r?\n$/, "") : undefined);
        if (value === undefined)
          throw new Error("env set requires --value, --file or --secret");
        return operate("set-variable", { name, value });
      }
      if (flags.has("value"))
        throw new Error("um segredo vem de --file ou da entrada padrão");
      const { key, unavailable } = await request<VaultView>(
        "GET",
        "/api/vault",
      );
      if (!key) throw new Error(unavailable ?? "o cofre não está disponível");
      const binding: SecretBinding = {
        projectId,
        environment: "test",
        name: name!,
        kind: "variable",
        integration: null,
        origins: [WORKTREE_ORIGIN],
      };
      const known = (await read()).variables.some(
        (entry) => entry.name === name && entry.kind === "secret",
      );
      return show(
        await request<SecretView>("POST", "/api/vault/secrets", {
          ...(await sealedRegistration(
            key.publicKey,
            binding,
            await readSecretValue("variable", { file }),
            { expiresAt: null, replace: known },
          )),
          actor,
        }),
        () =>
          `${name} está no cofre. Falta conceder: vault grant ${name} --project ${projectId} --environment test --actions process`,
      );
    }
    case "remove": {
      const found = (await read()).variables.find(
        (entry) => entry.name === name,
      );
      return found?.secretId
        ? operate("retire-secret", { secretId: found.secretId })
        : operate("remove-variable", { name });
    }
    default:
      return null;
  }
}
