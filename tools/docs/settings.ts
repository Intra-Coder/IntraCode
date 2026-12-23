import { writeFileSync } from "node:fs";
import path from "node:path";
import { readRepoFile, REPO_ROOT } from "./lib/repo";
import {
  renderSettings,
  SETTINGS_OUTPUT,
  SETTINGS_SOURCE,
} from "./lib/settings";

writeFileSync(
  path.join(REPO_ROOT, SETTINGS_OUTPUT),
  renderSettings(readRepoFile(SETTINGS_SOURCE, REPO_ROOT)),
);
console.log(`docs:settings: wrote ${SETTINGS_OUTPUT}`);
