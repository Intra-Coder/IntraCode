import type { Integration } from "./catalog";

interface Address {
  Name?: string;
  Address?: string;
}
interface Message {
  ID?: string;
  From?: Address | null;
  To?: Address[] | null;
  Subject?: string;
  Created?: string;
  Date?: string;
  Snippet?: string;
  Text?: string;
  HTML?: string;
}

const address = (entry?: Address | null) => entry?.Address ?? null;
const summary = (message: Message) => ({
  id: message.ID,
  from: address(message.From),
  to: (message.To ?? []).map(address),
  subject: message.Subject,
  date: message.Created ?? message.Date,
});
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** https://github.com/axllent/mailpit, API v1. */
export const mailpit: Integration = {
  id: "mailpit",
  name: "Mailpit",
  purpose:
    "Caixa de e-mail de teste: recebe tudo o que a aplicação envia e não entrega a ninguém.",
  secret: { kind: "credential", auth: "basic" },
  actions: {
    search: {
      label: "Procurar mensagens",
      effect: "read",
      parameters: {
        query: {
          description:
            'Busca do Mailpit, como to:ana@example.test ou subject:"Confirme".',
          required: true,
          pattern: /^[^\r\n]{1,200}$/,
          example: "to:ana@example.test",
        },
      },
      request: ({ query }) => ({
        method: "GET",
        path: `/api/v1/search?${new URLSearchParams({ query: query!, limit: "20" })}`,
      }),
      result: (body) =>
        ((body as { messages?: Message[] }).messages ?? []).map((message) => ({
          ...summary(message),
          snippet: message.Snippet,
        })),
    },
    read: {
      label: "Ler uma mensagem",
      effect: "read",
      parameters: {
        id: {
          description: "Id devolvido pela busca, ou latest.",
          required: true,
          pattern: ID,
          example: "latest",
        },
      },
      request: ({ id }) => ({ method: "GET", path: `/api/v1/message/${id}` }),
      result: (body) => {
        const message = body as Message;
        return {
          ...summary(message),
          text: message.Text,
          links: [
            ...new Set(
              [...(message.HTML ?? "").matchAll(/href="(https?:[^"]+)"/g)].map(
                ([, link]) => link!.replaceAll("&amp;", "&"),
              ),
            ),
          ],
        };
      },
    },
    delete: {
      label: "Apagar uma mensagem",
      effect: "destructive",
      parameters: {
        id: {
          description: "Id devolvido pela busca.",
          required: true,
          pattern: ID,
          example: "latest",
        },
      },
      // Without ids Mailpit deletes everything.
      request: ({ id }) => ({
        method: "DELETE",
        path: "/api/v1/messages",
        body: { IDs: [id] },
      }),
    },
  },
};
