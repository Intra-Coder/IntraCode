import type { Integration } from "./catalog";
import { list, pick, query } from "./pick";

const organization = {
  description: "Nome curto da organização no Sentry.",
  required: true,
  pattern: /^[a-z0-9][a-z0-9_-]{0,60}$/,
  example: "loja-ficticia",
};
interface Exception {
  stacktrace?: { frames?: unknown[] } | null;
}
const MAXIMUM_FRAMES = 15;

/** https://docs.sentry.io/api, cloud or self-hosted. */
export const sentry: Integration = {
  id: "sentry",
  name: "Sentry",
  purpose:
    "Erros em execução: mostra o que falhou, quantas vezes e em que linha.",
  secret: { kind: "api-key", auth: "bearer" },
  actions: {
    issues: {
      label: "Procurar erros",
      effect: "read",
      parameters: {
        organization,
        query: {
          description: "Busca do Sentry, como is:unresolved release:1.4.0.",
          pattern: /^[^\r\n]{1,200}$/,
          example: "is:unresolved",
        },
      },
      request: ({ organization: slug, query: search }) => ({
        method: "GET",
        path: `/api/0/organizations/${slug}/issues/?${query({ query: search, limit: "20" })}`,
      }),
      result: (body) =>
        list(body).map((issue) =>
          pick(
            issue,
            ...["id", "shortId", "title", "culprit", "level", "status"],
            ...["count", "userCount", "firstSeen", "lastSeen"],
          ),
        ),
    },
    event: {
      label: "Ler a ocorrência mais recente de um erro",
      effect: "read",
      parameters: {
        organization,
        issue: {
          description: "Id devolvido pela busca.",
          required: true,
          pattern: /^\d{1,20}$/,
          example: "4506781234",
        },
      },
      request: ({ organization: slug, issue }) => ({
        method: "GET",
        path: `/api/0/organizations/${slug}/issues/${issue}/events/latest/`,
      }),
      // The event also has the person, the request and its cookies.
      result: (body) => ({
        ...pick(body, "eventID", "title", "message", "dateReceived"),
        exceptions: list(body, "entries")
          .filter((entry) => (entry as { type?: string }).type === "exception")
          .flatMap((entry) =>
            list((entry as { data?: unknown }).data ?? null, "values"),
          )
          .map((exception) => ({
            ...pick(exception, "type", "value"),
            // The last frame is where it failed.
            frames: ((exception as Exception).stacktrace?.frames ?? [])
              .slice(-MAXIMUM_FRAMES)
              .map((frame) =>
                pick(frame, "filename", "function", "lineNo", "inApp"),
              ),
          })),
      }),
    },
  },
};
