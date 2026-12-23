import { runAudit } from "@software-factory/browse";
import { writeFileSync } from "node:fs";
import { startApplication } from "./application";
import { projectVariables, type Settings } from "./settings";

export async function writeAudit(
  settings: Settings,
  { file, ...audit }: NonNullable<Settings["audit"]>,
): Promise<void> {
  const { serve, origins, worktree } = settings;
  const variables = await projectVariables(settings);
  const result = await runAudit({
    ...audit,
    baseUrl: serve
      ? await startApplication(serve, worktree, variables)
      : origins[0]!,
    knownSecrets: variables.hidden,
    environment: variables.environment,
    origins,
    executablePath: process.env.FACTORY_CHROMIUM || undefined,
    directory: worktree,
    // Only the Run's own application may be used without care.
    disposable: serve !== null,
  });
  writeFileSync(file, JSON.stringify(result), { mode: 0o600 });
}
