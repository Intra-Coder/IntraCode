export interface FencedBlock {
  /** Trimmed info string after the opening fence. */
  info: string;
  /** 1-based line of the opening fence. */
  startLine: number;
  /** 1-based line of the closing fence, or the last line when unclosed. */
  endLine: number;
  /** 1-based line of the first content line. */
  contentStartLine: number;
  /** Content with the fence's indentation removed, lines joined by "\n". */
  content: string;
  indent: number;
}

export interface Heading {
  level: number;
  raw: string;
  slug: string;
  line: number;
  offset: number;
}

export interface ExplicitAnchor {
  id: string;
  line: number;
  offset: number;
}

export interface InlineCodeSpan {
  content: string;
  line: number;
  start: number;
  end: number;
  contentStart: number;
  contentEnd: number;
}

export interface MarkdownLink {
  destination: string;
  text: string;
  line: number;
  start: number;
  end: number;
  textStart: number;
  textEnd: number;
  isImage: boolean;
}

export interface ParsedMarkdown {
  path: string;
  content: string;
  lines: string[];
  blocks: FencedBlock[];
  headings: Heading[];
  /** Heading slugs in order (empty slugs omitted). */
  headingAnchors: string[];
  explicitAnchors: ExplicitAnchor[];
  /** All anchors in the file: heading slugs plus explicit HTML anchors. */
  anchors: Set<string>;
  links: MarkdownLink[];
  inlineCode: InlineCodeSpan[];
}

function normalizeNewlines(content: string): string {
  return content.replace(/\r\n?/g, "\n");
}

function computeLineStarts(text: string): number[] {
  const starts = [0];
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\n") starts.push(i + 1);
  }
  return starts;
}

function lineAtOffset(lineStarts: number[], offset: number): number {
  let low = 0;
  let high = lineStarts.length - 1;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (lineStarts[mid]! <= offset) low = mid;
    else high = mid - 1;
  }
  return low + 1;
}

function maskCharRange(chars: string[], text: string, start: number, end: number) {
  for (let i = start; i < end && i < text.length; i++) {
    if (text[i] !== "\n") chars[i] = " ";
  }
}

function headingToPlainText(raw: string): string {
  let text = raw;
  text = text.replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1");
  text = text.replace(/\[([^\]]*)\]\[[^\]]*\]/g, "$1");
  text = text.replace(/<[^>]*>/g, "");
  text = text.replace(/`/g, "");
  text = text
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
  return text;
}

export function slugifyHeading(raw: string): string {
  const text = headingToPlainText(raw).trim().toLowerCase();
  if (!text) return "";
  return text
    .replace(/\s/g, "-")
    .replace(/[^\p{L}\p{N}\p{M}_-]/gu, "");
}

function parseFenceBlocks(lines: string[]): {
  blocks: FencedBlock[];
  fenceMaskedLines: string[];
  fenceLines: Set<number>;
} {
  const blocks: FencedBlock[] = [];
  const fenceMaskedLines = [...lines];
  const fenceLines = new Set<number>();
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    const open = /^( {0,3})(`{3,}|~{3,})(.*)$/.exec(line);
    if (!open) {
      i++;
      continue;
    }
    const indent = open[1]!.length;
    const fence = open[2]!;
    const fenceChar = fence[0]!;
    const fenceLength = fence.length;
    const info = open[3]!.trim();
    // Backtick fences cannot contain a backtick in the info string (CommonMark).
    if (fenceChar === "`" && info.includes("`")) {
      i++;
      continue;
    }
    const startLine = i + 1;
    const contentLines: string[] = [];
    i++;
    let endLine = lines.length;
    let closed = false;
    while (i < lines.length) {
      const candidate = lines[i]!;
      const close = /^( {0,3})(`{3,}|~{3,})[ \t]*$/.exec(candidate);
      if (
        close &&
        close[2]![0] === fenceChar &&
        close[2]!.length >= fenceLength
      ) {
        endLine = i + 1;
        closed = true;
        i++;
        break;
      }
      let remove = 0;
      while (remove < indent && candidate[remove] === " ") remove++;
      contentLines.push(candidate.slice(remove));
      i++;
    }
    if (!closed) endLine = lines.length;
    for (let lineNo = startLine; lineNo <= endLine; lineNo++) {
      fenceLines.add(lineNo);
      const index = lineNo - 1;
      if (index >= 0 && index < fenceMaskedLines.length) {
        fenceMaskedLines[index] = " ".repeat(fenceMaskedLines[index]!.length);
      }
    }
    blocks.push({
      info,
      startLine,
      endLine,
      contentStartLine: startLine + 1,
      content: contentLines.join("\n"),
      indent,
    });
  }
  return { blocks, fenceMaskedLines, fenceLines };
}

function scanInlineCode(
  text: string,
  lineStarts: number[],
): InlineCodeSpan[] {
  const spans: InlineCodeSpan[] = [];
  let i = 0;
  while (i < text.length) {
    if (text[i] === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (text[i] !== "`") {
      i++;
      continue;
    }
    let runLength = 0;
    while (text[i + runLength] === "`") runLength++;
    let j = i + runLength;
    let closing = -1;
    while (j < text.length) {
      if (text[j] === "`") {
        let closeRun = 0;
        while (text[j + closeRun] === "`") closeRun++;
        if (closeRun === runLength) {
          closing = j;
          break;
        }
        j += closeRun;
        continue;
      }
      j++;
    }
    if (closing < 0) {
      i += runLength;
      continue;
    }
    const contentStart = i + runLength;
    const contentEnd = closing;
    let content = text.slice(contentStart, contentEnd).replace(/\n/g, " ");
    if (
      content.length >= 2 &&
      content.startsWith(" ") &&
      content.endsWith(" ") &&
      /[^ ]/.test(content)
    ) {
      content = content.slice(1, -1);
    }
    spans.push({
      content,
      line: lineAtOffset(lineStarts, i),
      start: i,
      end: closing + runLength,
      contentStart,
      contentEnd,
    });
    i = closing + runLength;
  }
  return spans;
}

