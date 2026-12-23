/**
 * The vault's Broker, in its own process and, in production, its own user.
 *
 *   bun run vault          answers on FACTORY_VAULT_SOCKET
 *   bun run vault keygen   adds a new current key to FACTORY_VAULT_KEY_FILE
 */
import { createVaultKeyring, generateVaultKey } from "@software-factory/vault";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { createBroker } from "./broker";

const required = (name: string) => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return path.resolve(value);
};

function readKeys(file: string): string {
  const { mode, uid } = statSync(file);
  if (mode & 0o077)
    throw new Error(
      `${file} must not be accessible to other users (chmod 600)`,
    );
  if (uid !== process.getuid?.() && uid !== 0)
    throw new Error(`${file} belongs to another user`);
  return readFileSync(file, "utf8");
}

async function keygen(): Promise<void> {
  const file = required("FACTORY_VAULT_KEY_FILE");
  const previous = existsSync(file) ? readKeys(file) : "";
  const key = await generateVaultKey();
  const { keyId } = await createVaultKeyring(key);
  mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}`;
  writeFileSync(next, `${key}\n${previous}`, { mode: 0o600, flag: "wx" });
  renameSync(next, file);
  console.log(
    `Nova chave do cofre: ${keyId}. Guarde uma cópia offline de ${file}: sem ela, os segredos se perdem.${previous ? " Reinicie o Broker e rode `sf vault rekey`." : ""}`,
  );
}

async function serve(): Promise<void> {
  const keyring = await createVaultKeyring(
    readKeys(required("FACTORY_VAULT_KEY_FILE")),
  );
  const socket = required("FACTORY_VAULT_SOCKET");
  if (existsSync(socket)) {
    if (!statSync(socket).isSocket())
      throw new Error(`${socket} exists and is not a socket`);
    const alive = await fetch("http://vault/key", { unix: socket }).then(
      () => true,
      () => false,
    );
    if (alive) throw new Error(`another Broker answers on ${socket}`);
    rmSync(socket);
  }
  // Until chmod below, only this user may connect.
  process.umask(0o177);
  // @ts-expect-error A socket also obeys idleTimeout; Bun's types say no.
  Bun.serve({
    unix: socket,
    // Longer than any call, or a slow service would look like a lost Broker.
    idleTimeout: 60,
    fetch: createBroker(keyring),
  });
  // The Orchestrator reaches it through a shared group.
  chmodSync(socket, 0o660);
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.on(signal, () => {
      rmSync(socket, { force: true });
      process.exit(0);
    });
  console.log(`Vault Broker listening on ${socket}, key ${keyring.keyId}`);
}

if (process.argv[2] === "keygen") await keygen();
else if (process.argv[2] === undefined) await serve();
else throw new Error("use: vault [keygen]");
