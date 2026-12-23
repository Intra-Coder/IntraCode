import { describe, expect, test } from "bun:test";
import { createVaultKeyring, generateVaultKey } from "@software-factory/vault";
import type { SecretBinding } from "@software-factory/vault/seal";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { formatSecret, readSecretValue, sealedRegistration } from "./vault";

const PASSWORD = "canario-da-cli-2290";
const binding: SecretBinding = {
  projectId: "shop",
  environment: "test",
  name: "nota",
  kind: "certificate",
  integration: null,
  origins: ["https://staging.shop.test"],
};

describe("registering from the terminal", () => {
  test("a value read from a file leaves this machine sealed", async () => {
    const directory = mkdtempSync(path.join(os.tmpdir(), "sf-cli-vault-"));
    try {
      const file = path.join(directory, "senha");
      writeFileSync(file, `${PASSWORD}\n`);
      const value = await readSecretValue("credential", {
        username: "ana",
        file,
      });
      expect(value).toEqual({ username: "ana", password: PASSWORD });
      const keyring = await createVaultKeyring(await generateVaultKey());
      const login = { ...binding, kind: "credential" as const };
      const sent = await sealedRegistration(keyring.publicKey, login, value, {
        expiresAt: null,
        replace: false,
      });
      expect(JSON.stringify(sent)).not.toContain(PASSWORD);
      expect(await keyring.open(sent.sealed, login)).toEqual(value);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test("missing parts are named before anything is asked", () => {
    expect(readSecretValue("credential", {})).rejects.toThrow("--username");
    expect(readSecretValue("certificate", {})).rejects.toThrow("--file");
  });
});

test("the listing warns about expiry and about a secret nobody may use", () => {
  const text = formatSecret({
    ...binding,
    id: "1",
    note: "administradora",
    version: 2,
    expiresAt: "2027-01-02T00:00:00Z",
    expiresInDays: 9,
    state: "expiring",
    grants: [],
  });
  expect(text).toContain("VENCE EM 9 DIAS");
  expect(text).toContain("administradora");
  expect(text).toContain("nenhum Run consegue usar");
});
