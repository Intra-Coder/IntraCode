import { describe, expect, test } from "bun:test";
import type { FactoryStore, RunRecord } from "@software-factory/store";
import type { RunReassignment } from "@software-factory/core";
import { createOrchestratorFetch } from "./server";

const request = (path: string, init?: RequestInit) =>
  new Request(`http://127.0.0.1:4310${path}`, {
    ...init,
    headers: {
      ...(init?.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
      ...init?.headers,
    },
  });

const reassignment: RunReassignment = {
  at: "2026-12-18T12:00:00.000Z",
  fromRunnerId: "runner-a",
  toRunnerId: "runner-b",
  fromFencingToken: 1,
  toFencingToken: 2,
  reason: "runner-absent",
  contextChecksum: "a".repeat(64),
  trigger: "api",
};

function runRecord(reassignments: RunReassignment[] = []): RunRecord {
  return {
    id: "run-1",
    projectId: "project-1",
    task: "explore",
    ticketRef: "TICKET-1",
    prompt: "read",
    status: "running",
    priority: 50,
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
    modelTier: "economy",
    assignedRunner: "runner-b",
    result: null,
    error: null,
    selection: null,
    triggerId: null,
    issueNumber: null,
    issueId: null,
    issueRepository: null,
    issueAuthor: null,
    sliceId: null,
    progressSeq: 0,
    fencingToken: 2,
    reassignments,
    createdAt: "2026-12-18T11:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    previousRunId: null,
    lineageKind: null,
  };
}

describe("reassignment API", () => {
  test("validates reassignment policy on project registration", async () => {
    const policies: Array<Record<string, unknown>> = [];
    const store = {
      async reconcile() {
        return { changed: false };
      },
      async upsertProject(input: { id: string; name: string; policy: Record<string, unknown> }) {
        policies.push(input.policy);
        return {
          id: input.id,
          name: input.name,
          repoPath: "/tmp/repo",
          gitRemote: "local",
          baseBranch: "dev",
          policy: input.policy,
          createdAt: "2026-12-18T12:00:00.000Z",
        };
      },
      async addEvent() {},
    } as unknown as FactoryStore;
    const fetch = createOrchestratorFetch(store, {});
    const invalid = await fetch(
      request("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          id: "project-1",
          name: "Project",
          repoPath: "/tmp/repo",
          gitRemote: "local",
          policy: {
            autonomy: 0,
            allowedModels: ["provider/model#low"],
            reassignment: { enabled: "yes" },
          },
        }),
      }),
    );
    expect(invalid.status).toBe(400);
    expect(
      ((await invalid.json()) as { error?: string }).error,
    ).toContain("reassignment");
    expect(policies).toHaveLength(0);

    const valid = await fetch(
      request("/api/projects", {
        method: "POST",
        body: JSON.stringify({
          id: "project-1",
          name: "Project",
          repoPath: "/tmp/repo",
          gitRemote: "local",
          policy: {
            autonomy: 0,
            allowedModels: ["provider/model#low"],
            reassignment: { enabled: true, maxReassignments: 2 },
          },
        }),
      }),
    );
    expect(valid.status).toBe(201);
    expect(policies).toHaveLength(1);
    expect(policies[0]?.reassignment).toEqual({
      enabled: true,
      maxReassignments: 2,
    });
  });

  test("exposes reassignment lineage in the Run detail", async () => {
    const run = runRecord([reassignment]);
    const store = {
      async reconcile() {
        return { changed: false };
      },
      async getRun() {
        return run;
      },
      async listArtifacts() {
        return [];
      },
      async getEvents() {
        return [];
      },
      async listCapacityReservations() {
        return [];
      },
      async getConsumptionObservation() {
        return null;
      },
      async listOffers() {
        return [];
      },
      async getRunReconciliation() {
        return null;
      },
      async getRunContextArtifact() {
        return null;
      },
    } as unknown as FactoryStore;
    const fetch = createOrchestratorFetch(store, {});
    const response = await fetch(request("/api/runs/run-1"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      run: RunRecord;
      reassignments?: RunReassignment[];
    };
    expect(body.run.reassignments).toEqual([reassignment]);
    expect(body.reassignments).toEqual([reassignment]);
  });
});
