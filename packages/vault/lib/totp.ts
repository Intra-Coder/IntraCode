import { createHmac } from "node:crypto";

const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
const ALGORITHMS = ["SHA1", "SHA256", "SHA512"];

function fromBase32(value: string): Buffer {
  let bits = "";
  for (const character of value.toUpperCase().replace(/[\s=-]/g, "")) {
    const index = ALPHABET.indexOf(character);
    if (index < 0) throw new Error("the TOTP seed is not base32");
    bits += index.toString(2).padStart(5, "0");
  }
  return Buffer.from(
    (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)),
  );
}

/** The code of RFC 6238 for this moment, from a seed or an `otpauth` URI. */
export function totpCode(seed: string, now: Date): string {
  const options = seed.startsWith("otpauth://")
    ? new URL(seed).searchParams
    : new URLSearchParams({ secret: seed });
  const key = fromBase32(options.get("secret") ?? "");
  const digits = Number(options.get("digits") ?? 6);
  const period = Number(options.get("period") ?? 30);
  const algorithm = (options.get("algorithm") ?? "SHA1").toUpperCase();
  if (
    key.length === 0 ||
    !Number.isInteger(digits) ||
    digits < 6 ||
    digits > 8 ||
    !(period >= 1) ||
    !ALGORITHMS.includes(algorithm)
  )
    throw new Error("the TOTP seed is invalid");
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(now.getTime() / 1000 / period)));
  const digest = createHmac(algorithm, key).update(counter).digest();
  const offset = digest.at(-1)! & 0x0f;
  const number = digest.readUInt32BE(offset) & 0x7fffffff;
  return String(number % 10 ** digits).padStart(digits, "0");
}
