import {
  isPlainObject,
  parseQaReport,
  QA_CAUSES,
  QA_FILE_TYPES,
  QA_SIGNALS,
} from "@software-factory/core";
import { StoreError } from "@software-factory/store";
import { json } from "../http";
import type { RouteHandler } from "../orchestrator-context";
import { advanceQa, assignmentOf, judge } from "../qa";

const MAX_FILES = 120;
const MAX_BYTES = 40 * 1024 * 1024;
const FILE_NAME = /^[a-z0-9][a-z0-9-]{0,80}(\.spec)?\.(png|webm|json|yaml|ts)$/;

function filesOf(raw: unknown) {
  if (!Array.isArray(raw) || raw.length > MAX_FILES) return null;
  const files = [];
  let bytes = 0;
  for (const entry of raw) {
    const extension =
      isPlainObject(entry) && FILE_NAME.exec(String(entry.name));
    if (!extension || typeof entry.data !== "string") return null;
    const content = Buffer.from(entry.data, "base64");
    bytes += content.byteLength;
    if (bytes > MAX_BYTES) return null;
    files.push({
      name: String(entry.name),
      contentType: QA_FILE_TYPES[extension[2] as keyof typeof QA_FILE_TYPES],
      content,
    });
  }
  return files;
}

export const handleQaRoutes: RouteHandler = async (
  { store },
  { request, url, path },
) => {
  const own = /^\/api\/runs\/([^/]+)\/qa$/.exec(path)?.[1];
  if (own && request.method === "GET") {
    const assignment = await assignmentOf(store, own);
    return assignment
      ? json(assignment)
      : json({ error: "this Run belongs to no assessment" }, 404);
  }
  if (own && request.method === "POST") {
    const body: unknown = await request.json();
    if (!isPlainObject(body))
      return json({ error: "a JSON object is required" }, 400);
    const parsed = parseQaReport(body.report);
    if (!parsed.ok) return json({ error: parsed.error }, 400);
    const files = filesOf(body.files);
    if (!files) return json({ error: "files are invalid or too large" }, 400);
    try {
      await store.saveQaReport({
        runId: own,
        runnerId: String(body.runnerId),
        fencingToken: Number(body.fencingToken),
        report: parsed.report,
        files,
      });
    } catch (error) {
      if (error instanceof StoreError)
        return json({ error: error.message }, 409);
      throw error;
    }
    return json({ saved: files.length }, 201);
  }
  if (request.method !== "GET" || !path.startsWith("/api/qa")) return null;

  const file = /^\/api\/qa\/files\/([^/]+)\/([^/]+)$/.exec(path);
  if (file) {
    const found = await store.getQaFile({
      runId: file[1]!,
      name: decodeURIComponent(file[2]!),
    });
    return found
      ? new Response(found.content, {
          headers: {
            "content-type": found.contentType,
            "x-content-type-options": "nosniff",
            "cache-control": "private, max-age=3600",
          },
        })
      : json({ error: "file not found" }, 404);
  }
  const words = { signals: QA_SIGNALS, causes: QA_CAUSES };
  if (path === "/api/qa") {
    const projectId = url.searchParams.get("projectId") ?? undefined;
    // A Run that ended while the Orchestrator was away is followed here.
    for (const { id } of await store.listQaAssessments({
      projectId,
      status: "running",
    }))
      await advanceQa(store, id);
    const assessments = await store.listQaAssessments({ projectId });
    return json({ ...words, assessments });
  }
  const id = /^\/api\/qa\/([^/]+)$/.exec(path)?.[1];
  if (!id) return null;
  await advanceQa(store, id);
  const assessment = await store.getQaAssessment({ id });
  if (!assessment) return json({ error: "assessment not found" }, 404);
  const { intentions, verdict } = judge(assessment);
  return json({
    ...words,
    assessment,
    /** What the evidence says at this moment, even before the end. */
    sofar: {
      ...verdict,
      intentions: intentions.map(({ intention, result }) => ({
        id: intention.id,
        ...result,
      })),
    },
  });
};
