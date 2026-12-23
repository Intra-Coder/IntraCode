export interface RehydrationSummary {
  runs: number;
  activeRuns: number;
  attempts: number;
  artifacts: number;
  events: number;
  projects: number;
  runners: number;
}

export interface RehydrationStore {
  rehydrationSummary(): Promise<RehydrationSummary>;
  addEvent(
    runId: string | null,
    type: string,
    data: Record<string, unknown>,
  ): Promise<void>;
}

/**
 * The Orchestrator keeps no coordination state in memory. On startup it
 * recomposes counts from PostgreSQL and records the restart for audit.
 */
export async function rehydrateOrchestrator(
  store: RehydrationStore,
): Promise<RehydrationSummary> {
  const summary = await store.rehydrationSummary();
  await store.addEvent(null, "orchestrator.rehydrated", { ...summary });
  return summary;
}
