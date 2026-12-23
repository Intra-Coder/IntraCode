import {
  isPlainObject,
  parseBrowsePolicy,
  SECRET_REFUSALS,
  type SecretRefusal,
} from "@software-factory/core";
import {
  BROWSER_ACTION,
  findAction,
  needsNamedRun,
  PROCESS_ACTION,
} from "@software-factory/integrations";
import {
  type SecretUseDecision,
  StoreError,
  type VaultSecret,
} from "@software-factory/store";
import { SECRET_KINDS } from "@software-factory/vault/seal";
import { json } from "../http";
import { fencingErrorResponse } from "../run-authority";
import type {
  OrchestratorContext,
  RouteCall,
  RouteHandler,
} from "../orchestrator-context";
import {
  bindingOf,
  describeIntegrations,
  describeSecret,
  parseRegistration,
  type VaultBroker,
  vaultBroker,
  VaultRefusal,
} from "../vault";

const RUN_ROUTE =
  /^\/api\/runs\/([^/]+)\/(integrations|integration-calls|secret-releases)$/;

const isTextRecord = (value: unknown): value is Record<string, string> =>
  isPlainObject(value) &&
  Object.values(value).every((entry) => typeof entry === "string");

/** A browser that serves the worktree gives what it types to that code. */
const runsProjectCode = (policy: Record<string, unknown>) => {
  const parsed = parseBrowsePolicy(policy);
  return !parsed.ok || Boolean(parsed.browse?.serve);
};

/** Keeps the answers of the vault out of every cache. */
const answer = (data: unknown, status = 200) => {
  const response = json(data, status);
  response.headers.set("cache-control", "no-store");
  return response;
};

/** What the grants let a Run do: tools, test accounts and variables. */
async function grantedUses(
  ctx: OrchestratorContext,
  runId: string,
  policy: Record<string, unknown>,
) {
  const granted = await ctx.store.listGrantedSecrets({
    runId,
    now: ctx.currentDate(),
  });
  const tools = new Map<string, { environments: string[] }>();
  const secrets: VaultSecret[] = [];
  const processSecrets: VaultSecret[] = [];
  for (const { secret, actions } of granted)
    for (const name of actions) {
      if (name === BROWSER_ACTION) {
        if (secret.environment === "test" || !runsProjectCode(policy))
          secrets.push(secret);
      } else if (name === PROCESS_ACTION) processSecrets.push(secret);
      else {
        const tool = tools.get(name) ?? { environments: [] };
        tool.environments.push(secret.environment);
        tools.set(name, tool);
      }
    }
  return {
    tools: [...tools].flatMap(([name, { environments }]) => {
      const found = findAction(name);
      if (!found) return [];
      const { integration, action } = found;
      const parameters = Object.entries(action.parameters);
      return {
        name: name.replace(".", "_"),
        action: name,
        description: `${integration.name}: ${action.label.toLowerCase()}. ${integration.purpose}`,
        inputSchema: {
          type: "object",
          properties: {
            environment: { type: "string", enum: environments },
            ...Object.fromEntries(
              parameters.map(([key, { description, example }]) => [
                key,
                { type: "string", description, examples: [example] },
              ]),
            ),
          },
          required: [
            "environment",
            ...parameters
              .filter(([, { required }]) => required)
              .map(([key]) => key),
          ],
        },
      };
    }),
    secrets: secrets.map((secret) => ({
      ...bindingOf(secret),
      ...(secret.note ? { note: secret.note } : {}),
    })),
    processSecrets: processSecrets.map(bindingOf),
  };
}

