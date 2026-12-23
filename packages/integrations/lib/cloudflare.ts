import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";

const hexadecimal = (description: string) => ({
  description,
  required: true,
  pattern: /^[a-f0-9]{32}$/,
  example: "023e105f4ecef8ad9ca31a8372d0c353",
});
const zone = hexadecimal("Id da zona, devolvido por zones.");
const account = hexadecimal("Id da conta, devolvido por zones.");
const project = {
  description: "Nome do projeto no Pages.",
  required: true,
  pattern: /^[a-z0-9][a-z0-9-]{0,57}$/,
  example: "loja",
};
const host = {
  description: "Nome completo, como previa.example.com.",
  pattern: /^[A-Za-z0-9_*-]+(\.[A-Za-z0-9_-]+)+$/,
  example: "previa.example.com",
};
const type = {
  description: "Tipo do registro: A, AAAA, CNAME ou TXT.",
  pattern: /^(A|AAAA|CNAME|TXT)$/,
  example: "CNAME",
};
const PREFIX = "/client/v4";
const API = "https://api.cloudflare.com";
const record = (body: unknown) =>
  pick(body, "id", "type", "name", "content", "proxied", "ttl");

/** https://developers.cloudflare.com/api, API v4. */
export const cloudflare: Integration = {
  id: "cloudflare",
  name: "Cloudflare",
  purpose:
    "DNS e deploys do Pages: confere o que está no ar e por que um deploy falhou.",
  secret: { kind: "api-key", auth: "bearer" },
  origins: { test: API, staging: API, production: API },
  actions: {
    zones: {
      label: "Listar zonas",
      effect: "read",
      parameters: {},
      request: () => ({ method: "GET", path: `${PREFIX}/zones?per_page=50` }),
      result: (body) =>
        list(body, "result").map((entry) => ({
          ...pick(entry, "id", "name", "status", "paused"),
          account: pick((entry as { account?: unknown }).account, "id", "name"),
        })),
    },
    dns_list: {
      label: "Listar registros DNS",
      effect: "read",
      parameters: { zone, name: host, type },
      request: ({ zone: id, name, type: kind }) => ({
        method: "GET",
        path: `${PREFIX}/zones/${id}/dns_records?${query({ "name.exact": name, type: kind, per_page: "100" })}`,
      }),
      result: (body) => list(body, "result").map(record),
    },
    dns_create: {
      label: "Criar um registro DNS",
      effect: "write",
      exposes: true,
      parameters: {
        zone,
        name: { ...host, required: true },
        type: { ...type, required: true },
        content: {
          description: "Para onde aponta, ou o texto de um TXT.",
          required: true,
          pattern: /^[^\r\n]{1,255}$/,
          example: "loja.pages.dev",
        },
      },
      request: ({ zone: id, name, type: kind, content }) => ({
        method: "POST",
        path: `${PREFIX}/zones/${id}/dns_records`,
        // One second means automatic.
        body: { name, type: kind, content, ttl: 1, proxied: kind !== "TXT" },
      }),
      result: (body) => record((body as { result?: unknown }).result),
    },
    dns_delete: {
      label: "Apagar um registro DNS",
      effect: "destructive",
      exposes: true,
      parameters: {
        zone,
        record: hexadecimal("Id do registro, devolvido por dns_list."),
      },
      request: ({ zone: id, record: entry }) => ({
        method: "DELETE",
        path: `${PREFIX}/zones/${id}/dns_records/${entry}`,
      }),
      result: (body) => pick((body as { result?: unknown }).result, "id"),
    },
    deployments: {
      label: "Listar deploys de um projeto do Pages",
      effect: "read",
      parameters: { account, project },
      request: ({ account: owner, project: name }) => ({
        method: "GET",
        path: `${PREFIX}/accounts/${owner}/pages/projects/${name}/deployments?per_page=10`,
      }),
      // A whole deployment also has the environment variables of the project.
      result: (body) =>
        list(body, "result").map((entry) => ({
          ...pick(entry, "id", "environment", "url", "created_on"),
          stage: pick(
            (entry as { latest_stage?: unknown }).latest_stage,
            ...["name", "status", "ended_on"],
          ),
        })),
    },
    deployment_log: {
      label: "Ler o registro de um deploy",
      effect: "read",
      parameters: {
        account,
        project,
        deployment: {
          description: "Id devolvido por deployments.",
          required: true,
          pattern: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
          example: "f64788e9-fccd-4d4a-a28a-cb84f88f6421",
        },
      },
      request: ({ account: owner, project: name, deployment }) => ({
        method: "GET",
        path: `${PREFIX}/accounts/${owner}/pages/projects/${name}/deployments/${deployment}/history/logs`,
      }),
      // The end is where a failure is.
      result: (body) =>
        list((body as { result?: unknown }).result ?? null, "data")
          .slice(-100)
          .map((entry) => (entry as { line?: string }).line),
    },
  },
};
