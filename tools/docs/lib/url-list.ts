import type { ParsedMarkdown } from "./markdown";

export interface UrlList {
  sorted: string[];
  set: Set<string>;
  pages: Set<string>;
  anchors: Set<string>;
}

export function buildUrlList(files: ParsedMarkdown[]): UrlList {
  const set = new Set<string>();
  const pages = new Set<string>();
  const anchors = new Set<string>();
  for (const file of files) {
    set.add(file.path);
    pages.add(file.path);
    for (const anchor of file.anchors) {
      const url = `${file.path}#${anchor}`;
      set.add(url);
      anchors.add(url);
    }
  }
  const sorted = [...set].sort();
  return { sorted, set, pages, anchors };
}

export function serializeUrlList(sorted: string[]): string {
  return sorted.length > 0 ? `${sorted.join("\n")}\n` : "";
}

export function parseUrlList(content: string): string[] {
  return content
    .split(/\r?\n/)
    .filter((line) => line.length > 0);
}
