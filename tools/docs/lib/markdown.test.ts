import { describe, expect, test } from "bun:test";
import {
  parseMarkdown,
  slugifyHeading,
} from "../lib/markdown";

describe("slugifyHeading", () => {
  test("lowercases Unicode and keeps letters, numbers, underscore and hyphen", () => {
    expect(slugifyHeading("Implementação por etapas")).toBe(
      "implementação-por-etapas",
    );
    expect(slugifyHeading("Foo_bar-baz 2")).toBe("foo_bar-baz-2");
  });

  test("strips Markdown and HTML formatting before slugging", () => {
    expect(slugifyHeading("Hello, **World**!")).toBe("hello-world");
    expect(slugifyHeading("[Link](https://example.com) text")).toBe(
      "link-text",
    );
    expect(slugifyHeading("<span>Tag</span> and `code`")).toBe(
      "tag-and-code",
    );
  });

  test("removes punctuation except hyphen and underscore", () => {
    expect(slugifyHeading("Foo & Bar (baz)")).toBe("foo--bar-baz");
    expect(slugifyHeading("A: B/C?")).toBe("a-bc");
  });
});

describe("parseMarkdown", () => {
  test("parses headings, duplicate slugs, explicit anchors and fences", () => {
    const parsed = parseMarkdown(
      "docs/test.md",
      [
        "# Title",
        "",
        "## Same",
        "## Same",
        "",
        "### <a id=\"ExportName\"></a>ExportName",
        "",
        "Text <a name='legacy-anchor'></a>.",
        "",
        "```ts",
        "const x = 1;",
        "```",
        "",
        "  ```sh",
        "  echo hi",
        "  ```",
        "",
        "```",
        "## Not a heading",
        "```",
      ].join("\n"),
    );
    expect(parsed.headings.map((heading) => heading.slug)).toEqual([
      "title",
      "same",
      "same-1",
      "exportname",
    ]);
    expect(parsed.headingAnchors).toEqual([
      "title",
      "same",
      "same-1",
      "exportname",
    ]);
    expect(parsed.explicitAnchors.map((anchor) => anchor.id)).toEqual([
      "ExportName",
      "legacy-anchor",
    ]);
    expect(parsed.anchors.has("ExportName")).toBe(true);
    expect(parsed.anchors.has("legacy-anchor")).toBe(true);
    expect(parsed.blocks.map((block) => [block.info, block.startLine, block.endLine])).toEqual([
      ["ts", 10, 12],
      ["sh", 14, 16],
      ["", 18, 20],
    ]);
    expect(parsed.blocks[1]!.content).toBe("echo hi");
  });

  test("parses inline links, images, titles and angle destinations", () => {
    const parsed = parseMarkdown(
      "docs/test.md",
      [
        "[doc](other.md#section \"Title\")",
        "[angle](<my file.md> 'Single')",
        "![img](image.png)",
        "`[not](a-link.md)`",
        "```md",
        "[also not](a-link.md)",
        "```",
        "[parens](foo(1).md)",
        "escaped \\[not](link.md)",
      ].join("\n"),
    );
    expect(parsed.links.map((link) => [link.destination, link.line, link.isImage])).toEqual([
      ["other.md#section", 1, false],
      ["my file.md", 2, false],
      ["image.png", 3, true],
      ["foo(1).md", 8, false],
    ]);
  });

  test("parses reference-style links and ignores definitions as links", () => {
    const parsed = parseMarkdown(
      "docs/test.md",
      [
        "[text][ref] and [collapsed][] and [shortcut]",
        "[ref]: other.md#section \"Title\"",
        "[collapsed]: <my file.md>",
        "[shortcut]: third.md",
      ].join("\n"),
    );
    expect(parsed.links.map((link) => link.destination)).toEqual([
      "other.md#section",
      "my file.md",
      "third.md",
    ]);
  });

  test("ignores headings and anchors inside code blocks", () => {
    const parsed = parseMarkdown(
      "docs/test.md",
      [
        "```md",
        "# Hidden",
        "<a id=\"Hidden\"></a>",
        "```",
        "# Visible",
      ].join("\n"),
    );
    expect(parsed.headings.map((heading) => heading.raw)).toEqual([
      "Visible",
    ]);
    expect(parsed.anchors.has("hidden")).toBe(false);
    expect(parsed.anchors.has("Hidden")).toBe(false);
  });

  test("extracts inline code spans and links around them", () => {
    const parsed = parseMarkdown(
      "docs/test.md",
      "[`RunStatus`](ref.md#RunStatus) and ``x ` y`` and `unlinked`",
    );
    expect(parsed.inlineCode.map((span) => span.content)).toEqual([
      "RunStatus",
      "x ` y",
      "unlinked",
    ]);
    const link = parsed.links[0]!;
    const span = parsed.inlineCode[0]!;
    expect(link.start <= span.start && span.end <= link.end).toBe(true);
    const unlinked = parsed.inlineCode[2]!;
    expect(parsed.links.some((item) => item.start <= unlinked.start && unlinked.end <= item.end)).toBe(false);
  });
});
