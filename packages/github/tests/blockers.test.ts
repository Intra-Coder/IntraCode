import { expect, test } from "bun:test";
import { parseIssueBlockers } from "../index";

test("reads only declared blockers and ignores the Issue itself", () => {
  const body = [
    "Depois da #9.",
    "Blocked by: #1, #2 e acme/other#3",
    "- **Bloqueada por:** #4",
    "Blocked by nothing: see #5",
    "Blocked by: #7",
  ].join("\n");
  expect(parseIssueBlockers("acme/shop", { number: 7, body })).toEqual([
    "issue:acme/shop#1",
    "issue:acme/shop#2",
    "issue:acme/other#3",
    "issue:acme/shop#4",
  ]);
});
