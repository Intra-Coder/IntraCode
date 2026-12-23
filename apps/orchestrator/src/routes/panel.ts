import {
  AGENT_PROFILES,
  agentProfileForTask,
  agentProfileId,
  isPlainObject,
  OPERATION_CATALOG,
  redactSensitiveText,
  TASK_KINDS,
} from "@software-factory/core";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import { readCommitDiff } from "../delivery-diff";
import { json } from "../http";
import type { OrchestratorContext, RouteCall } from "../orchestrator-context";

const STREAM_INTERVAL_MS = 1000;
const HEARTBEAT_EVERY = 5;

/** Server-sent events with everything recorded from now, or after `after`. */
function streamEvents(
  store: FactoryStore,
  request: Request,
  filter: { runId: string | null; projectId: string | null },
  after: number | undefined,
): Response {
  const encoder = new TextEncoder();
  let closed = false;
  request.signal.addEventListener("abort", () => (closed = true));
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (text: string) => controller.enqueue(encoder.encode(text));
      try {
        let lastId = after ?? (await store.listEventsAfter({})).lastId;
        send(`id: ${lastId}\nevent: ready\ndata: {}\n\n`);
        for (let tick = 1; !closed; tick += 1) {
          const page = await store.listEventsAfter({
            ...filter,
            afterId: lastId,
          });
          lastId = page.lastId;
          for (const event of page.events)
            send(`id: ${event.id}\ndata: ${JSON.stringify(event)}\n\n`);
          if (tick % HEARTBEAT_EVERY === 0) send(": alive\n\n");
          await Bun.sleep(STREAM_INTERVAL_MS);
        }
      } catch (error) {
        if (!closed) console.error("[panel] event stream ended", error);
      } finally {
        closed = true;
        try {
          controller.close();
        } catch {
          // The client already went away.
        }
      }
    },
    cancel() {
      closed = true;
    },
  });
  return new Response(body, {
    headers: {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function pullRequestOf(store: FactoryStore, run: RunRecord) {
  const publication = await store.getRunPublication(run.id);
  return publication?.prNumber && publication.repository
    ? { repository: publication.repository, number: publication.prNumber }
    : null;
}

export async function handlePanelRoutes(
  ctx: OrchestratorContext,
  { request, url, path }: RouteCall,
): Promise<Response | null> {
  const { store, githubAdapter, evaluationKnownSecrets } = ctx;
  if (request.method !== "GET") return null;

  if (path === "/api/catalog")
    return json({
      operations: OPERATION_CATALOG,
      tasks: TASK_KINDS.map((task) => ({
        task,
        profile: agentProfileForTask(task)?.role ?? null,
      })),
      profiles: Object.values(AGENT_PROFILES).map((profile) => ({
        id: agentProfileId(profile),
        role: profile.role,
        description: profile.description,
      })),
    });

  if (path === "/api/stream") {
    const after = url.searchParams.get("after");
    if (after !== null && !/^\d{1,15}$/.test(after))
      return json({ error: "after must be an event id" }, 400);
    return streamEvents(
      store,
      request,
      {
        runId: url.searchParams.get("runId"),
        projectId: url.searchParams.get("projectId"),
      },
      after === null ? undefined : Number(after),
    );
  }

  const match = /^\/api\/runs\/([^/]+)\/(diff|pr-feedback)$/.exec(path);
  if (!match) return null;
  const run = await store.getRun(match[1]!);
  if (!run) return json({ error: "run not found" }, 404);
  const redact = (text: string) =>
    redactSensitiveText(text, evaluationKnownSecrets);
  const pull = await pullRequestOf(store, run);

  if (match[2] === "pr-feedback") {
    const feedback =
      pull && githubAdapter.listPullRequestFeedback
        ? await githubAdapter.listPullRequestFeedback(pull)
        : [];
    return json({
      pullRequest: pull,
      feedback: feedback.map((entry) => ({
        ...entry,
        body: redact(entry.body),
      })),
    });
  }

  const result = isPlainObject(run.result) ? run.result : {};
  const project = await store.getProject(run.projectId);
  const local = project
    ? readCommitDiff(project.repoPath, result.baseCommit, result.commitSha)
    : null;
  const files =
    local ??
    (pull && githubAdapter.listPullRequestFiles
      ? await githubAdapter.listPullRequestFiles(pull)
      : null);
  if (!files)
    return json({ error: "this run has no commit whose diff is reachable" }, 404);
  return json({
    source: local ? "git" : "github",
    files: files.map((file) => ({
      ...file,
      patch: file.patch === null ? null : redact(file.patch),
    })),
  });
}
