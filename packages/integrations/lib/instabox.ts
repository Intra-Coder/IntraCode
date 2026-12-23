import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";
import { COMMAND, COMMAND_TIMEOUT_MS, minutes } from "./sandbox";

const API = "https://api.instabox.sh";
/** Every machine that a Run creates carries it, and only those are listed. */
const LABEL = { "software-factory": "run" };
const machine = {
  description: "Id devolvido ao criar a máquina ou ao listar.",
  required: true,
  pattern: /^m_[a-z2-7]{26}$/,
  example: `m_${"a2".repeat(13)}`,
};
/** The service asks for a new one in every change. */
const once = () => ({ "idempotency-key": crypto.randomUUID() });
/** The answer to a change, which goes on after it. */
const operation = (body: unknown) =>
  pick(body, "machineId", "type", "state", "phase");

/** https://instabox.sh/docs/api. A key has scopes and reaches one workspace. */
export const instabox: Integration = {
  id: "instabox",
  name: "instabox",
  purpose:
    "Máquinas virtuais descartáveis fora desta rede, com navegador ou com Android.",
  secret: { kind: "api-key", auth: "bearer" },
  origins: { test: API },
  actions: {
    list: {
      label: "Listar as máquinas que a IntraCode criou",
      effect: "read",
      parameters: {},
      request: () => ({
        method: "GET",
        path: `/v1/machines?${query({ metadata: Object.entries(LABEL)[0]!.join(":"), limit: "50" })}`,
      }),
      result: (body) =>
        list(body, "machines").map((entry) =>
          pick(entry, "id", "name", "state", "deleteAt"),
        ),
    },
    create: {
      label: "Criar uma máquina que se apaga sozinha",
      effect: "write",
      costs: true,
      parameters: {
        minutes,
        template: {
          description:
            "agent-browser (Linux com navegador) ou android (Android com adb). Sem ele, agent-browser.",
          pattern: /^(agent-browser|android)$/,
          example: "android",
        },
      },
      request: ({ minutes: life, template }) => ({
        method: "POST",
        path: "/v1/machines",
        headers: once(),
        body: {
          templateId: template ?? "agent-browser",
          deleteAfterSeconds: Number(life ?? 30) * 60,
          metadata: LABEL,
          // Nothing that the workspace keeps goes into the machine.
          vault: false,
          secrets: [],
        },
      }),
      result: operation,
    },
    exec: {
      label: "Executar um comando na máquina",
      effect: "write",
      timeoutMs: COMMAND_TIMEOUT_MS + 5_000,
      parameters: { machine, command: COMMAND },
      request: ({ machine: id, command }) => ({
        method: "POST",
        path: `/v1/machines/${id}/exec`,
        body: { cmd: command, timeoutSeconds: COMMAND_TIMEOUT_MS / 1_000 },
      }),
      result: (body) =>
        pick(body, "exitCode", "stdout", "stderr", "timedOut", "truncated"),
    },
    delete: {
      label: "Apagar a máquina e tudo o que há nela",
      effect: "destructive",
      parameters: { machine },
      request: ({ machine: id }) => ({
        method: "DELETE",
        path: `/v1/machines/${id}`,
        headers: { ...once(), "x-confirm-delete": id! },
      }),
      result: operation,
    },
  },
};
