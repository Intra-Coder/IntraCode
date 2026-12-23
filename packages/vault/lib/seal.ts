/**
 * What a person's browser and the CLI need to seal a value. Only Web Crypto,
 * so that it also runs in the panel.
 */
import {
  Aes256Gcm,
  CipherSuite,
  DhkemX25519HkdfSha256,
  HkdfSha256,
} from "@hpke/core";

interface SecretField {
  name: string;
  label: string;
  optional?: boolean;
  /** Whether the value identifies instead of authenticating. */
  public?: boolean;
  /** Bytes of a file, in base64. */
  file?: boolean;
}

/** What each kind of secret is made of. */
export const SECRET_KINDS = {
  credential: {
    label: "Usuário e senha",
    fields: [
      { name: "username", label: "Usuário", public: true },
      { name: "password", label: "Senha" },
    ],
  },
  "api-key": {
    label: "Chave ou token de API",
    fields: [{ name: "token", label: "Token" }],
  },
  cookies: {
    label: "Cookies de sessão",
    fields: [{ name: "cookies", label: "Cookies em JSON" }],
  },
  totp: {
    label: "Código de duas etapas",
    fields: [{ name: "seed", label: "Semente ou endereço otpauth" }],
  },
  certificate: {
    label: "Certificado A1",
    fields: [
      { name: "file", label: "Arquivo .pfx", file: true },
      { name: "password", label: "Senha do certificado" },
    ],
  },
  variable: {
    label: "Variável de ambiente",
    fields: [{ name: "value", label: "Valor" }],
  },
} as const satisfies Record<
  string,
  { label: string; fields: readonly SecretField[] }
>;

/**
 * Stands for the application that a Run serves from its worktree, whose port
 * changes every time.
 */
export const WORKTREE_ORIGIN = "worktree:";

export type SecretKind = keyof typeof SECRET_KINDS;
export type SecretValue = Record<string, string>;

/** Facts the seal authenticates: changing one makes the value unreadable. */
export interface SecretBinding {
  projectId: string;
  environment: string;
  name: string;
  kind: SecretKind;
  /** The integration that uses it, or null when a browser does. */
  integration: string | null;
  /** The only places the value may be sent to. */
  origins: readonly string[];
}

export interface SealedValue {
  keyId: string;
  /** Encapsulated key and ciphertext, in base64url. */
  enc: string;
  ct: string;
}

/** Hiding a shorter value would damage any text it appears in. */
const MINIMUM_SECRET_LENGTH = 6;
const MAXIMUM_FIELD_LENGTH = 200_000;

const suite = new CipherSuite({
  kem: new DhkemX25519HkdfSha256(),
  kdf: new HkdfSha256(),
  aead: new Aes256Gcm(),
});
const text = new TextEncoder();
const INFO = text.encode("software-factory/vault/v1");

const toBase64Url = (bytes: ArrayBuffer | Uint8Array) => {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary)
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
};
const fromBase64Url = (value: string) =>
  Uint8Array.from(
    atob(value.replaceAll("-", "+").replaceAll("_", "/")),
    (character) => character.charCodeAt(0),
  );

/** The same facts always give the same bytes, whatever their order. */
const authenticated = (binding: SecretBinding) =>
  text.encode(
    JSON.stringify([
      binding.projectId,
      binding.environment,
      binding.name,
      binding.kind,
      binding.integration,
      [...binding.origins].sort(),
    ]),
  );

