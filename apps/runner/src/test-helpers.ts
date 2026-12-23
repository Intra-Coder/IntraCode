import {
  buildRunContext,
  runContextChecksum,
  serializeRunContext,
  type RunContextV1,
} from "@software-factory/core";

export function buildContext(
  runId: string,
  projectId: string,
  baseCommit: string | null,
  prompt = "read",
): {
  context: RunContextV1;
  content: string;
  checksum: string;
} {
  const context = buildRunContext({
    run: {
      id: runId,
      task: "explore",
      ticketRef: "TICKET-1",
      prompt,
      createdAt: "2026-12-17T00:00:00.000Z",
    },
    project: {
      id: projectId,
      name: "Fixture",
      baseBranch: "dev",
      policy: { autonomy: 0, allowedModels: ["provider/model#low"] },
    },
    base: { ref: "refs/remotes/origin/dev", commit: baseCommit },
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  const content = serializeRunContext(context);
  return { context, content, checksum: runContextChecksum(content) };
}
