import { describe, expect, test } from "bun:test";
import { greet } from "../index";

describe("example package", () => {
  test("greets through the entry point", () => {
    expect(greet("  Ada  ")).toBe("Hello, Ada!");
  });

  test("rejects an empty name", () => {
    expect(() => greet("   ")).toThrow("name is required");
  });
});