/** Why these fields cannot be a secret of this kind, or null. */
export function secretValueProblem(
  kind: SecretKind,
  value: SecretValue,
): string | null {
  const fields: readonly SecretField[] = SECRET_KINDS[kind].fields;
  for (const field of fields) {
    const given = value[field.name];
    if (!given) return `falta ${field.label.toLowerCase()}`;
    if (given.length > MAXIMUM_FIELD_LENGTH)
      return `${field.label.toLowerCase()} é grande demais`;
    if (!field.public && given.length < MINIMUM_SECRET_LENGTH)
      return `${field.label.toLowerCase()} precisa de pelo menos ${MINIMUM_SECRET_LENGTH} caracteres`;
  }
  const unknown = Object.keys(value).find(
    (name) => !fields.some((field) => field.name === name),
  );
  if (unknown) return `campo desconhecido: ${unknown}`;
  if (kind === "cookies") {
    try {
      const cookies: unknown = JSON.parse(value.cookies!);
      if (
        !Array.isArray(cookies) ||
        cookies.length === 0 ||
        !cookies.every(
          (cookie) =>
            typeof cookie?.name === "string" &&
            typeof cookie?.value === "string",
        )
      )
        return "os cookies precisam ser uma lista de { name, value }";
    } catch {
      return "os cookies não são um JSON válido";
    }
  }
  return null;
}

/** The parts of a value that no text may show. A file is never shown. */
export function hiddenParts(kind: SecretKind, value: SecretValue): string[] {
  if (kind === "cookies")
    return (JSON.parse(value.cookies!) as { value: string }[])
      .map((cookie) => cookie.value)
      .filter((part) => part.length >= MINIMUM_SECRET_LENGTH);
  if (kind === "variable") {
    // Programs print the password of a connection address on its own.
    const { password = "" } = URL.parse(value.value!) ?? {};
    return [value.value!, password].filter(
      (part) => part.length >= MINIMUM_SECRET_LENGTH,
    );
  }
  const fields: readonly SecretField[] = SECRET_KINDS[kind].fields;
  return fields
    .filter((field) => !field.public && !field.file)
    .map((field) => value[field.name] ?? "");
}

/** A short name for a public key, for a person to compare. */
export async function vaultKeyId(publicKey: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    fromBase64Url(publicKey),
  );
  return [...new Uint8Array(digest).slice(0, 8)]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Encrypts a value that only the holder of the private key can read. */
export async function sealSecret(
  publicKey: string,
  binding: SecretBinding,
  value: SecretValue,
): Promise<SealedValue> {
  const { enc, ct } = await suite.seal(
    {
      recipientPublicKey: await suite.kem.deserializePublicKey(
        fromBase64Url(publicKey),
      ),
      info: INFO,
    },
    text.encode(JSON.stringify(value)),
    authenticated(binding),
  );
  return {
    keyId: await vaultKeyId(publicKey),
    enc: toBase64Url(enc),
    ct: toBase64Url(ct),
  };
}

export interface Recipient {
  keyId: string;
  publicKey: string;
  /** Fails when the value was sealed for another key or other facts. */
  open(sealed: SealedValue, binding: SecretBinding): Promise<SecretValue>;
  /** Only the Broker writes it down, once, when a key is generated. */
  exportPrivateKey(): Promise<string>;
}

/** The side that reads: the Broker, or one browser for one delivery. */
export async function createRecipient(privateKey?: string): Promise<Recipient> {
  let secretKey: CryptoKey;
  let publicKey: string;
  if (privateKey === undefined) {
    const pair = await suite.kem.generateKeyPair();
    secretKey = pair.privateKey;
    publicKey = toBase64Url(await suite.kem.serializePublicKey(pair.publicKey));
  } else {
    const [secret, open, extra] = privateKey.split(".");
    if (!secret || !open || extra !== undefined)
      throw new Error("the vault key is malformed");
    secretKey = await suite.kem.deserializePrivateKey(fromBase64Url(secret));
    publicKey = open;
  }
  return {
    publicKey,
    keyId: await vaultKeyId(publicKey),
    async open(sealed, binding) {
      const opened = await suite.open(
        {
          recipientKey: secretKey,
          enc: fromBase64Url(sealed.enc),
          info: INFO,
        },
        fromBase64Url(sealed.ct),
        authenticated(binding),
      );
      return JSON.parse(new TextDecoder().decode(opened)) as SecretValue;
    },
    exportPrivateKey: async () =>
      `${toBase64Url(await suite.kem.serializePrivateKey(secretKey))}.${publicKey}`,
  };
}
