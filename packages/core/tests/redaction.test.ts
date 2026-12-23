import { describe, expect, test } from "bun:test";
import { containsSensitiveText, redactSensitiveText } from "../index";

describe("secret redaction", () => {
  test("redacts known credentials and secret patterns without leaking values", () => {
    const known = "fixture-secret-token";
    const text = [
      `error with ${known} inside`,
      "Authorization: Bearer abcdefghijklmnop1234",
      "API_KEY=supersecretvalue123456",
      "sk-abcdefghijklmnopqrstuvwx",
      "https://user:password@example.invalid/repo",
    ].join("\n");

    const redacted = redactSensitiveText(text, [known]);

    expect(redacted).not.toContain(known);
    expect(redacted).not.toContain("abcdefghijklmnop1234");
    expect(redacted).not.toContain("supersecretvalue123456");
    expect(redacted).not.toContain("sk-abcdefghijklmnopqrstuvwx");
    expect(redacted).not.toContain("user:password");
    expect(redacted).toContain("[redacted]");
    expect(containsSensitiveText(text, [known])).toBe(true);
  });

  test("redacts provider tokens by their published prefixes", () => {
    const body = "a1B2".repeat(10);
    for (const token of [
      ...["ghp", "gho", "ghu", "ghs", "ghr"].map((kind) => `${kind}_${body}`),
      `github_pat_${body}`,
      `AIza${body.slice(0, 35)}`,
      `xoxb-${body}`,
    ])
      expect(redactSensitiveText(`cloned with ${token} ok`)).toBe(
        "cloned with [redacted] ok",
      );
  });

  test("keeps ordinary text untouched and ignores empty known secrets", () => {
    const text = "insufficient autonomy; no authorized model";
    expect(redactSensitiveText(text, [undefined, null, ""])).toBe(text);
    expect(containsSensitiveText(text, [undefined, null, ""])).toBe(false);
  });
});
