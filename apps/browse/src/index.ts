/**
 * The browser of one Run, offered to its Harness as MCP tools. The Runner
 * writes the settings and the Harness starts this process on first use.
 */
import { createToolServer, serveStdio } from "@software-factory/tool-server";
import { writeAudit } from "./audit";
import { exploreTools } from "./explore";
import { journeyTools } from "./journey";
import type { Settings } from "./settings";

const settings = JSON.parse(
  process.env.FACTORY_BROWSE ?? "null",
) as Settings | null;
if (!settings) throw new Error("FACTORY_BROWSE is required");

if (settings.audit) {
  await writeAudit(settings, settings.audit);
  process.exit(0);
}
const { close, ...toolset } = settings.journey
  ? journeyTools(settings, settings.journey)
  : exploreTools(settings);
await serveStdio(
  createToolServer({ name: "factory-browse", version: "0.1.0", ...toolset }),
);
await close();
process.exit(0);
