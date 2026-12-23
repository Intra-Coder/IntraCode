import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import ts from "typescript";
import {
  buildValueWrappers,
  collectPublicExports,
  compareTokenSequences,
  createDocCompilerOptions,
  tokenizeSignature,
  typeSignatureMatches,
  type ExportCandidate,
  type ExportsIndex,
  type ValueWrapper,
} from "./lib/exports";
import { resolveLinkDestination, type LinkTargetResolution } from "./lib/links";
import {
  parseMarkdown,
  type FencedBlock,
  type MarkdownLink,
  type ParsedMarkdown,
} from "./lib/markdown";
import {
  parseRedirects,
  validateRedirectTargets,
  type RedirectsFile,
} from "./lib/redirects";
import {
  formatError,
  listTrackedMarkdown,
  readRepoFile,
  REPO_ROOT,
} from "./lib/repo";
import {
  renderSettings,
  SETTINGS_OUTPUT,
  SETTINGS_SOURCE,
} from "./lib/settings";
import {
  buildUrlList,
  parseUrlList,
  serializeUrlList,
} from "./lib/url-list";

const ALLOWED_INFO_STRINGS = new Set([
  "ts",
  "ts signature",
  "sh",
  "text",
  "json",
  "pseudo",
]);
const ALLOWED_INFO_LIST = [...ALLOWED_INFO_STRINGS].join(", ");

function isSitePage(relPath: string): boolean {
  if (relPath === "README.md") return true;
  return /^docs\/(learn|guides|quick-starts|reference)\/.+\.md$/.test(
    relPath,
  );
}

function isReferenceEntryPage(relPath: string): boolean {
  return (
    relPath.startsWith("docs/reference/") &&
    relPath.endsWith(".md") &&
    relPath !== "docs/reference/cli.md" &&
    relPath !== "docs/reference/environment.md" &&
    relPath !== "docs/reference/index.md"
  );
}

function isLearnPage(relPath: string): boolean {
  return (
    relPath.startsWith("docs/learn/") && relPath.endsWith(".md")
  );
}

function isGuidePage(relPath: string): boolean {
  return (
    relPath.startsWith("docs/guides/") && relPath.endsWith(".md")
  );
}

function isExportMentionPage(relPath: string): boolean {
  return (
    (relPath.startsWith("docs/learn/") ||
      relPath.startsWith("docs/guides/") ||
      relPath.startsWith("docs/quick-starts/")) &&
    relPath.endsWith(".md")
  );
}

interface ReferenceEntry {
  name: string;
  file: string;
  line: number;
  level: number;
  bodyStartLine: number;
  bodyEndLine: number;
  kind: "export" | "other";
  signatureBlocks: FencedBlock[];
}

interface ExampleJob {
  file: string;
  block: FencedBlock;
  tempPath: string;
}

interface WrapperJob {
  tempPath: string;
  wrapper: ValueWrapper;
  candidate: ExportCandidate;
}

interface PendingSignatureEntry {
  entry: ReferenceEntry;
  block: FencedBlock;
  typePassed: boolean;
  typeError: string | null;
  wrappers: WrapperJob[];
}

interface TempFileMap {
  kind: "example" | "signature";
  originFile: string;
  block: FencedBlock;
  entry?: ReferenceEntry;
  wrapper?: ValueWrapper;
  candidate?: ExportCandidate;
}

function makeEntry(
  parsed: ParsedMarkdown,
  headingIndex: number,
  name: string,
  kind: "export" | "other",
): ReferenceEntry {
  const heading = parsed.headings[headingIndex]!;
  const next = parsed.headings
    .slice(headingIndex + 1)
    .find((candidate) => candidate.level <= heading.level);
  return {
    name,
    file: parsed.path,
    line: heading.line,
    level: heading.level,
    bodyStartLine: heading.line + 1,
    bodyEndLine: next ? next.line - 1 : parsed.lines.length,
    kind,
    signatureBlocks: [],
  };
}

function sanitizeName(value: string): string {
  return value.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 80);
}

