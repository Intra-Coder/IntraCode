import { isPlainObject } from "@software-factory/core";
import { StoreError } from "@software-factory/store";
import { resolveAccessPolicy } from "../access";
import { openFactorySettings } from "../factory-settings";
import { json } from "../http";
import type { RouteHandler } from "../orchestrator-context";
import { describeVariables } from "../project-variables";

/** Variables of a project and settings of IntraCode itself. */
export const handleEnvironmentRoutes: RouteHandler = async (ctx, call) => {
  const { store, env } = ctx;
  const { request, path } = call;
  const variables = /^\/api\/projects\/([^/]+)\/variables$/.exec(path);
  if (variables && request.method === "GET") {
    const project = await store.getProject(decodeURIComponent(variables[1]!));
    return project
      ? json(await describeVariables(store, project))
      : json({ error: "project not found" }, 404);
  }

  if (path !== "/api/factory/settings") return null;
  const settings =
    ctx.options.factorySettings ?? openFactorySettings(env, null);
  const authenticated = resolveAccessPolicy(env).required;
  if (request.method === "POST") {
    const body: unknown = await request.json();
    if (
      !isPlainObject(body) ||
      !isPlainObject(body.actor) ||
      (body.value !== null && typeof body.value !== "string")
    )
      return json({ error: "name, value (texto ou null) e actor" }, 400);
    try {
      await settings.change(store, {
        name: body.name,
        value: body.value,
        // The access gate already replaced it with the verified identity.
        actor: body.actor as { id: string; surface: string },
        authenticated,
      });
    } catch (error) {
      if (error instanceof StoreError)
        return json({ error: error.message }, 409);
      throw error;
    }
  } else if (request.method !== "GET") return null;
  const answer = json(await settings.describe(store, authenticated));
  answer.headers.set("cache-control", "no-store");
  return answer;
};
