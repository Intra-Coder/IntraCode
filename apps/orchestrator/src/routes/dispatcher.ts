import {
  isPlainObject,
  MAX_DISPATCHER_MESSAGE,
  type OperationSurface,
  sanitizeOperationValue,
} from "@software-factory/core";
import {
  askDispatcher,
  commandView,
  decideCommand,
  dispatcherUnavailable,
  settleTurn,
  turnView,
} from "../dispatcher";
import { json } from "../http";
import { executeIntegrationSpecial } from "../integration-execution";
import type { RouteHandler } from "../orchestrator-context";

export const handleDispatcherRoutes: RouteHandler = async (ctx, call) => {
  const { store } = ctx;
  const { request, url, path } = call;

  if (path === "/api/choices" && request.method === "GET") {
    const choices = await store.listChoices({
      projectId: url.searchParams.get("projectId") ?? undefined,
    });
    return json({
      choices: choices.filter(({ state }) => state !== "replaced"),
    });
  }

  if (path === "/api/dispatcher" && request.method === "GET") {
    // An answer that arrived while the Orchestrator was away is read here.
    for (const turn of await store.listDispatcherTurns({ open: true }))
      await settleTurn(ctx, turn);
    const limit = Number(url.searchParams.get("limit") ?? 30);
    // Without a project, it says whether any machine could answer.
    const project = await store.getProject(
      url.searchParams.get("projectId") ?? "",
    );
    const unavailable = await dispatcherUnavailable(ctx, project?.policy);
    const turns = await store.listDispatcherTurns({
      limit: Number.isInteger(limit) ? Math.min(Math.max(limit, 1), 200) : 30,
    });
    return json({
      available: unavailable === null,
      unavailable,
      turns: turns.map(turnView),
    });
  }

  if (request.method !== "POST") return null;
  const commandId = /^\/api\/dispatcher\/commands\/([^/]+)$/.exec(path)?.[1];
  if (path !== "/api/dispatcher/messages" && !commandId) return null;
  const body: unknown = await request.json();
  if (!isPlainObject(body) || !isPlainObject(body.actor))
    return json({ error: "a JSON object with an actor is required" }, 400);
  // The access gate already replaced it with the verified identity.
  const actor = body.actor as { id: string; surface: OperationSurface };

  if (commandId) {
    if (actor.surface === "mcp")
      return json(
        {
          error: "só uma pessoa responde a um comando, pelo painel ou pela CLI",
        },
        403,
      );
    const { decision } = body;
    if (decision !== "authorize" && decision !== "discard")
      return json({ error: "decision must be authorize or discard" }, 400);
    const command = await decideCommand(ctx, {
      id: commandId,
      decision,
      actor,
      executeSpecial: (...args) => executeIntegrationSpecial(ctx, ...args),
    });
    return command
      ? json(commandView(command))
      : json({ error: "este comando não espera mais uma resposta" }, 409);
  }

  const { projectId, message } = body;
  if (
    typeof message !== "string" ||
    !message.trim() ||
    message.length > MAX_DISPATCHER_MESSAGE
  )
    return json(
      { error: `escreva uma mensagem de até ${MAX_DISPATCHER_MESSAGE} letras` },
      400,
    );
  const project =
    typeof projectId === "string" && (await store.getProject(projectId));
  if (!project) return json({ error: "project not found" }, 404);
  const unavailable = await dispatcherUnavailable(ctx, project.policy);
  if (unavailable) return json({ error: unavailable }, 503);
  const turn = await askDispatcher(ctx, {
    projectId: project.id,
    message: sanitizeOperationValue(
      message.trim(),
      ctx.evaluationKnownSecrets,
    ) as string,
    actor,
  });
  return json(turnView(turn), 201);
};
