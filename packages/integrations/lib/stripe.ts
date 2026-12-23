import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";

const API = "https://api.stripe.com";
const payment = (body: unknown) => ({
  ...pick(
    body,
    ...["id", "status", "amount", "amount_received", "currency"],
    ...["created", "description", "livemode", "metadata"],
  ),
  // A whole intent also has `client_secret`, which pays or cancels it.
  error: pick(
    (body as { last_payment_error?: unknown }).last_payment_error,
    ...["code", "decline_code", "message"],
  ),
});

/** https://docs.stripe.com/api, only what reads. */
export const stripe: Integration = {
  id: "stripe",
  name: "Stripe",
  purpose:
    "Pagamentos: confere o que a aplicação cobrou e quais eventos o Stripe emitiu.",
  secret: { kind: "api-key", auth: "bearer", testValue: /^(sk|rk)_test_/ },
  origins: { test: API, staging: API, production: API },
  actions: {
    payments: {
      label: "Listar pagamentos recentes",
      effect: "read",
      parameters: {
        customer: {
          description: "Só os deste cliente, como cus_NffrFeUfNV2Hib.",
          pattern: /^cus_[A-Za-z0-9]{6,60}$/,
          example: "cus_NffrFeUfNV2Hib",
        },
      },
      request: ({ customer }) => ({
        method: "GET",
        path: `/v1/payment_intents?${query({ customer, limit: "20" })}`,
      }),
      result: (body) => list(body, "data").map(payment),
    },
    payment: {
      label: "Ler um pagamento",
      effect: "read",
      parameters: {
        id: {
          description: "Id do pagamento, como pi_3MtwBwLkdIwHu7ix28a3tqPa.",
          required: true,
          pattern: /^pi_[A-Za-z0-9]{6,60}$/,
          example: "pi_3MtwBwLkdIwHu7ix28a3tqPa",
        },
      },
      request: ({ id }) => ({
        method: "GET",
        path: `/v1/payment_intents/${id}`,
      }),
      result: payment,
    },
    checkout: {
      label: "Ler uma sessão de checkout",
      effect: "read",
      parameters: {
        id: {
          description:
            "Id da sessão, como cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpV.",
          required: true,
          pattern: /^cs_(test|live)_[A-Za-z0-9]{6,100}$/,
          example: "cs_test_a11YYufWQzNY63zpQ6QSNRQhkUpV",
        },
      },
      request: ({ id }) => ({
        method: "GET",
        path: `/v1/checkout/sessions/${id}`,
      }),
      result: (body) =>
        pick(
          body,
          ...["id", "status", "payment_status", "mode", "amount_total"],
          ...["currency", "client_reference_id", "livemode", "metadata"],
        ),
    },
    events: {
      label: "Listar eventos emitidos",
      effect: "read",
      parameters: {
        type: {
          description: "Tipo do evento, como payment_intent.succeeded.",
          pattern: /^[a-z0-9_.]{3,80}$/,
          example: "payment_intent.succeeded",
        },
      },
      request: ({ type }) => ({
        method: "GET",
        path: `/v1/events?${query({ type, limit: "20" })}`,
      }),
      result: (body) =>
        list(body, "data").map((event) => ({
          ...pick(
            event,
            "id",
            "type",
            "created",
            "livemode",
            "pending_webhooks",
          ),
          object: pick(
            (event as { data?: { object?: unknown } }).data?.object,
            ...["id", "object", "status"],
          ),
        })),
    },
  },
};
