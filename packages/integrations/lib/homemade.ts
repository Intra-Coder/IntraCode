import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";
import { COMMAND, COMMAND_TIMEOUT_MS, minutes } from "./sandbox";

const API = "https://api.homemade.dev";
/** Every machine that a Run creates carries it, and only those are listed. */
const TAG = "software-factory";
const sandbox = {
  description: "Id devolvido ao criar a máquina ou ao listar.",
  required: true,
  pattern: /^[A-Za-z0-9_-]{1,64}$/,
  example: "sbx_example1",
};
const describe = (entry: unknown) =>
  pick(entry, "id", "state", "size", "expiresAt");

/**
 * https://docs.homemade.dev/sandboxes. The key acts as the person in every
 * team of theirs, so the catalog reaches sandboxes only and never a project.
 */
export const homemade: Integration = {
  id: "homemade",
  name: "homemade.dev",
  purpose:
    "Máquinas virtuais descartáveis fora desta rede, para rodar algo em um Linux limpo.",
  secret: { kind: "api-key", auth: "bearer" },
  origins: { test: API },
  actions: {
    list: {
      label: "Listar as máquinas que a IntraCode criou",
      effect: "read",
      parameters: {},
      request: () => ({
        method: "GET",
        path: `/api/sandboxes?${query({ tags: TAG, order: "desc", limit: "50" })}`,
      }),
      result: (body) => list(body, "sandboxes").map(describe),
    },
    create: {
      label: "Criar uma máquina que se apaga sozinha",
      effect: "write",
      costs: true,
      // Its ports get an address on the internet.
      exposes: true,
      parameters: {
        minutes,
        size: {
          description: "Tamanho. Sem ele, tiny. Os maiores custam mais.",
          pattern: /^(nano|tiny|small|medium|large)$/,
          example: "tiny",
        },
      },
      request: ({ minutes: ttl, size }) => ({
        method: "POST",
        path: "/api/sandboxes",
        body: {
          ttlMinutes: Number(ttl ?? 30),
          onTimeout: "delete",
          size: size ?? "tiny",
          tags: { [TAG]: "run" },
        },
      }),
      result: (body) =>
        describe((body as { sandbox?: unknown } | null)?.sandbox),
    },
    exec: {
      label: "Executar um comando na máquina",
      effect: "write",
      timeoutMs: COMMAND_TIMEOUT_MS + 5_000,
      parameters: { sandbox, command: COMMAND },
      request: ({ sandbox: id, command }) => ({
        method: "POST",
        path: `/api/sandboxes/${id}/exec`,
        body: { command, timeoutMs: COMMAND_TIMEOUT_MS },
      }),
      result: (body) =>
        pick(body, "exitCode", "stdout", "stderr", "timedOut", "durationMs"),
    },
    delete: {
      label: "Apagar a máquina e tudo o que há nela",
      effect: "destructive",
      parameters: { sandbox },
      request: ({ sandbox: id }) => ({
        method: "DELETE",
        path: `/api/sandboxes/${id}`,
      }),
      result: (body) => pick(body, "id", "state"),
    },
  },
};
