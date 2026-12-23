import type { Integration } from "./catalog";
import { list, pick } from "./pick";

const session = {
  description: "Id devolvido ao criar o endereço.",
  required: true,
  pattern: /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,
  example: "9b6bbab9-c197-4dd3-bc3f-3cb6253820c7",
};
/** They authenticate the application that sends, not the message. */
const HIDDEN_HEADERS = ["authorization", "cookie", "proxy-authorization"];

interface Captured {
  headers?: { name: string; value: string }[];
  request_payload_base64?: string;
  captured_at_unix_milli?: number;
}

/** https://github.com/tarampampam/webhook-tester, API v2. */
export const webhookTester: Integration = {
  id: "webhook-tester",
  name: "Webhook Tester",
  purpose:
    "Receptor de webhooks de teste: cria um endereço e guarda o que a aplicação enviar a ele.",
  secret: { kind: "credential", auth: "basic" },
  actions: {
    create: {
      label: "Criar um endereço que recebe webhooks",
      effect: "write",
      parameters: {
        status: {
          description:
            "Código HTTP que o endereço responde, para simular falha. Sem ele, 200.",
          pattern: /^[2-5]\d\d$/,
          example: "503",
        },
      },
      request: ({ status }) => ({
        method: "POST",
        path: "/api/session",
        body: {
          status_code: Number(status ?? 200),
          headers: [],
          delay: 0,
          response_body_base64: "",
        },
      }),
      result: (body, origin) => {
        const { uuid } = body as { uuid?: string };
        return { session: uuid, url: `${origin}/${uuid}` };
      },
    },
    requests: {
      label: "Ler o que chegou ao endereço",
      effect: "read",
      parameters: { session },
      request: ({ session: id }) => ({
        method: "GET",
        path: `/api/session/${id}/requests`,
      }),
      result: (body) =>
        list(body).map((entry) => {
          const captured = entry as Captured;
          return {
            ...pick(entry, "method", "url"),
            at: new Date(captured.captured_at_unix_milli ?? 0).toISOString(),
            headers: (captured.headers ?? []).filter(
              ({ name }) => !HIDDEN_HEADERS.includes(name.toLowerCase()),
            ),
            body: Buffer.from(
              captured.request_payload_base64 ?? "",
              "base64",
            ).toString("utf8"),
          };
        }),
    },
    delete: {
      label: "Apagar o endereço e o que ele recebeu",
      effect: "destructive",
      parameters: { session },
      request: ({ session: id }) => ({
        method: "DELETE",
        path: `/api/session/${id}`,
      }),
    },
  },
};
