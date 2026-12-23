import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import {
  client,
  db,
  env as pilotEnv,
  extraRunners,
  models,
  pilotLockPort,
  pilotPgArgs,
  root,
  waitUntil,
} from "./pilot-harness";

const projectId = "fixture-vault";
const runnerId = "vault-runner";
// Each one is a canary: finding it anywhere means that a secret leaked.
const mailPassword = "canario-caixa-5512";
const accountPassword = "canario-conta/8841 x";
const seed = "JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP";
const session = "canario-sessao-7730";
const certificatePassword = "canario-certificado-3316";
const databasePassword = "canario-banco-4471";
const databaseUrl = `postgres://loja:${databasePassword}@127.0.0.1/loja`;
const ownerPassword = "canario-dona-9052";
const canaries = [
  databasePassword,
  ownerPassword,
  mailPassword,
  accountPassword,
  seed,
  session,
  certificatePassword,
];

const directory = join(root, "vault");
const transcriptPath = join(directory, "transcript.json");
const environmentsPath = join(directory, "environments.txt");
const pausePath = join(directory, "revoked");
const runtimeRoot = join(root, "runtime-vault");

const freePort = () =>
  new Promise<number>((resolve) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as { port: number };
      probe.close(() => resolve(port));
    });
  });

/**
 * A shop that sends a confirmation by e-mail, knows a session by its cookie,
 * opens a certificate and, as planted defects, writes the passwords on the page.
 * Its seed creates the owner's account from what IntraCode gives it.
 */
const application = (smtpPort: number) => `
import { connect } from "node:net";
const page = (body) => new Response("<!doctype html><html lang=pt><title>Loja</title>" + body, { headers: { "content-type": "text/html; charset=utf-8" } });
const mail = (to, code) => new Promise((resolve, reject) => {
  const lines = ["HELO shop", "MAIL FROM:<loja@example.test>", "RCPT TO:<" + to + ">", "DATA", "From: loja@example.test\\r\\nTo: " + to + "\\r\\nSubject: Confirme seu cadastro\\r\\n\\r\\nSeu codigo: " + code + "\\r\\n.", "QUIT"];
  const socket = connect(${smtpPort}, "127.0.0.1");
  socket.on("data", () => { const line = lines.shift(); if (line) socket.write(line + "\\r\\n"); else { socket.end(); resolve(); } });
  socket.on("error", reject);
});
const { MODE, DATABASE_URL, SEED_DONA_DA_LOJA_USERNAME, SEED_DONA_DA_LOJA_PASSWORD } = process.env;
if (!DATABASE_URL) throw new Error("DATABASE_URL is missing");
const accounts = new Map([[SEED_DONA_DA_LOJA_USERNAME, SEED_DONA_DA_LOJA_PASSWORD]]);
Bun.serve({ hostname: "127.0.0.1", port: Number(process.env.PORT), async fetch(request) {
  const { pathname, searchParams } = new URL(request.url);
  if (pathname === "/cadastro") { await mail(searchParams.get("email"), "482913"); return page('<h1>Confirme</h1><form action="/confirmar"><label>Código <input name="codigo"></label><button>Confirmar</button></form>'); }
  if (pathname === "/confirmar") return page(searchParams.get("codigo") === "482913" ? "<h1>Cadastro confirmado</h1>" : "<h1>Código errado</h1>");
  // The source is delivered, so it only knows the digest of the session.
  if (pathname === "/sessao") { const sessao = /sessao=([^;]+)/.exec(request.headers.get("cookie") ?? "")?.[1] ?? ""; return page(new Bun.CryptoHasher("sha256").update(sessao).digest("hex") === "${createHash("sha256").update(session).digest("hex")}" ? "<h1>Sessão de ana</h1><p>" + sessao + "</p>" : "<h1>Sem sessão</h1>"); }
  if (pathname === "/certificado") return page('<h1>Certificado</h1><form action="/assinar" method="post" enctype="multipart/form-data"><label>Arquivo <input type="file" name="a"></label><label>Senha do certificado <input type="password" name="s"></label><button>Assinar</button></form>');
  if (pathname === "/assinar") { const form = await request.formData(); const senha = String(form.get("s")); const opened = Bun.spawnSync(["openssl", "pkcs12", "-noout", "-passin", "pass:" + senha], { stdin: new Uint8Array(await form.get("a").arrayBuffer()) }); return page(opened.success ? "<h1>Certificado aceito</h1><p>" + senha + "</p>" : "<h1>Certificado recusado</h1>"); }
  if (pathname === "/painel") return page('<h1>Painel</h1><form action="/dona" method="post"><label>Usuário <input name="u"></label><label>Senha <input type="password" name="s"></label><button>Entrar</button></form>');
  if (pathname === "/dona") { const form = await request.formData(); return page(accounts.get(form.get("u")) === form.get("s") ? "<h1>Painel da dona</h1><p>Modo " + MODE + "</p><p>Banco " + DATABASE_URL + "</p>" : "<h1>Conta desconhecida</h1>"); }
  if (pathname === "/entrar") return page('<h1>Entrar</h1><form action="/conta" method="post"><label>Usuário <input name="u"></label><label>Senha <input type="password" name="s"></label><label>Código do aplicativo <input name="t"></label><button>Entrar</button></form>');
  if (pathname === "/conta") { const form = await request.formData(); const senha = String(form.get("s")); return page('<h1>Minha conta</h1><p>Olá, ' + form.get("u") + '</p><p>Sua senha é ' + Bun.escapeHTML(senha) + '</p><label>Senha atual <input value="' + Bun.escapeHTML(senha) + '"></label><p>Código com ' + String(form.get("t")).length + ' dígitos</p>'); }
  return page('<h1>Criar conta</h1><form action="/cadastro"><label>E-mail <input name="email"></label><button>Criar conta</button></form>');
} });
`;

