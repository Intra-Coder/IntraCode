import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";

const API = "https://developers.hostinger.com";

/**
 * https://developers.hostinger.com, only what reads. Its token has every
 * permission of the owner, and some reads answer with secrets (transfer codes,
 * database links): those are left out on purpose.
 */
export const hostinger: Integration = {
  id: "hostinger",
  name: "Hostinger",
  purpose:
    "Hospedagem: confere domínios, DNS, sites, servidores e vencimentos.",
  secret: { kind: "api-key", auth: "bearer" },
  origins: { test: API, staging: API, production: API },
  actions: {
    domains: {
      label: "Listar domínios e vencimentos",
      effect: "read",
      parameters: {},
      request: () => ({ method: "GET", path: "/api/domains/v1/portfolio" }),
      result: (body) =>
        list(body).map((entry) =>
          pick(entry, "domain", "type", "status", "expires_at"),
        ),
    },
    dns_list: {
      label: "Listar registros DNS de um domínio",
      effect: "read",
      parameters: {
        domain: {
          description: "Domínio, como example.com.",
          required: true,
          pattern: /^[a-z0-9-]+(\.[a-z0-9-]+)+$/,
          example: "example.com",
        },
      },
      request: ({ domain }) => ({
        method: "GET",
        path: `/api/dns/v1/zones/${domain}`,
      }),
      result: (body) =>
        list(body).map((entry) => ({
          ...pick(entry, "name", "type", "ttl"),
          records: list(entry, "records").map((record) =>
            pick(record, "content", "is_disabled"),
          ),
        })),
    },
    websites: {
      label: "Listar sites",
      effect: "read",
      parameters: {
        domain: {
          description: "Só os que têm este texto no domínio.",
          pattern: /^[a-z0-9.-]{1,100}$/,
          example: "example.com",
        },
      },
      request: ({ domain }) => ({
        method: "GET",
        path: `/api/hosting/v1/websites?${query({ domain, per_page: "50" })}`,
      }),
      result: (body) =>
        list(body, "data").map((entry) =>
          pick(entry, "domain", "is_enabled", "website_type", "created_at"),
        ),
    },
    servers: {
      label: "Listar servidores virtuais",
      effect: "read",
      parameters: {},
      request: () => ({ method: "GET", path: "/api/vps/v1/virtual-machines" }),
      result: (body) =>
        list(body).map((entry) =>
          pick(
            entry,
            ...["id", "hostname", "state", "plan", "cpus", "memory", "disk"],
          ),
        ),
    },
    subscriptions: {
      label: "Listar assinaturas e o que vence",
      effect: "read",
      parameters: {},
      request: () => ({
        method: "GET",
        path: "/api/billing/v1/subscriptions",
      }),
      result: (body) =>
        list(body).map((entry) =>
          pick(
            entry,
            ...["name", "status", "is_auto_renewed", "expires_at"],
            ...["next_billing_at", "renewal_price", "currency_code"],
          ),
        ),
    },
  },
};