function unescapeDestination(destination: string): string {
  return destination.replace(/\\([\\`*{}[\]()#+\-.!_>~|"'])/g, "$1");
}

function findClosingBracket(text: string, open: number): number {
  let depth = 1;
  let i = open + 1;
  while (i < text.length) {
    const ch = text[i]!;
    if (ch === "\\" && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (ch === "[") {
      depth++;
      i++;
      continue;
    }
    if (ch === "]") {
      depth--;
      if (depth === 0) return i;
      i++;
      continue;
    }
    i++;
  }
  return -1;
}

function parseInlineDestination(
  text: string,
  openParen: number,
): { destination: string; end: number } | null {
  const len = text.length;
  let i = openParen + 1;
  const skipWs = () => {
    while (i < len && /[ \t\n\r]/.test(text[i]!)) i++;
  };
  skipWs();
  if (i > len) return null;
  let destination = "";
  if (text[i] === "<") {
    let j = i + 1;
    while (j < len) {
      const ch = text[j]!;
      if (ch === "\\" && j + 1 < len) {
        j += 2;
        continue;
      }
      if (ch === ">") break;
      if (ch === "\n") return null;
      j++;
    }
    if (text[j] !== ">") return null;
    destination = text.slice(i + 1, j);
    i = j + 1;
  } else {
    const start = i;
    let depth = 0;
    while (i < len) {
      const ch = text[i]!;
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === "(") {
        depth++;
        i++;
        continue;
      }
      if (ch === ")") {
        if (depth === 0) break;
        depth--;
        i++;
        continue;
      }
      if (/[ \t\n\r]/.test(ch)) break;
      i++;
    }
    destination = text.slice(start, i);
  }
  const wsStart = i;
  skipWs();
  if (i > wsStart && (text[i] === '"' || text[i] === "'" || text[i] === "(")) {
    const opener = text[i]!;
    const closer = opener === "(" ? ")" : opener;
    i++;
    let closed = false;
    while (i < len) {
      const ch = text[i]!;
      if (ch === "\\" && i + 1 < len) {
        i += 2;
        continue;
      }
      if (ch === closer) {
        i++;
        closed = true;
        break;
      }
      i++;
    }
    if (!closed) return null;
    skipWs();
  }
  if (text[i] !== ")") return null;
  return { destination: unescapeDestination(destination), end: i + 1 };
}

function normalizeReferenceLabel(label: string): string {
  return label.replace(/\s+/g, " ").trim().toLowerCase();
}

function parseReferenceDefinitions(
  codeMaskedText: string,
): { definitions: Map<string, string>; definitionLines: Set<number> } {
  const definitions = new Map<string, string>();
  const definitionLines = new Set<number>();
  const lines = codeMaskedText.split("\n");
  for (let lineIndex = 0; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex]!;
    const match = /^ {0,3}\[([^\]]+)\]:[ \t]*(.*)$/.exec(line);
    if (!match) continue;
    const label = normalizeReferenceLabel(match[1]!);
    if (!label || definitions.has(label)) continue;
    const rest = match[2]!.trim();
    let destination = "";
    if (rest.startsWith("<")) {
      const end = rest.indexOf(">");
      if (end < 0) continue;
      destination = rest.slice(1, end);
    } else {
      const token = /^(\S+)/.exec(rest);
      if (!token) continue;
      destination = token[1]!;
    }
    definitions.set(label, unescapeDestination(destination));
    definitionLines.add(lineIndex);
  }
  return { definitions, definitionLines };
}

function parseLinks(
  codeMaskedText: string,
  lineStarts: number[],
): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  const { definitions, definitionLines } =
    parseReferenceDefinitions(codeMaskedText);
  const lines = codeMaskedText.split("\n");
  const scanLines = lines.map((line, index) =>
    definitionLines.has(index) ? " ".repeat(line.length) : line,
  );
  const scanText = scanLines.join("\n");
  const len = scanText.length;
  let i = 0;
  while (i < len) {
    const ch = scanText[i]!;
    if (ch === "\\" && i + 1 < len) {
      i += 2;
      continue;
    }
    const isImage = ch === "!" && scanText[i + 1] === "[";
    const bracketPos = ch === "[" ? i : isImage ? i + 1 : -1;
    if (bracketPos >= 0 && scanText[bracketPos] === "[") {
      const close = findClosingBracket(scanText, bracketPos);
      if (close >= 0) {
        if (scanText[close + 1] === "(") {
          const parsed = parseInlineDestination(scanText, close + 1);
          if (parsed) {
            links.push({
              destination: parsed.destination,
              text: scanText.slice(bracketPos + 1, close),
              line: lineAtOffset(lineStarts, i),
              start: i,
              end: parsed.end,
              textStart: bracketPos + 1,
              textEnd: close,
              isImage,
            });
            i = parsed.end;
            continue;
          }
        } else if (scanText[close + 1] === "[") {
          const refClose = findClosingBracket(scanText, close + 1);
          if (refClose >= 0) {
            const textLabel = scanText.slice(bracketPos + 1, close);
            const explicitLabel = scanText.slice(close + 2, refClose);
            const label = normalizeReferenceLabel(
              explicitLabel || textLabel,
            );
            const destination = definitions.get(label);
            if (destination != null) {
              links.push({
                destination,
                text: textLabel,
                line: lineAtOffset(lineStarts, i),
                start: i,
                end: refClose + 1,
                textStart: bracketPos + 1,
                textEnd: close,
                isImage,
              });
              i = refClose + 1;
              continue;
            }
          }
        } else {
          const textLabel = scanText.slice(bracketPos + 1, close);
          const label = normalizeReferenceLabel(textLabel);
          const destination = definitions.get(label);
          if (destination != null) {
            links.push({
              destination,
              text: textLabel,
              line: lineAtOffset(lineStarts, i),
              start: i,
              end: close + 1,
              textStart: bracketPos + 1,
              textEnd: close,
              isImage,
            });
            i = close + 1;
            continue;
          }
        }
      }
      i++;
      continue;
    }
    i++;
  }
  return links;
}

export function parseMarkdown(path: string, rawContent: string): ParsedMarkdown {
  const content = normalizeNewlines(rawContent);
  const lines = content.split("\n");
  const lineStarts = computeLineStarts(content);
  const { blocks, fenceMaskedLines, fenceLines } =
    parseFenceBlocks(lines);
  const fenceMasked = fenceMaskedLines.join("\n");

  const headings: Heading[] = [];
  const headingAnchors: string[] = [];
  const slugCounts = new Map<string, number>();
  const usedSlugs = new Set<string>();
  for (let index = 0; index < fenceMaskedLines.length; index++) {
    const line = fenceMaskedLines[index]!;
    const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!match) continue;
    let raw = (match[2] ?? "").trim();
    raw = raw.replace(/[ \t]+#+[ \t]*$/, "").trimEnd();
    let slug = slugifyHeading(raw);
    if (slug) {
      let count = slugCounts.get(slug) ?? 0;
      let candidate = count === 0 ? slug : `${slug}-${count}`;
      while (usedSlugs.has(candidate)) {
        count++;
        candidate = `${slug}-${count}`;
      }
      slugCounts.set(slug, count + 1);
      usedSlugs.add(candidate);
      slug = candidate;
      headingAnchors.push(slug);
    }
    headings.push({
      level: match[1]!.length,
      raw,
      slug,
      line: index + 1,
      offset: lineStarts[index] ?? 0,
    });
  }

  const explicitAnchors: ExplicitAnchor[] = [];
  for (let index = 0; index < lines.length; index++) {
    if (fenceLines.has(index + 1)) continue;
    const line = lines[index]!;
    const tagRegex = /<a\b([^>]*)>/gi;
    let tagMatch: RegExpExecArray | null;
    while ((tagMatch = tagRegex.exec(line)) !== null) {
      const attrs = tagMatch[1]!;
      const attrRegex =
        /(?:^|\s)(?:id|name)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
      const idsInTag = new Set<string>();
      let attrMatch: RegExpExecArray | null;
      while ((attrMatch = attrRegex.exec(attrs)) !== null) {
        const id = attrMatch[1] ?? attrMatch[2] ?? attrMatch[3] ?? "";
        if (id && !idsInTag.has(id)) {
          idsInTag.add(id);
          explicitAnchors.push({
            id,
            line: index + 1,
            offset: (lineStarts[index] ?? 0) + tagMatch.index,
          });
        }
      }
    }
  }

  const inlineCode = scanInlineCode(fenceMasked, lineStarts);
  const codeMaskedChars = [...fenceMasked];
  for (const span of inlineCode) {
    maskCharRange(codeMaskedChars, fenceMasked, span.start, span.end);
  }
  const codeMaskedText = codeMaskedChars.join("");
  const links = parseLinks(codeMaskedText, lineStarts);

  const anchors = new Set<string>();
  for (const slug of headingAnchors) anchors.add(slug);
  for (const anchor of explicitAnchors) anchors.add(anchor.id);

  return {
    path,
    content,
    lines,
    blocks,
    headings,
    headingAnchors,
    explicitAnchors,
    anchors,
    links,
    inlineCode,
  };
}
