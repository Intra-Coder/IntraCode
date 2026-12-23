import { expect, test } from "bun:test";
import { evaluateSecretUse, type SecretGrant } from "../index";

const now = new Date("2026-12-23T12:00:00Z");
const grant: SecretGrant = {
  id: "g1",
  secretId: "s1",
  task: "explore",
  runId: null,
  actions: ["mailpit.search"],
  expiresAt: "2026-12-24T12:00:00Z",
  revokedAt: null,
  reason: "conferir o cadastro",
  grantedBy: "alice",
  grantedAt: "2026-12-23T11:00:00Z",
};
type Input = Parameters<typeof evaluateSecretUse>[0];
const evaluate = (over: {
  run?: Partial<Input["run"]>;
  secret?: Partial<Input["secret"]>;
  grants?: SecretGrant[];
  action?: string;
  effect?: Input["effect"];
  namedRun?: boolean;
}) =>
  evaluateSecretUse({
    run: {
      id: "r1",
      task: "explore",
      active: true,
      externalText: false,
      ...over.run,
    },
    secret: { environment: "test", expiresAt: null, ...over.secret },
    grants: over.grants ?? [grant],
    action: over.action ?? "mailpit.search",
    effect: over.effect ?? "read",
    namedRun: over.namedRun,
    now,
  });

test("a valid grant allows exactly what it names", () => {
  expect(evaluate({})).toEqual({ ok: true, grantId: "g1" });
  expect(
    evaluate({ run: { externalText: true }, grants: [{ ...grant, runId: "r1" }] }),
  ).toEqual({ ok: true, grantId: "g1" });
});

test.each<[string, Parameters<typeof evaluate>[0]]>([
  ["not-granted", { grants: [] }],
  ["not-granted", { action: "mailpit.delete", effect: "destructive" }],
  ["not-granted", { run: { task: "implement" } }],
  ["not-granted", { grants: [{ ...grant, runId: "r2" }] }],
  ["run-not-active", { run: { active: false } }],
  ["grant-revoked", { grants: [{ ...grant, revokedAt: "2026-12-23T11:30:00Z" }] }],
  ["grant-expired", { grants: [{ ...grant, expiresAt: now.toISOString() }] }],
  ["secret-expired", { secret: { expiresAt: now.toISOString() } }],
  ["external-text", { run: { externalText: true } }],
  ["needs-named-run", { namedRun: true }],
  [
    "external-text",
    {
      run: { externalText: true },
      grants: [{ ...grant, revokedAt: "2026-12-23T11:30:00Z" }, grant],
    },
  ],
  [
    "production-is-read-only",
    { secret: { environment: "production" }, effect: "write" },
  ],
])("refuses with %s", (reason, over) => {
  expect(evaluate(over)).toMatchObject({ ok: false, reason });
});

test("a grant for the Run allows what a grant for the Task does not", () => {
  const named = { ...grant, id: "g2", runId: "r1" };
  expect(evaluate({ namedRun: true, grants: [grant, named] })).toEqual({
    ok: true,
    grantId: "g2",
  });
});

test("a revoked grant does not hide a valid one", () => {
  const revoked = { ...grant, id: "g0", revokedAt: "2026-12-23T11:30:00Z" };
  expect(evaluate({ grants: [revoked, grant] })).toEqual({
    ok: true,
    grantId: "g1",
  });
});