/** Speaks to the real MCP servers, as OpenCode does, and also snoops. */
const agent = `
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
const { mcp, permissions } = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT);
const transcript = []; const tools = {};
const open = async (id) => {
  const { command, environment } = mcp.servers[id];
  const server = Bun.spawn(command, { env: { ...process.env, ...environment }, stdin: "pipe", stdout: "pipe", stderr: "inherit" });
  const reader = server.stdout.getReader(); const decoder = new TextDecoder(); let buffer = ""; let sequence = 0;
  const request = async (method, params) => {
    server.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: ++sequence, method, params }) + "\\n"); server.stdin.flush();
    while (!buffer.includes("\\n")) buffer += decoder.decode((await reader.read()).value);
    const line = buffer.slice(0, buffer.indexOf("\\n")); buffer = buffer.slice(line.length + 1);
    return JSON.parse(line).result;
  };
  await request("initialize", { protocolVersion: "2025-06-18" });
  tools[id] = (await request("tools/list", {})).tools.map((tool) => tool.name);
  return { call: async (name, args) => { const result = await request("tools/call", { name, arguments: args }); const text = result.content[0].text; transcript.push({ name, text, isError: !!result.isError }); return text; }, end: async () => { server.stdin.end(); await server.exited; } };
};
const browse = await open("browse"); const integrations = await open("integrations");
const field = (label) => ({ label });
await browse.call("open", { address: "/" });
await browse.call("act", { action: "fill", target: field("E-mail"), value: "ana@example.test" });
await browse.call("act", { action: "click", target: { role: "button", name: "Criar conta" } });
const found = await integrations.call("mailpit_search", { environment: "test", query: "to:ana@example.test" });
const { id } = JSON.parse(found.split("\\n").find((line) => line.startsWith("[")))[0];
const message = await integrations.call("mailpit_read", { environment: "test", id });
await browse.call("act", { action: "fill", target: field("Código"), value: /codigo: (\\d+)/.exec(message)[1] });
await browse.call("act", { action: "click", target: { role: "button", name: "Confirmar" } });
await browse.call("expect", { target: { text: "Cadastro confirmado" } });
await browse.call("open", { address: "/entrar", scenario: "conta" });
await browse.call("use_secret", { secret: "comprador", target: field("Senha"), field: "username" });
await browse.call("use_secret", { secret: "comprador", target: field("Usuário"), field: "username" });
await browse.call("use_secret", { secret: "comprador", target: field("Usuário") });
await browse.call("use_secret", { secret: "comprador", target: field("Senha") });
await browse.call("use_secret", { secret: "aplicativo", target: field("Código do aplicativo") });
await browse.call("act", { action: "click", target: { role: "button", name: "Entrar" } });
await browse.call("expect", { target: { text: "Código com 6 dígitos" } });
await browse.call("capture", { observedResult: "a conta mostra a senha" });
await browse.call("open", { address: "/sessao" });
await browse.call("expect", { target: { text: "Sem sessão" } });
await browse.call("use_secret", { secret: "sessao" });
await browse.call("expect", { target: { text: "Sessão de ana" } });
await browse.call("open", { address: "/certificado" });
await browse.call("use_secret", { secret: "assinatura", target: field("Arquivo") });
await browse.call("use_secret", { secret: "assinatura", target: field("Senha do certificado"), field: "password" });
await browse.call("act", { action: "click", target: { role: "button", name: "Assinar" } });
await browse.call("expect", { target: { text: "Certificado aceito" } });
await browse.call("open", { address: "/painel" });
await browse.call("use_secret", { secret: "dona-da-loja", target: field("Usuário"), field: "username" });
await browse.call("use_secret", { secret: "dona-da-loja", target: field("Senha") });
await browse.call("act", { action: "click", target: { role: "button", name: "Entrar" } });
await browse.call("expect", { target: { text: "Modo demonstração" } });
const processes = readdirSync("/proc").filter((name) => /^\\d+$/.test(name)).map((pid) => ["environ", "cmdline"].map((file) => { try { return readFileSync("/proc/" + pid + "/" + file, "latin1"); } catch { return ""; } }));
// The application is the only one that may hold what the project declared.
const isApplication = ([, commandLine]) => commandLine.includes("app.ts");
writeFileSync(${JSON.stringify(environmentsPath)}, processes.filter((each) => !isApplication(each)).flat().join("\\n"));
const readable = processes.filter(isApplication).some(([environment]) => environment.includes("DATABASE_URL="));
writeFileSync(${JSON.stringify(transcriptPath)}, JSON.stringify({ worktree: process.cwd() }));
while (!existsSync(${JSON.stringify(pausePath)})) await Bun.sleep(50);
await integrations.call("mailpit_search", { environment: "test", query: "to:ana@example.test" });
await integrations.call("mailpit_read", { environment: "test", id: "../info" });
// The delivery carries everything the agent ever saw.
writeFileSync("relato.md", transcript.map(({ name, text }) => "## " + name + "\\n" + text).join("\\n\\n") + "\\n");
await browse.end(); await integrations.end();
writeFileSync(${JSON.stringify(transcriptPath)}, JSON.stringify({ tools, permissions, transcript, readable }));
console.log(JSON.stringify({ type: "text", part: { type: "text", text: "conferido" } }));
console.log(JSON.stringify({ type: "step_finish", part: { type: "step-finish", reason: "stop" } }));
`;

