import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { defaultRunDatabaseName } from "./database";
import { verifyBaseAndReassignment } from "./pilot-base-reassignment";
import { verifyBrowse } from "./pilot-browse";
import { verifyDispatcher } from "./pilot-dispatcher";
import { verifyQa } from "./pilot-qa";
import { verifyVault } from "./pilot-vault";
import { verifyCapacityLeases } from "./pilot-capacity-leases";
import { verifyCrashRecovery } from "./pilot-crash-recovery";
import { verifyDecisionPolicies } from "./pilot-decision-policies";
import { verifyDecisionProposals } from "./pilot-decision-proposals";
import { verifyFailureClassification } from "./pilot-failure-classification";
import { verifyFencingTokens } from "./pilot-fencing";
import {
  createdDatabases,
  db,
  extraRunners,
  githubFixture,
  legacyDb,
  pilotPgArgs,
  pilotPgHost,
  pilotPgPort,
  processes,
  psqlValue,
  reportRecentRuns,
  root,
  start,
  unknownContent,
  unknownDir,
  unknownMarker,
  wait,
} from "./pilot-harness";
import { parsePilotGroup, type PilotGroup } from "./pilot-groups";
import { verifyOffers } from "./pilot-offers";
import { verifyOwnedResources } from "./pilot-owned-resources";
import { verifyManifestReconciliation } from "./pilot-reconciliation";
import { verifyPlanning } from "./pilot-planning";
import { verifyReservationAuthority } from "./pilot-reservation-authority";
import { verifyReservationExpiry } from "./pilot-reservation-expiry";
import { verifyReviewCycle } from "./pilot-review-cycle";
import { verifyReworkAndRetention } from "./pilot-rework";
import { verifyRunControl } from "./pilot-run-control";
import { verifyRunSuccess } from "./pilot-run-success";
import {
  verifyRunnerSelection,
  verifyStaleRunnerExclusion,
} from "./pilot-runner-selection";
import { verifySandbox } from "./pilot-sandbox";
import { verifySharedResources } from "./pilot-shared-resources";
import { verifyStartup } from "./pilot-startup";

if (pilotPgHost !== "/tmp" && pilotPgHost !== "127.0.0.1")
  throw new Error("FACTORY_PILOT_PG_HOST must be /tmp or 127.0.0.1");

if (
  !/^[0-9]{1,5}$/.test(pilotPgPort) ||
  Number(pilotPgPort) < 1 ||
  Number(pilotPgPort) > 65535
)
  throw new Error("PGPORT must be a valid PostgreSQL port");

mkdirSync(unknownDir, { recursive: true });

writeFileSync(unknownMarker, unknownContent);

execFileSync("createdb", [...pilotPgArgs, db]);

execFileSync("createdb", [...pilotPgArgs, legacyDb]);

processes.api = start("orchestrator");

type Step<T> = () => Promise<T>;
type FactsOf<Needs> = {
  [Key in keyof Needs]: Needs[Key] extends Step<infer T> ? T : never;
};

/** Runs once, after the scenarios it needs, and prints its own duration. */
function scenario<Needs extends Step<unknown>[], T>(
  name: string,
  needs: [...Needs],
  run: (...facts: FactsOf<Needs>) => Promise<T>,
): Step<T> {
  let result: Promise<T> | undefined;
  return () =>
    (result ??= (async () => {
      const facts: unknown[] = [];
      for (const need of needs) facts.push(await need());
      const startedAt = performance.now();
      const value = await run(...(facts as FactsOf<Needs>));
      const seconds = ((performance.now() - startedAt) / 1000).toFixed(1);
      console.log(`[pilot] ${name} ${seconds}s`);
      return value;
    })());
}

