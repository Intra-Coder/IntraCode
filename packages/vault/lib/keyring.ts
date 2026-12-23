import {
  createRecipient,
  sealSecret,
  type SealedValue,
  type SecretBinding,
  type SecretValue,
} from "./seal";

export interface VaultKeyring {
  /** The key that seals new values. */
  keyId: string;
  publicKey: string;
  open(sealed: SealedValue, binding: SecretBinding): Promise<SecretValue>;
}

/** One line of the Broker's key file. */
export const generateVaultKey = async (): Promise<string> =>
  (await createRecipient()).exportPrivateKey();

/**
 * Reads the Broker's keys, one per line. The first seals new values; the
 * others only open what was sealed before the last rotation.
 */
export async function createVaultKeyring(file: string): Promise<VaultKeyring> {
  const lines = file
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#"));
  const [current, ...previous] = await Promise.all(lines.map(createRecipient));
  if (!current) throw new Error("the vault key file has no key");
  // A mistyped public half would seal values that nobody can open.
  const binding: SecretBinding = {
    projectId: "",
    environment: "",
    name: "",
    kind: "api-key",
    integration: null,
    origins: [],
  };
  await current
    .open(await sealSecret(current.publicKey, binding, {}), binding)
    .catch(() => {
      throw new Error("the halves of the vault key do not match");
    });
  return {
    keyId: current.keyId,
    publicKey: current.publicKey,
    async open(sealed, facts) {
      const key = [current, ...previous].find(
        ({ keyId }) => keyId === sealed.keyId,
      );
      if (!key) throw new Error(`no vault key ${sealed.keyId}`);
      try {
        return await key.open(sealed, facts);
      } catch {
        throw new Error("the sealed value does not match its registration");
      }
    },
  };
}