/** Decides, records, opens and records again. */
async function useSecret<T>(
  ctx: OrchestratorContext,
  runId: string,
  request: Parameters<typeof ctx.store.authorizeSecretUse>[0],
  open: (
    decision: Extract<SecretUseDecision, { ok: true }>,
  ) => Promise<{ result: T; failed?: string }>,
): Promise<Response> {
  const { store } = ctx;
  const record = (outcome: string, detail: string | null) =>
    store.addEvent(runId, "secret.use", {
      action: request.action,
      environment: request.environment,
      outcome,
      ...(detail ? { detail } : {}),
    });
  const decision = await store.authorizeSecretUse(request);
  if (!decision || !decision.ok) {
    const reason: SecretRefusal = decision?.reason ?? "not-granted";
    await record("refused", reason);
    return answer({ error: SECRET_REFUSALS[reason], reason }, 403);
  }
  const { useId } = decision;
  try {
    const { result, failed } = await open(decision);
    const outcome = failed ? "failed" : "done";
    await store.finishSecretUse({ useId, outcome, detail: failed ?? null });
    await record(outcome, failed ?? null);
    return answer(result);
  } catch (error) {
    const reason =
      error instanceof VaultRefusal ? error.message : "o cofre falhou";
    await store.finishSecretUse({ useId, outcome: "failed", detail: reason });
    await record("failed", reason);
    return answer({ error: reason }, 502);
  }
}

async function handleRun(
  ctx: OrchestratorContext,
  { request, url }: RouteCall,
  [, runId, route]: RegExpMatchArray,
  broker: VaultBroker | null,
): Promise<Response> {
  const { store } = ctx;
  if (route === "integrations") {
    const run = await store.getRun(runId!);
    if (!run || run.assignedRunner !== url.searchParams.get("runnerId"))
      return answer({ error: "inactive assignment" }, 409);
    const project = await store.getProject(run.projectId);
    const variables = await store.listProjectVariables(run.projectId);
    return answer({
      ...(broker && project
        ? await grantedUses(ctx, run.id, project.policy)
        : { tools: [], secrets: [], processSecrets: [] }),
      // Readable ones need neither a grant nor the vault.
      variables: Object.fromEntries(
        variables.map(({ name, value }) => [name, value]),
      ),
    });
  }
  const body: unknown = await request.json();
  if (
    !isPlainObject(body) ||
    typeof body.runnerId !== "string" ||
    typeof body.environment !== "string"
  )
    return answer({ error: "runnerId and environment are required" }, 400);
  const fence = await store.verifyFencingToken(runId!, body.fencingToken, {
    operation: "secret-use",
    runnerId: body.runnerId,
  });
  if (!fence.ok) return fencingErrorResponse(fence);
  if (!broker) return answer({ error: "o cofre não está configurado" }, 503);
  const use = {
    runId: runId!,
    runnerId: body.runnerId,
    environment: body.environment,
    now: ctx.currentDate(),
  };

  if (route === "integration-calls") {
    const { args } = body;
    const action = String(body.action ?? "");
    const found = findAction(action);
    if (!found || !isTextRecord(args))
      return answer({ error: "ação ou parâmetros inválidos" }, 400);
    return useSecret(
      ctx,
      runId!,
      {
        ...use,
        integration: found.integration.id,
        name: null,
        action,
        effect: found.action.effect,
        namedRun: needsNamedRun(found.action, body.environment),
      },
      async ({ secret, sealed }) => {
        const result = await broker.call({ secret, sealed, action, args });
        return {
          result,
          ...(result.ok
            ? {}
            : { failed: `o serviço respondeu ${result.status}` }),
        };
      },
    );
  }

  const { name, origin, recipient, action = BROWSER_ACTION } = body;
  if (
    (action !== BROWSER_ACTION && action !== PROCESS_ACTION) ||
    typeof name !== "string" ||
    typeof origin !== "string" ||
    typeof recipient !== "string"
  )
    return answer({ error: "name, origin and recipient are required" }, 400);
  const project = await store.getProject(fence.run.projectId);
  return useSecret(
    ctx,
    runId!,
    {
      ...use,
      integration: null,
      name,
      action,
      effect: "write",
      prohibited:
        action === BROWSER_ACTION &&
        body.environment !== "test" && runsProjectCode(project?.policy ?? {})
          ? "browser-runs-project-code"
          : null,
    },
    async ({ secret, sealed }) => ({
      result: await broker.release({ secret, sealed, origin, recipient }),
    }),
  );
}