const startup = scenario("Startup", [], verifyStartup);
const runSuccess = scenario("RunSuccess", [startup], () => verifyRunSuccess());
const runControl = scenario(
  "RunControl",
  [startup, runSuccess],
  verifyRunControl,
);
const crashRecovery = scenario(
  "CrashRecovery",
  [startup, runSuccess],
  (start, success) => verifyCrashRecovery({ ...start, ...success }),
);
const ownedResources = scenario(
  "OwnedResources",
  [runSuccess, crashRecovery],
  (success) => verifyOwnedResources(success),
);
const sharedResources = scenario(
  "SharedResources",
  [startup, runSuccess, ownedResources],
  (start, success, owned) =>
    verifySharedResources({ ...start, ...success, ...owned }),
);
const reservationExpiry = scenario("ReservationExpiry", [sharedResources], () =>
  verifyReservationExpiry(),
);
const reservationAuthority = scenario(
  "ReservationAuthority",
  [sharedResources, reservationExpiry],
  (shared, expiry) => verifyReservationAuthority({ ...shared, ...expiry }),
);
const staleRunnerExclusion = scenario(
  "StaleRunnerExclusion",
  [reservationAuthority],
  () => verifyStaleRunnerExclusion(),
);
const runnerSelection = scenario(
  "RunnerSelection",
  [startup, runSuccess],
  verifyRunnerSelection,
);
const offers = scenario("Offers", [runSuccess], () => verifyOffers());
const capacityLeases = scenario("CapacityLeases", [offers], () =>
  verifyCapacityLeases(),
);
const fencingTokens = scenario(
  "FencingTokens",
  [capacityLeases],
  verifyFencingTokens,
);
const manifestReconciliation = scenario(
  "ManifestReconciliation",
  [capacityLeases],
  verifyManifestReconciliation,
);
const failureClassification = scenario(
  "FailureClassification",
  [runSuccess, capacityLeases],
  (success, leases) => verifyFailureClassification({ ...success, ...leases }),
);
const baseAndReassignment = scenario(
  "BaseAndReassignment",
  [startup, capacityLeases],
  (start) => verifyBaseAndReassignment(start),
);
const reviewCycle = scenario(
  "ReviewCycle",
  [startup, capacityLeases],
  (start, leases) => verifyReviewCycle({ ...start, ...leases }),
);
const reworkAndRetention = scenario(
  "ReworkAndRetention",
  [startup, crashRecovery, reviewCycle],
  (start, recovery, review) =>
    verifyReworkAndRetention({ ...start, ...recovery, ...review }),
);
const decisionPolicies = scenario(
  "DecisionPolicies",
  [startup, runSuccess, crashRecovery, reviewCycle],
  (start, success, recovery, review) =>
    verifyDecisionPolicies({ ...start, ...success, ...recovery, ...review }),
);
const decisionProposals = scenario("DecisionProposals", [startup], () =>
  verifyDecisionProposals(),
);

const browse = scenario("Browse", [startup], verifyBrowse);
const vault = scenario("Vault", [startup], verifyVault);
const qa = scenario("QA", [startup], verifyQa);
const dispatcher = scenario("Dispatcher", [startup], verifyDispatcher);
const sandbox = scenario("Sandbox", [startup], verifySandbox);
const planning = scenario("Planning", [startup], verifyPlanning);

/** Scenarios of one group share a database and Runners; groups share nothing. */
const GROUPS: Record<PilotGroup, Step<unknown>[]> = {
  resources: [
    runControl,
    crashRecovery,
    ownedResources,
    sharedResources,
    reservationExpiry,
    reservationAuthority,
    staleRunnerExclusion,
  ],
  capacity: [
    runnerSelection,
    fencingTokens,
    manifestReconciliation,
    failureClassification,
    baseAndReassignment,
  ],
  review: [reworkAndRetention],
  decisions: [decisionPolicies],
  proposals: [planning, decisionProposals],
  sandbox: [sandbox],
  browse: [browse],
  vault: [vault],
  qa: [qa],
  dispatcher: [dispatcher],
};

const group = parsePilotGroup(process.argv[2]);

try {
  for (const step of GROUPS[group]) await step();
  console.log(`PASS: ${group}`);
} catch (error) {
  reportRecentRuns();
  throw error;
} finally {
  if (processes.blockerProcess) {
    try {
      processes.blockerProcess.kill("SIGKILL");
    } catch {
      // Blocker already exited.
    }
  } else if (processes.blockerPid) {
    try {
      process.kill(processes.blockerPid, "SIGINT");
    } catch {
      // Blocker already exited after disconnection.
    }
  }
  if (processes.mcp) await processes.mcp.close().catch(() => undefined);
  processes.runner?.kill("SIGKILL");
  for (const extra of extraRunners) extra.kill("SIGKILL");
  processes.api.kill("SIGKILL");
  try {
    await wait(async () =>
      [processes.runner, processes.api, ...extraRunners].every(
        (p) => !p || p.exitCode !== null || p.signalCode !== null,
      ),
    );
  } catch {
    // Cleanup best effort; dropdb below may still succeed.
  }
  await Bun.sleep(200);
  // A failed scenario may stop before registering its Run databases.
  try {
    for (const id of psqlValue("SELECT id FROM runs").split("\n"))
      if (id) createdDatabases.push(defaultRunDatabaseName(id));
  } catch {
    // The pilot stopped before its schema existed.
  }
  for (const name of new Set(createdDatabases)) {
    try {
      const escaped = name.replaceAll("'", "''");
      execFileSync(
        "psql",
        [
          ...pilotPgArgs,
          "-d",
          "postgres",
          "-X",
          "-q",
          "-At",
          "-c",
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${escaped}'`,
        ],
        { stdio: "ignore" },
      );
    } catch {
      // Only pilot-created fixture databases are targeted here.
    }
    try {
      execFileSync("dropdb", [...pilotPgArgs, "--if-exists", name], {
        stdio: "ignore",
      });
    } catch {
      // Best-effort cleanup of pilot-created fixtures only.
    }
  }
  githubFixture.stop(true);
  rmSync(root, { recursive: true });
}
