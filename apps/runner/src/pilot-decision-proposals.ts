import { defaultRunDatabaseName } from "./database";
import { runBudgetPilot } from "./pilot-budget";
import { runFallbackPilot } from "./pilot-fallback";
import {
  cli,
  client,
  createdDatabases,
  detail,
  extraRunners,
  models,
  pilotLockPort,
  processes,
  psql,
  psqlValue,
  root,
  sqlLiteral,
  start,
  url,
  wait,
} from "./pilot-harness";
import { runMaintenancePilot } from "./pilot-maintenance";
import { runQuotaPilot } from "./pilot-quota";
import { runRatchetPilot } from "./pilot-ratchet";
import { runRetroPilot } from "./pilot-retro";
import { runRetroDecisionPilot } from "./pilot-retro-decision";
import { runRunnerFallbackPilot } from "./pilot-runner-fallback";
import { runSelectionPilot } from "./pilot-selection";
import { runUsagePilot } from "./pilot-usage";

export async function verifyDecisionProposals() {
  await runSelectionPilot({
    root,
    url,
    lockPort: pilotLockPort + 39,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  await runBudgetPilot({
    root,
    url,
    lockPort: pilotLockPort + 23,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  await runFallbackPilot({
    root,
    url,
    lockPort: pilotLockPort + 33,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE status = 'queued'`,
  );
  await runUsagePilot({
    root,
    url,
    lockPort: pilotLockPort + 25,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE status = 'queued'`,
  );
  await runQuotaPilot({
    root,
    url,
    lockPort: pilotLockPort + 24,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  await runRunnerFallbackPilot({
    root,
    url,
    lockPort: pilotLockPort + 34,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  await runMaintenancePilot({
    root,
    url,
    lockPort: pilotLockPort + 26,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  psql(
    `UPDATE runs SET status = 'cancelled', finished_at = now() WHERE status = 'queued'`,
  );
  await runRatchetPilot({
    root,
    url,
    lockPort: pilotLockPort + 27,
    models,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    wait,
    start: (name, overrides) => start(name, overrides),
    extraRunners,
    detail,
    createdDatabases,
    defaultRunDatabaseName,
  });

  await runRetroPilot({
    root,
    url,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
  });

  await runRetroDecisionPilot({
    root,
    url,
    client,
    cli: (command: string, ...rest: string[]) => cli(command, ...rest),
    psql,
    psqlValue,
    sqlLiteral,
    mcp: processes.mcp!,
  });
}