export const handleVaultRoutes: RouteHandler = async (ctx, call) => {
  const { store, env } = ctx;
  const { request, url, path } = call;
  const runMatch = path.match(RUN_ROUTE);
  if (!runMatch && !path.startsWith("/api/vault")) return null;
  const vault = vaultBroker(env);
  if (runMatch) {
    if ((request.method === "GET") !== (runMatch[2] === "integrations"))
      return null;
    return handleRun(ctx, call, runMatch, vault.ok ? vault.broker : null);
  }

  const projectId = url.searchParams.get("projectId");
  if (path === "/api/vault/uses" && request.method === "GET")
    return answer(
      await store.listVaultUses({
        projectId,
        runId: url.searchParams.get("runId"),
      }),
    );
  if (path === "/api/vault" && request.method === "GET") {
    const key = vault.ok
      ? await vault.broker.key().catch((error: Error) => error.message)
      : vault.reason;
    const secrets = await store.listVaultSecrets({ projectId });
    return answer({
      // A text says why nothing can be sealed or used now.
      ...(typeof key === "string"
        ? { key: null, unavailable: key }
        : { key, unavailable: null }),
      kinds: SECRET_KINDS,
      integrations: describeIntegrations(),
      secrets: secrets.map((secret) =>
        describeSecret(secret, ctx.currentDate()),
      ),
    });
  }

  if (request.method !== "POST") return null;
  if (!vault.ok) return answer({ error: vault.reason }, 503);
  const { broker } = vault;
  const body: unknown = await request.json();
  if (!isPlainObject(body) || !isPlainObject(body.actor))
    return answer({ error: "a JSON object is required" }, 400);
  // The access gate already replaced it with the verified identity.
  const { id, surface } = body.actor as { id: string; surface: string };
  if (surface === "mcp")
    return answer(
      { error: "segredos são cadastrados pelo painel ou pela CLI" },
      403,
    );

  try {
    if (path === "/api/vault/secrets") {
      const parsed = parseRegistration(body);
      if (!parsed.ok) return answer({ error: parsed.error }, 400);
      const { binding, expiresAt, note, replace } = parsed;
      if (!(await store.getProject(binding.projectId)))
        return answer({ error: "project not found" }, 404);
      if (
        binding.kind === "variable" &&
        (await store.listProjectVariables(binding.projectId)).some(
          ({ name }) => name === binding.name,
        )
      )
        return answer(
          { error: `${binding.name} já existe como variável legível; remova-a antes` },
          409,
        );
      const secret = await store.saveVaultSecret({
        ...binding,
        origins: [...binding.origins],
        expiresAt,
        note,
        replace,
        actor: id,
        // A value that does not open is noticed now, not in a Run.
        sealed: await broker.reseal({ binding, sealed: parsed.sealed }),
      });
      return answer(describeSecret(secret, ctx.currentDate()), 201);
    }
    if (path === "/api/vault/rekey") {
      const { keyId } = await broker.key();
      let resealed = 0;
      for (const { secret, sealed } of await store.listVaultValuesToReseal(
        keyId,
      ))
        if (
          await store.resealVaultSecret({
            id: secret.id,
            version: secret.version,
            actor: id,
            sealed: await broker.reseal({
              binding: bindingOf(secret),
              sealed,
            }),
          })
        )
          resealed += 1;
      return answer({ keyId, resealed });
    }
  } catch (error) {
    if (error instanceof VaultRefusal)
      return answer({ error: error.message }, 422);
    if (error instanceof StoreError)
      return answer({ error: error.message }, 409);
    throw error;
  }
  return null;
};
