import { createAccessClient } from "@software-factory/access";
import { isTerminalRunStatus } from "@software-factory/core";
import { printRun } from "./print";
import type { RunView } from "./views";

export const access = createAccessClient({
  baseUrl: process.env.FACTORY_ORCHESTRATOR_URL ?? "http://127.0.0.1:4310",
  env: process.env,
});

export async function request<T>(
  method: "GET" | "POST" | "DELETE",
  pathname: string,
  body?: unknown,
): Promise<T> {
  const response = await access.fetch(pathname, {
    method,
    headers:
      body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = (await response.json()) as T & {
    error?: string;
    operation?: { id?: unknown } | null;
  };
  if (!response.ok) {
    const operationId =
      data.operation &&
      typeof data.operation === "object" &&
      typeof data.operation.id === "string"
        ? ` (operation ${data.operation.id})`
        : "";
    throw new Error(
      `${method} ${pathname} failed (${response.status}): ${data.error ?? "unknown error"}${operationId}`,
    );
  }
  return data;
}

export async function waitForRun(
  runId: string,
  timeoutSeconds: number,
): Promise<number> {
  const deadline = Date.now() + timeoutSeconds * 1000;
  while (Date.now() < deadline) {
    const detail = await request<{ run: RunView }>("GET", `/api/runs/${runId}`);
    if (isTerminalRunStatus(detail.run.status)) {
      printRun(detail.run);
      return detail.run.status === "succeeded" ? 0 : 2;
    }
    await new Promise((resolve) => setTimeout(resolve, 1_500));
  }
  console.error(`timeout aguardando run ${runId}`);
  return 124;
}
