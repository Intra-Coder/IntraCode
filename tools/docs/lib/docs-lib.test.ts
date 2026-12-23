import { describe, expect, test } from "bun:test";
import {
  buildValueWrappers,
  compareTokenSequences,
  tokenizeSignature,
  typeSignatureMatches,
  type ExportsIndex,
} from "../lib/exports";
import {
  isExternalDestination,
  resolveLinkDestination,
} from "../lib/links";
import { parseMarkdown } from "../lib/markdown";
import {
  parseRedirects,
  validateRedirectTargets,
} from "../lib/redirects";
import {
  buildUrlList,
  parseUrlList,
  serializeUrlList,
} from "../lib/url-list";

describe("links", () => {
  test("classifies external destinations", () => {
    expect(isExternalDestination("https://example.com")).toBe(true);
    expect(isExternalDestination("mailto:a@b.c")).toBe(true);
    expect(isExternalDestination("//cdn.example.com/x")).toBe(true);
    expect(isExternalDestination("../docs/a.md#x")).toBe(false);
  });

  test("resolves relative, root-relative and fragment-only links", () => {
    const relative = resolveLinkDestination(
      "/repo",
      "docs/guides/use.md",
      "../learn/intro.md#My%20Heading",
    );
    expect(relative.targetRel).toBe("docs/learn/intro.md");
    expect(relative.fragment).toBe("My Heading");
    const root = resolveLinkDestination(
      "/repo",
      "README.md",
      "/docs/reference/core.md#RunStatus",
    );
    expect(root.targetRel).toBe("docs/reference/core.md");
    expect(root.fragment).toBe("RunStatus");
    const local = resolveLinkDestination(
      "/repo",
      "docs/learn/a.md",
      "#Concept",
    );
    expect(local.targetRel).toBe("docs/learn/a.md");
    expect(local.fragment).toBe("Concept");
  });
});

describe("url list and redirects", () => {
  test("builds a sorted deduplicated URL list with trailing newline", () => {
    const a = parseMarkdown("docs/a.md", "# B\n# A\n<a id=\"X\"></a>");
    const b = parseMarkdown("README.md", "# Home");
    const list = buildUrlList([a, b]);
    expect(list.sorted).toEqual([
      "README.md",
      "README.md#home",
      "docs/a.md",
      "docs/a.md#X",
      "docs/a.md#a",
      "docs/a.md#b",
    ]);
    const content = serializeUrlList(list.sorted);
    expect(content.endsWith("\n")).toBe(true);
    expect(parseUrlList(content)).toEqual(list.sorted);
  });

  test("validates redirect JSON shape and targets", () => {
    expect(parseRedirects("{").errors.length).toBeGreaterThan(0);
    expect(parseRedirects('{"pages": [], "anchors": {}}').value).toBeNull();
    expect(
      parseRedirects('{"pages": {"a": 1}, "anchors": {}}').value,
    ).toBeNull();
    const parsed = parseRedirects(
      JSON.stringify({
        pages: { "old.md": "new.md", "keep.md": "new.md" },
        anchors: { "old.md#old": "new.md#new" },
      }),
    );
    expect(parsed.errors).toEqual([]);
    const urls = new Set(["new.md", "new.md#new", "keep.md"]);
    expect(
      validateRedirectTargets(
        { pages: { "old.md": "new.md" }, anchors: { "old.md#old": "new.md#new" } },
        urls,
      ),
    ).toEqual([]);
    expect(
      validateRedirectTargets(
        { pages: { "old.md": "missing.md" }, anchors: { "old.md#old": "new.md" } },
        urls,
      ).length,
    ).toBe(2);
  });
});

describe("signature tokenization and wrappers", () => {
  test("ignores comments, whitespace, leading export/declare and trailing semicolons", () => {
    const actual = tokenizeSignature(
      "export interface Foo {\n  // comment\n  a: string;\n};",
    );
    const documented = tokenizeSignature(
      "declare interface Foo { a: string; } // end",
    );
    expect(compareTokenSequences(documented, actual).equal).toBe(true);
    expect(
      compareTokenSequences(
        tokenizeSignature("type Foo = string;"),
        tokenizeSignature("export type Foo = number;"),
      ).equal,
    ).toBe(false);
  });

  test("validates type aliases and interface declarations", () => {
    const declaration = "export type Status = \"a\" | \"b\";";
    expect(typeSignatureMatches("type Status = \"a\" | \"b\"", [declaration]).matches).toBe(true);
    expect(typeSignatureMatches("export type Status = \"a\";", [declaration]).matches).toBe(false);
  });

  test("builds value wrappers with referenced public imports and class instance check", () => {
    const index: ExportsIndex = {
      byName: new Map([
        ["Mod", { name: "Mod", candidates: [{ packageName: "@scope/pkg", packageEntry: "index.ts", kind: "value" as const, declarations: [], isClass: false }] }],
        ["Foo", { name: "Foo", candidates: [{ packageName: "@scope/pkg", packageEntry: "index.ts", kind: "value" as const, declarations: [], isClass: false }] }],
        ["Ref", { name: "Ref", candidates: [{ packageName: "@scope/other", packageEntry: "index.ts", kind: "type" as const, declarations: [], isClass: false }] }],
      ]),
      names: new Set(["Mod", "Foo", "Ref"]),
    };
    const candidate = index.byName.get("Mod")!.candidates[0]!;
    const wrappers = buildValueWrappers(
      "Mod",
      candidate,
      "export declare class Mod { value: Ref; }",
      index,
    );
    expect(wrappers).toHaveLength(1);
    const wrapper = wrappers[0]!;
    expect(wrapper.importLines).toContain(
      "import type { Ref } from \"@scope/other\";",
    );
    expect(wrapper.content).toContain("const __val: __Eq<typeof Mod, typeof __Pkg.Mod> = true;");
    expect(wrapper.content).toContain("const __typ: __Eq<Mod, __Pkg.Mod> = true;");
    expect(wrapper.bodyStartLine).toBe(wrapper.importLines.length + 1);
  });
});
