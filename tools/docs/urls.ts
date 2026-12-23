import * as fs from "node:fs";
import * as path from "node:path";
import { parseMarkdown, type ParsedMarkdown } from "./lib/markdown";
import {
  parseRedirects,
  validateRedirectTargets,
  type RedirectsFile,
} from "./lib/redirects";
import { listTrackedMarkdown, readRepoFile, REPO_ROOT } from "./lib/repo";
import {
  buildUrlList,
  parseUrlList,
  serializeUrlList,
} from "./lib/url-list";

const urlsPath = path.join(REPO_ROOT, "docs", "urls.txt");
const redirectsPath = path.join(REPO_ROOT, "docs", "redirects.json");

function fail(lines: string[]): never {
  for (const line of lines) console.error(line);
  process.exit(1);
}

function loadRedirects(): RedirectsFile {
  if (!fs.existsSync(redirectsPath)) {
    fail([`docs/redirects.json: file not found`]);
  }
  const parsed = parseRedirects(fs.readFileSync(redirectsPath, "utf8"));
  if (!parsed.value || parsed.errors.length > 0) {
    fail(
      parsed.errors.map((error) => `docs/redirects.json: ${error}`),
    );
  }
  return parsed.value;
}

function main() {
  const files: ParsedMarkdown[] = listTrackedMarkdown(REPO_ROOT).map(
    (relPath) => parseMarkdown(relPath, readRepoFile(relPath, REPO_ROOT)),
  );
  const urlList = buildUrlList(files);
  const newContent = serializeUrlList(urlList.sorted);
  const redirects = loadRedirects();

  const oldContent = fs.existsSync(urlsPath)
    ? fs.readFileSync(urlsPath, "utf8")
    : null;
  const oldLines = oldContent != null ? parseUrlList(oldContent) : [];
  const oldSet = new Set(oldLines);

  const removed = [...new Set(oldLines.filter((url) => !urlList.set.has(url)))];
  const missingRedirects: { url: string; bucket: "pages" | "anchors" }[] = [];
  for (const url of removed) {
    const bucket: "pages" | "anchors" = url.includes("#")
      ? "anchors"
      : "pages";
    const target = redirects[bucket][url];
    if (typeof target !== "string" || target.length === 0) {
      missingRedirects.push({ url, bucket });
    }
  }
  if (missingRedirects.length > 0) {
    fail([
      "docs:urls: cannot update docs/urls.txt; removed URLs need redirects in docs/redirects.json:",
      ...missingRedirects.map(
        ({ url, bucket }) =>
          `  ${url}  (add "${url}" to "${bucket}")`,
      ),
    ]);
  }

  const redirectErrors = validateRedirectTargets(redirects, urlList.set);
  if (redirectErrors.length > 0) {
    fail(
      redirectErrors.map(
        (error) => `docs/redirects.json: ${error}`,
      ),
    );
  }

  if (oldContent === newContent) {
    console.log(`docs/urls.txt is up to date (${urlList.sorted.length} URLs).`);
    return;
  }

  fs.writeFileSync(urlsPath, newContent, "utf8");
  if (oldContent == null) {
    console.log(
      `docs:urls: created docs/urls.txt (${urlList.sorted.length} URLs).`,
    );
    return;
  }
  const added = urlList.sorted.filter((url) => !oldSet.has(url));
  console.log(
    `docs:urls: updated docs/urls.txt (${urlList.sorted.length} URLs, added ${added.length}, removed ${removed.length}).`,
  );
}

main();
