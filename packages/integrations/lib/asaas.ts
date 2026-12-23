import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";

const id = {
  description: "Id da cobrança, como pay_080225913252.",
  required: true,
  pattern: /^pay_[a-z0-9]{6,40}$/,
  example: "pay_080225913252",
};
const payment = (body: unknown) =>
  pick(
    body,
    ...["id", "status", "billingType", "value", "netValue", "dueDate"],
    ...["paymentDate", "externalReference", "description", "deleted"],
  );
const SANDBOX = "https://api-sandbox.asaas.com";

/** https://docs.asaas.com, API v3. */
export const asaas: Integration = {
  id: "asaas",
  name: "Asaas",
  purpose:
    "Cobranças: confere o que a aplicação criou e, no sandbox, simula o pagamento.",
  secret: {
    kind: "api-key",
    auth: { header: "access_token" },
    testValue: /^\$aact_hmlg_/,
  },
  origins: {
    test: SANDBOX,
    staging: SANDBOX,
    production: "https://api.asaas.com",
  },
  actions: {
    payments: {
      label: "Listar cobranças",
      effect: "read",
      parameters: {
        reference: {
          description: "Identificador que a aplicação deu (externalReference).",
          pattern: /^[^\r\n]{1,100}$/,
          example: "pedido-41",
        },
        status: {
          description: "Situação, como PENDING, CONFIRMED ou RECEIVED.",
          pattern: /^[A-Z_]{4,40}$/,
          example: "PENDING",
        },
      },
      request: ({ reference, status }) => ({
        method: "GET",
        path: `/v3/payments?${query({ externalReference: reference, status, limit: "20" })}`,
      }),
      result: (body) => list(body, "data").map(payment),
    },
    payment: {
      label: "Ler uma cobrança",
      effect: "read",
      parameters: { id },
      request: ({ id: charge }) => ({
        method: "GET",
        path: `/v3/payments/${charge}`,
      }),
      result: payment,
    },
    confirm: {
      label: "Simular o pagamento de uma cobrança",
      effect: "write",
      parameters: { id },
      // This path only exists in the sandbox.
      request: ({ id: charge }) => ({
        method: "POST",
        path: `/v3/sandbox/payment/${charge}/confirm`,
        body: {},
      }),
      result: payment,
    },
  },
};
