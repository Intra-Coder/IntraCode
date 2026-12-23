import { realpathSync } from "node:fs";
import path from "node:path";

const CODE_ROOT = path.resolve(import.meta.dir, "../../..");

/** Whether this process was started from the given checkout. */
export function isRunningFrom(repoPath: string): boolean {
  try {
    return realpathSync(repoPath) === realpathSync(CODE_ROOT);
  } catch {
    return false;
  }
}
