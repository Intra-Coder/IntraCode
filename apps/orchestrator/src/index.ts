import { createGitHubHttpAdapter } from "@software-factory/github";
import { FactoryStore } from "@software-factory/store";
import { resolveAccessPolicy } from "./access";
import { createDecisionObservationRuntime } from "./decision-observations";
import { installedEnvFile, openFactorySettings } from "./factory-settings";
import { createGitHubIntake, pollGitHubProjects } from "./github-intake";
import { resolveHeartbeatTtlMs, resolveOfferTtlMs } from "./http";
import { reconcileIntegrationWorkspaces } from "./integration";
import { monitorAllProjectBases, observeProjectBaseFromGit } from "./proofs";
import { runRatchetClockTick } from "./ratchet";
import { reconcileSharedResourcesWithBlockedComments } from "./reconcile";
import { rehydrateOrchestrator } from "./recovery";
import { runRetentionCleanup } from "./retention";
import { createOrchestratorFetch } from "./server";
import { ensureAllProjectIntegrationValidations } from "./validations";

export type { OrchestratorFetchOptions } from "./orchestrator-context";
export { createOrchestratorFetch } from "./server";

if (import.meta.main) {
  // Unsafe exposure settings stop the process before it touches the database.
  const { bindHost } = resolveAccessPolicy(process.env);
  const port = Number(process.env.PORT ?? 4310);
  const databaseUrl =
    process.env.FACTORY_DATABASE_URL ??
    "postgres:///software_factory?host=/tmp";
  const reconcileMsRaw = Number(process.env.FACTORY_RECONCILE_MS ?? 30000);
  const reconcileMs =
    Number.isFinite(reconcileMsRaw) && reconcileMsRaw > 0
      ? Math.max(50, Math.floor(reconcileMsRaw))
      : 30000;
  const offerTtlMs = resolveOfferTtlMs(process.env);
  const store = new FactoryStore(databaseUrl);
  await store.init();
  await rehydrateOrchestrator(store);
  try {
    await reconcileIntegrationWorkspaces(store);
  } catch {
    // Pending workspaces are reconciled again during periodic cycles.
  }
  const githubAdapter = createGitHubHttpAdapter({
    baseUrl: process.env.FACTORY_GITHUB_API_URL ?? "https://api.github.com",
    token: process.env.FACTORY_GITHUB_TOKEN,
  });
  const decisionObservationRuntime = createDecisionObservationRuntime(
    store,
    process.env,
  );
  const server = Bun.serve({
    hostname: bindHost,
    port,
    // GitHub and the integrations may answer after the usual ten seconds.
    idleTimeout: 60,
    fetch: createOrchestratorFetch(store, process.env, {
      decisionObservationRuntime,
      factorySettings: openFactorySettings(process.env, installedEnvFile()),
    }),
  });
  console.log(`IntraCode Orchestrator listening on ${server.url}`);

  let reconciling = false;
  let lastBaseMonitorAt = 0;
  const reconcileTimer = setInterval(async () => {
    if (reconciling) return;
    reconciling = true;
    try {
      try {
        await reconcileIntegrationWorkspaces(store);
      } catch {
        // Retried on the next cycle.
      }
      if (Date.now() - lastBaseMonitorAt >= 1000) {
        lastBaseMonitorAt = Date.now();
        await monitorAllProjectBases(store, observeProjectBaseFromGit);
        await ensureAllProjectIntegrationValidations(store, process.env);
      }
      await reconcileSharedResourcesWithBlockedComments(
        store,
        githubAdapter,
        process.env,
        "periodic",
        { heartbeatTtlMs: resolveHeartbeatTtlMs(process.env), offerTtlMs },
      );
      await runRetentionCleanup(store, { env: process.env });
    } catch (error) {
      console.error(
        "[orchestrator] reconciliation error",
        error instanceof Error ? error.name : "unknown",
      );
    } finally {
      reconciling = false;
    }
  }, reconcileMs);
  const githubPollMs = Number(process.env.FACTORY_GITHUB_POLL_MS ?? 0);
  let githubPollTimer: ReturnType<typeof setInterval> | null = null;
  if (Number.isFinite(githubPollMs) && githubPollMs > 0) {
    const githubIntake = createGitHubIntake(
      store,
      process.env,
      decisionObservationRuntime,
    );
    let polling = false;
    githubPollTimer = setInterval(async () => {
      if (polling) return;
      polling = true;
      try {
        const result = await pollGitHubProjects(
          store,
          githubAdapter,
          githubIntake,
        );
        if (result.accepted > 0)
          console.log(
            `[github] poll accepted=${result.accepted} deduplicated=${result.deduplicated} ignored=${result.ignored}`,
          );
      } catch (error) {
        console.error(
          "[github] poll failed:",
          error instanceof Error ? error.message : "unknown error",
        );
      } finally {
        polling = false;
      }
    }, githubPollMs);
  }
  let expiringOffers = false;
  const offerSweepMs = Math.max(
    50,
    Math.min(reconcileMs, Math.max(50, Math.floor(offerTtlMs / 2))),
  );
  const offerTimer = setInterval(async () => {
    if (expiringOffers) return;
    expiringOffers = true;
    try {
      await store.expireOffers();
    } catch (error) {
      console.error(
        "[orchestrator] offer expiry error",
        error instanceof Error ? error.name : "unknown",
      );
    } finally {
      expiringOffers = false;
    }
  }, offerSweepMs);
  const ratchetTickMsRaw = Number(process.env.FACTORY_RATCHET_TICK_MS ?? 30000);
  const ratchetTickMs =
    Number.isFinite(ratchetTickMsRaw) && ratchetTickMsRaw > 0
      ? Math.max(50, Math.floor(ratchetTickMsRaw))
      : 30000;
  let tickingRatchet = false;
  const ratchetTimer = setInterval(async () => {
    if (tickingRatchet) return;
    tickingRatchet = true;
    try {
      await runRatchetClockTick(store, { now: new Date() });
    } catch (error) {
      console.error(
        "[orchestrator] ratchet clock error",
        error instanceof Error ? error.name : "unknown",
      );
    } finally {
      tickingRatchet = false;
    }
  }, ratchetTickMs);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      clearInterval(reconcileTimer);
      clearInterval(offerTimer);
      clearInterval(ratchetTimer);
      if (githubPollTimer) clearInterval(githubPollTimer);
      void server.stop(true);
      void store.close().finally(() => process.exit(0));
    });
  console.log(`IntraCode orchestrator listening on ${server.url}`);
}
