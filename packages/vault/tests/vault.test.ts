import { describe, expect, test } from "bun:test";
import {
  createSecretRedactor,
  createVaultKeyring,
  generateVaultKey,
  totpCode,
} from "../index";
import {
  createRecipient,
  hiddenParts,
  sealSecret,
  type SecretBinding,
  secretValueProblem,
  vaultKeyId,
} from "../seal";

const binding: SecretBinding = {
  projectId: "shop",
  environment: "test",
  name: "caixa",
  kind: "credential",
  integration: "mailpit",
  origins: ["https://mail.example.test", "https://alt.example.test"],
};
const value = { username: "qa", password: "canario-7341" };

describe("sealed values", () => {
  test("only the private key reads them, and never in another context", async () => {
    const keyring = await createVaultKeyring(await generateVaultKey());
    const sealed = await sealSecret(keyring.publicKey, binding, value);
    expect(JSON.stringify(sealed)).not.toContain("canario");
    expect(sealed.keyId).toBe(await vaultKeyId(keyring.publicKey));
    expect(await keyring.open(sealed, binding)).toEqual(value);
    // The order of the origins says nothing.
    expect(
      await keyring.open(sealed, {
        ...binding,
        origins: [...binding.origins].reverse(),
      }),
    ).toEqual(value);
    for (const change of [
      { projectId: "other" },
      { environment: "production" },
      { name: "outro" },
      { kind: "api-key" as const },
      { integration: null },
      { origins: ["https://attacker.example.test"] },
    ])
      expect(keyring.open(sealed, { ...binding, ...change })).rejects.toThrow(
        "does not match its registration",
      );
  });

  test("two seals of one value look unrelated", async () => {
    const { publicKey } = await createRecipient();
    const [first, second] = await Promise.all([
      sealSecret(publicKey, binding, value),
      sealSecret(publicKey, binding, value),
    ]);
    expect(first.ct).not.toBe(second.ct);
  });

  test("a rotated keyring opens old values and seals with the new key", async () => {
    const [old, fresh] = await Promise.all([
      generateVaultKey(),
      generateVaultKey(),
    ]);
    const before = await createVaultKeyring(old);
    const sealed = await sealSecret(before.publicKey, binding, value);
    const after = await createVaultKeyring(`# current\n${fresh}\n${old}\n`);
    expect(after.keyId).not.toBe(before.keyId);
    expect(await after.open(sealed, binding)).toEqual(value);
    const without = await createVaultKeyring(fresh);
    expect(without.open(sealed, binding)).rejects.toThrow("no vault key");
  });

  test("a damaged key file is refused before anything is sealed", async () => {
    const [first, second] = await Promise.all([
      generateVaultKey(),
      generateVaultKey(),
    ]);
    const mixed = `${first.split(".")[0]}.${second.split(".")[1]}`;
    expect(createVaultKeyring(mixed)).rejects.toThrow("halves");
    expect(createVaultKeyring("# nothing\n")).rejects.toThrow("no key");
    expect(createVaultKeyring("abc")).rejects.toThrow("malformed");
  });
});

test("each kind says what is missing without repeating the value", () => {
  expect(secretValueProblem("credential", value)).toBeNull();
  expect(secretValueProblem("credential", { username: "qa" })).toContain(
    "senha",
  );
  const short = secretValueProblem("api-key", { token: "abc" });
  expect(short).toContain("pelo menos 6");
  expect(short).not.toContain("abc");
  expect(secretValueProblem("api-key", { token: "abcdef", x: "1" })).toContain(
    "campo desconhecido",
  );
  expect(secretValueProblem("cookies", { cookies: "nao-e-json" })).toContain(
    "JSON",
  );
  expect(
    secretValueProblem("cookies", {
      cookies: JSON.stringify([{ name: "s", value: "1" }]),
    }),
  ).toBeNull();
});

test("the password inside a connection address is hidden on its own", () => {
  const address = "postgres://loja:canario-1@db.test/loja";
  expect(hiddenParts("variable", { value: address })).toEqual([
    address,
    "canario-1",
  ]);
  expect(hiddenParts("variable", { value: "canario-2" })).toEqual([
    "canario-2",
  ]);
});

describe("TOTP", () => {
  // RFC 6238, appendix B.
  const base32 = (text: string) => {
    let bits = "";
    for (const byte of Buffer.from(text))
      bits += byte.toString(2).padStart(8, "0");
    return (bits.match(/.{1,5}/g) ?? [])
      .map(
        (group) =>
          "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[
            Number.parseInt(group.padEnd(5, "0"), 2)
          ],
      )
      .join("");
  };
  const digits = "1234567890";
  test.each([
    ["SHA1", 20, 59, "94287082"],
    ["SHA1", 20, 1111111109, "07081804"],
    ["SHA256", 32, 59, "46119246"],
    ["SHA256", 32, 1234567890, "91819424"],
    ["SHA512", 64, 59, "90693936"],
    ["SHA512", 64, 20000000000, "47863826"],
  ])("%s with %i bytes at %i", (algorithm, length, seconds, code) => {
    const secret = base32(digits.repeat(7).slice(0, length));
    expect(
      totpCode(
        `otpauth://totp/x?secret=${secret}&algorithm=${algorithm}&digits=8`,
        new Date(seconds * 1000),
      ),
    ).toBe(code);
  });

  test("a plain seed gives six digits and a bad one is refused", () => {
    expect(totpCode(base32(digits.repeat(2)), new Date(59_000))).toBe("287082");
    expect(() => totpCode("not a seed!", new Date())).toThrow("base32");
    expect(() => totpCode("", new Date())).toThrow("invalid");
  });
});

describe("redactor", () => {
  const secret = `p@ss "w<rd'/7341`;
  const redact = createSecretRedactor([secret]);
  test.each([
    ["plain", `password is ${secret}.`],
    ["URL", `https://x.test/?p=${encodeURIComponent(secret)}`],
    ["form", new URLSearchParams({ p: secret }).toString()],
    ["JSON", JSON.stringify({ secret })],
    ["HTML", Bun.escapeHTML(`<b>${secret}</b>`)],
    ["hex", Buffer.from(secret).toString("hex").toUpperCase()],
    ...["", "a", "ab", "qa:"].map((prefix) => [
      `base64 after "${prefix}"`,
      `Basic ${Buffer.from(`${prefix}${secret}`).toString("base64")}`,
    ]),
    ["base64url", Buffer.from(`xy${secret}zz`).toString("base64url")],
  ])("hides the value written as %s", (_, text) => {
    const hidden = redact(text!);
    expect(hidden).toContain("[oculto]");
    expect(hidden.toLowerCase()).not.toContain("7341");
  });

  test("leaves other text alone", () => {
    expect(redact("nada a esconder")).toBe("nada a esconder");
    expect(createSecretRedactor([])("texto")).toBe("texto");
  });
});
