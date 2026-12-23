import { handleCiCommands } from "./commands/ci";
import { handleDecisionModelCommands } from "./commands/decision-models";
import { handleDeliveryCommands } from "./commands/delivery";
import { handleEnvironmentCommands } from "./commands/environment";
import { handleFleetCommands } from "./commands/fleet";
import { handleLimitCommands } from "./commands/limits";
import { handleMaintenanceCommands } from "./commands/maintenance";
import { handleMetricCommands } from "./commands/metrics";
import { handleOperationCommands } from "./commands/operations";
import { handleProjectCommands } from "./commands/projects";
import { handleDispatcherCommands } from "./commands/dispatcher";
import { handleQaCommands } from "./commands/qa";
import { handleReferenceCommands } from "./commands/references";
import { handleRunCommands } from "./commands/runs";
import { handleVaultCommands } from "./commands/vault";
import { handleWorkCommands } from "./commands/work";
import { parseArgs } from "./flags";
import { usage } from "./help";

const HANDLERS = [
  handleMetricCommands,
  handleFleetCommands,
  handleProjectCommands,
  handleReferenceCommands,
  handleLimitCommands,
  handleMaintenanceCommands,
  handleRunCommands,
  handleWorkCommands,
  handleCiCommands,
  handleVaultCommands,
  handleEnvironmentCommands,
  handleQaCommands,
  handleDispatcherCommands,
  handleDecisionModelCommands,
  handleDeliveryCommands,
  handleOperationCommands,
];

async function main(): Promise<number> {
  const { positionals, flags } = parseArgs(process.argv.slice(2));
  const [command, action, explicitId] = positionals;
  if (!command || command === "help" || flags.has("help")) {
    usage();
    return 0;
  }

  const call = { command, action, explicitId, positionals, flags };
  for (const handle of HANDLERS) {
    const exitCode = await handle(call);
    if (exitCode !== null) return exitCode;
  }
  throw new Error(`comando desconhecido: ${positionals.join(" ")}`);
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