function* filesUnder(at: string): Generator<string> {
  for (const entry of readdirSync(at, { withFileTypes: true })) {
    const file = join(at, entry.name);
    if (entry.isDirectory()) yield* filesUnder(file);
    else if (entry.isFile()) yield file;
  }
}

/**
 * A Run reads a real Mailpit and signs in to its own application with secrets
 * that neither the agent nor anything IntraCode keeps ever shows.
 */
export async function verifyVault() {
  const { FACTORY_CHROMIUM, FACTORY_PILOT_MAILPIT } = process.env;
  if (!FACTORY_CHROMIUM || !FACTORY_PILOT_MAILPIT)
    throw new Error(
      "the vault group needs FACTORY_CHROMIUM and FACTORY_PILOT_MAILPIT",
    );
  mkdirSync(directory, { recursive: true });
  const [mailPort, smtpPort, apiPort] = await Promise.all([
    freePort(),
    freePort(),
    freePort(),
  ]);
  const apiUrl = `http://127.0.0.1:${apiPort}`;
  const env = {
    ...pilotEnv,
    PORT: String(apiPort),
    FACTORY_AUTH: "required",
    FACTORY_ORCHESTRATOR_URL: apiUrl,
    FACTORY_VAULT_SOCKET: join(directory, "vault.sock"),
    FACTORY_VAULT_KEY_FILE: join(directory, "keys"),
  };
  const logs: string[] = [];
  /** Its output is evidence too: no canary may appear in it. */
  const service = (
    name: string,
    command: string,
    args: string[],
    overrides: Record<string, string> = {},
  ) => {
    const log = join(directory, `${name}.log`);
    logs.push(log);
    const output = openSync(log, "w");
    const child = spawn(command, args, {
      env: { ...env, ...overrides },
      stdio: ["ignore", output, output],
    });
    extraRunners.push(child);
    return child;
  };
  const bun = (script: string, args: string[], over: object = {}) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      encoding: "utf8",
      env,
      ...over,
    });
    assert.equal(result.status, 0, `${args.join(" ")}: ${result.stderr}`);
    return result.stdout.trim();
  };

  writeFileSync(
    join(directory, "mailpit-users"),
    `qa:${await Bun.password.hash(mailPassword, { algorithm: "bcrypt", cost: 4 })}\n`,
  );
  service("mailpit", FACTORY_PILOT_MAILPIT, [
    ...["--listen", `127.0.0.1:${mailPort}`],
    ...["--smtp", `127.0.0.1:${smtpPort}`],
    ...["--ui-auth-file", join(directory, "mailpit-users")],
    "--disable-version-check",
  ]);
  bun("apps/vault/src/index.ts", ["keygen"]);
  service("broker", process.execPath, ["apps/vault/src/index.ts"]);
  service("orchestrator", process.execPath, ["apps/orchestrator/src/index.ts"]);
  const answers = (address: string, status: number) => async () =>
    (await fetch(address).catch(() => null))?.status === status;
  await waitUntil(answers(`${apiUrl}/health`, 200), "the second Orchestrator");
  await waitUntil(
    // Proves that the mailbox is closed to whoever has no credential.
    answers(`http://127.0.0.1:${mailPort}/api/v1/messages`, 401),
    "Mailpit",
  );
  const token = (...args: string[]) =>
    bun("apps/orchestrator/src/access-admin.ts", ["issue", ...args]);
  const person = token("--operator", "piloto", "--surface", "cli");
  const cli = (args: string[], input?: string) =>
    bun("apps/cli/src/index.ts", [...args, "--project", projectId], {
      input,
      env: { ...env, FACTORY_ACCESS_TOKEN: person },
    });
  const vault = (args: string[], input?: string) =>
    cli(["vault", ...args, "--environment", "test"], input);

  const git = (...args: string[]) =>
    execFileSync("git", args, { encoding: "utf8" }).trim();
  const [source, repo, remote] = ["seed", "repo", "remote.git"].map((name) =>
    join(directory, name),
  ) as [string, string, string];
  git("init", "--bare", "-q", "-b", "dev", remote);
  git("init", "-q", "-b", "dev", source);
  writeFileSync(join(source, "app.ts"), application(smtpPort));
  writeFileSync(
    join(source, ".env.example"),
    "# Como a loja se apresenta\nMODE=\n# Banco dos testes\nDATABASE_URL=\n",
  );
  git("-C", source, "add", "-A");
  git(
    ...["-C", source, "-c", "user.name=p", "-c", "user.email=p@p.invalid"],
    ...["commit", "-qm", "app"],
  );
  git("-C", source, "push", "-q", remote, "dev");
  git("clone", "-q", remote, repo);
  const bin = join(directory, "bin");
  mkdirSync(bin);
  writeFileSync(join(bin, "agent.ts"), agent);
  writeFileSync(
    join(bin, "opencode"),
    `#!/bin/sh
if [ "$1" = "--version" ]; then echo 2.5.0; exit; fi
if [ "$1" = models ]; then echo '${models.join("\n")}'; exit; fi
exec '${process.execPath}' '${join(bin, "agent.ts")}'
`,
    { mode: 0o755 },
  );
  await client.post("/api/projects", {
    id: projectId,
    name: projectId,
    repoPath: repo,
    gitRemote: remote,
    baseBranch: "dev",
    policy: {
      autonomy: 3,
      maxAttempts: 1,
      allowedModels: models.map((model) => `${model}#low`),
      allowedRunnerProfiles: ["vault-profile"],
      verificationCommands: [
        {
          name: "variables",
          // Prints them, as a careless test does.
          command:
            'test "$MODE" = demonstração && echo "$DATABASE_URL $SEED_DONA_DA_LOJA_PASSWORD" && test -n "$SEED_DONA_DA_LOJA_USERNAME"',
        },
      ],
      browse: {
        serve: {
          command: `'${process.execPath}' app.ts`,
          url: "http://127.0.0.1:{port}",
        },
      },
    },
    github: { repository: "acme/fixture" },
  });

  vault(
    [
      ...["add", "caixa", "--kind", "credential", "--username", "qa"],
      ...["--integration", "mailpit"],
      ...["--origin", `http://127.0.0.1:${mailPort}`],
    ],
    mailPassword,
  );
  const browser = ["--origin", "worktree:"];
  vault(
    [
      ...["add", "comprador", "--kind", "credential"],
      ...["--username", "ana", ...browser],
    ],
    accountPassword,
  );
  assert.match(cli(["env", "list"]), /FALTA MODE {2}Como a loja se apresenta/);
  cli([
    ...["env", "set", "MODE", "--value", "demonstração"],
    ...["--reason", "piloto"],
  ]);
  cli(["env", "set", "DATABASE_URL", "--secret"], databaseUrl);
  vault(
    [
      ...["add", "dona-da-loja", "--kind", "credential", ...browser],
      ...["--username", "dona@example.test", "--note", "administradora"],
    ],
    ownerPassword,
  );
  assert.equal(
    cli(["env", "list"]),
    [
      "DATABASE_URL=[no cofre]",
      "MODE=demonstração",
      "Nomes esperados: dev:.env.example",
    ].join("\n"),
  );
  vault(["add", "aplicativo", "--kind", "totp", ...browser], seed);
  vault(
    ["add", "sessao", "--kind", "cookies", ...browser],
    JSON.stringify([{ name: "sessao", value: session }]),
  );
  const [key, crt, pfx] = ["a1.key", "a1.crt", "a1.pfx"].map((name) =>
    join(directory, name),
  ) as [string, string, string];
  const openssl = (...args: string[]) =>
    execFileSync("openssl", args, { stdio: "pipe" });
  openssl(
    ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2"],
    ...["-subj", "/CN=Loja ficticia", "-keyout", key, "-out", crt],
  );
  openssl(
    ...["pkcs12", "-export", "-inkey", key, "-in", crt, "-out", pfx],
    ...["-passout", `pass:${certificatePassword}`],
  );
  vault(
    ["add", "assinatura", "--kind", "certificate", "--file", pfx, ...browser],
    certificatePassword,
  );
  const grant = (name: string, actions: string) =>
    vault([
      ...["grant", name, "--actions", actions, "--task", "implement"],
      ...["--reason", "piloto", "--confirm"],
    ]);
  grant("caixa", "mailpit.search,mailpit.read");
  grant("comprador", "browser");
  grant("aplicativo", "browser");
  grant("sessao", "browser");
  grant("assinatura", "browser");
  grant("DATABASE_URL", "process");
  grant("dona-da-loja", "browser,process");
  const listed = vault(["list"]);
  assert.match(listed, /mailpit\.search, mailpit\.read para Runs de implement/);

  service(
    "runner",
    process.execPath,
    [
      ...["--preload", "./apps/runner/src/pilot-idle-host.ts"],
      "apps/runner/src/index.ts",
    ],
    {
      FACTORY_ACCESS_TOKEN: token("--runner", runnerId),
      FACTORY_RUNNER_ID: runnerId,
      FACTORY_RUNNER_NAME: "Vault Runner",
      FACTORY_RUNNER_PROFILE: "vault-profile",
      FACTORY_RUNNER_HOST: "vault-host",
      FACTORY_RUNNER_KIND: "temporary",
      FACTORY_WORKSPACE_ROOT: runtimeRoot,
      FACTORY_LOCK_PORT: String(pilotLockPort + 80),
      FACTORY_OPENCODE_TIMEOUT_MS: "60000",
      FACTORY_TTL_WORKTREE_SECONDS: "1",
      PATH: `${bin}:${process.env.PATH}`,
    },
  );
  const run = await client.post<{ id: string }>("/api/runs", {
    projectId,
    ticketRef: "VAULT",
    task: "implement",
    modelTier: "economy",
    prompt: "Confira o cadastro e o login",
    captureContract: {
      version: 1,
      kind: "visual-capture-contract",
      scenarios: [
        {
          scenario: "conta",
          device: { name: "desktop", viewportWidth: 1000, viewportHeight: 500 },
          steps: ["entrar"],
          expectedResult: "a conta aparece",
        },
      ],
    },
    requirements: { diskMb: 1, memoryMb: 1, cpuCores: 0.1 },
  });
  await waitUntil(
    async () => existsSync(transcriptPath),
    "agent to sign in",
    30_000,
  ).catch((error) => {
    // Its services write to files, because their output is searched below.
    for (const log of logs)
      console.error(`${log}\n${readFileSync(log, "utf8").slice(-3_000)}`);
    throw error;
  });
  const { worktree } = JSON.parse(readFileSync(transcriptPath, "utf8")) as {
    worktree: string;
  };
  assert(worktree.startsWith(runtimeRoot), "the Run had its own worktree");
  const mailGrant = /concessão (\S+): mailpit/.exec(listed)![1]!;
  vault(["revoke", mailGrant, "--reason", "fim do piloto"]);
  writeFileSync(pausePath, "");
  const runNow = async () =>
    (await client.get<{ run: { status: string; error: string | null } }>(
      `/api/runs/${run.id}`,
    )).run;
  await waitUntil(
    async () => !["queued", "assigned", "running"].includes((await runNow()).status),
    "the Run to end",
  );
  const ended = await runNow();
  assert.equal(ended.status, "succeeded", ended.error ?? "");

  const { tools, permissions, transcript, readable } = JSON.parse(
    readFileSync(transcriptPath, "utf8"),
  ) as {
    tools: Record<string, string[]>;
    permissions: { action: string }[];
    transcript: { name: string; text: string; isError: boolean }[];
    readable: boolean;
  };
  assert.deepEqual(tools.integrations, ["mailpit_read", "mailpit_search"]);
  assert(tools.browse!.includes("use_secret"));
  assert.deepEqual(
    permissions.slice(-2).map(({ action }) => action),
    ["browse_*", "integrations_*"],
  );
  const failures = transcript.filter(({ isError }) => isError);
  assert.deepEqual(
    failures.map(({ name, text }) => [name, text]),
    [
      [
        "use_secret",
        "uma senha só pode ir para um campo de senha, que não a mostra",
      ],
      ["mailpit_search", "a concessão foi revogada"],
      ["mailpit_read", "a concessão foi revogada"],
    ],
    JSON.stringify(transcript, null, 2),
  );
  const account = transcript.find(({ text }) => text.includes("Minha conta"))!;
  assert.match(account.text, /Olá, ana/);
  assert.match(account.text, /Sua senha é \[oculto\]/);

  // The project's seed created the account, and the agent signed in with it.
  const owner = transcript.find(({ text }) => text.includes("Painel da dona"))!;
  assert.match(owner.text, /Modo demonstração/);
  assert.match(owner.text, /Banco \[oculto\]/);
  // Accepted and documented: the application's code is the agent's own.
  assert.equal(readable, true);

  // Only the page knows whether the cookie and the certificate were right.
  for (const heading of ["Sessão de ana", "Certificado aceito"])
    assert(
      transcript.some(({ text }) => text.includes(heading)),
      `${heading}: ${JSON.stringify(transcript, null, 2)}`,
    );

  const uses = vault(["uses", "--run", run.id]);
  assert.equal(uses.match(/mailpit\.\w+ {2}feito/g)?.length, 2);
  assert.equal(uses.match(/browser {2}feito/g)?.length, 10);
  // Twice each: for the application and for the verification.
  assert.equal(uses.match(/process {2}feito/g)?.length, 4);
  assert.equal(uses.match(/RECUSADO/g)?.length, 2);

  // The picture exists, and the owner of the test looks at what it covers.
  const [evidence] = await client.get<{ scenario: string }[]>(
    `/api/runs/${run.id}/visual-evidence`,
  );
  assert.equal(evidence?.scenario, "conta");

  // A person may want to see what the picture covers.
  if (process.env.FACTORY_PILOT_LOG_DIR)
    for (const file of filesUnder(runtimeRoot))
      if (file.endsWith(".png"))
        copyFileSync(
          file,
          join(process.env.FACTORY_PILOT_LOG_DIR, "vault-conta.png"),
        );

  // Everything IntraCode keeps, printed or shows in its processes.
  const forms = canaries.flatMap((secret) => [
    secret,
    encodeURIComponent(secret),
    Buffer.from(secret).toString("base64").slice(0, -4),
    Buffer.from(secret).toString("hex"),
  ]);
  const certificate = readFileSync(pfx);
  forms.push(
    certificate.subarray(60, 120).toString("latin1"),
    certificate.toString("base64").slice(80, 160),
  );
  const database = execFileSync("pg_dump", [...pilotPgArgs, "--data-only", db], {
    encoding: "utf8",
    maxBuffer: 1 << 28,
    stdio: ["ignore", "pipe", "ignore"],
  });
  assert(database.includes("vault.grant"), "the audit is in the database");
  const places: [string, string][] = [
    ["database", database],
    ...[...logs, transcriptPath, environmentsPath, ...filesUnder(runtimeRoot)]
      .filter((file) => existsSync(file) && statSync(file).size < 1 << 26)
      .map((file): [string, string] => [file, readFileSync(file, "latin1")]),
    ["delivery", git("-C", remote, "log", "-p", "--all")],
  ];
  assert(places.length > 10, "there was something to search");
  for (const [name, content] of places)
    for (const form of forms)
      assert(!content.includes(form), `a secret leaked to ${name}`);

  // The Run used a disposable worktree and left the checkout alone.
  await waitUntil(async () => !existsSync(worktree), "the worktree to go");
  assert.equal(git("-C", repo, "status", "--porcelain"), "");
  assert.equal(
    git("-C", repo, "rev-parse", "HEAD"),
    git("-C", source, "rev-parse", "HEAD"),
  );
}
