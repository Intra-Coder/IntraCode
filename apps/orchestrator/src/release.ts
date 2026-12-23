import { readFileSync } from "node:fs";
import path from "node:path";

function installedCommit(): string | null {
  try {
    const file = path.resolve(import.meta.dir, "../../../release.json");
    const { commit } = JSON.parse(readFileSync(file, "utf8"));
    return typeof commit === "string" ? commit : null;
  } catch {
    return null;
  }
}

/** Commit of the installed release, or null when run from a checkout. */
export const RELEASE = installedCommit();