function flattenDiagnostic(diagnostic: ts.Diagnostic): string {
  return ts.flattenDiagnosticMessageText(diagnostic.messageText, " ");
}

function compareTokenDetails(blockContent: string, declarationText: string): {
  firstDifference: number;
  expectedToken: string;
  actualToken: string;
} {
  const actual = tokenizeSignature(blockContent);
  const expected = tokenizeSignature(declarationText);
  const comparison = compareTokenSequences(actual, expected);
  return {
    firstDifference: comparison.firstDifference,
    expectedToken: expected[comparison.firstDifference] ?? "<end>",
    actualToken: actual[comparison.firstDifference] ?? "<end>",
  };
}

function truncate(value: string, max = 500): string {
  const compact = value.replace(/\s+/g, " ").trim();
  return compact.length <= max ? compact : `${compact.slice(0, max)}…`;
}

function main() {
  const errors: string[] = [];

  const relPaths = listTrackedMarkdown(REPO_ROOT);
  const parsedByPath = new Map<string, ParsedMarkdown>();
  for (const relPath of relPaths) {
    parsedByPath.set(
      relPath,
      parseMarkdown(relPath, readRepoFile(relPath, REPO_ROOT)),
    );
  }
  const trackedParsed = [...parsedByPath.values()];
  const extraParsed = new Map<string, ParsedMarkdown>();

  const getParsedForTarget = (
    relPath: string,
    absPath: string,
  ): ParsedMarkdown => {
    const parsed = parsedByPath.get(relPath) ?? extraParsed.get(relPath);
    if (parsed) return parsed;
    const created = parseMarkdown(
      relPath,
      fs.readFileSync(absPath, "utf8"),
    );
    extraParsed.set(relPath, created);
    return created;
  };

  const exportsIndex: ExportsIndex = collectPublicExports(REPO_ROOT);

  // ---------------------------------------------------------------------
  // URL list and redirects
  // ---------------------------------------------------------------------
  const urlList = buildUrlList(trackedParsed);
  const newUrlsContent = serializeUrlList(urlList.sorted);
  const committedUrlsPath = path.join(REPO_ROOT, "docs", "urls.txt");
  if (!fs.existsSync(committedUrlsPath)) {
    errors.push(
      formatError(
        "docs/urls.txt",
        null,
        "file not found; run `bun run docs:urls`",
      ),
    );
  } else {
    const oldContent = fs.readFileSync(committedUrlsPath, "utf8");
    if (oldContent !== newUrlsContent) {
      const oldLines = parseUrlList(oldContent);
      const oldSet = new Set(oldLines);
      const added = urlList.sorted.filter((url) => !oldSet.has(url));
      const removed = [
        ...new Set(oldLines.filter((url) => !urlList.set.has(url))),
      ];
      const sample = (items: string[]) => {
        const limit = 10;
        const shown = items.slice(0, limit);
        return `${shown.join(", ")}${
          items.length > limit ? ` … (+${items.length - limit} more)` : ""
        }`;
      };
      errors.push(
        formatError(
          "docs/urls.txt",
          null,
          "URL list is out of date; run `bun run docs:urls`",
        ),
      );
      if (added.length > 0) {
        errors.push(
          formatError(
            "docs/urls.txt",
            null,
            `added URLs (${added.length}): ${sample(added)}`,
          ),
        );
      }
      if (removed.length > 0) {
        errors.push(
          formatError(
            "docs/urls.txt",
            null,
            `removed URLs (${removed.length}): ${sample(removed)}`,
          ),
        );
      }
      if (added.length === 0 && removed.length === 0) {
        errors.push(
          formatError(
            "docs/urls.txt",
            null,
            "URL list ordering or formatting differs from the canonical output",
          ),
        );
      }
    }
  }

  if (
    readRepoFile(SETTINGS_OUTPUT, REPO_ROOT) !==
    renderSettings(readRepoFile(SETTINGS_SOURCE, REPO_ROOT))
  )
    errors.push(
      formatError(
        SETTINGS_OUTPUT,
        null,
        `out of date with ${SETTINGS_SOURCE}; run \`bun run docs:settings\``,
      ),
    );

  const committedRedirectsPath = path.join(
    REPO_ROOT,
    "docs",
    "redirects.json",
  );
  let redirects: RedirectsFile | null = null;
  if (!fs.existsSync(committedRedirectsPath)) {
    errors.push(
      formatError("docs/redirects.json", null, "file not found"),
    );
  } else {
    const parsedRedirects = parseRedirects(
      fs.readFileSync(committedRedirectsPath, "utf8"),
    );
    if (!parsedRedirects.value || parsedRedirects.errors.length > 0) {
      for (const error of parsedRedirects.errors) {
        errors.push(formatError("docs/redirects.json", null, error));
      }
    } else {
      redirects = parsedRedirects.value;
      for (const error of validateRedirectTargets(
        redirects,
        urlList.set,
      )) {
        errors.push(formatError("docs/redirects.json", null, error));
      }
    }
  }

  // ---------------------------------------------------------------------
  // Fenced block info strings
  // ---------------------------------------------------------------------
  const exampleBlocks: { file: string; block: FencedBlock }[] = [];
  const signatureBlocks: { file: string; block: FencedBlock }[] = [];
  for (const parsed of trackedParsed) {
    if (!isSitePage(parsed.path)) continue;
    for (const block of parsed.blocks) {
      if (!block.info) {
        errors.push(
          formatError(
            parsed.path,
            block.startLine,
            `fenced code block is missing an info string (allowed: ${ALLOWED_INFO_LIST})`,
          ),
        );
        continue;
      }
      if (!ALLOWED_INFO_STRINGS.has(block.info)) {
        errors.push(
          formatError(
            parsed.path,
            block.startLine,
            `fenced code block info string "${block.info}" is not allowed (allowed: ${ALLOWED_INFO_LIST})`,
          ),
        );
        continue;
      }
      if (block.info === "ts") {
        exampleBlocks.push({ file: parsed.path, block });
      } else if (block.info === "ts signature") {
        signatureBlocks.push({ file: parsed.path, block });
      }
    }
  }

  // ---------------------------------------------------------------------
  // Duplicate explicit anchors in each file
  // ---------------------------------------------------------------------
  for (const parsed of trackedParsed) {
    const seen = new Map<string, number>();
    for (const anchor of parsed.explicitAnchors) {
      const previous = seen.get(anchor.id);
      if (previous != null) {
        errors.push(
          formatError(
            parsed.path,
            anchor.line,
            `duplicate explicit anchor "${anchor.id}" (first defined at line ${previous})`,
          ),
        );
      } else {
        seen.set(anchor.id, anchor.line);
      }
    }
  }

  // ---------------------------------------------------------------------
  // Reference entries
  // ---------------------------------------------------------------------
  const exportEntries: ReferenceEntry[] = [];
  const otherEntries: ReferenceEntry[] = [];
  const entriesByFile = new Map<string, ReferenceEntry[]>();

  const anchorIdsByLine = (parsed: ParsedMarkdown) => {
    const byLine = new Map<number, string[]>();
    for (const anchor of parsed.explicitAnchors) {
      const ids = byLine.get(anchor.line) ?? [];
      if (!ids.includes(anchor.id)) ids.push(anchor.id);
      byLine.set(anchor.line, ids);
    }
    return byLine;
  };

  for (const parsed of trackedParsed) {
    if (!isReferenceEntryPage(parsed.path)) continue;
    const anchorsByLine = anchorIdsByLine(parsed);
    for (let index = 0; index < parsed.headings.length; index++) {
      const heading = parsed.headings[index]!;
      const ids = anchorsByLine.get(heading.line) ?? [];
      if (ids.length === 0) continue;
      if (ids.length > 1) {
        errors.push(
          formatError(
            parsed.path,
            heading.line,
            `entry heading has multiple explicit anchors (${ids.join(", ")}); expected exactly one`,
          ),
        );
      }
      for (const id of ids) {
        const entry = makeEntry(parsed, index, id, "export");
        exportEntries.push(entry);
        const list = entriesByFile.get(parsed.path) ?? [];
        list.push(entry);
        entriesByFile.set(parsed.path, list);
      }
    }
  }

  for (const relPath of [
    "docs/reference/cli.md",
    "docs/reference/environment.md",
  ]) {
    const parsed = parsedByPath.get(relPath);
    if (!parsed) continue;
    const anchorsByLine = anchorIdsByLine(parsed);
    const anchoredHeadings = parsed.headings
      .map((heading, index) => ({ heading, index }))
      .filter(
        ({ heading }) => (anchorsByLine.get(heading.line)?.length ?? 0) > 0,
      );
    const chosen =
      anchoredHeadings.length > 0
        ? anchoredHeadings.map(({ heading, index }) => ({
            heading,
            index,
            name: anchorsByLine.get(heading.line)![0]!,
          }))
        : parsed.headings
            .map((heading, index) => ({ heading, index }))
            .filter(({ heading }) => heading.level >= 2)
            .map(({ heading, index }) => ({
              heading,
              index,
              name: heading.raw || `heading-${heading.line}`,
            }));
    for (const item of chosen) {
      const entry = makeEntry(parsed, item.index, item.name, "other");
      otherEntries.push(entry);
      const list = entriesByFile.get(parsed.path) ?? [];
      list.push(entry);
      entriesByFile.set(parsed.path, list);
    }
  }

  const signatureBlocksByFile = new Map<
    string,
    { block: FencedBlock; assigned: boolean }[]
  >();
  for (const item of signatureBlocks) {
    const list = signatureBlocksByFile.get(item.file) ?? [];
    list.push({ block: item.block, assigned: false });
    signatureBlocksByFile.set(item.file, list);
  }
  for (const entry of exportEntries) {
    const blocks = signatureBlocksByFile.get(entry.file) ?? [];
    for (const item of blocks) {
      if (
        item.block.startLine >= entry.bodyStartLine &&
        item.block.startLine <= entry.bodyEndLine
      ) {
        entry.signatureBlocks.push(item.block);
        item.assigned = true;
      }
    }
  }
  for (const [file, blocks] of signatureBlocksByFile) {
    for (const item of blocks) {
      if (!item.assigned) {
        errors.push(
          formatError(
            file,
            item.block.startLine,
            '"ts signature" block is only allowed inside a public-export reference entry',
          ),
        );
      }
    }
  }

  // Export coverage
  const exportEntriesByName = new Map<string, ReferenceEntry[]>();
  for (const entry of exportEntries) {
    if (!exportsIndex.names.has(entry.name)) {
      errors.push(
        formatError(
          entry.file,
          entry.line,
          `reference export entry "${entry.name}" is not a public export`,
        ),
      );
    }
    const list = exportEntriesByName.get(entry.name) ?? [];
    list.push(entry);
    exportEntriesByName.set(entry.name, list);
  }
  for (const name of [...exportsIndex.names].sort()) {
    const info = exportsIndex.byName.get(name)!;
    const entries = exportEntriesByName.get(name) ?? [];
    const expected = info.candidates.length;
    if (entries.length === 0) {
      const packages = info.candidates
        .map((candidate) => candidate.packageName)
        .join(", ");
      errors.push(
        formatError(
          "docs/reference",
          null,
          `missing reference entry for public export "${name}" (exported by ${packages})`,
        ),
      );
    } else if (entries.length !== expected) {
      errors.push(
        formatError(
          "docs/reference",
          null,
          `public export "${name}" has ${entries.length} reference entries, expected ${expected} (one per exporting package)`,
        ),
      );
    }
  }

  // Signature block count + validation preparation
  const pendingSignatureEntries: PendingSignatureEntry[] = [];
  const wrapperJobs: WrapperJob[] = [];
  let wrapperCounter = 0;
  let signaturesChecked = 0;
  for (const entry of exportEntries) {
    if (entry.signatureBlocks.length === 0) {
      errors.push(
        formatError(
          entry.file,
          entry.line,
          `reference entry "${entry.name}" must contain exactly one "ts signature" block (found 0)`,
        ),
      );
      continue;
    }
    if (entry.signatureBlocks.length > 1) {
      errors.push(
        formatError(
          entry.file,
          entry.line,
          `reference entry "${entry.name}" must contain exactly one "ts signature" block (found ${entry.signatureBlocks.length})`,
        ),
      );
      continue;
    }
    const block = entry.signatureBlocks[0]!;
    const exportInfo = exportsIndex.byName.get(entry.name);
    if (!exportInfo) continue;
    signaturesChecked++;
    const typeCandidates = exportInfo.candidates.filter(
      (candidate) => candidate.kind === "type",
    );
    const valueCandidates = exportInfo.candidates.filter(
      (candidate) => candidate.kind === "value",
    );
    let typePassed = false;
    let typeError: string | null = null;
    if (typeCandidates.length > 0) {
      for (const candidate of typeCandidates) {
        if (
          typeSignatureMatches(block.content, candidate.declarations)
            .matches
        ) {
          typePassed = true;
          break;
        }
      }
      if (!typePassed) {
        const candidate = typeCandidates[0]!;
        const expectedDeclaration = candidate.declarations[0] ?? "";
        const details = expectedDeclaration
          ? compareTokenDetails(block.content, expectedDeclaration)
          : null;
        typeError =
          expectedDeclaration === ""
            ? `signature for public export "${entry.name}" does not match ${candidate.packageName} (declaration not found)`
            : `signature for public export "${entry.name}" does not match ${candidate.packageName} (first difference at token ${details!.firstDifference}: expected "${details!.expectedToken}", got "${details!.actualToken}"). Expected declaration: ${truncate(expectedDeclaration)}`;
      }
    }
    const wrappers: WrapperJob[] = [];
    if (!typePassed && valueCandidates.length > 0) {
      for (const candidate of valueCandidates) {
        const built = buildValueWrappers(
          entry.name,
          candidate,
          block.content,
          exportsIndex,
        );
        for (const wrapper of built) {
          wrapperCounter++;
          const safeName = sanitizeName(entry.name);
          const safePkg = sanitizeName(candidate.packageName);
          const tempPath = `sig_${String(wrapperCounter).padStart(4, "0")}_${safeName}_${safePkg}.ts`;
          wrappers.push({ tempPath, wrapper, candidate });
          wrapperJobs.push({ tempPath, wrapper, candidate });
        }
      }
    }
    if (!typePassed && wrappers.length === 0) {
      if (typeError) {
        errors.push(formatError(entry.file, block.startLine, typeError));
      }
      continue;
    }
    if (!typePassed) {
      pendingSignatureEntries.push({
        entry,
        block,
        typePassed,
        typeError,
        wrappers,
      });
    }
  }

  // ---------------------------------------------------------------------
  // General link checking
  // ---------------------------------------------------------------------
  let internalLinksChecked = 0;
  for (const parsed of trackedParsed) {
    for (const link of parsed.links) {
      const resolution = resolveLinkDestination(
        REPO_ROOT,
        parsed.path,
        link.destination,
      );
      if (resolution.isExternal) continue;
      internalLinksChecked++;
      const targetAbs = resolution.targetAbs!;
      if (!fs.existsSync(targetAbs)) {
        errors.push(
          formatError(
            parsed.path,
            link.line,
            `broken link "${link.destination}": target does not exist`,
          ),
        );
        continue;
      }
      if (
        targetAbs.toLowerCase().endsWith(".md") &&
        resolution.fragment != null
      ) {
        const targetRel =
          resolution.targetRel ??
          path
            .relative(REPO_ROOT, targetAbs)
            .split(path.sep)
            .join("/");
        const targetParsed = getParsedForTarget(targetRel, targetAbs);
        const found =
          targetParsed.anchors.has(resolution.fragment) ||
          (resolution.rawFragment != null &&
            targetParsed.anchors.has(resolution.rawFragment));
        if (!found) {
          errors.push(
            formatError(
              parsed.path,
              link.line,
              `broken anchor in link "${link.destination}": "#${resolution.fragment}" not found in ${targetRel}`,
            ),
          );
        }
      }
    }
  }

  // ---------------------------------------------------------------------
  // Cross-link rules
  // ---------------------------------------------------------------------
  const resolveParsedLink = (
    sourceFile: string,
    link: MarkdownLink,
  ): LinkTargetResolution =>
    resolveLinkDestination(REPO_ROOT, sourceFile, link.destination);

  const linkTargetsLearnHeading = (
    sourceFile: string,
    link: MarkdownLink,
  ): boolean => {
    const resolution = resolveParsedLink(sourceFile, link);
    if (resolution.isExternal) return false;
    if (!resolution.targetAbs || !resolution.targetRel) return false;
    if (!isLearnPage(resolution.targetRel)) return false;
    if (!fs.existsSync(resolution.targetAbs)) return false;
    if (resolution.fragment == null) return false;
    const targetParsed = getParsedForTarget(
      resolution.targetRel,
      resolution.targetAbs,
    );
    const anchors = new Set(targetParsed.anchors);
    return (
      anchors.has(resolution.fragment) ||
      (resolution.rawFragment != null && anchors.has(resolution.rawFragment))
    );
  };

  // Guides must link to at least one Learn heading.
  for (const parsed of trackedParsed) {
    if (!isGuidePage(parsed.path)) continue;
    const hasLearnLink = parsed.links.some((link) =>
      linkTargetsLearnHeading(parsed.path, link),
    );
    if (!hasLearnLink) {
      errors.push(
        formatError(
          parsed.path,
          1,
          "guide must link to at least one docs/learn/ page heading anchor",
        ),
      );
    }
  }

  // Every Reference entry must link to at least one Learn heading.
  for (const entry of [...exportEntries, ...otherEntries]) {
    const parsed = parsedByPath.get(entry.file);
    if (!parsed) continue;
    const bodyLinks = parsed.links.filter(
      (link) =>
        link.line >= entry.bodyStartLine &&
        link.line <= entry.bodyEndLine,
    );
    const hasLearnLink = bodyLinks.some((link) =>
      linkTargetsLearnHeading(entry.file, link),
    );
    if (!hasLearnLink) {
      errors.push(
        formatError(
          entry.file,
          entry.line,
          `reference entry "${entry.name}" must link to at least one docs/learn/ page heading anchor`,
        ),
      );
    }
  }

  // Export mentions in Learn, Guides and Quick starts.
  for (const parsed of trackedParsed) {
    if (!isExportMentionPage(parsed.path)) continue;
    for (const span of parsed.inlineCode) {
      const tokens = span.content.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? [];
      const publicNames = [
        ...new Set(tokens.filter((token) => exportsIndex.names.has(token))),
      ];
      if (publicNames.length === 0) continue;
      if (publicNames.length > 1) {
        errors.push(
          formatError(
            parsed.path,
            span.line,
            `inline code span mentions multiple public exports (${publicNames.join(", ")}); link each export separately`,
          ),
        );
        continue;
      }
      const name = publicNames[0]!;
      const link = parsed.links.find(
        (candidate) =>
          candidate.start <= span.start && span.end <= candidate.end,
      );
      if (!link) {
        errors.push(
          formatError(
            parsed.path,
            span.line,
            `inline code mention of public export "${name}" must be a Markdown link to its reference entry`,
          ),
        );
        continue;
      }
      const resolution = resolveParsedLink(parsed.path, link);
      if (
        resolution.isExternal ||
        !resolution.targetAbs ||
        !resolution.targetRel ||
        !isReferenceEntryPage(resolution.targetRel)
      ) {
        errors.push(
          formatError(
            parsed.path,
            span.line,
            `link for public export "${name}" must target a reference entry page, got "${link.destination}"`,
          ),
        );
        continue;
      }
      if (resolution.fragment !== name) {
        errors.push(
          formatError(
            parsed.path,
            span.line,
            `link for public export "${name}" must use fragment "#${name}", got "${link.destination}"`,
          ),
        );
        continue;
      }
      const targetEntries = entriesByFile.get(resolution.targetRel) ?? [];
      if (!targetEntries.some((entry) => entry.name === name)) {
        errors.push(
          formatError(
            parsed.path,
            span.line,
            `link for public export "${name}" points to ${resolution.targetRel}#${name}, which has no entry for "${name}"`,
          ),
        );
      }
    }
  }

  // ---------------------------------------------------------------------
  // Examples and value-signature compilation in one TypeScript program
  // ---------------------------------------------------------------------
  let examplesChecked = 0;
  let exportsCovered = 0;
  for (const name of exportsIndex.names) {
    const expected = exportsIndex.byName.get(name)!.candidates.length;
    if ((exportEntriesByName.get(name)?.length ?? 0) === expected) {
      exportsCovered++;
    }
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-docs-"));
  try {
    const tempFileMap = new Map<string, TempFileMap>();
    const exampleJobs: ExampleJob[] = [];
    let exampleCounter = 0;
    for (const item of exampleBlocks) {
      exampleCounter++;
      const safe = sanitizeName(item.file);
      const tempName = `ex_${String(exampleCounter).padStart(4, "0")}_${safe}_${item.block.startLine}.ts`;
      const tempPath = path.join(tempDir, tempName);
      fs.writeFileSync(tempPath, item.block.content, "utf8");
      tempFileMap.set(path.normalize(tempPath), {
        kind: "example",
        originFile: item.file,
        block: item.block,
      });
      exampleJobs.push({
        file: item.file,
        block: item.block,
        tempPath,
      });
    }
    for (const job of wrapperJobs) {
      const tempPath = path.join(tempDir, job.tempPath);
      fs.writeFileSync(tempPath, job.wrapper.content, "utf8");
      const pending = pendingSignatureEntries.find((entry) =>
        entry.wrappers.some((wrapper) => wrapper.tempPath === job.tempPath),
      );
      tempFileMap.set(path.normalize(tempPath), {
        kind: "signature",
        originFile: pending?.entry.file ?? "",
        block: pending?.block ?? {
          info: "ts signature",
          startLine: 1,
          endLine: 1,
          contentStartLine: 1,
          content: "",
          indent: 0,
        },
        entry: pending?.entry,
        wrapper: job.wrapper,
        candidate: job.candidate,
      });
    }

    examplesChecked = exampleBlocks.length;
    const rootNames = [...tempFileMap.keys()];
    if (rootNames.length > 0) {
      const options = createDocCompilerOptions(REPO_ROOT);
      const program = ts.createProgram(rootNames, options);
      const optionDiagnostics = [
        ...program.getOptionsDiagnostics(),
        ...program.getGlobalDiagnostics(),
      ];
      for (const diagnostic of optionDiagnostics) {
        errors.push(
          formatError(
            "tsconfig.json",
            null,
            `TypeScript configuration error: TS${diagnostic.code}: ${flattenDiagnostic(diagnostic)}`,
          ),
        );
      }
      const diagnosticsByFile = new Map<string, ts.Diagnostic[]>();
      for (const tempPath of rootNames) {
        const sourceFile = program.getSourceFile(tempPath);
        if (!sourceFile) {
          errors.push(
            formatError(tempPath, null, "temporary check file was not loaded"),
          );
          continue;
        }
        const diagnostics = [
          ...program.getSyntacticDiagnostics(sourceFile),
          ...program.getSemanticDiagnostics(sourceFile),
        ];
        // Dedupe repeated diagnostics for the same span/code.
        const seen = new Set<string>();
        const unique = diagnostics.filter((diagnostic) => {
          const key = `${diagnostic.code}:${diagnostic.start ?? -1}:${flattenDiagnostic(diagnostic)}`;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        diagnosticsByFile.set(path.normalize(tempPath), unique);
      }

      const mapDiagnosticLocation = (
        map: TempFileMap,
        diagnostic: ts.Diagnostic,
      ): number => {
        const sourceFile = diagnostic.file;
        const position =
          sourceFile && diagnostic.start != null
            ? sourceFile.getLineAndCharacterOfPosition(diagnostic.start)
            : { line: 0, character: 0 };
        const line1 = position.line + 1;
        if (map.kind === "example") {
          const contentLines = map.block.content.split("\n").length;
          if (map.block.content.length === 0) return map.block.startLine;
          if (line1 >= 1 && line1 <= contentLines) {
            return map.block.contentStartLine + line1 - 1;
          }
          return map.block.startLine;
        }
        const wrapper = map.wrapper!;
        if (
          line1 >= wrapper.bodyStartLine &&
          line1 < wrapper.bodyStartLine + wrapper.blockLineCount
        ) {
          const blockLine = line1 - wrapper.bodyStartLine + 1;
          return map.block.contentStartLine + blockLine - 1;
        }
        return map.block.startLine;
      };

      for (const item of exampleJobs) {
        const tempPath = path.normalize(path.join(tempDir, path.basename(item.tempPath)));
        const map = tempFileMap.get(tempPath)!;
        const diagnostics = diagnosticsByFile.get(tempPath) ?? [];
        for (const diagnostic of diagnostics) {
          const line = mapDiagnosticLocation(map, diagnostic);
          errors.push(
            formatError(
              item.file,
              line,
              `TS${diagnostic.code}: ${flattenDiagnostic(diagnostic)}`,
            ),
          );
        }
      }

      for (const pending of pendingSignatureEntries) {
        const candidateResults = pending.wrappers.map((wrapperJob) => {
          const tempPath = path.join(tempDir, wrapperJob.tempPath);
          const map = tempFileMap.get(path.normalize(tempPath))!;
          const diagnostics =
            diagnosticsByFile.get(path.normalize(tempPath)) ?? [];
          const first = diagnostics[0];
          return {
            wrapperJob,
            diagnostics,
            first,
            map,
            line: first ? mapDiagnosticLocation(map, first) : pending.block.startLine,
          };
        });
        const passing = candidateResults.find(
          (result) => result.diagnostics.length === 0,
        );
        if (passing) continue;
        const best = [...candidateResults].sort(
          (left, right) =>
            left.diagnostics.length - right.diagnostics.length,
        )[0];
        if (!best) {
          errors.push(
            formatError(
              pending.entry.file,
              pending.block.startLine,
              pending.typeError ??
                `signature for public export "${pending.entry.name}" could not be validated`,
            ),
          );
          continue;
        }
        const message = best.first
          ? `signature for public export "${pending.entry.name}" does not match ${best.wrapperJob.candidate.packageName}: TS${best.first.code}: ${flattenDiagnostic(best.first)}${best.diagnostics.length > 1 ? ` (and ${best.diagnostics.length - 1} more diagnostic(s))` : ""}`
          : pending.typeError ??
            `signature for public export "${pending.entry.name}" does not match ${best.wrapperJob.candidate.packageName}`;
        errors.push(
          formatError(
            pending.entry.file,
            best.diagnostics.length > 0
              ? best.line
              : pending.block.startLine,
            message,
          ),
        );
      }
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    console.error(`docs:check failed: ${errors.length} error(s)`);
    process.exit(1);
  }

  console.log("docs:check passed");
  console.log(`  tracked markdown files: ${trackedParsed.length}`);
  console.log(`  example blocks checked: ${examplesChecked}`);
  console.log(
    `  signature entries checked: ${signaturesChecked} (exports covered: ${exportsCovered}/${exportsIndex.names.size})`,
  );
  console.log(`  internal links checked: ${internalLinksChecked}`);
  console.log(`  URLs: ${urlList.sorted.length}`);
}

main();
